const CACHE_NAME = 'sipangan-pwa-v1.5';

const PRECACHE_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.ico',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-192.png',
  '/icons/icon-maskable-512.png'
];

// Install Event: Precaches core shell assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_ASSETS);
    }).then(() => self.skipWaiting())
  );
});

// Activate Event: Cleans up old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((name) => {
          if (name !== CACHE_NAME) {
            return caches.delete(name);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch Event: Smart caching strategy (Network-first with Cache Fallback for navigation, Stale-while-revalidate for static assets)
self.addEventListener('fetch', (event) => {
  const request = event.request;

  // Only handle GET requests
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Navigation & local app shell/code/manifest requests -> Network-First with Cache Fallback
  const isSameOriginCodeOrManifest =
    url.origin === self.location.origin &&
    (url.pathname === '/manifest.json' ||
     url.pathname.startsWith('/assets/') ||
     url.pathname.startsWith('/src/'));

  if (request.mode === 'navigate' || isSameOriginCodeOrManifest) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return cached;
          if (request.mode === 'navigate') {
            const fallback = await caches.match('/index.html');
            if (fallback) return fallback;
            return new Response('Offline - SI-PANGAN ID sedang dalam mode offline.', {
              headers: { 'Content-Type': 'text/html; charset=utf-8' }
            });
          }
          return Response.error();
        })
    );
    return;
  }

  // Static assets (CDNs, scripts, fonts, images)
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      const fetchPromise = fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              // Cache CDN & local resources
              if (url.origin === self.location.origin || url.hostname.includes('cdn') || url.hostname.includes('cdnjs')) {
                cache.put(request, responseToCache);
              }
            });
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || fetchPromise;
    })
  );
});

// Listen for message from client
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Web Push Notification (Muncul sebagai notifikasi bubble meski layar HP terkunci / aplikasi ditutup)
self.addEventListener('push', (event) => {
  let payload = {
    title: 'SI-PANGAN ID',
    body: 'Ada pembaruan pesanan pangan warga RT 13.',
    url: '/#tab-orders',
    tag: 'sipangan-order'
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    }
  } catch (_) {
    try {
      const text = event.data ? event.data.text() : '';
      if (text) payload.body = text;
    } catch (_) {}
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      vibrate: [200, 100, 200],
      tag: payload.tag || 'sipangan-order',
      renotify: true,
      data: { url: payload.url || '/#tab-orders' }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification && event.notification.data && event.notification.data.url) || '/#tab-orders';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          if (targetUrl.includes('#tab-orders')) {
            client.postMessage({ type: 'OPEN_TAB', tabId: 'tab-orders' });
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
