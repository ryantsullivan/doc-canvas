import { useSyncExternalStore } from 'react';
import type { Editor } from '@tiptap/core';

/**
 * Every action in the canvas is a command: the command menu lists them, toolbars and menus run them
 * by id, and each may carry a key. Features register their commands when they mount, so the
 * bubble toolbar can offer "Comment" without importing the comments feature.
 */
export interface Command {
  /** Stable id, such as `format.bold`, `comment.add`, `claude.ask`. */
  id: string;
  title: string;
  /** Grouping in the command menu: Format, Insert, Review, Claude, View, Navigate. */
  group: string;
  /** Tiptap-style keys ("Mod-Shift-K"), shown as a hint. Features bind the keys themselves. */
  shortcut?: string;
  /** Extra words the command menu matches on. */
  keywords?: string[];
  /** Hidden from the command menu when this returns false. */
  when?: (editor: Editor) => boolean;
  run: (editor: Editor) => void;
}

const commands = new Map<string, Command>();
const listeners = new Set<() => void>();
let snapshot: Command[] = [];

function emit() {
  snapshot = [...commands.values()];
  for (const fn of listeners) fn();
}

/** Registers commands; returns a function that removes them again. */
export function registerCommands(list: Command[]): () => void {
  for (const c of list) commands.set(c.id, c);
  emit();
  return () => {
    for (const c of list) if (commands.get(c.id) === c) commands.delete(c.id);
    emit();
  };
}

/** Runs a command by id; returns false when no such command is registered or it does not apply. */
export function runCommand(id: string, editor: Editor): boolean {
  const c = commands.get(id);
  if (!c || (c.when && !c.when(editor))) return false;
  c.run(editor);
  return true;
}

/** Every registered command right now, outside React. */
export function getCommands(): Command[] {
  return snapshot;
}

export function hasCommand(id: string): boolean {
  return commands.has(id);
}

export function useCommands(): Command[] {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => snapshot,
  );
}
