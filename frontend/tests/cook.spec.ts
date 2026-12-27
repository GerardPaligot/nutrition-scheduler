import { expect, test, type Locator, type Page } from '@playwright/test';
import { household, pairDevice } from './fixtures';

const steps = ['Boil 5 l of water.\nAdd salt.', 'Cook the pasta.', 'Serve hot.'];

/** Plans a batch from a meal. The recipe is for 12 portions. */
async function planBatch(page: Page, origin: string, date: string, { recipeSteps = steps, portions = 6 } = {}) {
  await expect(page.getByRole('heading', { name: household })).toBeVisible();
  const { csrfToken } = await (await page.request.get('/api/session')).json();
  const headers = { Origin: origin, 'X-CSRF-Token': csrfToken };
  const tag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  async function write(method: 'POST' | 'PUT' | 'DELETE', path: string, data?: object) {
    const response = await page.request.fetch(`/api${path}`, { method, headers, data });
    expect(response.ok(), path).toBe(true);
    return response.status() === 204 ? undefined : response.json();
  }
  const name = `Guided pasta ${tag}`;
  const recipe = await write('POST', '/recipes', {
    name, basePortions: 12, steps: recipeSteps,
    ingredients: [{ name: 'Pasta', quantity: '800', unit: 'G' }, { name: 'Onion', quantity: '1', unit: 'COUNT' }],
  });
  const member = await write('POST', '/members', { name: `Guided diner ${tag}`, role: 'ADULT' });
  const meal = await write('POST', '/planner/meals', {
    date, slot: 'DINNER', recipeId: recipe.id, dinerIds: [member.id], portionOverride: portions, newCookDate: date,
  });
  const id: number = meal.batchId;
  const batch = async () => (await page.request.get(`/api/batches/${id}`)).json();
  return { write, name, recipe, meal, id, batch, card: page.locator('.batch-card').filter({ hasText: name }) };
}

/** Replaces the wake lock of the browser. `window.wakeLocks` lists the locks that the page received. A `late` one waits for `window.grantLock`. */
async function fakeWakeLock(page: Page, support: 'granted' | 'late' | 'refused' | 'missing') {
  await page.addInitScript((support) => {
    const locks: EventTarget[] = [];
    const request = async () => {
      if (support === 'refused') throw new DOMException('Refused', 'NotAllowedError');
      if (support === 'late') await new Promise((resolve) => Object.assign(window, { grantLock: resolve }));
      const lock = Object.assign(new EventTarget(), {
        released: false,
        async release() {
          if (lock.released) return;
          lock.released = true;
          lock.dispatchEvent(new Event('release'));
        },
      });
      locks.push(lock);
      return lock;
    };
    Object.assign(window, { wakeLocks: locks });
    Object.defineProperty(navigator, 'wakeLock', { value: support === 'missing' ? undefined : { request } });
  }, support);
}

type FakeLock = { released: boolean; release(): Promise<void> };
const heldLocks = (page: Page) => page.evaluate(() =>
  (window as unknown as { wakeLocks: FakeLock[] }).wakeLocks.map((lock) => !lock.released));

const step = (page: Page, number: number) => page.getByRole('listitem').filter({ has: page.getByRole('checkbox', { name: `Step ${number}`, exact: true }) });
const wakeNote = (page: Page) => page.getByText('The screen may turn off while you cook.');

async function expectCurrent(page: Page, number: number, count = steps.length) {
  await expect(page.getByText(`Step ${number} of ${count}`, { exact: true })).toBeVisible();
  await expect(step(page, number)).toHaveAttribute('aria-current', 'step');
  await expect(page.locator('[aria-current=step]')).toHaveCount(1);
}

test('a parent follows a planned batch, and the progress stays on the device only', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { name, recipe, id, batch, card } = await planBatch(page, baseURL!, '2032-05-03');
  const before = await batch();
  const writes: string[] = [];
  page.on('request', (request) => { if (request.method() !== 'GET') writes.push(request.url()); });

  await page.goto(`/#cooking/2032-05-03/${id}`);
  await card.getByRole('link', { name: 'Start cooking' }).click();
  await expect(page).toHaveURL(new RegExp(`#cook/${id}$`));
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await expect(page.getByText('6 portions', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Cooking', exact: true })).toHaveAttribute('aria-current', 'page');
  const pasta = page.getByRole('checkbox', { name: '400 g Pasta' });
  await expect(page.getByRole('checkbox', { name: '0.5 Onion' })).not.toBeChecked();
  await expect(page.getByText('Amounts written inside the steps are for 12 portions.')).toBeVisible();

  await expectCurrent(page, 1);
  await expect(page.getByRole('button', { name: 'Previous step' })).toBeDisabled();
  await page.getByRole('button', { name: 'Next step' }).click();
  await page.getByRole('button', { name: 'Next step' }).click();
  await expectCurrent(page, 3);
  await page.getByRole('button', { name: 'Previous step' }).click();
  await expectCurrent(page, 2);
  const first = page.getByRole('checkbox', { name: 'Step 1' });
  await expect(first).not.toBeChecked();
  await first.check();
  await pasta.check();
  await expectCurrent(page, 2);

  await page.reload();
  await expectCurrent(page, 2);
  await expect(first).toBeChecked();
  await expect(pasta).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Step 2' })).not.toBeChecked();
  await pasta.uncheck();
  await page.reload();
  await expect(first).toBeChecked();
  await expect(pasta).not.toBeChecked();

  expect(writes).toEqual([]);
  expect(await batch()).toEqual(before);
  expect(await (await page.request.get(`/api/recipes/${recipe.id}`)).json()).toEqual(recipe);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Cooking schedule' })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Start cooking' })).toBeVisible();
});

test('the last step leads to the form that marks the batch cooked and saves nothing', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, id, batch, card } = await planBatch(page, baseURL!, '2026-05-04');
  await page.goto(`/#cook/${id}`);
  // A step can be ticked in any order, and the bar still leads through the others.
  await page.getByRole('checkbox', { name: 'Step 3' }).check();
  await expect(page.getByRole('button', { name: 'Mark cooked' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Step 3' }).uncheck();
  await page.getByRole('button', { name: 'Next step' }).click();
  await page.getByRole('button', { name: 'Next step' }).click();
  await page.getByRole('button', { name: 'Finish last step' }).click();
  await expect(page.getByRole('checkbox', { name: 'Step 3' })).toBeChecked();
  // The cook date can change after the guide has loaded.
  await write('PUT', `/batches/${id}`, { cookDate: '2026-05-12', fixedYield: null, version: (await batch()).version });
  await page.getByRole('button', { name: 'Mark cooked' }).click();

  await expect(page).toHaveURL(new RegExp(`#cooking/2026-05-12/${id}/mark-cooked$`));
  await expect(card.getByRole('textbox', { name: 'Cooked yield' })).toHaveValue('6');
  await expect(card.locator('summary').filter({ hasText: 'Mark cooked' })).toBeFocused();
  await expect(card.getByRole('button', { name: 'Save cooked batch' })).toBeInViewport();
  expect((await batch()).cookedYield).toBeNull();
  await page.goBack();
  await expectCurrent(page, 3);
  await page.getByRole('button', { name: 'Mark cooked' }).click();
  await card.getByRole('button', { name: 'Save cooked batch' }).click();
  await expect(card).toContainText('Cooked yield: 6 portions');
  await expect(card.getByRole('link', { name: 'Start cooking' })).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole('alert')).toContainText('This batch has already been cooked.');
  await expect(page.getByRole('button', { name: 'Mark cooked' })).toHaveCount(0);
});

test('a recipe without steps shows its ingredients and leads to the same form', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { id, card } = await planBatch(page, baseURL!, '2032-05-10', { recipeSteps: [] });
  await page.goto(`/#cook/${id}`);
  await expect(page.getByText('This recipe has no preparation steps.')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: '400 g Pasta' })).toBeVisible();
  await expect(page.getByRole('button', { name: /step/ })).toHaveCount(0);
  await expect(page.getByText(/Amounts written inside the steps/)).toHaveCount(0);
  await page.getByRole('link', { name: 'Mark cooked' }).click();
  await expect(card.getByRole('button', { name: 'Save cooked batch' })).toBeVisible();
});

test('a batch without portions cannot be started', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, meal, id, card } = await planBatch(page, baseURL!, '2032-05-17');
  await write('DELETE', `/planner/meals/${meal.id}?version=${meal.version}`);
  await page.goto(`/#cooking/2032-05-17/${id}`);
  await expect(card).toContainText('Planned yield: 0 portions');
  await expect(card.getByRole('link', { name: 'Start cooking' })).toHaveCount(0);
  await page.goto(`/#cook/${id}`);
  await expect(page.getByRole('alert')).toContainText('Assign meals or set a fixed yield before cooking this batch.');
});

test('an edited recipe starts again, and a changed batch clears only the ingredients', async ({ page, baseURL }) => {
  await pairDevice(page);
  const { write, recipe, id, batch } = await planBatch(page, baseURL!, '2032-05-24');
  await page.goto(`/#cook/${id}`);
  await page.getByRole('checkbox', { name: '400 g Pasta' }).check();
  await page.getByRole('checkbox', { name: 'Step 1' }).check();
  await page.getByRole('button', { name: 'Next step' }).click();
  await write('PUT', `/batches/${id}`, { cookDate: '2032-05-24', fixedYield: 9, version: (await batch()).version });
  await page.reload();
  await expect(page.getByRole('checkbox', { name: '600 g Pasta' })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Step 1' })).toBeChecked();
  await expectCurrent(page, 2);

  await write('PUT', `/recipes/${recipe.id}`, {
    name: recipe.name, basePortions: 12, ingredients: recipe.ingredients, steps: ['Chop.', ...steps], version: recipe.version,
  });
  await page.reload();
  await expectCurrent(page, 1, 4);
  await expect(page.getByRole('checkbox', { name: 'Step 1' })).not.toBeChecked();
});

for (const support of ['missing', 'refused'] as const) {
  test(`the page says that the screen may turn off when the wake lock is ${support}`, async ({ page, baseURL }) => {
    await fakeWakeLock(page, support);
    await pairDevice(page);
    const { id } = await planBatch(page, baseURL!, support === 'missing' ? '2032-05-31' : '2032-06-07');
    await page.goto(`/#cook/${id}`);
    await expect(wakeNote(page)).toBeVisible();
    await page.getByRole('button', { name: 'Next step' }).click();
    await expectCurrent(page, 2);
  });
}

test('the screen stays on while the page is visible, and until the parent leaves it', async ({ page, baseURL }) => {
  await fakeWakeLock(page, 'granted');
  await pairDevice(page);
  const { id } = await planBatch(page, baseURL!, '2032-06-14');
  await page.goto(`/#cook/${id}`);
  await expect.poll(() => heldLocks(page)).toEqual([true]);

  async function show(state: 'hidden' | 'visible') {
    await page.evaluate((state) => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    }, state);
  }
  const releaseLast = () => page.evaluate(() => (window as unknown as { wakeLocks: FakeLock[] }).wakeLocks.at(-1)!.release());
  await show('hidden');
  await releaseLast();
  await expect(wakeNote(page)).toHaveCount(0);
  await show('visible');
  await expect.poll(() => heldLocks(page)).toEqual([false, true]);
  await expect(wakeNote(page)).toHaveCount(0);

  // The system can take the lock from a visible page, for example when the battery is low.
  await releaseLast();
  await expect(wakeNote(page)).toBeVisible();
  await show('hidden');
  await show('visible');
  await expect.poll(() => heldLocks(page)).toEqual([false, false, true]);
  await expect(wakeNote(page)).toHaveCount(0);
  await page.getByRole('link', { name: 'Back to cooking schedule' }).click();
  await expect.poll(() => heldLocks(page)).toEqual([false, false, false]);
});

test('a wake lock that arrives after the parent has left is released', async ({ page, baseURL }) => {
  await fakeWakeLock(page, 'late');
  await pairDevice(page);
  const { id } = await planBatch(page, baseURL!, '2032-06-28');
  await page.goto(`/#cook/${id}`);
  await page.waitForFunction(() => 'grantLock' in window);
  await page.getByRole('link', { name: 'Back to cooking schedule' }).click();
  await expect(page.getByRole('heading', { name: 'Cooking schedule' })).toBeVisible();
  await page.evaluate(() => (window as unknown as { grantLock(): void }).grantLock());
  await expect.poll(() => heldLocks(page)).toEqual([false]);
});

test('two tabs of the same batch keep the ticks of each other', async ({ page, context, baseURL }) => {
  await pairDevice(page);
  const { id } = await planBatch(page, baseURL!, '2032-07-26');
  await page.goto(`/#cook/${id}`);
  const other = await context.newPage();
  await other.goto(`/#cook/${id}`);
  await expect(other.getByRole('checkbox', { name: 'Step 2' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Step 1' }).check();
  await expect(other.getByRole('checkbox', { name: 'Step 1' })).toBeChecked();
  await other.getByRole('checkbox', { name: 'Step 2' }).check();
  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'Step 1' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Step 2' })).toBeChecked();
});

test('progress works while the browser blocks its storage', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked', 'SecurityError'); } });
  });
  await pairDevice(page);
  const { id } = await planBatch(page, baseURL!, '2032-06-21');
  await page.goto(`/#cook/${id}`);
  await page.getByRole('checkbox', { name: 'Step 1' }).check();
  await page.getByRole('button', { name: 'Next step' }).click();
  await expectCurrent(page, 2);
  await expect(page.getByRole('checkbox', { name: 'Step 1' })).toBeChecked();
});

async function tabTo(page: Page, control: Locator) {
  for (let presses = 0; presses < 100; presses++) {
    if (await control.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(control).toBeFocused();
}

/** The bar must not cover the control. */
async function expectAbove(control: Locator, bar: Locator) {
  const box = (await control.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(56);
  expect(box.y + box.height).toBeLessThanOrEqual((await bar.boundingBox())!.y);
}

test('the keyboard alone follows the recipe to the form', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 820, height: 600 });
  await pairDevice(page);
  const { id, card } = await planBatch(page, baseURL!, '2032-07-05', { recipeSteps: steps.map((text) => `${text}\n`.repeat(4)) });
  await page.goto(`/#cook/${id}`);
  await tabTo(page, page.getByRole('checkbox', { name: '400 g Pasta' }));
  await page.keyboard.press('Space');
  await expect(page.getByRole('checkbox', { name: '400 g Pasta' })).toBeChecked();
  for (const number of [1, 2, 3]) {
    const tick = page.getByRole('checkbox', { name: `Step ${number}` });
    await tabTo(page, tick);
    await expectAbove(tick, page.getByRole('button', { name: 'Next step' }));
  }
  await tabTo(page, page.getByRole('button', { name: 'Next step' }));
  await page.keyboard.press('Enter');
  await expectCurrent(page, 2);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Finish last step' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Mark cooked' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(card.locator('summary').filter({ hasText: 'Mark cooked' })).toBeFocused();
});

for (const [orientation, viewport, date] of [
  ['portrait', { width: 360, height: 740 }, '2032-07-12'], ['landscape', { width: 740, height: 360 }, '2032-07-19'],
] as const) {
  test(`a phone in ${orientation} keeps the large controls and the current step in view`, async ({ browser, baseURL }) => {
    const page = await browser.newPage({ baseURL, viewport, isMobile: true, hasTouch: true });
    await pairDevice(page);
    const { id } = await planBatch(page, baseURL!, date, { recipeSteps: [...steps, 'Whisk'.repeat(30)] });
    await page.goto(`/#cook/${id}`);
    const navigation = page.getByRole('navigation', { name: 'Household navigation' });
    const next = page.getByRole('button', { name: 'Next step' });
    await expect(next).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    for (const number of [2, 3]) {
      await next.tap();
      await expectCurrent(page, number, 4);
      const tick = page.getByRole('checkbox', { name: `Step ${number}` });
      await expectAbove(tick, page.getByText(`Step ${number} of 4`));
      for (const control of [next, page.getByRole('button', { name: 'Previous step' })]) {
        const box = (await control.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(56);
        expect(box.y + box.height).toBeLessThanOrEqual((await navigation.boundingBox())!.y);
      }
    }
    expect(await step(page, 3).getByText('Serve hot.').evaluate((text) => parseFloat(getComputedStyle(text).fontSize))).toBeGreaterThanOrEqual(28);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

    // The reload returns to the step, not only to its number.
    await page.reload();
    await expectCurrent(page, 3, 4);
    await expectAbove(page.getByRole('checkbox', { name: 'Step 3' }), page.getByText('Step 3 of 4'));
    const screenshot = process.env.SMOKE_COOK_SCREENSHOT;
    if (screenshot && orientation === 'portrait') await page.screenshot({ path: screenshot, scale: 'css' });
    await page.close();
  });
}
