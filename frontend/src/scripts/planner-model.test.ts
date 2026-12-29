import { expect, test } from 'vitest';
import {
  addDays, automaticBatch, automaticPortions, chosenRecipe, cookingWeeks, dayLabel, editedPortions, groupDinerIds, mealProblem, shownPortions,
  toMealRequest, weekDates, weekStartOf, type MealAssignment, type MealForm,
} from './planner-model';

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

test('group shortcuts select individual diners', () => {
  const members = [
    { id: 1, role: 'ADULT' }, { id: 2, role: 'ADULT' }, { id: 3, role: 'CHILD' }, { id: 4, role: 'CHILD' },
  ] as const;
  expect(groupDinerIds('parents', [...members])).toEqual([1, 2]);
  expect(groupDinerIds('kids', [...members])).toEqual([3, 4]);
  expect(groupDinerIds('everyone', [...members])).toEqual([1, 2, 3, 4]);
});

test('any date finds the start of its week for all seven first days, across a year boundary', () => {
  for (const start of weekDates('2026-12-28')) {
    // Any other week of the household gives the same weekday, earlier or later.
    for (const known of [start, addDays(start, -70), addDays(start, 364)]) {
      for (const date of weekDates(start)) expect(weekStartOf(date, known)).toBe(start);
      expect(weekStartOf(addDays(start, -1), known)).toBe(addDays(start, -7));
      expect(weekStartOf(addDays(start, 7), known)).toBe(addDays(start, 7));
    }
  }
});

test('text that is not a date is in no week', () => {
  for (const text of ['2026-02-30', '2026-2-03', 'soon', '']) expect(weekStartOf(text, '2026-12-28')).toBeUndefined();
});

test('meals need the weeks in which their batches are cooked, each one once', () => {
  const meal: MealAssignment = {
    id: 1, date: '2030-01-14', slot: 'LUNCH', recipeId: null, batchId: 5, cookDate: '2030-01-13', beforeCookDate: false,
    recipeName: 'Soup', diners: [], portionOverride: null, portions: 1, version: 1,
  };
  const single = { ...meal, recipeId: 4, batchId: null, cookDate: null };
  const meals = [meal, { ...meal, batchId: 6, cookDate: '2030-01-07' }, { ...meal, batchId: 7, cookDate: '2030-01-14' }, single];
  expect(cookingWeeks({ weekStart: '2030-01-14', meals })).toEqual(['2030-01-07', '2030-01-14']);
  // With a Sunday start, Sunday 13 January is in the week of the 14th.
  expect(cookingWeeks({ weekStart: '2030-01-13', meals })).toEqual(['2030-01-13', '2030-01-06']);
  expect(cookingWeeks({ weekStart: '2030-01-14', meals: [single] })).toEqual([]);
});

const form: MealForm = {
  date: '2030-01-07', slot: 'DINNER', recipe: '4', batch: 'none', cookDate: '2030-01-06',
  dinerIds: [1, 3], portions: automaticPortions, version: 2,
};

/** Changes the total of a meal, as the meal dialog does. */
const edit = (meal: MealForm, count: number | null): MealForm => ({ ...meal, portions: editedPortions(meal.dinerIds, count) });

test('the total follows the diners, and is empty without a diner', () => {
  expect(shownPortions({ ...form, dinerIds: [] })).toBeNull();
  expect(shownPortions({ ...form, dinerIds: [1] })).toBe(1);
  expect(shownPortions({ ...form, dinerIds: [1, 3, 4] })).toBe(3);
});

test('an edited total stays when the diners change, also when their number becomes equal to it', () => {
  const edited = edit(form, 3);
  for (const dinerIds of [[1, 3], [1, 3, 4], [1, 3, 4, 5], []]) expect(shownPortions({ ...edited, dinerIds })).toBe(3);
  expect(toMealRequest({ ...edited, dinerIds: [1, 3, 4] }).portionOverride).toBe(3);
});

test('a total set back to the number of diners follows them again', () => {
  const restored = edit(edit(form, 3), 2);
  expect(shownPortions({ ...restored, dinerIds: [1, 3, 4] })).toBe(3);
  expect(toMealRequest(restored).portionOverride).toBeNull();
});

test('a cleared total stays empty and is refused', () => {
  const cleared = edit(form, null);
  expect(shownPortions({ ...cleared, dinerIds: [1] })).toBeNull();
  expect(mealProblem(cleared, false)).toBe('Enter a positive whole number of portions.');
});

test('a meal needs a recipe, a diner, and whole portions', () => {
  expect(mealProblem(form, false)).toBe('');
  expect(mealProblem({ ...form, recipe: null }, false)).toBe('Choose a recipe.');
  expect(mealProblem({ ...form, recipe: null }, true)).toBe('');
  expect(mealProblem({ ...form, dinerIds: [] }, false)).toBe('Select at least one diner.');
  for (const portions of [null, 0, 2.5]) {
    expect(mealProblem({ ...form, portions }, false)).toBe('Enter a positive whole number of portions.');
  }
});

test('another recipe selects a batch again, and the same recipe keeps the choice of the parent', () => {
  for (const batch of ['none', 'new', '12', automaticBatch]) {
    expect({ ...form, batch, ...chosenRecipe({ ...form, batch }, '5') }).toMatchObject({ recipe: '5', batch: automaticBatch });
    expect({ ...form, batch, ...chosenRecipe({ ...form, batch }, '4') }).toEqual({ ...form, batch });
  }
});

test('a batch option that the parent chose before the first recipe of a new meal stays', () => {
  for (const batch of ['none', 'new', automaticBatch]) {
    const empty = { ...form, recipe: null, batch, version: undefined };
    expect({ ...empty, ...chosenRecipe(empty, '4') }).toEqual({ ...form, batch, version: undefined });
  }
});

test('any recipe is another one for a saved meal whose cooked batch matches no recipe', () => {
  expect(chosenRecipe({ ...form, recipe: null, batch: 'none' }, '4')).toEqual({ recipe: '4', batch: automaticBatch });
});

test('a saved meal refers to either a recipe or a batch', () => {
  expect(toMealRequest(form)).toEqual({
    date: '2030-01-07', slot: 'DINNER', recipeId: 4, batchId: null, newCookDate: null, dinerIds: [1, 3], portionOverride: null, version: 2,
  });
  expect(toMealRequest({ ...form, batch: 'new' })).toMatchObject({ recipeId: 4, batchId: null, newCookDate: '2030-01-06' });
  expect(toMealRequest({ ...form, batch: '12', portions: 9 })).toMatchObject({
    recipeId: null, batchId: 12, newCookDate: null, portionOverride: 9,
  });
});
