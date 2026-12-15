import { useSyncExternalStore } from 'react';

/**
 * Per-browser display preferences: colour theme and text size.
 *
 * Kept outside MobX on purpose. They are not business data, they never reach
 * the server, and they have to be applied before React renders anything — a
 * dark-theme user should not see a white flash on every reload.
 */

export type Theme = 'light' | 'dark';
/** 100%, 112.5%, 125%. Three steps: enough to matter, few enough to choose. */
export type TextScale = 'md' | 'lg' | 'xl';

export const TEXT_SCALES: readonly { value: TextScale; label: string; zoom: number }[] = [
  { value: 'md', label: 'Обычный', zoom: 1 },
  { value: 'lg', label: 'Крупный', zoom: 1.125 },
  { value: 'xl', label: 'Очень крупный', zoom: 1.25 },
];

interface Preferences {
  theme: Theme;
  textScale: TextScale;
}

const STORAGE_KEY = 'milliy-guruch:preferences';

function systemTheme(): Theme {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function read(): Preferences {
  const fallback: Preferences = { theme: systemTheme(), textScale: 'md' };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<Preferences>;
    return {
      theme: parsed.theme === 'dark' || parsed.theme === 'light' ? parsed.theme : fallback.theme,
      textScale: TEXT_SCALES.some((s) => s.value === parsed.textScale)
        ? (parsed.textScale as TextScale)
        : 'md',
    };
  } catch {
    return fallback;
  }
}

let current = read();
const listeners = new Set<() => void>();

/** Writes the preferences onto <html>, where the stylesheet reads them. */
function apply(prefs: Preferences) {
  const root = document.documentElement;
  root.dataset.theme = prefs.theme;
  root.dataset.text = prefs.textScale;
  const zoom = TEXT_SCALES.find((s) => s.value === prefs.textScale)?.zoom ?? 1;
  root.style.setProperty('--ui-zoom', String(zoom));
}

function update(patch: Partial<Preferences>) {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Private mode or a full quota: the choice still holds for this visit.
  }
  apply(current);
  listeners.forEach((listener) => listener());
}

/** Call once, before the first render. */
export function initPreferences() {
  apply(current);
}

export function setTheme(theme: Theme) {
  update({ theme });
}

export function setTextScale(textScale: TextScale) {
  update({ textScale });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribe, () => current);
}
