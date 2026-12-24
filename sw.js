// Local OCR service worker: cache the app shell, and runtime-cache the CDN
// libraries + OCR language data so the tool works offline after first use.
const VERSION = 'local-ocr-v6';
const SHELL = [
  '.',
  'index.html',
  'css/style.css',
  'js/app.js',
  'js/i18n.js',
  'js/text-utils.js',
  'js/preprocess.js',
  'js/ocr-strategy.js',
  'js/overlay.js',
  'js/wordlist.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => Promise.allSettled(SHELL.map((u) => cache.add(u))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  const isCdnLib = url.hostname === 'cdn.jsdelivr.net' ||
                   url.hostname === 'tessdata.projectnaptha.com' ||
                   url.hostname === 'unpkg.com';
  if (event.request.method !== 'GET') return;

  if (url.origin === self.location.origin) {
    // Network-first for the app shell so a new deploy never mixes a fresh
    // index.html with stale cached scripts; cache is the offline fallback.
    event.respondWith(
      fetch(event.request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((cache) => cache.put(event.request, copy));
        }
        return res;
      }).catch(() => caches.match(event.request))
    );
  } else if (isCdnLib) {
    // Cache-first (libraries/language data are version-pinned), network fills.
    event.respondWith(
      caches.match(event.request).then((hit) => {
        const network = fetch(event.request).then((res) => {
          if (res.ok || res.type === 'opaque') {
            const copy = res.clone();
            caches.open(VERSION).then((cache) => cache.put(event.request, copy));
          }
          return res;
        }).catch(() => hit);
        return hit || network;
      })
    );
  }
});
