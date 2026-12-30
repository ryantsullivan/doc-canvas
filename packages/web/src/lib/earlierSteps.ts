import type { Editor } from '@tiptap/core';
import * as Y from 'yjs';
import { Y_KEYS } from '@doc-canvas/core';
import { bringOver, copyOf, type DocCopy } from './carryOver';
import { PAGE_STEPS, addPageStep, pageStep, type PageStep } from './pageSteps';

/** How far back undo goes in a document that another session has opened, and how long to look for it. */
const MOST = 60;
const LOOK_MS = 400;

/**
 * What `manager` could undo in `ydoc`, the last first, as steps for another copy of the document. That
 * copy shares no history with this one, so each step is kept as what it changes in the blocks.
 */
export function earlierSteps(ydoc: Y.Doc, manager: Y.UndoManager): PageStep[] {
  if (!manager.undoStack.length) return [];
  // The steps are undone in a copy that nothing shows or saves.
  const copy = new Y.Doc({ gc: false });
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc));
  const marks = copy.getMap<number>(PAGE_STEPS);
  const own = String(ydoc.clientID);
  const undo = new Y.UndoManager(
    [
      copy.getXmlFragment(Y_KEYS.FRAGMENT),
      copy.getMap(Y_KEYS.THREADS),
      copy.getMap(Y_KEYS.SUGGESTIONS),
      marks,
    ] as Y.AbstractType<unknown>[],
    { deleteFilter: manager.deleteFilter },
  );
  undo.undoStack = [...manager.undoStack];
  const steps: PageStep[] = [];
  const until = Date.now() + LOOK_MS;
  let now = copyOf(copy);
  while (undo.undoStack.length && steps.length < MOST && Date.now() < until) {
    const mark = marks.get(own);
    if (!undo.undo()) break;
    const known = marks.get(own) === mark ? undefined : pageStep(mark);
    const before = copyOf(copy, now);
    steps.push(known ?? between(before, now));
    now = before;
  }
  undo.destroy();
  copy.destroy();
  return steps;
}

function between(before: DocCopy, after: DocCopy): PageStep {
  return {
    undo: (ydoc) => bringOver(after, before, ydoc, 'untouched'),
    redo: (ydoc) => bringOver(before, after, ydoc, 'untouched'),
  };
}

/** Lets undo in `editor` go on with `steps`, the last first. */
export function goOnWith(editor: Editor, ydoc: Y.Doc, steps: PageStep[]): void {
  for (const step of steps.toReversed()) addPageStep(editor, ydoc, step);
}
