import { Extension } from '@tiptap/core';
import { Plugin, type EditorState, type Transaction } from '@tiptap/pm/state';
import { ReplaceStep } from '@tiptap/pm/transform';
import { ySyncPluginKey, yUndoPluginKey } from '@tiptap/y-tiptap';

/** After this many letters, or this long, the next word starts a step of its own. */
const LETTERS = 40;
const TIME_MS = 3000;

interface Run {
  /** What the person is doing: typing words, or taking some out. */
  kind: 'type' | 'delete' | 'other';
  /** Where the next letter goes when they go on. */
  at: number;
  letters: number;
  since: number;
}

/**
 * How much one undo takes back. The undo manager starts a step after a pause, so what someone types
 * without one would go all at once. A new paragraph, a few words more, going from typing to deleting
 * and going on elsewhere start a step too.
 */
export const UndoSteps = Extension.create({
  name: 'dcUndoSteps',
  addProseMirrorPlugins() {
    let run: Run | null = null;
    /** Before the change reaches the shared document, where it joins the step that is open then. */
    const follow = (tr: Transaction, state: EditorState) => {
      if (tr.getMeta(ySyncPluginKey) || tr.getMeta('appendedTransaction')) {
        // Someone else's change, or one that follows from the person's: only the place moves.
        if (run) run.at = tr.mapping.map(run.at);
        return;
      }
      const next = read(tr);
      if (!run || startsStep(run, next, tr)) {
        const undo = yUndoPluginKey.getState(state) as
          { undoManager?: { stopCapturing(): void } } | undefined;
        if (run) undo?.undoManager?.stopCapturing();
        run = next;
      } else run = { ...next, letters: run.letters + next.letters, since: run.since };
    };
    return [
      new Plugin({
        // Not `filterTransaction`, which cannot tell a change that follows from another.
        state: {
          init: () => null,
          apply(tr, _value, state) {
            if (tr.docChanged) follow(tr, state);
            return null;
          },
        },
      }),
    ];
  },
});

function read(tr: Transaction): Run {
  const [step] = tr.steps;
  const since = Date.now();
  if (tr.steps.length !== 1 || !(step instanceof ReplaceStep))
    return { kind: 'other', at: tr.selection.head, letters: 0, since };
  const { from, to, slice } = step;
  const text = slice.content.textBetween(0, slice.content.size, ' ');
  if (from === to && !slice.openStart && text)
    return { kind: 'type', at: from + slice.size, letters: text.length, since };
  if (from < to && !slice.size) return { kind: 'delete', at: from, letters: 0, since };
  return { kind: 'other', at: tr.selection.head, letters: 0, since };
}

function startsStep(run: Run, next: Run, tr: Transaction): boolean {
  // An input method writes its words over and over.
  if (tr.getMeta('composition') !== undefined) return false;
  const step = tr.steps[0];
  if (!(step instanceof ReplaceStep)) return false;
  if (step.from === step.to && step.slice.openStart) return true;
  if (next.kind === 'other' || run.kind === 'other') return false;
  if (next.kind !== run.kind || step.from !== (next.kind === 'type' ? run.at : step.from))
    return true;
  if (next.kind === 'delete')
    return Math.min(Math.abs(step.to - run.at), Math.abs(step.from - run.at)) > 0;
  const isWord = /\s/.test(
    tr.docs[0]!.textBetween(Math.max(0, step.from - 1), step.from, ' ', ' '),
  );
  return isWord && (run.letters >= LETTERS || next.since - run.since > TIME_MS);
}
