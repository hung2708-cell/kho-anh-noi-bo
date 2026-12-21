/* =========================================================================
   KHO ẢNH NỘI BỘ — SERVICE WORKER (OFFLINE APP SHELL + FAST MEDIA CACHE)
   ========================================================================= */

const CACHE_SHELL = 'vault-shell-v8';
const CACHE_MEDIA = 'vault-media-v8';

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/styles.css?v=8',
  '/app.js?v=8',
  '/manifest.webmanifest',
  '/icons/icon-180.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_SHELL).then((cache) => cache.addAll(SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_SHELL && k !== CACHE_MEDIA)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // 1. Authenticated media photos -> Cache-First with background refresh for instant mobile swiping
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/media/')) {
    event.respondWith(
      caches.open(CACHE_MEDIA).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const fresh = await fetch(req);
        if (fresh && fresh.status === 200) {
          cache.put(req, fresh.clone());
        }
        return fresh;
      })
    );
    return;
  }

  // 2. Dynamic JSON API calls -> Network-Only (never serve stale auth/user list)
  if (url.pathname.startsWith('/api/') || url.pathname === '/healthz') {
    return;
  }

  // 3. App Shell & Static Assets -> Network-First falling back to Cache for instant offline launch
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.status === 200) {
            const copy = resp.clone();
            caches.open(CACHE_SHELL).then((c) => c.put(req, copy));
          }
          return resp;
        })
        .catch(() => caches.match(req).then((r) => r || caches.match('/index.html')))
    );
  }
});
