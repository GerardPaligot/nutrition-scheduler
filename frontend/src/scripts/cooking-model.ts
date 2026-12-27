import type { IngredientLine } from './recipe-model';

/** A planned batch while it is cooked. The ingredients are scaled to `portions`, and the steps are as the recipe has them. */
export interface CookingGuide {
  batchId: number;
  name: string;
  cookDate: string;
  portions: number;
  basePortions: number;
  /** Increases with every change to the batch or its meals, and so with every change to `portions`. */
  batchVersion: number;
  recipeVersion: number;
  ingredients: IngredientLine[];
  steps: string[];
}

/** Zero-based positions of the current step, the ticked steps, and the ticked ingredients. */
export interface Progress { current: number; steps: number[]; ingredients: number[] }

type Shown = Pick<CookingGuide, 'batchVersion' | 'recipeVersion' | 'ingredients' | 'steps'>;

/** Holds positions and versions only, because no household data may stay in the browser after the device is unpaired. */
export function storeProgress({ batchVersion, recipeVersion }: Shown, progress: Progress) {
  return JSON.stringify({ batchVersion, recipeVersion, ...progress });
}

export function readProgress(stored: string | null, { batchVersion, recipeVersion, ingredients, steps }: Shown): Progress {
  const saved = parse(stored);
  // An edited recipe can have other lines at the same positions.
  if (saved.recipeVersion !== recipeVersion) return { current: 0, steps: [], ingredients: [] };
  return {
    current: isPosition(saved.current, steps.length) ? saved.current : 0,
    steps: positions(saved.steps, steps.length),
    // A changed batch can need other quantities, so that a measured ingredient is no longer right.
    ingredients: saved.batchVersion === batchVersion ? positions(saved.ingredients, ingredients.length) : [],
  };
}

export function toggle(positions: number[], position: number) {
  return positions.includes(position) ? positions.filter((other) => other !== position) : [...positions, position];
}

function parse(stored: string | null): Record<string, unknown> {
  try {
    return Object(JSON.parse(stored ?? '{}'));
  } catch {
    return {};
  }
}

function isPosition(value: unknown, count: number): value is number {
  return Number.isInteger(value) && Number(value) >= 0 && Number(value) < count;
}

function positions(value: unknown, count: number) {
  return Array.isArray(value) ? [...new Set(value)].filter((position) => isPosition(position, count)) : [];
}
