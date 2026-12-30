import type { Editor } from '@tiptap/core';
import { ySyncPluginKey, yUndoPluginKey } from '@tiptap/y-tiptap';
import type * as Y from 'yjs';

/**
 * Something the person did here that is kept outside the document, such as a label in a diagram's
 * module or a restored version. Undo and redo reach it in its turn, like any edit of the text.
 */
export interface PageStep {
  /** `ydoc` is the document as it is open then: another session may have taken it over. */
  undo: (ydoc: Y.Doc) => void;
  redo: (ydoc: Y.Doc) => void;
}

/** The shared map with the number of each page's last step. */
export const PAGE_STEPS = 'pageSteps';

const steps = new Map<number, PageStep>();
const watched = new WeakSet<Y.UndoManager>();
let last = 0;

/**
 * Adds a step that has just been done to what the person can undo. The shared document holds only its
 * number, in a map nothing else reads, because the undo manager follows shared types alone.
 */
export function addPageStep(editor: Editor, ydoc: Y.Doc, step: PageStep): OwnStep | null {
  const manager = undoManagerOf(editor);
  if (!manager) return null;
  const map = ydoc.getMap<number>(PAGE_STEPS);
  const key = String(ydoc.clientID);
  if (!watched.has(manager)) {
    watched.add(manager);
    manager.addToScope(map);
    map.observe((event, transaction) => {
      const change = event.changes.keys.get(key);
      if (!change || transaction.origin !== manager) return;
      if (manager.undoing) steps.get(change.oldValue as number)?.undo(ydoc);
      else if (manager.redoing) steps.get(map.get(key) ?? 0)?.redo(ydoc);
    });
  }
  const n = ++last;
  steps.set(n, step);
  return asOneStep(editor, () => ydoc.transact(() => map.set(key, n), ySyncPluginKey));
}

/** A step that the person has just done. */
export interface OwnStep {
  /** Whether it is still the next one to undo. */
  isNext(): boolean;
  /** Whether undo has taken it back. */
  isUndone(): boolean;
  /** Calls `fn` when undo takes it back. */
  onUndone(fn: () => void): void;
}

export const pageStep = (n: number | undefined): PageStep | undefined => steps.get(n ?? 0);

export function undoManagerOf(editor: Editor): Y.UndoManager | undefined {
  return (yUndoPluginKey.getState(editor.state) as { undoManager?: Y.UndoManager } | undefined)
    ?.undoManager;
}

/**
 * Does something as one step of its own to undo. `types` are shared types besides the text that it
 * changes, which undo then follows too.
 */
export function asOneStep(
  editor: Editor,
  run: () => void,
  types: Y.Map<any>[] = [], // eslint-disable-line @typescript-eslint/no-explicit-any,
): OwnStep | null {
  const manager = undoManagerOf(editor);
  if (types.length) manager?.addToScope(types);
  manager?.stopCapturing();
  run();
  manager?.stopCapturing();
  return manager ? lastStep(manager) : null;
}

type StackItem = Y.UndoManager['undoStack'][number];

export function lastStep(manager: Y.UndoManager): OwnStep | null {
  const step = manager.undoStack.at(-1);
  if (!step) return null;
  return {
    isNext: () => manager.undoStack.at(-1) === step,
    isUndone: () => !manager.undoStack.includes(step),
    onUndone(fn) {
      const onPopped = ({ stackItem }: { stackItem: StackItem }) => {
        if (stackItem !== step) return;
        manager.off('stack-item-popped', onPopped);
        fn();
      };
      manager.on('stack-item-popped', onPopped);
    },
  };
}

/** How long the change may take to arrive after its answer. */
const ARRIVES_MS = 3000;

/**
 * Has the studio change the document for the person, as a step to undo like any edit made here.
 * `ask` gives the studio `mark`, which comes back in `restored` of the document's meta together with the
 * change. The step is null when the change was not seen here.
 */
export async function asStudioStep<T>(
  editor: Editor,
  { ydoc, provider, meta }: { ydoc: Y.Doc; provider: object; meta: Y.Map<unknown> },
  ask: (mark: string) => Promise<T>,
): Promise<{ answer: T; step: OwnStep | null }> {
  const mark = `${ydoc.clientID}-${++last}`;
  const manager = undoManagerOf(editor);
  if (!manager) return { answer: await ask(mark), step: null };
  const wasCaptured = manager.captureTransaction;
  let arrived = (_step: OwnStep | null) => {};
  const change = new Promise<OwnStep | null>((resolve) => (arrived = resolve));
  // Only this one change of all that come from the studio. The front matter goes with the text.
  manager.captureTransaction = (tr) => {
    if (tr.origin !== provider) return wasCaptured(tr);
    if (!tr.changed.get(meta as never)?.has('restored') || meta.get('restored') !== mark)
      return false;
    manager.stopCapturing();
    return true;
  };
  manager.trackedOrigins.add(provider);
  manager.addToScope(meta);
  const onAdded = ({ origin }: { origin: unknown }) => {
    if (origin !== provider) return;
    manager.stopCapturing();
    arrived(lastStep(manager));
  };
  manager.on('stack-item-added', onAdded);
  try {
    const answer = await ask(mark);
    const timer = setTimeout(() => arrived(null), ARRIVES_MS);
    const step = await change;
    clearTimeout(timer);
    return { answer, step };
  } finally {
    manager.off('stack-item-added', onAdded);
    manager.trackedOrigins.delete(provider);
    manager.captureTransaction = wasCaptured;
  }
}
