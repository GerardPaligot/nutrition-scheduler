import { expect, request, type Browser, type Locator, type Page } from '@playwright/test';

export const household = process.env.SMOKE_HOUSEHOLD ?? 'Smoke household';
const origin = process.env.SMOKE_ORIGIN ?? 'http://localhost:8080';
const managerToken = process.env.SMOKE_MANAGER_TOKEN ?? '';

export const phoneScreen = { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true };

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

/** Writes through the API as a paired page. Put `tag` in names, because all the tests share one household. */
export async function apiSession(page: Page, origin: string) {
  await expect(page.getByRole('heading', { name: household })).toBeVisible();
  const { csrfToken } = await (await page.request.get('/api/session')).json();
  const headers = { Origin: origin, 'X-CSRF-Token': csrfToken };
  const tag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  async function write(method: 'POST' | 'PUT' | 'DELETE', path: string, data?: object) {
    const response = await page.request.fetch(`/api${path}`, { method, headers, data });
    expect(response.ok(), path).toBe(true);
    return response.status() === 204 ? undefined : response.json();
  }
  return { write, tag };
}

export async function managerPage(browser: Browser) {
  const context = await browser.newContext({ baseURL: origin });
  await context.addCookies([{ name: 'nutrition_device', value: managerToken, domain: new URL(origin).hostname, path: '/api' }]);
  return context.newPage();
}

/** The page refreshes when the user returns to it. */
export async function returnToPage(page: Page) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
}

/** Chooses an option of a Base UI select by its visible text. The list opens outside the select and outside its dialog. */
export async function chooseOption(select: Locator, option: string | RegExp) {
  await select.click();
  await select.page().getByRole('option', { name: option, exact: true }).click();
  await expect(select).toHaveText(option);
}

/** Searches for a recipe by its name in the field of the meal dialog, and chooses it. */
export async function chooseRecipe(field: Locator, name: string) {
  await field.fill(name);
  await field.page().getByRole('option', { name, exact: true }).click();
  await expect(field).toHaveValue(name);
}

/** Opens a removal question with its control, checks that it asks, and accepts it. */
export async function confirmRemoval(control: Locator, question: string | RegExp, action: string) {
  await control.click();
  const confirmation = control.page().getByRole('alertdialog', { name: question });
  await confirmation.getByRole('button', { name: action, exact: true }).click();
  await expect(confirmation).toBeHidden();
}
