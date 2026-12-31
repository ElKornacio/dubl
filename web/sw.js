const build = 2
const prefix = 'dubl:' + self.registration.scope + ':v'
const cacheName = prefix + build
const paths = [
  './',
  './index.html',
  './app.js?v=2',
  './diagnostics.js?v=2',
  './art.js',
  './style.css?v=2',
  './engine.js?v=2',
  './media.js?v=2',
  './worker.js?v=2',
  './dubl.wasm?v=2',
  './transport.js?v=2',
  './decoder.js?v=2',
  './output.js?v=2',
  './archive.js',
  './capture.js?v=2',
  './manifest.webmanifest',
  './icon.svg',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './licenses.txt',
]
const assets = new Set(paths.map((p) => new URL(p, self.location.href).href))
self.addEventListener('install', (e) =>
  e.waitUntil(
    caches
      .open(cacheName)
      .then((c) =>
        c.addAll(paths.map((p) => new Request(p, { cache: 'reload' }))),
      ),
  ),
)
self.addEventListener('message', (event) => {
  if (event.data === 'apply') event.waitUntil(self.skipWaiting())
})
self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith(prefix) && name !== cacheName)
          await caches.delete(name)
      await self.clients.claim()
    })(),
  ),
)
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url)
  if (
    e.request.mode === 'navigate' &&
    u.origin === location.origin &&
    (u.pathname === new URL('./', location.href).pathname ||
      u.pathname === new URL('./index.html', location.href).pathname)
  ) {
    e.respondWith(
      (async () => {
        // Versioned links must work after an offline restart too. Let a
        // newer explicit release through online, keeping this cache intact.
        const c = await caches.open(cacheName)
        const local = await c.match('./')
        if (!local) return fetch(e.request)
        if (Number(u.searchParams.get('v')) > build) {
          try {
            const fresh = await fetch(e.request)
            if (fresh.ok) return fresh
          } catch {}
        }
        return local
      })(),
    )
    return
  }
  if (e.request.method === 'GET' && assets.has(e.request.url))
    e.respondWith(
      caches
        .open(cacheName)
        .then(async (c) => (await c.match(e.request)) || fetch(e.request)),
    )
})
