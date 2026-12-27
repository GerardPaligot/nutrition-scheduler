import { devices, expect, test, type Page } from '@playwright/test';
import { chooseOption, confirmRemoval, household, pairDevice } from './fixtures';

async function seedBatch(page: Page, origin: string, tag = String(Date.now())) {
  await expect(page.getByRole('heading', { name: household })).toBeVisible();
  const { csrfToken } = await (await page.request.get('/api/session')).json();
  const headers = { Origin: origin, 'X-CSRF-Token': csrfToken };
  const name = `Batch bolognese ${tag}`;
  const member = `Diner ${tag}`;
  const recipe = await page.request.post('/api/recipes', {
    headers, data: { name, basePortions: 12, ingredients: [{ name: 'Pasta', quantity: '800', unit: 'G' }] },
  });
  expect(recipe.status()).toBe(201);
  expect((await page.request.post('/api/members', { headers, data: { name: member, role: 'ADULT' } })).status()).toBe(201);
  return { name, member, headers, recipe: await recipe.json() };
}

function mealSlot(page: Page, date: string, slot = 'Dinner') {
  return page.getByRole('region', { name: date, exact: true }).getByRole('region', { name: slot, exact: true });
}

function plannedMeal(page: Page, date: string, name: string, slot = 'Dinner') {
  return mealSlot(page, date, slot).getByRole('listitem').filter({ hasText: name });
}

function batchOption(id: string) {
  return new RegExp(`#${id}$`);
}

async function addServing(
  page: Page, date: string, name: string, diner: string, count: string, batch?: string | RegExp,
) {
  await mealSlot(page, date).getByRole('button', { name: 'Add meal' }).click();
  const editor = page.getByRole('dialog');
  await chooseOption(editor.getByRole('combobox', { name: 'Recipe' }), name);
  await editor.getByRole('checkbox', { name: diner, exact: true }).check();
  if (count !== '1') {
    await editor.getByRole('checkbox', { name: 'Set portions manually' }).check();
    await editor.getByRole('textbox', { name: 'Portions' }).fill(count);
  }
  if (batch) await chooseOption(editor.getByRole('combobox', { name: 'Cooking batch' }), batch);
  return editor;
}

test('create a batch from a meal and link servings across weeks', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { name, member } = await seedBatch(page, baseURL!);
  await page.goto('/#planner/2030-01-07');
  let editor = await addServing(page, 'Monday, Jan 7', name, member, '4', 'Plan a new batch');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const monday = plannedMeal(page, 'Monday, Jan 7', name);
  const link = monday.getByRole('link', { name: 'Batch · Monday, Jan 7' });
  await expect(link).toBeVisible();
  const id = (await link.getAttribute('href'))!.split('/').at(-1)!;

  editor = await addServing(page, 'Wednesday, Jan 9', name, member, '2');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const wednesday = plannedMeal(page, 'Wednesday, Jan 9', name);
  await wednesday.getByRole('button', { name: `Edit ${name}` }).click();
  editor = page.getByRole('dialog', { name: 'Edit meal' });
  await chooseOption(editor.getByRole('combobox', { name: 'Cooking batch' }), batchOption(id));
  await expect(editor.getByRole('checkbox', { name: member, exact: true })).toBeChecked();
  await expect(editor.getByRole('textbox', { name: 'Portions' })).toHaveValue('2');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  await expect(wednesday.getByRole('link')).toBeVisible();
  await wednesday.getByRole('button', { name: `Edit ${name}` }).click();
  await editor.getByLabel('Meal date').fill('2030-01-10');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  await expect(plannedMeal(page, 'Thursday, Jan 10', name).getByRole('link')).toHaveAttribute('href', await link.getAttribute('href') as string);

  await page.getByRole('link', { name: 'Next week' }).click();
  editor = await addServing(page, 'Monday, Jan 14', name, member, '1', batchOption(id));
  await editor.getByRole('button', { name: 'Save meal' }).click();
  await plannedMeal(page, 'Monday, Jan 14', name).getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Cooking schedule' })).toBeVisible();
  const card = page.locator('details').filter({ hasText: name });
  await expect(card.getByRole('link', { name: 'Monday, Jan 7 dinner' })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Thursday, Jan 10 dinner' })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Monday, Jan 14 dinner' })).toBeVisible();

  await page.goto('/#planner/2030-01-21');
  editor = await addServing(page, 'Monday, Jan 21', name, member, '1', 'Plan a new batch');
  await editor.getByLabel('Cook date').fill('2030-01-20');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  await plannedMeal(page, 'Monday, Jan 21', name).getByRole('link').click();
  const priorWeek = page.locator('details').filter({ hasText: `${name} · Sunday, Jan 20` });
  await expect(priorWeek.getByRole('link', { name: 'Monday, Jan 21 dinner' })).toBeVisible();
});

test('track automatic and fixed yields and flag shortages and early servings', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { name, member } = await seedBatch(page, baseURL!);
  await page.goto('/#planner/2030-02-04');
  let editor = await addServing(page, 'Monday, Feb 4', name, member, '4', 'Plan a new batch');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const mondayMeal = plannedMeal(page, 'Monday, Feb 4', name);
  const batchLink = mondayMeal.getByRole('link');
  await expect(batchLink).toBeVisible();
  const batchUrl = (await batchLink.getAttribute('href'))!;
  const id = batchUrl.split('/').at(-1)!;
  editor = await addServing(page, 'Wednesday, Feb 6', name, member, '2', batchOption(id));
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const wednesdayMeal = plannedMeal(page, 'Wednesday, Feb 6', name);
  await expect(wednesdayMeal).toBeVisible();
  await batchLink.click();

  const card = page.locator('details').filter({ hasText: name });
  await expect(card).toContainText('Planned yield: 6 portions · 6 allocated · 0 unassigned');
  await card.getByRole('checkbox', { name: 'Set fixed yield' }).check();
  await card.getByRole('textbox', { name: 'Fixed yield' }).fill('5');
  await card.getByRole('button', { name: 'Save batch' }).click();
  await expect(card.getByText('Short by 1 portion', { exact: true })).toBeVisible();
  await card.getByRole('textbox', { name: 'Fixed yield' }).fill('12');
  await card.getByLabel('Cook date', { exact: true }).fill('2030-02-05');
  await card.getByRole('button', { name: 'Save batch' }).click();
  await expect(card).toContainText('Planned yield: 12 portions · 6 allocated · 6 unassigned');
  await expect(card.getByText(/Meal is before the cook date/)).toBeVisible();

  await card.getByRole('link', { name: 'Wednesday, Feb 6 dinner' }).click();
  await expect(mondayMeal.getByText('Meal is before the cook date')).toBeVisible();
  await wednesdayMeal.getByRole('button', { name: `Edit ${name}` }).click();
  await confirmRemoval(page.getByRole('dialog').getByRole('button', { name: 'Remove meal' }), 'Remove this meal from the plan?', 'Remove meal');
  await expect(wednesdayMeal).toHaveCount(0);
  await batchLink.click();
  await expect(card).toContainText('Planned yield: 12 portions · 4 allocated · 8 unassigned');
  await card.getByRole('checkbox', { name: 'Set fixed yield' }).uncheck();
  await card.getByRole('button', { name: 'Save batch' }).click();
  await expect(card).toContainText('Planned yield: 4 portions · 4 allocated · 0 unassigned');
  const cookUrl = await page.evaluate(() => location.hash);
  await card.getByRole('link', { name: 'Monday, Feb 4 dinner' }).click();
  await mondayMeal.getByRole('button', { name: `Edit ${name}` }).click();
  editor = page.getByRole('dialog');
  await chooseOption(editor.getByRole('combobox', { name: 'Cooking batch' }), 'No batch');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  await expect(mondayMeal).toContainText('4 portions');
  await expect(mondayMeal.getByRole('link')).toHaveCount(0);
  await page.goto('/' + cookUrl);
  await expect(card).toContainText('No linked meals');
  await confirmRemoval(card.getByRole('button', { name: 'Remove batch' }), 'Remove this planned batch?', 'Remove batch');
  await expect(card).toHaveCount(0);
});

test('a cooked batch preserves its ingredients and supplies leftovers without a library recipe', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { name, member, headers, recipe } = await seedBatch(page, baseURL!);
  await page.goto('/#planner/2026-06-01');
  let editor = await addServing(page, 'Monday, Jun 1', name, member, '4', 'Plan a new batch');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const batchLink = plannedMeal(page, 'Monday, Jun 1', name).getByRole('link');
  await expect(batchLink).toBeVisible();
  const batchUrl = (await batchLink.getAttribute('href'))!;
  const batchId = batchUrl.split('/').at(-1)!;
  await batchLink.click();

  const card = page.locator('.batch-card').filter({ hasText: name });
  await card.getByRole('checkbox', { name: 'Set fixed yield' }).check();
  await card.getByRole('textbox', { name: 'Fixed yield' }).fill('6');
  await card.getByRole('button', { name: 'Save batch' }).click();
  await expect(card).toContainText('Planned yield: 6 portions · 4 allocated · 2 unassigned');
  await card.getByText('Mark cooked', { exact: true }).click();
  await expect(card.getByRole('textbox', { name: 'Cooked yield' })).toHaveValue('6');
  await card.getByRole('button', { name: 'Save cooked batch' }).click();
  await expect(card).toContainText('Cooked yield: 6 portions · 4 allocated · 2 unassigned');

  expect((await page.request.put(`/api/recipes/${recipe.id}`, {
    headers,
    data: { name: name + ' revised', basePortions: 10, version: recipe.version, ingredients: [{ name: 'Pasta', quantity: '500', unit: 'G' }] },
  })).status()).toBe(200);
  await page.reload();
  await expect(card.getByRole('heading', { name: 'Recipe at cooking' })).toBeVisible();
  await expect(card.getByText('800 g Pasta', { exact: true })).toBeVisible();
  await expect(card).toContainText('Recipe yield: 12 portions · Planned at cooking: 6 portions');
  await expect(card).not.toContainText(name + ' revised');

  await page.goto('/#planner/2026-06-08');
  await mealSlot(page, 'Monday, Jun 8').getByRole('button', { name: 'Add meal' }).click();
  editor = page.getByRole('dialog');
  await chooseOption(editor.getByRole('combobox', { name: 'Cooking batch' }), batchOption(batchId));
  await expect(editor.getByRole('combobox', { name: 'Recipe' })).toBeHidden();
  await editor.getByRole('checkbox', { name: member, exact: true }).check();
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const leftover = plannedMeal(page, 'Monday, Jun 8', name);
  await expect(leftover).toContainText('1 portion');
  await leftover.getByRole('button', { name: `Edit ${name}` }).click();
  editor = page.getByRole('dialog');
  await chooseOption(editor.getByRole('combobox', { name: 'Cooking batch' }), 'No batch');
  await expect(editor.getByRole('combobox', { name: 'Recipe' })).toHaveText('Choose a recipe');
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await leftover.getByRole('link').click();
  await expect(card).toContainText('Cooked yield: 6 portions · 5 allocated · 1 unassigned');
});

test('two parents share batch changes and an older form cannot change the new plan', async ({ browser, baseURL }) => {
  const desktop = await browser.newPage({ baseURL });
  const phone = await browser.newPage({ baseURL, ...devices['Pixel 7'] });
  await pairDevice(desktop);
  await pairDevice(phone);
  const { name, member } = await seedBatch(desktop, baseURL!, process.env.SMOKE_BATCH_RUN);
  await desktop.goto('/#planner/2026-06-15');
  let editor = await addServing(desktop, 'Monday, Jun 15', name, member, '4', 'Plan a new batch');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const batchLink = plannedMeal(desktop, 'Monday, Jun 15', name).getByRole('link');
  await expect(batchLink).toBeVisible();
  const batchUrl = (await batchLink.getAttribute('href'))!;
  const id = batchUrl.split('/').at(-1)!;
  await batchLink.click();
  const desktopCard = desktop.locator('.batch-card').filter({ hasText: name });
  await desktopCard.getByRole('checkbox', { name: 'Set fixed yield' }).check();
  await desktopCard.getByRole('textbox', { name: 'Fixed yield' }).fill('9');

  await phone.goto('/#planner/2026-06-15');
  editor = await addServing(phone, 'Wednesday, Jun 17', name, member, '2', batchOption(id));
  await editor.getByRole('button', { name: 'Save meal' }).click();
  await plannedMeal(phone, 'Wednesday, Jun 17', name).getByRole('link').click();
  const phoneCard = phone.locator('.batch-card').filter({ hasText: name });
  await expect(phoneCard).toContainText('Planned yield: 6 portions · 6 allocated');
  await desktopCard.getByRole('button', { name: 'Save batch' }).click();
  await expect(desktopCard.getByRole('alert')).toContainText('This batch changed.');
  await desktopCard.getByRole('button', { name: 'Reload batch' }).click();
  await expect(desktopCard).toContainText('Planned yield: 6 portions · 6 allocated');

  await desktopCard.getByText('Mark cooked', { exact: true }).click();
  await desktopCard.getByRole('textbox', { name: 'Cooked yield' }).fill('5');
  await desktopCard.getByRole('button', { name: 'Save cooked batch' }).click();
  await expect(desktopCard.getByText('Short by 1 portion', { exact: true })).toBeVisible();
  await phone.reload();
  await expect(phoneCard).toContainText('Cooked yield: 5 portions · 6 allocated · 0 unassigned');
  await expect(phoneCard.getByText('800 g Pasta', { exact: true })).toBeVisible();
  const screenshot = process.env.SMOKE_BATCH_SCREENSHOT;
  if (screenshot) await phone.screenshot({ path: screenshot, scale: 'css' });
  await desktop.close();
  await phone.close();
});

test('cooked batch survives a restart with its servings', async ({ page }) => {
  test.skip(!process.env.SMOKE_RESTART_CHECK, 'Run explicitly after the service restart.');
  const tag = process.env.SMOKE_BATCH_RUN;
  if (!tag) throw new Error('Set SMOKE_BATCH_RUN to the tag used to create the batch.');
  await pairDevice(page);
  await page.goto('/#cooking/2026-06-15');
  const card = page.locator('.batch-card').filter({ hasText: `Batch bolognese ${tag}` });
  await card.getByText(`Batch bolognese ${tag} · Monday, Jun 15 · 5 portions`, { exact: true }).click();
  await expect(card.getByText('800 g Pasta', { exact: true })).toBeVisible();
  await expect(card.getByText('Short by 1 portion', { exact: true })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Monday, Jun 15 dinner' })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Wednesday, Jun 17 dinner' })).toBeVisible();
});
