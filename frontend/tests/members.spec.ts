import { expect, test } from '@playwright/test';
import { chooseOption, pairDevice } from './fixtures';

test('both parents see edits to adult and child diners', async ({ browser, baseURL }) => {
  const first = await browser.newPage({ baseURL });
  const second = await browser.newPage({ baseURL });
  await pairDevice(first);
  await pairDevice(second);
  await first.getByRole('link', { name: 'Household' }).click();
  await second.getByRole('link', { name: 'Household' }).click();
  const suffix = Date.now();
  const adult = `Alex ${suffix}`;
  const child = `Lou ${suffix}`;

  await first.getByLabel('Name', { exact: true }).fill(adult);
  await first.getByRole('button', { name: 'Add member' }).click();
  await expect(first.getByRole('button', { name: `Edit ${adult}` })).toBeVisible();
  await first.getByLabel('Name', { exact: true }).fill(child);
  await chooseOption(first.getByRole('combobox', { name: 'Role' }), 'Child');
  await first.getByRole('button', { name: 'Add member' }).click();
  await expect(first.getByRole('button', { name: `Edit ${child}` })).toBeVisible();

  await second.reload();
  await expect(second.getByRole('listitem').filter({ hasText: adult })).toContainText('Adult');
  await expect(second.getByRole('listitem').filter({ hasText: child })).toContainText('Child');
  await second.getByRole('button', { name: `Edit ${child}` }).click();
  await second.getByLabel('Name', { exact: true }).fill(`${child} updated`);
  await second.getByRole('button', { name: 'Save member' }).click();
  await expect(second.getByRole('button', { name: `Edit ${child} updated` })).toBeVisible();

  await first.reload();
  await expect(first.getByRole('button', { name: `Edit ${child} updated` })).toBeVisible();
});
