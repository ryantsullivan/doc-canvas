import type { Editor } from '@tiptap/core';
import { Selection, type Transaction } from '@tiptap/pm/state';
import { yUndoPluginKey } from '@tiptap/y-tiptap';
import {
  acceptSuggestion,
  listSuggestions,
  rejectSuggestion,
  settleAll,
  type SuggestionSummary,
} from '@doc-canvas/core';
import { announce } from '../../lib/announce';
import { notify } from '../../lib/notice';
import { scrollToPos } from '../../lib/scrollToPos';
import { shownName } from '../../lib/user';
import { noteRejected } from '../style/rejected';
import { noteAccepted } from './accepted';
import { SKIP_TRACKING } from './tracking';
import { activeSuggestion, editMode, openPath, reading } from './store';

/** Claude's author key on suggestion marks; a person's is their name. */
export const CLAUDE_KEY = 'claude';

export function authorLabel(author: string): string {
  if (author === CLAUDE_KEY) return 'AI';
  return shownName(author);
}

/**
 * Applies a review change as exactly one undo step: the undo manager stops merging before and after,
 * so a quick accept right after typing does not fold into the typing.
 */
function asOneStep(editor: Editor, change: (tr: Transaction) => void): void {
  const undo = (
    yUndoPluginKey.getState(editor.state) as { undoManager?: { stopCapturing(): void } } | undefined
  )?.undoManager;
  undo?.stopCapturing();
  const tr = editor.state.tr;
  change(tr);
  if (!tr.docChanged) return;
  tr.setMeta(SKIP_TRACKING, true);
  editor.view.dispatch(tr);
  undo?.stopCapturing();
}

/** By key or command: decides on a suggestion and goes on to the next, as the buttons on the cards do. */
export function settleAndStep(editor: Editor, how: 'accept' | 'reject', id: string): void {
  if (how === 'accept') acceptOne(editor, id);
  else rejectOne(editor, id);
  const done = how === 'accept' ? 'Accepted.' : 'Rejected.';
  if (hasSuggestionsOf(editor)) step(editor, 1, `${done} `);
}

export function acceptOne(editor: Editor, id: string): void {
  const isClaudes = listSuggestions(editor.state.doc).some(
    (s) => s.id === id && s.author === CLAUDE_KEY,
  );
  asOneStep(editor, (tr) => acceptSuggestion(tr, id));
  if (isClaudes) noteAccepted(editor);
  if (activeSuggestion.get() === id) activeSuggestion.set(null);
  announce('Suggestion accepted.');
}

export function rejectOne(editor: Editor, id: string): void {
  const rejected = claudes(editor).filter((s) => s.id === id);
  asOneStep(editor, (tr) => rejectSuggestion(tr, id));
  noteRejected(openPath(), rejected);
  if (activeSuggestion.get() === id) activeSuggestion.set(null);
  announce('Suggestion rejected.');
}

const claudes = (editor: Editor) =>
  listSuggestions(editor.state.doc).filter((s) => s.author === CLAUDE_KEY);

/** Accepts or rejects every open suggestion, or every one by `author` (see `authorKey`). */
export function settle(editor: Editor, how: 'accept' | 'reject', author?: string): number {
  const rejected = how === 'reject' ? claudes(editor) : [];
  const count = listSuggestions(editor.state.doc).filter(
    (s) => author === undefined || s.author === author,
  ).length;
  if (!count) return 0;
  const ofClaude = how === 'accept' && hasSuggestionsOf(editor, CLAUDE_KEY);
  asOneStep(editor, (tr) => settleAll(tr, how, author));
  if (author === undefined || author === CLAUDE_KEY) noteRejected(openPath(), rejected);
  if (ofClaude && (author === undefined || author === CLAUDE_KEY)) noteAccepted(editor);
  activeSuggestion.set(null);
  const what = count === 1 ? '1 suggestion' : `${count} suggestions`;
  const whose = author === undefined ? '' : ` from ${authorLabel(author)}`;
  announce(`${how === 'accept' ? 'Accepted' : 'Rejected'} ${what}${whose}.`);
  // The button that was pressed goes with the last suggestion, and the page takes the keys.
  if (!hasSuggestionsOf(editor)) {
    const focus = () => !editor.isDestroyed && editor.view.focus();
    focus();
    // A menu gives them back to its button first.
    setTimeout(() => (document.activeElement ?? document.body) === document.body && focus(), 50);
  }
  return count;
}

/** Whether there is a suggestion to accept or reject, of anyone or of one author. */
export const hasSuggestionsOf = (editor: Editor, author?: string): boolean =>
  listSuggestions(editor.state.doc).some((s) => author === undefined || s.author === author);

/**
 * The range under a selection. A selection with width picks the first range it overlaps, so
 * selecting one of two touching suggestions never picks its neighbour. A cursor picks the range it
 * sits inside, then the one that ends at it (the text just typed), then the one that starts at it.
 */
export function rangeAt<T extends { from: number; to: number }>(
  ranges: readonly T[],
  from: number,
  to: number,
): T | undefined {
  if (from < to) return ranges.find((r) => from < r.to && to > r.from);
  return (
    ranges.find((r) => r.from < from && from < r.to) ??
    ranges.find((r) => r.to === from) ??
    ranges.find((r) => r.from === from)
  );
}

/** The suggestion holding the cursor, if any. */
export function suggestionAtCursor(editor: Editor): SuggestionSummary | undefined {
  const { from, to } = editor.state.selection;
  return rangeAt(listSuggestions(editor.state.doc), from, to);
}

export function describe(s: SuggestionSummary & { format?: string }): string {
  const clip = (t: string) => (t.length > 60 ? `${t.slice(0, 57).trimEnd()}…` : t);
  const ins = clip(s.inserted.trim() || s.inserted);
  const del = clip(s.deleted.trim() || s.deleted);
  if (s.format) return `${s.format}: “${ins}”`;
  if (s.inserted && s.deleted) return `Replace “${del}” with “${ins}”`;
  if (s.inserted) return `Add “${ins}”`;
  return `Delete “${del}”`;
}

/**
 * Puts the cursor in a suggestion, scrolls it into view, and makes its card active. Its text is not
 * selected: the toolbar for selected text would lie over it.
 */
export function revealSuggestion(editor: Editor, s: SuggestionSummary, focus = true): void {
  reading.set('changes');
  const { doc, tr } = editor.state;
  tr.setSelection(Selection.near(doc.resolve(Math.min(s.from + 1, s.to))));
  tr.setMeta(SKIP_TRACKING, true);
  editor.view.dispatch(tr);
  activeSuggestion.set(s.id);
  if (focus) editor.view.focus();
  scrollToPos(editor, s.from);
}

/** Moves to the next or previous suggestion after the cursor, wrapping around. */
export function step(editor: Editor, dir: 1 | -1, before = ''): void {
  const list = listSuggestions(editor.state.doc);
  if (!list.length) {
    notify('There are no open suggestions.');
    return;
  }
  const { from, to } = editor.state.selection;
  const current = list.findIndex((s) => s.id === activeSuggestion.get());
  let i: number;
  if (current >= 0) i = (current + dir + list.length) % list.length;
  else if (dir === 1)
    i = Math.max(
      0,
      list.findIndex((s) => s.from >= to),
    );
  else {
    i = list.findLastIndex((s) => s.to <= from);
    if (i < 0) i = list.length - 1;
  }
  const s = list[i]!;
  revealSuggestion(editor, s);
  const reason = s.reason ? ` ${s.reason}.` : '';
  announce(
    `${before}Suggestion ${i + 1} of ${list.length}, from ${authorLabel(s.author)}.${reason} ${describe(s)}.`,
  );
}

export function toggleSuggesting(): void {
  const next = editMode.get() === 'suggesting' ? 'editing' : 'suggesting';
  editMode.set(next);
  announce(
    next === 'suggesting'
      ? 'Suggesting. Your edits become suggestions.'
      : 'Editing. Your edits apply directly.',
  );
}
