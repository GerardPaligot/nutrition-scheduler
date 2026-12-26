import { expect, test } from 'vitest';
import { formatQuantity, toRecipeDraft } from './recipe-model';

test('saving a recipe preserves decimals, steps, units, and its edit version', () => {
  const recipe = toRecipeDraft(' Bolognese ', '12', [
    { name: ' Onion ', quantity: ',5', unit: 'COUNT' },
    { name: 'Pasta', quantity: '800', unit: 'G' },
  ], [' Step one ', 'Step two'], 3);

  expect(recipe).toEqual({
    name: 'Bolognese', basePortions: 12, version: 3,
    ingredients: [
      { name: 'Onion', quantity: '0.5', unit: 'COUNT' },
      { name: 'Pasta', quantity: '800', unit: 'G' },
    ],
    steps: ['Step one', 'Step two'],
  });
});

test('counts display without a suffix and measured quantities show their unit', () => {
  expect(formatQuantity({ name: 'Diced vegetables', quantity: '3', unit: 'COUNT' })).toBe('3');
  expect(formatQuantity({ name: 'Pasta', quantity: '800', unit: 'G' })).toBe('800 g');
});
