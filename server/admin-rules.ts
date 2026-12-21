import { normalizeEmailInput } from "./recovery-rules";

// ========================================================
// HERRAMIENTAS DE ADMINISTRADOR — reglas puras
// ========================================================

export const MAX_GRANT_CENTS = 100_000; // $1,000.00 por regalo
export const DEFAULT_GRANT_DAYS = 30;
export const MAX_GRANT_DAYS = 365;

export type GrantInput =
  | { ok: true; email: string; amountCents: number; validityDays: number; note: string }
  | { ok: false; error: string };

// Acepta pesos como número o texto ("50", "12.50"). Nunca más de 2 decimales.
export function parsePesosToCents(value: unknown): number | null {
  const text = typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

export function parseGrantInput(body: unknown): GrantInput {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;

  const email = normalizeEmailInput(b.email);
  if (!email) return { ok: false, error: "Escribe el correo de la cuenta." };

  const amountCents = parsePesosToCents(b.amountMxn);
  if (amountCents === null) return { ok: false, error: "Escribe el monto en pesos (por ejemplo 50 o 12.50)." };
  if (amountCents > MAX_GRANT_CENTS) {
    return { ok: false, error: `El máximo por regalo es $${(MAX_GRANT_CENTS / 100).toFixed(2)}.` };
  }

  const rawDays = b.validityDays === undefined || b.validityDays === "" ? DEFAULT_GRANT_DAYS : Number(b.validityDays);
  if (!Number.isInteger(rawDays) || rawDays < 1 || rawDays > MAX_GRANT_DAYS) {
    return { ok: false, error: `La vigencia debe ser de 1 a ${MAX_GRANT_DAYS} días.` };
  }

  const note =
    typeof b.note === "string"
      ? b.note.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120)
      : "";

  return { ok: true, email, amountCents, validityDays: rawDays, note };
}

// Modelo que el administrador quiere probar en el laboratorio de traducción.
export function parseModelOverride(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return undefined; // usar los configurados
  return typeof value === "string" && /^[A-Za-z0-9][\w.\-]*(\/[\w.\-]+)?$/.test(value) && value.length <= 100
    ? value
    : null; // inválido
}
