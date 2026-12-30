import { expect, test } from 'vitest';
import {
  atHomeForm, itemForm, itemLabel, itemRequest, lineLabel, sectionGroups, sectionRequest, shoppingEndpoint, shoppingRangeProblem,
  shoppingRoute, unitOptions, withSaved, type AddedItem, type ShoppingLine, type ShoppingList,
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
  const groups = sectionGroups({ ingredients, items, sections }).map(({ group, entries }) => [group, entries.map(({ name }) => name)]);
  expect(groups).toEqual([
    ['Vegetables', ['Carrots', 'Zucchini']],
    ['Dairy', ['butter', 'Milk']],
    ['Other', ['Pasta']],
    ['Newer', ['Dish soap']],
  ]);
  expect(sectionGroups({ ingredients: [], items: [], sections })).toEqual([]);
});

test('a saved entry replaces only itself, and only in its own date range', () => {
  const range = { start: '2026-11-30', end: '2026-12-06' };
  const count: ShoppingLine = { ...pasta, family: 'COUNT' };
  const list: ShoppingList = { ...range, ingredients: [pasta, count], items: [milk], sections: [], batches: [], unbatchedMeals: [] };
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
