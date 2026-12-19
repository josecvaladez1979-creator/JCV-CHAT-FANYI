// ========================================================
// TRANSCRIPCIÓN DE VOZ (audio → texto)
// Cualquier servicio compatible con la API de OpenAI sirve. Recomendado: Groq (whisper-large-v3-turbo):
// buen español, muy barato y acepta directamente webm, ogg y mp4 (lo que graban Chrome, Firefox y iPhone).
// Variables (Render):
//   ASR_API_KEY    llave del servicio (obligatoria)
//   ASR_BASE_URL   por defecto https://api.groq.com/openai/v1
//   ASR_MODEL      por defecto whisper-large-v3-turbo
// ========================================================

type Env = Record<string, string | undefined>;

export const DEFAULT_ASR_BASE_URL = "https://api.groq.com/openai/v1";
export const DEFAULT_ASR_MODEL = "whisper-large-v3-turbo";
export const MAX_TRANSCRIPT_CHARS = 4000;

export function asrConfig(env: Env = process.env) {
  const apiKey = env.ASR_API_KEY?.trim();
  if (!apiKey || apiKey.length < 8 || /^(tu[-_ ]|your[-_ ]|changeme|xxx)/i.test(apiKey)) return null;
  return {
    apiKey,
    baseUrl: (env.ASR_BASE_URL?.trim() || DEFAULT_ASR_BASE_URL).replace(/\/+$/, ""),
    model: env.ASR_MODEL?.trim() || DEFAULT_ASR_MODEL,
  };
}

// Ayuda al modelo a no confundir el idioma: código de 2 letras (es, en, fr…) o nada.
export function languageHint(code: unknown): string | undefined {
  return typeof code === "string" && /^[a-z]{2}$/.test(code) ? code : undefined;
}

// Whisper, ante silencio o ruido, a veces "inventa" frases de cierre de video. No son lo que dijo la persona.
const PHANTOMS = [
  "gracias por ver el video",
  "gracias por ver",
  "subtitulos realizados por la comunidad de amara.org",
  "subtitulado por la comunidad de amara.org",
  "suscribete al canal",
  "thanks for watching",
  "thank you for watching",
  "please subscribe",
  "subtitles by the amara.org community",
];

const plain = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[¡!¿?.,;:"'()\-–—]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function cleanTranscript(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.replace(/\s+/g, " ").trim().slice(0, MAX_TRANSCRIPT_CHARS);
  if (text.replace(/[^\p{L}\p{N}]/gu, "").length < 2) return null; // vacío o solo signos

  // Solo se descarta si TODO el texto es una de esas frases inventadas.
  const normalized = plain(text);
  if (PHANTOMS.some((p) => normalized === plain(p))) return null;
  return text;
}

const MIME_BY_EXT: Record<string, string> = {
  webm: "audio/webm",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
};

export async function transcribeAudio(
  params: { bytes: Buffer; ext: string; language?: string },
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  const cfg = asrConfig(env);
  if (!cfg) return null;

  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(params.bytes)], { type: MIME_BY_EXT[params.ext] ?? "application/octet-stream" }), `nota.${params.ext}`);
  form.append("model", cfg.model);
  form.append("response_format", "json");
  form.append("temperature", "0");
  const lang = languageHint(params.language);
  if (lang) form.append("language", lang);

  try {
    const res = await fetchImpl(`${cfg.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      console.error("[transcripción] el proveedor respondió:", res.status);
      return null;
    }
    const data = (await res.json()) as { text?: unknown };
    return cleanTranscript(data.text);
  } catch (error) {
    console.error("[transcripción] no se pudo contactar al proveedor:", error instanceof Error ? error.name : "error");
    return null;
  }
}
