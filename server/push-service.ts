import { prisma } from "./db";
import { buildCallPayload, buildPushPayload, createThrottle, topicFor, type PushSubscriptionInput } from "./push-rules";
import { classifyDevice, deliverPush, pushHost, type DeviceOwnership, type PushOutcome } from "./push-delivery";

// ========================================================
// NOTIFICACIONES PUSH — avisos con la aplicación CERRADA
// - Si el paquete "web-push" no está instalado, el servidor funciona igual: solo queda
//   apagado este aviso (no se cae nada).
// - Las llaves VAPID se crean UNA vez y se guardan en la base de datos.
// - Un fallo aquí NUNCA debe impedir que un mensaje se envíe.
// ========================================================

type WebPush = {
  generateVAPIDKeys(): { publicKey: string; privateKey: string };
  setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  sendNotification(subscription: any, payload: string, options?: any): Promise<unknown>;
};

export interface PushDeps {
  loadWebPush?: () => Promise<WebPush | null>;
  subject?: string;
  now?: () => number;
}

const MAX_SUBSCRIPTIONS_PER_USER = 10;
const SETTING_KEY = "vapid";

async function defaultLoadWebPush(): Promise<WebPush | null> {
  try {
    const name = "web-push"; // en variable para que el servidor arranque aunque no esté instalado
    const mod: any = await import(name);
    return (mod.default ?? mod) as WebPush;
  } catch {
    return null;
  }
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(workers);
}

export function createPushService(deps: PushDeps = {}) {
  const loadWebPush = deps.loadWebPush ?? defaultLoadWebPush;
  const now = deps.now ?? Date.now;
  const throttle = createThrottle(4000, now);

  let ready: { webpush: WebPush; publicKey: string } | null = null;
  let pending: Promise<{ webpush: WebPush; publicKey: string } | null> | null = null;
  let lastFailAt = -Infinity;

  async function readKeys(): Promise<{ publicKey: string; privateKey: string } | null | "invalid"> {
    const row = await prisma.appSetting.findUnique({ where: { key: SETTING_KEY } });
    if (!row) return null;
    try {
      const v = JSON.parse(row.value);
      if (typeof v.publicKey === "string" && typeof v.privateKey === "string") return v;
    } catch {
      // se trata abajo
    }
    return "invalid";
  }

  async function loadOrCreateKeys(webpush: WebPush) {
    const existing = await readKeys();
    if (existing === "invalid") {
      // Nunca se sobrescribe: se perderían todas las suscripciones.
      console.error("[push] las llaves guardadas están dañadas; avisos apagados.");
      return null;
    }
    if (existing) return existing;

    const keys = webpush.generateVAPIDKeys();
    try {
      await prisma.appSetting.create({ data: { key: SETTING_KEY, value: JSON.stringify(keys) } });
      return keys;
    } catch {
      // Otra solicitud las creó al mismo tiempo: se usan esas.
      const again = await readKeys();
      return again && again !== "invalid" ? again : null;
    }
  }

  async function init() {
    if (ready) return ready;
    if (pending) return pending;
    if (now() - lastFailAt < 60_000) return null; // no insistir cada mensaje

    pending = (async () => {
      try {
        const webpush = await loadWebPush();
        if (!webpush) {
          lastFailAt = now();
          console.warn("[push] el paquete 'web-push' no está instalado: avisos con la app cerrada apagados.");
          return null;
        }
        const keys = await loadOrCreateKeys(webpush);
        if (!keys) {
          lastFailAt = now();
          return null;
        }
        webpush.setVapidDetails(
          deps.subject ?? (process.env.PUSH_SUBJECT?.trim() || "mailto:chatfanyi.jcv.of@gmail.com"),
          keys.publicKey,
          keys.privateKey
        );
        ready = { webpush, publicKey: keys.publicKey };
        return ready;
      } catch (error) {
        lastFailAt = now();
        console.error("[push] no se pudo iniciar:", error instanceof Error ? error.message : error);
        return null;
      } finally {
        pending = null;
      }
    })();
    return pending;
  }

  let lastLogAt = -Infinity;

  // Envía un mismo aviso a varios aparatos, limpia los que ya no existen y deja rastro de las fallas.
  async function deliver(
    ctx: { webpush: WebPush },
    subs: { id: string; endpoint: string; p256dh: string; auth: string }[],
    payload: string,
    options: Record<string, unknown>
  ): Promise<PushOutcome> {
    const result = await deliverPush(ctx.webpush, subs, payload, options, async (s) => {
      await prisma.pushSubscription.deleteMany({ where: { id: s.id } });
    });

    if (result.failed > 0 && now() - lastLogAt > 60_000) {
      lastLogAt = now();
      console.error(`[push] ${result.failed} aviso(s) no se pudieron entregar: ${result.errors.join(" | ")}`);
    }
    return result;
  }

  return {
    async getPublicKey(): Promise<string | null> {
      return (await init())?.publicKey ?? null;
    },

    async saveSubscription(userId: string, sub: PushSubscriptionInput, userAgent: string): Promise<void> {
      await prisma.pushSubscription.upsert({
        where: { endpoint: sub.endpoint },
        // Si el mismo aparato cambia de cuenta, el aviso pasa a la cuenta nueva.
        update: { userId, p256dh: sub.p256dh, auth: sub.auth, userAgent },
        create: { userId, endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth, userAgent },
      });

      const total = await prisma.pushSubscription.count({ where: { userId } });
      if (total > MAX_SUBSCRIPTIONS_PER_USER) {
        const oldest = await prisma.pushSubscription.findMany({
          where: { userId },
          orderBy: { createdAt: "asc" },
          take: total - MAX_SUBSCRIPTIONS_PER_USER,
          select: { id: true },
        });
        await prisma.pushSubscription.deleteMany({ where: { id: { in: oldest.map((o) => o.id) } } });
      }
    },

    async removeSubscription(userId: string, endpoint: string): Promise<void> {
      await prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
    },

    async notifyNewMessage(input: {
      channelId: string;
      senderId: string;
      senderName: string;
      text: string;
      isE2EE: boolean;
      isAudio?: boolean;
    }): Promise<PushOutcome> {
      const empty: PushOutcome = { sent: 0, removed: 0, failed: 0, errors: [] };

      const ctx = await init();
      if (!ctx) return empty;

      const members = await prisma.channelMember.findMany({
        where: { channelId: input.channelId },
        select: { userId: true },
      });
      const recipients = members
        .map((m) => m.userId)
        .filter((id) => id !== input.senderId && !throttle.hit(`${id}:${input.channelId}`));
      if (recipients.length === 0) return empty;

      const subs = await prisma.pushSubscription.findMany({
        where: { userId: { in: recipients } },
        take: 1000,
      });
      if (subs.length === 0) return empty;

      const payload = JSON.stringify(buildPushPayload(input));
      const topic = topicFor(input.channelId);

      return deliver(ctx, subs, payload, { TTL: 3600, urgency: "normal", topic });
    },

    // Llamada entrante (o llamada perdida, que reemplaza el aviso anterior). Se manda a todos los
    // aparatos de la persona, con prioridad alta y vigencia corta: un timbre viejo no sirve de nada.
    async notifyCall(input: {
      kind: "call" | "missed_call";
      calleeId: string;
      callId: string;
      callerName: string;
      callType: "voice" | "video";
    }): Promise<PushOutcome> {
      const ctx = await init();
      if (!ctx) return { sent: 0, removed: 0, failed: 0, errors: [] };

      const subs = await prisma.pushSubscription.findMany({
        where: { userId: input.calleeId },
        take: MAX_SUBSCRIPTIONS_PER_USER,
      });
      if (subs.length === 0) return { sent: 0, removed: 0, failed: 0, errors: [] };

      const payload = JSON.stringify(buildCallPayload(input.kind, input));
      return deliver(ctx, subs, payload, {
        TTL: input.kind === "call" ? 45 : 600,
        urgency: "high",
        topic: topicFor(input.callId),
      });
    },

    // Aparatos de esta cuenta que el servidor conoce (sin mostrar llaves).
    async listDevices(userId: string) {
      const rows = await prisma.pushSubscription.findMany({
        where: { userId },
        select: { endpoint: true, userAgent: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: MAX_SUBSCRIPTIONS_PER_USER,
      });
      return rows.map((r) => ({
        service: pushHost(r.endpoint),
        userAgent: (r.userAgent ?? "").slice(0, 120),
        createdAt: r.createdAt.toISOString(),
      }));
    },

    // ¿Este aparato (por su dirección de aviso) está ligado a esta cuenta?
    async checkDevice(userId: string, endpoint: string): Promise<DeviceOwnership> {
      if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > 2048) return "missing";
      const row = await prisma.pushSubscription.findUnique({ where: { endpoint }, select: { userId: true } });
      return classifyDevice(row?.userId, userId);
    },

    // Aviso de prueba a TODOS los aparatos de la cuenta (para comprobar que llegan con la app cerrada).
    async notifyTest(userId: string): Promise<PushOutcome & { devices: number; ready: boolean }> {
      const ctx = await init();
      if (!ctx) return { sent: 0, removed: 0, failed: 0, errors: [], devices: 0, ready: false };

      const subs = await prisma.pushSubscription.findMany({ where: { userId }, take: MAX_SUBSCRIPTIONS_PER_USER });
      if (subs.length === 0) return { sent: 0, removed: 0, failed: 0, errors: [], devices: 0, ready: true };

      const payload = JSON.stringify({
        title: "Aviso de prueba",
        body: "Si ves esto, los avisos con la aplicación cerrada funcionan.",
        tag: "jcv-test",
        channelId: null,
      });
      const outcome = await deliver(ctx, subs, payload, { TTL: 300, urgency: "high" });
      return { ...outcome, devices: subs.length, ready: true };
    },
  };
}

export const pushService = createPushService();
