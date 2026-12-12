/* Service worker mínimo de JCV CHATFĀNYÌ: solo avisos del sistema.
   NO guarda archivos en caché: no puede dejar versiones viejas de la aplicación. */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Para los avisos con la aplicación CERRADA (notificaciones "push"), que llegarán en otra etapa.
// Si la aplicación está a la vista no se muestra nada: ya suena dentro de ella.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = {};
  }

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (windows.some((w) => w.visibilityState === 'visible')) return;

      await self.registration.showNotification(data.title || 'JCV CHATFĀNYÌ', {
        body: data.body || '',
        tag: data.tag || 'jcv',
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        data: { channelId: data.channelId || null },
        renotify: true,
      });
    })()
  );
});

// Al tocar el aviso: se abre la aplicación en ese canal (o se trae al frente si ya está abierta).
self.addEventListener('notificationclick', (event) => {
  const channelId = event.notification.data && event.notification.data.channelId;
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const w of windows) {
        if ('focus' in w) {
          await w.focus();
          if (channelId) w.postMessage({ type: 'open-channel', channelId });
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(channelId ? '/join/' + encodeURIComponent(channelId) : '/');
      }
    })()
  );
});
