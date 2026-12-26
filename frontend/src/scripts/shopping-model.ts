import type { MealSlot } from './planner-model';
import type { IngredientLine } from './recipe-model';

export interface ShoppingRange {
  start: string;
  end: string;
}

export interface ShoppingLine extends IngredientLine {
  ingredientId: number;
  family: 'COUNT' | 'MASS' | 'VOLUME';
}

export interface ShoppingList extends ShoppingRange {
  ingredients: ShoppingLine[];
  batches: { id: number; name: string; cookDate: string; plannedPortions: number; shortage: number }[];
  unbatchedMeals: { date: string; slot: MealSlot; recipeName: string }[];
}

export function shoppingRangeProblem({ start, end }: ShoppingRange) {
  if (!start || !end) return 'Enter a start and end date for the shopping list.';
  if (end < start) return 'The end date must be on or after the start date.';
  return '';
}

export function shoppingRoute({ start, end }: ShoppingRange) {
  return `shopping/${start}/${end}`;
}

export function shoppingEndpoint(route: string) {
  const [, start, end] = route.split('/');
  if (start === undefined && end === undefined) return '/shopping';
  return `/shopping?${new URLSearchParams({ start: start ?? '', end: end ?? '' })}`;
}
