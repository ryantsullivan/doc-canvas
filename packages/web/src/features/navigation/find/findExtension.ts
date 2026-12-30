import { scrollToPos } from '../../../lib/scrollToPos';
import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { yUndoPluginKey } from '@tiptap/y-tiptap';
import { findMatches, matchIndexFrom, type FindOptions, type Match } from './match';

export interface FindState extends FindOptions {
  query: string;
  matches: Match[];
  /** The current match, or -1. */
  index: number;
  decorations: DecorationSet;
}

type FindPatch = Partial<Pick<FindState, 'query' | 'caseSensitive' | 'wholeWord' | 'index'>>;

export const findKey = new PluginKey<FindState>('dcFind');

function build(state: EditorState, prev: FindState, patch: FindPatch | undefined): FindState {
  const next = { ...prev, ...patch };
  const searchChanged =
    !!patch &&
    (patch.query !== undefined ||
      patch.caseSensitive !== undefined ||
      patch.wholeWord !== undefined);
  next.matches = findMatches(state.doc, next.query, next);
  if (searchChanged) {
    next.index = matchIndexFrom(next.matches, state.selection.from);
  } else if (patch?.index === undefined) {
    // The doc changed: stay on the match nearest the old current one.
    const old = prev.matches[prev.index];
    next.index = old ? matchIndexFrom(next.matches, old.from) : next.matches.length ? 0 : -1;
  }
  if (next.index >= next.matches.length) next.index = next.matches.length ? 0 : -1;
  next.decorations = DecorationSet.create(
    state.doc,
    next.matches.map((m, i) =>
      Decoration.inline(m.from, m.to, {
        class: i === next.index ? 'dc-find-match dc-find-current' : 'dc-find-match',
      }),
    ),
  );
  return next;
}

/** Find and replace: matches as decorations, with the current match drawn more strongly. */
export const FindReplace = Extension.create({
  name: 'dcFindReplace',
  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: findKey,
        state: {
          init: () => ({
            query: '',
            caseSensitive: false,
            wholeWord: false,
            matches: [],
            index: -1,
            decorations: DecorationSet.empty,
          }),
          apply(tr, prev, _old, state) {
            const patch = tr.getMeta(findKey) as FindPatch | undefined;
            if (!patch && !tr.docChanged) return prev;
            if (!patch && !prev.query) return prev;
            return build(state, prev, patch);
          },
        },
        props: {
          decorations: (state) => findKey.getState(state)?.decorations,
        },
      }),
    ];
  },
});

export function getFind(editor: Editor): FindState | undefined {
  return findKey.getState(editor.state);
}

/** Selects the current match in the editor, without moving focus, and scrolls it into view. */
function selectCurrent(editor: Editor) {
  const s = getFind(editor);
  const m = s?.matches[s.index];
  if (!m) return;
  const { tr } = editor.state;
  tr.setSelection(TextSelection.create(tr.doc, m.from, m.to));
  tr.setMeta('addToHistory', false);
  editor.view.dispatch(tr);
  scrollToPos(editor, m.from);
}

export function setFind(editor: Editor, patch: FindPatch): void {
  editor.view.dispatch(editor.state.tr.setMeta(findKey, patch));
  selectCurrent(editor);
}

export function stepFind(editor: Editor, dir: 1 | -1): void {
  const s = getFind(editor);
  if (!s || !s.matches.length) return;
  const n = s.matches.length;
  setFind(editor, { index: (s.index + dir + n) % n });
}

/**
 * Ends the current undo step, so a replace is never merged with typing (or another replace) that
 * happened just before or after it.
 */
function undoBoundary(editor: Editor) {
  yUndoPluginKey.getState(editor.state)?.undoManager?.stopCapturing();
}

/** Replaces the current match and moves to the next one. */
export function replaceCurrent(editor: Editor, replacement: string): void {
  const s = getFind(editor);
  const m = s?.matches[s.index];
  if (!s || !m) return;
  const tr = editor.state.tr;
  if (replacement) tr.insertText(replacement, m.from, m.to);
  else tr.delete(m.from, m.to);
  const after = m.from + replacement.length;
  tr.setMeta(findKey, { index: -1 });
  undoBoundary(editor);
  editor.view.dispatch(tr);
  undoBoundary(editor);
  const next = getFind(editor);
  if (next?.matches.length) {
    setFind(editor, { index: matchIndexFrom(next.matches, after) });
  } else {
    editor.view.dispatch(editor.state.tr.setMeta(findKey, { index: -1 }));
  }
}

/** Replaces every match in one transaction, so a single undo brings them all back. */
export function replaceAll(editor: Editor, replacement: string): number {
  const s = getFind(editor);
  if (!s?.matches.length) return 0;
  const tr = editor.state.tr;
  for (const m of [...s.matches].reverse()) {
    if (replacement) tr.insertText(replacement, m.from, m.to);
    else tr.delete(m.from, m.to);
  }
  undoBoundary(editor);
  editor.view.dispatch(tr);
  undoBoundary(editor);
  return s.matches.length;
}
