/* Alerts service worker (AR-2.8): shows push alerts and opens their link.
   Plain JS served as is, so the brand name and icon are written out here (D-064). */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: 'Be Everywhere', body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Be Everywhere', {
      body: data.body || '',
      icon: '/icon-192.png',
      tag: data.tag,
      data: { url: data.url || '/postonce/failures' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/postonce/failures', self.location.origin);
  // only open pages of this app
  const url = target.origin === self.location.origin ? target.href : new URL('/postonce/failures', self.location.origin).href;
  event.waitUntil(self.clients.openWindow(url));
});
