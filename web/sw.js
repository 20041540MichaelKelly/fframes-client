// Service worker: makes the app installable and fully usable offline.
// Strategy: precache the app shell; serve cache-first, refresh in the background
// (stale-while-revalidate) so a new deploy is picked up on the next launch.
const VERSION = 'fframes-v0.7.0';
const SHELL = [
  './', './index.html', './styles.css', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png',
  './src/main.js',
  './src/core/layout.js', './src/core/model.js', './src/core/store.js', './src/core/timeline.js',
  './src/encode/codecs.js', './src/encode/export.worker.js', './src/encode/exporter.js',
  './src/encode/mp4-muxer.js', './src/encode/pipeline.js', './src/encode/render.worker.js',
  './src/io/assets.js', './src/io/depth.js', './src/io/persistence.js', './src/io/samples.js',
  './src/render/backends.js', './src/render/canvas-renderer.js', './src/render/living.js', './src/render/morph.js', './src/render/parallax.js', './src/render/svg-builder.js',
  './src/ui/dom.js', './src/ui/export-dialog.js', './src/ui/inspector.js', './src/ui/mask-editor.js', './src/ui/preview.js',
  './src/ui/scene-list.js', './src/ui/session.js', './src/ui/timeline-strip.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      const network = fetch(req)
        .then((res) => { if (res.ok) cache.put(req, res.clone()); return res; })
        .catch(() => cached);
      return cached ?? network;
    }),
  );
});
