import { devices, expect, test, type Page } from '@playwright/test';
import { chooseOption, pairDevice } from './fixtures';

const unitLabels = { COUNT: 'Count', G: 'g' } as const;

const bolognese = [
  ['Pasta', '800', 'G'],
  ['Carrots', '2', 'COUNT'],
  ['Zucchini', '2', 'COUNT'],
  ['Mushrooms', '300', 'G'],
  ['Tomato pulp', '400', 'G'],
  ['Onion', '1', 'COUNT'],
  ['Diced vegetables', '3', 'COUNT'],
  ['Salt', '8', 'G'],
  ['Pepper', '8', 'G'],
] as const;

async function addRecipe(page: Page, name: string, lines: readonly (readonly [string, string, keyof typeof unitLabels])[]) {
  await page.getByRole('link', { name: 'Add recipe' }).click();
  await page.getByLabel('Recipe name').fill(name);
  await page.getByRole('textbox', { name: 'Base portions' }).fill('12');
  for (const [index, [ingredient, quantity, unit]] of lines.entries()) {
    if (index > 0) await page.getByRole('button', { name: 'Add ingredient', exact: true }).click();
    await page.getByLabel('Ingredient', { exact: true }).nth(index).fill(ingredient);
    await page.getByLabel('Quantity', { exact: true }).nth(index).fill(quantity);
    await chooseOption(page.getByRole('combobox', { name: 'Unit', exact: true }).nth(index), unitLabels[unit]);
  }
}

test('save and reopen all bolognese quantities and ordered preparation steps', async ({ page }) => {
  await pairDevice(page);
  const name = process.env.SMOKE_RECIPE_NAME ?? `Spaghetti bolognese ${Date.now()}`;
  await addRecipe(page, name, bolognese);
  await page.getByRole('button', { name: 'Add ingredient', exact: true }).click();
  await page.getByRole('button', { name: 'Remove ingredient', exact: true }).last().click();

  for (const [index, step] of ['Sample preparation step one', 'Sample preparation step two'].entries()) {
    await page.getByRole('button', { name: 'Add preparation step' }).click();
    await page.getByLabel('Instruction').nth(index).fill(step);
  }
  await page.getByLabel('Quantity', { exact: true }).first().fill('0');
  await page.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByRole('status')).toHaveText('Enter a positive quantity for Pasta.');
  await expect(page.getByLabel('Recipe name')).toHaveValue(name);
  await expect(page.getByLabel('Instruction').nth(1)).toHaveValue('Sample preparation step two');
  await page.getByLabel('Quantity', { exact: true }).first().fill('800');
  await page.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();

  await page.getByRole('link', { name: 'Back to recipes' }).click();
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.locator('#recipe-yield')).toHaveText('12 portions');
  const rows = page.locator('#recipe-ingredients li');
  await expect(rows).toHaveCount(9);
  for (const [index, [ingredient, quantity, unit]] of bolognese.entries()) {
    await expect(rows.nth(index)).toContainText(ingredient);
    await expect(rows.nth(index).locator('span')).toHaveText(unit === 'COUNT' ? quantity : `${quantity} g`);
  }
  await expect(page.locator('#recipe-steps li')).toHaveText(['Sample preparation step one', 'Sample preparation step two']);
});

test('a phone-sized and desktop session share recipe edits and reject stale saves', async ({ browser, baseURL }) => {
  const phone = await browser.newPage({ baseURL, ...devices['Pixel 7'] });
  const desktop = await browser.newPage({ baseURL });
  await pairDevice(phone);
  await pairDevice(desktop);

  const name = `Shared recipe ${Date.now()}`;
  await addRecipe(phone, name, [['onion', ',5', 'COUNT']]);
  await expect(phone.getByRole('heading', { name: 'Add recipe' })).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await phone.evaluate(() => window.innerWidth),
  );
  const screenshot = process.env.SMOKE_SCREENSHOT;
  if (screenshot) await phone.screenshot({ path: screenshot, fullPage: true });
  await phone.getByRole('button', { name: 'Save recipe' }).click();
  await expect(phone.getByRole('heading', { name })).toBeVisible();
  await expect(phone.locator('#recipe-ingredients li')).toContainText('0.5');

  await desktop.reload();
  await desktop.getByRole('link', { name, exact: true }).click();
  await desktop.getByRole('link', { name: 'Edit recipe' }).click();
  await phone.getByRole('link', { name: 'Edit recipe' }).click();
  await expect(phone.getByRole('textbox', { name: 'Base portions' })).toHaveValue('12');
  await desktop.getByRole('textbox', { name: 'Base portions' }).fill('10');
  await desktop.getByRole('button', { name: 'Save recipe' }).click();
  await expect(desktop.locator('#recipe-yield')).toHaveText('10 portions');

  await phone.getByRole('textbox', { name: 'Base portions' }).fill('8');
  await phone.getByRole('button', { name: 'Save recipe' }).click();
  await expect(phone.getByRole('status')).toContainText('changed on another device');
  await expect(phone.getByRole('textbox', { name: 'Base portions' })).toHaveValue('8');
  await phone.getByRole('button', { name: 'Reload latest recipe' }).click();
  await expect(phone.getByRole('textbox', { name: 'Base portions' })).toHaveValue('10');
  await phone.getByRole('link', { name: 'Cancel' }).click();
  await phone.reload();
  await expect(phone.locator('#recipe-yield')).toHaveText('10 portions');

  const ingredientCatalog = await desktop.request.get('/api/ingredients');
  expect((await ingredientCatalog.json() as string[]).filter((entry) => entry.toLowerCase() === 'onion')).toHaveLength(1);
});

test('saved bolognese survives a restart', {
  annotation: { type: 'scenario', description: 'Run after the main suite creates a recipe and both services restart.' },
}, async ({ page }) => {
  test.skip(!process.env.SMOKE_RESTART_CHECK, 'Run explicitly after the service restart.');
  await pairDevice(page);
  const recipeName = process.env.SMOKE_RECIPE_NAME;
  if (!recipeName) throw new Error('Set SMOKE_RECIPE_NAME to the name saved before the restart.');
  await page.getByRole('link', { name: recipeName, exact: true }).click();
  await expect(page.locator('#recipe-yield')).toHaveText('12 portions');
  await expect(page.locator('#recipe-ingredients li').first()).toContainText('Pasta');
  await expect(page.locator('#recipe-ingredients li').first().locator('span')).toHaveText('800 g');
});
