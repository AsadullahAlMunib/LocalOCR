// Local OCR service worker: cache the app shell, and runtime-cache the CDN
// libraries + OCR language data so the tool works offline after first use.
const VERSION = 'local-ocr-v11';
const SHELL = [
  '.',
  'index.html',
  'css/style.css?v=8',
  'js/app.js?v=8',
  'js/i18n.js?v=8',
  'js/text-utils.js?v=8',
  'js/preprocess.js?v=8',
  'js/ocr-strategy.js?v=8',
  'js/overlay.js?v=8',
  'js/wordlist.js?v=8',
  'js/build-info.js?v=8',
  'js/update.js?v=8',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

// Pinned CDN engine files, precached so OCR/PDF work offline even if the
// first visit never ran them. Language data is deliberately not precached
// (several MB per language): it is cached on first use per language.
const CDN_SHELL = [
  'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
  'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
  'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/tesseract-core-simd-lstm.wasm.js',
  'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/tesseract-core-simd-lstm.wasm',
  'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/tesseract-core-lstm.wasm.js',
  'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/tesseract-core-lstm.wasm',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/build/pdf.min.mjs',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/build/pdf.worker.min.mjs',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => Promise.allSettled(
        [...SHELL, ...CDN_SHELL].map((u) => cache.add(u))))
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
      }).catch(async () =>
        (await caches.match(event.request)) ??
        (event.request.mode === 'navigate'
          ? caches.match('index.html')
          : undefined))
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
