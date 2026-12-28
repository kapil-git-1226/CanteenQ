import { expect, test, type Locator, type Page } from '@playwright/test';
import { demoPassword } from '../e2e/helpers.js';

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(demoPassword());
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

async function navigate(page: Page, label: string, heading: string) {
  await page.getByRole('link', { name: label, exact: true }).click();
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
}

async function expectUniformPhotos(photos: Locator) {
  const sizes = await photos.evaluateAll((images) =>
    images.map((image) => ({ width: image.clientWidth, height: image.clientHeight })),
  );
  expect(sizes.length).toBeGreaterThan(0);
  const first = sizes[0]!;
  expect(first.width).toBeGreaterThan(0);
  for (const { width, height } of sizes) {
    expect(Math.abs(width - first.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(height - first.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(height - (width * 3) / 4)).toBeLessThanOrEqual(1);
  }
}

test('student can browse the seeded menu and is redirected away from admin', async ({ page }) => {
  await signIn(page, 'student1@canteenq.local');
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole('heading', { name: 'Hello, Demo Student One' })).toBeVisible();
  const canteens = page.getByRole('region', { name: 'Choose a canteen' });
  await expect(canteens.getByRole('link')).toHaveCount(3);
  await canteens.getByRole('link', { name: /^Tower Mess/ }).click();
  await expect(page).toHaveURL(/\/app\/menu\?canteen=tower-mess$/);
  await expect(page.getByRole('heading', { name: 'Veg Thali' })).toBeVisible();
  await page.goto('/admin/analytics');
  await expect(page).toHaveURL(/\/app$/);
  await navigate(page, 'Pickup times', 'Pickup times');
  await expect(page.getByRole('combobox', { name: 'Canteen' }).getByRole('option')).toHaveText([
    'D Cafe',
    'Tower Mess',
    'Sketch Cafe',
  ]);
  await expect(page.getByRole('link', { name: 'Orders', exact: true })).toHaveCount(0);
  const historyResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/orders/mine') && url.searchParams.get('status') === 'PICKED_UP';
  });
  await navigate(page, 'Profile', 'Profile');
  await expect(page.getByRole('heading', { name: 'Account details' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Order history', level: 2 })).toBeVisible();
  expect((await historyResponse).ok()).toBe(true);
  await page
    .getByLabel('Add photo')
    .setInputFiles('apps/frontend/public/menu-photos/masala-dosa.webp');
  await expect(page.getByRole('img', { name: 'Your profile photo' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await navigate(page, 'Menu', 'Menu');
  const photos = page.locator('img[src^="/menu-photos/"]');
  const canteen = page.getByRole('combobox', { name: 'Canteen' });
  await expect(canteen.getByRole('option')).toHaveText(['D Cafe', 'Tower Mess', 'Sketch Cafe']);
  for (const [outlet, dish, count] of [
    ['D Cafe', 'Veg Sandwich', 8],
    ['Tower Mess', 'Veg Thali', 8],
    ['Sketch Cafe', 'Mango Lassi', 9],
  ] as const) {
    await canteen.selectOption({ label: outlet });
    await expect(page.getByRole('heading', { name: dish, exact: true })).toBeVisible();
    await expect(photos).toHaveCount(count);
    for (const photo of await photos.all()) {
      await photo.scrollIntoViewIfNeeded();
      await expect
        .poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
        .toBeGreaterThan(0);
    }
    await expectUniformPhotos(photos);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expectUniformPhotos(photos);
});

test('staff kitchen loads its role controls', async ({ page }) => {
  await signIn(page, 'staff@canteenq.local');
  await expect(page).toHaveURL(/\/staff$/);
  await expect(page.getByRole('heading', { name: 'Kitchen', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Pickup window' })).toBeVisible();
  await navigate(page, 'Pickup', 'Pickup');
  await navigate(page, 'Stock', 'Stock');
  await navigate(page, 'Kitchen', 'Kitchen');
  await page.setViewportSize({ width: 390, height: 844 });
  await navigate(page, 'Pickup', 'Pickup');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('admin can navigate to analytics and load the outlet filter', async ({ page }) => {
  await signIn(page, 'admin@canteenq.local');
  await expect(page).toHaveURL(/\/admin$/);
  await navigate(page, 'Menu', 'Menu manager');
  await navigate(page, 'Slots', 'Slot settings');
  await navigate(page, 'Analytics', 'Analytics');
  await expect(page.getByRole('option', { name: 'Main Canteen', exact: true })).toBeAttached();
});
