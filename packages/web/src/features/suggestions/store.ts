import { useSyncExternalStore } from 'react';

/** A tiny observable value, shared by the editor plugin and the React UI. */
function observable<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      if (Object.is(next, value)) return;
      value = next;
      for (const fn of listeners) fn();
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export type EditMode = 'editing' | 'suggesting';

/** The document in the address. */
export const openPath = (): string =>
  new URLSearchParams(globalThis.location?.search).get('doc') ?? '';

/** Keeps the mode for a document that the page went on to without a reload. */
export const keepMode = () => saveMode();

/** For the document in this tab: a reload keeps the mode, and another tab starts in Editing. */
const modeKey = () => `dc-suggesting:${openPath()}`;

function savedMode(): EditMode {
  try {
    return sessionStorage.getItem(modeKey()) ? 'suggesting' : 'editing';
  } catch {
    return 'editing';
  }
}

/** Whether the person's own edits apply directly or become suggestions. Per page, not per doc. */
export const editMode = observable<EditMode>(savedMode());
function saveMode() {
  try {
    if (editMode.get() === 'suggesting') sessionStorage.setItem(modeKey(), '1');
    else sessionStorage.removeItem(modeKey());
  } catch {
    // A browser may refuse to keep anything; the mode still holds until the page closes.
  }
}
editMode.subscribe(saveMode);

/** How the page is read while suggestions are open: with what changes, as it would be, or as it was. */
export type Reading = 'changes' | 'new' | 'old';
export const reading = observable<Reading>('changes');

export function useReading(): Reading {
  return useSyncExternalStore(reading.subscribe, reading.get);
}

/** The suggestion the person is working on: its card is focused or the cursor is in its text. */
export const activeSuggestion = observable<string | null>(null);

/**
 * The suggestion under the pointer. It is highlighted like the active one, but it never moves the
 * rail: cards stay where they are while the pointer passes over them.
 */
export const hoveredSuggestion = observable<string | null>(null);

export function useEditMode(): EditMode {
  return useSyncExternalStore(editMode.subscribe, editMode.get);
}

export function useActiveSuggestion(): string | null {
  return useSyncExternalStore(activeSuggestion.subscribe, activeSuggestion.get);
}

export function useHoveredSuggestion(): string | null {
  return useSyncExternalStore(hoveredSuggestion.subscribe, hoveredSuggestion.get);
}
