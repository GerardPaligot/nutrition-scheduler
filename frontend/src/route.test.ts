import { expect, test } from 'vitest';
import { parseRoute } from './route';

test('existing links open the same screen', () => {
  expect(parseRoute('#planner')).toEqual({ screen: 'planner' });
  expect(parseRoute('#planner/2026-01-05')).toEqual({ screen: 'planner', week: '2026-01-05' });
  expect(parseRoute('#cooking')).toEqual({ screen: 'cooking' });
  expect(parseRoute('#cooking/2026-01-05/12')).toEqual({ screen: 'cooking', week: '2026-01-05', batch: '12' });
  expect(parseRoute('#cooking/2026-01-05/12/mark-cooked')).toEqual({ screen: 'cooking', week: '2026-01-05', batch: '12', markCooked: true });
  expect(parseRoute('#cook/12')).toEqual({ screen: 'cook', id: '12' });
  expect(parseRoute('#shopping/2026-01-05/2026-01-11')).toEqual({ screen: 'shopping', path: 'shopping/2026-01-05/2026-01-11' });
  expect(parseRoute('#recipes/new')).toEqual({ screen: 'recipe-editor' });
  expect(parseRoute('#recipes/import')).toEqual({ screen: 'recipe-import' });
  expect(parseRoute('#recipes/7')).toEqual({ screen: 'recipe', id: '7' });
  expect(parseRoute('#recipes/7/edit')).toEqual({ screen: 'recipe-editor', id: '7' });
  expect(parseRoute('#household')).toEqual({ screen: 'household' });
});

test('an empty address opens the recipes', () => {
  expect(parseRoute('')).toEqual({ screen: 'recipes' });
  expect(parseRoute('#')).toEqual({ screen: 'recipes' });
});

test('a pairing link gives its key', () => {
  expect(parseRoute('#pair/ABCDE-12345')).toEqual({ screen: 'pair', key: 'ABCDE-12345' });
});

test.each(['#recipes/0', '#recipes/7/print', '#household/1', '#cook', '#cook/', '#cook/0', '#cook/a', '#cook/12/1', '#menu', '#pair/', '#pair/a/b'])('%s is unknown', (hash) => {
  expect(parseRoute(hash)).toEqual({ screen: 'unknown' });
});
