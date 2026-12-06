// Keeps the app itself available offline. The book is never fetched from the network:
// it is the file the reader chose, stored on their own device.
const VERSION = 'readings-v2';
const SHELL = ['./', 'index.html', 'app.js', 'calendar.js', 'osb.js', 's3.js', 'lect.json', 'index.json', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png', 'vendor/pdf.min.mjs', 'vendor/pdf.worker.osb.mjs'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  // fresh copy when online (so updates arrive), saved copy when not
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))));
});
