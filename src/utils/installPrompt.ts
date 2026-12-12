// Estado de "instalar la aplicación", COMPARTIDO por toda la aplicación.
// Antes cada componente escuchaba por su cuenta el aviso del navegador, que llega UNA sola
// vez: si llegaba antes de que el componente existiera, el botón de instalar nunca salía.
// Aquí se escucha desde que carga el programa y todos leen lo mismo.

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export interface InstallState {
  deferred: BeforeInstallPromptEvent | null;
  installed: boolean;
  ios: boolean;
}

function detectInstalled(win: any): boolean {
  try {
    return (
      win.matchMedia?.('(display-mode: standalone)').matches === true ||
      win.matchMedia?.('(display-mode: fullscreen)').matches === true ||
      win.navigator?.standalone === true
    );
  } catch {
    return false;
  }
}

function detectIOS(win: any): boolean {
  return /iphone|ipad|ipod/.test(String(win.navigator?.userAgent ?? '').toLowerCase());
}

let state: InstallState = { deferred: null, installed: false, ios: false };
const listeners = new Set<() => void>();
let started = false;

function setState(patch: Partial<InstallState>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function getInstallState(): InstallState {
  return state;
}

export function subscribeInstall(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Se llama una sola vez al cargar (el segundo llamado no hace nada).
export function startInstallCapture(win: any = typeof window !== 'undefined' ? window : undefined): void {
  if (!win || started) return;
  started = true;

  state = { deferred: null, installed: detectInstalled(win), ios: detectIOS(win) };

  win.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault(); // se guarda para mostrar nuestro propio botón
    setState({ deferred: e as BeforeInstallPromptEvent });
  });
  win.addEventListener('appinstalled', () => setState({ installed: true, deferred: null }));
}

export async function promptInstall(): Promise<boolean> {
  const event = state.deferred;
  if (!event) return false;

  await event.prompt();
  const { outcome } = await event.userChoice;
  if (outcome === 'accepted') {
    setState({ installed: true, deferred: null });
    return true;
  }
  return false;
}

// Solo para pruebas.
export function resetInstallStateForTests(): void {
  started = false;
  state = { deferred: null, installed: false, ios: false };
  listeners.clear();
}

startInstallCapture();
