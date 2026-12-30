import { devices, expect, test, type Locator, type Page } from '@playwright/test';
import { chooseOption, confirmRemoval, household, pairDevice } from './fixtures';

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
  return page.getByRole('region', { name: 'Items to buy' }).getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) });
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

function tickBox(page: Page, name: string) {
  return shoppingLine(page, name).getByRole('checkbox');
}

function sectionGroup(page: Page, name: string) {
  return page.getByRole('region', { name: 'Items to buy' }).getByRole('region', { name, exact: true });
}

/** Fills the item dialog that is open, and saves it. */
async function saveItem(page: Page, fields: { name?: string; quantity?: string; unit?: string; section?: string }) {
  const dialog = page.getByRole('dialog');
  if (fields.name !== undefined) await dialog.getByLabel('Item name').fill(fields.name);
  if (fields.quantity !== undefined) await dialog.getByLabel('Quantity (optional)').fill(fields.quantity);
  if (fields.unit) await chooseOption(dialog.getByRole('combobox', { name: 'Unit' }), fields.unit);
  if (fields.section !== undefined) await dialog.getByLabel('Section').fill(fields.section);
  await dialog.getByRole('button', { name: 'Save item' }).click();
  await expect(dialog).toBeHidden();
}

async function saveSection(page: Page, name: string, section: string) {
  await shoppingLine(page, name).getByRole('button', { name: 'Section' }).click();
  const dialog = page.getByRole('dialog', { name: 'Store section' });
  await dialog.getByLabel('Section').fill(section);
  await dialog.getByRole('button', { name: 'Save section' }).click();
  await expect(dialog).toBeHidden();
}

/** Plans one batch that needs 800 g of pasta. `grow` changes the plan so that it needs 1 kg. */
async function planPasta(session: ShoppingSession, date: string) {
  const { member, recipe, pasta, onion, diced } = await prepareShopping(session, `${date} ${Date.now()}`);
  const meal = await session.write('/api/planner/meals', {
    date, slot: 'DINNER', recipeId: recipe.id, dinerIds: [member.id], portionOverride: 12, newCookDate: date,
  });
  let version = 1;
  const cookFor = (portions: number) => session.write(`/api/batches/${meal.batchId}`, { cookDate: date, fixedYield: portions, version: version++ }, 'PUT');
  return { pasta, onion, diced, cookFor, grow: () => cookFor(15) };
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
  // The restart test reads these again.
  await tickBox(desktop, pasta).click();
  await expect(tickBox(desktop, pasta)).toBeChecked();
  await saveSection(desktop, onion, `Vegetables ${process.env.SMOKE_SHOPPING_RUN ?? onion}`);
  await desktop.getByRole('button', { name: 'Add item' }).click();
  await saveItem(desktop, { name: `Dish soap ${process.env.SMOKE_SHOPPING_RUN ?? onion}`, quantity: '2' });
  const batches = desktop.getByRole('region', { name: 'Batches to cook' });
  await expect(batches.getByRole('link', { name: recipe.name, exact: true })).toHaveCount(1);
  await expect(batches.getByRole('link', { name: other.name, exact: true })).toBeVisible();
  const gaps = desktop.getByRole('region', { name: 'Meals without a cooking batch' });
  await expect(gaps.getByRole('link', { name: other.name, exact: true })).toHaveAttribute('href', '#planner/2026-09-08');

  await phone.goto('/#shopping/2026-09-07/2026-09-13');
  await expectLine(shoppingLine(phone, pasta), '1 kg', '300 g', '700 g');
  const ingredients = (page: Page) => page.getByRole('region', { name: 'Items to buy' });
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

test('a tick is saved for both devices and follows the quantity to buy', async ({ page, browser, baseURL }) => {
  await pairDevice(page);
  const { pasta, onion, cookFor } = await planPasta(await shoppingSession(page, baseURL!), '2027-07-05');
  const partner = await browser.newPage({ baseURL });
  await pairDevice(partner);
  for (const parent of [page, partner]) {
    await parent.goto('/#shopping/2027-07-05/2027-07-11');
    await expect(tickBox(parent, pasta)).not.toBeChecked();
  }
  // Quick ticks do not wait for each other. The visible name is the target.
  for (const name of [pasta, onion]) await shoppingLine(page, name).getByText(name, { exact: true }).click();
  for (const name of [pasta, onion]) await expect(tickBox(page, name)).toBeChecked();
  await expect(shoppingLine(page, pasta).getByText(pasta, { exact: true })).toHaveCSS('color', await mutedColor(page));
  await page.reload();
  await expect(tickBox(page, pasta)).toBeChecked();
  await expectLine(shoppingLine(page, pasta), '800 g', 'None', '800 g');

  await expect(tickBox(partner, pasta)).not.toBeChecked();
  await returnTo(partner);
  await expect(tickBox(partner, pasta)).toBeChecked();
  await tickBox(partner, onion).click();
  await expect(tickBox(partner, onion)).not.toBeChecked();
  await page.getByRole('button', { name: 'Refresh list' }).click();
  await expect(tickBox(page, onion)).not.toBeChecked();

  await cookFor(6);
  await page.getByRole('button', { name: 'Refresh list' }).click();
  await expectLine(shoppingLine(page, pasta), '400 g', 'None', '400 g');
  await expect(tickBox(page, pasta)).toBeChecked();
  await cookFor(15);
  // The partner still sees the earlier quantity, so the server refuses the tick.
  await tickBox(partner, onion).click();
  const onionLine = shoppingLine(partner, onion);
  await expect(onionLine.getByRole('alert')).toContainText('The quantity to buy changed.');
  await expect(tickBox(partner, onion)).not.toBeChecked();
  await onionLine.getByRole('button', { name: 'Reload list' }).click();
  await expect(onionLine.getByRole('alert')).toBeHidden();
  await expectLine(shoppingLine(partner, pasta), '1 kg', 'None', '1 kg');
  await expect(tickBox(partner, pasta)).not.toBeChecked();
  await partner.close();
});

test('the quantity to buy is rounded up and a tick covers the rounded quantity', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { pasta, onion, cookFor } = await planPasta(await shoppingSession(page, baseURL!), '2027-09-13');
  await cookFor(7);
  await page.goto('/#shopping/2027-09-13/2027-09-19');
  await expectLine(shoppingLine(page, pasta), '466.667 g', 'None', '467 g');
  await expectLine(shoppingLine(page, onion), '0.584', 'None', '1');
  await tickBox(page, onion).click();
  await expect(tickBox(page, onion)).toBeChecked();

  await cookFor(8);
  await page.getByRole('button', { name: 'Refresh list' }).click();
  await expectLine(shoppingLine(page, onion), '0.667', 'None', '1');
  await expect(tickBox(page, onion)).toBeChecked();
  await cookFor(15);
  await page.getByRole('button', { name: 'Refresh list' }).click();
  await expectLine(shoppingLine(page, onion), '1.25', 'None', '2');
  await expect(tickBox(page, onion)).not.toBeChecked();
});

/** The color of the text that a parent no longer needs. */
function mutedColor(page: Page) {
  return page.getByRole('region', { name: 'Items to buy' }).getByRole('term').first().evaluate((term) => getComputedStyle(term).color);
}

/** Does what the browser does when the parent returns to the page. */
function returnTo(page: Page) {
  return page.evaluate(() => { window.dispatchEvent(new Event('visibilitychange')); });
}

test('a tick that the connection loses is reported and not shown as saved', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { pasta } = await planPasta(await shoppingSession(page, baseURL!), '2027-07-12');
  await page.goto('/#shopping/2027-07-12/2027-07-18');
  const line = shoppingLine(page, pasta);
  const box = tickBox(page, pasta);
  await expect(box).not.toBeChecked();
  await page.route('**/api/shopping/tick', (route) => route.abort());
  await box.click();
  await expect(line.getByRole('alert')).toContainText('The server is unavailable.');
  await expect(box).not.toBeChecked();
  await page.unroute('**/api/shopping/tick');
  await box.click();
  await expect(box).toBeChecked();
  await expect(line.getByRole('alert')).toBeHidden();

  // A slow answer does not show the change before it is saved.
  let fail = () => {};
  await page.route('**/api/shopping/tick', async (route) => {
    await new Promise<void>((resolve) => { fail = resolve; });
    await route.abort();
  });
  await box.click();
  await expect(line.getByRole('status')).toHaveText('Saving…');
  await expect(box).toBeChecked();
  fail();
  await expect(line.getByRole('alert')).toContainText('The server is unavailable.');
  await expect(box).toBeChecked();
});

test('a tick of an added item that the connection loses is reported', async ({ page, baseURL }) => {
  await pairDevice(page);
  const soap = `Dish soap ${Date.now()}`;
  await page.goto('/#shopping/2027-08-23/2027-08-29');
  await page.getByRole('button', { name: 'Add item' }).click();
  await saveItem(page, { name: soap });
  await page.route('**/api/shopping/items/*/tick', (route) => route.abort());
  await tickBox(page, soap).click();
  await expect(shoppingLine(page, soap).getByRole('alert')).toContainText('The server is unavailable.');
  await expect(tickBox(page, soap)).not.toBeChecked();
  await page.unroute('**/api/shopping/items/*/tick');
  await tickBox(page, soap).click();
  await expect(tickBox(page, soap)).toBeChecked();
  await expect(shoppingLine(page, soap).getByRole('alert')).toBeHidden();
});

test('open forms follow a section that the other parent changes', async ({ page, browser, baseURL }) => {
  await pairDevice(page);
  const { pasta } = await planPasta(await shoppingSession(page, baseURL!), '2027-08-30');
  const partner = await browser.newPage({ baseURL });
  await pairDevice(partner);
  for (const parent of [page, partner]) await parent.goto('/#shopping/2027-08-30/2027-09-05');
  const line = shoppingLine(page, pasta);
  const form = await openForm(line);
  await form.getByLabel('Quantity at home').fill('300');

  // The row moves to another group, but keeps what was typed.
  await saveSection(page, pasta, `Dry ${pasta}`);
  await expect(sectionGroup(page, `Dry ${pasta}`)).toContainText(pasta);
  await expect(form.getByLabel('Quantity at home')).toHaveValue('300');

  await line.getByRole('button', { name: 'Section' }).click();
  const dialog = page.getByRole('dialog', { name: 'Store section' });
  await expect(dialog.getByLabel('Section')).toHaveValue(`Dry ${pasta}`);
  await returnTo(partner);
  // A form that starts before the refresh ends is outdated, and the server refuses it.
  await expect(sectionGroup(partner, `Dry ${pasta}`)).toContainText(pasta);
  await saveSection(partner, pasta, `Pantry ${pasta}`);
  await returnTo(page);
  await expect(dialog.getByLabel('Section')).toHaveValue(`Pantry ${pasta}`);
  await dialog.getByRole('button', { name: 'Save section' }).click();
  await expect(dialog).toBeHidden();
  await expect(sectionGroup(page, `Pantry ${pasta}`)).toContainText(pasta);

  await form.getByRole('button', { name: 'Save' }).click();
  await expectLine(line, '800 g', '300 g', '500 g');
  await expect(form).toBeHidden();
  await partner.close();
});

test('a saved tick shows before a slow refresh of the list ends', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { pasta, onion } = await planPasta(await shoppingSession(page, baseURL!), '2027-08-16');
  await page.goto('/#shopping/2027-08-16/2027-08-22');
  await expect(tickBox(page, pasta)).not.toBeChecked();
  await page.route('**/api/shopping?*', () => {});
  for (const name of [pasta, onion]) {
    await tickBox(page, name).click();
    await expect(tickBox(page, name)).toBeChecked();
  }
  // A mistaken tick can be undone at once.
  await tickBox(page, pasta).click();
  await expect(tickBox(page, pasta)).not.toBeChecked();
});

test('an added item is edited, ticked, and removed, and the plan does not change it', async ({ page, browser, baseURL }) => {
  await pairDevice(page);
  const { pasta, grow } = await planPasta(await shoppingSession(page, baseURL!), '2027-07-19');
  const milk = `Milk ${pasta}`;
  const soap = `Dish soap ${pasta}`;
  await page.goto('/#shopping/2027-07-19/2027-07-25');
  const add = page.getByRole('button', { name: 'Add item' });
  await add.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Item name')).toBeFocused();
  await dialog.getByLabel('Item name').fill(milk);
  await dialog.getByLabel('Quantity (optional)').fill('0');
  await dialog.getByRole('button', { name: 'Save item' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Enter a positive quantity');
  await saveItem(page, { quantity: '1,5', unit: 'l' });
  await expect(add).toBeFocused();
  await expect(shoppingLine(page, milk)).toContainText('1.5 l');
  await add.click();
  await expect(dialog.getByLabel('Item name')).toHaveValue('');
  await saveItem(page, { name: soap });
  await tickBox(page, soap).click();
  await expect(tickBox(page, soap)).toBeChecked();

  const partner = await browser.newPage({ baseURL });
  await pairDevice(partner);
  await partner.goto('/#shopping/2027-07-19/2027-07-25');
  await expect(tickBox(partner, soap)).toBeChecked();
  await expect(tickBox(partner, milk)).not.toBeChecked();

  await grow();
  await page.getByRole('button', { name: 'Refresh list' }).click();
  await expectLine(shoppingLine(page, pasta), '1 kg', 'None', '1 kg');
  await expect(tickBox(page, soap)).toBeChecked();
  const edit = shoppingLine(page, milk).getByRole('button', { name: 'Edit' });
  await edit.click();
  await saveItem(page, { quantity: '2' });
  await expect(shoppingLine(page, milk)).toContainText('2 l');
  await expect(edit).toBeFocused();

  // The partner still has the first version of the milk.
  await partner.context().route('**/api/shopping?*', (route) => route.abort());
  await shoppingLine(partner, milk).getByRole('button', { name: 'Edit' }).click();
  const partnerDialog = partner.getByRole('dialog');
  await partnerDialog.getByLabel('Quantity (optional)').fill('3');
  // The list refreshes behind the dialog, and the dialog keeps what was typed.
  await partner.context().unroute('**/api/shopping?*');
  await returnTo(partner);
  await expect(partner.locator('li').filter({ hasText: milk })).toContainText('2 l');
  await expect(partnerDialog.getByLabel('Quantity (optional)')).toHaveValue('3');
  await partnerDialog.getByRole('button', { name: 'Save item' }).click();
  await expect(partnerDialog.getByRole('alert')).toContainText('changed on another device');
  await expect(partnerDialog.getByLabel('Quantity (optional)')).toHaveValue('3');
  await partnerDialog.getByRole('button', { name: 'Reload list' }).click();
  await expect(partnerDialog).toBeHidden();
  await expect(shoppingLine(partner, milk)).toContainText('2 l');

  await edit.click();
  await confirmRemoval(dialog.getByRole('button', { name: 'Remove item' }), `Remove ${milk} from this list?`, 'Remove item');
  await expect(dialog).toBeHidden();
  await expect(shoppingLine(page, milk)).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(shoppingLine(page, soap)).toBeVisible();

  await tickBox(partner, milk).click();
  await expect(shoppingLine(partner, milk).getByRole('alert')).toContainText('no longer on the shopping list');
  await shoppingLine(partner, milk).getByRole('button', { name: 'Reload list' }).click();
  await expect(shoppingLine(partner, milk)).toHaveCount(0);
  await expect(partner.getByRole('button', { name: 'Add item' })).toBeFocused();
  await partner.close();
});

test('items are grouped by a section that later lists remember', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { pasta, onion } = await planPasta(await shoppingSession(page, baseURL!), '2027-07-26');
  const vegetables = `Vegetables ${pasta}`;
  const dry = `Dry food ${pasta}`;
  await page.goto('/#shopping/2027-07-26/2027-08-01');
  await saveSection(page, onion, vegetables);
  await expect(sectionGroup(page, vegetables)).toContainText(onion);
  // The row moved to the new group, and the focus follows it.
  await expect(shoppingLine(page, onion).getByRole('button', { name: 'Section' })).toBeFocused();
  await expect(sectionGroup(page, 'Pasta, rice and grains')).toContainText(pasta);

  await page.getByRole('button', { name: 'Add item' }).click();
  await expect(page.getByRole('dialog').locator(`option[value="${vegetables}"]`)).toHaveCount(1);
  await saveItem(page, { name: `Carrots ${pasta}`, section: vegetables.toUpperCase() });
  await expect(sectionGroup(page, vegetables.toUpperCase()).getByRole('listitem')).toHaveCount(2);
  // The latest spelling renames the group, so a parent can correct it.
  await saveSection(page, onion, vegetables);
  await expect(sectionGroup(page, vegetables).getByRole('listitem')).toHaveCount(2);
  await expect(sectionGroup(page, vegetables).getByRole('listitem').first()).toContainText(`Carrots ${pasta}`);
  await saveSection(page, pasta, dry);
  await expect(page.getByRole('region', { name: 'Items to buy' }).getByRole('heading', { level: 3 })).toHaveText(['Fruit and vegetables', dry, vegetables]);

  await setShoppingRange(page, '2027-07-26', '2027-08-02');
  await expect(page).toHaveURL(/2027-08-02$/);
  await expect(sectionGroup(page, vegetables).getByRole('listitem')).toHaveCount(1);
  await expect(sectionGroup(page, vegetables)).toContainText(onion);
  await saveSection(page, onion, '');
  await expect(sectionGroup(page, vegetables)).toHaveCount(0);
  await expect(sectionGroup(page, 'Fruit and vegetables')).toContainText(onion);
});

test('a new list is grouped by type of food, and a correction is remembered', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { pasta, onion, diced } = await planPasta(await shoppingSession(page, baseURL!), '2028-01-03');
  const soap = `Dish soap ${pasta}`;
  const headings = page.getByRole('region', { name: 'Items to buy' }).getByRole('heading', { level: 3 });
  await page.goto('/#shopping/2028-01-03/2028-01-09');
  await page.getByRole('button', { name: 'Add item' }).click();
  await saveItem(page, { name: soap });
  await expect(headings).toHaveText(['Fruit and vegetables', 'Pasta, rice and grains', 'Household products']);
  for (const name of [onion, diced]) await expect(sectionGroup(page, 'Fruit and vegetables')).toContainText(name);
  await expect(sectionGroup(page, 'Household products')).toContainText(soap);

  await saveSection(page, onion, 'Other');
  await expect(sectionGroup(page, 'Other')).toContainText(onion);
  await shoppingLine(page, soap).getByRole('button', { name: 'Edit' }).click();
  await saveItem(page, { section: 'Cleaning' });
  await expect(headings).toHaveText(['Fruit and vegetables', 'Pasta, rice and grains', 'Cleaning', 'Other']);

  await setShoppingRange(page, '2028-01-03', '2028-01-10');
  await expect(page).toHaveURL(/2028-01-10$/);
  await expect(sectionGroup(page, 'Other')).toContainText(onion);
  await saveSection(page, onion, '');
  await expect(sectionGroup(page, 'Fruit and vegetables')).toContainText(onion);
  await expect(headings).toHaveText(['Fruit and vegetables', 'Pasta, rice and grains']);
});

test('an item is easy to tick on a phone', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await pairDevice(page);
  const { pasta } = await planPasta(await shoppingSession(page, baseURL!), '2027-08-09');
  await page.goto('/#shopping/2027-08-09/2027-08-15');
  await page.getByRole('button', { name: 'Add item' }).click();
  const soap = `Dish soap ${pasta}`;
  await saveItem(page, { name: soap, quantity: '123456789.123456', unit: 'ml', section: `Cleaning${pasta.replaceAll(' ', '')}${'x'.repeat(40)}` });
  for (const name of [pasta, soap]) {
    const line = shoppingLine(page, name);
    const label = line.locator('label');
    const target = (await label.boundingBox())!;
    const row = (await line.boundingBox())!;
    expect(target.height).toBeGreaterThanOrEqual(44);
    expect(target.width).toBeGreaterThanOrEqual(row.width - 40);
    // The far end of the row works as well as the box.
    await label.click({ position: { x: target.width - 5, y: 5 } });
    await expect(tickBox(page, name)).toBeChecked();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test('shopping list regeneration survives a restart', async ({ page }) => {
  test.skip(!process.env.SMOKE_RESTART_CHECK, 'Run explicitly after the service restart.');
  const tag = process.env.SMOKE_SHOPPING_RUN;
  if (!tag) throw new Error('Set SMOKE_SHOPPING_RUN to the tag used to create the shopping list inputs.');
  await pairDevice(page);
  await page.goto('/#shopping/2026-09-07/2026-09-13');
  await expectLine(shoppingLine(page, `Pasta ${tag}`), '1 kg', '300 g', '700 g');
  await expect(page.getByRole('link', { name: `Bolognese ${tag}`, exact: true })).toHaveCount(1);
  await expect(tickBox(page, `Pasta ${tag}`)).toBeChecked();
  await expect(tickBox(page, `Diced vegetables ${tag}`)).not.toBeChecked();
  await expect(shoppingLine(page, `Dish soap ${tag}`)).toContainText('2');
  await expect(sectionGroup(page, `Vegetables ${tag}`)).toContainText(`Onion ${tag}`);
});
