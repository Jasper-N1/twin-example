/**
 * Fetch-less notification worker.
 *
 * Exists so ServiceWorkerRegistration.showNotification() is available. The
 * page-level Notification constructor is deprecated and throws as an illegal
 * constructor on Android Chrome and in installed/standalone display modes.
 *
 * There is no fetch handler — this worker never intercepts or caches requests.
 * The page still has to be open to receive WebSocket events; this is not push.
 */
self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const tag = event.notification.tag
  const data = event.notification.data || {}
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        client.postMessage({ type: 'n1:notification-click', tag, data })
      }

      let targetUrl = self.registration.scope
      try {
        const candidateUrl = new URL(data.url || self.registration.scope, self.registration.scope)
        if (candidateUrl.origin === self.location.origin) targetUrl = candidateUrl.href
      } catch (error) {
        console.warn('[Notification Worker] Invalid notification URL; using app root:', data.url, error)
      }

      const clientToFocus = clients.find((client) => {
        try {
          const clientUrl = new URL(client.url)
          const target = new URL(targetUrl)
          return (
            clientUrl.origin === target.origin &&
            clientUrl.pathname.replace(/\/$/, '') === target.pathname.replace(/\/$/, '')
          )
        } catch (error) {
          console.warn('[Notification Worker] Could not normalize client URL:', client.url, error)
          return client.url === targetUrl
        }
      })
      if (clientToFocus && 'focus' in clientToFocus) {
        if (clientToFocus.url !== targetUrl && 'navigate' in clientToFocus) {
          return clientToFocus.navigate(targetUrl).then((client) => client?.focus())
        }
        return clientToFocus.focus()
      }
      return self.clients.openWindow(targetUrl)
    }).catch((error) => {
      console.error('[Notification Worker] Error handling notification click:', error)
    }),
  )
})

self.addEventListener('notificationclose', (event) => {
  const tag = event.notification.tag
  const data = event.notification.data || {}
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        client.postMessage({ type: 'n1:notification-close', tag, data })
      }
    }).catch((error) => {
      console.error('[Notification Worker] Error handling notification close:', error)
    }),
  )
})
