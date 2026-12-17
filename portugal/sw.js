// Keeps the reader available with no internet.
const VERSION = 'portugal-v2';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('portugal-') && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  // fresh copy when online (so updates arrive), saved copy when offline or the connection is too slow
  const saved = () => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'));
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  e.respondWith(fetch(e.request, { signal: ctl.signal }).then((r) => {
    clearTimeout(timer);
    if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => { clearTimeout(timer); return saved(); }));
});
