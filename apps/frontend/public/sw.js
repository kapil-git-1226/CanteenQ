/* global caches, self */
const cacheName = 'canteenq-offline-v1';
const offlinePage = '/offline.html';
const menuKey = '/offline-public-menu';
const menuUrl = new URL(self.location.href).searchParams.get('menu');
const refreshIntervalMs = 5 * 60 * 1000;
let refresh;

async function updatePublicMenu() {
  if (!menuUrl) return;
  const cache = await caches.open(cacheName);
  const cached = await cache.match(menuKey);
  if (cached && Date.now() - Number(cached.headers.get('x-cached-at')) < refreshIntervalMs) return;
  const res = await fetch(menuUrl, { credentials: 'omit', cache: 'no-store', redirect: 'error' });
  if (!res.ok || !res.headers.get('content-type')?.startsWith('application/json')) return;
  const menu = await res.json();
  // Store only the fields the offline page can render.
  const items = menu.items.slice(0, 100).map(({ name, pricePaise }) => ({ name, pricePaise }));
  await cache.put(
    menuKey,
    new Response(JSON.stringify({ outlet: menu.outlet, items }), {
      headers: { 'content-type': 'application/json', 'x-cached-at': String(Date.now()) },
    }),
  );
}

function refreshMenu() {
  refresh ??= updatePublicMenu()
    .catch(() => undefined)
    .finally(() => {
      refresh = undefined;
    });
  return refresh;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(cacheName).then((cache) => cache.addAll([offlinePage, '/offline.js'])),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('canteenq-offline-') && key !== cacheName)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
      await refreshMenu();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'refresh-public-menu') event.waitUntil(refreshMenu());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname === '/offline.js') {
    event.respondWith(
      caches
        .open(cacheName)
        .then(async (cache) => (await cache.match('/offline.js')) ?? fetch(request)),
    );
  } else if (request.mode === 'navigate') {
    event.waitUntil(refreshMenu());
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(cacheName);
        return (await cache.match(offlinePage)) ?? Response.error();
      }),
    );
  }
});
