import type { IngredientLine } from './recipe-model';
import type { MealAssignment, MealForm } from './planner-model';

export interface Batch {
  id: number;
  name: string;
  recipeId: number | null;
  /** The recipe that a cooked batch came from. */
  sourceRecipeId: number | null;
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

/**
 * The batch that a meal uses until the parent chooses one: a cooked one first, then the latest cook date.
 * `saved` is the meal before the edit, whose portions are free again in its own batch.
 */
export function matchingBatch(
  batches: Batch[], { recipe, date, portions }: Pick<MealForm, 'recipe' | 'date'> & { portions: number | null },
  saved?: Pick<MealAssignment, 'batchId' | 'portions'>,
): Batch | undefined {
  const needed = Math.max(portions ?? 1, 1);
  const hasRoom = ({ id, cookedYield, fixedYield, portions: { yield: total, allocated } }: Batch) =>
    (cookedYield === null && fixedYield === null) || total - allocated + (saved?.batchId === id ? saved.portions : 0) >= needed;
  return batches
    .filter((batch) => String(batch.recipeId ?? batch.sourceRecipeId) === recipe && batch.cookDate <= date && hasRoom(batch))
    .sort((a, b) => Number(b.cookedYield !== null) - Number(a.cookedYield !== null)
      || b.cookDate.localeCompare(a.cookDate) || b.id - a.id)[0];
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
