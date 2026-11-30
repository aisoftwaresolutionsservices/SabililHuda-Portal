/* sw.js — keeps the Management App files on the phone so it opens with no network.
 * RULE: after ANY change to admin.html or assets/*, raise VERSION (e.g. 'v2.0.1') and commit,
 * otherwise phones keep the old copy. Requests to the school server are never stored here.
 */
const VERSION = 'v2.0.0';
const CACHE = 'mgmt-' + VERSION;
const FILES = ['admin.html', 'manifest.json', 'assets/api.js', 'assets/admin-store.js', 'assets/admin-sync.js', 'assets/admin-app.js',
  'assets/exam-pdf.js', 'assets/pdf-lib.min.js', 'assets/company-logo.png', 'assets/icon-192.png', 'assets/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('mgmt-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Our own app files: from the phone first (works offline), refreshed in the background when online.
// Everything else (score.html, the school server, Google) goes to the network as normal.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const path = url.pathname.split('/').slice(-2).join('/'), name = url.pathname.split('/').pop();
  const mine = FILES.some(f => f === name || f === path) || name === '' ;
  if (!mine) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true }).then(hit => {
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  })));
});
