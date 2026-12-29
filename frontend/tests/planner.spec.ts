import { devices, expect, test, type Page } from '@playwright/test';
import { chooseOption, chooseRecipe, confirmRemoval, household, pairDevice, phoneScreen } from './fixtures';

test('show an empty week and navigate across New Year on desktop and mobile', async ({ browser, baseURL }) => {
  for (const device of [{}, devices['Pixel 7']]) {
    const page = await browser.newPage({ baseURL, ...device });
    await pairDevice(page);
    await page.getByRole('link', { name: 'Planner', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Weekly plan' })).toBeVisible();
    // Tests that plan meals around today would fill a nearer week.
    await page.goto('/#planner/2037-12-28');
    await expect(page.getByRole('heading', { name: 'Monday, Dec 28' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sunday, Jan 3' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Lunch', exact: true })).toHaveCount(7);
    await expect(page.getByRole('heading', { name: 'Dinner', exact: true })).toHaveCount(7);
    await expect(page.getByText('No meal planned', { exact: true })).toHaveCount(14);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      await page.evaluate(() => window.innerWidth),
    );
    await page.getByRole('link', { name: 'Next week' }).click();
    await expect(page.getByRole('heading', { name: 'Monday, Jan 4' })).toBeVisible();
    await page.getByRole('link', { name: 'Previous week' }).click();
    await expect(page.getByRole('heading', { name: 'Monday, Dec 28' })).toBeVisible();
    await page.getByRole('link', { name: 'This week' }).click();
    await expect(page.locator('time[aria-current=date]')).toBeVisible();
    await page.close();
  }
});

function slot(page: Page, day: string, meal: 'Lunch' | 'Dinner') {
  return page.getByRole('region', { name: day, exact: true }).getByRole('region', { name: meal, exact: true });
}

async function seedPlanner(page: Page, origin: string, tag = String(Date.now())) {
  await expect(page.getByRole('heading', { name: household })).toBeVisible();
  const session = await page.request.get('/api/session');
  const { csrfToken } = await session.json();
  const headers = { Origin: origin, 'X-CSRF-Token': csrfToken };
  const adults = [`Alex ${tag}`, `Sam ${tag}`];
  const kids = [`Lou ${tag}`, `Ari ${tag}`];
  for (const [name, role] of [...adults.map((name) => [name, 'ADULT']), ...kids.map((name) => [name, 'CHILD'])]) {
    const response = await page.request.post('/api/members', { headers, data: { name, role } });
    expect(response.status()).toBe(201);
  }
  const bolognese = `Planner bolognese ${tag}`;
  const pasta = `Planner pasta ${tag}`;
  for (const name of [bolognese, pasta]) {
    const response = await page.request.post('/api/recipes', {
      headers,
      data: { name, basePortions: 12, ingredients: [{ name: 'Pasta', quantity: '800', unit: 'G' }] },
    });
    expect(response.status()).toBe(201);
  }
  return { adults, kids, bolognese, pasta };
}

type Shortcut = 'Everyone' | 'Parents' | 'Kids';

async function enterMeal(page: Page, day: string, meal: 'Lunch' | 'Dinner', recipe: string, group?: Shortcut) {
  await slot(page, day, meal).getByRole('button', { name: 'Add meal' }).click();
  const editor = page.getByRole('dialog');
  await chooseRecipe(editor.getByRole('combobox', { name: 'Recipe' }), recipe);
  if (group) await editor.getByRole('button', { name: group, exact: true }).click();
  return editor;
}

test('plan shared, separate and solo meals with automatic and manual portions', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { adults, kids, bolognese, pasta } = await seedPlanner(page, baseURL!);
  await page.goto('/#planner/2030-01-07');
  const monday = 'Monday, Jan 7';
  const wednesday = 'Wednesday, Jan 9';
  const friday = 'Friday, Jan 11';

  let editor = await enterMeal(page, monday, 'Dinner', bolognese);
  await editor.getByRole('button', { name: 'Save meal' }).click();
  await expect(editor.getByRole('alert')).toHaveText('Select at least one diner.');
  await editor.getByRole('button', { name: 'Everyone' }).click();
  const totalDiners = await editor.getByRole('group', { name: 'Diners' }).getByRole('checkbox').count();
  await expect(editor.getByRole('textbox', { name: 'Portions' })).toHaveValue(String(totalDiners));
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const mondayMeal = slot(page, monday, 'Dinner').getByRole('listitem').filter({ hasText: bolognese });
  await expect(mondayMeal).toContainText(`${totalDiners} portions`);
  for (const name of [...adults, ...kids]) await expect(mondayMeal).toContainText(name);

  editor = await enterMeal(page, wednesday, 'Dinner', bolognese, 'Parents');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const parents = slot(page, wednesday, 'Dinner').getByRole('listitem').filter({ hasText: bolognese });
  await expect(parents).toContainText(adults[0]);
  await expect(parents).not.toContainText(kids[0]);

  editor = await enterMeal(page, wednesday, 'Dinner', pasta, 'Kids');
  await editor.getByRole('textbox', { name: 'Portions' }).fill('6');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const children = slot(page, wednesday, 'Dinner').getByRole('listitem').filter({ hasText: pasta });
  await expect(children).toContainText(kids[0]);
  await expect(children).not.toContainText(adults[0]);
  await expect(children).toContainText('6 portions');
  await expect(parents).toBeVisible();

  editor = await enterMeal(page, friday, 'Lunch', bolognese);
  await editor.getByRole('checkbox', { name: adults[0], exact: true }).check();
  await expect(editor.getByRole('textbox', { name: 'Portions' })).toHaveValue('1');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const solo = slot(page, friday, 'Lunch').getByRole('listitem').filter({ hasText: bolognese });
  await expect(solo).toContainText(adults[0]);
  await page.reload();
  await expect(solo).toContainText(adults[0]);
  await expect(solo).toContainText('1 portion');
  await expect(children).toContainText('6 portions');
});

test('edit portions, move a meal to next week, and remove only one assignment', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { adults, kids, bolognese, pasta } = await seedPlanner(page, baseURL!);
  await page.goto('/#planner/2030-01-14');
  const wednesday = 'Wednesday, Jan 16';
  const sunday = 'Sunday, Jan 20';
  const destinationMonday = 'Monday, Jan 21';

  let editor = await enterMeal(page, wednesday, 'Dinner', bolognese, 'Parents');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const parents = slot(page, wednesday, 'Dinner').getByRole('listitem').filter({ hasText: bolognese });
  await expect(parents).toContainText(adults[0]);

  editor = await enterMeal(page, wednesday, 'Dinner', pasta, 'Kids');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const children = slot(page, wednesday, 'Dinner').getByRole('listitem').filter({ hasText: pasta });
  await expect(children).toContainText(kids[0]);

  await parents.getByRole('button', { name: `Edit ${bolognese}` }).click();
  editor = page.getByRole('dialog', { name: 'Edit meal' });
  const portions = editor.getByRole('textbox', { name: 'Portions' });
  const selected = editor.getByRole('group', { name: 'Diners' }).getByRole('checkbox', { checked: true });
  await expect(editor.getByRole('checkbox', { name: adults[0], exact: true })).toBeChecked();
  // Other tests add adults to the household. A total equal to the number of diners would follow them again.
  const edited = String(await selected.count() + 10);
  await portions.fill(edited);
  await editor.getByRole('button', { name: 'Save meal' }).click();
  await expect(parents).toContainText(`${edited} portions`);

  await parents.getByRole('button', { name: `Edit ${bolognese}` }).click();
  await expect(portions).toHaveValue(edited);
  await editor.getByRole('checkbox', { name: kids[0], exact: true }).check();
  await expect(portions).toHaveValue(edited);
  const count = await selected.count();
  await portions.fill(String(count));
  await editor.getByRole('button', { name: 'Save meal' }).click();
  await expect(parents).toContainText(kids[0]);
  await expect(parents).toContainText(`${count} portions`);
  await expect(children).toContainText(kids[0]);

  await page.getByRole('link', { name: 'Next week' }).click();
  editor = await enterMeal(page, destinationMonday, 'Dinner', pasta);
  await editor.getByRole('checkbox', { name: kids[0], exact: true }).check();
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const existingDestination = slot(page, destinationMonday, 'Dinner').getByRole('listitem').filter({ hasText: pasta });
  await expect(existingDestination).toContainText(kids[0]);
  await page.getByRole('link', { name: 'Previous week' }).click();

  editor = await enterMeal(page, sunday, 'Lunch', bolognese);
  await editor.getByRole('checkbox', { name: adults[0], exact: true }).check();
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const sundayMeal = slot(page, sunday, 'Lunch').getByRole('listitem').filter({ hasText: bolognese });
  await sundayMeal.getByRole('button', { name: `Edit ${bolognese}` }).click();
  editor = page.getByRole('dialog', { name: 'Edit meal' });
  await editor.getByLabel('Meal date').fill('2030-01-21');
  await chooseOption(editor.getByRole('combobox', { name: 'Meal slot' }), 'Dinner');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const destination = page.getByRole('link', { name: 'Open destination week' });
  await expect(destination).toBeVisible();
  await expect(sundayMeal).toHaveCount(0);
  await expect(children).toBeVisible();
  await destination.click();
  const moved = slot(page, destinationMonday, 'Dinner').getByRole('listitem').filter({ hasText: bolognese });
  await expect(moved).toContainText(adults[0]);
  await expect(moved).toContainText('1 portion');
  await expect(existingDestination).toContainText(kids[0]);

  await page.getByRole('link', { name: 'Previous week' }).click();
  await children.getByRole('button', { name: `Edit ${pasta}` }).click();
  editor = page.getByRole('dialog', { name: 'Edit meal' });
  await confirmRemoval(editor.getByRole('button', { name: 'Remove meal' }), 'Remove this meal from the plan?', 'Remove meal');
  await expect(children).toHaveCount(0);
  await expect(parents).toContainText(adults[0]);
  await expect(parents).toContainText(kids[0]);
});

test('change the portions with one tap, and follow the diners until then', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, ...phoneScreen });
  await pairDevice(page);
  const { adults, kids, bolognese } = await seedPlanner(page, baseURL!);
  await page.goto('/#planner/2030-03-04');
  const monday = 'Monday, Mar 4';
  const editor = await enterMeal(page, monday, 'Dinner', bolognese);
  const portions = editor.getByRole('textbox', { name: 'Portions' });
  const decrease = editor.getByRole('button', { name: 'Decrease portions', exact: true });
  const increase = editor.getByRole('button', { name: 'Increase portions', exact: true });
  const diner = (name: string) => editor.getByRole('checkbox', { name, exact: true });
  const save = editor.getByRole('button', { name: 'Save meal' });
  const meal = slot(page, monday, 'Dinner').getByRole('listitem').filter({ hasText: bolognese });
  for (const button of [decrease, increase]) {
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }

  await expect(portions).toHaveValue('');
  await expect(decrease).toBeDisabled();
  await diner(adults[0]).check();
  await expect(portions).toHaveValue('1');
  await diner(kids[0]).check();
  await expect(portions).toHaveValue('2');
  await decrease.tap();
  await expect(portions).toHaveValue('1');
  await expect(decrease).toBeDisabled();
  // Back at the number of diners, the total follows them again.
  await increase.tap();
  await expect(portions).toHaveValue('2');
  await diner(kids[1]).check();
  await expect(portions).toHaveValue('3');
  await increase.tap();
  await expect(portions).toHaveValue('4');
  await diner(kids[1]).uncheck();
  await expect(portions).toHaveValue('4');

  for (const invalid of ['', '2.5', ',', '-']) {
    await portions.fill('4');
    await portions.fill(invalid);
    await save.click();
    await expect(editor.getByRole('alert')).toHaveText('Enter a positive whole number of portions.');
  }
  // The field refuses letters, and keeps the total that it shows.
  await portions.fill('4');
  await portions.fill('a');
  await expect(portions).toHaveValue('4');
  await save.click();
  await expect(meal).toContainText('4 portions');

  const reopen = () => meal.getByRole('button', { name: `Edit ${bolognese}` }).click();
  await reopen();
  await expect(portions).toHaveValue('4');
  await diner(kids[1]).check();
  await expect(portions).toHaveValue('4');
  await decrease.tap();
  await save.click();
  await expect(meal).toContainText('3 portions');

  await reopen();
  await expect(portions).toHaveValue('3');
  await diner(kids[1]).uncheck();
  await expect(portions).toHaveValue('2');
  await page.close();
});

const sharedWeek = '2030-01-28';
const sharedDay = 'Monday, Jan 28';

test('two devices share the same week and a stale editor cannot overwrite a newer meal', async ({ browser, baseURL }) => {
  const desktop = await browser.newPage({ baseURL });
  const phone = await browser.newPage({ baseURL, ...devices['Pixel 7'] });
  await pairDevice(desktop);
  await pairDevice(phone);
  const { adults, bolognese } = await seedPlanner(desktop, baseURL!, process.env.SMOKE_PLANNER_RUN);
  await desktop.goto(`/#planner/${sharedWeek}`);
  await phone.goto(`/#planner/${sharedWeek}`);
  let editor = await enterMeal(desktop, sharedDay, 'Lunch', bolognese);
  await editor.getByRole('checkbox', { name: adults[0], exact: true }).check();
  await editor.getByRole('button', { name: 'Save meal' }).click();
  const meal = (page: Page) => slot(page, sharedDay, 'Lunch').getByRole('listitem').filter({ hasText: bolognese });
  await expect(meal(desktop)).toContainText('1 portion');
  await phone.reload();
  await expect(meal(phone)).toContainText(adults[0]);
  const screenshot = process.env.SMOKE_PLANNER_SCREENSHOT;
  if (screenshot) await phone.screenshot({ path: screenshot, scale: 'css' });

  const edit = (page: Page) => meal(page).getByRole('button', { name: `Edit ${bolognese}` }).click();
  const setPortions = async (page: Page, count: string) => {
    const dialog = page.getByRole('dialog', { name: 'Edit meal' });
    await dialog.getByRole('textbox', { name: 'Portions' }).fill(count);
    return dialog;
  };
  await edit(desktop);
  await edit(phone);
  const desktopEditor = await setPortions(desktop, '4');
  editor = await setPortions(phone, '3');
  await editor.getByRole('button', { name: 'Save meal' }).click();
  await expect(meal(phone)).toContainText('3 portions');
  // The week refreshes behind the dialog when the user returns to the page, and the dialog keeps what was typed.
  await desktop.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
  await expect(desktop.locator('li').filter({ hasText: bolognese })).toContainText('3 portions');
  await expect(desktopEditor.getByRole('textbox', { name: 'Portions' })).toHaveValue('4');
  await desktopEditor.getByRole('button', { name: 'Save meal' }).click();
  await expect(desktopEditor.getByRole('alert')).toContainText('changed on another device');
  await expect(desktopEditor.getByRole('textbox', { name: 'Portions' })).toHaveValue('4');
  await desktopEditor.getByRole('button', { name: 'Reload week' }).click();
  await expect(meal(desktop)).toContainText('3 portions');
  await desktop.close();
  await phone.close();
});

test('saved weekly meal survives a restart', async ({ page }) => {
  test.skip(!process.env.SMOKE_RESTART_CHECK, 'Run explicitly after the service restart.');
  const tag = process.env.SMOKE_PLANNER_RUN;
  if (!tag) throw new Error('Set SMOKE_PLANNER_RUN to the tag used to save a meal before the restart.');
  await pairDevice(page);
  await page.goto(`/#planner/${sharedWeek}`);
  const assignment = slot(page, sharedDay, 'Lunch').getByRole('listitem').filter({ hasText: `Planner bolognese ${tag}` });
  await expect(assignment).toContainText('3 portions');
  await expect(assignment).toContainText(`Alex ${tag}`);
});
