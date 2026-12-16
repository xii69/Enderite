// Enderite service worker. It exists so the panel can be installed, and to show a clear page when the network is gone.
// It never caches API responses or authenticated pages: nothing from a session is stored by the browser cache layer.
const OFFLINE = '/offline.html';
const CACHE = 'enderite-offline-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.add(new Request(OFFLINE, { cache: 'reload' }))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.mode !== 'navigate') return; // everything else goes straight to the network
  event.respondWith(fetch(req).catch(() => caches.match(OFFLINE).then((r) => r || Response.error())));
});

// Push notifications (the administrator turned them on for this device in the panel's Notifications page).
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = {}; }
  const title = typeof d.title === 'string' && d.title ? d.title : 'Enderite';
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof d.body === 'string' ? d.body : '', tag: typeof d.tag === 'string' ? d.tag : undefined,
    data: { url: typeof d.url === 'string' ? d.url : '/' }, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let target = new URL('/', self.location.origin);
  try { const u = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin); if (u.origin === self.location.origin) target = u; } catch { /* keep the home page */ }
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
    for (const w of wins) if (w.url.startsWith(self.location.origin)) return w.focus().then((c) => (c && 'navigate' in c ? c.navigate(target.href) : c));
    return self.clients.openWindow(target.href);
  }));
});
