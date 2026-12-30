import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiSession, chooseOption, managerPage, pairDevice, phoneScreen, returnToPage } from './fixtures';

// All the tests share one household, and its order applies to every list, so it would break the tests that run at the same time.
test.skip(!process.env.SMOKE_ORDER_CHECK, 'Run explicitly after the other tests.');

type Write = Awaited<ReturnType<typeof apiSession>>['write'];
interface Week { start: string; end: string }

const readList = async (page: Page, { start, end }: Week) =>
  (await page.request.get(`/api/shopping?start=${start}&end=${end}`)).json();

test.afterEach(async ({ browser, baseURL }) => {
  const page = await managerPage(browser);
  await page.goto('/');
  const { write } = await apiSession(page, baseURL!);
  const { order } = await readList(page, { start: '2034-01-02', end: '2034-01-08' });
  await write('DELETE', `/shopping/order?version=${order.version}`);
  await page.context().close();
});

/** Each test has its own week. The items of an earlier run on the same database go first. */
async function openList(page: Page, write: Write, week: Week, items: Record<string, string | null>) {
  for (const { id, version } of (await readList(page, week)).items) await write('DELETE', `/shopping/items/${id}?version=${version}`);
  for (const [name, section] of Object.entries(items)) await write('POST', '/shopping/items', { ...week, name, amount: null, section });
  await page.goto(`/#shopping/${week.start}/${week.end}`);
  await expect(groupHeadings(page).first()).toBeVisible();
}

const produce = { Apples: null, Bananas: null, Carrots: null };
const threeGroups = { ...produce, Milk: null, Bread: null };
const defaultGroups = ['Fruit and vegetables', 'Dairy and eggs', 'Bakery'];

const listPanel = (page: Page) => page.getByRole('region', { name: 'Items to buy' });
const groupHeadings = (page: Page) => listPanel(page).getByRole('heading', { level: 3 });
const itemsOf = (page: Page, group: string) => listPanel(page).getByRole('region', { name: group, exact: true }).getByRole('listitem');
const orderButton = (page: Page) => page.getByRole('button', { name: 'Order', exact: true });
const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'Order the list' });
const rowsOf = (dialog: Locator) => dialog.getByRole('listitem');
const handle = (dialog: Locator, label: string) => rowsOf(dialog).filter({ hasText: label }).locator('[aria-hidden=true]').first();
const moveButton = (dialog: Locator, label: string, way: 'up' | 'down') => dialog.getByRole('button', { name: `Move ${label} ${way}`, exact: true });

async function openOrder(page: Page, group?: string) {
  await orderButton(page).click();
  const dialog = dialogOf(page);
  if (group) await chooseOption(dialog.getByRole('combobox', { name: 'What to order' }), group);
  return dialog;
}

async function middle(target: Locator) {
  const { x, y, width, height } = (await target.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
}

/** The place just above, or just below, the middle of a row. */
async function besideRow(dialog: Locator, label: string, side: 'above' | 'below') {
  const { x, y } = await middle(handle(dialog, label));
  return { x, y: y + (side === 'above' ? -8 : 8) };
}

/** A real touch: the browser itself decides whether it scrolls the page or moves the row. */
async function touchDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, end: 'touchEnd' | 'touchCancel' = 'touchEnd') {
  const session = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | typeof end, points: { x: number; y: number }[]) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await send('touchStart', [from]);
  for (let step = 1; step <= 5; step++) {
    await send('touchMove', [{ x: from.x + (to.x - from.x) * step / 5, y: from.y + (to.y - from.y) * step / 5 }]);
  }
  await send(end, []);
  await session.detach();
}

async function expectTallButtons(dialog: Locator) {
  const buttons = dialog.getByRole('button', { name: /^Move / });
  expect(await buttons.count()).toBeGreaterThan(0);
  for (const button of await buttons.all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
}

test('a group and an item move by touch on a phone, and another device shows the order', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ ...phoneScreen, baseURL });
  const page = await context.newPage();
  await pairDevice(page);
  const { write } = await apiSession(page, baseURL!);
  const week = { start: '2034-01-09', end: '2034-01-15' };
  await openList(page, write, week, threeGroups);
  await expect(groupHeadings(page)).toHaveText(defaultGroups);

  const dialog = await openOrder(page);
  await expect(rowsOf(dialog)).toHaveText(defaultGroups);
  await expectTallButtons(dialog);
  await touchDrag(page, await middle(handle(dialog, 'Bakery')), await besideRow(dialog, 'Fruit and vegetables', 'above'));
  const groups = ['Bakery', 'Fruit and vegetables', 'Dairy and eggs'];
  await expect(dialog.getByRole('status')).toHaveText('Bakery, position 1 of 3');
  await expect(rowsOf(dialog)).toHaveText(groups);

  // A swipe over the names, and a touch that the system cancels, move nothing.
  const { version } = (await readList(page, week)).order;
  await touchDrag(page, await middle(rowsOf(dialog).nth(2)), await middle(rowsOf(dialog).nth(0)));
  await touchDrag(page, await middle(handle(dialog, 'Dairy and eggs')), await besideRow(dialog, 'Bakery', 'above'), 'touchCancel');
  await expect(handle(dialog, 'Dairy and eggs')).toHaveCSS('opacity', '1');
  await expect(rowsOf(dialog)).toHaveText(groups);

  await chooseOption(dialog.getByRole('combobox', { name: 'What to order' }), 'Fruit and vegetables');
  await touchDrag(page, await middle(handle(dialog, 'Apples')), await besideRow(dialog, 'Bananas', 'below'));
  const items = ['Bananas', 'Apples', 'Carrots'];
  await expect(dialog.getByRole('status')).toHaveText('Apples, position 2 of 3');
  await expect(rowsOf(dialog)).toHaveText(items);
  expect((await readList(page, week)).order.version).toBe(version + 1);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(orderButton(page)).toBeFocused();

  await page.reload();
  await expect(groupHeadings(page)).toHaveText(groups);
  await expect(itemsOf(page, 'Fruit and vegetables')).toContainText(items);
  const partner = await managerPage(browser);
  await partner.goto(`/#shopping/${week.start}/${week.end}`);
  await expect(groupHeadings(partner)).toHaveText(groups);
  await expect(itemsOf(partner, 'Fruit and vegetables')).toContainText(items);
  await partner.context().close();
  await context.close();
});

test('a group and an item move with the keyboard only', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write } = await apiSession(page, baseURL!);
  const week = { start: '2034-01-16', end: '2034-01-22' };
  await openList(page, write, week, threeGroups);
  await orderButton(page).focus();
  await page.keyboard.press('Enter');
  const dialog = dialogOf(page);
  const status = dialog.getByRole('status');
  await expect(dialog).toBeVisible();

  await moveButton(dialog, 'Bakery', 'up').focus();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('Bakery, position 2 of 3');
  await expect(moveButton(dialog, 'Bakery', 'up')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(status).toHaveText('Bakery, position 1 of 3');
  // The button of the first row is disabled, and still keeps the focus.
  await expect(moveButton(dialog, 'Bakery', 'up')).toBeFocused();
  await expect(moveButton(dialog, 'Bakery', 'up')).toBeDisabled();
  await expect(rowsOf(dialog)).toHaveText(['Bakery', 'Fruit and vegetables', 'Dairy and eggs']);
  await page.keyboard.press('Tab');
  await expect(moveButton(dialog, 'Bakery', 'down')).toBeFocused();

  const choice = dialog.getByRole('combobox', { name: 'What to order' });
  await choice.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.type('Fruit');
  await page.keyboard.press('Enter');
  await expect(choice).toHaveText('Fruit and vegetables');
  await expect(status).toHaveText('');
  await moveButton(dialog, 'Apples', 'down').focus();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('Apples, position 2 of 3');
  await expect(moveButton(dialog, 'Apples', 'down')).toBeFocused();
  await expect(rowsOf(dialog)).toHaveText(['Bananas', 'Apples', 'Carrots']);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(orderButton(page)).toBeFocused();
  await expect(itemsOf(page, 'Fruit and vegetables')).toContainText(['Bananas', 'Apples', 'Carrots']);
});

test('a row moves with the mouse, and nothing moves in the normal list', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write } = await apiSession(page, baseURL!);
  const week = { start: '2034-01-23', end: '2034-01-29' };
  await openList(page, write, week, threeGroups);
  const from = await middle(itemsOf(page, 'Fruit and vegetables').first());
  const below = await middle(itemsOf(page, 'Fruit and vegetables').last());
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(below.x, below.y + 20, { steps: 5 });
  await page.mouse.up();
  const ticked = page.waitForResponse('**/tick');
  await page.getByRole('checkbox', { name: 'Apples' }).click();
  expect((await ticked).ok()).toBe(true);
  await expect(page.getByRole('checkbox', { name: 'Apples' })).toBeChecked();
  await expect(itemsOf(page, 'Fruit and vegetables')).toContainText(['Apples', 'Bananas', 'Carrots']);
  const { version } = (await readList(page, week)).order;

  const dialog = await openOrder(page, 'Fruit and vegetables');
  await expectTallButtons(dialog);
  const start = await middle(handle(dialog, 'Carrots'));
  const target = await besideRow(dialog, 'Apples', 'above');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 5 });
  await page.mouse.up();
  await expect(rowsOf(dialog)).toHaveText(['Carrots', 'Apples', 'Bananas']);
  await expect(dialog.getByRole('status')).toHaveText('Carrots, position 1 of 3');
  // Dropped where it was.
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 5 });
  await page.mouse.move(start.x, start.y + 5, { steps: 5 });
  await page.mouse.up();
  await expect(rowsOf(dialog)).toHaveText(['Carrots', 'Apples', 'Bananas']);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(itemsOf(page, 'Fruit and vegetables')).toContainText(['Carrots', 'Apples', 'Bananas']);
  await expect(page.getByRole('checkbox', { name: 'Apples' })).toBeChecked();
  expect((await readList(page, week)).order.version).toBe(version + 1);
});

test('a drag scrolls a long list, and ends when the row leaves the list', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await pairDevice(page);
  const { write } = await apiSession(page, baseURL!);
  const week = { start: '2034-01-30', end: '2034-02-05' };
  const names = Array.from({ length: 15 }, (_, index) => `Apples ${String(index + 1).padStart(2, '0')}`);
  await openList(page, write, week, Object.fromEntries(names.map((name) => [name, null])));
  const dialog = await openOrder(page, 'Fruit and vegetables');
  await expect(rowsOf(dialog)).toHaveCount(15);
  const start = await middle(handle(dialog, names[0]));
  const area = (await dialog.getByRole('list').locator('..').boundingBox())!;
  // A press without a movement neither scrolls nor moves the last row in view.
  const atEdge = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('li')?.textContent, { x: start.x, y: area.y + area.height - 10 });
  await page.mouse.move(start.x, area.y + area.height - 10);
  await page.mouse.down();
  await expect(handle(dialog, atEdge!)).toHaveCSS('opacity', '0.5');
  await page.waitForTimeout(300);
  await page.mouse.up();
  await expect(handle(dialog, atEdge!)).toHaveCSS('opacity', '1');
  await expect(rowsOf(dialog)).toHaveText(names);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x, area.y + area.height - 10, { steps: 5 });
  await expect(rowsOf(dialog).last()).toBeInViewport({ ratio: 1 });
  await page.mouse.up();
  await expect(dialog.getByRole('status')).toHaveText('Apples 01, position 15 of 15');
  await expect(rowsOf(dialog).last()).toHaveText(names[0]);

  const { items, order } = await readList(page, week);
  const removed = items.find(({ name }: { name: string }) => name === names[0]);
  const held = await middle(handle(dialog, names[0]));
  await page.mouse.move(held.x, held.y);
  await page.mouse.down();
  await page.mouse.move(held.x, held.y - 100, { steps: 5 });
  await write('DELETE', `/shopping/items/${removed.id}?version=${removed.version}`);
  await returnToPage(page);
  await expect(rowsOf(dialog)).toHaveCount(14);
  await page.mouse.up();
  await expect(rowsOf(dialog)).toHaveText(names.slice(1));
  expect((await readList(page, week)).order.version).toBe(order.version);
});

test('a move after another device changed the order is refused, and the list can be loaded again', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write } = await apiSession(page, baseURL!);
  const week = { start: '2034-02-06', end: '2034-02-12' };
  await openList(page, write, week, threeGroups);
  const dialog = await openOrder(page);
  const { order } = await readList(page, week);
  const theirs = ['Dairy and eggs', 'Fruit and vegetables', 'Bakery'];
  await write('PUT', '/shopping/order/groups', { version: order.version, moved: theirs[0], shown: theirs });

  await moveButton(dialog, 'Bakery', 'up').click();
  await expect(dialog.getByRole('alert')).toContainText('The order changed on another device. Reload the list.');
  await expect(rowsOf(dialog)).toHaveText(defaultGroups);
  await expect(dialog.getByRole('status')).toHaveText('');
  await expect(moveButton(dialog, 'Bakery', 'up')).toBeFocused();
  const reload = dialog.getByRole('button', { name: 'Reload list' });
  // A reload that fails keeps the message and offers another try.
  await page.route('**/api/shopping?*', (route) => route.abort());
  const failed = page.waitForEvent('requestfailed');
  await reload.click();
  await failed;
  await expect(page.getByText('This may be out of date.')).toBeAttached();
  await expect(dialog.getByRole('alert')).toContainText('The order changed on another device.');
  await expect(reload).toBeVisible();
  await page.unrouteAll({ behavior: 'wait' });
  await reload.click();
  await expect(rowsOf(dialog)).toHaveText(theirs);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('combobox', { name: 'What to order' })).toBeFocused();
  await moveButton(dialog, 'Bakery', 'up').click();
  await expect(rowsOf(dialog)).toHaveText(['Dairy and eggs', 'Bakery', 'Fruit and vegetables']);
  await expect(dialog.getByRole('status')).toHaveText('Bakery, position 2 of 3');
});

test('a move that cannot be saved shows a message and the last saved order', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write } = await apiSession(page, baseURL!);
  const week = { start: '2034-02-13', end: '2034-02-19' };
  await openList(page, write, week, threeGroups);
  const dialog = await openOrder(page);
  let release = () => {};
  await page.route('**/api/shopping/order/groups', async (route) => {
    await new Promise<void>((resolve) => { release = resolve; });
    await route.abort();
  });
  const down = moveButton(dialog, 'Fruit and vegetables', 'down');
  await down.click();
  // The new order shows during the request, which refuses another move.
  await expect(rowsOf(dialog)).toHaveText(['Dairy and eggs', 'Fruit and vegetables', 'Bakery']);
  await expect(down).toBeDisabled();
  await expect(down).toBeFocused();
  const choice = dialog.getByRole('combobox', { name: 'What to order' });
  await choice.click();
  await page.getByRole('option', { name: 'Bakery', exact: true }).click();
  await expect(choice).toHaveText('Groups');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog.getByRole('alert')).toHaveText('The server is unavailable. Try again.');
  await expect(rowsOf(dialog)).toHaveText(defaultGroups);
  await expect(down).toBeEnabled();
  await expect(down).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Reload list' })).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
  await moveButton(dialog, 'Bakery', 'up').click();
  await expect(dialog.getByRole('status')).toHaveText('Bakery, position 2 of 3');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('a change that is saved while the list cannot be reloaded shows as saved', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write } = await apiSession(page, baseURL!);
  const week = { start: '2034-03-13', end: '2034-03-19' };
  await openList(page, write, week, threeGroups);
  let dialog = await openOrder(page);
  const message = 'The order is saved, but the list could not be reloaded.';
  const reload = dialog.getByRole('button', { name: 'Reload list' });
  const moved = ['Fruit and vegetables', 'Bakery', 'Dairy and eggs'];
  await page.route('**/api/shopping?*', (route) => route.abort());
  await moveButton(dialog, 'Bakery', 'up').click();
  await expect(dialog.getByRole('alert')).toHaveText(message);
  await expect(dialog.getByRole('status')).toHaveText('Bakery, position 2 of 3');
  await expect(rowsOf(dialog)).toHaveText(moved);
  await expect(moveButton(dialog, 'Bakery', 'up')).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Default order' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
  dialog = await openOrder(page);
  await expect(dialog.getByRole('alert')).toHaveText(message);
  await expect(rowsOf(dialog)).toHaveText(moved);

  await page.unrouteAll({ behavior: 'wait' });
  await reload.click();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(rowsOf(dialog)).toHaveText(moved);
  await moveButton(dialog, 'Bakery', 'up').click();
  await expect(dialog.getByRole('status')).toHaveText('Bakery, position 1 of 3');

  await page.route('**/api/shopping?*', (route) => route.abort());
  await dialog.getByRole('button', { name: 'Default order' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Default order' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(message);
  await page.unrouteAll({ behavior: 'wait' });
  // A refresh of the page is enough too.
  await returnToPage(page);
  await expect(rowsOf(dialog)).toHaveText(defaultGroups);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('an item with another section is last in its new group until a parent moves it', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write } = await apiSession(page, baseURL!);
  const week = { start: '2034-02-20', end: '2034-02-26' };
  await openList(page, write, week, { ...produce, 'Almond cake': 'Bakery' });
  await page.getByRole('button', { name: 'Edit Almond cake' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit item' });
  await editor.getByLabel('Section').fill('Fruit and vegetables');
  await editor.getByRole('button', { name: 'Save item' }).click();
  await expect(editor).toBeHidden();
  const last = ['Apples', 'Bananas', 'Carrots', 'Almond cake'];
  await expect(itemsOf(page, 'Fruit and vegetables')).toContainText(last);
  await page.reload();
  await expect(itemsOf(page, 'Fruit and vegetables')).toContainText(last);
  const dialog = await openOrder(page, 'Fruit and vegetables');
  await moveButton(dialog, 'Almond cake', 'up').click();
  await expect(rowsOf(dialog)).toHaveText(['Apples', 'Bananas', 'Almond cake', 'Carrots']);
  await expect(dialog.getByRole('status')).toHaveText('Almond cake, position 3 of 4');
});

test('the default order returns only after a confirmation', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write } = await apiSession(page, baseURL!);
  await page.goto('/#shopping/2034-03-06/2034-03-12');
  await expect(page.getByText('No ingredients required for this date range.')).toBeVisible();
  await expect(orderButton(page)).toHaveCount(0);

  const week = { start: '2034-02-27', end: '2034-03-05' };
  await openList(page, write, week, threeGroups);
  const dialog = await openOrder(page);
  await moveButton(dialog, 'Bakery', 'up').click();
  await expect(dialog.getByRole('status')).toHaveText('Bakery, position 2 of 3');
  const moved = ['Fruit and vegetables', 'Bakery', 'Dairy and eggs'];
  const question = page.getByRole('alertdialog', { name: 'Return to the default order?' });
  await dialog.getByRole('button', { name: 'Default order' }).click();
  await expect(question).toContainText('in all lists, for the whole household');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toBeHidden();
  await expect(rowsOf(dialog)).toHaveText(moved);
  expect((await readList(page, week)).sections.slice(0, 2)).toEqual(moved.slice(0, 2));

  await dialog.getByRole('button', { name: 'Default order' }).click();
  await question.getByRole('button', { name: 'Default order' }).click();
  await expect(rowsOf(dialog)).toHaveText(defaultGroups);
  await expect(dialog.getByRole('status')).toHaveText('The list is in the default order.');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(groupHeadings(page)).toHaveText(defaultGroups);
});
