const CACHE_NAME = 'dell-invest-shell-v2';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS).catch(() => undefined))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Never cache Firebase Auth, Firestore, or cross-origin API calls so live data stays fresh
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.includes('firestore') ||
    url.pathname.includes('identitytoolkit')
  ) {
    return;
  }

  // Always bypass HTTP cache for HTML navigations so fresh deploys show immediately
  const fetchReq =
    req.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html')
      ? new Request(req, { cache: 'no-store' })
      : req;

  // Network-first with cached shell fallback for offline resilience
  event.respondWith(
    fetch(fetchReq)
      .then((res) => {
        if (res && res.status === 200 && (req.mode === 'navigate' || url.pathname.endsWith('.png') || url.pathname.endsWith('.jpg') || url.pathname.endsWith('.json'))) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone).catch(() => undefined));
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match('/')))
  );
});
