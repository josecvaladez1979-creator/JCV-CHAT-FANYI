import { TARIFFS } from "./catalog";
import { AUDIO_TRANSLATION_ENABLED, keyFromStored } from "./audio-rules";
import { getAudio, isAudioStorageConfigured } from "./audio-storage";
import { languageName, targetLanguages } from "./chat-rules";
import { asrConfig, transcribeAudio } from "./transcription-provider";
import { translateWithProvider, translationAvailable } from "./translation-provider";
import { audioCostCents, effectiveAudioSeconds } from "./wallet-rules";

// ========================================================
// NOTAS DE VOZ: transcripción + traducción
// Igual que el texto: paga quien envía, solo si en el canal hay personas con otro idioma.
// Si todos hablan el mismo idioma la nota es gratis y no pasa por ninguna IA.
// El cargo se descuenta primero y se devuelve si algo falla. La transcripción y las traducciones se
// guardan en el propio mensaje, así que se borran junto con él (a los 4 días).
// ========================================================

export type VoiceMessage = {
  id: string;
  channelId: string;
  senderId: string;
  text: string;
  originalText: string | null;
  isE2EE: boolean;
  isAudio: boolean;
  audioBase64: string | null;
  audioDuration: number | null;
  sourceLanguage: string;
  translations: unknown;
};

// Las piezas externas van como parámetro para poder probar todo el recorrido sin base de datos ni IA.
export interface VoicePorts {
  available(): boolean;
  loadMessage(id: string): Promise<VoiceMessage | null>;
  memberLanguages(channelId: string): Promise<string[]>;
  fetchAudio(key: string): Promise<Buffer | null>;
  debit(userId: string, cents: number, meta: Record<string, unknown>): Promise<{ ok: true; transactionId: string } | { ok: false }>;
  refund(transactionId: string): Promise<unknown>;
  transcribe(args: { bytes: Buffer; ext: string; language: string }): Promise<string | null>;
  translate(args: { source: string; target: string; text: string }): Promise<string | null>;
  save(id: string, data: { originalText: string; translations: Record<string, string> }): Promise<void>;
  announce(msg: VoiceMessage, payload: { messageId: string; translations: Record<string, string>; originalText: string }): Promise<void>;
}

export type VoiceOutcome =
  | { status: "unavailable" | "skipped" | "no_targets" | "no_balance" | "failed" }
  | { status: "done"; languages: string[]; chargedCents: number };

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function runVoiceTranslation(messageId: string, ports: VoicePorts): Promise<VoiceOutcome> {
  if (!ports.available()) return { status: "unavailable" };

  const msg = await ports.loadMessage(messageId);
  if (!msg || !msg.isAudio || msg.isE2EE) return { status: "skipped" };

  // Ya procesada: el texto original deja de ser el aviso "[Nota de voz…]" al guardarse la transcripción.
  if (msg.originalText && msg.originalText !== msg.text) return { status: "skipped" };

  const key = keyFromStored(msg.audioBase64);
  if (!key) return { status: "skipped" };

  const targets = targetLanguages(await ports.memberLanguages(msg.channelId), msg.sourceLanguage);
  if (targets.length === 0) return { status: "no_targets" };

  const bytes = await ports.fetchAudio(key);
  if (!bytes) return { status: "skipped" }; // ya venció o se borró

  const seconds = effectiveAudioSeconds(msg.audioDuration, bytes.length);
  const cost = audioCostCents(seconds, TARIFFS.audioTranslatedCentsPerMin);

  const charge = await ports.debit(msg.senderId, cost, { messageId, seconds, languages: targets.length });
  if (charge.ok === false) return { status: "no_balance" };

  const ext = key.slice(key.lastIndexOf(".") + 1);
  const transcript = await ports.transcribe({ bytes, ext, language: msg.sourceLanguage });
  if (!transcript) {
    await ports.refund(charge.transactionId);
    return { status: "failed" };
  }

  const results = await mapLimit(targets, 4, async (lang) => ({
    lang,
    text: await ports.translate({ source: languageName(msg.sourceLanguage), target: languageName(lang), text: transcript }),
  }));

  const translations: Record<string, string> = {};
  for (const r of results) if (r.text) translations[r.lang] = r.text;

  if (Object.keys(translations).length === 0) {
    await ports.refund(charge.transactionId);
    return { status: "failed" };
  }

  const existing =
    msg.translations && typeof msg.translations === "object" && !Array.isArray(msg.translations)
      ? (msg.translations as Record<string, string>)
      : {};

  await ports.save(msg.id, { originalText: transcript, translations: { ...existing, ...translations } });
  await ports.announce(msg, { messageId: msg.id, translations, originalText: transcript });

  return { status: "done", languages: Object.keys(translations), chargedCents: cost };
}

export function voiceTranslationAvailable(): boolean {
  return AUDIO_TRANSLATION_ENABLED && translationAvailable() && asrConfig() !== null && isAudioStorageConfigured();
}

// Piezas reales. Se cargan al usarse para que este archivo no dependa de la base de datos al importarlo.
async function realPorts(): Promise<VoicePorts> {
  const { prisma } = await import("./db");
  const chat = await import("./chat-service");
  const wallet = await import("./wallet");
  const { UsageFeature } = await import("@prisma/client");

  return {
    available: voiceTranslationAvailable,
    loadMessage: (id) =>
      prisma.message.findUnique({
        where: { id },
        select: {
          id: true,
          channelId: true,
          senderId: true,
          text: true,
          originalText: true,
          isE2EE: true,
          isAudio: true,
          audioBase64: true,
          audioDuration: true,
          sourceLanguage: true,
          translations: true,
        },
      }),
    memberLanguages: async (channelId) =>
      (
        await prisma.user.findMany({
          where: { channelMemberships: { some: { channelId } } },
          select: { preferredLanguage: true },
        })
      ).map((m) => m.preferredLanguage),
    fetchAudio: getAudio,
    debit: async (userId, cents, meta) => {
      try {
        const r = await wallet.debitWallet({
          userId,
          amountCents: cents,
          feature: UsageFeature.AUDIO_TRANSLATION,
          metadata: meta as any,
        });
        return { ok: true, transactionId: r.transactionId };
      } catch (error) {
        if (error instanceof wallet.InsufficientFundsError) return { ok: false };
        throw error;
      }
    },
    refund: (transactionId) => wallet.refundUsage(transactionId),
    transcribe: (a) => transcribeAudio(a),
    translate: (a) => translateWithProvider(a),
    save: async (id, data) => {
      await prisma.message.update({
        where: { id },
        data: { originalText: data.originalText, translations: data.translations },
      });
    },
    announce: async (msg, payload) => {
      const channel = await prisma.channel.findUnique({ where: { id: msg.channelId }, select: chat.channelSelect });
      if (channel) await chat.emitToChannel(channel, "message_translated", payload);
    },
  };
}

export async function runVoiceTranslationJob(messageId: string): Promise<VoiceOutcome> {
  return runVoiceTranslation(messageId, await realPorts());
}
