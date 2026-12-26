import { expect, test } from 'vitest';
import { shoppingEndpoint, shoppingRangeProblem, shoppingRoute } from './shopping-model';

test('a range across New Year stays the same when reopened', () => {
  const range = { start: '2026-12-28', end: '2027-01-03' };
  expect(shoppingRangeProblem(range)).toBe('');
  expect(shoppingEndpoint(shoppingRoute(range))).toBe('/shopping?start=2026-12-28&end=2027-01-03');
  expect(shoppingEndpoint('shopping')).toBe('/shopping');
});

test('one date is valid and incomplete or reversed dates show an error', () => {
  expect(shoppingRangeProblem({ start: '2026-11-30', end: '2026-11-30' })).toBe('');
  expect(shoppingRangeProblem({ start: '2026-11-30', end: '' })).toContain('start and end date');
  expect(shoppingRangeProblem({ start: '2026-12-01', end: '2026-11-30' })).toContain('on or after');
});
