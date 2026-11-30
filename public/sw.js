/*
 * Crammer service worker. Its job is to make the app installable and to open instantly:
 * the app's own files are cached, live market data always goes straight to the network.
 */
const CACHE = 'crammer-v1';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // only this site's own GET requests; exchange APIs are never cached
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      // offline: fall back to the last copy we saw
      .catch(() => caches.match(req).then((hit) => hit || caches.match('./'))),
  );
});
