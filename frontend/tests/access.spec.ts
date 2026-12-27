import { expect, test } from '@playwright/test';
import { confirmRemoval, household, managerPage, pairDevice, pairingKey, pairWith } from './fixtures';

test('a device needs a key that works once and writes need its origin and token', async ({ page, browser, request, baseURL }) => {
  const anonymous = await request.get('/api/session');
  expect(anonymous.status()).toBe(401);
  expect(anonymous.headers()['cache-control']).toBe('no-store');

  const key = await pairingKey();
  const foreign = await request.post('/api/pair', { headers: { Origin: 'https://other.example' }, data: { key } });
  expect(foreign.status()).toBe(403);

  await page.goto('/');
  await pairWith(page, 'AAAAA-AAAAA');
  await expect(page.getByRole('status')).toHaveText('This key is wrong, used or expired. Create another one.');
  await pairWith(page, key.toLowerCase());
  await expect(page.getByRole('heading', { name: household })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: household })).toBeVisible();

  const second = await browser.newPage({ baseURL });
  await second.goto('/');
  await pairWith(second, key);
  await expect(second.getByRole('status')).toHaveText('This key is wrong, used or expired. Create another one.');

  const unprotected = await page.request.post('/api/members', {
    headers: { Origin: baseURL! }, data: { name: 'Lou', role: 'CHILD' },
  });
  expect(unprotected.status()).toBe(403);
});

test('the managing device pairs and removes another device', async ({ browser, baseURL }) => {
  const manager = await managerPage(browser);
  await manager.goto('/#household');
  await expect(manager.getByText('This device', { exact: true })).toBeVisible();
  await manager.getByRole('button', { name: 'Pair a device' }).click();
  await expect(manager.locator('#pairing-key')).toHaveText(/^\w{5}-\w{5}$/);
  const key = await manager.locator('#pairing-key').textContent();

  const context = await browser.newContext({ baseURL, userAgent: 'Smoke iPhone' });
  const phone = await context.newPage();
  await phone.goto(`/#pair/${key}`);
  await expect(phone.getByLabel('Pairing key')).toHaveValue(key!);
  expect(phone.url()).not.toContain('pair');
  await phone.getByRole('button', { name: 'Pair device' }).click();
  await phone.getByRole('link', { name: 'Household', exact: true }).click();
  await expect(phone.getByRole('heading', { name: 'Household members' })).toBeVisible();
  await expect(phone.getByRole('heading', { name: 'Devices' })).toBeHidden();
  expect((await phone.request.get('/api/devices')).status()).toBe(403);

  await manager.reload();
  if (process.env.SMOKE_DEVICES_SCREENSHOT) {
    await manager.getByRole('button', { name: 'Pair a device' }).click();
    await expect(manager.locator('#pairing-key')).not.toBeEmpty();
    await manager.setViewportSize({ width: 390, height: 844 });
    await manager.screenshot({ path: process.env.SMOKE_DEVICES_SCREENSHOT, fullPage: true });
  }
  const remove = manager.getByRole('button', { name: /^Remove iPhone/ });
  await confirmRemoval(remove, /^Remove iPhone/, 'Remove device');
  await expect(remove).toHaveCount(0);
  await phone.reload();
  await expect(phone.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
});

test('a paired device survives a restart', async ({ browser, page }) => {
  test.skip(!process.env.SMOKE_RESTART_CHECK, 'runs after the restart');
  const manager = await managerPage(browser);
  await manager.goto('/');
  await expect(manager.getByRole('heading', { name: household })).toBeVisible();
  await pairDevice(page);
  await expect(page.getByRole('heading', { name: household })).toBeVisible();
});
