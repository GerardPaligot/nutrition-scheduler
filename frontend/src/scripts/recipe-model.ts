export const ingredientUnits = [
  ['COUNT', 'Count'], ['G', 'g'], ['KG', 'kg'], ['ML', 'ml'], ['L', 'l'],
] as const;

export type IngredientUnit = typeof ingredientUnits[number][0];

export interface Amount { quantity: string; unit: IngredientUnit }
export interface IngredientLine extends Amount { name: string }
export interface RecipeSummary { id: number; name: string; basePortions: number }
export interface Recipe extends RecipeSummary { ingredients: IngredientLine[]; steps: string[]; version: number }

export type RecipeDraft = Omit<Recipe, 'id' | 'version'> & { version?: number };

/** What the backend read from a web page. `line` is null when it could not convert the text with certainty. */
export interface ImportedRecipe {
  name: string;
  basePortions: number | null;
  ingredients: { text: string; line: IngredientLine | null }[];
  steps: string[];
}

/** `source` is the original text of an imported line that the user must correct. */
export type EditableLine = IngredientLine & { source?: string };

/** An unclear line keeps all its text as the name and has no quantity, so that the form cannot be saved before a correction. */
export function importedLines({ ingredients }: ImportedRecipe): EditableLine[] {
  return ingredients.map(({ text, line }) => line ?? { name: text, quantity: '', unit: 'COUNT', source: text });
}

export function needsCorrection({ source, quantity }: EditableLine) {
  return source !== undefined && quantity.trim() === '';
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
