export const mealSlots = [
  ['LUNCH', 'Lunch'],
  ['DINNER', 'Dinner'],
] as const;

export type MealSlot = typeof mealSlots[number][0];

export interface MealDiner { id: number; name: string }

export interface MealAssignment {
  id: number;
  date: string;
  slot: MealSlot;
  recipeId: number | null;
  batchId: number | null;
  cookDate: string | null;
  beforeCookDate: boolean;
  recipeName: string;
  diners: MealDiner[];
  portionOverride: number | null;
  portions: number;
  version: number;
}

export interface PlannedWeek {
  weekStart: string;
  today: string;
  meals: MealAssignment[];
}

const weekdayFormat = new Intl.DateTimeFormat('en', {
  weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC',
});

const rangeFormat = new Intl.DateTimeFormat('en', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});

function civilDate(value: string) {
  return new Date(`${value}T00:00:00Z`);
}

export function addDays(value: string, days: number) {
  const date = civilDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().split('T')[0];
}

/** The first day of the week that contains a date, or undefined when the text is not a date. */
export function mondayOf(value: string) {
  const date = civilDate(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(date.getTime()) || addDays(value, 0) !== value) return undefined;
  return addDays(value, -((date.getUTCDay() + 6) % 7));
}

export function weekDates(start: string) {
  return Array.from({ length: 7 }, (_, day) => addDays(start, day));
}

export function dayLabel(date: string) {
  return weekdayFormat.format(civilDate(date));
}

export function weekLabel(start: string) {
  return rangeFormat.formatRange(civilDate(start), civilDate(addDays(start, 6)));
}

export function weekRoute(date: string) {
  return `planner/${date}`;
}

/** The weeks in which the batches of these meals are cooked. */
export function cookingWeeks(meals: MealAssignment[]) {
  const weeks = meals.flatMap((meal) => meal.batchId !== null && meal.cookDate !== null ? mondayOf(meal.cookDate) ?? [] : []);
  return [...new Set(weeks)];
}

export type DinerGroup = 'everyone' | 'parents' | 'kids';

export function groupDinerIds(group: DinerGroup, members: { id: number; role: 'ADULT' | 'CHILD' }[]) {
  const role = group === 'parents' ? 'ADULT' : 'CHILD';
  return members.filter((member) => group === 'everyone' || member.role === role).map((member) => member.id);
}

export function plannedPortions(dinerIds: Iterable<number>, override: number | null) {
  return override ?? new Set(dinerIds).size;
}

export const maximumPortions = 2147483647;

export function validPortions(count: number | null): count is number {
  return count !== null && Number.isInteger(count) && count >= 1 && count <= maximumPortions;
}

export const portionsProblem = 'Enter a positive whole number of portions.';
export const noBatch = 'none';
export const newBatch = 'new';

/** The meal editor. `batch` is `noBatch`, `newBatch`, or a batch id, and `recipe` is a recipe id. */
export interface MealForm {
  date: string;
  slot: MealSlot;
  recipe: string | null;
  batch: string;
  cookDate: string;
  dinerIds: number[];
  customPortions: boolean;
  portions: number | null;
  version?: number;
}

export function mealProblem(form: MealForm, usesCookedBatch: boolean) {
  if (!usesCookedBatch && form.recipe === null) return 'Choose a recipe.';
  if (form.dinerIds.length === 0) return 'Select at least one diner.';
  if (form.customPortions && !validPortions(form.portions)) return portionsProblem;
  return '';
}

export function toMealRequest(form: MealForm) {
  const linked = form.batch !== noBatch && form.batch !== newBatch;
  return {
    date: form.date,
    slot: form.slot,
    recipeId: linked ? null : Number(form.recipe),
    batchId: linked ? Number(form.batch) : null,
    newCookDate: form.batch === newBatch ? form.cookDate : null,
    dinerIds: form.dinerIds,
    portionOverride: form.customPortions ? form.portions : null,
    version: form.version,
  };
}
