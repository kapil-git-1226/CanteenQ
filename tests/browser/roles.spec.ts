import { expect, test, type Page } from '@playwright/test';
import { demoPassword } from '../e2e/helpers.js';

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(demoPassword());
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test('student can browse the seeded menu and is redirected away from admin', async ({ page }) => {
  await signIn(page, 'student1@canteenq.local');
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/admin/analytics');
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/app/menu');
  await expect(page.getByRole('heading', { name: 'Menu', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Add .* to cart$/ }).first()).toBeVisible();
});

test('staff kitchen loads its role controls', async ({ page }) => {
  await signIn(page, 'staff@canteenq.local');
  await expect(page).toHaveURL(/\/staff$/);
  await expect(page.getByRole('heading', { name: 'Kitchen', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Pickup window' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Pickup', exact: true })).toBeVisible();
});

test('admin can navigate to analytics and load the outlet filter', async ({ page }) => {
  await signIn(page, 'admin@canteenq.local');
  await expect(page).toHaveURL(/\/admin$/);
  await page.getByRole('link', { name: 'Analytics', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Analytics', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Main Canteen', exact: true })).toBeAttached();
});
