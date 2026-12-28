/** When a recipe was last eaten, today or earlier, and the nearest later date that it is planned for. */
export interface RecipeUse { id: number; name: string; lastEaten: string | null; nextPlanned: string | null }

/** `recipes` starts with the recipe eaten longest ago. */
export interface RecipeHistory { today: string; recipes: RecipeUse[] }

export function historyGroups({ recipes }: RecipeHistory) {
  const isPlanned = ({ lastEaten, nextPlanned }: RecipeUse) => lastEaten !== null || nextPlanned !== null;
  return { planned: recipes.filter(isPlanned), neverPlanned: recipes.filter((recipe) => !isPlanned(recipe)) };
}

/** The time since a date in whole units, rounded down. */
export function eatenLabel(date: string, today: string) {
  const days = (Date.parse(today) - Date.parse(date)) / 86_400_000;
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 63) return `${Math.floor(days / 7)} weeks ago`;
  const [year, month, day] = date.split('-').map(Number);
  const [thisYear, thisMonth, thisDay] = today.split('-').map(Number);
  const months = (thisYear - year) * 12 + thisMonth - month - (thisDay < day ? 1 : 0);
  return months < 24 ? `${months} months ago` : `${Math.floor(months / 12)} years ago`;
}
