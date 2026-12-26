import { expect, test } from 'vitest';
import { batchChoices, batchWarning, cookingRoute, type Batch } from './batch-model';

const planned = (id: number, recipeId: number): Batch => ({
  id, recipeId, name: 'Bolognese', cookDate: '2030-01-07', fixedYield: null, cookedYield: null, version: 1, meals: [],
  portions: { yield: 0, allocated: 0, unassigned: 0, shortage: 0 }, preparedPortions: null, snapshot: null,
});

test('planned batches are offered for the chosen recipe and have a week-specific route', () => {
  const batches = [planned(3, 1), planned(4, 2)];
  expect(batchChoices(batches, 1).map(b => b.id)).toEqual([3]);
  expect(cookingRoute('2030-01-07', 3)).toBe('cooking/2030-01-07/3');
});

test('the batch warning reports a shortage without showing a negative remainder', () => {
  const batch = planned(3, 1);
  expect(batchWarning(batch)).toBe('');
  expect(batchWarning({ ...batch, portions: { yield: 5, allocated: 6, unassigned: 0, shortage: 1 } }))
    .toBe('Short by 1 portion');
});

test('cooked batches with spare portions can be selected independently of the library', () => {
  const cooked = { ...planned(5, 1), recipeId: null, cookedYield: 6, portions: { yield: 6, allocated: 5, unassigned: 1, shortage: 0 } };
  const full = { ...cooked, id: 6, portions: { yield: 6, allocated: 6, unassigned: 0, shortage: 0 } };
  expect(batchChoices([cooked, full], 0).map(b => b.id)).toEqual([5]);
  expect(batchChoices([cooked, full], 0, 6).map(b => b.id)).toEqual([5, 6]);
});
