import { devices, expect, test, type Locator, type Page } from '@playwright/test';
import { apiSession, chooseOption, chooseRecipe, confirmRemoval, household, pairDevice } from './fixtures';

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
  await chooseRecipe(editor.getByRole('combobox', { name: 'Recipe' }), name);
  await editor.getByRole('checkbox', { name: diner, exact: true }).check();
  if (count !== '1') await editor.getByRole('textbox', { name: 'Portions' }).fill(count);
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

  editor = await addServing(page, 'Wednesday, Jan 9', name, member, '2', 'No batch');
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
  await expect(page.getByRole('alert')).toContainText('Batch was not found.');
  await expect(card).toHaveCount(0);
});

/** Plans one batch from a meal through the API. */
async function planBatch(page: Page, origin: string, date: string, portionOverride: number) {
  const { write, tag } = await apiSession(page, origin);
  const name = `Batch ragout ${tag}`;
  const recipe = await write('POST', '/recipes', { name, basePortions: 4, ingredients: [{ name: 'Beef', quantity: '500', unit: 'G' }] });
  const member = await write('POST', '/members', { name: `Batch diner ${tag}`, role: 'ADULT' });
  const meal = await write('POST', '/planner/meals', {
    date, slot: 'DINNER', recipeId: recipe.id, dinerIds: [member.id], portionOverride, newCookDate: date,
  });
  const path = `/batches/${meal.batchId}`;
  const version = async () => (await (await page.request.get(`/api${path}`)).json()).version;
  return { write, name, member, meal, path, version, card: page.locator('.batch-card').filter({ hasText: name }) };
}

const emptyWeek = (page: Page) => page.getByText('No batches scheduled for this week.');

/** Loads the shown week again, as a return to the page does. */
async function refreshWeek(page: Page) {
  const refreshed = page.waitForResponse((response) => response.url().includes('/api/batches?week='));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
  await refreshed;
}

test('a planned batch leaves the schedule with its last meal', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { name, card } = await planBatch(page, baseURL!, '2033-01-03', 2);
  await page.goto('/#cooking/2033-01-03');
  await expect(card).toBeVisible();
  await card.locator('summary').first().click();
  await card.getByRole('link', { name: 'Monday, Jan 3 dinner' }).click();
  await plannedMeal(page, 'Monday, Jan 3', name).getByRole('button', { name: `Edit ${name}` }).click();
  await confirmRemoval(page.getByRole('dialog').getByRole('button', { name: 'Remove meal' }), 'Remove this meal from the plan?', 'Remove meal');
  await expect(plannedMeal(page, 'Monday, Jan 3', name)).toHaveCount(0);
  await page.goBack();
  await expect(emptyWeek(page)).toBeVisible();
  await expect(card).toHaveCount(0);
});

test('a batch without meals leaves the schedule with its fixed yield, or when a parent removes it', async ({ page, baseURL }) => {
  await pairDevice(page);
  for (const [date, way] of [['2033-01-10', 'fixed yield'], ['2033-01-17', 'removal']]) {
    const { write, meal, path, version, card } = await planBatch(page, baseURL!, date, 2);
    await write('PUT', path, { cookDate: date, fixedYield: 6, version: await version() });
    await write('DELETE', `/planner/meals/${meal.id}?version=1`);
    await page.goto(`/#cooking/${date}/${meal.batchId}`);
    await expect(card).toContainText('Planned yield: 6 portions · 0 allocated · 6 unassigned');
    if (way === 'removal') {
      await confirmRemoval(card.getByRole('button', { name: 'Remove batch' }), 'Remove this planned batch?', 'Remove batch');
    } else {
      await card.getByRole('checkbox', { name: 'Set fixed yield' }).uncheck();
      await card.getByRole('button', { name: 'Save batch' }).click();
    }
    await expect(emptyWeek(page)).toBeVisible();
    await expect(card).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`#cooking/${date}$`));
    await expect(page.getByRole('heading', { name: 'Cooking schedule' })).toBeFocused();
    await expect(page.getByRole('alert')).toHaveCount(0);
  }
});

test('a finished cooked batch is hidden from its week until it gets portions back', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, name, member, meal, path, version, card } = await planBatch(page, baseURL!, '2026-07-06', 4);
  await write('PUT', path, { cookDate: '2026-07-06', fixedYield: 5, version: await version() });
  const extra = await write('POST', '/planner/meals', {
    date: '2026-07-07', slot: 'DINNER', batchId: meal.batchId, dinerIds: [member.id], portionOverride: 2,
  });
  await page.goto('/#cooking/2026-07-06');
  await card.locator('summary').first().click();
  await card.getByText('Mark cooked', { exact: true }).click();
  // The input is as saved, and the week refreshes before the answer. The card must stay until then to move the focus.
  await expect(card.getByRole('textbox', { name: 'Cooked yield' })).toHaveValue('5');
  await page.route('**/cook', async (route) => {
    const response = await route.fetch();
    await refreshWeek(page);
    await route.fulfill({ response });
  });
  await card.getByRole('button', { name: 'Save cooked batch' }).click();
  await expect(page.getByText('All batches of this week are cooked, and their meals are past.')).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Cooking schedule' })).toBeFocused();

  await page.goto('/#planner/2026-07-06');
  const past = plannedMeal(page, 'Monday, Jul 6', name);
  await expect(past.getByText('Short by 1 portion', { exact: true })).toBeVisible();
  await past.getByRole('link').click();
  await expect(card).toContainText('Cooked yield: 5 portions · 6 allocated · 0 unassigned');
  await expect(card.getByText('500 g Beef', { exact: true })).toBeVisible();

  await write('DELETE', `/planner/meals/${extra.id}?version=1`);
  await page.goto('/#cooking/2026-07-06');
  await page.reload();
  await expect(card).toBeVisible();
  await card.locator('summary').first().click();
  await expect(card).toContainText('Cooked yield: 5 portions · 4 allocated · 1 unassigned');
});

test('a batch that is cooked while the parent opens another week shows as cooked on return', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, path, version, card } = await planBatch(page, baseURL!, '2026-07-20', 2);
  await write('PUT', path, { cookDate: '2026-07-20', fixedYield: 3, version: await version() });
  await page.goto('/#cooking/2026-07-20');
  await card.locator('summary').first().click();
  await card.getByText('Mark cooked', { exact: true }).click();
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/cook', async (route) => {
    await held;
    await route.continue();
  });
  const saved = page.waitForResponse('**/cook');
  await card.getByRole('button', { name: 'Save cooked batch' }).click();
  await page.getByRole('link', { name: 'Next week' }).click();
  await expect(card).toHaveCount(0);
  answer();
  expect((await saved).status()).toBe(200);
  await page.getByRole('link', { name: 'Previous week' }).click();
  await expect(card.locator('summary').first()).toContainText('Cooked');
});

test('a refused cooked yield keeps its message, and the card follows the latest batch', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, path, version, card } = await planBatch(page, baseURL!, '2026-07-13', 2);
  await page.goto('/#cooking/2026-07-13');
  await card.locator('summary').first().click();
  await card.getByText('Mark cooked', { exact: true }).click();
  await write('PUT', path, { cookDate: '2026-07-13', fixedYield: 3, version: await version() });
  await card.getByRole('button', { name: 'Save cooked batch' }).click();
  await expect(card.getByRole('alert')).toContainText('This batch changed.');
  await refreshWeek(page);
  await expect(card).toContainText('Planned yield: 3 portions · 2 allocated · 1 unassigned');
  await expect(card.getByRole('alert')).toContainText('This batch changed.');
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
  await expect(editor.getByRole('combobox', { name: 'Recipe' })).toHaveValue(name + ' revised');
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await leftover.getByRole('link').click();
  await expect(card).toContainText('Cooked yield: 6 portions · 5 allocated · 1 unassigned');
});

const automaticNote = (editor: Locator) => editor.getByText('This batch was selected automatically.', { exact: true });
const batchField = (editor: Locator) => editor.getByRole('combobox', { name: 'Cooking batch' });

async function expectAutomatic(editor: Locator, batchId: number) {
  await expect(batchField(editor)).toHaveText(batchOption(String(batchId)));
  await expect(automaticNote(editor)).toBeVisible();
}

async function expectNoBatch(editor: Locator) {
  await expect(batchField(editor)).toHaveText('No batch');
  await expect(automaticNote(editor)).toBeHidden();
}

/** Saves the open meal dialog, and returns the meal as the server has it. */
async function saveMeal(page: Page, method: 'POST' | 'PUT' = 'POST') {
  const saved = page.waitForResponse((response) => response.url().includes('/api/planner/meals') && response.request().method() === method);
  await page.getByRole('dialog').getByRole('button', { name: 'Save meal' }).click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  await expect(page.getByRole('dialog')).toBeHidden();
  return response.json();
}

test('a meal uses the cooked batch of its recipe, and the parent can still change the recipe', async ({ page, baseURL }) => {
  await pairDevice(page);
  const other = await planBatch(page, baseURL!, '2033-02-07', 2);
  const { write, name, member, meal, path, version } = await planBatch(page, baseURL!, '2026-01-05', 2);
  await write('POST', `${path}/cook`, { cookDate: '2026-01-05', cookedYield: 5, version: await version() });
  await page.goto('/#planner/2026-01-05');
  const editor = await addServing(page, 'Wednesday, Jan 7', name, member.name, '3');
  await expectAutomatic(editor, meal.batchId);
  await expect(batchField(editor)).toContainText('Cooked');
  const recipe = editor.getByRole('combobox', { name: 'Recipe' });
  await chooseRecipe(recipe, other.name);
  await expectNoBatch(editor);
  await chooseRecipe(recipe, name);
  await expectAutomatic(editor, meal.batchId);
  expect(await saveMeal(page)).toMatchObject({ date: '2026-01-07', batchId: meal.batchId, recipeId: null, portions: 3 });

  await plannedMeal(page, 'Wednesday, Jan 7', name).getByRole('button', { name: `Edit ${name}` }).click();
  await expect(batchField(editor)).toHaveText(batchOption(String(meal.batchId)));
  await expect(automaticNote(editor)).toBeHidden();
  await expect(recipe).toBeHidden();
});

test('a planned batch is selected only while the date and the portions of the meal fit', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, name, member, meal, path, version } = await planBatch(page, baseURL!, '2033-02-14', 2);
  await write('PUT', path, { cookDate: '2033-02-14', fixedYield: 4, version: await version() });
  await page.goto('/#planner/2033-02-14');
  const editor = await addServing(page, 'Wednesday, Feb 16', name, member.name, '2');
  await expectAutomatic(editor, meal.batchId);
  const portions = editor.getByRole('textbox', { name: 'Portions' });
  await portions.fill('3');
  await expectNoBatch(editor);
  await portions.fill('2');
  await expectAutomatic(editor, meal.batchId);
  await editor.getByLabel('Meal date').fill('2033-02-13');
  await expectNoBatch(editor);
  await editor.getByLabel('Meal date').fill('2033-02-14');
  await expectAutomatic(editor, meal.batchId);
  expect(await saveMeal(page)).toMatchObject({ date: '2033-02-14', batchId: meal.batchId });
});

test('a parent refuses the automatic batch, and only another recipe selects one again', async ({ page, baseURL }) => {
  await pairDevice(page);
  const other = await planBatch(page, baseURL!, '2033-02-21', 2);
  const { name, member, meal } = await planBatch(page, baseURL!, '2033-02-21', 2);
  await page.goto('/#planner/2033-02-21');
  const editor = await addServing(page, 'Wednesday, Feb 23', name, member.name, '1');
  await expectAutomatic(editor, meal.batchId);
  await chooseOption(batchField(editor), 'No batch');
  await expectNoBatch(editor);
  await editor.getByRole('textbox', { name: 'Portions' }).fill('3');
  await editor.getByLabel('Meal date').fill('2033-02-24');
  await expectNoBatch(editor);
  expect(await saveMeal(page)).toMatchObject({ date: '2033-02-24', batchId: null, portions: 3 });

  await plannedMeal(page, 'Thursday, Feb 24', name).getByRole('button', { name: `Edit ${name}` }).click();
  await expect(editor.getByRole('combobox', { name: 'Recipe' })).toHaveValue(name);
  await expectNoBatch(editor);
  await editor.getByRole('textbox', { name: 'Portions' }).fill('2');
  await expectNoBatch(editor);
  await chooseRecipe(editor.getByRole('combobox', { name: 'Recipe' }), other.name);
  await expectAutomatic(editor, other.meal.batchId);

  // Choosing the option that is already shown is a choice too, so a date before the cook date keeps it.
  await chooseOption(batchField(editor), batchOption(String(other.meal.batchId)));
  await expect(automaticNote(editor)).toBeHidden();
  await editor.getByLabel('Meal date').fill('2033-02-20');
  await expect(batchField(editor)).toHaveText(batchOption(String(other.meal.batchId)));
});

test('a recipe from the list of recipes not eaten lately selects its batch', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { name, member, meal } = await planBatch(page, baseURL!, '2033-02-28', 2);
  await page.goto('/#planner/2033-02-28');
  await mealSlot(page, 'Wednesday, Mar 2').getByRole('button', { name: 'Add meal' }).click();
  const editor = page.getByRole('dialog', { name: 'Add meal' });
  await editor.getByRole('button', { name: "What haven't we eaten lately?" }).click();
  await page.getByRole('dialog', { name: "What haven't we eaten lately?" }).getByRole('button', { name }).click();
  await expectAutomatic(editor, meal.batchId);
  await editor.getByRole('checkbox', { name: member.name, exact: true }).check();
  expect(await saveMeal(page)).toMatchObject({ date: '2033-03-02', batchId: meal.batchId });
});

test('a saved meal moves to the planned batch of another recipe', async ({ page, baseURL }) => {
  await pairDevice(page);
  const target = await planBatch(page, baseURL!, '2033-03-07', 2);
  const { name, meal, path } = await planBatch(page, baseURL!, '2033-03-08', 2);
  await page.goto('/#planner/2033-03-07');
  await plannedMeal(page, 'Tuesday, Mar 8', name).getByRole('button', { name: `Edit ${name}` }).click();
  const editor = page.getByRole('dialog', { name: 'Edit meal' });
  await chooseRecipe(editor.getByRole('combobox', { name: 'Recipe' }), target.name);
  await expectAutomatic(editor, target.meal.batchId);
  expect(await saveMeal(page, 'PUT')).toMatchObject({ id: meal.id, batchId: target.meal.batchId, recipeName: target.name });
  expect((await page.request.get(`/api${path}`)).status()).toBe(404);
});

test('a saved meal from a cooked batch selects a batch again after another recipe', async ({ page, baseURL }) => {
  await pairDevice(page);
  const other = await planBatch(page, baseURL!, '2026-01-12', 2);
  const { write, name, meal, path, version } = await planBatch(page, baseURL!, '2026-01-13', 2);
  await write('POST', `${path}/cook`, { cookDate: '2026-01-13', cookedYield: 2, version: await version() });
  await page.goto('/#planner/2026-01-12');
  await plannedMeal(page, 'Tuesday, Jan 13', name).getByRole('button', { name: `Edit ${name}` }).click();
  const editor = page.getByRole('dialog', { name: 'Edit meal' });
  const recipe = editor.getByRole('combobox', { name: 'Recipe' });
  await chooseOption(batchField(editor), 'No batch');
  await expect(recipe).toHaveValue(name);
  await chooseRecipe(recipe, other.name);
  await expectAutomatic(editor, other.meal.batchId);
  // The batch is full, but only with the portions of this meal.
  await chooseRecipe(recipe, name);
  await expectAutomatic(editor, meal.batchId);
});

test('an edited meal can return to its own batch of a fixed size that is full', async ({ page, baseURL }) => {
  await pairDevice(page);
  const other = await planBatch(page, baseURL!, '2033-03-21', 2);
  const { write, name, meal, path, version } = await planBatch(page, baseURL!, '2033-03-22', 2);
  await write('PUT', path, { cookDate: '2033-03-22', fixedYield: 2, version: await version() });
  await page.goto('/#planner/2033-03-21');
  await plannedMeal(page, 'Tuesday, Mar 22', name).getByRole('button', { name: `Edit ${name}` }).click();
  const editor = page.getByRole('dialog', { name: 'Edit meal' });
  const recipe = editor.getByRole('combobox', { name: 'Recipe' });
  await chooseRecipe(recipe, other.name);
  await expectAutomatic(editor, other.meal.batchId);
  await chooseRecipe(recipe, name);
  await expectAutomatic(editor, meal.batchId);
});

test('a batch is not selected from an old list when the refresh fails', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, name, member, meal, path, version } = await planBatch(page, baseURL!, '2033-03-28', 2);
  await write('PUT', path, { cookDate: '2033-03-28', fixedYield: 4, version: await version() });
  await page.goto('/#planner/2033-03-28');
  const editor = await addServing(page, 'Wednesday, Mar 30', name, member.name, '2');
  await expectAutomatic(editor, meal.batchId);
  await saveMeal(page);

  // The list that the browser still has shows the two portions that the last meal took.
  await page.route('**/api/batches/options', (route) => route.abort());
  const failed = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/api/batches/options'));
  await addServing(page, 'Thursday, Mar 31', name, member.name, '1');
  await failed;
  await expectNoBatch(editor);
  await batchField(editor).click();
  await expect(page.getByRole('option', { name: batchOption(String(meal.batchId)) })).toBeVisible();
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
  await page.goto('/#planner/2026-06-15');
  // The schedule hides this finished batch, but the link of its meal opens it.
  await plannedMeal(page, 'Monday, Jun 15', `Batch bolognese ${tag}`).getByRole('link').click();
  const card = page.locator('.batch-card').filter({ hasText: `Batch bolognese ${tag}` });
  await expect(card.getByText(`Batch bolognese ${tag} · Monday, Jun 15 · 5 portions`, { exact: true })).toBeVisible();
  await expect(card.getByText('800 g Pasta', { exact: true })).toBeVisible();
  await expect(card.getByText('Short by 1 portion', { exact: true })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Monday, Jun 15 dinner' })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Wednesday, Jun 17 dinner' })).toBeVisible();
});
