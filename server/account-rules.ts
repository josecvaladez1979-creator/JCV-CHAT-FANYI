import { keyFromStored } from "./audio-rules";

// ========================================================
// ELIMINAR CUENTA — reglas puras (sin base de datos)
// ========================================================

export const DELETE_CONFIRM_WORD = "ELIMINAR";

export type DeleteRequest = { ok: true; password: string } | { ok: false; error: string };

export function validateDeleteRequest(body: unknown): DeleteRequest {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;

  if (typeof b.password !== "string" || b.password.length === 0 || b.password.length > 1024) {
    return { ok: false, error: "Escribe tu contraseña para confirmar." };
  }
  if (typeof b.confirm !== "string" || b.confirm.trim().toUpperCase() !== DELETE_CONFIRM_WORD) {
    return { ok: false, error: `Escribe ${DELETE_CONFIRM_WORD} para confirmar.` };
  }
  return { ok: true, password: b.password };
}

// Un canal que creó la persona solo se borra si ya nadie más lo usa y no es el canal general.
// Si hay más miembros, el canal sigue (sin dueño) para no quitarles su conversación.
export function decideChannelFate(
  channel: { name: string; memberIds: string[] },
  userId: string,
  defaultChannelName: string
): "delete" | "keep" {
  if (channel.name === defaultChannelName) return "keep";
  return channel.memberIds.every((id) => id === userId) ? "delete" : "keep";
}

export function collectAudioKeys(rows: { audioBase64?: string | null }[]): string[] {
  const keys = new Set<string>();
  for (const row of rows) {
    const key = keyFromStored(row.audioBase64);
    if (key) keys.add(key);
  }
  return [...keys];
}
