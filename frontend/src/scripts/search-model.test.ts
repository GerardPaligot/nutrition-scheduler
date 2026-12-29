import { expect, test } from 'vitest';
import { matchesSearch } from './search-model';

test.each([
  ['Spaghetti Bolognèse', 'bolognese'],
  ['Pâtes au beurre', 'pates'],
  ['pates au beurre', 'PÂTES'],
  ['Pâtes au beurre'.normalize('NFD'), 'pâtes'.normalize('NFC')],
  ['Pâtes au beurre'.normalize('NFC'), 'pâtes'.normalize('NFD')],
  ['Riz au poulet', 'poulet riz'],
  ['Riz au poulet', '  pou   ri '],
  ['Bœuf bourguignon', 'boeuf'],
  ['Boeuf bourguignon', 'BŒUF'],
  ['Gratin d’aubergines', "d'aubergines"],
  ["Gratin d'aubergines", 'd’aubergines'],
  ['Riz au poulet', ''],
  ['Riz au poulet', '  '],
])('%s is found with "%s"', (name, search) => {
  expect(matchesSearch(name, search)).toBe(true);
});

test.each([
  ['Riz au poulet', 'poulet curry'],
  ['Riz au poulet', 'rizau'],
  ['Pâtes', 'patates'],
])('%s is not found with "%s"', (name, search) => {
  expect(matchesSearch(name, search)).toBe(false);
});
