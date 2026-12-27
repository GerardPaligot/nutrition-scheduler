import type { MealSlot } from './planner-model';
import { formatQuantity, ingredientUnits, type Amount, type IngredientUnit } from './recipe-model';

export interface ShoppingRange {
  start: string;
  end: string;
}

const familyUnits = { COUNT: ['COUNT'], MASS: ['G', 'KG'], VOLUME: ['ML', 'L'] } satisfies Record<string, IngredientUnit[]>;

export interface ShoppingLine {
  ingredientId: number;
  name: string;
  family: keyof typeof familyUnits;
  required: Amount;
  atHome: Amount | null;
  toBuy: Amount;
  version: number;
}

export interface ShoppingList extends ShoppingRange {
  ingredients: ShoppingLine[];
  batches: { id: number; name: string; cookDate: string; plannedPortions: number; shortage: number }[];
  unbatchedMeals: { date: string; slot: MealSlot; recipeName: string }[];
}

/** Names a line. The quantity tells a count and a weight of the same ingredient apart. */
export function lineLabel({ name, required }: ShoppingLine) {
  return `${name}, ${formatQuantity(required)} required`;
}

export function atHomeForm({ atHome, required, version }: ShoppingLine) {
  return { quantity: atHome?.quantity ?? '', unit: atHome?.unit ?? required.unit, version };
}

export function unitOptions(family: ShoppingLine['family']) {
  const units: IngredientUnit[] = familyUnits[family];
  return ingredientUnits.filter(([unit]) => units.includes(unit)).map(([value, label]) => ({ value, label }));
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
