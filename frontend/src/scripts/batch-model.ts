import type { IngredientLine } from './recipe-model';
import type { MealAssignment } from './planner-model';

export interface Batch {
  id: number;
  name: string;
  recipeId: number | null;
  cookDate: string;
  fixedYield: number | null;
  cookedYield: number | null;
  version: number;
  meals: MealAssignment[];
  portions: { yield: number; allocated: number; unassigned: number; shortage: number };
  preparedPortions: number | null;
  snapshot: { name: string; basePortions: number; ingredients: IngredientLine[] } | null;
}

export interface CookingWeek {
  weekStart: string;
  today: string;
  batches: Batch[];
}

export function cookingRoute(date: string, id?: number) {
  return `cooking/${date}${id === undefined ? '' : `/${id}`}`;
}

/** Opens the form that marks a batch cooked, and saves nothing. */
export function markCookedRoute(date: string, id: number) {
  return `${cookingRoute(date, id)}/mark-cooked`;
}

export function batchChoices(batches: Batch[], recipeId: number, currentBatchId?: number | null) {
  return batches.filter((batch) => (batch.recipeId !== null && batch.recipeId === recipeId) ||
    (batch.cookedYield !== null && (batch.portions.unassigned > 0 || batch.id === currentBatchId)));
}

export function portionLabel(count: number) {
  return `${count} ${count === 1 ? 'portion' : 'portions'}`;
}

export function batchWarning(batch: Batch) {
  return batch.portions.shortage > 0 ? `Short by ${portionLabel(batch.portions.shortage)}` : '';
}

/** Nothing is left to cook, assign, or eat. `today` is the date of the household. */
export function isFinished(batch: Batch, today: string) {
  return batch.cookedYield !== null && batch.portions.unassigned === 0 && batch.meals.every((meal) => meal.date < today);
}

/** What needs attention on a planned meal. The week does not say whether a batch is short, so join it by batch. */
export function mealWarnings(meal: MealAssignment, batches: Batch[]) {
  const batch = batches.find((candidate) => candidate.id === meal.batchId);
  return [
    meal.beforeCookDate ? 'Meal is before the cook date' : '',
    batch ? batchWarning(batch) : '',
  ].filter(Boolean);
}
