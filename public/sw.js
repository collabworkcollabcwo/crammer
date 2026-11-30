/*
 * Crammer service worker. Its job is to make the app installable and to open instantly:
 * the app's own files are cached, live market data always goes straight to the network.
 *
 * The page itself is always asked from the server first, skipping the browser's own HTTP cache
 * (GitHub Pages lets browsers keep it for 10 minutes), so a new version shows on the next load.
 * Its scripts and styles have the build hash in their names, so they never go stale.
 */
const CACHE = 'crammer-v2';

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
  const fresh = req.mode === 'navigate' || /\/(index\.html|manifest\.webmanifest|sw\.js)?$/.test(new URL(req.url).pathname);
  event.respondWith(
    fetch(req, fresh ? { cache: 'no-cache' } : undefined)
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
