import { useSyncExternalStore } from 'react';
import { announce } from './announce';

/** Something the person can do about a notice while it shows, such as Undo. */
export interface NoticeAction {
  label: string;
  run: () => void;
}

export interface Notice {
  text: string;
  action?: NoticeAction;
}

/**
 * A short line shown over the page for a moment, for what the page itself does not show: a file that
 * was saved, words that were copied, or an action that could not be done.
 */
let current: Notice | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: Notice | null) {
  current = next;
  for (const fn of listeners) fn();
}

/** Messages closer together than this are about one action, and show together. */
const TOGETHER_MS = 1000;
let last = 0;

/** Shows `message` for as long as it takes to read, and reads it to people using a screen reader. */
export function notify(message: string, action?: NoticeAction): void {
  announce(message);
  const now = Date.now();
  const lines = current && now - last < TOGETHER_MS ? current.text.split('\n') : [];
  last = now;
  const text = [...lines.filter((l) => l !== message), message].join('\n');
  clearTimeout(timer);
  // With something to do there has to be time to reach it.
  timer = setTimeout(() => set(null), Math.max(action ? 12_000 : 6000, text.length * 80));
  set({ text, action });
}

/** Takes the notice away, for an action that has now worked: what it said before is no longer so. */
export function clearNotice(): void {
  clearTimeout(timer);
  if (current) set(null);
}

export const currentNotice = (): Notice | null => current;

export function useNotice(): Notice | null {
  return useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, currentNotice);
}
