import { expect, test } from 'vitest';
import { formatQuantity, recipeOptions, toRecipeDraft } from './recipe-model';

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
  expect(formatQuantity({ quantity: '3', unit: 'COUNT' })).toBe('3');
  expect(formatQuantity({ quantity: '800', unit: 'G' })).toBe('800 g');
});

test('recipe choices are in alphabetical order with accents, and the loaded recipes keep their order', () => {
  const recipes = [{ id: 1, name: 'Farfalle' }, { id: 2, name: 'Éclairs' }, { id: 3, name: 'Dal' }];
  expect(recipeOptions(recipes)).toEqual([
    { value: '3', label: 'Dal' }, { value: '2', label: 'Éclairs' }, { value: '1', label: 'Farfalle' },
  ]);
  expect(recipes.map((recipe) => recipe.id)).toEqual([1, 2, 3]);
});
