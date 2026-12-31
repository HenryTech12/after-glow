/*
 * Afterglow service worker: offline shell and static-asset caching.
 * Hand-written (no build plugin) so it works with Turbopack builds; see docs/DECISIONS.md.
 *
 * Strategy
 * - Navigations: network first (with navigation preload). Offline: the cached copy of that
 *   page if we have one, otherwise the precached /no-connection page.
 * - /_next/static/*: cache first (file names are content-hashed and immutable).
 * - Images and icons: stale-while-revalidate, capped.
 * - /media/*: offline downloads first (Cache Storage, written by lib/downloads/manager.ts and
 *   never evicted here), then the network. The stream's own query (signature, expiry) is ignored
 *   when matching, so a download plays without a fresh signature.
 * - /api/*, RSC payloads, non-GET and cross-origin requests: never touched.
 *
 * Web push (D-145): the API sends {title, body, href, tag}, encrypted to this browser. One
 * notice per tag (a group's posts replace the last one); a tap focuses an open Afterglow tab on
 * that page, or opens one. Only same-origin paths are opened.
 */
const VERSION = 'v2'
const SHELL_CACHE = `afterglow-shell-${VERSION}`
const STATIC_CACHE = `afterglow-static-${VERSION}`
const PAGE_CACHE = `afterglow-pages-${VERSION}`
const IMAGE_CACHE = `afterglow-images-${VERSION}`
// Offline downloads are the user's: they are kept across service worker versions.
const DOWNLOAD_CACHE = 'afterglow-downloads'
const CURRENT = [SHELL_CACHE, STATIC_CACHE, PAGE_CACHE, IMAGE_CACHE, DOWNLOAD_CACHE]

const OFFLINE_URL = '/no-connection'
const PRECACHE = [OFFLINE_URL, '/icon.svg', '/manifest.webmanifest', '/icons/icon-192.png']
const MAX_PAGES = 25
const MAX_IMAGES = 120

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE)
      await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })))
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(
        keys
          .filter((key) => key.startsWith('afterglow-') && !CURRENT.includes(key))
          .map((key) => caches.delete(key)),
      )
      if (self.registration.navigationPreload) {
        await self.registration.navigationPreload.enable()
      }
      await self.clients.claim()
    })(),
  )
})

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName)
  const keys = await cache.keys()
  for (let i = 0; i < keys.length - max; i += 1) {
    await cache.delete(keys[i])
  }
}

async function handleNavigation(event) {
  try {
    const preloaded = await event.preloadResponse
    const response = preloaded || (await fetch(event.request))
    if (response.ok && response.type === 'basic') {
      const copy = response.clone()
      event.waitUntil(
        caches
          .open(PAGE_CACHE)
          .then((cache) => cache.put(event.request, copy))
          .then(() => trim(PAGE_CACHE, MAX_PAGES)),
      )
    }
    return response
  } catch {
    const cached = await caches.match(event.request, { cacheName: PAGE_CACHE })
    if (cached) return cached
    const offline = await caches.match(OFFLINE_URL, { cacheName: SHELL_CACHE })
    return offline || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } })
  }
}

async function fromDownloads(request) {
  const cached = await caches.match(new URL(request.url).pathname, { cacheName: DOWNLOAD_CACHE })
  return cached || fetch(request)
}

async function cacheFirst(request) {
  const cached = await caches.match(request, { cacheName: STATIC_CACHE })
  if (cached) return cached
  const response = await fetch(request)
  if (response.ok) {
    const cache = await caches.open(STATIC_CACHE)
    await cache.put(request, response.clone())
  }
  return response
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(IMAGE_CACHE)
  const cached = await cache.match(event.request)
  const network = fetch(event.request)
    .then(async (response) => {
      if (response.ok) {
        await cache.put(event.request, response.clone())
        await trim(IMAGE_CACHE, MAX_IMAGES)
      }
      return response
    })
    .catch(() => cached)
  if (cached) {
    event.waitUntil(network)
    return cached
  }
  return network
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return
  // React Server Component payloads are per-navigation data; leave them to the network.
  if (request.headers.get('RSC') === '1' || url.searchParams.has('_rsc')) return

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(event))
    return
  }
  if (url.pathname.startsWith('/media/')) {
    event.respondWith(fromDownloads(request))
    return
  }
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(cacheFirst(request))
    return
  }
  if (
    request.destination === 'image' ||
    url.pathname.startsWith('/_next/image') ||
    url.pathname.startsWith('/icons/')
  ) {
    event.respondWith(staleWhileRevalidate(event))
  }
})

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting()
})

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = {}
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Afterglow'
  const href = typeof data.href === 'string' && data.href.startsWith('/') ? data.href : '/notifications'
  event.waitUntil(
    self.registration.showNotification(title.slice(0, 120), {
      body: typeof data.body === 'string' ? data.body.slice(0, 240) : '',
      tag: typeof data.tag === 'string' ? data.tag : undefined,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { href },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const raw = (event.notification.data && event.notification.data.href) || '/notifications'
  // Never leave the site from a notification, whatever the payload says.
  const target = new URL(raw, self.location.origin)
  const href = target.origin === self.location.origin ? target.href : `${self.location.origin}/notifications`
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      for (const w of windows) {
        if (new URL(w.url).origin === self.location.origin && 'focus' in w) {
          return w.focus().then((c) => (c && 'navigate' in c ? c.navigate(href) : undefined))
        }
      }
      return self.clients.openWindow(href)
    }),
  )
})
