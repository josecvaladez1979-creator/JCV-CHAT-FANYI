import { LanguageCode } from '../types';

// Código de idioma que entiende el navegador para leer en voz alta.
export const TTS_LANG_MAP: Record<LanguageCode, string> = {
  es: 'es-MX',
  en: 'en-US',
  zh: 'zh-CN',
  ja: 'ja-JP',
  fr: 'fr-FR',
  de: 'de-DE',
  pt: 'pt-BR',
  it: 'it-IT',
  ru: 'ru-RU',
  ko: 'ko-KR',
  ar: 'ar-SA',
  pl: 'pl-PL',
};

const normLang = (l: string) => l.replace('_', '-').toLowerCase();

// Elige la mejor voz instalada: la exacta (es-MX); si no, otra del mismo idioma (en español, es-US,
// es-419 y es-ES primero); si no hay ninguna, nada (el navegador usará su voz por defecto).
export function pickVoice<T extends { lang: string }>(voices: T[], wanted: string): T | undefined {
  const w = normLang(wanted);
  const base = w.split('-')[0];

  const exact = voices.find((v) => normLang(v.lang) === w);
  if (exact) return exact;

  const sameLanguage = voices.filter((v) => normLang(v.lang).split('-')[0] === base);
  if (sameLanguage.length === 0) return undefined;

  if (base === 'es') {
    for (const preferred of ['es-us', 'es-419', 'es-es']) {
      const found = sameLanguage.find((v) => normLang(v.lang) === preferred);
      if (found) return found;
    }
  }
  return sameLanguage[0];
}

// Las voces del navegador se cargan con retraso: la primera vez la lista llega vacía.
// Antes se leía en ese momento y se quedaba sin voz elegida; ahora se espera (máximo 1.5 s).
function loadVoices(timeoutMs = 1500): Promise<SpeechSynthesisVoice[]> {
  const synth = window.speechSynthesis;
  const now = synth.getVoices();
  if (now.length > 0) return Promise.resolve(now);

  return new Promise((resolve) => {
    const done = () => {
      synth.removeEventListener?.('voiceschanged', done);
      clearTimeout(timer);
      resolve(synth.getVoices());
    };
    const timer = setTimeout(done, timeoutMs);
    synth.addEventListener?.('voiceschanged', done);
  });
}

// Qué significa cada error de la voz del aparato, en palabras llanas.
export function ttsErrorMessage(code?: string): string {
  switch (code) {
    case 'not-allowed':
      return 'El navegador bloqueó la voz. Toca la bocina otra vez.';
    case 'language-unavailable':
      return 'Este aparato no tiene voz para ese idioma. Instálala en Ajustes > Administración general > Texto a voz.';
    case 'synthesis-unavailable':
    case 'synthesis-failed':
      return 'Este aparato no tiene un motor de voz disponible. Instala "Texto a voz de Google" o prueba con otro navegador.';
    case 'audio-busy':
    case 'audio-hardware':
      return 'El altavoz está ocupado o no disponible en este momento.';
    default:
      return 'No se pudo leer el mensaje en voz alta.';
  }
}

export const TTS_NOT_STARTED_MESSAGE =
  'Este aparato no empezó a hablar. Revisa el volumen multimedia y que tenga instalado "Texto a voz" (en Android: Ajustes > Administración general > Texto a voz).';

/**
 * Lee un texto en voz alta con la voz del aparato (Web Speech API).
 * Si el aparato no puede hablar, falla CON el motivo (antes quedaba en silencio sin decir nada).
 */
export async function speakText(
  text: string,
  langCode: LanguageCode,
  rate = 1.0,
  options: { startTimeoutMs?: number } = {}
): Promise<void> {
  if (!('speechSynthesis' in window)) {
    throw new Error('Este navegador no puede leer en voz alta.');
  }
  if (!text || !text.trim()) return;

  const synth = window.speechSynthesis;
  synth.cancel();

  const wanted = TTS_LANG_MAP[langCode] || 'es-MX';
  const voice = pickVoice(await loadVoices(), wanted);

  return new Promise<void>((resolve, reject) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = rate;
    utterance.pitch = 1.0;
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    } else {
      utterance.lang = wanted.split('-')[0]; // "es": sin región, para que el aparato use la que tenga
    }

    // Si en unos segundos no empezó a hablar, el aparato no puede (sin motor de voz, volumen en cero…).
    const watchdog = setTimeout(() => {
      synth.cancel();
      reject(new Error(TTS_NOT_STARTED_MESSAGE));
    }, options.startTimeoutMs ?? 4000);

    utterance.onstart = () => clearTimeout(watchdog);
    utterance.onend = () => {
      clearTimeout(watchdog);
      resolve();
    };
    utterance.onerror = (e: any) => {
      clearTimeout(watchdog);
      // Cortarla a propósito no es un error.
      if (e?.error === 'interrupted' || e?.error === 'canceled') resolve();
      else reject(new Error(ttsErrorMessage(e?.error)));
    };
    synth.speak(utterance);
  });
}

/**
 * Synthesizes a subtle notification chime using Web Audio API
 */
export function playNotificationSound(type: 'send' | 'receive' | 'lock') {
  try {
    const ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.connect(gain);
    gain.connect(ctx.destination);

    const now = ctx.currentTime;

    if (type === 'send') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(780, now + 0.12);
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.start(now);
      osc.stop(now + 0.15);
    } else if (type === 'receive') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(650, now);
      osc.frequency.exponentialRampToValueAtTime(920, now + 0.15);
      gain.gain.setValueAtTime(0.15, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      osc.start(now);
      osc.stop(now + 0.22);
    } else {
      // Lock sound
      osc.type = 'sine';
      osc.frequency.setValueAtTime(300, now);
      osc.frequency.setValueAtTime(450, now + 0.08);
      gain.gain.setValueAtTime(0.1, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.start(now);
      osc.stop(now + 0.2);
    }
  } catch (err) {
    // Audio context may be restricted before user gesture
  }
}

/**
 * Voice recorder with live waveform analyser
 */
export class VoiceRecorder {
  private mediaRecorder: MediaRecorder | null = null;
  private audioChunks: Blob[] = [];
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private animationFrameId: number | null = null;
  private startedAt = 0;

  async start(onWaveformData?: (data: number[]) => void): Promise<void> {
    this.audioChunks = [];
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    // 32 kbps basta para la voz y mantiene una nota de 2 minutos en ~480 KB. Cada navegador usa su formato
    // (webm/ogg en Chrome y Firefox, mp4 en iPhone).
    const preferred = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(
      (t) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(t)
    );
    this.mediaRecorder = new MediaRecorder(this.stream, {
      ...(preferred ? { mimeType: preferred } : {}),
      audioBitsPerSecond: 32000,
    });

    this.mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        this.audioChunks.push(event.data);
      }
    };

    this.startedAt = Date.now();
    this.mediaRecorder.start();

    if (onWaveformData) {
      this.audioContext = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 64;
      this.source = this.audioContext.createMediaStreamSource(this.stream);
      this.source.connect(this.analyser);

      const bufferLength = this.analyser.frequencyBinCount;
      const dataArray = new Uint8Array(bufferLength);

      const updateWaveform = () => {
        if (!this.analyser) return;
        this.analyser.getByteFrequencyData(dataArray);
        const normalized = Array.from(dataArray.slice(0, 16)).map((v) => v / 255);
        onWaveformData(normalized);
        this.animationFrameId = requestAnimationFrame(updateWaveform);
      };
      updateWaveform();
    }
  }

  stop(): Promise<{ blob: Blob; base64: string; duration: number }> {
    return new Promise((resolve) => {
      if (this.animationFrameId) {
        cancelAnimationFrame(this.animationFrameId);
      }
      if (this.audioContext) {
        this.audioContext.close();
      }

      if (!this.mediaRecorder) {
        resolve({ blob: new Blob(), base64: '', duration: 0 });
        return;
      }

      this.mediaRecorder.onstop = async () => {
        const type = (this.mediaRecorder?.mimeType || 'audio/webm').split(';')[0];
        const audioBlob = new Blob(this.audioChunks, { type });
        const reader = new FileReader();
        reader.onloadend = () => {
          const base64 = (reader.result as string) || '';
          const duration = Math.max(1, Math.round((Date.now() - this.startedAt) / 1000));
          // Clean up stream tracks
          this.stream?.getTracks().forEach((track) => track.stop());
          resolve({ blob: audioBlob, base64, duration });
        };
        reader.readAsDataURL(audioBlob);
      };

      this.mediaRecorder.stop();
    });
  }
}
