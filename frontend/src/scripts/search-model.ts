/** NFD splits an accent from its letter, but it keeps a ligature. */
function folded(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replaceAll('œ', 'oe').replaceAll('æ', 'ae').replaceAll('’', "'");
}

/** Whether the name contains every word of the search, in any order. */
export function matchesSearch(name: string, search: string) {
  const text = folded(name);
  return folded(search).split(/\s+/).every((word) => text.includes(word));
}
