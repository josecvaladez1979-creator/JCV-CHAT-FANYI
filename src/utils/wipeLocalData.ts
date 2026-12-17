// Borra TODO lo que esta aplicación guardó en este aparato: sesión, cookies, almacenamiento,
// caché, avisos push, aplicación instalada (service worker) y bases locales.
// Cada paso tiene límite de tiempo y nunca detiene a los demás.

const withTimeout = <T,>(work: Promise<T>, ms = 4000): Promise<T | undefined> =>
  Promise.race([work, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]);

export async function wipeLocalData(): Promise<void> {
  try {
    localStorage.clear();
  } catch {
    /* sin acceso: se sigue */
  }
  try {
    sessionStorage.clear();
  } catch {
    /* sin acceso: se sigue */
  }

  // Cookies que el navegador deja leer a la página (la de sesión es privada y la borra el servidor).
  try {
    const host = window.location.hostname;
    for (const part of document.cookie.split(';')) {
      const name = part.split('=')[0]?.trim();
      if (!name) continue;
      for (const domain of ['', `; domain=${host}`, `; domain=.${host}`]) {
        document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${domain}`;
      }
    }
  } catch {
    /* sin acceso: se sigue */
  }

  // Aplicación instalada y avisos push.
  try {
    if ('serviceWorker' in navigator) {
      const registrations = await withTimeout(navigator.serviceWorker.getRegistrations());
      await withTimeout(
        Promise.all(
          (registrations ?? []).map(async (registration) => {
            try {
              const subscription = await registration.pushManager?.getSubscription();
              await subscription?.unsubscribe();
            } catch {
              /* sin suscripción */
            }
            await registration.unregister();
          })
        )
      );
    }
  } catch {
    /* se sigue */
  }

  // Caché de archivos.
  try {
    if ('caches' in window) {
      const keys = await withTimeout(caches.keys());
      await withTimeout(Promise.all((keys ?? []).map((key) => caches.delete(key))));
    }
  } catch {
    /* se sigue */
  }

  // Bases de datos locales (IndexedDB).
  try {
    const dbs = await withTimeout((indexedDB as any).databases?.() ?? Promise.resolve([]));
    await withTimeout(
      Promise.all(
        ((dbs as { name?: string }[] | undefined) ?? []).map(
          (db) =>
            new Promise<void>((resolve) => {
              if (!db.name) return resolve();
              const request = indexedDB.deleteDatabase(db.name);
              request.onsuccess = request.onerror = request.onblocked = () => resolve();
            })
        )
      )
    );
  } catch {
    /* se sigue */
  }
}

// Vuelve a la pantalla de inicio como si fuera la primera vez.
export function restartApp(): void {
  window.location.replace('/');
}
