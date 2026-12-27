import { dayLabel, mealSlots, weekDates, type MealAssignment, type MealDiner, type MealSlot } from './planner-model';

/** A meal of the earlier week. `date` and `cookDate` are already moved to the target week, and the ids are those of the source. */
export interface CopyableMeal {
  id: number;
  version: number;
  date: string;
  slot: MealSlot;
  /** The recipe that the copy uses. Without one, the meal cannot be copied. */
  recipeId: number | null;
  recipeName: string;
  diners: MealDiner[];
  portionOverride: number | null;
  portions: number;
  batch: { id: number; version: number; cookDate: string; fixedYield: number | null } | null;
}

/** `planned` holds the meals that the target week has when the preview loads. The planner on screen can be older. */
export interface CopyPreview { from: string; to: string; meals: CopyableMeal[]; planned: MealAssignment[] }

/** The slots of the target week that would receive a meal, in order, with the names of the meals that they already have. */
export function copySlots({ to, meals, planned }: CopyPreview) {
  return weekDates(to).flatMap((date) => mealSlots.map(([slot, title]) => {
    const here = (meal: { date: string; slot: MealSlot }) => meal.date === date && meal.slot === slot;
    return {
      label: `${dayLabel(date)} · ${title}`,
      meals: meals.filter(here),
      planned: planned.filter(here).map((meal) => meal.recipeName),
    };
  })).filter((slot) => slot.meals.length > 0);
}

export function toCopyRequest({ from, to, meals }: CopyPreview, leftOut: number[]) {
  return {
    from,
    to,
    meals: meals.filter((meal) => meal.recipeId !== null && !leftOut.includes(meal.id))
      .map(({ id, version, batch }) => ({ id, version, batchVersion: batch?.version ?? null })),
  };
}

export function mealCount(count: number) {
  return `${count} ${count === 1 ? 'meal' : 'meals'}`;
}
