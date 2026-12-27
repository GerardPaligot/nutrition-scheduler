import { expect, test, type Page } from '@playwright/test';
import { chooseOption, pairDevice } from './fixtures';

// ops/smoke.compose.yaml serves backend/src/test/resources/pages under this name.
const site = 'http://recipes.example';

async function openImport(page: Page) {
  await pairDevice(page);
  await page.getByRole('link', { name: 'Import from a link' }).click();
  await expect(page.getByRole('heading', { name: 'Import a recipe' })).toBeVisible();
}

async function importPage(page: Page, path: string) {
  await page.getByLabel('Recipe link').fill(site + path);
  await page.getByRole('button', { name: 'Find recipe' }).click();
}

async function expectIngredients(page: Page, lines: readonly (readonly [name: string, quantity: string, unit: string])[]) {
  const names = page.getByLabel('Ingredient', { exact: true });
  await expect(names).toHaveCount(lines.length);
  for (const [index, [name, quantity, unit]] of lines.entries()) {
    await expect(names.nth(index)).toHaveValue(name);
    await expect(page.getByLabel('Quantity', { exact: true }).nth(index)).toHaveValue(quantity);
    await expect(page.getByRole('combobox', { name: 'Unit', exact: true }).nth(index)).toHaveText(unit);
  }
}

async function expectNoHorizontalScrolling(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
}

test('a parent imports a recipe, corrects the unclear lines, and saves it', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });
  await openImport(page);
  await expect(page.getByRole('navigation').locator('[aria-current=page]')).toHaveText('Recipes');
  const title = await page.title();
  await importPage(page, '/french.html');

  const name = page.getByLabel('Recipe name');
  await expect(name).toHaveValue('Pâtes à la crème & aux oignons');
  await expect(page.getByLabel('Base portions')).toHaveValue('4');
  const spoons = "2 cuillères à soupe d'huile d'olive";
  await expectIngredients(page, [
    ['pâtes', '800', 'g'], ['crème fraîche', '250', 'ml'], ['oignon', '0.5', 'Count'], [spoons, '', 'Count'], ['sel', '', 'Count'],
  ]);
  const steps = page.getByLabel('Instruction');
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(0)).toHaveValue('Cuire les pâtes.');
  await expect(steps.nth(1)).toHaveValue('Ajouter la crème.');

  // The page tries to inject markup and a script. The text stays text.
  await expect(steps.nth(2)).toHaveValue('Servir <b>chaud</b>.');
  await expect(page.locator('main img, main b, main script')).toHaveCount(0);
  expect(await page.title()).toBe(title);

  // Only the unclear lines have a flag, and each one shows its original text.
  await expect(page.getByText('Nothing is saved yet.')).toBeVisible();
  await expect(page.getByText('2 ingredients need correction.')).toBeVisible();
  await expect(page.getByText('Needs correction', { exact: true })).toHaveCount(2);
  const quantities = page.getByLabel('Quantity', { exact: true });
  await expect(quantities.nth(2)).not.toHaveAccessibleDescription(/./);
  await expect(quantities.nth(3)).toHaveAccessibleDescription(`Original text: ${spoons} Needs correction`);
  await expect(quantities.nth(4)).toHaveAccessibleDescription('Original text: sel Needs correction');

  const saved = `Imported pasta ${Date.now()}`;
  await name.fill(saved);
  const library = async () => (await (await page.request.get('/api/recipes')).json() as { name: string }[]).map((recipe) => recipe.name);
  const save = page.getByRole('button', { name: 'Save recipe' });
  await save.click();
  await expect(quantities.nth(3)).toBeFocused();
  await page.getByLabel('Ingredient', { exact: true }).nth(3).fill("huile d'olive");
  await quantities.nth(3).fill('30');
  await chooseOption(page.getByRole('combobox', { name: 'Unit', exact: true }).nth(3), 'ml');
  await expect(page.getByText('1 ingredient needs correction.')).toBeVisible();
  await expect(page.getByText(`Original text: ${spoons}`)).toBeVisible();
  await save.click();
  await expect(quantities.nth(4)).toBeFocused();
  await expect(page.getByLabel('Recipe name')).toHaveValue(saved);
  const names = await library();
  expect(names).not.toContain(saved);
  expect(names).not.toContain('Pâtes à la crème & aux oignons');

  await quantities.nth(4).fill('8');
  await chooseOption(page.getByRole('combobox', { name: 'Unit', exact: true }).nth(4), 'g');
  await expect(page.getByText(/need(s)? correction/i)).toHaveCount(0);
  await save.click();

  await expect(page.getByRole('heading', { name: saved })).toBeVisible();
  expect(await library()).toContain(saved);
  await expect(page.locator('#recipe-yield')).toHaveText('4 portions');
  await expect(page.locator('#recipe-ingredients li')).toHaveText([
    '800 gpâtes', '250 mlcrème fraîche', '0.5oignon', "30 mlhuile d'olive", '8 gsel',
  ]);
  await expect(page.locator('#recipe-steps li')).toHaveText(['Cuire les pâtes.', 'Ajouter la crème.', 'Servir <b>chaud</b>.']);
  await expect(page.locator('#recipe-steps b, #recipe-steps img')).toHaveCount(0);
  expect(await page.title()).toBe(title);
  expect(dialogs).toEqual([]);
});

test('a page without a clear number of portions leaves the portions empty', async ({ page }) => {
  await openImport(page);
  await importPage(page, '/english.html');
  await expect(page.getByLabel('Recipe name')).toHaveValue('Onion cookies');
  await expect(page.getByLabel('Base portions')).toHaveValue('');
  await expectIngredients(page, [
    ['flour', '250', 'g'], ['onion', '0.5', 'Count'], ['2 tablespoons of oil', '', 'Count'], ['salt', '', 'Count'], ['milk', '0.333333', 'l'],
  ]);
  const steps = page.getByLabel('Instruction');
  await expect(steps).toHaveCount(3);
  for (const [index, step] of ['Chop the onion.', 'Mix everything.', 'Bake for 12 minutes.'].entries()) {
    await expect(steps.nth(index)).toHaveValue(step);
  }
});

test('a page that cannot be imported explains why and leaves the link and the manual form available', async ({ page }) => {
  await openImport(page);
  for (const [path, message] of [
    ['/no-recipe.html', 'This page has no recipe data to import.'],
    ['/forbidden', 'The website did not send this page (error 403).'],
    ['/internal', 'Only public web pages can be imported.'],
  ]) {
    await importPage(page, path);
    await expect(page.getByRole('status')).toHaveText(message);
    await expect(page.getByLabel('Recipe link')).toHaveValue(site + path);
  }

  await page.getByRole('link', { name: 'Enter it by hand' }).click();
  await expect(page.getByRole('heading', { name: 'Add recipe' })).toBeVisible();
  const name = `Typed after a failed import ${Date.now()}`;
  await page.getByLabel('Recipe name').fill(name);
  await page.getByLabel('Base portions').fill('2');
  await page.getByLabel('Ingredient', { exact: true }).fill('Rice');
  await page.getByLabel('Quantity', { exact: true }).fill('150');
  await page.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
});

test('a phone imports a recipe without horizontal scrolling', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  await pairDevice(page);
  await expect(page.getByRole('link', { name: 'Import from a link' })).toBeVisible();
  await expectNoHorizontalScrolling(page);
  await page.getByRole('link', { name: 'Import from a link' }).tap();
  await expect(page.getByLabel('Recipe link')).toBeVisible();
  await expectNoHorizontalScrolling(page);
  await importPage(page, '/french.html');
  await expect(page.getByText('Needs correction', { exact: true })).toHaveCount(2);
  await expectNoHorizontalScrolling(page);
  const screenshot = process.env.SMOKE_IMPORT_SCREENSHOT;
  if (screenshot) await page.screenshot({ path: screenshot, fullPage: true });
});
