import type { Page } from '@playwright/test';

export const firstUser = process.env.SMOKE_USER_ONE ?? 'parent-one';
export const secondUser = process.env.SMOKE_USER_TWO ?? 'parent-two';
export const household = process.env.SMOKE_HOUSEHOLD ?? 'Smoke household';
export const password = process.env.SMOKE_PASSWORD ?? 'disposable-smoke-password';

export async function signIn(page: Page, username: string, secret = password) {
  await page.goto('/');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(secret);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
