const current = 'neon-shell-v1'
const shell = ['/', '/controller', '/style.css', '/controller.js', '/home.js', '/model.js', '/connection.js', '/uploads.js', '/manifest.json', '/icons/180.png', '/icons/192.png', '/icons/512.png']
self.addEventListener('install', event => {
  event.waitUntil(caches.open(current).then(cache => cache.addAll(shell)))
})
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('neon-shell-') && key !== current).map(key => caches.delete(key)))))
})
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !shell.includes(url.pathname)) return
  event.respondWith(caches.open(current).then(async cache => {
    const stored = await cache.match(url.pathname)
    return stored || fetch(event.request)
  }))
})
