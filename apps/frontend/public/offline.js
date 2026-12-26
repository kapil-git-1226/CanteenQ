/* global caches */
async function renderSavedMenu() {
  const cache = await caches.open('canteenq-offline-v1');
  const response = await cache.match('/offline-public-menu');
  if (!response) return;
  const savedAt = Number(response.headers.get('x-cached-at'));
  if (!savedAt || Date.now() - savedAt > 24 * 60 * 60 * 1000) return;
  const { outlet, items } = await response.json();
  if (!outlet || items.length === 0) return;
  const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
  const rows = items.map(({ name, pricePaise }) => {
    const item = document.createElement('li');
    item.textContent = `${name} · ${currency.format(pricePaise / 100)}`;
    return item;
  });
  document.getElementById('menu-status').textContent =
    `${outlet} · Saved ${new Date(savedAt).toLocaleString()}. Prices and availability may have changed.`;
  document.getElementById('menu-items').replaceChildren(...rows);
}

void renderSavedMenu().catch(() => undefined);
