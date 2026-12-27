import { expect, test } from 'vitest';
import { addDays, cookingWeeks, dayLabel, groupDinerIds, mealProblem, mondayOf, plannedPortions, toMealRequest, weekDates, type MealAssignment, type MealForm } from './planner-model';

test('the seven calendar dates cross a year boundary without skipping Sunday', () => {
  expect(weekDates('2026-12-28')).toEqual([
    '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
  ]);
  expect(addDays('2026-12-28', 7)).toBe('2027-01-04');
});

test('calendar shifts and labels use civil dates across a clock change', () => {
  expect(addDays('2027-03-28', 1)).toBe('2027-03-29');
  expect(dayLabel('2027-03-28')).toBe('Sunday, Mar 28');
});

test('group shortcuts select individual diners and the default uses one portion each', () => {
  const members = [
    { id: 1, role: 'ADULT' }, { id: 2, role: 'ADULT' }, { id: 3, role: 'CHILD' }, { id: 4, role: 'CHILD' },
  ] as const;
  expect(groupDinerIds('parents', [...members])).toEqual([1, 2]);
  expect(groupDinerIds('kids', [...members])).toEqual([3, 4]);
  expect(plannedPortions(groupDinerIds('everyone', [...members]), null)).toBe(4);
  expect(plannedPortions([3], null)).toBe(1);
  expect(plannedPortions([1, 3], 6)).toBe(6);
});

test('any day finds the Monday of its week, and text that is not a date finds none', () => {
  expect(mondayOf('2027-01-03')).toBe('2026-12-28');
  expect(mondayOf('2026-12-28')).toBe('2026-12-28');
  expect(mondayOf('2026-02-30')).toBeUndefined();
  expect(mondayOf('soon')).toBeUndefined();
});

test('meals need the weeks in which their batches are cooked, each one once', () => {
  const meal: MealAssignment = {
    id: 1, date: '2030-01-14', slot: 'LUNCH', recipeId: null, batchId: 5, cookDate: '2030-01-13', beforeCookDate: false,
    recipeName: 'Soup', diners: [], portionOverride: null, portions: 1, version: 1,
  };
  const single = { ...meal, recipeId: 4, batchId: null, cookDate: null };
  expect(cookingWeeks([meal, { ...meal, batchId: 6, cookDate: '2030-01-07' }, { ...meal, batchId: 7, cookDate: '2030-01-14' }, single]))
    .toEqual(['2030-01-07', '2030-01-14']);
  expect(cookingWeeks([single])).toEqual([]);
});

const form: MealForm = {
  date: '2030-01-07', slot: 'DINNER', recipe: '4', batch: 'none', cookDate: '2030-01-06',
  dinerIds: [1, 3], customPortions: false, portions: 9, version: 2,
};

test('a meal needs a recipe, a diner, and whole portions', () => {
  expect(mealProblem(form, false)).toBe('');
  expect(mealProblem({ ...form, recipe: null }, false)).toBe('Choose a recipe.');
  expect(mealProblem({ ...form, recipe: null }, true)).toBe('');
  expect(mealProblem({ ...form, dinerIds: [] }, false)).toBe('Select at least one diner.');
  for (const portions of [null, 0, 2.5]) {
    expect(mealProblem({ ...form, customPortions: true, portions }, false)).toBe('Enter a positive whole number of portions.');
  }
});

test('a saved meal refers to either a recipe or a batch', () => {
  expect(toMealRequest(form)).toEqual({
    date: '2030-01-07', slot: 'DINNER', recipeId: 4, batchId: null, newCookDate: null, dinerIds: [1, 3], portionOverride: null, version: 2,
  });
  expect(toMealRequest({ ...form, batch: 'new' })).toMatchObject({ recipeId: 4, batchId: null, newCookDate: '2030-01-06' });
  expect(toMealRequest({ ...form, batch: '12', customPortions: true })).toMatchObject({
    recipeId: null, batchId: 12, newCookDate: null, portionOverride: 9,
  });
});
