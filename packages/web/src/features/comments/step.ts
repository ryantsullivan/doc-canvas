import type { Editor } from '@tiptap/core';
import { Selection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import type * as Y from 'yjs';
import type { CommentThread } from '@doc-canvas/core';
import { notify } from '../../lib/notice';
import { scrollToPos } from '../../lib/scrollToPos';
import { commentRanges, type Range } from './marks';
import { partRanges } from './parts';
import type { CommentsUiStore } from './store';
import { threadsMap } from './threads';

/** Where every thread is: on its words, or on the block or the part of a drawing it is about. */
export function threadRanges(doc: PMNode, threads: readonly CommentThread[]): Map<string, Range> {
  const ranges = commentRanges(doc);
  for (const [id, range] of partRanges(doc, threads)) if (!ranges.has(id)) ranges.set(id, range);
  return ranges;
}

export interface Placed {
  thread: CommentThread;
  /** None when its words are gone. */
  range: Range | undefined;
}

/** The posted threads to go through, in the order of the page; those whose words are gone come last. */
export function inOrder(
  doc: PMNode,
  threads: readonly CommentThread[],
  resolved: boolean,
): Placed[] {
  const ranges = threadRanges(doc, threads);
  return threads
    .filter((t) => t.comments[0]?.body && (resolved || t.status === 'open'))
    .map((thread) => ({ thread, range: ranges.get(thread.id) }))
    .sort((a, b) => (a.range?.from ?? Infinity) - (b.range?.from ?? Infinity) || 0);
}

/** Makes a thread the open one, with the cursor in its words, and brings it into view. */
function revealThread(editor: Editor, store: CommentsUiStore, at: Placed): void {
  const { thread, range } = at;
  if (range) {
    const { doc, tr } = editor.state;
    editor.view.dispatch(tr.setSelection(Selection.near(doc.resolve(range.from), 1)));
    editor.view.focus();
  }
  store.set({ active: thread.id });
  scrollToThread(editor, at);
}

function scrollToThread(editor: Editor, { thread, range }: Placed): void {
  if (range) scrollToPos(editor, range.from);
  else
    requestAnimationFrame(() =>
      document
        .querySelector(`[data-thread="${CSS.escape(thread.id)}"]`)
        ?.scrollIntoView({ block: 'center' }),
    );
}

/** Goes to the next or previous comment from the open one, or from the cursor, and round again. */
export function stepComment(
  editor: Editor,
  ydoc: Y.Doc,
  store: CommentsUiStore,
  dir: 1 | -1,
): void {
  const threads = [...threadsMap(ydoc).values()];
  const list = inOrder(editor.state.doc, threads, store.get().showResolved);
  if (!list.length) {
    notify('There are no open comments.');
    return;
  }
  let at = list.findIndex((p) => p.thread.id === store.get().active);
  if (at >= 0) at += dir;
  else {
    const { from } = editor.state.selection;
    const after = list.findIndex((p) => !p.range || p.range.from >= from);
    at = dir === 1 ? (after < 0 ? 0 : after) : (after < 0 ? list.length : after) - 1;
  }
  revealThread(editor, store, list[(at + list.length) % list.length]!);
}

/** Shows or hides the resolved comments. The first of them comes into view, or nothing seems to happen. */
export function toggleResolved(editor: Editor, ydoc: Y.Doc, store: CommentsUiStore): void {
  const showResolved = !store.get().showResolved;
  store.set({ showResolved });
  if (!showResolved) return;
  const threads = [...threadsMap(ydoc).values()].filter((t) => t.status === 'resolved');
  const [first] = inOrder(editor.state.doc, threads, true);
  if (first) scrollToThread(editor, first);
}
