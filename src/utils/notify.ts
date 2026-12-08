// Aviso de mensajes nuevos: sonido, vibración, número en el título y avisos del sistema.
// Todo lo que toca el navegador se pide al momento de usarse (así este archivo también
// se puede probar fuera del navegador).

const SOUND_KEY = 'jcv_sound';
const MIN_GAP_MS = 800; // varios mensajes seguidos suenan una sola vez

// ---------- Formato del aviso (sin navegador) ----------

export interface IncomingLike {
  senderName: string;
  text: string;
  isE2EE: boolean;
  isAudio?: boolean;
  translations?: Record<string, string>;
}

// Qué dice el aviso. Un mensaje cifrado NUNCA muestra su contenido (ni lo tiene en claro).
export function describeIncoming(
  m: IncomingLike,
  viewerLanguage: string,
  maxChars = 90
): { title: string; body: string } {
  let body: string;

  if (m.isE2EE) {
    body = 'Mensaje cifrado';
  } else if (m.isAudio) {
    body = 'Nota de voz';
  } else {
    const raw = (m.translations?.[viewerLanguage] ?? m.text ?? '').replace(/\s+/g, ' ').trim();
    const chars = Array.from(raw); // por letras reales: un emoji no se corta a la mitad
    body = chars.length > maxChars ? chars.slice(0, maxChars - 1).join('').trimEnd() + '…' : raw;
    if (!body) body = 'Mensaje nuevo';
  }

  const title = Array.from((m.senderName || '').trim()).slice(0, 60).join('') || 'Mensaje nuevo';
  return { title, body };
}

// ---------- Sonido ----------

let audioCtx: AudioContext | null = null;
let unlockInstalled = false;
let lastSoundAt = 0;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = (window as any).AudioContext || (window as any).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) audioCtx = new Ctor();
  return audioCtx;
}

// Los navegadores no dejan sonar nada hasta que la persona toca la pantalla una vez.
// Por eso se "despierta" el audio con el primer toque.
export function installAudioUnlock(): void {
  if (typeof window === 'undefined' || unlockInstalled) return;
  unlockInstalled = true;

  const unlock = () => {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') void ctx.resume();
  };
  for (const eventName of ['pointerdown', 'touchend', 'keydown', 'click']) {
    window.addEventListener(eventName, unlock, { passive: true });
  }
}

export function getSoundEnabled(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSoundEnabled(on: boolean): void {
  try {
    localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');
  } catch {
    // almacenamiento bloqueado: se queda el valor por defecto
  }
}

// Dos notas cortas y suaves. Devuelve true si el audio estaba listo para sonar.
export function playReceiveSound(force = false): boolean {
  if (!force && !getSoundEnabled()) return false;

  const ctx = getAudioContext();
  if (!ctx) return false;
  if (ctx.state === 'suspended') void ctx.resume();

  const start = ctx.currentTime + 0.02;
  const note = (frequency: number, at: number, duration: number) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.18, at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(at);
    osc.stop(at + duration + 0.02);
  };

  note(880, start, 0.14);
  note(1318.5, start + 0.12, 0.22);
  return ctx.state === 'running';
}

export function vibrateReceive(): void {
  try {
    if (typeof navigator !== 'undefined') navigator.vibrate?.([60, 40, 60]);
  } catch {
    // no todos los teléfonos vibran
  }
}

// ---------- Mensajes sin leer: número en el título de la pestaña ----------

let unread = 0;
let baseTitle: string | null = null;

function applyTitle(): void {
  if (typeof document === 'undefined') return;
  if (baseTitle === null) baseTitle = document.title.replace(/^\(\d+\)\s*/, '');
  document.title = unread > 0 ? `(${unread}) ${baseTitle}` : baseTitle;
}

export function getUnread(): number {
  return unread;
}

export function bumpUnread(): void {
  unread += 1;
  applyTitle();
  try {
    (navigator as any).setAppBadge?.(unread);
  } catch {
    // insignia no disponible
  }
}

export function clearUnread(): void {
  if (unread === 0) return;
  unread = 0;
  applyTitle();
  try {
    (navigator as any).clearAppBadge?.();
  } catch {
    // insignia no disponible
  }
}

// Al volver a la aplicación se borra el número.
export function installVisibilityReset(): void {
  if (typeof document === 'undefined') return;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') clearUnread();
  });
  window.addEventListener('focus', clearUnread);
}

// ---------- Avisos del sistema (la barra de notificaciones del teléfono) ----------

export type NotifPermission = 'granted' | 'denied' | 'default' | 'unsupported';

export function notificationPermission(): NotifPermission {
  if (typeof window === 'undefined' || !('Notification' in window) || !('serviceWorker' in navigator)) {
    return 'unsupported';
  }
  return Notification.permission as NotifPermission;
}

// Debe llamarse desde un toque de la persona (un botón): si no, el navegador la ignora.
export async function requestNotificationPermission(): Promise<NotifPermission> {
  if (notificationPermission() === 'unsupported') return 'unsupported';
  try {
    return (await Notification.requestPermission()) as NotifPermission;
  } catch {
    return notificationPermission();
  }
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js');
  } catch {
    return null;
  }
}

export async function showSystemNotification(info: {
  title: string;
  body: string;
  tag: string;
  channelId?: string;
}): Promise<boolean> {
  if (notificationPermission() !== 'granted') return false;
  try {
    const registration = await navigator.serviceWorker.ready;
    await registration.showNotification(info.title, {
      body: info.body,
      tag: info.tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { channelId: info.channelId ?? null },
      renotify: true,
    } as NotificationOptions);
    return true;
  } catch {
    return false;
  }
}

// ---------- Todo junto ----------

export function announceIncoming(
  msg: IncomingLike & { channelId: string },
  viewerLanguage: string,
  now: number = Date.now()
): void {
  if (now - lastSoundAt >= MIN_GAP_MS) {
    lastSoundAt = now;
    playReceiveSound();
    vibrateReceive();
  }

  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    bumpUnread();
    void showSystemNotification({
      ...describeIncoming(msg, viewerLanguage),
      tag: msg.channelId,
      channelId: msg.channelId,
    });
  }
    }
