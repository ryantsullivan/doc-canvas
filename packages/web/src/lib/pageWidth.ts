import { useSyncExternalStore } from 'react';

export type PageWidth = 'standard' | 'wide';
const KEY = 'doc-canvas:page-width';
const listeners = new Set<() => void>();

function read(): PageWidth {
  try {
    return localStorage.getItem(KEY) === 'wide' ? 'wide' : 'standard';
  } catch {
    return 'standard';
  }
}

let current: PageWidth = typeof localStorage === 'undefined' ? 'standard' : read();

/** Standard keeps a comfortable line length; Wide lets the text fill the space between the rails. */
export function setPageWidth(width: PageWidth): void {
  current = width;
  try {
    if (width === 'wide') localStorage.setItem(KEY, 'wide');
    else localStorage.removeItem(KEY);
  } catch {
    // Storage may be unavailable; the choice then lasts for this page only.
  }
  for (const fn of listeners) fn();
}

export function usePageWidth(): PageWidth {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => current,
  );
}
