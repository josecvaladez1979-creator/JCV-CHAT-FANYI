// ========================================================
// NOTAS DE VOZ — reglas puras (sin base de datos ni red)
// Los audios viven en Cloudflare R2 (bucket PRIVADO) y se borran solos a los 4 días.
// En la base de datos solo queda la clave del archivo, guardada en la columna
// `audioBase64` con el prefijo "r2:" (así no hace falta cambiar el esquema).
// ========================================================

// Transcripción y traducción de las notas de voz (con saldo de quien la envía). false = apagadas.
export const AUDIO_TRANSLATION_ENABLED = true;

export const AUDIO_RETENTION_DAYS = 4;
export const AUDIO_KEY_PREFIX = "voice/";
export const STORED_PREFIX = "r2:";

// Una nota de voz de hasta 2 minutos a 32 kbps pesa ~480 KB. El tope deja margen.
export const MAX_AUDIO_BYTES = 1_100_000;
export const MIN_AUDIO_BYTES = 100;
export const MAX_AUDIO_SECONDS = 120;
export const DAILY_AUDIO_LIMIT = 100; // notas de voz por persona cada 24 horas

export type AudioExt = "webm" | "ogg" | "m4a" | "mp3";
export type AudioKind = { mime: string; ext: AudioExt };

const KINDS: Record<AudioExt, AudioKind> = {
  webm: { mime: "audio/webm", ext: "webm" },
  ogg: { mime: "audio/ogg", ext: "ogg" },
  m4a: { mime: "audio/mp4", ext: "m4a" },
  mp3: { mime: "audio/mpeg", ext: "mp3" },
};

// Se mira el CONTENIDO real del archivo, no lo que diga el navegador: así el bucket
// no sirve para guardar otra cosa que no sea audio.
export function sniffAudio(buf: Uint8Array): AudioKind | null {
  if (buf.length < 12) return null;
  const b = buf;

  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return KINDS.webm; // Matroska/WebM
  if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return KINDS.ogg; // "OggS"
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return KINDS.m4a; // "ftyp" (Safari/iPhone)
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return KINDS.mp3; // "ID3"
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return KINDS.mp3; // marco MPEG/AAC
  return null;
}

export type DecodedAudio = { ok: true; bytes: Buffer; kind: AudioKind } | { ok: false; error: string };

export function decodeAudioInput(input: unknown): DecodedAudio {
  if (typeof input !== "string" || input.length === 0) {
    return { ok: false, error: "El audio no es válido." };
  }

  // "data:audio/webm;codecs=opus;base64,AAAA…" → solo la parte base64
  const match = /^data:[^,]*;base64,/i.exec(input);
  const b64 = match ? input.slice(match[0].length) : input;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    return { ok: false, error: "El audio no tiene un formato válido." };
  }

  const bytes = Buffer.from(b64, "base64");
  if (bytes.length < MIN_AUDIO_BYTES) return { ok: false, error: "El audio está vacío." };
  if (bytes.length > MAX_AUDIO_BYTES) return { ok: false, error: "El audio es demasiado grande." };

  const kind = sniffAudio(bytes);
  if (!kind) return { ok: false, error: "El archivo no es un audio compatible." };

  return { ok: true, bytes, kind };
}

export function makeAudioKey(uniqueId: string, kind: AudioKind): string {
  return `${AUDIO_KEY_PREFIX}${uniqueId}.${kind.ext}`;
}

export function storedValue(key: string): string {
  return STORED_PREFIX + key;
}

const KEY_PATTERN = /^voice\/[A-Za-z0-9-]{8,64}\.(webm|ogg|m4a|mp3)$/;

// Devuelve la clave de R2 si la columna guarda una; null si no (o si no es válida).
export function keyFromStored(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value.startsWith(STORED_PREFIX)) return null;
  const key = value.slice(STORED_PREFIX.length);
  return KEY_PATTERN.test(key) ? key : null;
}

export function mimeForKey(key: string): string {
  const ext = key.slice(key.lastIndexOf(".") + 1) as AudioExt;
  return KINDS[ext]?.mime ?? "application/octet-stream";
}

export function audioCutoff(now: Date = new Date(), days: number = AUDIO_RETENTION_DAYS): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}
