// ========================================================
// Servidores para conectar llamadas (STUN/TURN)
// STUN ayuda a que dos teléfonos se encuentren; TURN hace de puente cuando la red
// (datos móviles, wifi con firewall) no deja conectar directo. El audio y el video
// siguen cifrados de punta a punta: el puente no puede escucharlos ni guardarlos.
// Con las variables de Cloudflare se piden credenciales TURN que caducan solas.
// Sin ellas, la app usa solo STUN (funciona en muchas redes, no en todas).
// ========================================================

export type IceServer = { urls: string | string[]; username?: string; credential?: string };

export const FALLBACK_ICE_SERVERS: IceServer[] = [
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] },
];

// Las credenciales deben durar más que la llamada más larga (3 horas) con margen.
const TURN_TTL_SECONDS = 3 * 60 * 60 + 600;
const TURN_API = "https://rtc.live.cloudflare.com/v1/turn/keys";

// Valida lo que contesta Cloudflare y quita el puerto 53, que los navegadores bloquean.
export function normalizeIceServers(payload: unknown): IceServer[] | null {
  if (typeof payload !== "object" || payload === null) return null;
  const raw = (payload as { iceServers?: unknown }).iceServers;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];

  const out: IceServer[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as { urls?: unknown; username?: unknown; credential?: unknown };
    const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls]).filter(
      (u): u is string => typeof u === "string" && /^(stun|turn|turns):/.test(u) && !/:53(\?|$)/.test(u)
    );
    if (urls.length === 0) continue;

    const server: IceServer = { urls };
    if (typeof entry.username === "string" && typeof entry.credential === "string") {
      server.username = entry.username;
      server.credential = entry.credential;
    }
    out.push(server);
  }
  return out.length > 0 ? out : null;
}

export async function getIceServers(): Promise<{ iceServers: IceServer[]; relay: boolean }> {
  const keyId = process.env.CLOUDFLARE_TURN_KEY_ID?.trim();
  const token = process.env.CLOUDFLARE_TURN_API_TOKEN?.trim();
  if (!keyId || !token) return { iceServers: FALLBACK_ICE_SERVERS, relay: false };

  try {
    const res = await fetch(`${TURN_API}/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      console.error(`[llamadas] Cloudflare TURN respondió ${res.status}. Se usa solo STUN.`);
      return { iceServers: FALLBACK_ICE_SERVERS, relay: false };
    }
    const servers = normalizeIceServers(await res.json());
    if (!servers) {
      console.error("[llamadas] Cloudflare TURN devolvió un formato inesperado. Se usa solo STUN.");
      return { iceServers: FALLBACK_ICE_SERVERS, relay: false };
    }
    return { iceServers: servers, relay: servers.some((s) => s.credential !== undefined) };
  } catch (err) {
    console.error("[llamadas] No se pudo pedir TURN a Cloudflare:", err instanceof Error ? err.message : "error");
    return { iceServers: FALLBACK_ICE_SERVERS, relay: false };
  }
}
