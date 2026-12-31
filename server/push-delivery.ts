// ========================================================
// ENVÍO DE AVISOS PUSH, con el motivo de cada falla.
// Antes un fallo (llaves distintas, rechazo de Google/Apple/Mozilla, red) solo sumaba un contador y no dejaba
// rastro. Ahora cada falla queda explicada, para verla en la prueba de avisos y en los registros de Render.
// ========================================================

export type PushSub = { id: string; endpoint: string; p256dh: string; auth: string };
export type PushOutcome = { sent: number; removed: number; failed: number; errors: string[] };

export interface WebPushLike {
  sendNotification(subscription: any, payload: string, options?: any): Promise<unknown>;
}

// Nombre del servicio que entrega el aviso: dice si el aparato es Android/Chrome, Firefox o Apple.
export function pushHost(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return "desconocido";
  }
}

export function describePushError(error: any): string {
  const status = typeof error?.statusCode === "number" ? error.statusCode : null;
  switch (true) {
    case status === 400:
      return "el servicio de avisos rechazó la petición (HTTP 400)";
    case status === 401 || status === 403:
      return `el servicio de avisos no aceptó las llaves (HTTP ${status}): desactiva y vuelve a activar los avisos en ese aparato`;
    case status === 413:
      return "el aviso era demasiado grande (HTTP 413)";
    case status === 429:
      return "el servicio de avisos pidió esperar por exceso de envíos (HTTP 429)";
    case status !== null && status >= 500:
      return `falla temporal del servicio de avisos (HTTP ${status})`;
    case status !== null:
      return `el servicio de avisos respondió HTTP ${status}`;
    default:
      return "no se pudo contactar al servicio de avisos";
  }
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(workers);
}

export async function deliverPush(
  webpush: WebPushLike,
  subs: PushSub[],
  payload: string,
  options: Record<string, unknown>,
  onGone: (sub: PushSub) => Promise<void>
): Promise<PushOutcome> {
  const result: PushOutcome = { sent: 0, removed: 0, failed: 0, errors: [] };
  const seen = new Set<string>();

  await mapLimit(subs, 8, async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, options);
      result.sent++;
    } catch (error: any) {
      // 404/410: el aparato ya no existe (se desinstaló o quitó el permiso): se borra.
      if (error?.statusCode === 404 || error?.statusCode === 410) {
        await onGone(s).catch(() => {});
        result.removed++;
        return;
      }
      result.failed++;
      const line = `${pushHost(s.endpoint)}: ${describePushError(error)}`;
      if (!seen.has(line) && result.errors.length < 5) {
        seen.add(line);
        result.errors.push(line);
      }
    }
  });

  return result;
}

// ¿A qué cuenta está ligado un aparato en el servidor?
//  · saved: a la cuenta que pregunta (todo bien)
//  · other_account: a OTRA cuenta (un aparato solo avisa a la última cuenta que entró en él)
//  · missing: el servidor no lo conoce (por eso no llegan los avisos con la app cerrada)
export type DeviceOwnership = "saved" | "other_account" | "missing";

export function classifyDevice(ownerUserId: string | null | undefined, userId: string): DeviceOwnership {
  if (!ownerUserId) return "missing";
  return ownerUserId === userId ? "saved" : "other_account";
}
