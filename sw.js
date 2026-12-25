const CACHE_NAME = 'cd-reader-v6.0.4';
const SANDBOX_BYPASS_CACHE = false;
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/base.css',
  './css/library.css',
  './css/dashboard.css',
  './css/study.css',
  './css/overrides.css',
  './js/config.js',
  './js/icons.js',
  './js/state.js',
  './js/clock.js',
  './js/fsrs.js',
  './js/re-queue.js',
  './js/utils.js',
  './js/parser.js',
  './js/storage.js',
  './js/plan.js',
  './js/sync.js',
  './js/ingest.js',
  './js/merge-export.js',
  './js/virtual-session.js',
  './js/library.js',
  './js/study-core.js',
  './js/study-editor.js',
  './js/diagnostic.js',
  './js/mock-history.js',
  './js/dashboard.js',
  './js/kg-queue.js',
  './js/coop-triage.js',
  './js/main.js'
];

self.addEventListener('install', e => {
  if (SANDBOX_BYPASS_CACHE) {
    self.skipWaiting();
    return;
  }
  // Atomic precache: reject install if ANY asset fails so partial mixed versions are never cached
  e.waitUntil(
    caches.open(CACHE_NAME).then(c =>
      Promise.all(
        ASSETS.map(url =>
          fetch(url, { cache: 'no-cache' }).then(res => {
            if (!res.ok) throw new Error(`Precache failed (${res.status}): ${url}`);
            return c.put(url, res);
          })
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => SANDBOX_BYPASS_CACHE || k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  if (SANDBOX_BYPASS_CACHE) return;
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;

  const isHtmlNav =
    e.request.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('/index.html');

  if (isHtmlNav) {
    e.respondWith(
      fetch(e.request.url, { cache: 'no-cache' })
        .then(res => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then(c => c.put('./index.html', clone));
          }
          return res;
        })
        .catch(() => caches.match('./index.html').then(m => m || caches.match('./')))
    );
    return;
  }

  // Same-origin CSS/JS/JSON assets: network-first with atomic cache fallback
  e.respondWith(
    fetch(e.request.url, { cache: 'no-cache' })
      .then(res => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(e.request, clone));
        }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
