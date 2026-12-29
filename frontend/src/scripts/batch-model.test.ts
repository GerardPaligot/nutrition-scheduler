import { expect, test } from 'vitest';
import { batchChoices, batchWarning, cookingRoute, isFinished, mealWarnings, type Batch } from './batch-model';
import type { MealAssignment } from './planner-model';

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
