import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiSession, chooseRecipe, pairDevice, phoneScreen } from './fixtures';

const noResult = 'No recipe matches your search.';
const recipeField = (page: Page) => page.getByRole('dialog').getByRole('combobox', { name: 'Recipe' });
const list = (page: Page) => page.getByRole('listbox', { name: 'Recipe' });
const options = (page: Page) => list(page).getByRole('option');
const saveButton = (page: Page) => page.getByRole('dialog').getByRole('button', { name: 'Save meal' });

/** Adds recipes with a tag in their names. A search for the tag leaves out the recipes of the other tests. */
async function seed(page: Page, origin: string, names: string[]) {
  const { write, tag } = await apiSession(page, origin);
  const member = await write('POST', '/members', { name: `Search diner ${tag}`, role: 'ADULT' });
  const recipes: { id: number; name: string }[] = [];
  for (const name of names) {
    recipes.push(await write('POST', '/recipes', {
      name: `${name} ${tag}`, basePortions: 4, ingredients: [{ name: 'Rice', quantity: '4', unit: 'COUNT' }],
    }));
  }
  return { write, tag, member, recipes };
}

const lunchOn = (page: Page, day: string) =>
  page.getByRole('region', { name: day, exact: true }).getByRole('region', { name: 'Lunch', exact: true });

async function addLunch(page: Page, monday: string, day: string) {
  await page.goto(`/#planner/${monday}`);
  await lunchOn(page, day).getByRole('button', { name: 'Add meal' }).click();
}

/** The requests that change data from now on. */
function watchWrites(page: Page) {
  const writes: string[] = [];
  page.on('request', (request) => { if (request.method() !== 'GET') writes.push(request.url()); });
  return writes;
}

function expectTextSelected(field: Locator) {
  return expect.poll(() => field.evaluate((input: HTMLTextAreaElement) =>
    input.value !== '' && input.value.slice(input.selectionStart!, input.selectionEnd!) === input.value)).toBe(true);
}

test('a parent finds a recipe by any part of its name and saves it', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { tag, member, recipes } = await seed(page, baseURL!, ['Riz au poulet', 'Farfalle', 'Éclairs', 'Pâtes Bolognèse', 'Dal']);
  await addLunch(page, '2031-10-06', 'Monday, Oct 6');
  const field = recipeField(page);

  await field.click();
  await expect(options(page).filter({ hasText: tag }))
    .toHaveText(['Dal', 'Éclairs', 'Farfalle', 'Pâtes Bolognèse', 'Riz au poulet'].map((name) => `${name} ${tag}`));

  for (const [search, found] of [['bolognese', 'Pâtes Bolognèse'], ['PATES', 'Pâtes Bolognèse'], ['poulet riz', 'Riz au poulet']]) {
    await field.fill(`${search} ${tag}`);
    await expect(options(page)).toHaveText([`${found} ${tag}`]);
  }
  await options(page).click();
  await expect(list(page)).toBeHidden();
  await expect(field).toHaveValue(recipes[0].name);

  // The list shows the other recipes again, and a click selects the name so that typing replaces it.
  await field.click();
  await expect(options(page).filter({ hasText: tag })).toHaveCount(5);
  await expect(options(page).filter({ hasText: recipes[0].name })).toHaveAttribute('aria-selected', 'true');
  await expectTextSelected(field);
  // Another click in the open field places the caret. The selection would come in the next frame.
  await field.click();
  expect(await field.evaluate(async (input: HTMLTextAreaElement) => {
    for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
    return input.selectionEnd - input.selectionStart;
  })).toBe(0);
  await page.keyboard.press('Escape');

  await page.getByRole('checkbox', { name: member.name }).check();
  await saveButton(page).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(lunchOn(page, 'Monday, Oct 6').getByRole('listitem').filter({ hasText: recipes[0].name })).toContainText(member.name);
  const { meals } = await (await page.request.get('/api/planner?week=2031-10-06')).json();
  expect(meals).toContainEqual(expect.objectContaining({ recipeId: recipes[0].id }));
});

test('the keyboard searches and chooses without saving the meal, and Escape closes the list before the dialog', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { tag, recipes: [mild, hot, green] } = await seed(page, baseURL!, ['Curry A', 'Curry B', 'Curry C']);
  await addLunch(page, '2031-10-13', 'Monday, Oct 13');
  const writes = watchWrites(page);
  const field = recipeField(page);
  const highlighted = (name: string) => expect.poll(async () =>
    await options(page).filter({ hasText: name }).getAttribute('id') === await field.getAttribute('aria-activedescendant')).toBe(true);
  await expect(field).toBeFocused();

  await page.keyboard.type(`curry ${tag}`);
  await expect(options(page)).toHaveCount(3);
  await highlighted(mild.name);
  await page.keyboard.press('ArrowDown');
  await highlighted(hot.name);
  await page.keyboard.press('ArrowDown');
  await highlighted(green.name);
  await page.keyboard.press('ArrowUp');
  await highlighted(hot.name);
  await page.keyboard.press('Enter');
  await expect(list(page)).toBeHidden();
  await expect(field).toHaveValue(hot.name);
  await expect(field).toBeFocused();

  // Enter opens the closed list. A submitted form would report the missing diner.
  await page.keyboard.press('Enter');
  await expect(list(page)).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(list(page)).toBeHidden();

  // The next search replaces the name, and Escape gives it back.
  await expectTextSelected(field);
  await page.keyboard.type(`c curry ${tag}`);
  await expect(field).toHaveValue(`c curry ${tag}`);
  await page.keyboard.press('Escape');
  await expect(list(page)).toBeHidden();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(field).toHaveValue(hot.name);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(writes).toEqual([]);
});

test('a search without results keeps the chosen recipe, and typed text is never a recipe', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { tag, member, recipes: [soup] } = await seed(page, baseURL!, ['Soup']);
  await addLunch(page, '2031-10-20', 'Monday, Oct 20');
  const writes = watchWrites(page);
  const field = recipeField(page);
  const alert = page.getByRole('dialog').getByRole('alert');
  const status = page.getByRole('status').filter({ hasText: noResult });
  const diner = page.getByRole('checkbox', { name: member.name });

  // Without an earlier choice, the text goes away and nothing is chosen, although it is the name of a recipe.
  await diner.check();
  await field.fill(soup.name);
  await expect(options(page)).toHaveCount(1);
  await page.keyboard.press('Tab');
  await expect(field).toHaveValue('');
  await saveButton(page).click();
  await expect(alert).toHaveText('Choose a recipe.');

  await chooseRecipe(field, soup.name);
  await field.fill(`nothing ${tag}`);
  await expect(status).toBeVisible();
  await expect(options(page)).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue(soup.name);
  await field.fill(`nothing ${tag}`);
  await expect(status).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(field).not.toBeFocused();
  await expect(field).toHaveValue(soup.name);
  await expect(status).toBeHidden();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(writes).toEqual([]);
});

test('an emptied field gives the chosen name back', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, member, recipes: [stew] } = await seed(page, baseURL!, ['Stew']);
  const meal = await write('POST', '/planner/meals', { date: '2031-10-27', slot: 'LUNCH', recipeId: stew.id, dinerIds: [member.id] });
  await page.goto('/#planner/2031-10-27');
  // The recipes that the page loaded before do not have the new one.
  await page.reload();
  await page.locator(`#edit-meal-${meal.id}`).click();
  const field = recipeField(page);
  await expect(field).toHaveValue(stew.name);
  await expect(field).toBeFocused();
  await expectTextSelected(field);

  // First with the list closed, then with the list open.
  for (const opens of [false, true]) {
    await field.focus();
    if (opens) {
      await page.keyboard.press('ArrowDown');
      await expect(list(page)).toBeVisible();
    } else await expect(list(page)).toBeHidden();
    await field.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await expect(field).toHaveValue('');
    await page.keyboard.press('Tab');
    await expect(field).toHaveValue(stew.name);
    await expect(list(page)).toBeHidden();
  }
  await saveButton(page).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  const { meals } = await (await page.request.get('/api/planner?week=2031-10-27')).json();
  expect(meals).toContainEqual(expect.objectContaining({ id: meal.id, recipeId: stew.id }));
});

/** What the browser reports when the user returns to the page. */
const returnToPage = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));

test('recipes that another device adds join a search and do not replace its text', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, tag, member, recipes: [broth, stew] } = await seed(page, baseURL!, ['Broth', 'Stew']);
  const add = (name: string) =>
    write('POST', '/recipes', { name: `${name} ${tag}`, basePortions: 4, ingredients: [{ name: 'Rice', quantity: '4', unit: 'COUNT' }] });
  const meal = await write('POST', '/planner/meals', { date: '2031-11-10', slot: 'LUNCH', recipeId: broth.id, dinerIds: [member.id] });
  await page.goto('/#planner/2031-11-10');
  await page.reload();
  await page.locator(`#edit-meal-${meal.id}`).click();
  const field = recipeField(page);
  await expect(field).toHaveValue(broth.name);

  await field.fill(tag);
  await expect(options(page)).toHaveText([broth.name, stew.name]);
  await page.keyboard.press('ArrowDown');
  await add('Chili');
  await returnToPage(page);
  await expect(options(page)).toHaveText([broth.name, `Chili ${tag}`, stew.name]);
  await expect(field).toHaveValue(tag);
  // Enter still chooses the recipe that was highlighted, although it moved.
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue(stew.name);

  await field.fill('');
  await add('Dal');
  await returnToPage(page);
  await expect(options(page).filter({ hasText: tag })).toHaveCount(4);
  await expect(field).toHaveValue('');
  await page.keyboard.press('Tab');
  await expect(field).toHaveValue(stew.name);
});

test('a refresh of the week keeps a search after a choice from the recipes not eaten lately', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, tag, member, recipes: [stew] } = await seed(page, baseURL!, ['Stew']);
  await addLunch(page, '2031-11-17', 'Monday, Nov 17');
  await expect(recipeField(page)).toBeVisible();
  const added = await write('POST', '/recipes', {
    name: `Late stew ${tag}`, basePortions: 4, ingredients: [{ name: 'Rice', quantity: '4', unit: 'COUNT' }],
  });
  // Only the list of recipes not eaten lately has the new recipe.
  await page.route('**/api/recipes', (route) => route.abort());
  const title = "What haven't we eaten lately?";
  await page.getByRole('button', { name: title }).click();
  await page.getByRole('dialog', { name: title }).getByRole('button', { name: added.name }).click();
  // The focus goes back to the button, which would close a list that opens too early.
  await expect(page.getByRole('button', { name: title })).toBeFocused();
  const field = recipeField(page);
  await expect(field).toHaveValue(added.name);

  for (const [search, slot] of [[tag, 'LUNCH'], ['', 'DINNER']]) {
    await field.fill(search);
    await expect(list(page)).toBeVisible();
    const meal = await write('POST', '/planner/meals', { date: '2031-11-18', slot, recipeId: stew.id, dinerIds: [member.id] });
    await returnToPage(page);
    await expect(page.locator(`#edit-meal-${meal.id}`)).toBeAttached();
    await expect(field).toHaveValue(search);
    await expect(list(page)).toBeVisible();
  }
});

test('a long name wraps in the field', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { recipes: [long, short] } = await seed(page, baseURL!, [`${'Slowly cooked vegetable gratin with beans '.repeat(2)}A`, 'Soup']);
  await addLunch(page, '2031-11-24', 'Monday, Nov 24');
  const field = recipeField(page);
  await chooseRecipe(field, short.name);
  const oneLine = (await field.boundingBox())!.height;
  await chooseRecipe(field, long.name);
  await expect.poll(async () => (await field.boundingBox())!.height).toBeGreaterThan(oneLine);
  expect(await field.evaluate((box) => box.scrollHeight <= box.clientHeight && box.scrollWidth <= box.clientWidth)).toBe(true);
});

test('on a phone the list stays in the screen and scrolls', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, ...phoneScreen });
  await pairDevice(page);
  const names = Array.from({ length: 20 }, (_, index) => `Slowly cooked vegetable gratin with beans ${String.fromCharCode(65 + index)}`);
  const { tag, recipes } = await seed(page, baseURL!, names);
  await addLunch(page, '2031-11-03', 'Monday, Nov 3');
  const dialog = page.getByRole('dialog');
  const field = recipeField(page);
  // A focused text field raises the on-screen keyboard. The second time, the choices are there when the dialog opens.
  for (const opening of [1, 2]) {
    if (opening === 2) {
      await dialog.getByRole('button', { name: 'Cancel' }).tap();
      await expect(dialog).toBeHidden();
      await lunchOn(page, 'Monday, Nov 3').getByRole('button', { name: 'Add meal' }).tap();
    }
    await expect(field).toBeVisible();
    await expect.poll(() => dialog.evaluate((popup) => popup.contains(document.activeElement))).toBe(true);
    await expect(field).not.toBeFocused();
  }

  // The second height is about what an on-screen keyboard leaves.
  for (const height of [740, 420]) {
    await page.setViewportSize({ width: 360, height });
    await field.tap();
    await expect(list(page)).toBeVisible();
    await field.fill(`gratin ${tag}`);
    await expect(options(page)).toHaveCount(20);
    const popup = list(page).locator('..');
    await expect.poll(async () => {
      const { x, y, width, height: size } = (await popup.boundingBox())!;
      return x >= 0 && y >= 0 && x + width <= 360 && y + size <= height && size >= 88;
    }).toBe(true);
    expect(await popup.evaluate((box) => box.scrollHeight > box.clientHeight && box.scrollWidth <= box.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    const last = options(page).last();
    await expect(last).not.toBeInViewport();
    await last.tap();
    await expect(list(page)).toBeHidden();
    await expect(field).toHaveValue(recipes[19].name);
  }
  await page.close();
});
