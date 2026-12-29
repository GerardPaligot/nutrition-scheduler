import { expect, test, type Page } from '@playwright/test';
import { apiSession, chooseRecipe, pairDevice } from './fixtures';

const title = "What haven't we eaten lately?";
const historyList = (page: Page) => page.getByRole('dialog', { name: title });
const mealDialog = (page: Page) => page.getByRole('dialog', { name: 'Add meal' });
const openButton = (page: Page) => mealDialog(page).getByRole('button', { name: title });

function daysAfter(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The names of this test are the only ones with its tag, because the list has the recipes of every test. */
async function seed(page: Page, origin: string) {
  const { write, tag } = await apiSession(page, origin);
  const { today } = await (await page.request.get('/api/planner')).json();
  const member = await write('POST', '/members', { name: `History diner ${tag}`, role: 'ADULT' });
  async function recipe(name: string, ...days: number[]) {
    const saved = await write('POST', '/recipes', {
      name: `${name} ${tag}`, basePortions: 4, ingredients: [{ name: 'Lentils', quantity: '4', unit: 'COUNT' }],
    });
    for (const day of days) {
      await write('POST', '/planner/meals', { date: daysAfter(today, day), slot: 'DINNER', recipeId: saved.id, dinerIds: [member.id] });
    }
    return saved.name as string;
  }
  return { write, tag, today, member, recipe };
}

function dayName(date: string) {
  return new Intl.DateTimeFormat('en', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(date));
}

async function openMeal(page: Page, monday: string, day: string) {
  await page.goto(`/#planner/${monday}`);
  await page.getByRole('region', { name: day, exact: true }).getByRole('region', { name: 'Lunch', exact: true })
    .getByRole('button', { name: 'Add meal' }).click();
}

test('a parent chooses a recipe that was not eaten lately, and only saving the meal plans it', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { tag, today, member, recipe } = await seed(page, baseURL!);
  // The names are in the opposite order of the dates.
  const waffles = await recipe('Waffles');
  const later = await recipe('Tacos', 9);
  const recent = await recipe('Apple pie', -1);
  const both = await recipe('Lasagna', -20, 12, 5);
  const oldest = await recipe('Zucchini soup', -35);

  await openMeal(page, '2031-08-04', 'Monday, Aug 4');
  const editor = mealDialog(page);
  await editor.getByRole('checkbox', { name: member.name }).check();
  await editor.getByLabel('Meal date').fill('2031-08-06');
  const writes: string[] = [];
  page.on('request', (request) => { if (request.method() !== 'GET') writes.push(request.url()); });
  await openButton(page).click();

  const list = historyList(page);
  const own = list.getByRole('button', { name: tag });
  await expect(own).toHaveText([
    `${oldest}Last eaten 5 weeks ago`,
    `${both}Last eaten 2 weeks agoPlanned for ${dayName(daysAfter(today, 5))}`,
    `${recent}Last eaten yesterday`,
    `${later}Not eaten yetPlanned for ${dayName(daysAfter(today, 9))}`,
    waffles,
  ]);
  await expect(list.getByRole('region', { name: 'Never planned' }).getByRole('button', { name: tag })).toHaveText([waffles]);

  await own.first().click();
  await expect(list).toBeHidden();
  await expect(openButton(page)).toBeFocused();
  await expect(editor.getByRole('combobox', { name: 'Recipe' })).toHaveValue(oldest);
  await expect(editor.getByRole('checkbox', { name: member.name })).toBeChecked();
  await expect(editor.getByLabel('Meal date')).toHaveValue('2031-08-06');
  expect(writes).toEqual([]);

  await editor.getByRole('button', { name: 'Save meal' }).click();
  await expect(editor).toBeHidden();
  const lunch = page.getByRole('region', { name: 'Wednesday, Aug 6', exact: true }).getByRole('region', { name: 'Lunch', exact: true });
  await expect(lunch.getByRole('listitem').filter({ hasText: oldest })).toContainText(member.name);

  // The list shows the meal that was just saved.
  await lunch.getByRole('button', { name: 'Add meal' }).click();
  await openButton(page).click();
  await expect(own.first()).toHaveText(`${oldest}Last eaten 5 weeks agoPlanned for Wednesday, Aug 6`);
});

test('the keyboard opens the list, and Escape closes only the list', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { recipe } = await seed(page, baseURL!);
  const [first, second] = [await recipe('First curry'), await recipe('Second curry')];
  await openMeal(page, '2031-08-11', 'Monday, Aug 11');
  const field = mealDialog(page).getByRole('combobox', { name: 'Recipe' });
  await chooseRecipe(field, first);
  await openButton(page).focus();
  await page.keyboard.press('Enter');
  const choice = historyList(page).getByRole('button', { name: second });
  await expect(choice).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(historyList(page)).toBeHidden();
  await expect(openButton(page)).toBeFocused();
  await expect(field).toHaveValue(first);

  await page.keyboard.press('Enter');
  await choice.focus();
  await page.keyboard.press('Enter');
  await expect(historyList(page)).toBeHidden();
  await expect(openButton(page)).toBeFocused();
  await expect(field).toHaveValue(second);
  await page.keyboard.press('Escape');
  await expect(mealDialog(page)).toBeHidden();
});

test('the list offers a recipe that another device added after the meal dialog opened', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { recipe } = await seed(page, baseURL!);
  await recipe('Early stew');
  await openMeal(page, '2031-08-18', 'Monday, Aug 18');
  await expect(openButton(page)).toBeVisible();
  const added = await recipe('Late stew');
  // The form cannot load the new recipe itself, so its name must come from the list.
  await page.route('**/api/recipes', (route) => route.abort());
  await openButton(page).click();
  await historyList(page).getByRole('button', { name: added }).click();
  await expect(mealDialog(page).getByRole('combobox', { name: 'Recipe' })).toHaveValue(added);
});

test('a choice replaces the planned batch of an edited meal', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, member, recipe } = await seed(page, baseURL!);
  const [before, after] = [await recipe('Batch chili'), await recipe('Chosen gratin')];
  const recipes: { id: number; name: string }[] = await (await page.request.get('/api/recipes')).json();
  const idOf = (name: string) => recipes.find((saved) => saved.name === name)!.id;
  const meal = await write('POST', '/planner/meals', {
    date: '2031-09-01', slot: 'DINNER', recipeId: idOf(before), newCookDate: '2031-09-01', dinerIds: [member.id],
  });
  await page.goto('/#planner/2031-09-01');
  await page.locator(`#edit-meal-${meal.id}`).click();
  const editor = page.getByRole('dialog', { name: 'Edit meal' });
  await expect(editor.getByRole('combobox', { name: 'Cooking batch' })).toContainText(before);
  await editor.getByRole('button', { name: title }).click();
  await historyList(page).getByRole('button', { name: after }).click();
  await expect(editor.getByRole('combobox', { name: 'Recipe' })).toHaveValue(after);
  await expect(editor.getByRole('combobox', { name: 'Cooking batch' })).toHaveText('No batch');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  await expect(editor).toBeHidden();
  const { meals } = await (await page.request.get('/api/planner?week=2031-09-01')).json();
  expect(meals).toMatchObject([{ id: meal.id, recipeId: idOf(after), batchId: null }]);
});

test('the list fits a phone, reports a failed request, and explains an empty library', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  await pairDevice(page);
  const { recipe } = await seed(page, baseURL!);
  const oldest = await recipe('Slowly cooked vegetable stew with beans', -800, 6);
  await recipe('Forgotten salad');
  await openMeal(page, '2031-08-25', 'Monday, Aug 25');
  await page.route('**/api/planner/recipes', (route) => route.abort(), { times: 1 });
  await openButton(page).tap();
  const list = historyList(page);
  await expect(list.getByRole('alert')).toContainText('The server is unavailable.');
  await list.getByRole('button', { name: 'Try again' }).tap();
  await expect(list.getByRole('button', { name: oldest })).toContainText('Last eaten 2 years ago');
  await expect(list.getByRole('alert')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  expect(await list.evaluate((popup) => [popup, ...popup.querySelectorAll('div, ul, button')]
    .every((box) => box.scrollWidth <= box.clientWidth))).toBe(true);
  const screenshot = process.env.SMOKE_HISTORY_SCREENSHOT;
  if (screenshot) await page.screenshot({ path: screenshot, scale: 'css', animations: 'disabled' });
  await list.getByRole('button', { name: 'Close' }).tap();
  await expect(list).toBeHidden();

  // The tests share one household, which always has recipes.
  await page.route('**/api/recipes', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/batches/options', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/planner/recipes', (route) => route.fulfill({ json: { today: '2031-08-25', recipes: [] } }), { times: 1 });
  await page.reload();
  await page.getByRole('region', { name: 'Monday, Aug 25', exact: true }).getByRole('button', { name: 'Add meal' }).first().tap();
  await expect(mealDialog(page).getByRole('alert')).toContainText('Add at least one diner and a recipe');
  await openButton(page).tap();
  await expect(list).toContainText('No recipes yet. Add a recipe to the library first.');
  await expect(list.getByRole('region')).toHaveCount(0);

  // Another device can add the first recipe while the dialog is open.
  await list.getByRole('button', { name: 'Close' }).tap();
  await openButton(page).tap();
  await list.getByRole('button', { name: oldest }).tap();
  await expect(mealDialog(page).getByRole('combobox', { name: 'Recipe' })).toHaveValue(oldest);
  await page.close();
});
