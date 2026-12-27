import { useSyncExternalStore } from 'react';
import { readPreference, savePreference } from './storage';

export type Theme = 'light' | 'dark';

const key = 'theme';
const system = matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();
let chosen = asTheme(readPreference(key));

function asTheme(value: string | null): Theme | undefined {
  return value === 'light' || value === 'dark' ? value : undefined;
}

/** Without a choice on this device, the theme follows the system setting. */
function currentTheme(): Theme {
  return chosen ?? (system.matches ? 'dark' : 'light');
}

function applyTheme() {
  const root = document.documentElement;
  root.dataset.theme = currentTheme();
  const color = getComputedStyle(root).getPropertyValue('--canvas').trim();
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', color);
  listeners.forEach((listener) => listener());
}

export function watchTheme() {
  applyTheme();
  system.addEventListener('change', applyTheme);
  window.addEventListener('storage', (event) => {
    if (event.key !== key) return;
    chosen = asTheme(event.newValue);
    applyTheme();
  });
}

export function chooseTheme(theme: Theme) {
  chosen = theme;
  savePreference(key, theme);
  applyTheme();
}

export function useTheme() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, currentTheme);
}
