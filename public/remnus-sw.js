/*
 * Remnus service worker — reminder notifications (Web Push).
 *
 * Hand-written and deliberately small: it only shows pushed reminders and opens the card
 * when one is tapped. It has no fetch handler, so it never caches or intercepts a page
 * load. Registered at scope "/" by src/lib/pwa/push.ts when the person turns on
 * notifications; payloads come from src/lib/services/reminders.ts as JSON
 * { title, body, url, tag }.
 *
 * Served cookie-less: listed in proxy.ts's matcher and auth.config.ts's public assets.
 */
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Remnus';
  // Every push must show a notification (userVisibleOnly), even an unreadable one.
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      icon: '/icons/icon-192.png',
      tag: typeof data.tag === 'string' ? data.tag : undefined,
      data: { url: typeof data.url === 'string' ? data.url : '/app' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const raw = (event.notification.data && event.notification.data.url) || '/app';
  const target = new URL(raw, self.location.origin);
  // Only ever open our own pages.
  const url = target.origin === self.location.origin ? target.href : new URL('/app', self.location.origin).href;

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      try {
        const focused = await client.focus();
        if ('navigate' in focused) await focused.navigate(url);
        return;
      } catch {
        // A window we cannot focus or steer: open a new one below.
      }
    }
    await self.clients.openWindow(url);
  })());
});
