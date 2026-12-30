import type { MealSlot } from './planner-model';
import { decimalText, formatQuantity, ingredientUnits, type Amount, type IngredientUnit } from './recipe-model';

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
  ticked: boolean;
  /** The section that a parent chose, or null. */
  section: string | null;
  /** The group that shows the line. */
  group: string;
}

/** An item that no recipe contains. */
export interface AddedItem {
  id: number;
  name: string;
  amount: Amount | null;
  /** The section that a parent chose, or null. */
  section: string | null;
  ticked: boolean;
  version: number;
  /** The group that shows the item. */
  group: string;
}

export type ListEntry = ShoppingLine | AddedItem;

/** Names an entry in the order. All the lines of one ingredient have the same key, so that they move as one. */
export interface EntryKey { kind: 'INGREDIENT' | 'ITEM'; id: number }

export interface ShoppingList extends ShoppingRange {
  ingredients: ShoppingLine[];
  items: AddedItem[];
  /** Every group that the list can show, in order. A form also suggests these names. */
  sections: string[];
  /** Only entries of this list, in order. The entries in neither part are between the two, in alphabetical order. */
  order: { version: number; entries: EntryKey[]; atEnd: EntryKey[] };
  batches: { id: number; name: string; cookDate: string; plannedPortions: number; shortage: number }[];
  unbatchedMeals: { date: string; slot: MealSlot; recipeName: string }[];
}

/** Names a line. The quantity tells a count and a weight of the same ingredient apart. */
export function lineLabel({ name, required }: ShoppingLine) {
  return `${name}, ${formatQuantity(required)} required`;
}

export function itemLabel({ name, amount }: AddedItem) {
  return amount ? `${name}, ${formatQuantity(amount)}` : name;
}

export const isIngredient = (entry: ListEntry): entry is ShoppingLine => 'ingredientId' in entry;

const entryKey = (entry: ListEntry): EntryKey => isIngredient(entry) ? { kind: 'INGREDIENT', id: entry.ingredientId } : { kind: 'ITEM', id: entry.id };
const entryId = ({ kind, id }: EntryKey) => `${kind}-${id}`;

/** The groups that have something to buy, in the order of `sections`. A saved entry can be in a newer group, which is last until the refresh ends. */
export function sectionGroups({ ingredients, items, sections, order }: Pick<ShoppingList, 'ingredients' | 'items' | 'sections' | 'order'>) {
  const unplaced = order.entries.length;
  const ranks = new Map([
    ...order.entries.map((key, index) => [entryId(key), index] as const),
    ...order.atEnd.map((key, index) => [entryId(key), unplaced + 1 + index] as const),
  ]);
  const rank = (entry: ListEntry) => ranks.get(entryId(entryKey(entry))) ?? unplaced;
  const groups = new Map<string, ListEntry[]>(sections.map((name) => [name, []]));
  for (const entry of [...ingredients, ...items]) groups.set(entry.group, [...groups.get(entry.group) ?? [], entry]);
  return [...groups]
    .filter(([, entries]) => entries.length > 0)
    .map(([group, entries]) => ({ group, entries: entries.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)) }));
}

/** One row of the dialog that orders the list. `sent` names the row in a request. */
export interface OrderRow { id: string; label: string; sent: string | EntryKey }

export function groupRows(list: ShoppingList): OrderRow[] {
  return sectionGroups(list).map(({ group }) => ({ id: group, label: group, sent: group }));
}

/** An ingredient with several lines has one row. */
export function entryRows(list: ShoppingList, group: string): OrderRow[] {
  const rows = new Map<string, OrderRow>();
  for (const entry of sectionGroups(list).find((shown) => shown.group === group)?.entries ?? []) {
    const sent = entryKey(entry);
    rows.set(entryId(sent), { id: entryId(sent), label: isIngredient(entry) ? entry.name : itemLabel(entry), sent });
  }
  return [...rows.values()];
}

/** `to` is the index of the row after it was taken out. */
export function moveRow(rows: OrderRow[], from: number, to: number) {
  const others = rows.toSpliced(from, 1);
  return others.toSpliced(to, 0, rows[from]);
}

/** The rows in the order of `ids`. A row that is not in `ids` goes last. */
export function arranged(rows: OrderRow[], ids: string[]) {
  const place = ({ id }: OrderRow) => ids.includes(id) ? ids.indexOf(id) : ids.length;
  return rows.toSorted((a, b) => place(a) - place(b));
}

/** Where a row lands when it is dropped at `y`. `middles` has the vertical middle of each other row. */
export function dropIndex(middles: number[], y: number) {
  return middles.filter((middle) => middle < y).length;
}

const sameEntry = (a: ListEntry, b: ListEntry) => isIngredient(a)
  ? isIngredient(b) && a.ingredientId === b.ingredientId && a.family === b.family
  : !isIngredient(b) && a.id === b.id;

/** The list with the saved entry in place of the earlier one. Another date range has its own ticks, so it does not change. */
export function withSaved(list: ShoppingList, { start, end }: ShoppingRange, saved: ListEntry): ShoppingList {
  if (list.start !== start || list.end !== end) return list;
  const replace = <Entry extends ListEntry>(entries: Entry[]) => entries.map((entry) => sameEntry(entry, saved) ? saved as Entry : entry);
  return { ...list, ingredients: replace(list.ingredients), items: replace(list.items) };
}

/** `savedSection` is the section that the form started from. */
export interface ItemForm { name: string; quantity: string; unit: IngredientUnit; section: string; savedSection: string; version?: number }

export function itemForm(item?: AddedItem): ItemForm {
  return {
    name: item?.name ?? '', quantity: item?.amount?.quantity ?? '', unit: item?.amount?.unit ?? 'COUNT',
    section: item?.section ?? '', savedSection: item?.section ?? '', version: item?.version,
  };
}

/** A new item needs the range of its list. A saved one needs the version that the form started from. */
export function itemRequest({ name, quantity, unit, section, savedSection, version }: ItemForm, { start, end }: ShoppingRange) {
  const amount = quantity.trim() ? { quantity: decimalText(quantity), unit } : null;
  const target = version === undefined ? { start, end } : { version, sectionChanged: section.trim() !== savedSection };
  return { name: name.trim(), amount, ...sectionRequest(section), ...target };
}

export function sectionRequest(section: string) {
  return { section: section.trim() || null };
}

export type AtHomeForm = ReturnType<typeof atHomeForm>;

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
