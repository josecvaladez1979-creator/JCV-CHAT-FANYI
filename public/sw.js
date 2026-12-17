/* Service worker mínimo de JCV CHATFĀNYÌ: solo avisos del sistema.
   NO guarda archivos en caché: no puede dejar versiones viejas de la aplicación. */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Avisos con la aplicación CERRADA (notificaciones "push"): mensajes nuevos y llamadas.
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

      // Llamada entrante: se queda en pantalla y vibra hasta que se toca (máximo 55 s).
      if (data.kind === 'call') {
        await self.registration.showNotification(data.title || 'Llamada entrante', {
          body: data.body || 'Toca para contestar',
          tag: data.tag || 'jcv-call',
          icon: '/icon-192.png',
          badge: '/icon-192.png',
          data: { kind: 'call', callId: data.callId || null },
          renotify: true,
          requireInteraction: true,
          vibrate: [400, 200, 400, 200, 400, 200, 400],
        });

        // La llamada vence a los 60 s en el servidor: el timbre no debe quedarse para siempre.
        await new Promise((resolve) => setTimeout(resolve, 55000));
        const shown = await self.registration.getNotifications({ tag: data.tag || 'jcv-call' });
        shown.forEach((n) => {
          if (n.data && n.data.kind === 'call') n.close();
        });
        return;
      }

      // Llamada perdida: reemplaza el aviso de llamada (misma etiqueta), sin sonar de nuevo.
      if (data.kind === 'missed_call') {
        await self.registration.showNotification(data.title || 'Llamada perdida', {
          body: data.body || '',
          tag: data.tag || 'jcv-call',
          icon: '/icon-192.png',
          badge: '/icon-192.png',
          data: { kind: 'missed_call' },
        });
        return;
      }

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

// Al tocar el aviso: se abre la aplicación (en ese canal, o contestando la llamada) o se trae al frente si ya está abierta.
self.addEventListener('notificationclick', (event) => {
  const info = event.notification.data || {};
  const channelId = info.channelId;
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const w of windows) {
        if ('focus' in w) {
          await w.focus();
          if (info.kind === 'call') w.postMessage({ type: 'check-call' });
          else if (channelId) w.postMessage({ type: 'open-channel', channelId });
          return;
        }
      }
      if (self.clients.openWindow) {
        // Al abrirse, la aplicación pregunta sola si hay una llamada esperando.
        await self.clients.openWindow(info.kind === 'call' || info.kind === 'missed_call' ? '/' : channelId ? '/join/' + encodeURIComponent(channelId) : '/');
      }
    })()
  );
});
