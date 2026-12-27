import { expect, test } from 'vitest';
import { formatQuantity, importedLines, needsCorrection, toRecipeDraft } from './recipe-model';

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

test('an imported line that is not clear keeps its text and waits for a quantity', () => {
  const lines = importedLines({
    name: 'Pasta', basePortions: null, steps: [],
    ingredients: [
      { text: '800 g of pasta', line: { name: 'pasta', quantity: '800', unit: 'G' } },
      { text: 'salt', line: null },
    ],
  });

  expect(lines).toEqual([
    { name: 'pasta', quantity: '800', unit: 'G' },
    { name: 'salt', quantity: '', unit: 'COUNT', source: 'salt' },
  ]);
  expect(lines.map(needsCorrection)).toEqual([false, true]);
  expect(needsCorrection({ ...lines[1], quantity: '8' })).toBe(false);
});

test('an empty line that the user added is not an imported line to correct', () => {
  expect(needsCorrection({ name: '', quantity: '', unit: 'COUNT' })).toBe(false);
});
