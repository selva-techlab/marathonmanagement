/**
 * Keeps the expo scanner opening without a signal. Scope: /volunteer/ only.
 * Runner data is not here; it lives in IndexedDB (lib/expo-db.ts).
 */
const CACHE = 'expo-v2'
const PAGE = '/volunteer/scan'
// Fixed names, so raise the CACHE number when one of these changes.
const LOOK = ['/icon.svg', '/fonts/barlow-regular.woff2', '/fonts/barlow-semibold.woff2', '/fonts/barlowcondensed-extrabold.woff2']

/** Saves the page together with every script and style it names, so they always match. */
async function savePage(response) {
  const html = await response.clone().text()
  const assets = [...new Set(html.match(/\/_next\/static\/[^"'\\\s)]+?\.(?:js|css|woff2)/g) ?? [])]
  const cache = await caches.open(CACHE)
  await Promise.all(assets.map(async (url) => { if (!(await cache.match(url))) await cache.add(url) }))
  await cache.put(PAGE, response)
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const page = await fetch(PAGE, { cache: 'no-store' })
    if (!page.ok) throw new Error(`page ${page.status}`)
    await savePage(page)
    await (await caches.open(CACHE)).addAll(LOOK)
    await self.skipWaiting()
  })())
})
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  // Only now: until here the old worker may still need its own files offline.
  for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name)
  await self.clients.claim()
})()))

// The page reports files it loaded on demand (the QR reader) before this worker took over.
self.addEventListener('message', (e) => {
  if (e.data?.type !== 'cache') return
  e.waitUntil(caches.open(CACHE).then((cache) => Promise.all(e.data.urls.map(async (u) => {
    if (!(await cache.match(u))) await cache.add(u).catch(() => {})
  }))))
})

async function openPage(e) {
  try {
    // A weak signal should not leave a volunteer staring at a blank page.
    const res = await fetch(e.request, { signal: AbortSignal.timeout(4000) })
    if (res.ok) e.waitUntil(savePage(res.clone()).catch(() => {}))
    return res
  } catch {
    return (await caches.match(PAGE)) ?? Response.error()
  }
}

async function openAsset(e) {
  const hit = await caches.match(e.request)
  if (hit) return hit
  const res = await fetch(e.request)
  if (res.ok) {
    const copy = res.clone()
    e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy)))
  }
  return res
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin) return
  if (e.request.mode === 'navigate' && url.pathname === PAGE) e.respondWith(openPage(e))
  // File names contain a content hash, so a saved copy is never stale.
  else if (url.pathname.startsWith('/_next/static/') || LOOK.includes(url.pathname)) e.respondWith(openAsset(e))
})
