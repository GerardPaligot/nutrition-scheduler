import { devices, expect, test, type Page } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { apiSession, chooseRecipe, confirmRemoval, household, pairDevice, phoneScreen } from './fixtures';

async function seed(page: Page, origin: string) {
  const { write, tag } = await apiSession(page, origin);
  const recipe = await write('POST', '/recipes', {
    name: `Interface soup ${tag}`, basePortions: 4, ingredients: [{ name: 'Leeks', quantity: '3', unit: 'COUNT' }],
  });
  const member = await write('POST', '/members', { name: `Interface diner ${tag}`, role: 'ADULT' });
  return { write, recipe, member };
}

function slot(page: Page, day: string, meal: 'Lunch' | 'Dinner') {
  return page.getByRole('region', { name: day, exact: true }).getByRole('region', { name: meal, exact: true });
}

/** The page refreshes when the user returns to it. */
async function returnToPage(page: Page) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
}

test('a phone reaches the five screens from the bottom bar without horizontal scrolling', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, ...phoneScreen });
  await pairDevice(page);
  await seed(page, baseURL!);
  const bar = page.getByRole('navigation', { name: 'Household navigation' });
  const screens = [
    ['Planner', 'Weekly plan'], ['Cooking', 'Cooking schedule'], ['Shopping', 'Shopping list'],
    ['Recipes', 'Recipe library'], ['Household', 'Household members'],
  ];
  await expect(bar.getByRole('link')).toHaveText(screens.map(([label]) => label));

  for (const [label, heading] of screens) {
    const link = bar.getByRole('link', { name: label, exact: true });
    await link.tap();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(bar.locator('[aria-current=page]')).toHaveCount(1);
    await expect(page.getByRole('heading', { name: household })).toBeVisible();
    const box = (await link.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.y + box.height).toBeLessThanOrEqual(740);
    expect(box.y).toBeGreaterThan(740 / 2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  }

  // The last screen has the member form: its field and its button suit a finger, and the bar does not cover them.
  const name = page.getByLabel('Name', { exact: true });
  const add = page.getByRole('button', { name: 'Add member' });
  expect(await name.evaluate((input) => parseFloat(getComputedStyle(input).fontSize))).toBeGreaterThanOrEqual(16);
  for (const control of [name, add]) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const lastControl = (await add.boundingBox())!;
  expect(lastControl.y + lastControl.height).toBeLessThanOrEqual((await bar.boundingBox())!.y);
  await page.close();
});

test('the first visit follows the system theme and a choice survives a reload', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, colorScheme: 'dark' });
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await pairDevice(page);
  await expect(page.getByRole('button', { name: 'Use the light theme' })).toBeVisible();
  const dark = await background();

  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.getByRole('button', { name: 'Use the dark theme' })).toBeVisible();
  const light = await background();
  expect(light).not.toBe(dark);

  await page.getByRole('button', { name: 'Use the dark theme' }).click();
  await expect.poll(background).toBe(dark);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Use the light theme' })).toBeVisible();
  expect(await background()).toBe(dark);
  await page.close();
});

test('the keyboard alone plans a meal and focus returns to where it started', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { recipe, member } = await seed(page, baseURL!);
  await page.goto('/#planner/2031-03-03');
  const lunch = slot(page, 'Monday, Mar 3', 'Lunch');
  const addMeal = lunch.getByRole('button', { name: 'Add meal' });
  await addMeal.focus();
  await page.keyboard.press('Enter');
  const editor = page.getByRole('dialog', { name: 'Add meal' });
  const recipeField = editor.getByRole('combobox', { name: 'Recipe' });
  await expect(recipeField).toBeFocused();

  // A message that the user can see and hear reports the missing recipe.
  await editor.getByRole('button', { name: 'Save meal' }).press('Enter');
  await expect(editor.getByRole('alert')).toHaveText('Choose a recipe.');

  await recipeField.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option', { name: recipe.name })).toBeVisible();
  await page.keyboard.type(recipe.name);
  // Focus stays in the field, which tells a screen reader the option that Enter chooses.
  await expect(page.getByRole('option')).toHaveCount(1);
  await expect(recipeField).toHaveAttribute('aria-activedescendant', (await page.getByRole('option', { name: recipe.name }).getAttribute('id'))!);
  await page.keyboard.press('Enter');
  await expect(recipeField).toHaveValue(recipe.name);
  await expect(recipeField).toBeFocused();

  // Tab to the diner, then to the button that saves.
  const diner = editor.getByRole('checkbox', { name: member.name });
  await tabTo(page, diner);
  await page.keyboard.press('Space');
  await expect(diner).toBeChecked();
  await tabTo(page, editor.getByRole('button', { name: 'Save meal' }));
  await page.keyboard.press('Enter');
  await expect(editor).toBeHidden();
  await expect(lunch.getByRole('listitem').filter({ hasText: recipe.name })).toContainText(member.name);
  await expect(addMeal).toBeFocused();

  // Escape closes an open list first, and then the dialog.
  const edit = lunch.getByRole('button', { name: `Edit ${recipe.name}` });
  await edit.focus();
  await page.keyboard.press('Enter');
  const edited = page.getByRole('dialog', { name: 'Edit meal' });
  await expect(edited.getByRole('combobox', { name: 'Recipe' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toBeHidden();
  await expect(edited).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(edited).toBeHidden();
  await expect(edit).toBeFocused();

  // The removed meal takes its Edit button away, so focus goes to its slot.
  await page.keyboard.press('Enter');
  await confirmRemoval(edited.getByRole('button', { name: 'Remove meal' }), 'Remove this meal from the plan?', 'Remove meal');
  await expect(edited).toBeHidden();
  await expect(lunch.getByRole('listitem').filter({ hasText: recipe.name })).toHaveCount(0);
  await expect(addMeal).toBeFocused();
});

async function tabTo(page: Page, control: ReturnType<Page['getByRole']>) {
  for (let presses = 0; presses < 200; presses++) {
    if (await control.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(control).toBeFocused();
}

test('the meal dialog stays open until its request ends', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, ...devices['Pixel 7'] });
  await pairDevice(page);
  const { recipe, member } = await seed(page, baseURL!);
  await page.goto('/#planner/2031-03-10');
  await slot(page, 'Monday, Mar 10', 'Dinner').getByRole('button', { name: 'Add meal' }).tap();
  const editor = page.getByRole('dialog');
  await chooseRecipe(editor.getByRole('combobox', { name: 'Recipe' }), recipe.name);
  await editor.getByRole('checkbox', { name: member.name }).tap();

  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/api/planner/meals', async (route) => {
    await held;
    await route.abort();
  }, { times: 1 });
  await editor.getByRole('button', { name: 'Save meal' }).tap();
  await expect(editor.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(editor).toBeVisible();
  // The recipe cannot change during the request.
  const recipeField = editor.getByRole('combobox', { name: 'Recipe' });
  await recipeField.press('Enter');
  await recipeField.pressSequentially('x');
  await expect(recipeField).toHaveValue(recipe.name);
  await expect(page.getByRole('listbox')).toHaveCount(0);
  answer();
  await expect(editor.getByRole('alert')).toHaveText('The server is unavailable. Try again.');
  await expect(editor.getByRole('combobox', { name: 'Recipe' })).toHaveValue(recipe.name);
  await expect(editor.getByRole('checkbox', { name: member.name })).toBeChecked();
  await editor.getByRole('button', { name: 'Save meal' }).tap();
  await expect(editor).toBeHidden();
  await expect(slot(page, 'Monday, Mar 10', 'Dinner').getByRole('listitem').filter({ hasText: recipe.name })).toContainText(recipe.name);
  await page.close();
});

test('unsaved recipe input survives a failed request and a refresh, and saving it reports the newer version', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, recipe } = await seed(page, baseURL!);
  await page.goto(`/#recipes/${recipe.id}/edit`);
  const name = page.getByLabel('Recipe name');
  await expect(name).toHaveValue(recipe.name);
  await name.fill(`${recipe.name} with cream`);

  await page.route(`**/api/recipes/${recipe.id}`, (route) => route.abort(), { times: 1 });
  await page.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByRole('status')).toHaveText('The server is unavailable. Try again.');
  await expect(name).toHaveValue(`${recipe.name} with cream`);

  await write('PUT', `/recipes/${recipe.id}`, {
    name: `${recipe.name} with potatoes`, basePortions: 4, ingredients: recipe.ingredients, steps: [], version: recipe.version,
  });
  const refreshed = page.waitForResponse((response) => response.url().endsWith(`/api/recipes/${recipe.id}`));
  await returnToPage(page);
  expect((await (await refreshed).json()).name).toBe(`${recipe.name} with potatoes`);
  await expect(name).toHaveValue(`${recipe.name} with cream`);

  await page.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByRole('status')).toContainText('changed on another device');
  await expect(name).toHaveValue(`${recipe.name} with cream`);
  await page.getByRole('button', { name: 'Reload latest recipe' }).click();
  await expect(name).toHaveValue(`${recipe.name} with potatoes`);
});

test('unsaved batch input survives when another device cooks the batch', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, recipe, member } = await seed(page, baseURL!);
  const meal = await write('POST', '/planner/meals', {
    date: '2026-04-06', slot: 'DINNER', recipeId: recipe.id, dinerIds: [member.id], newCookDate: '2026-04-06',
  });
  await page.goto(`/#cooking/2026-04-06/${meal.batchId}`);
  const card = page.locator('.batch-card').filter({ hasText: recipe.name });
  await card.getByRole('checkbox', { name: 'Set fixed yield' }).check();
  await card.getByRole('textbox', { name: 'Fixed yield' }).fill('7');

  const { version } = await (await page.request.get(`/api/batches/${meal.batchId}`)).json();
  await write('POST', `/batches/${meal.batchId}/cook`, { cookDate: '2026-04-14', cookedYield: 3, version });
  const refreshed = page.waitForResponse((response) => response.url().includes('/api/batches?week='));
  await returnToPage(page);
  expect((await (await refreshed).json()).batches.map((batch: { id: number }) => batch.id)).not.toContain(meal.batchId);
  await expect(card.getByRole('textbox', { name: 'Fixed yield' })).toHaveValue('7');

  await card.getByRole('button', { name: 'Save batch' }).click();
  await expect(card.getByRole('alert')).toContainText('This batch changed.');
  await expect(card.getByRole('textbox', { name: 'Fixed yield' })).toHaveValue('7');

  // The batch is in another week now, and the link to it follows.
  await card.getByRole('button', { name: 'Reload batch' }).click();
  await expect(page).toHaveURL(new RegExp(`#cooking/2026-04-14/${meal.batchId}$`));
  await expect(card).toContainText('Cooked yield: 3 portions · 1 allocated · 2 unassigned');
});

test('an unsaved cooked yield survives when another device changes the batch', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, recipe, member } = await seed(page, baseURL!);
  const { batchId } = await write('POST', '/planner/meals', {
    date: '2026-04-20', slot: 'DINNER', recipeId: recipe.id, dinerIds: [member.id], newCookDate: '2026-04-20',
  });
  await page.goto(`/#cooking/2026-04-20/${batchId}`);
  const card = page.locator('.batch-card').filter({ hasText: recipe.name });
  await card.getByText('Mark cooked', { exact: true }).click();
  const cookedYield = card.getByRole('textbox', { name: 'Cooked yield' });
  await cookedYield.fill('7');

  const saved = async () => (await page.request.get(`/api/batches/${batchId}`)).json();
  await write('PUT', `/batches/${batchId}`, { cookDate: '2026-04-20', fixedYield: 5, version: (await saved()).version });
  const refreshed = page.waitForResponse((response) => response.url().includes('/api/batches?week='));
  await returnToPage(page);
  await refreshed;
  await expect(cookedYield).toHaveValue('7');

  await card.getByRole('button', { name: 'Save cooked batch' }).click();
  await expect(card.getByRole('alert')).toContainText('This batch changed.');
  await expect(cookedYield).toHaveValue('7');
  expect(await saved()).toMatchObject({ fixedYield: 5, cookedYield: null });
  await card.getByRole('button', { name: 'Reload batch' }).click();
  await expect(card).toContainText('Planned yield: 5 portions');
  await expect(cookedYield).toHaveValue('5');
});

test('unsaved member input survives when another device changes the member', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, member } = await seed(page, baseURL!);
  const saved = async () => (await (await page.request.get('/api/members')).json()).find(({ id }: { id: number }) => id === member.id);
  const saveElsewhere = async (name: string, role: string) => {
    const { id, ...previous } = await saved();
    await write('PUT', `/members/${id}`, { name, role, previous });
    await returnToPage(page);
    await expect(page.getByRole('listitem').filter({ hasText: name })).toContainText(role === 'ADULT' ? 'Adult' : 'Child');
  };
  await page.goto('/#household');
  await page.getByRole('button', { name: `Edit ${member.name}` }).click();
  const name = page.getByLabel('Name', { exact: true });
  await expect(name).toHaveValue(member.name);

  // An untouched form follows the other device.
  await saveElsewhere(`${member.name} Sasha`, 'ADULT');
  await expect(name).toHaveValue(`${member.name} Sasha`);
  await name.fill(`${member.name} Alexis`);
  await saveElsewhere(`${member.name} Robin`, 'CHILD');
  await expect(name).toHaveValue(`${member.name} Alexis`);

  await page.getByRole('button', { name: 'Save member' }).click();
  await expect(page.getByRole('status')).toContainText('changed on another device');
  await expect(name).toHaveValue(`${member.name} Alexis`);
  expect(await saved()).toMatchObject({ name: `${member.name} Robin`, role: 'CHILD' });

  // A reload that fails keeps the input and offers another try.
  await page.route('**/api/members', (route) => route.abort());
  await page.getByRole('button', { name: 'Reload member' }).click();
  await expect(page.getByRole('alert')).toContainText('This may be out of date.');
  await expect(name).toHaveValue(`${member.name} Alexis`);
  await page.unroute('**/api/members');
  await page.getByRole('button', { name: 'Reload member' }).click();
  await expect(name).toHaveValue(`${member.name} Robin`);
  await expect(page.getByRole('combobox', { name: 'Role' })).toHaveText('Child');
  await name.fill(`${member.name} Alexis`);
  await page.getByRole('button', { name: 'Save member' }).click();
  await expect(page.getByRole('button', { name: `Edit ${member.name} Alexis` })).toBeVisible();
});

test('unsaved section input survives when another device changes the section', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, member } = await seed(page, baseURL!);
  const ingredient = `Section of ${member.name}`;
  const recipe = await write('POST', '/recipes', {
    name: `Soup with ${ingredient}`, basePortions: 1, ingredients: [{ name: ingredient, quantity: '1', unit: 'COUNT' }],
  });
  await write('POST', '/planner/meals', {
    date: '2027-09-06', slot: 'LUNCH', recipeId: recipe.id, dinerIds: [member.id], newCookDate: '2027-09-06',
  });
  const saved = async () => (await (await page.request.get('/api/shopping?start=2027-09-06&end=2027-09-12')).json())
    .ingredients.find((line: { name: string }) => line.name === ingredient);
  await page.goto('/#shopping/2027-09-06/2027-09-12');
  await page.getByRole('button', { name: `Section: ${ingredient}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Store section' });
  const section = dialog.getByLabel('Section');
  await section.fill(`Typed ${ingredient}`);

  await write('PUT', `/ingredients/${(await saved()).ingredientId}/section`, { section: `Newer ${ingredient}`, previous: null });
  await returnToPage(page);
  // The dialog hides the page behind it from assistive technology.
  await expect(page.getByRole('heading', { name: `Newer ${ingredient}`, includeHidden: true })).toBeVisible();
  await expect(section).toHaveValue(`Typed ${ingredient}`);

  await dialog.getByRole('button', { name: 'Save section' }).click();
  await expect(dialog.getByRole('alert')).toContainText('changed on another device');
  await expect(section).toHaveValue(`Typed ${ingredient}`);
  expect((await saved()).section).toBe(`Newer ${ingredient}`);
  await dialog.getByRole('button', { name: 'Reload list' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: `Section: ${ingredient}` }).click();
  await expect(section).toHaveValue(`Newer ${ingredient}`);
});

/**
 * The test of each form in `src/screens/`, in the order of the forms in the file. The test changes the same data on another
 * device while the form is open. It checks that the form shows the new data, keeps what the user typed, and does not
 * silently overwrite the other change. A form that saves no data that another device can change has null.
 */
const changedElsewhere: Record<string, (string | null)[]> = {
  'Cooking.tsx': [
    'interface.spec.ts: unsaved batch input survives when another device cooks the batch',
    'interface.spec.ts: an unsaved cooked yield survives when another device changes the batch',
  ],
  'CopyWeekDialog.tsx': ['copy-week.spec.ts: a meal that another device changed stops the copy until the meals are loaded again'],
  'Household.tsx': ['interface.spec.ts: unsaved member input survives when another device changes the member'],
  'ItemDialog.tsx': ['shopping.spec.ts: an added item is edited, ticked, and removed, and the plan does not change it'],
  'MealDialog.tsx': ['planner.spec.ts: two devices share the same week and a stale editor cannot overwrite a newer meal'],
  'Pairing.tsx': [null],
  'RecipeEditor.tsx': ['interface.spec.ts: unsaved recipe input survives a failed request and a refresh, and saving it reports the newer version'],
  'SectionDialog.tsx': ['interface.spec.ts: unsaved section input survives when another device changes the section'],
  // The first form only chooses the dates of the list.
  'Shopping.tsx': [null, 'shopping.spec.ts: a stale quantity at home is rejected and keeps the input'],
};

test('each form that saves data has a test that changes the data on another device', () => {
  const screens = new URL('../src/screens/', import.meta.url);
  const forms = readdirSync(screens)
    .map((file) => [file, readFileSync(new URL(file, screens), 'utf8').match(/<form\b/gi)?.length ?? 0] as const)
    .filter(([, count]) => count > 0);
  expect(Object.fromEntries(forms), 'Add a test for each new form, and its title to changedElsewhere.')
    .toEqual(Object.fromEntries(Object.entries(changedElsewhere).map(([file, tests]) => [file, tests.length])));
  for (const entry of Object.values(changedElsewhere).flat()) {
    if (entry === null) continue;
    const [spec, ...title] = entry.split(': ');
    expect(readFileSync(new URL(spec, import.meta.url), 'utf8')).toContain(`\ntest('${title.join(': ')}'`);
  }
});

test('a failed request offers another try and a failed refresh keeps the data', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { recipe } = await seed(page, baseURL!);
  await page.route('**/api/session', (route) => route.abort());
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('The server is unavailable.');
  await page.unroute('**/api/session');

  await page.route('**/api/recipes', (route) => route.abort());
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: household })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('The server is unavailable.');
  await page.unroute('**/api/recipes');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('link', { name: recipe.name, exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);

  await page.route('**/api/recipes', (route) => route.abort());
  await returnToPage(page);
  await expect(page.getByRole('alert')).toContainText('This may be out of date.');
  await expect(page.getByRole('link', { name: recipe.name, exact: true })).toBeVisible();
  await page.unroute('**/api/recipes');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a week shows a missing portion without opening the meal', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, recipe, member } = await seed(page, baseURL!);
  const meal = await write('POST', '/planner/meals', {
    date: '2031-03-17', slot: 'LUNCH', recipeId: recipe.id, dinerIds: [member.id], portionOverride: 5, newCookDate: '2031-03-17',
  });
  await write('PUT', `/batches/${meal.batchId}`, { cookDate: '2031-03-18', fixedYield: 3, version: 1 });
  await page.goto('/#planner/2031-03-17');
  const planned = slot(page, 'Monday, Mar 17', 'Lunch').getByRole('listitem').filter({ hasText: recipe.name });
  await expect(planned).toContainText('Short by 2 portions');
  await expect(planned).toContainText('Meal is before the cook date');

  await page.route(/\/api\/batches\?week=/, (route) => route.abort());
  await page.reload();
  await expect(planned).toContainText(recipe.name);
  await expect(page.getByRole('alert')).toContainText('Warnings about missing portions could not load.');
});

test('a device that is no longer paired returns to the pairing page without household data', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { recipe } = await seed(page, baseURL!);
  await page.reload();
  await expect(page.getByRole('link', { name: recipe.name, exact: true })).toBeVisible();
  await page.context().clearCookies();
  await returnToPage(page);
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Pair this device to continue.');
  await expect(page.getByText(recipe.name)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: household })).toHaveCount(0);
});

test('a decimal comma in a number of portions is reported instead of saved as another number', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { recipe } = await seed(page, baseURL!);
  await page.goto(`/#recipes/${recipe.id}/edit`);
  const portions = page.getByRole('textbox', { name: 'Base portions' });
  await expect(portions).toHaveValue('4');
  for (const typed of ['2,5', '2.5']) {
    await portions.fill(typed);
    await portions.press('Enter');
    await expect(page.getByRole('status')).toHaveText('Enter a positive whole number of portions.');
  }
  expect((await (await page.request.get(`/api/recipes/${recipe.id}`)).json()).basePortions).toBe(4);
  await portions.fill('25');
  await portions.press('Enter');
  await expect(page.locator('#recipe-yield')).toHaveText('25 portions');
});

test('the cooked yield that the user typed follows a batch to another week', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, recipe, member } = await seed(page, baseURL!);
  const meal = await write('POST', '/planner/meals', {
    date: '2026-03-02', slot: 'DINNER', recipeId: recipe.id, dinerIds: [member.id], newCookDate: '2026-03-02',
  });
  await page.goto(`/#cooking/2026-03-02/${meal.batchId}`);
  const card = page.locator('.batch-card').filter({ hasText: recipe.name });
  await card.getByText('Mark cooked', { exact: true }).click();
  const cookedYield = card.getByRole('textbox', { name: 'Cooked yield' });
  await cookedYield.fill('9');
  await card.getByLabel('Cook date', { exact: true }).fill('2026-03-10');
  await card.getByRole('button', { name: 'Save batch' }).click();
  await expect(page).toHaveURL(new RegExp(`#cooking/2026-03-10/${meal.batchId}$`));
  await expect(cookedYield).toBeVisible();
  await expect(cookedYield).toHaveValue('9');
  await card.getByRole('button', { name: 'Save cooked batch' }).click();
  await expect(card).toContainText('Cooked yield: 9 portions');
});

test('a week that is still loading does not show the meals of the week before', async ({ page, baseURL }) => {
  await pairDevice(page);
  await seed(page, baseURL!);
  await page.goto('/#planner/2031-04-07');
  await expect(page.getByRole('heading', { name: 'Monday, Apr 7' })).toBeVisible();
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route(/\/api\/planner\?week=2031-04-14/, async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole('link', { name: 'Next week' }).click();
  await expect(page.getByText('Loading…')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Monday, Apr 7' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add meal' })).toHaveCount(0);
  answer();
  await expect(page.getByRole('heading', { name: 'Monday, Apr 14' })).toBeVisible();
});

test('the sidebar collapses, stays collapsed after a reload, and keeps the names of its links', async ({ page }) => {
  await pairDevice(page);
  const sidebar = page.getByRole('navigation', { name: 'Household navigation' });
  const toggle = page.getByRole('button', { name: 'Sidebar' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const width = async () => (await sidebar.boundingBox())!.width;
  const open = await width();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(await width()).toBeLessThan(open / 2);
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(await width()).toBeLessThan(open / 2);
  await sidebar.getByRole('link', { name: 'Shopping', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Shopping list' })).toBeVisible();
  await toggle.click();
  await expect.poll(width).toBe(open);
});
