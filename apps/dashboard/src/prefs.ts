import { useCallback, useState } from 'react';

const KEY = 'reflex.ui.';

function read<T>(name: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(KEY + name);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export type Theme = 'dark' | 'light';

/** Black like the landing page, unless light was picked here. */
export function applyTheme(theme: Theme = read<Theme>('theme', 'dark')): void {
  document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
}

/** A small preference that survives reloads (unit, sort, filters, theme). */
export function usePref<T>(name: string, fallback: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => read(name, fallback));
  const set = useCallback(
    (v: T) => {
      setValue(v);
      try {
        localStorage.setItem(KEY + name, JSON.stringify(v));
      } catch {}
    },
    [name],
  );
  return [value, set];
}
