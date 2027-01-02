// Version & asset list injected automatically at build time by vite.config.ts
const BUILD_VERSION = '__CACHE_VERSION__';
const CACHE_NAME = BUILD_VERSION.includes('__CACHE_VERSION') ? 'vigo-mfi-dev-v1' : BUILD_VERSION;

const INJECTED_ASSETS = ["__PRECACHE_ASSETS__"];
const DEFAULT_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/logo.png',
  '/favicon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png'
];

const STATIC_ASSETS =
  Array.isArray(INJECTED_ASSETS) && INJECTED_ASSETS[0] !== '__PRECACHE_ASSETS__'
    ? INJECTED_ASSETS
    : DEFAULT_ASSETS;

// Install: Resiliently pre-cache 100% of built app shell + JS/CSS chunks
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          STATIC_ASSETS.map((asset) =>
            cache.add(asset).catch((err) => {
              console.warn('[SW] Precache skipped asset:', asset, err);
            })
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

// Activate: Claim clients immediately and purge stale build caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

// Fetch: Instantaneous PWA caching with zero-network SPA support
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Only handle same-origin GET requests
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  // 1. API calls: Network-first, clean JSON 503 offline marker
  // (Structured API data is persisted in IndexedDB by the app for offline reading)
  if (url.pathname.startsWith('/api')) {
    event.respondWith(
      fetch(request).catch(() => {
        return new Response(
          JSON.stringify({
            success: false,
            offline: true,
            message: 'You are currently offline. Using cached device data.'
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );
    return;
  }

  // 2. Navigation / App Launch requests (/collections, /loans, /, etc.):
  // Network-first with offline cache fallback so new deployments take effect immediately!
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', clone));
          }
          return networkResponse;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // 3. Static Assets (Vite JS & CSS chunks, fonts, icons, images):
  // Cache-First with silent background revalidation
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      if (cachedResponse) {
        fetch(request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              caches.open(CACHE_NAME).then((cache) => cache.put(request, networkResponse));
            }
          })
          .catch(() => {});
        return cachedResponse;
      }

      return fetch(request)
        .then((networkResponse) => {
          if (!networkResponse || networkResponse.status !== 200) {
            return networkResponse;
          }
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(request, responseToCache);
          });
          return networkResponse;
        })
        .catch(() => new Response('', { status: 404 }));
    })
  );
});

// Background Sync notification bridge for open PWA tabs
self.addEventListener('sync', (event) => {
  if (event.tag === 'vigo-sync-collections') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        clients.forEach((client) => {
          client.postMessage({ type: 'TRIGGER_OUTBOX_SYNC' });
        });
      })
    );
  }
});

// Web Push Notification handler for logged-in PWA devices
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Vigo MFI',
    body: 'You have a new system notification.',
    url: '/notifications',
    tag: 'vigo-alert'
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    }
  } catch {
    try {
      const txt = event.data ? event.data.text() : '';
      if (txt) payload.body = txt;
    } catch {
      // ignore
    }
  }
  event.waitUntil(
    self.registration.showNotification(payload.title || 'Vigo MFI', {
      body: payload.body || '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: payload.tag || 'vigo-alert',
      data: { url: payload.url || '/notifications' }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetPath = (event.notification && event.notification.data && event.notification.data.url) || '/notifications';
  const targetUrl = new URL(targetPath, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          client.focus();
          if ('navigate' in client && client.url !== targetUrl) {
            return client.navigate(targetUrl).catch(() => client);
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
