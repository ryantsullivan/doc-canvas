import { useSyncExternalStore } from 'react';
import type { Editor } from '@tiptap/core';
import type * as Y from 'yjs';
import { lastStep, undoManagerOf, type OwnStep } from '../../lib/pageSteps';

/**
 * The last time the person accepted something of Claude's, while Claude has changed nothing since. Undo
 * Claude then starts with it: what was accepted is what Claude did last, as the person sees it.
 */
let accepted: { editor: Editor; step: OwnStep } | null = null;
const listeners = new Set<() => void>();

function set(next: typeof accepted) {
  accepted = next;
  for (const fn of listeners) fn();
}

/** Called right after the step that accepted it. */
export function noteAccepted(editor: Editor): void {
  const manager = undoManagerOf(editor);
  const step = manager && lastStep(manager);
  if (!step) return;
  const text = manager.scope[0]!;
  const onChange = (tr: Y.Transaction) => {
    if (accepted?.step === step && (tr.local || !tr.changedParentTypes.has(text as never))) return;
    manager.doc.off('afterTransaction', onChange);
    if (accepted?.step === step) set(null);
  };
  manager.doc.on('afterTransaction', onChange);
  set({ editor, step });
}

/** What Undo Claude has to do with it: take it back, or say that it stays. */
export function acceptedOf(editor: Editor | null): 'next' | 'stays' | null {
  if (!editor || accepted?.editor !== editor) return null;
  return accepted.step.isNext() ? 'next' : accepted.step.isUndone() ? null : 'stays';
}

export function useAccepted(editor: Editor | null, ydoc: Y.Doc): 'next' | 'stays' | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      ydoc.on('afterTransaction', fn);
      return () => {
        listeners.delete(fn);
        ydoc.off('afterTransaction', fn);
      };
    },
    () => acceptedOf(editor),
  );
}
