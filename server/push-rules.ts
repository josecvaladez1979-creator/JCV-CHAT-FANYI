// ========================================================
// NOTIFICACIONES PUSH — reglas puras (sin base de datos ni red)
// ========================================================

// Solo se envían avisos a los servicios de notificaciones de los navegadores.
// SIN esta lista, cualquiera podría registrar una dirección cualquiera (por ejemplo una
// interna de tu red) y usar tu servidor para hacerle peticiones.
const ALLOWED_HOST_SUFFIXES = [
  "fcm.googleapis.com", // Chrome y Android
  "push.services.mozilla.com", // Firefox
  "notify.windows.com", // Edge / Windows
  "push.apple.com", // Safari / iPhone
];

export function isAllowedPushEndpoint(value: unknown): boolean {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false; // https://bueno@malo.com
  if (url.port !== "") return false; // solo el puerto normal

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return ALLOWED_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith("." + suffix));
}

export type PushSubscriptionInput = { endpoint: string; p256dh: string; auth: string };

const BASE64URL = /^[A-Za-z0-9_-]+$/;

export function parseSubscription(
  value: any
): { ok: true; value: PushSubscriptionInput } | { ok: false; error: string } {
  const invalid = { ok: false as const, error: "La suscripción no es válida." };

  if (!value || typeof value !== "object") return invalid;
  if (!isAllowedPushEndpoint(value.endpoint)) {
    return { ok: false, error: "El servicio de avisos de tu navegador no es compatible." };
  }

  const p256dh = value.keys?.p256dh;
  const auth = value.keys?.auth;
  if (typeof p256dh !== "string" || !BASE64URL.test(p256dh) || p256dh.length < 60 || p256dh.length > 120) {
    return invalid;
  }
  if (typeof auth !== "string" || !BASE64URL.test(auth) || auth.length < 16 || auth.length > 40) {
    return invalid;
  }

  return { ok: true, value: { endpoint: value.endpoint, p256dh, auth } };
}

export type PushPayload = { title: string; body: string; tag: string; channelId: string };

// Lo que muestra el aviso. Un mensaje cifrado NUNCA muestra contenido.
export function buildPushPayload(
  input: { senderName: string; text: string; isE2EE: boolean; isAudio?: boolean; channelId: string },
  maxChars = 90
): PushPayload {
  let body: string;

  if (input.isE2EE) {
    body = "Mensaje cifrado";
  } else if (input.isAudio) {
    body = "Nota de voz";
  } else {
    const chars = Array.from((input.text ?? "").replace(/\s+/g, " ").trim());
    body = chars.length > maxChars ? chars.slice(0, maxChars - 1).join("").trimEnd() + "…" : chars.join("");
    if (!body) body = "Mensaje nuevo";
  }

  const title = Array.from((input.senderName ?? "").trim()).slice(0, 60).join("") || "Mensaje nuevo";
  return { title, body, tag: input.channelId, channelId: input.channelId };
}

export type CallPushPayload = {
  kind: "call" | "missed_call";
  title: string;
  body: string;
  tag: string;
  callId: string;
  callType: "voice" | "video";
};

// Aviso de llamada entrante, o de llamada perdida (que reemplaza al anterior porque lleva la misma etiqueta).
export function buildCallPayload(
  kind: "call" | "missed_call",
  input: { callerName: string; callId: string; callType: "voice" | "video" }
): CallPushPayload {
  const name = Array.from((input.callerName ?? "").trim()).slice(0, 60).join("") || "Alguien";
  const safeId = (input.callId ?? "").replace(/[^A-Za-z0-9-]/g, "").slice(0, 64);

  return {
    kind,
    title:
      kind === "call"
        ? input.callType === "video"
          ? `📹 Videollamada de ${name}`
          : `📞 Llamada de ${name}`
        : "Llamada perdida",
    body: kind === "call" ? "Toca para contestar" : `${name} te llamó`,
    tag: `call-${safeId}`,
    callId: safeId,
    callType: input.callType === "video" ? "video" : "voice",
  };
}

// El "topic" del servicio de avisos reemplaza el aviso pendiente del mismo canal.
// Debe tener máximo 32 caracteres seguros.
export function topicFor(channelId: string): string {
  return channelId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "jcv";
}

// Evita avisar varias veces seguidas a la misma persona por el mismo canal.
export function createThrottle(gapMs: number, now: () => number = Date.now) {
  const seen = new Map<string, number>();

  return {
    // true = hay que OMITIR (ya se avisó hace poco); false = avisar (y se anota)
    hit(key: string): boolean {
      const t = now();
      if (seen.size > 5000) {
        for (const [k, at] of seen) if (t - at >= gapMs) seen.delete(k);
      }
      const last = seen.get(key);
      if (last !== undefined && t - last < gapMs) return true;
      seen.set(key, t);
      return false;
    },
    size: () => seen.size,
  };
                                    }
