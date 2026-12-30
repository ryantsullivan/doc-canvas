import { useSyncExternalStore } from 'react';

export interface HistoryUi {
  /** The version history panel is open. */
  open: boolean;
  /** The version shown in place of the page, if any. */
  viewing: string | null;
  /** Bumped when the history changes here (a restore adds a snapshot), so the list reads it again. */
  revision: number;
}

let state: HistoryUi = { open: false, viewing: null, revision: 0 };
const listeners = new Set<() => void>();

export const historyUi = {
  get: (): HistoryUi => state,
  set(patch: Partial<HistoryUi>): void {
    state = { ...state, ...patch };
    for (const fn of listeners) fn();
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useHistoryUi(): HistoryUi {
  return useSyncExternalStore(historyUi.subscribe, historyUi.get);
}
