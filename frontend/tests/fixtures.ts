import { expect, request, type Browser, type Page } from '@playwright/test';

export const household = process.env.SMOKE_HOUSEHOLD ?? 'Smoke household';
const origin = process.env.SMOKE_ORIGIN ?? 'http://localhost:8080';
const managerToken = process.env.SMOKE_MANAGER_TOKEN ?? '';

/** Creates a key with the managing device that smoke.sh paired. */
export async function pairingKey() {
  const manager = await request.newContext({
    baseURL: origin, extraHTTPHeaders: { Cookie: `nutrition_device=${managerToken}`, Origin: origin },
  });
  try {
    const { csrfToken } = await (await manager.get('/api/session')).json();
    const offered = await manager.post('/api/devices/key', { headers: { 'X-CSRF-Token': csrfToken } });
    expect(offered.status()).toBe(200);
    return (await offered.json()).key as string;
  } finally {
    await manager.dispose();
  }
}

export async function pairWith(page: Page, key: string) {
  await page.getByLabel('Pairing key').fill(key);
  await page.getByRole('button', { name: 'Pair device' }).click();
}

export async function pairDevice(page: Page) {
  await page.goto('/');
  await pairWith(page, await pairingKey());
}

export async function managerPage(browser: Browser) {
  const context = await browser.newContext({ baseURL: origin });
  await context.addCookies([{ name: 'nutrition_device', value: managerToken, domain: new URL(origin).hostname, path: '/api' }]);
  return context.newPage();
}
