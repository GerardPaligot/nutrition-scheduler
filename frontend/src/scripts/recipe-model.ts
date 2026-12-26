export const ingredientUnits = [
  ['COUNT', 'Count'], ['G', 'g'], ['KG', 'kg'], ['ML', 'ml'], ['L', 'l'],
] as const;

export type IngredientUnit = typeof ingredientUnits[number][0];

export interface IngredientLine { name: string; quantity: string; unit: IngredientUnit }
export interface RecipeSummary { id: number; name: string; basePortions: number }
export interface Recipe extends RecipeSummary { ingredients: IngredientLine[]; steps: string[]; version: number }

export type RecipeDraft = Omit<Recipe, 'id' | 'version'> & { version?: number };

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
      quantity: line.quantity.trim().replace(',', '.').replace(/^\./, '0.'),
      unit: line.unit,
    })),
    steps: steps.map((step) => step.trim()),
    version,
  };
}

export function formatQuantity({ quantity, unit }: IngredientLine) {
  const label = ingredientUnits.find(([value]) => value === unit)?.[1];
  return unit === 'COUNT' ? quantity : `${quantity} ${label}`;
}
