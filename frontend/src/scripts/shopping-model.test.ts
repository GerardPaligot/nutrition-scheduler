import { expect, test } from 'vitest';
import { atHomeForm, lineLabel, shoppingEndpoint, shoppingRangeProblem, shoppingRoute, unitOptions, type ShoppingLine } from './shopping-model';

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

const pasta: ShoppingLine = {
  ingredientId: 1, name: 'Pasta', family: 'MASS', version: 2,
  required: { quantity: '1', unit: 'KG' }, atHome: { quantity: '300', unit: 'G' }, toBuy: { quantity: '700', unit: 'G' },
};

test('the form shows the saved entry, or an empty quantity in the unit of the line', () => {
  expect(atHomeForm(pasta)).toEqual({ quantity: '300', unit: 'G', version: 2 });
  expect(atHomeForm({ ...pasta, atHome: null, version: 0 })).toEqual({ quantity: '', unit: 'KG', version: 0 });
});

test('a line offers only the units of its own measurement', () => {
  expect(unitOptions('MASS').map(({ label }) => label)).toEqual(['g', 'kg']);
  expect(unitOptions('VOLUME').map(({ label }) => label)).toEqual(['ml', 'l']);
  expect(unitOptions('COUNT')).toHaveLength(1);
});

test('a count and a weight of the same ingredient have different names', () => {
  expect(lineLabel(pasta)).toBe('Pasta, 1 kg required');
  expect(lineLabel({ ...pasta, family: 'COUNT', required: { quantity: '2', unit: 'COUNT' } })).toBe('Pasta, 2 required');
});
