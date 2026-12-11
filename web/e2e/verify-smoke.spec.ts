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

test('notification popover clears the topbar and fits the viewport', async ({ page }) => {
  await page.locator('.notification-wrap .icon-btn').click();
  const popover = page.locator('.notification-popover');
  await expect(popover).toBeVisible();
  await page.waitForTimeout(200); // let the 140ms open animation settle

  const box = await popover.boundingBox();
  const topbar = await page.locator('.ops-topbar-minimal').boundingBox();
  const viewport = page.viewportSize();
  expect(box, 'popover box').not.toBeNull();
  expect(topbar, 'topbar box').not.toBeNull();
  expect(viewport).not.toBeNull();

  expect(box!.y).toBeGreaterThanOrEqual(topbar!.y + topbar!.height + 6);
  expect(box!.x).toBeGreaterThanOrEqual(11);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width - 11);
});

test('notification popover is a full-width sheet under the topbar on phones', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.notification-wrap .icon-btn').click();
  const popover = page.locator('.notification-popover');
  await expect(popover).toBeVisible();
  await page.waitForTimeout(200); // let the 140ms open animation settle

  const box = await popover.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.x)).toBe(12);
  expect(Math.round(390 - (box!.x + box!.width))).toBe(12);

  // RTL must keep the same 12px sheet margins (logical insets, not physical).
  await page.evaluate(() => {
    document.documentElement.dir = 'rtl';
    document.body.setAttribute('dir', 'rtl');
  });
  await page.waitForTimeout(100);
  const rtlBox = await popover.boundingBox();
  expect(rtlBox).not.toBeNull();
  expect(Math.round(rtlBox!.x)).toBe(12);
  expect(Math.round(390 - (rtlBox!.x + rtlBox!.width))).toBe(12);
});

test('notification popover closes on Escape and returns focus to the bell', async ({ page }) => {
  const bell = page.locator('.notification-wrap .icon-btn');
  await bell.click();
  await expect(page.locator('.notification-popover')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.notification-popover')).toBeHidden();
  await expect(bell).toBeFocused();
});

test('expiry accepts days, adds shortcuts, and keeps the calendar picker', async ({ page }) => {
  await page.goto('users?add=1');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  const days = page.locator('#uf-expiry-days');
  await days.fill('10');
  await page.getByRole('button', { name: '+7d' }).click();
  await expect(days).toHaveValue('17');

  await page.getByRole('button', { name: 'Never' }).click();
  await expect(days).toHaveValue('');

  await page.locator('#uf-expiry-date').fill('2099-01-01');
  await expect(page.locator('#uf-expiry-date')).toHaveValue('2099-01-01');
  await expect(days).not.toHaveValue('');
  await expect(dialog).toContainText('2099-01-01');

  // Only the wrapper may draw the focus ring; the inner input must not add a
  // second halo when the user is typing.
  await days.focus();
  const focus = await page.evaluate(() => {
    const input = document.querySelector('#uf-expiry-days') as HTMLElement;
    const wrapper = input.closest('.uf-expiry-days') as HTMLElement;
    return {
      inputShadow: getComputedStyle(input).boxShadow,
      wrapperShadow: getComputedStyle(wrapper).boxShadow,
    };
  });
  expect(focus.wrapperShadow).not.toBe('none');
  expect(focus.inputShadow).toBe('none');
});

test('users list exposes every filter and bulk selection on phones', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('users');
  await expect(page.locator('.um-mobile-card').first()).toBeVisible({ timeout: 15000 });

  for (const label of ['All', 'Online', 'Active', 'Disabled', 'Expiring', 'Expired', 'Out of data']) {
    await expect(page.getByRole('button', { name: new RegExp(`^${label}\\b`) }).first()).toBeVisible();
  }
  expect(await page.locator('.um-filters').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

  const avatar = page.locator('.um-avatar-select').first();
  await expect(avatar.locator('.um-avatar-checkmark')).toBeVisible();
  await avatar.click();
  await expect(page.locator('.um-bulkbar')).toContainText('1 selected');

  // The filter row is filters only; no Select page action may sit in it.
  await expect(page.locator('.um-select-page')).toHaveCount(0);
});

test('audit log shows severity and structured source detail', async ({ page }) => {
  await page.goto('settings?tab=logs&logtab=audit');
  await expect(page.locator('#audit-view .dt-row').first()).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#audit-view .dt-th').filter({ hasText: 'Severity' })).toBeVisible();
  await expect(page.locator('.adt-sev').first()).toBeVisible();

  await page.locator('.adt-search input').fill('Signed in.');
  await expect(page.locator('#audit-view .dt-row').first()).toBeVisible();
  await page.locator('#audit-view .dt-row').first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('IP address');
  await expect(dialog).toContainText('User agent');
  await expect(dialog).toContainText('Raw event');
  await page.locator('.modal-close').click();

  const severity = page.locator('.adt-filter').filter({ hasText: 'Severity' }).locator('select');
  await severity.selectOption('warning');
  await expect(severity).toHaveValue('warning');
  await severity.selectOption('all');
  await expect(page.getByRole('button', { name: /Export CSV/i })).toHaveCount(0);
});

test('security separates panel sign-ins and exposes alert status', async ({ page }) => {
  const origin = new URL(page.url()).origin;
  const res = await page.request.post(new URL('/api/login', page.url()).toString(), {
    form: { username: 'ghost-audit-e2e', password: 'wrong-password' },
    headers: { Origin: origin },
  });
  expect([401, 429]).toContain(res.status());

  await page.goto('settings?tab=logs&logtab=security');
  await expect(page.locator('.sp-stat').filter({ hasText: 'Panel sign-in failures' })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('link', { name: 'Configure alerts' })).toBeVisible();
  if (res.status() === 401) {
    await expect(page.getByText('Top source IPs')).toBeVisible();
    await expect(page.locator('.sp-ev-tags').filter({ hasText: 'Failed sign-in' }).first()).toBeVisible();

    await page.evaluate(() => window.dispatchEvent(new Event('ovmanager-prefs-changed')));
    await page.waitForTimeout(1200);
    await page.locator('.notification-wrap .icon-btn').click();
    await expect(page.locator('.notification-popover')).toContainText('panel sign-in failures');
  }

  await page.goto('settings?tab=notifications');
  await expect(page.getByText('Current security status')).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('link', { name: 'Open security logs' })).toBeVisible();
});
