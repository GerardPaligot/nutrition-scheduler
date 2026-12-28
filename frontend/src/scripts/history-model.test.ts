import { expect, test } from 'vitest';
import { eatenLabel, historyGroups } from './history-model';

test.each([
  ['2030-07-15', 'today'],
  ['2030-07-14', 'yesterday'],
  ['2030-07-13', '2 days ago'],
  ['2030-07-02', '13 days ago'],
  ['2030-07-01', '2 weeks ago'],
  ['2030-06-11', '4 weeks ago'],
  ['2030-06-10', '5 weeks ago'],
  ['2030-05-14', '8 weeks ago'],
  ['2030-05-13', '2 months ago'],
  ['2030-04-16', '2 months ago'],
  ['2030-04-15', '3 months ago'],
  ['2029-12-31', '6 months ago'],
  ['2028-07-16', '23 months ago'],
  ['2028-07-15', '2 years ago'],
  ['2027-07-16', '2 years ago'],
  ['2027-07-15', '3 years ago'],
])('on 2030-07-15, a meal of %s was eaten %s', (date, label) => {
  expect(eatenLabel(date, '2030-07-15')).toBe(label);
});

test('a recipe with only a later meal is not in the never planned group, and both groups keep the order of the server', () => {
  const eaten = { id: 4, name: 'Soup', lastEaten: '2030-06-10', nextPlanned: null };
  const later = { id: 1, name: 'Tacos', lastEaten: null, nextPlanned: '2030-07-16' };
  const [waffles, omelette] = [{ id: 3, name: 'Waffles' }, { id: 2, name: 'Omelette' }].map((recipe) => ({ ...recipe, lastEaten: null, nextPlanned: null }));
  expect(historyGroups({ today: '2030-07-15', recipes: [eaten, waffles, later, omelette] }))
    .toEqual({ planned: [eaten, later], neverPlanned: [waffles, omelette] });
});
