import { expect, test, type Page } from '@playwright/test';
import { apiSession, pairDevice } from './fixtures';

async function seed(page: Page, origin: string) {
  const { write, tag } = await apiSession(page, origin);
  const member = await write('POST', '/members', { name: `Copy diner ${tag}`, role: 'ADULT' });
  return {
    write, tag, member,
    recipe: (name: string, ingredient: string) => write('POST', '/recipes', {
      name: `${name} ${tag}`, basePortions: 4, ingredients: [{ name: `${ingredient} ${tag}`, quantity: '4', unit: 'COUNT' }],
    }),
    meal: (date: string, slot: 'LUNCH' | 'DINNER', details: object) =>
      write('POST', '/planner/meals', { date, slot, dinerIds: [member.id], ...details }),
  };
}

async function weekMeals(page: Page, date: string) {
  return (await (await page.request.get(`/api/planner?week=${date}`)).json()).meals;
}

function plannedMeal(page: Page, day: string, slot: 'Lunch' | 'Dinner', name: string) {
  return page.getByRole('region', { name: day, exact: true }).getByRole('region', { name: slot, exact: true })
    .getByRole('listitem').filter({ hasText: name });
}

const openButton = (page: Page) => page.getByRole('button', { name: 'Copy an earlier week' });
const copyDialog = (page: Page) => page.getByRole('dialog', { name: 'Copy an earlier week' });

// Only a past batch can be cooked, so this test uses past weeks.
test('copy a week with a shared batch, a cooked batch and a meal without a batch, and leave one meal out', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, tag, member, recipe, meal } = await seed(page, baseURL!);
  const [stew, curry, salad] = [await recipe('Copy stew', 'Beans'), await recipe('Copy curry', 'Peppers'), await recipe('Copy salad', 'Radishes')];
  const shared = await meal('2026-02-02', 'DINNER', { recipeId: stew.id, portionOverride: 4, newCookDate: '2026-02-02' });
  await meal('2026-02-04', 'DINNER', { batchId: shared.batchId, portionOverride: 2 });
  const fixed = await meal('2026-02-03', 'LUNCH', { recipeId: curry.id, newCookDate: '2026-02-01' });
  const { version } = await write('PUT', `/batches/${fixed.batchId}`, { cookDate: '2026-02-01', fixedYield: 8, version: 1 });
  await write('POST', `/batches/${fixed.batchId}/cook`, { cookDate: '2026-02-01', cookedYield: 7, version });
  await meal('2026-02-05', 'DINNER', { recipeId: salad.id });
  await meal('2026-02-06', 'LUNCH', { recipeId: salad.id });
  const existing = await meal('2026-02-16', 'DINNER', { recipeId: salad.id, portionOverride: 3 });
  const source = await weekMeals(page, '2026-02-02');

  await page.goto('/#planner/2026-02-16');
  await openButton(page).click();
  const dialog = copyDialog(page);
  await expect(dialog.getByText('No meals were planned this week.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Copy meals' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Later week' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Earlier week' }).click();

  const monday = dialog.getByRole('region', { name: 'Monday, Feb 16 · Dinner' });
  await expect(monday.getByRole('checkbox', { name: stew.name })).toBeChecked();
  await expect(monday).toContainText(`Already planned: ${salad.name}`);
  await expect(monday).toContainText(member.name);
  await expect(monday).toContainText('4 portions');
  await expect(monday).toContainText('New batch · Monday, Feb 16');
  const tuesday = dialog.getByRole('region', { name: 'Tuesday, Feb 17 · Lunch' });
  await expect(tuesday).toContainText('New batch · Sunday, Feb 15 · Fixed yield: 8 portions');
  await expect(tuesday).not.toContainText('Already planned');
  await expect(dialog.getByRole('region', { name: 'Thursday, Feb 19 · Dinner' })).not.toContainText('New batch');
  await expect(dialog.getByRole('button', { name: 'Copy 5 meals' })).toBeEnabled();
  await dialog.getByRole('region', { name: 'Friday, Feb 20 · Lunch' }).getByRole('checkbox', { name: salad.name }).uncheck();
  await dialog.getByRole('button', { name: 'Copy 4 meals' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('4 meals copied.')).toBeVisible();

  const first = plannedMeal(page, 'Monday, Feb 16', 'Dinner', stew.name);
  await expect(first).toContainText('4 portions');
  const batch = first.getByRole('link', { name: 'Batch · Monday, Feb 16' });
  const batchLink = (await batch.getAttribute('href'))!;
  expect(batchLink.split('/').at(-1)).not.toBe(String(shared.batchId));
  await expect(plannedMeal(page, 'Wednesday, Feb 18', 'Dinner', stew.name).getByRole('link')).toHaveAttribute('href', batchLink);
  await expect(plannedMeal(page, 'Tuesday, Feb 17', 'Lunch', curry.name).getByRole('link', { name: 'Batch · Sunday, Feb 15' })).toBeVisible();
  await expect(plannedMeal(page, 'Thursday, Feb 19', 'Dinner', salad.name)).toContainText(member.name);
  await expect(plannedMeal(page, 'Thursday, Feb 19', 'Dinner', salad.name).getByRole('link')).toHaveCount(0);
  await expect(plannedMeal(page, 'Friday, Feb 20', 'Lunch', salad.name)).toHaveCount(0);
  expect((await weekMeals(page, '2026-02-16')).find(({ id }: { id: number }) => id === existing.id)).toEqual(existing);
  expect(await weekMeals(page, '2026-02-02')).toEqual(source);

  await batch.click();
  const card = page.locator('.batch-card');
  await expect(card.filter({ hasText: stew.name })).toContainText('Planned yield: 6 portions · 6 allocated · 0 unassigned');
  await page.goto('/#cooking/2026-02-15');
  await expect(card.filter({ hasText: `${curry.name} · Sunday, Feb 15` })).toContainText('Planned yield: 8 portions · 1 allocated · 7 unassigned');

  await page.goto('/#shopping/2026-02-15/2026-02-22');
  const required = (ingredient: string) => page.getByRole('region', { name: 'Ingredients required' })
    .getByRole('listitem').filter({ hasText: `${ingredient} ${tag}` }).getByRole('definition').first();
  await expect(required('Beans')).toHaveText('6');
  await expect(required('Peppers')).toHaveText('8');
});

test('a meal that another device changed stops the copy until the meals are loaded again', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, member, recipe, meal } = await seed(page, baseURL!);
  const [stew, curry, salad] = [await recipe('Changed stew', 'Beans'), await recipe('Unchanged curry', 'Peppers'), await recipe('Unchanged salad', 'Radishes')];
  const changed = await meal('2031-06-02', 'DINNER', { recipeId: stew.id, newCookDate: '2031-06-02' });
  await meal('2031-06-03', 'LUNCH', { recipeId: salad.id });
  await meal('2031-06-04', 'LUNCH', { recipeId: curry.id });
  await page.goto('/#planner/2031-06-09');
  await openButton(page).focus();
  await page.keyboard.press('Enter');
  const dialog = copyDialog(page);
  await expect(dialog.getByRole('button', { name: 'Earlier week' })).toBeFocused();
  const left = dialog.getByRole('checkbox', { name: salad.name });
  await left.focus();
  await page.keyboard.press('Space');
  await expect(left).not.toBeChecked();

  // A dialog that opens again starts with every meal.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(openButton(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('button', { name: 'Copy 3 meals' })).toBeEnabled();
  await left.uncheck();

  await write('PUT', `/planner/meals/${changed.id}`, {
    date: '2031-06-02', slot: 'DINNER', batchId: changed.batchId, dinerIds: [member.id], portionOverride: 5, version: changed.version,
  });
  await dialog.getByRole('button', { name: 'Copy 2 meals' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('The earlier week changed. Reload it to see the latest meals.');
  // The other selected meal did not change, and is not saved either.
  expect(await weekMeals(page, '2031-06-09')).toEqual([]);

  await dialog.getByRole('button', { name: 'Reload meals' }).click();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('region', { name: 'Monday, Jun 9 · Dinner' })).toContainText('5 portions');
  await expect(left).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Copy 2 meals' }).click();
  await expect(dialog).toBeHidden();
  await expect(openButton(page)).toBeFocused();
  await expect(page.getByText('2 meals copied.')).toBeVisible();
  await expect(plannedMeal(page, 'Monday, Jun 9', 'Dinner', stew.name)).toContainText('5 portions');
  expect(await weekMeals(page, '2031-06-09')).toHaveLength(2);
});

test('the dialog shows a target meal that another device just added, and a double click copies the week once', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { recipe, meal } = await seed(page, baseURL!);
  const [stew, salad, curry] = [await recipe('Single stew', 'Beans'), await recipe('Late salad', 'Radishes'), await recipe('Later curry', 'Peppers')];
  await meal('2031-07-07', 'DINNER', { recipeId: stew.id, newCookDate: '2031-07-07' });
  await page.goto('/#planner/2031-07-14');
  await expect(page.getByRole('heading', { name: 'Monday, Jul 14' })).toBeVisible();
  await meal('2031-07-14', 'DINNER', { recipeId: salad.id });
  await openButton(page).click();
  const dialog = copyDialog(page);
  const monday = dialog.getByRole('region', { name: 'Monday, Jul 14 · Dinner' });
  await expect(monday).toContainText(`Already planned: ${salad.name}`);
  await page.keyboard.press('Escape');
  await meal('2031-07-14', 'DINNER', { recipeId: curry.id });
  await openButton(page).click();
  await expect(monday).toContainText(`Already planned: ${salad.name}, ${curry.name}`);

  let copies = 0;
  page.on('request', (request) => { if (request.method() === 'POST' && request.url().endsWith('/planner/copy')) copies += 1; });
  const button = dialog.getByRole('button', { name: 'Copy 1 meal' });
  await expect(button).toBeEnabled();
  // The second click lands while the dialog fades out.
  await button.evaluate((element: HTMLButtonElement) => {
    const popup = element.closest('[role=dialog]')!;
    new MutationObserver((_, observer) => {
      if (!popup.hasAttribute('data-ending-style')) return;
      observer.disconnect();
      document.body.dataset.clickedAgain = 'true';
      element.click();
    }).observe(popup, { attributes: true });
  });
  await button.click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-clicked-again', 'true');
  await page.waitForLoadState('networkidle');
  expect(copies).toBe(1);
  expect(await weekMeals(page, '2031-07-14')).toHaveLength(3);
});

test('the dialog fits a phone, explains an impossible meal, and stays locked until its request ends', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  await pairDevice(page);
  const { recipe, meal } = await seed(page, baseURL!);
  const [stew, salad] = [await recipe('Slowly cooked vegetable stew with beans', 'Beans'), await recipe('Forgotten salad', 'Radishes')];
  await meal('2031-06-16', 'DINNER', { recipeId: stew.id, newCookDate: '2031-06-15' });
  const impossible = await meal('2031-06-17', 'LUNCH', { recipeId: salad.id });
  await meal('2031-06-23', 'DINNER', { recipeId: salad.id });
  // Only a batch from before the recipe was recorded can lose its recipe, and the API cannot create one.
  await page.route('**/api/planner/copy?*', async (route) => {
    const response = await route.fetch();
    const preview = await response.json();
    preview.meals.find(({ id }: { id: number }) => id === impossible.id).recipeId = null;
    await route.fulfill({ response, json: preview });
  });

  await page.goto('/#planner/2031-06-23');
  await openButton(page).tap();
  const dialog = copyDialog(page);
  const lost = dialog.getByRole('region', { name: 'Tuesday, Jun 24 · Lunch' });
  await expect(lost).toContainText('Cannot be copied');
  await expect(lost).toContainText('No saved recipe has this name.');
  await expect(lost.getByRole('checkbox')).toHaveCount(0);
  const chosen = dialog.getByRole('checkbox', { name: stew.name });
  await expect(chosen).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  expect(await dialog.evaluate((popup) => [popup, ...popup.querySelectorAll('form, form > div')]
    .every((box) => box.scrollWidth <= box.clientWidth))).toBe(true);
  const screenshot = process.env.SMOKE_COPY_SCREENSHOT;
  if (screenshot) await page.screenshot({ path: screenshot, scale: 'css', animations: 'disabled' });

  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/api/planner/copy', async (route) => {
    await held;
    await route.abort();
  }, { times: 1 });
  await dialog.getByRole('button', { name: 'Copy 1 meal' }).tap();
  for (const name of ['Earlier week', 'Cancel', 'Close']) await expect(dialog.getByRole('button', { name, exact: true })).toBeDisabled();
  await chosen.tap();
  await page.keyboard.press('Escape');
  await expect(chosen).toBeChecked();
  answer();
  await expect(dialog.getByRole('alert')).toHaveText('The server is unavailable. Try again.');
  await dialog.getByRole('button', { name: 'Copy 1 meal' }).tap();
  await expect(dialog).toBeHidden();
  await expect(plannedMeal(page, 'Monday, Jun 23', 'Dinner', stew.name)).toBeVisible();
  await page.close();
});
