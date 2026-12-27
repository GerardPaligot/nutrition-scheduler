import { useSyncExternalStore } from 'react';

export type Route =
  | { screen: 'planner'; week?: string }
  | { screen: 'cooking'; week?: string; batch?: string; markCooked?: boolean }
  | { screen: 'cook'; id: string }
  | { screen: 'shopping'; path: string }
  | { screen: 'recipes' }
  | { screen: 'recipe'; id: string }
  | { screen: 'recipe-editor'; id?: string }
  | { screen: 'recipe-import' }
  | { screen: 'household' }
  | { screen: 'pair'; key: string }
  | { screen: 'unknown' };

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, '') || 'recipes';
  const [section, first, second, third] = path.split('/');
  if (section === 'planner') return { screen: 'planner', week: first || undefined };
  if (section === 'cooking') {
    return { screen: 'cooking', week: first || undefined, batch: second || undefined, markCooked: third === 'mark-cooked' || undefined };
  }
  const cook = path.match(/^cook\/([1-9][0-9]*)$/);
  if (cook) return { screen: 'cook', id: cook[1] };
  if (section === 'shopping') return { screen: 'shopping', path };
  if (path === 'household') return { screen: 'household' };
  if (path === 'recipes') return { screen: 'recipes' };
  if (path === 'recipes/new') return { screen: 'recipe-editor' };
  if (path === 'recipes/import') return { screen: 'recipe-import' };
  const recipe = path.match(/^recipes\/([1-9][0-9]*)(\/edit)?$/);
  if (recipe) return { screen: recipe[2] ? 'recipe-editor' : 'recipe', id: recipe[1] };
  const key = path.match(/^pair\/([\w-]+)$/)?.[1];
  return key ? { screen: 'pair', key } : { screen: 'unknown' };
}

export function useHash() {
  return useSyncExternalStore((listener) => {
    window.addEventListener('hashchange', listener);
    return () => window.removeEventListener('hashchange', listener);
  }, () => location.hash);
}

export function navigate(path: string) {
  location.hash = path;
  // The browser reports the change later. Report it now, so that no render combines new data with the old address.
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/** Leaves no history entry, so that the Back button does not return to the address that redirects. */
export function redirect(path: string) {
  location.replace(`#${path}`);
}

/** A pairing link holds a key. Take it out of the address, so that it stays neither visible nor in the history. */
export function takePairingKey() {
  const route = parseRoute(location.hash);
  if (route.screen !== 'pair') return undefined;
  history.replaceState(null, '', location.pathname);
  return route.key;
}
