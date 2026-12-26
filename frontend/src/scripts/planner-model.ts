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

export type DinerGroup = 'everyone' | 'parents' | 'kids';

export function groupDinerIds(group: DinerGroup, members: { id: number; role: 'ADULT' | 'CHILD' }[]) {
  const role = group === 'parents' ? 'ADULT' : 'CHILD';
  return members.filter((member) => group === 'everyone' || member.role === role).map((member) => member.id);
}

export function plannedPortions(dinerIds: Iterable<number>, override: number | null) {
  return override ?? new Set(dinerIds).size;
}
