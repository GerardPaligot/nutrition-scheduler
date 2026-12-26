import { afterEach, expect, test, vi } from 'vitest';
import { api } from './api';

afterEach(() => vi.unstubAllGlobals());

test('writes from a paired device send JSON and its request token', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ id: 42 }));
  vi.stubGlobal('fetch', fetch);

  await expect(api('/members', 'POST', { name: 'Lou' }, 'request-token')).resolves.toEqual({ id: 42 });
  const [url, options] = fetch.mock.calls[0];
  expect(url).toBe('/api/members');
  expect(options.method).toBe('POST');
  expect(options.headers.get('X-CSRF-Token')).toBe('request-token');
  expect(JSON.parse(options.body)).toEqual({ name: 'Lou' });
});

test('no-content responses and validation errors reach the interface', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ message: 'Pair this device to continue.' }, { status: 401 }));
  vi.stubGlobal('fetch', fetch);

  await expect(api('/devices/1', 'DELETE')).resolves.toBeUndefined();
  await expect(api('/session')).rejects.toMatchObject({
    status: 401, message: 'Pair this device to continue.',
  });
});
