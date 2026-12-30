import { useSyncExternalStore, type ReactNode } from 'react';

/**
 * The right-click menu. One menu serves the whole canvas: the page, the cards beside it and the
 * outline each say what theirs holds, and `ContextMenu` draws it at the pointer.
 */
export type MenuEntry =
  | {
      label: string;
      /** Its picture, unless it has a tick. */
      icon?: ReactNode;
      run: () => void;
      shortcut?: string;
      disabled?: boolean;
      /** Shows a tick when true, and room for one when false. */
      checked?: boolean;
    }
  | { label: string; icon?: ReactNode; items: MenuEntry[] };

export interface ContextMenuSpec {
  /** What the menu is for, as screen readers name it. */
  label: string;
  /** Groups with a line between them; empty ones are left out. */
  sections: MenuEntry[][];
  /** A quiet line at the end. */
  note?: string;
  /** Puts focus back once the menu closes, before the chosen action runs. */
  restoreFocus?: () => void;
}

export interface OpenContextMenu extends ContextMenuSpec {
  x: number;
  y: number;
  /** Tells one opening from the next. */
  key: number;
}

let current: OpenContextMenu | null = null;
let count = 0;
const listeners = new Set<() => void>();

function set(next: OpenContextMenu | null) {
  current = next;
  for (const fn of listeners) fn();
}

export function openContextMenu(at: { x: number; y: number }, spec: ContextMenuSpec): void {
  const sections = spec.sections.filter((s) => s.length);
  if (!sections.length) return;
  const from = document.activeElement;
  const back = () => {
    if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
  };
  set({ restoreFocus: back, ...spec, sections, ...at, key: ++count });
}

export function closeContextMenu(): void {
  if (current) set(null);
}

export const contextMenuStore = {
  get: () => current,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useContextMenu(): OpenContextMenu | null {
  return useSyncExternalStore(contextMenuStore.subscribe, contextMenuStore.get);
}

function selectedRange(): Range | null {
  const selection = getSelection();
  return selection?.rangeCount && !selection.isCollapsed
    ? selection.getRangeAt(0).cloneRange()
    : null;
}

/** What was selected before the press. On a Mac the press itself then selects the word under it. */
let selectedBefore: Range | null = null;
let lastInput: 'keyboard' | 'pointer' = 'pointer';
let scrolledBefore: ScrollToOptions = {};
if (typeof window !== 'undefined') {
  addEventListener(
    'keydown',
    () => {
      lastInput = 'keyboard';
      scrolledBefore = { left: scrollX, top: scrollY, behavior: 'instant' };
    },
    true,
  );
  addEventListener(
    'pointerdown',
    () => {
      lastInput = 'pointer';
      selectedBefore = selectedRange();
    },
    true,
  );
}

const onSelectedWords = (e: MouseEvent) =>
  [...(selectedBefore?.getClientRects() ?? [])].some(
    (r) =>
      e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom,
  );

/** Whether a `contextmenu` event came from the menu key or Shift-F10 rather than the pointer. */
export function fromKeyboard(): boolean {
  return lastInput === 'keyboard';
}

/** Chrome scrolls to the top of what has focus before it opens a menu from the keyboard: takes that back. */
export function stayInPlace(): void {
  if (fromKeyboard()) scrollTo(scrolledBefore);
}

/**
 * Whether a right-click should open the canvas's own menu. The browser keeps its menu in text
 * fields, on a long press, and while Shift is held, which is the way to its spelling suggestions.
 */
export function wantsContextMenu(e: MouseEvent): boolean {
  if (e.shiftKey && !fromKeyboard()) return false;
  if ('pointerType' in e && e.pointerType === 'touch') return false;
  return !(e.target instanceof Element && e.target.closest('input, textarea, select'));
}

/** For a card or a list item: opens `spec`'s menu there, unless the browser's own one fits better. */
export function onContextMenu(
  e: { nativeEvent: MouseEvent; currentTarget: Element },
  spec: () => ContextMenuSpec,
): void {
  menuOn(e.nativeEvent, e.currentTarget, spec);
}

/** The same for any element, from a plain event. */
export function menuOn(e: MouseEvent, on: Element, spec: () => ContextMenuSpec): void {
  if (!wantsContextMenu(e)) return;
  const { target } = e;
  // A link keeps "Open in new tab", and selected words in a comment keep "Copy".
  if (target instanceof Element && target.closest('a[href]')) return;
  if (fromKeyboard() ? selectedRange()?.intersectsNode(on) : onSelectedWords(e)) return;
  e.preventDefault();
  stayInPlace();
  const box = on.getBoundingClientRect();
  const at = fromKeyboard()
    ? { x: box.left + 12, y: box.top + 12 }
    : { x: e.clientX, y: e.clientY };
  openContextMenu(at, spec());
}
