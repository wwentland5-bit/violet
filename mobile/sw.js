// Violet phone app service worker: caches the app shell so it opens instantly.
// API calls (/api/…) always go to your PC, never the cache.
const CACHE = 'violet-shell-v11';
const SHELL = ['/', '/app.css', '/app.js', '/screen.js', '/personalize.js', '/remote-control.js', '/hud-reactor.js', '/hud.js', '/design.js', '/ui-host.html', '/scene.html', '/manifest.webmanifest', '/icon-180.png', '/icon-192.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  // Network first (so updates from your PC show up), cache as a fallback
  e.respondWith(fetch(e.request).then(res => {
    const copy = res.clone();
    caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
    return res;
  }).catch(() => caches.match(e.request)));
});
