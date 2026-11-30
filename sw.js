/* Dugar Portfolio service worker.
 * App shell + libraries: cache-first (precached on install, versioned).
 * Everything cross-origin (prices, NAVs, news, relays): not intercepted -> network only.
 * Bump VERSION whenever any shell file changes so clients pick up the new build. */
var VERSION = 'fp-web-v2.7.7';
var SHELL = [
  './', 'index.html', 'manifest.webmanifest',
  'css/app.css',
  'js/core.js', 'js/vault.js', 'js/secure.js', 'js/sectors.js', 'js/analytics.js', 'js/net.js', 'js/livedata.js', 'js/charts.js', 'js/app.js',
  'lib/xlsx.full.min.js', 'lib/pdf.min.js', 'lib/pdf.worker.min.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-192.png', 'icons/maskable-512.png',
  'icons/apple-touch-icon.png', 'icons/favicon-32.png', 'img/market-hero.svg'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) {
    return c.addAll(SHELL.map(function (u) { return new Request(u, { cache: 'reload' }); }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('fp-web-') === 0 && k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // APIs and relays: network only
  if (/version\.json$/.test(url.pathname)) return;   // update check: always network
  if (req.mode === 'navigate') {
    // app shell for navigations (works offline); falls back to network for unknown pages
    e.respondWith(caches.match('index.html', { cacheName: VERSION, ignoreSearch: true }).then(function (r) { return r || fetch(req); }));
    return;
  }
  e.respondWith(caches.match(req, { cacheName: VERSION, ignoreSearch: true }).then(function (hit) {
    if (hit) return hit;
    return fetch(req).then(function (res) {
      if (res && res.ok && res.type === 'basic') { var copy = res.clone(); caches.open(VERSION).then(function (c) { c.put(req, copy); }); }
      return res;
    });
  }));
});

// "Update now" button: let a freshly installed worker take over immediately
self.addEventListener('message', function (e) { if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting(); });
