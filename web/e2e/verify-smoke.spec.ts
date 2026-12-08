// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

/**
 * Smoke coverage for the review regressions. Requires an isolated panel:
 *
 *   OVM_E2E_URL=https://127.0.0.1:18096/dashboard/ \
 *   OVM_E2E_USER=admin OVM_E2E_PASS=TestPass123! \
 *   npx playwright test e2e/verify-smoke.spec.ts
 *
 * The default OVM_E2E_URL in playwright.config.ts still points at the live
 * panel for the older exploratory specs; always pass the isolated URL here.
 */
import { test, expect, type Page } from '@playwright/test';

const CREDS = {
  username: process.env.OVM_E2E_USER || 'admin',
  password: process.env.OVM_E2E_PASS || 'TestPass123!',
};

async function login(page: Page) {
  await page.goto('login');
  await page.locator('input[autocomplete="username"]').fill(CREDS.username);
  await page.locator('input[autocomplete="current-password"]').fill(CREDS.password);
  await page.locator('.login-form button[type="submit"]').click();
  await page.waitForSelector('.ops-sidebar', { timeout: 15000 });
}

test.beforeEach(async ({ page }) => {
  await login(page);
});

test('command palette is interactive and navigates', async ({ page }) => {
  const root = page.locator('#root');
  const palette = page.locator('.palette');
  const input = page.locator('.palette-input');
  const trigger = page.locator('.topbar-search-trigger');

  await trigger.click();
  await expect(palette).toBeVisible();
  await expect(input).toBeFocused();
  await expect(root).toHaveAttribute('inert', '');
  // The palette must not be swallowed by the inert app root.
  expect(await page.evaluate(() => !document.getElementById('root')?.contains(document.querySelector('.palette')))).toBe(true);

  await input.fill('user');
  const option = page.locator('.palette-item[role="option"]').first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(page).toHaveURL(/\/users/);
  await expect(root).not.toHaveAttribute('inert', '');

  await trigger.click();
  await expect(input).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('add-user deep link opens the modal and keeps a dirty draft on Escape', async ({ page }) => {
  await page.goto('users?add=1');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Add user' })).toBeVisible();
  await expect(page).not.toHaveURL(/add=1/);

  await page.locator('#uf-username').fill('e2e-dirty');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();

  await page.locator('.modal-close').click();
  await expect(dialog).toBeHidden();
});

test('online filter is applied and announced', async ({ page }) => {
  await page.goto('users?view=online');
  const chip = page.getByRole('button', { name: /^Online\s*\d+$/ });
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.um-chip.is-active')).toContainText('Online');
});

test('toasts stay outside the inert app root while a dialog is open', async ({ page }) => {
  await page.goto('users?add=1');
  await expect(page.getByRole('dialog')).toBeVisible();

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('api:error', {
      detail: { status: 500, message: 'Synthetic e2e toast', url: '/e2e' },
    }));
  });

  const stack = page.locator('.toast-stack');
  await expect(stack).toBeVisible();
  await expect(stack).toContainText('Synthetic e2e toast');
  expect(await page.evaluate(() => !document.getElementById('root')?.contains(document.querySelector('.toast-stack')))).toBe(true);
  await expect(page.locator('.toast-dismiss').last()).toBeEnabled();
});
