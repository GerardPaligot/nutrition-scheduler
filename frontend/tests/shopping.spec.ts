import { devices, expect, test, type Locator, type Page } from '@playwright/test';
import { chooseOption, household, pairDevice } from './fixtures';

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

function shoppingLine(page: Page, name: string) {
  return page.getByRole('region', { name: 'Ingredients required' }).getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) });
}

async function expectLine(line: Locator, required: string, atHome: string, toBuy: string) {
  await expect(line.getByRole('definition')).toHaveText([required, atHome, toBuy]);
}

async function openForm(line: Locator) {
  await line.getByRole('button', { name: 'Edit' }).click();
  return line.getByRole('form');
}

async function enterAtHome(line: Locator, quantity: string, unit: string) {
  const form = await openForm(line);
  await form.getByLabel('Quantity at home').fill(quantity);
  await chooseOption(form.getByRole('combobox', { name: 'Unit' }), unit);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
}

/** Plans one batch that needs 800 g of pasta. `grow` changes the plan so that it needs 1 kg. */
async function planPasta(session: ShoppingSession, date: string) {
  const { member, recipe, pasta, onion } = await prepareShopping(session, `${date} ${Date.now()}`);
  const meal = await session.write('/api/planner/meals', {
    date, slot: 'DINNER', recipeId: recipe.id, dinerIds: [member.id], portionOverride: 12, newCookDate: date,
  });
  const grow = () => session.write(`/api/batches/${meal.batchId}`, { cookDate: date, fixedYield: 15, version: 1 }, 'PUT');
  return { pasta, onion, grow };
}

test('both parents see the same shopping list for a custom range', async ({ browser, baseURL }) => {
  const desktop = await browser.newPage({ baseURL });
  const phone = await browser.newPage({ baseURL, ...devices['Pixel 7'] });
  await pairDevice(desktop);
  await pairDevice(phone);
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
  await expectLine(shoppingLine(desktop, pasta), '1 kg', 'None', '1 kg');
  await expectLine(shoppingLine(desktop, diced), '3', 'None', '3');
  await expectLine(shoppingLine(desktop, onion), '1', 'None', '1');
  await enterAtHome(shoppingLine(desktop, pasta), '300', 'g');
  const batches = desktop.getByRole('region', { name: 'Batches to cook' });
  await expect(batches.getByRole('link', { name: recipe.name, exact: true })).toHaveCount(1);
  await expect(batches.getByRole('link', { name: other.name, exact: true })).toBeVisible();
  const gaps = desktop.getByRole('region', { name: 'Meals without a cooking batch' });
  await expect(gaps.getByRole('link', { name: other.name, exact: true })).toHaveAttribute('href', '#planner/2026-09-08');

  await phone.goto('/#shopping/2026-09-07/2026-09-13');
  await expectLine(shoppingLine(phone, pasta), '1 kg', '300 g', '700 g');
  const ingredients = (page: Page) => page.getByRole('region', { name: 'Ingredients required' }).getByRole('list');
  expect(await ingredients(phone).textContent()).toBe(await ingredients(desktop).textContent());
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
  await pairDevice(desktop);
  await pairDevice(otherParent);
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
  const pastaRow = shoppingLine(desktop, pasta);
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
  await expect(dialog.getByRole('textbox', { name: 'Portions' })).toHaveValue('2');
  await dialog.getByRole('textbox', { name: 'Portions' }).fill('4');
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
  await expect(batch.getByRole('textbox', { name: 'Cooked yield' })).toHaveValue('8');
  await batch.getByRole('button', { name: 'Save cooked batch' }).click();
  await expect(batch.getByText('Cooked yield: 8 portions · 8 allocated · 0 unassigned')).toBeVisible();
  await refresh();
  await expect(pastaRow).toHaveCount(0);
  await expect(desktop.getByRole('link', { name: recipe.name, exact: true })).toHaveCount(0);
  await desktop.close();
  await otherParent.close();
});

test('a quantity at home reduces what is left to buy and follows the plan', async ({ page, browser, baseURL }) => {
  await pairDevice(page);
  const session = await shoppingSession(page, baseURL!);
  const { pasta, onion, grow } = await planPasta(session, '2027-05-03');
  await page.goto('/#shopping/2027-05-03/2027-05-09');
  const line = shoppingLine(page, pasta);
  await expectLine(line, '800 g', 'None', '800 g');

  const form = await openForm(line);
  const quantity = form.getByLabel('Quantity at home');
  await expect(quantity).toBeFocused();
  await quantity.fill('-5');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(line.getByRole('alert')).toContainText('Enter zero or a positive number');
  await expect(quantity).toHaveValue('-5');
  await quantity.fill('300');
  await form.getByRole('button', { name: 'Save' }).click();
  await expectLine(line, '800 g', '300 g', '500 g');
  await expect(form).toBeHidden();
  await expect(line.getByRole('alert')).toBeHidden();
  await expect(line.getByRole('button', { name: `Edit what is at home: ${pasta}, 800 g required` })).toBeFocused();

  await grow();
  await page.getByRole('button', { name: 'Refresh list' }).click();
  await expectLine(line, '1 kg', '300 g', '700 g');
  await page.reload();
  await expectLine(line, '1 kg', '300 g', '700 g');

  await openForm(line);
  await quantity.fill('0,3');
  await chooseOption(form.getByRole('combobox', { name: 'Unit' }), 'kg');
  await form.getByRole('button', { name: 'Save' }).click();
  await expectLine(line, '1 kg', '0.3 kg', '700 g');

  const onionForm = await openForm(shoppingLine(page, onion));
  await expect(onionForm.getByLabel('Quantity at home')).toBeVisible();
  await expect(onionForm.getByRole('combobox', { name: 'Unit' })).toHaveCount(0);
  await expect(onionForm.getByRole('button', { name: 'Clear' })).toHaveCount(0);

  const partner = await browser.newPage({ baseURL });
  await pairDevice(partner);
  await partner.goto('/#shopping/2027-05-03/2027-05-09');
  await expectLine(shoppingLine(partner, pasta), '1 kg', '0.3 kg', '700 g');
  await partner.close();

  await openForm(line);
  await form.getByRole('button', { name: 'Clear' }).click();
  await expectLine(line, '1 kg', 'None', '1 kg');
  await expect(line.getByRole('button', { name: 'Edit' })).toBeFocused();
});

test('a stale quantity at home is rejected and keeps the input', async ({ page, browser, baseURL }) => {
  await pairDevice(page);
  const { pasta } = await planPasta(await shoppingSession(page, baseURL!), '2027-05-10');
  const partner = await browser.newPage({ baseURL });
  await pairDevice(partner);
  for (const parent of [page, partner]) await parent.goto('/#shopping/2027-05-10/2027-05-16');
  const line = shoppingLine(page, pasta);
  const partnerLine = shoppingLine(partner, pasta);
  const form = await openForm(line);
  const quantity = form.getByLabel('Quantity at home');
  await quantity.fill('100');
  await expectLine(partnerLine, '800 g', 'None', '800 g');
  await enterAtHome(partnerLine, '500', 'g');

  // A refresh shows the newer entry, but the form still belongs to the version that the parent edited.
  await page.getByRole('button', { name: 'Refresh list' }).click();
  await expectLine(line, '800 g', '500 g', '300 g');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(line.getByRole('alert')).toContainText('changed on another device');
  await expect(quantity).toHaveValue('100');
  await line.getByRole('button', { name: 'Reload list' }).click();
  await expect(line.getByRole('alert')).toBeHidden();
  await expect(quantity).toHaveValue('500');
  await quantity.fill('600');
  await form.getByRole('button', { name: 'Save' }).click();
  await expectLine(line, '800 g', '600 g', '200 g');
  await partner.close();
});

test('unsaved input stays out of another date range', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { pasta } = await planPasta(await shoppingSession(page, baseURL!), '2027-05-17');
  await page.goto('/#shopping/2027-05-17/2027-05-23');
  const line = shoppingLine(page, pasta);
  await expectLine(line, '800 g', 'None', '800 g');
  await setShoppingRange(page, '2027-05-17', '2027-05-24');
  await expect(page).toHaveURL(/2027-05-24$/);
  await expectLine(line, '800 g', 'None', '800 g');
  await (await openForm(line)).getByLabel('Quantity at home').fill('300');
  // The first range is still in the cache, so the page swaps the lists without a loading state.
  await page.goBack();
  await expect(page).toHaveURL(/2027-05-23$/);
  await expect(line.getByRole('form')).toHaveCount(0);
  await expect((await openForm(line)).getByLabel('Quantity at home')).toHaveValue('');
});

test('have enough credits the required quantity and later demand is left to buy', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { pasta, grow } = await planPasta(await shoppingSession(page, baseURL!), '2027-06-07');
  await page.goto('/#shopping/2027-06-07/2027-06-13');
  const line = shoppingLine(page, pasta);
  const haveEnough = line.getByRole('button', { name: 'Have enough' });
  await haveEnough.click();
  await expectLine(line, '800 g', '800 g', '0 g');
  await expect(haveEnough).toBeDisabled();
  await expect(haveEnough).toBeFocused();
  await grow();
  await page.getByRole('button', { name: 'Refresh list' }).click();
  await expectLine(line, '1 kg', '800 g', '200 g');
  await expect(haveEnough).toBeEnabled();
});

test('have enough refuses a requirement that is no longer on screen', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { pasta, grow } = await planPasta(await shoppingSession(page, baseURL!), '2027-06-14');
  await page.goto('/#shopping/2027-06-14/2027-06-20');
  const line = shoppingLine(page, pasta);
  await expectLine(line, '800 g', 'None', '800 g');
  await grow();
  await line.getByRole('button', { name: 'Have enough' }).click();
  await expect(line.getByRole('alert')).toContainText('The required quantity changed.');
  await line.getByRole('button', { name: 'Reload list' }).click();
  await expectLine(line, '1 kg', 'None', '1 kg');
  await expect(line.getByRole('alert')).toBeHidden();
});

test('the shopping list fits a phone, a tablet, and a computer', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { pasta } = await planPasta(await shoppingSession(page, baseURL!), '2027-06-21');
  await page.goto('/#shopping/2027-06-21/2027-06-27');
  const line = shoppingLine(page, pasta);
  await openForm(line);
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(line.getByRole('form')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${width}px`).toBeLessThanOrEqual(width);
    for (const button of await line.getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      expect(box.x + box.width, `${width}px`).toBeLessThanOrEqual(width);
      if (width === 360) expect(box.height).toBeGreaterThanOrEqual(44);
    }
  }
});

test('shopping list regeneration survives a restart', async ({ page }) => {
  test.skip(!process.env.SMOKE_RESTART_CHECK, 'Run explicitly after the service restart.');
  const tag = process.env.SMOKE_SHOPPING_RUN;
  if (!tag) throw new Error('Set SMOKE_SHOPPING_RUN to the tag used to create the shopping list inputs.');
  await pairDevice(page);
  await page.goto('/#shopping/2026-09-07/2026-09-13');
  await expectLine(shoppingLine(page, `Pasta ${tag}`), '1 kg', '300 g', '700 g');
  await expect(page.getByRole('link', { name: `Bolognese ${tag}`, exact: true })).toHaveCount(1);
});
