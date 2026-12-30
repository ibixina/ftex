/* FTeX Offline-First Service Worker
 * Precaches app shell and caches immutable TeX Live WASM runtime assets & bundles
 * so editing, live preview, autocomplete, and full PDF compilation work 100% offline.
 */

const SHELL_CACHE = 'ftex-shell-v2';
const RUNTIME_CACHE = 'ftex-runtime-v1';

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const baseUrls = ['./', './index.html', './favicon.svg', './manifest.webmanifest'];
      let manifestUrls = [];
      try {
        const res = await fetch('./precache-manifest.json', { cache: 'no-cache' });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.urls)) manifestUrls = data.urls;
        }
      } catch {
        // dev mode or offline install fallback
      }
      const all = Array.from(new Set([...baseUrls, ...manifestUrls]));
      await Promise.all(
        all.map(async (u) => {
          try {
            const r = await fetch(u);
            if (r && r.ok) await cache.put(u, r);
          } catch {
            // ignore individual miss
          }
        }),
      );
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k !== SHELL_CACHE && k !== RUNTIME_CACHE)
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data && data.type === 'PRECACHE_URLS' && Array.isArray(data.urls)) {
    event.waitUntil(
      caches.open(SHELL_CACHE).then((cache) =>
        Promise.all(
          data.urls.map(async (u) => {
            try {
              const hit = await cache.match(u);
              if (!hit) {
                const resp = await fetch(u);
                if (resp && resp.ok) await cache.put(u, resp);
              }
            } catch {
              // ignore individual offline miss
            }
          }),
        ),
      ),
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never cache GitHub API or WebSocket/WebRTC signaling requests
  if (
    url.hostname === 'api.github.com' ||
    url.protocol !== 'http:' && url.protocol !== 'https:'
  ) {
    return;
  }

  // Immutable TeX Live WASM runtime & CTAN packages (packages.siglum.org) -> Cache-First
  if (url.hostname === 'packages.siglum.org') {
    // Do not intercept HTTP Range requests (Siglum handles its own OPFS range cache)
    if (req.headers.has('Range')) return;
    event.respondWith(
      caches.open(RUNTIME_CACHE).then(async (cache) => {
        const cached = await cache.match(req, { ignoreVary: true });
        if (cached) return cached;
        try {
          const resp = await fetch(req);
          if (resp && resp.ok) {
            cache.put(req, resp.clone()).catch(() => {});
          }
          return resp;
        } catch (err) {
          if (cached) return cached;
          throw err;
        }
      }),
    );
    return;
  }

  // Same-origin static assets -> Stale-While-Revalidate (instant offline load!)
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached =
          (await cache.match(req, { ignoreVary: true })) ||
          (await cache.match(url.href, { ignoreVary: true }));
        const networkPromise = fetch(req)
          .then((resp) => {
            if (resp && resp.ok) {
              cache.put(url.href, resp.clone()).catch(() => {});
            }
            return resp;
          })
          .catch(() => null);

        if (cached) {
          // Revalidate silently in background when online
          event.waitUntil(networkPromise);
          return cached;
        }

        const networkResp = await networkPromise;
        if (networkResp) return networkResp;

        // Navigation fallback to cached app shell when offline
        if (req.mode === 'navigate') {
          const fallback =
            (await cache.match('./index.html', { ignoreVary: true })) ||
            (await cache.match('./', { ignoreVary: true }));
          if (fallback) return fallback;
        }
        return new Response('Offline — resource not cached yet', { status: 503 });
      }),
    );
  }
});
