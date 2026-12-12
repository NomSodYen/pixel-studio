// Pixel Studio service worker: precache the whole app, then serve it cache-first (works offline).
// BUILD must equal BUILD in js/version.js (a unit test enforces it); bumping it makes a new cache
// and the old one is deleted on activate.
const BUILD = 'v7-dev-final-fix';
const CACHE = 'pixel-studio-' + BUILD;

// The one list of app files. A unit test checks that every entry exists and that every app file
// under js/, css/, data/, icons/, fonts/*.otf is listed.
const PRECACHE = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'fonts/DepartureMonoThai-Regular.otf',
  'data/palette-zombie.json',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-512-maskable.png',
  'icons/apple-touch-icon.png',
  'js/main.js',
  'js/version.js',
  'js/core/anim.js',
  'js/core/celstore.js',
  'js/core/doc.js',
  'js/core/files.js',
  'js/core/frame-ops.js',
  'js/core/gestures.js',
  'js/core/history.js',
  'js/core/image.js',
  'js/core/palette.js',
  'js/core/png.js',
  'js/core/pwa.js',
  'js/core/pxs.js',
  'js/core/sheet-export.js',
  'js/core/sheet-spec.js',
  'js/core/stabilizer.js',
  'js/core/storage.js',
  'js/core/tools.js',
  'js/core/viewmath.js',
  'js/ui/anim-grid.js',
  'js/ui/anim-strip.js',
  'js/ui/anim-pad.js',
  'js/ui/anim-preview.js',
  'js/ui/autosave.js',
  'js/ui/canvas-view.js',
  'js/ui/dom.js',
  'js/ui/feedback.js',
  'js/ui/files.js',
  'js/ui/home.js',
  'js/ui/icons.js',
  'js/ui/input.js',
  'js/ui/layers-panel.js',
  'js/ui/menu.js',
  'js/ui/onboarding.js',
  'js/ui/palette-panel.js',
  'js/ui/selbar.js',
  'js/ui/sound.js',
  'js/ui/swipe.js',
  'js/ui/strings-th.js',
  'js/ui/toolbar.js',
  'js/ui/topbar.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // cache: 'reload' skips the HTTP cache so a new build never precaches stale files
    await cache.addAll(PRECACHE.map((u) => new Request(u, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (k.startsWith('pixel-studio-') && k !== CACHE) await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // ignoreSearch: ?test=1 / ?sw=1 still get the cached page
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      return await fetch(req);
    } catch (err) {
      if (req.mode === 'navigate') {
        const shell = await cache.match('index.html');
        if (shell) return shell;
      }
      throw err;
    }
  })());
});
