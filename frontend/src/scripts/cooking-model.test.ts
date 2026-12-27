import { expect, test } from 'vitest';
import { readProgress, storeProgress, toggle } from './cooking-model';

const guide = {
  batchVersion: 2, recipeVersion: 3, portions: 6, steps: ['Boil', 'Mix', 'Serve'],
  ingredients: [{ name: 'Pasta', quantity: '400', unit: 'G' as const }, { name: 'Onion', quantity: '0.5', unit: 'COUNT' as const }],
};
const fresh = { current: 0, steps: [], ingredients: [] };
const progress = { current: 2, steps: [0, 1], ingredients: [1] };

test('progress returns to the same recipe and batch', () => {
  expect(readProgress(storeProgress(guide, progress), guide)).toEqual(progress);
  expect(readProgress(null, guide)).toEqual(fresh);
});

test('the stored progress holds no household data', () => {
  expect(JSON.parse(storeProgress(guide, progress))).toEqual({ batchVersion: 2, recipeVersion: 3, ...progress });
});

test('an edited recipe starts again', () => {
  expect(readProgress(storeProgress(guide, progress), { ...guide, recipeVersion: 4 })).toEqual(fresh);
});

test('a changed batch keeps the steps and clears the measured ingredients', () => {
  expect(readProgress(storeProgress(guide, progress), { ...guide, batchVersion: 3 })).toEqual({ ...progress, ingredients: [] });
});

test.each(['', '{', 'null', '7', '[]', '"text"'])('unreadable progress %j starts again', (stored) => {
  expect(readProgress(stored, guide)).toEqual(fresh);
});

test('wrong types and positions outside the recipe are dropped', () => {
  const stored = (values: object) => JSON.stringify({ batchVersion: 2, recipeVersion: 3, ...values });
  expect(readProgress(stored({ current: 3, steps: [-1, 0, 0, 1.5, '1', null, 3], ingredients: { 0: 1 } }), guide))
    .toEqual({ current: 0, steps: [0], ingredients: [] });
  expect(readProgress(stored({ current: '1' }), guide)).toEqual(fresh);
});

test('a tick is added and removed', () => {
  expect(toggle([0], 2)).toEqual([0, 2]);
  expect(toggle([0, 2], 0)).toEqual([2]);
});
