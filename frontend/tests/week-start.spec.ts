import { expect, test, type Page } from '@playwright/test';
import { apiSession, chooseOption, managerPage, pairDevice, returnToPage } from './fixtures';

// All the tests share one household, so another first day of the week would break the tests that run at the same time.
test.skip(!process.env.SMOKE_WEEK_START_CHECK, 'Run explicitly after the other tests.');

type Write = Awaited<ReturnType<typeof apiSession>>['write'];

const savedDay = async (page: Page) => (await (await page.request.get('/api/household/settings')).json()).weekStartsOn as string;

async function startWeek(page: Page, write: Write, weekStartsOn: string) {
  await write('PUT', '/household/settings', { weekStartsOn, previous: await savedDay(page) });
}

test.afterEach(async ({ browser, baseURL }) => {
  const page = await managerPage(browser);
  await page.goto('/');
  await startWeek(page, (await apiSession(page, baseURL!)).write, 'MONDAY');
  await page.context().close();
});

const dayChoice = (page: Page) => page.getByRole('combobox', { name: 'Week starts on' });
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save setting' });
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

test('a Sunday start applies to the planner, the cooking schedule, and the default shopping dates', async ({ page }) => {
  await pairDevice(page);
  await page.goto('/#cooking/2033-06-08');
  await expect(page.getByText('Jun 6 – 12, 2033')).toBeVisible();
  const start = page.getByLabel('Start date');
  const end = page.getByLabel('End date');
  await page.goto('/#shopping');
  await expect(start).toHaveValue(/^\d/);
  expect(weekday(await start.inputValue())).toBe(1);
  await page.goto('/#planner/2033-06-08');
  const days = page.getByRole('heading', { level: 3 });
  await expect(days.first()).toHaveText('Monday, Jun 6');

  await page.goto('/#household');
  await expect(dayChoice(page)).toHaveText('Monday');
  await expect(page.getByText('it is a different list, without the ticks, added items, and amounts at home of the earlier one')).toBeVisible();
  await chooseOption(dayChoice(page), 'Sunday');
  await saveButton(page).click();
  await expect.poll(() => savedDay(page)).toBe('SUNDAY');
  await expect(saveButton(page)).toBeEnabled();
  await expect(dayChoice(page)).toHaveText('Sunday');

  await page.goto('/#planner/2033-06-08');
  await expect(days).toHaveText([
    'Sunday, Jun 5', 'Monday, Jun 6', 'Tuesday, Jun 7', 'Wednesday, Jun 8', 'Thursday, Jun 9', 'Friday, Jun 10', 'Saturday, Jun 11',
  ]);
  await page.getByRole('link', { name: 'Next week' }).click();
  await expect(days.first()).toHaveText('Sunday, Jun 12');
  await page.goto('/#cooking/2033-06-08');
  await expect(page.getByText('Jun 5 – 11, 2033')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Previous week' })).toHaveAttribute('href', '#cooking/2033-05-29');

  await page.goto('/#shopping');
  await expect(start).toHaveValue(/^\d/);
  const [first, last] = [await start.inputValue(), await end.inputValue()];
  expect([weekday(first), weekday(last)]).toEqual([0, 6]);
  expect(Date.parse(last) - Date.parse(first)).toBe(6 * 24 * 60 * 60 * 1000);
});

test('the dates of a link stay correct before the server answers', async ({ page, baseURL }) => {
  await pairDevice(page);
  await startWeek(page, (await apiSession(page, baseURL!)).write, 'SUNDAY');
  const loading = page.getByText('Loading…');
  for (const [screen, path] of [['planner', 'planner'], ['cooking', 'batches']]) {
    await page.goto(`/#${screen}/2033-06-08`);
    await expect(page.getByText('Jun 5 – 11, 2033')).toBeVisible();
    await expect(loading).toHaveCount(0);
    const answers: (() => void)[] = [];
    await page.route(new RegExp(`/api/${path}\\?week=`), async (route) => {
      await new Promise<void>((resolve) => answers.push(resolve));
      await route.continue();
    });

    // Another date of the week on screen keeps the week.
    await page.goto(`/#${screen}/2033-06-05`);
    await expect.poll(() => answers.length).toBe(1);
    await expect(page.getByText('Jun 5 – 11, 2033')).toBeVisible();
    await expect(loading).toHaveCount(0);

    // Another week has no content yet, but its dates and the week buttons are already there.
    await page.goto(`/#${screen}/2033-06-18`);
    await expect.poll(() => answers.length).toBe(2);
    await expect(loading).toBeVisible();
    await expect(page.getByText('Jun 12 – 18, 2033')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Next week' })).toHaveAttribute('href', `#${screen}/2033-06-19`);
    answers.forEach((answer) => answer());
    await expect(loading).toHaveCount(0);
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('an unsaved start of the week survives when another device changes the setting', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write } = await apiSession(page, baseURL!);
  await page.goto('/#household');
  await expect(dayChoice(page)).toHaveText('Monday');

  // An untouched form follows the other device.
  await startWeek(page, write, 'SATURDAY');
  await returnToPage(page);
  await expect(dayChoice(page)).toHaveText('Saturday');

  await chooseOption(dayChoice(page), 'Sunday');
  await startWeek(page, write, 'WEDNESDAY');
  const refreshed = page.waitForResponse('**/api/household/settings');
  await returnToPage(page);
  expect((await (await refreshed).json()).weekStartsOn).toBe('WEDNESDAY');
  await expect(dayChoice(page)).toHaveText('Sunday');
  await saveButton(page).click();
  await expect(page.getByRole('status')).toContainText('The first day of the week changed on another device.');
  await expect(dayChoice(page)).toHaveText('Sunday');
  expect(await savedDay(page)).toBe('WEDNESDAY');

  // A reload that fails keeps the choice and offers another try.
  await page.route('**/api/household/settings', (route) => route.abort());
  const reload = page.getByRole('button', { name: 'Reload setting' });
  await reload.click();
  await expect(page.getByRole('alert')).toContainText('This may be out of date.');
  await expect(dayChoice(page)).toHaveText('Sunday');
  await page.unroute('**/api/household/settings');
  await reload.click();
  await expect(dayChoice(page)).toHaveText('Wednesday');
  await expect(dayChoice(page)).toBeFocused();
  await expect(reload).toHaveCount(0);

  await chooseOption(dayChoice(page), 'Sunday');
  await saveButton(page).click();
  await expect.poll(() => savedDay(page)).toBe('SUNDAY');
});

test('open forms and warnings survive when another device changes the start of the week', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, tag } = await apiSession(page, baseURL!);
  const member = await write('POST', '/members', { name: `Week diner ${tag}`, role: 'ADULT' });
  const recipe = await write('POST', '/recipes', {
    name: `Week stew ${tag}`, basePortions: 4, ingredients: [{ name: `Week beans ${tag}`, quantity: '4', unit: 'COUNT' }],
  });
  const meal = await write('POST', '/planner/meals', {
    date: '2033-06-19', slot: 'DINNER', recipeId: recipe.id, dinerIds: [member.id], portionOverride: 5, newCookDate: '2033-06-18',
  });
  await write('PUT', `/batches/${meal.batchId}`, { cookDate: '2033-06-18', fixedYield: 3, version: 1 });
  const firstDay = page.getByRole('heading', { level: 3, includeHidden: true }).filter({ hasText: /day, / }).first();

  // The Saturday of the batch and the Sunday of the meal are in one week, then in two.
  await page.goto('/#planner/2033-06-19');
  const planned = page.getByRole('listitem', { includeHidden: true }).filter({ hasText: recipe.name });
  await expect(planned).toContainText('Short by 2 portions');
  await planned.getByRole('button', { name: `Edit ${recipe.name}` }).click();
  const editor = page.getByRole('dialog', { name: 'Edit meal' });
  const portions = editor.getByRole('textbox', { name: 'Portions' });
  await portions.fill('7');
  await startWeek(page, write, 'SUNDAY');
  await returnToPage(page);
  await expect(firstDay).toHaveText('Sunday, Jun 19');
  await expect(portions).toHaveValue('7');
  await expect(planned).toContainText('Short by 2 portions');
  await editor.getByRole('button', { name: 'Cancel' }).click();

  await startWeek(page, write, 'MONDAY');
  await page.goto('/#cooking/2033-06-19');
  await expect(page.getByText('Jun 13 – 19, 2033')).toBeVisible();
  const card = page.locator('.batch-card').filter({ hasText: recipe.name });
  await card.locator('summary').first().click();
  const fixedYield = card.getByRole('textbox', { name: 'Fixed yield' });
  await fixedYield.fill('9');
  await startWeek(page, write, 'SUNDAY');
  await returnToPage(page);
  await expect(page.getByText('Jun 19 – 25, 2033')).toBeVisible();
  // The input is in the week that now contains the cook date.
  await expect(card).toHaveCount(0);
  await page.getByRole('link', { name: 'Previous week' }).click();
  await expect(page.getByText('Jun 12 – 18, 2033')).toBeVisible();
  await card.locator('summary').first().click();
  await expect(fixedYield).toHaveValue('9');

  // The input stays in that week when the answer of the server no longer has the batch there.
  const { version } = await (await page.request.get(`/api/batches/${meal.batchId}`)).json();
  const moved = await write('PUT', `/batches/${meal.batchId}`, { cookDate: '2033-06-27', fixedYield: 3, version });
  await page.getByRole('link', { name: 'Next week' }).click();
  await expect(page.getByText('Jun 19 – 25, 2033')).toBeVisible();
  const answered = page.waitForResponse('**/api/batches?week=2033-06-15');
  await page.goto('/#cooking/2033-06-15');
  expect((await (await answered).json()).batches.map((batch: { id: number }) => batch.id)).not.toContain(meal.batchId);
  await card.locator('summary').first().click();
  await expect(fixedYield).toHaveValue('9');
  await write('PUT', `/batches/${meal.batchId}`, { cookDate: '2033-06-18', fixedYield: 3, version: moved.version });

  await startWeek(page, write, 'MONDAY');
  await page.goto('/#planner/2033-06-26');
  await page.getByRole('button', { name: 'Copy an earlier week' }).click();
  const dialog = page.getByRole('dialog', { name: 'Copy an earlier week' });
  await expect(dialog.getByText('Jun 13 – 19, 2033')).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: recipe.name })).toBeChecked();
  await startWeek(page, write, 'SUNDAY');
  await returnToPage(page);
  await expect(dialog.getByText('Jun 19 – 25, 2033')).toBeVisible();
  await expect(dialog.getByRole('region', { name: 'Sunday, Jun 26 · Dinner' }).getByRole('checkbox', { name: recipe.name })).toBeChecked();
  await dialog.getByRole('button', { name: /^Copy \d+ meal/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('region', { name: 'Sunday, Jun 26', exact: true }).getByRole('listitem').filter({ hasText: recipe.name }))
    .toContainText('Batch · Saturday, Jun 25');
});

test('a refused copy shows and copies the new week after the meals are loaded again', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, tag } = await apiSession(page, baseURL!);
  const member = await write('POST', '/members', { name: `Refused copy diner ${tag}`, role: 'ADULT' });
  const recipe = await write('POST', '/recipes', {
    name: `Refused copy stew ${tag}`, basePortions: 4, ingredients: [{ name: `Refused copy beans ${tag}`, quantity: '4', unit: 'COUNT' }],
  });
  await write('POST', '/planner/meals', { date: '2033-07-17', slot: 'DINNER', recipeId: recipe.id, dinerIds: [member.id] });
  await page.goto('/#planner/2033-07-24');
  await page.getByRole('button', { name: 'Copy an earlier week' }).click();
  const dialog = page.getByRole('dialog', { name: 'Copy an earlier week' });
  await expect(dialog.getByText('Jul 11 – 17, 2033')).toBeVisible();

  // The page does not know the new setting yet. For the server, the Sunday of the meal is no longer in the week to copy.
  await startWeek(page, write, 'SUNDAY');
  const copy = dialog.getByRole('button', { name: /^Copy \d+ meal/ });
  await copy.click();
  await expect(dialog.getByRole('alert')).toContainText('The earlier week changed.');

  await dialog.getByRole('button', { name: 'Reload meals' }).click();
  await expect(dialog.getByText('Jul 17 – 23, 2033')).toBeVisible();
  await expect(dialog.getByRole('region', { name: 'Sunday, Jul 24 · Dinner' }).getByRole('checkbox', { name: recipe.name })).toBeChecked();
  await copy.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('region', { name: 'Sunday, Jul 24', exact: true }).getByRole('listitem').filter({ hasText: recipe.name })).toBeVisible();
});
