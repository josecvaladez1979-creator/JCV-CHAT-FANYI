import { api } from '../services/api';

// ========================================================
// AVISOS CON LA APLICACIÓN CERRADA (notificaciones push) — lado del teléfono
// ========================================================

export type PushStatus = 'unsupported' | 'denied' | 'off' | 'on';

// La llave pública llega en base64 "seguro para direcciones"; el navegador la pide en bytes.
export function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export interface PushEnv {
  win: any;
  nav: any;
  Notif: any;
  client: Pick<typeof api, 'getPushPublicKey' | 'subscribePush' | 'unsubscribePush'>;
}

function defaultEnv(): PushEnv {
  return { win: window, nav: navigator, Notif: typeof Notification !== 'undefined' ? Notification : undefined, client: api };
}

export function pushSupported(env: PushEnv = defaultEnv()): boolean {
  return Boolean(env.nav?.serviceWorker && 'PushManager' in env.win && env.Notif);
}

// El registro del servicio puede tardar o no existir: no se espera sin fin.
async function readyRegistration(env: PushEnv, ms = 10_000): Promise<any> {
  return Promise.race([
    env.nav.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error('El servicio de avisos no está listo.')), ms)),
  ]);
}

export async function getPushStatus(env: PushEnv = defaultEnv()): Promise<PushStatus> {
  if (!pushSupported(env)) return 'unsupported';
  if (env.Notif.permission === 'denied') return 'denied';
  try {
    const registration = await readyRegistration(env, 3000);
    const sub = await registration.pushManager.getSubscription();
    return sub ? 'on' : 'off';
  } catch {
    return 'off';
  }
}

export async function enablePush(env: PushEnv = defaultEnv()): Promise<{ ok: boolean; message?: string }> {
  if (!pushSupported(env)) return { ok: false, message: 'Tu navegador no admite avisos con la aplicación cerrada.' };

  // El permiso se pide aquí: debe venir de un toque de la persona.
  let permission = env.Notif.permission;
  if (permission === 'default') permission = await env.Notif.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, message: 'No diste permiso para los avisos. Puedes activarlo en los ajustes de este sitio.' };
  }

  try {
    const registration = await readyRegistration(env);
    const publicKey = await env.client.getPushPublicKey();

    // Se empieza de cero: si las llaves del servidor cambiaron alguna vez, una suscripción
    // vieja dejaría de funcionar sin avisar.
    const existing = await registration.pushManager.getSubscription();
    if (existing) await existing.unsubscribe();

    const sub = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
    try {
      await env.client.subscribePush(sub.toJSON());
    } catch (error) {
      // Si el servidor no guardó el aparato, tampoco debe quedar "activado" aquí: se vería en verde
      // pero nunca llegaría un aviso con la aplicación cerrada.
      await sub.unsubscribe().catch(() => {});
      throw error;
    }
    return { ok: true };
  } catch (error: any) {
    return { ok: false, message: error?.message || 'No se pudieron activar los avisos.' };
  }
}

export async function disablePush(env: PushEnv = defaultEnv()): Promise<void> {
  try {
    const registration = await readyRegistration(env, 3000);
    const sub = await registration.pushManager.getSubscription();
    if (!sub) return;
    await env.client.unsubscribePush(sub.endpoint).catch(() => {});
    await sub.unsubscribe();
  } catch {
    // si no hay nada que quitar, está bien
  }
}

// Al iniciar sesión: si este aparato ya tiene avisos, se vuelven a ligar a la cuenta actual.
// Así, si cambias de cuenta en el mismo teléfono, los avisos llegan a la correcta.
export async function currentPushEndpoint(env: PushEnv = defaultEnv()): Promise<{ endpoint: string; json: any } | null> {
  try {
    if (!pushSupported(env)) return null;
    const registration = await readyRegistration(env, 5000);
    const sub = await registration.pushManager.getSubscription();
    return sub ? { endpoint: sub.endpoint, json: sub.toJSON() } : null;
  } catch {
    return null;
  }
}

export async function syncPushSubscription(env: PushEnv = defaultEnv()): Promise<void> {
  try {
    if (!pushSupported(env) || env.Notif.permission !== 'granted') return;
    const registration = await readyRegistration(env, 5000);
    const sub = await registration.pushManager.getSubscription();
    if (sub) await env.client.subscribePush(sub.toJSON());
  } catch {
    // es un ajuste silencioso: si falla, no se molesta a nadie
  }
}
