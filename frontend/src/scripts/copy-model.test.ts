import { expect, test } from 'vitest';
import { copySlots, mealCount, toCopyRequest, type CopyableMeal, type CopyPreview } from './copy-model';
import type { MealAssignment } from './planner-model';

const meal: CopyableMeal = {
  id: 1, version: 3, date: '2031-06-09', slot: 'DINNER', recipeId: 4, recipeName: 'Soup', diners: [{ id: 1, name: 'Alex' }],
  portionOverride: null, portions: 1, batch: { id: 7, version: 5, cookDate: '2031-06-08', fixedYield: null },
};
const single = { ...meal, id: 2, version: 1, date: '2031-06-15', slot: 'LUNCH', recipeName: 'Salad', batch: null } as const;
const impossible = { ...meal, id: 3, recipeId: null, recipeName: 'Old stew' };
const preview: CopyPreview = { from: '2031-06-02', to: '2031-06-09', meals: [single, meal, impossible] };

const planned: MealAssignment = {
  id: 20, date: '2031-06-09', slot: 'DINNER', recipeId: 9, batchId: null, cookDate: null, beforeCookDate: false,
  recipeName: 'Pasta', diners: [], portionOverride: null, portions: 1, version: 1,
};

test('meals appear by day and slot, beside the meals that the same slot already has', () => {
  const slots = copySlots(preview, [
    planned, { ...planned, id: 21, recipeName: 'Rice' }, { ...planned, id: 22, slot: 'LUNCH' }, { ...planned, id: 23, date: '2031-06-15' },
  ]);
  expect(slots).toEqual([
    { label: 'Monday, Jun 9 · Dinner', meals: [meal, impossible], planned: ['Pasta', 'Rice'] },
    { label: 'Sunday, Jun 15 · Lunch', meals: [single], planned: [] },
  ]);
  expect(copySlots({ ...preview, meals: [] }, [planned])).toEqual([]);
});

test('the request has the versions of the preview, without the meals that are left out or impossible to copy', () => {
  expect(toCopyRequest(preview, [])).toEqual({
    from: '2031-06-02', to: '2031-06-09',
    meals: [{ id: 2, version: 1, batchVersion: null }, { id: 1, version: 3, batchVersion: 5 }],
  });
  expect(toCopyRequest(preview, [2]).meals).toEqual([{ id: 1, version: 3, batchVersion: 5 }]);
  expect(toCopyRequest(preview, [1, 2]).meals).toEqual([]);
});

test('a number of meals reads as text', () => {
  expect(mealCount(1)).toBe('1 meal');
  expect(mealCount(3)).toBe('3 meals');
});
