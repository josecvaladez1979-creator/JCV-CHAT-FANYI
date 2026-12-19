// ========================================================
// REGLAS PURAS DEL SALDO (sin base de datos, fáciles de probar)
// ========================================================

export const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Un saldo vence en el instante exacto de su fecha de vencimiento.
export function isExpired(expiresAt: Date | null, now: Date): boolean {
  return expiresAt !== null && expiresAt.getTime() <= now.getTime();
}

// Nueva fecha de vencimiento al recargar:
// - Si el saldo anterior ya venció, empieza de cero con la vigencia del paquete.
// - Si sigue vigente, se queda con la MAYOR entre la fecha actual y la del paquete
//   (comprar un paquete corto nunca acorta un saldo con más vigencia).
export function nextExpiry(
  current: Date | null,
  now: Date,
  validityDays: number
): Date {
  if (!Number.isInteger(validityDays) || validityDays <= 0) {
    throw new RangeError("La vigencia debe ser un número entero de días.");
  }

  const fromPack = new Date(now.getTime() + validityDays * MS_PER_DAY);

  if (
    current !== null &&
    current.getTime() > now.getTime() &&
    current.getTime() > fromPack.getTime()
  ) {
    return current;
  }

  return fromPack;
}

// Costo proporcional por caracteres, en centavos enteros.
// Mínimo 1 centavo. Aritmética entera para no depender de decimales.
export function textCostCents(chars: number, centsPer1kChars: number): number {
  if (!Number.isSafeInteger(chars) || chars <= 0) {
    throw new RangeError("La cantidad de caracteres debe ser un entero positivo.");
  }
  if (!Number.isSafeInteger(centsPer1kChars) || centsPer1kChars <= 0) {
    throw new RangeError("La tarifa debe ser un entero positivo en centavos.");
  }

  const numerator = chars * centsPer1kChars;
  return Math.max(1, Math.floor((numerator + 999) / 1000));
}

// -------------------- Audio --------------------
// La duración que manda el navegador no se acepta a ciegas: ningún audio de voz razonable pesa más de
// 128 kbps, así que un archivo grande que "dura 1 segundo" se cobra por lo que realmente puede durar.
export const MAX_BILLABLE_AUDIO_SECONDS = 120;

export function effectiveAudioSeconds(claimedSeconds: unknown, byteLength: number): number {
  const claimed = typeof claimedSeconds === "number" && Number.isFinite(claimedSeconds) ? Math.round(claimedSeconds) : 0;
  const floor = Number.isFinite(byteLength) && byteLength > 0 ? Math.ceil((byteLength * 8) / 128_000) : 0;
  return Math.min(MAX_BILLABLE_AUDIO_SECONDS, Math.max(1, claimed, floor));
}

// Costo proporcional por segundo, en centavos enteros. Mínimo 1 centavo.
export function audioCostCents(seconds: number, centsPerMin: number): number {
  if (!Number.isSafeInteger(seconds) || seconds <= 0) {
    throw new RangeError("Los segundos deben ser un entero positivo.");
  }
  if (!Number.isSafeInteger(centsPerMin) || centsPerMin <= 0) {
    throw new RangeError("La tarifa debe ser un entero positivo en centavos.");
  }
  return Math.max(1, Math.floor((seconds * centsPerMin + 59) / 60));
}
