import { expect, test } from 'vitest';
import {
  arranged, atHomeForm, dropIndex, entryRows, groupRows, itemForm, itemLabel, itemRequest, lineLabel, moveRow, sectionGroups, sectionRequest, shoppingEndpoint, shoppingRangeProblem,
  shoppingRoute, unitOptions, withSaved,
  type AddedItem, type EntryKey, type OrderRow, type ShoppingLine, type ShoppingList,
} from './shopping-model';

test('a range across New Year stays the same when reopened', () => {
  const range = { start: '2026-12-28', end: '2027-01-03' };
  expect(shoppingRangeProblem(range)).toBe('');
  expect(shoppingEndpoint(shoppingRoute(range))).toBe('/shopping?start=2026-12-28&end=2027-01-03');
  expect(shoppingEndpoint('shopping')).toBe('/shopping');
});

test('one date is valid and incomplete or reversed dates show an error', () => {
  expect(shoppingRangeProblem({ start: '2026-11-30', end: '2026-11-30' })).toBe('');
  expect(shoppingRangeProblem({ start: '2026-11-30', end: '' })).toContain('start and end date');
  expect(shoppingRangeProblem({ start: '2026-12-01', end: '2026-11-30' })).toContain('on or after');
});

const pasta: ShoppingLine = {
  ingredientId: 1, name: 'Pasta', family: 'MASS', version: 2,
  required: { quantity: '1', unit: 'KG' }, atHome: { quantity: '300', unit: 'G' }, toBuy: { quantity: '700', unit: 'G' },
  ticked: false, section: null, group: 'Pasta, rice and grains',
};

const milk: AddedItem = { id: 1, name: 'Milk', amount: { quantity: '1.5', unit: 'L' }, section: 'Dairy', ticked: false, version: 3, group: 'Dairy' };

const defaultOrder = { version: 0, entries: [], atEnd: [] };

test('the form shows the saved entry, or an empty quantity in the unit of the line', () => {
  expect(atHomeForm(pasta)).toEqual({ quantity: '300', unit: 'G', version: 2 });
  expect(atHomeForm({ ...pasta, atHome: null, version: 0 })).toEqual({ quantity: '', unit: 'KG', version: 0 });
});

test('a line offers only the units of its own measurement', () => {
  expect(unitOptions('MASS').map(({ label }) => label)).toEqual(['g', 'kg']);
  expect(unitOptions('VOLUME').map(({ label }) => label)).toEqual(['ml', 'l']);
  expect(unitOptions('COUNT')).toHaveLength(1);
});

test('a count and a weight of the same ingredient have different names', () => {
  expect(lineLabel(pasta)).toBe('Pasta, 1 kg required');
  expect(lineLabel({ ...pasta, family: 'COUNT', required: { quantity: '2', unit: 'COUNT' } })).toBe('Pasta, 2 required');
});

test('an added item shows its quantity in its name only when it has one', () => {
  expect(itemLabel(milk)).toBe('Milk, 1.5 l');
  expect(itemLabel({ ...milk, amount: null })).toBe('Milk');
});

test('ingredients and added items share the groups, in the order of the sections, and sorted by name', () => {
  const sections = ['Vegetables', 'Drinks', 'Dairy', 'Other'];
  const ingredients = [{ ...pasta, group: 'Other' }, { ...pasta, name: 'Zucchini', group: 'Vegetables' }, { ...pasta, name: 'butter', group: 'Dairy' }];
  const items = [{ ...milk, id: 3, name: 'Dish soap', group: 'Newer', ticked: true }, milk, { ...milk, id: 2, name: 'Carrots', group: 'Vegetables' }];
  const groups = sectionGroups({ ingredients, items, sections, order: defaultOrder }).map(({ group, entries }) => [group, entries.map(({ name }) => name)]);
  expect(groups).toEqual([
    ['Vegetables', ['Carrots', 'Zucchini']],
    ['Dairy', ['butter', 'Milk']],
    ['Other', ['Pasta']],
    ['Newer', ['Dish soap']],
  ]);
  expect(sectionGroups({ ingredients: [], items: [], sections, order: defaultOrder })).toEqual([]);
});

test('a saved entry replaces only itself, and only in its own date range', () => {
  const range = { start: '2026-11-30', end: '2026-12-06' };
  const count: ShoppingLine = { ...pasta, family: 'COUNT' };
  const list: ShoppingList = { ...range, ingredients: [pasta, count], items: [milk], sections: [], order: defaultOrder, batches: [], unbatchedMeals: [] };
  const ticked = { ...pasta, ticked: true };
  expect(withSaved(list, range, ticked)).toEqual({ ...list, ingredients: [ticked, count] });
  expect(withSaved(list, range, { ...milk, ticked: true })).toEqual({ ...list, items: [{ ...milk, ticked: true }] });
  expect(withSaved(list, { ...range, end: '2026-12-07' }, ticked)).toEqual(list);
});

test('a new item names its list, and an edited one keeps the version of its form', () => {
  const range = { start: '2026-11-30', end: '2026-12-06' };
  const typed = { ...itemForm(), name: ' Dish soap ', section: ' ' };
  expect(itemRequest(typed, range)).toEqual({ name: 'Dish soap', amount: null, section: null, ...range });
  expect(itemRequest({ ...typed, quantity: ' ,5', unit: 'KG', section: ' Cleaning ' }, range))
    .toEqual({ name: 'Dish soap', amount: { quantity: '0.5', unit: 'KG' }, section: 'Cleaning', ...range });
  expect(itemRequest(itemForm(milk), range)).toEqual({ name: 'Milk', amount: { quantity: '1.5', unit: 'L' }, section: 'Dairy', version: 3, sectionChanged: false });
  expect(itemRequest({ ...itemForm(milk), section: 'dairy' }, range)).toMatchObject({ section: 'dairy', sectionChanged: true });
  expect(sectionRequest('  ')).toEqual({ section: null });
});

const ingredientKey = (id: number): EntryKey => ({ kind: 'INGREDIENT', id });
const itemKey = (id: number): EntryKey => ({ kind: 'ITEM', id });

/** Onion has two lines. The added item with ID 1 is not the ingredient with ID 1. */
function orderedList(order: Partial<ShoppingList['order']> = {}): ShoppingList {
  const line = (ingredientId: number, name: string, family: ShoppingLine['family'] = 'MASS') => ({ ...pasta, ingredientId, name, family, group: 'Vegetables' });
  return {
    start: '2026-11-30', end: '2026-12-06', sections: ['Dairy', 'Vegetables'], batches: [], unbatchedMeals: [],
    ingredients: [line(1, 'Carrot'), line(2, 'Onion', 'COUNT'), line(2, 'Onion'), line(3, 'Zucchini')],
    items: [milk, { ...milk, id: 2, name: 'Apples', amount: null, group: 'Vegetables' }, { ...milk, id: 3, name: 'Leeks', group: 'Vegetables' }],
    order: { version: 4, entries: [], atEnd: [], ...order },
  };
}
const names = (list: ShoppingList) => sectionGroups(list).find(({ group }) => group === 'Vegetables')!.entries.map(({ name }) => name);

test('entries with a place come first, then the others by name, then those at the end', () => {
  expect(names(orderedList())).toEqual(['Apples', 'Carrot', 'Leeks', 'Onion', 'Onion', 'Zucchini']);
  expect(names(orderedList({ entries: [ingredientKey(3), itemKey(3)], atEnd: [ingredientKey(2), itemKey(2)] })))
    .toEqual(['Zucchini', 'Leeks', 'Carrot', 'Onion', 'Onion', 'Apples']);
  expect(names(orderedList({ entries: [ingredientKey(2)] }))).toEqual(['Onion', 'Onion', 'Apples', 'Carrot', 'Leeks', 'Zucchini']);
});

test('a ticked entry keeps its place', () => {
  const list = orderedList({ entries: [ingredientKey(3)], atEnd: [itemKey(2)] });
  const ticked = withSaved(withSaved(list, list, { ...list.ingredients[3], ticked: true }), list, { ...list.items[1], ticked: true });
  expect(names(ticked)).toEqual(names(list));
});

test('the dialog has one row for each group, and one for all the lines of an ingredient', () => {
  const list = orderedList({ entries: [ingredientKey(2)] });
  expect(groupRows(list)).toEqual(['Dairy', 'Vegetables'].map((group) => ({ id: group, label: group, sent: group })));
  expect(entryRows(list, 'Vegetables')).toEqual([
    { id: 'INGREDIENT-2', label: 'Onion', sent: ingredientKey(2) },
    { id: 'ITEM-2', label: 'Apples', sent: itemKey(2) },
    { id: 'INGREDIENT-1', label: 'Carrot', sent: ingredientKey(1) },
    { id: 'ITEM-3', label: 'Leeks, 1.5 l', sent: itemKey(3) },
    { id: 'INGREDIENT-3', label: 'Zucchini', sent: ingredientKey(3) },
  ]);
  expect(entryRows(list, 'Bakery')).toEqual([]);
});

test('a row moves to each end, and a refreshed list keeps the order of the move', () => {
  const rows = ['a', 'b', 'c'].map((id) => ({ id, label: id, sent: id }));
  const ids = (moved: OrderRow[]) => moved.map(({ id }) => id);
  expect(ids(moveRow(rows, 0, 2))).toEqual(['b', 'c', 'a']);
  expect(ids(moveRow(rows, 2, 0))).toEqual(['c', 'a', 'b']);
  expect(ids(moveRow(rows, 1, 1))).toEqual(['a', 'b', 'c']);
  expect(ids(arranged(rows, ['c', 'removed', 'b', 'a']))).toEqual(['c', 'b', 'a']);
  expect(ids(arranged(rows, ['c', 'b']))).toEqual(['c', 'b', 'a']);
});

test('a dropped row lands between the middles of the other rows', () => {
  const middles = [20, 100, 1000];
  expect([-5, 19, 21, 99, 101, 1001].map((y) => dropIndex(middles, y))).toEqual([0, 0, 1, 1, 2, 3]);
  expect(dropIndex([], 50)).toBe(0);
});
