// ResiliRoute service worker — offline-first shell, cached corridor network and map tiles.
const VERSION = 'rr-v3';
const SHELL = ['/', '/plan', '/ops', '/insights', '/data/network.json', '/favicon.svg', '/manifest.webmanifest'];
const TILE_HOSTS = ['tiles.openfreemap.org', 's3.amazonaws.com', 'fonts.gstatic.com', 'fonts.googleapis.com'];
const MAX_TILES = 3000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

async function trim(cacheName, max) {
  const c = await caches.open(cacheName);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // App navigation: network first, fall back to the cached shell
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => { const copy = res.clone(); caches.open(VERSION).then((c) => c.put('/', copy)); return res; }).catch(() => caches.match('/').then((r) => r || caches.match('/plan'))));
    return;
  }
  // Built assets: cache first (content-hashed)
  if (url.origin === location.origin && url.pathname.startsWith('/assets/')) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); return res; })));
    return;
  }
  // Recorded voice guidance: cache first, so she keeps talking without signal
  if (url.origin === location.origin && url.pathname.startsWith('/voice/')) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(VERSION + '-voice').then((c) => c.put(req, copy)); } return res; })));
    return;
  }
  // Corridor network & static data: stale-while-revalidate
  if (url.origin === location.origin && url.pathname.startsWith('/data/')) {
    e.respondWith(caches.open(VERSION).then(async (c) => {
      const hit = await c.match(req);
      const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }
  // Live API: network first, cached copy when offline
  // Never cache the driver mesh, control-room or traffic endpoints: personal data, or useless once old.
  if (url.origin === location.origin && url.pathname.startsWith('/api/') && !/^\/api\/(route|mesh|ops|traffic)/.test(url.pathname)) {
    e.respondWith(fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(VERSION + '-api').then((c) => c.put(req, copy)); } return res; }).catch(() => caches.match(req)));
    return;
  }
  // Map tiles, terrain, fonts: cache first, bounded
  if (TILE_HOSTS.includes(url.hostname)) {
    e.respondWith(caches.open(VERSION + '-tiles').then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok || res.type === 'opaque') { c.put(req, res.clone()); trim(VERSION + '-tiles', MAX_TILES); }
        return res;
      } catch {
        return hit || Response.error();
      }
    }));
  }
});
