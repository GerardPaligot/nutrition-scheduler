export const ingredientUnits = [
  ['COUNT', 'Count'], ['G', 'g'], ['KG', 'kg'], ['ML', 'ml'], ['L', 'l'],
] as const;

export type IngredientUnit = typeof ingredientUnits[number][0];

export interface Amount { quantity: string; unit: IngredientUnit }
export interface IngredientLine extends Amount { name: string }
export interface RecipeSummary { id: number; name: string; basePortions: number }
export interface Recipe extends RecipeSummary { ingredients: IngredientLine[]; steps: string[]; version: number }

export type RecipeDraft = Omit<Recipe, 'id' | 'version'> & { version?: number };

/** The recipes in alphabetical order, as choices of a field. */
export function recipeOptions(recipes: readonly Pick<RecipeSummary, 'id' | 'name'>[]) {
  return recipes.map(({ id, name }) => ({ value: String(id), label: name })).sort((a, b) => a.label.localeCompare(b.label));
}

/** Accepts a decimal comma and a missing leading zero. The backend checks the rest. */
export function decimalText(quantity: string) {
  return quantity.trim().replace(',', '.').replace(/^\./, '0.');
}

export function toRecipeDraft(
  name: string,
  basePortions: string,
  ingredients: IngredientLine[],
  steps: string[],
  version?: number,
): RecipeDraft {
  return {
    name: name.trim(),
    basePortions: Number(basePortions),
    ingredients: ingredients.map((line) => ({
      name: line.name.trim(),
      quantity: decimalText(line.quantity),
      unit: line.unit,
    })),
    steps: steps.map((step) => step.trim()),
    version,
  };
}

export function formatQuantity({ quantity, unit }: Amount) {
  const label = ingredientUnits.find(([value]) => value === unit)?.[1];
  return unit === 'COUNT' ? quantity : `${quantity} ${label}`;
}
