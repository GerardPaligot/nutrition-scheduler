import { expect, test } from 'vitest';
import { batchChoices, batchWarning, cookingRoute, isFinished, matchingBatch, mealWarnings, type Batch } from './batch-model';
import type { MealAssignment } from './planner-model';

const planned = (id: number, recipeId: number): Batch => ({
  id, recipeId, sourceRecipeId: null, name: 'Bolognese', cookDate: '2030-01-07', fixedYield: null, cookedYield: null, version: 1, meals: [],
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

const cookedFrom = (id: number, sourceRecipeId: number, cookedYield: number, allocated = 0): Batch => ({
  ...planned(id, sourceRecipeId), recipeId: null, sourceRecipeId, cookedYield,
  portions: { yield: cookedYield, allocated, unassigned: Math.max(cookedYield - allocated, 0), shortage: Math.max(allocated - cookedYield, 0) },
});
const fixed = (id: number, size: number, allocated: number): Batch =>
  ({ ...cookedFrom(id, 1, size, allocated), recipeId: 1, sourceRecipeId: null, cookedYield: null, fixedYield: size });
const wanted = { recipe: '1', date: '2030-01-09', portions: 2 };

test('a meal uses a cooked batch of its recipe first, then the latest cook date, then the newest batch', () => {
  const on = (cookDate: string, batch: Batch) => ({ ...batch, cookDate });
  const cooked = [on('2030-01-02', cookedFrom(3, 1, 4)), on('2030-01-05', cookedFrom(2, 1, 4)), on('2030-01-05', cookedFrom(4, 1, 4))];
  const plans = [on('2030-01-06', planned(5, 1)), on('2030-01-08', planned(6, 1)), on('2030-01-07', planned(7, 1))];
  expect(matchingBatch([...plans, ...cooked], wanted)?.id).toBe(4);
  expect(matchingBatch(plans, wanted)?.id).toBe(6);
  expect(matchingBatch([...plans, ...cooked], { ...wanted, recipe: '2' })).toBeUndefined();
  expect(matchingBatch([{ ...cookedFrom(3, 1, 4), sourceRecipeId: null }], wanted)).toBeUndefined();
  expect(matchingBatch(plans, { ...wanted, recipe: null })).toBeUndefined();
});

test('a meal uses only a batch that is cooked on or before its date', () => {
  for (const batch of [planned(3, 1), cookedFrom(3, 1, 4)]) {
    expect(matchingBatch([batch], { ...wanted, date: '2030-01-07' })?.id).toBe(3);
    expect(matchingBatch([batch], { ...wanted, date: '2030-01-06' })).toBeUndefined();
    expect(matchingBatch([batch], { ...wanted, date: '' })).toBeUndefined();
  }
});

test('a cooked batch or a fixed size needs enough portions left, and an automatic size always has room', () => {
  for (const batch of [cookedFrom(3, 1, 6, 4), fixed(3, 6, 4)]) {
    expect(matchingBatch([batch], wanted)?.id).toBe(3);
    expect(matchingBatch([batch], { ...wanted, portions: 3 })).toBeUndefined();
  }
  expect(matchingBatch([planned(5, 1), cookedFrom(3, 1, 6, 5)], wanted)?.id).toBe(5);
  expect(matchingBatch([planned(5, 1)], { ...wanted, portions: 50 })?.id).toBe(5);
});

test('an empty total needs one portion', () => {
  expect(matchingBatch([cookedFrom(3, 1, 6, 5)], { ...wanted, portions: null })?.id).toBe(3);
  for (const portions of [null, 0]) expect(matchingBatch([cookedFrom(3, 1, 6, 6)], { ...wanted, portions })).toBeUndefined();
});

test('an edited meal can use its own portions again, but not those that its batch is short of', () => {
  const saved = { batchId: 3, portions: 4 };
  expect(matchingBatch([fixed(3, 6, 6)], { ...wanted, portions: 4 }, saved)?.id).toBe(3);
  expect(matchingBatch([fixed(3, 6, 6)], { ...wanted, portions: 5 }, saved)).toBeUndefined();
  expect(matchingBatch([fixed(3, 6, 6)], wanted, { ...saved, batchId: 8 })).toBeUndefined();
  expect(matchingBatch([cookedFrom(3, 1, 5, 7)], wanted, saved)?.id).toBe(3);
  expect(matchingBatch([cookedFrom(3, 1, 5, 7)], { ...wanted, portions: 3 }, saved)).toBeUndefined();
});

test('a cooked batch is finished when nothing is left to assign and all its meals are past', () => {
  const today = '2030-01-08';
  const meal = (date: string): MealAssignment => ({
    id: 1, date, slot: 'DINNER', recipeId: null, batchId: 3, cookDate: '2030-01-07', beforeCookDate: false,
    recipeName: 'Bolognese', diners: [], portionOverride: 4, portions: 4, version: 1,
  });
  const full = { yield: 4, allocated: 4, unassigned: 0, shortage: 0 };
  const cooked = (dates: string[], portions = full): Batch =>
    ({ ...planned(3, 1), recipeId: null, cookedYield: portions.yield, meals: dates.map(meal), portions });
  expect(isFinished(cooked(['2030-01-06', '2030-01-07']), today)).toBe(true);
  expect(isFinished(cooked(['2030-01-07', today]), today)).toBe(false);
  expect(isFinished(cooked(['2030-01-07', '2030-01-09']), today)).toBe(false);
  expect(isFinished(cooked(['2030-01-07'], { yield: 5, allocated: 4, unassigned: 1, shortage: 0 }), today)).toBe(false);
  expect(isFinished(cooked([], { yield: 5, allocated: 0, unassigned: 5, shortage: 0 }), today)).toBe(false);
  expect(isFinished(cooked(['2030-01-07'], { yield: 3, allocated: 4, unassigned: 0, shortage: 1 }), today)).toBe(true);
  expect(isFinished({ ...planned(3, 1), meals: [meal('2030-01-07')], portions: full }, today)).toBe(false);
});

test('a planned meal shows the shortage of its own batch and an early date', () => {
  const short = { ...planned(3, 1), portions: { yield: 5, allocated: 7, unassigned: 0, shortage: 2 } };
  const meal: MealAssignment = {
    id: 1, date: '2030-01-06', slot: 'LUNCH', recipeId: null, batchId: 3, cookDate: '2030-01-07', beforeCookDate: true,
    recipeName: 'Bolognese', diners: [], portionOverride: 7, portions: 7, version: 1,
  };
  expect(mealWarnings(meal, [planned(4, 1), short])).toEqual(['Meal is before the cook date', 'Short by 2 portions']);
  expect(mealWarnings({ ...meal, batchId: 4, beforeCookDate: false }, [planned(4, 1), short])).toEqual([]);
  expect(mealWarnings({ ...meal, batchId: null, cookDate: null, beforeCookDate: false }, [short])).toEqual([]);
});
