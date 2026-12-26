import { devices, expect, test, type Page } from '@playwright/test';
import { firstUser, household, secondUser, signIn } from './fixtures';

type ShoppingSession = Awaited<ReturnType<typeof shoppingSession>>;

async function shoppingSession(page: Page, origin: string) {
  await expect(page.getByRole('heading', { name: household })).toBeVisible();
  const { csrfToken } = await (await page.request.get('/api/session')).json();
  const headers = { Origin: origin, 'X-CSRF-Token': csrfToken };
  return {
    async write(path: string, data: object, method: 'POST' | 'PUT' = 'POST') {
      const response = await page.request.fetch(path, { headers, method, data });
      expect(response.status(), path).toBe(method === 'POST' && !path.endsWith('/cook') ? 201 : 200);
      return response.json();
    },
  };
}

async function prepareShopping(session: ShoppingSession, tag = String(Date.now())) {
  const pasta = `Pasta ${tag}`;
  const onion = `Onion ${tag}`;
  const diced = `Diced vegetables ${tag}`;
  const member = await session.write('/api/members', { name: `Shopper ${tag}`, role: 'CHILD' });
  const ingredients = [
    { name: pasta, quantity: '800', unit: 'G' },
    { name: onion, quantity: '1', unit: 'COUNT' },
    { name: diced, quantity: '3', unit: 'COUNT' },
  ];
  const recipe = await session.write('/api/recipes', { name: `Bolognese ${tag}`, basePortions: 12, ingredients });
  const other = await session.write('/api/recipes', {
    name: `Pasta lunch ${tag}`, basePortions: 1, ingredients: [{ name: pasta, quantity: '0.2', unit: 'KG' }],
  });
  return { pasta, onion, diced, member, recipe, other };
}

async function setShoppingRange(page: Page, start: string, end: string) {
  await page.getByLabel('Start date').fill(start);
  await page.getByLabel('End date').fill(end);
  await page.getByRole('button', { name: 'Refresh list' }).click();
}

function requiredRow(page: Page, name: string) {
  return page.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) });
}

test('both parents see the same shopping list for a custom range', async ({ browser, baseURL }) => {
  const desktop = await browser.newPage({ baseURL });
  const phone = await browser.newPage({ baseURL, ...devices['Pixel 7'] });
  await signIn(desktop, firstUser);
  await signIn(phone, secondUser);
  const session = await shoppingSession(desktop, baseURL!);
  const { member, recipe, other, pasta, diced, onion } = await prepareShopping(session, process.env.SMOKE_SHOPPING_RUN);
  const dinerIds = [member.id];
  const first = await session.write('/api/planner/meals', {
    date: '2026-09-07', slot: 'DINNER', recipeId: recipe.id, dinerIds, portionOverride: 6, newCookDate: '2026-09-07',
  });
  await session.write('/api/planner/meals', {
    date: '2026-09-14', slot: 'DINNER', batchId: first.batchId, dinerIds, portionOverride: 6,
  });
  await session.write('/api/planner/meals', {
    date: '2026-09-13', slot: 'LUNCH', recipeId: other.id, dinerIds, newCookDate: '2026-09-13',
  });
  await session.write('/api/planner/meals', { date: '2026-09-08', slot: 'LUNCH', recipeId: other.id, dinerIds });

  await desktop.getByRole('link', { name: 'Shopping', exact: true }).click();
  const planner = await (await desktop.request.get('/api/planner')).json();
  await expect(desktop.getByLabel('Start date')).toHaveValue(planner.weekStart);
  await setShoppingRange(desktop, '2026-09-13', '2026-09-07');
  await expect(desktop.getByRole('alert')).toContainText('The end date must be on or after the start date.');
  await setShoppingRange(desktop, '2026-09-07', '2026-09-13');
  await expect(requiredRow(desktop, pasta)).toContainText('1 kg');
  await expect(requiredRow(desktop, diced)).toContainText('3');
  await expect(requiredRow(desktop, onion)).toContainText('1');
  const batches = desktop.getByRole('region', { name: 'Batches to cook' });
  await expect(batches.getByRole('link', { name: recipe.name, exact: true })).toHaveCount(1);
  await expect(batches.getByRole('link', { name: other.name, exact: true })).toBeVisible();
  const gaps = desktop.getByRole('region', { name: 'Meals without a cooking batch' });
  await expect(gaps.getByRole('link', { name: other.name, exact: true })).toHaveAttribute('href', '#planner/2026-09-08');

  await phone.goto('/#shopping/2026-09-07/2026-09-13');
  await expect(requiredRow(phone, pasta)).toContainText('1 kg');
  expect(await phone.getByRole('table').innerText()).toBe(await desktop.getByRole('table').innerText());
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await phone.evaluate(() => window.innerWidth),
  );
  const screenshot = process.env.SMOKE_SHOPPING_SCREENSHOT;
  if (screenshot) await phone.screenshot({ path: screenshot, scale: 'css' });
  await phone.reload();
  await expect(phone.getByLabel('End date')).toHaveValue('2026-09-13');
  await setShoppingRange(phone, '2001-01-01', '2001-01-01');
  await expect(phone.getByText('No ingredients required for this date range.')).toBeVisible();
  await desktop.close();
  await phone.close();
});

test('refresh reflects portion and recipe edits and drops ingredients after cooking', async ({ browser, baseURL }) => {
  const desktop = await browser.newPage({ baseURL });
  const otherParent = await browser.newPage({ baseURL });
  await signIn(desktop, firstUser);
  await signIn(otherParent, secondUser);
  const first = await shoppingSession(desktop, baseURL!);
  const second = await shoppingSession(otherParent, baseURL!);
  const { member, recipe, pasta } = await prepareShopping(first);
  const dinerIds = [member.id];
  const initial = await first.write('/api/planner/meals', {
    date: '2026-10-05', slot: 'DINNER', recipeId: recipe.id, dinerIds, portionOverride: 4, newCookDate: '2026-10-05',
  });
  await second.write('/api/planner/meals', {
    date: '2026-10-12', slot: 'DINNER', batchId: initial.batchId, dinerIds, portionOverride: 2,
  });
  await desktop.goto('/#shopping/2026-10-05/2026-10-11');
  const pastaRow = requiredRow(desktop, pasta);
  await expect(pastaRow).toContainText('400 g');

  async function refresh() {
    const refreshed = desktop.waitForResponse((response) => new URL(response.url()).pathname === '/api/shopping');
    await desktop.getByRole('button', { name: 'Refresh list' }).click();
    expect((await refreshed).ok()).toBe(true);
    await expect(desktop.getByRole('heading', { name: 'Shopping list' })).toBeVisible();
  }

  function serving(day: string) {
    return otherParent.getByRole('region', { name: day, exact: true })
      .getByRole('region', { name: 'Dinner', exact: true })
      .getByRole('listitem').filter({ hasText: recipe.name });
  }

  await otherParent.goto('/#planner/2026-10-12');
  await serving('Monday, Oct 12').getByRole('button', { name: `Edit ${recipe.name}` }).click();
  const dialog = otherParent.getByRole('dialog');
  await dialog.getByLabel('Meal date').fill('2026-10-13');
  await dialog.getByRole('button', { name: 'Save meal' }).click();
  await expect(serving('Tuesday, Oct 13').getByRole('link')).toBeVisible();
  await refresh();
  await expect(pastaRow).toContainText('400 g');

  await serving('Tuesday, Oct 13').getByRole('button', { name: `Edit ${recipe.name}` }).click();
  await expect(dialog.getByRole('spinbutton', { name: 'Portions' })).toHaveValue('2');
  await dialog.getByRole('spinbutton', { name: 'Portions' }).fill('4');
  await dialog.getByRole('button', { name: 'Save meal' }).click();
  await expect(serving('Tuesday, Oct 13')).toContainText('4 portions');
  await refresh();
  await expect(pastaRow).toContainText('533.334 g');

  await second.write(`/api/recipes/${recipe.id}`, {
    name: recipe.name, basePortions: 12, version: recipe.version,
    ingredients: [{ name: pasta, quantity: '600', unit: 'G' }],
  }, 'PUT');
  await refresh();
  await expect(pastaRow).toContainText('400 g');

  await serving('Tuesday, Oct 13').getByRole('link').click();
  const batch = otherParent.locator('.batch-card').filter({ hasText: recipe.name });
  await batch.getByText('Mark cooked', { exact: true }).click();
  await expect(batch.getByRole('spinbutton', { name: 'Cooked yield' })).toHaveValue('8');
  await batch.getByRole('button', { name: 'Save cooked batch' }).click();
  await expect(batch.getByText('Cooked yield: 8 portions · 8 allocated · 0 unassigned')).toBeVisible();
  await refresh();
  await expect(pastaRow).toHaveCount(0);
  await expect(desktop.getByRole('link', { name: recipe.name, exact: true })).toHaveCount(0);
  await desktop.close();
  await otherParent.close();
});

test('shopping list regeneration survives a restart', async ({ page }) => {
  test.skip(!process.env.SMOKE_RESTART_CHECK, 'Run explicitly after the service restart.');
  const tag = process.env.SMOKE_SHOPPING_RUN;
  if (!tag) throw new Error('Set SMOKE_SHOPPING_RUN to the tag used to create the shopping list inputs.');
  await signIn(page, secondUser);
  await page.goto('/#shopping/2026-09-07/2026-09-13');
  await expect(requiredRow(page, `Pasta ${tag}`)).toContainText('1 kg');
  await expect(page.getByRole('link', { name: `Bolognese ${tag}`, exact: true })).toHaveCount(1);
});
