import { expect, test } from '@playwright/test';
import { firstUser, household, password, secondUser, signIn } from './fixtures';

test('private sign-in isolates browser sessions and exposes the shared household', async ({ browser, request, baseURL }) => {
  const anonymous = await request.get('/api/session');
  expect(anonymous.status()).toBe(401);
  expect(anonymous.headers()['cache-control']).toBe('no-store');

  const foreignLogin = await request.post('/api/session', {
    headers: { Origin: 'https://other.example' },
    data: { username: firstUser, password },
  });
  expect(foreignLogin.status()).toBe(403);

  const first = await browser.newPage({ baseURL });
  const second = await browser.newPage({ baseURL });
  await signIn(first, firstUser, 'incorrect-password');
  await expect(first.getByRole('status')).toHaveText('Incorrect username or password.');
  await signIn(first, firstUser);
  await signIn(second, secondUser);
  await expect(first.getByRole('heading', { name: household })).toBeVisible();
  await expect(second.getByRole('heading', { name: household })).toBeVisible();

  const unprotectedLogout = await first.request.delete('/api/session', { headers: { Origin: baseURL! } });
  expect(unprotectedLogout.status()).toBe(403);
  await first.getByRole('button', { name: 'Sign out' }).click();
  await expect(first.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect((await first.request.get('/api/session')).status()).toBe(401);
  await second.reload();
  await expect(second.getByRole('heading', { name: household })).toBeVisible();
});
