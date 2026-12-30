import { useCallback, useEffect } from 'react';
import { useCurrentEditor, useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { UndoManager, type Transaction, type YMapEvent } from 'yjs';
import type { Node as PMNode } from '@tiptap/pm/model';
import { ySyncPluginKey, yUndoPluginKey } from '@tiptap/y-tiptap';
import { useSession } from '../editor/Editor';
import { SKIP_TRACKING, frontmatterField, withTitle } from '@doc-canvas/core';
import type { DocSession } from '../lib/session';
import { useDocMeta } from '../features/suggestions/hooks';
import { useEditMode } from '../features/suggestions/store';

/** The doc's meta key for the last rename from this page, which undo and redo go by. */
const RENAMED = 'renamed';

/**
 * The doc's title, and a way to change it where it is written: the title in its front matter, with a
 * heading that says the same, or else its first heading, which a doc without one is given.
 */
export function useTitle(): {
  title: string;
  /** Null where the title cannot be changed: a suggestion has no place in the front matter. */
  rename: ((title: string) => void) | null;
} {
  const { editor } = useCurrentEditor();
  const session = useSession();
  const [frontmatter] = useDocMeta('frontmatter', null);
  const heading = useEditorState({
    editor,
    selector: ({ editor: e }) => (e ? firstHeading(e.state.doc) : null)?.text ?? '',
  });
  const rename = useCallback(
    (title: string) => {
      if (editor) renameDoc(editor, session, title);
    },
    [editor, session],
  );
  const suggesting = useEditMode() === 'suggesting';
  const given = frontmatterField(frontmatter, 'title');
  useEffect(() => followUndo(session), [session]);
  return {
    title: given || heading || fileName(session.path),
    rename: given && suggesting ? null : rename,
  };
}

/** The doc's name in the browser tab, where the icon says which canvas it is. */
export function useTabTitle(): void {
  const { title } = useTitle();
  useEffect(() => {
    document.title = title;
  }, [title]);
}

interface Renamed {
  from: string;
  to: string;
}

/**
 * Undo and redo of a rename. The front matter is one value, which the studio may have written since for
 * another reason, so its title is set again in what is there now instead of taking the old value back.
 */
function followUndo({ meta }: DocSession): () => void {
  const observer = (event: YMapEvent<unknown>, { origin }: Transaction) => {
    const change = event.changes.keys.get(RENAMED);
    if (!change || !(origin instanceof UndoManager)) return;
    const to = origin.undoing
      ? (change.oldValue as Renamed | undefined)?.from
      : (meta.get(RENAMED) as Renamed | undefined)?.to;
    const now = meta.get('frontmatter') as string | null;
    if (to && now && frontmatterField(now, 'title') !== to)
      meta.set('frontmatter', withTitle(now, to));
  };
  meta.observe(observer);
  return () => meta.unobserve(observer);
}

interface Heading {
  text: string;
  /** Where each character of the text is. */
  at: number[];
}

/** The first top heading, without the words a suggestion takes out. */
export function firstHeading(doc: PMNode): Heading | null {
  let found: Heading | null = null;
  doc.forEach((node, offset) => {
    if (found || node.type.name !== 'heading' || node.attrs.level !== 1) return;
    const at: number[] = [];
    let text = '';
    node.descendants((child, pos) => {
      if (!child.isText || child.marks.some((m) => m.type.name === 'suggestionDelete')) return;
      for (let i = 0; i < child.text!.length; i++) at.push(offset + 1 + pos + i);
      text += child.text;
    });
    const trimmed = text.trim();
    const from = text.indexOf(trimmed);
    if (trimmed) found = { text: trimmed, at: at.slice(from, from + trimmed.length) };
  });
  return found;
}

/** Whether a suggestion to change the first top heading is still open. */
export function hasSuggestedTitle(doc: PMNode): boolean {
  let first: PMNode | null = null;
  doc.forEach((node) => {
    if (!first && node.type.name === 'heading' && node.attrs.level === 1) first = node;
  });
  let suggested = false;
  (first as PMNode | null)?.descendants((child) => {
    suggested ||= child.marks.some((mark) => mark.type.name.startsWith('suggestion'));
  });
  return suggested;
}

/**
 * Gives the doc another title, as one step to undo. With `direct` it is never a suggestion, whatever the
 * page suggests.
 */
export function renameDoc(
  editor: Editor,
  session: DocSession,
  title: string,
  { direct = false } = {},
): void {
  const undo = yUndoPluginKey.getState(editor.state)?.undoManager;
  undo?.stopCapturing();
  const frontmatter = (session.meta.get('frontmatter') as string | null | undefined) ?? null;
  const given = frontmatterField(frontmatter, 'title');
  const heading = firstHeading(editor.state.doc);
  if (frontmatter && given) {
    // The front matter is not in the page, so undo is told to follow it too.
    undo?.addToScope(session.meta);
    session.ydoc.transact(() => {
      session.meta.set(RENAMED, { from: given, to: title } satisfies Renamed);
      session.meta.set('frontmatter', withTitle(frontmatter, title));
    }, ySyncPluginKey);
  }
  // A heading that says the same as the front matter goes with it.
  if (!given || heading?.text === given) {
    const { tr, schema } = editor.state;
    if (heading) {
      const { text, at } = heading;
      const { from, cut } = difference(text, title);
      const added = title.slice(from, title.length - cut);
      const runs = runsOf(at.slice(from, at.length - cut));
      // What stands between the words and is not text, such as a formula, stays.
      for (const run of runs.slice(1).reverse()) tr.delete(run.from, run.to);
      const start = from < at.length ? at[from]! : at.at(-1)! + 1;
      const end = runs[0]?.to ?? start;
      if (added) tr.insertText(added, start, end);
      else tr.delete(start, end);
    } else {
      tr.insert(0, schema.nodes.heading!.create({ level: 1 }, schema.text(title)));
    }
    if (direct) tr.setMeta(SKIP_TRACKING, true);
    editor.view.dispatch(tr);
  }
  undo?.stopCapturing();
}

/**
 * Where two texts differ: how much they share at the start and at the end. Only that part of a heading
 * changes, so comments and formatting on the other words stay. A character is never cut in half.
 */
export function difference(a: string, b: string): { from: number; cut: number } {
  const most = Math.min(a.length, b.length);
  let from = 0;
  while (from < most && a[from] === b[from]) from++;
  // The first half of a character, whose second half differs.
  if (/[\uD800-\uDBFF]/.test(a[from - 1] ?? '')) from--;
  let cut = 0;
  while (cut < most - from && a.at(-1 - cut) === b.at(-1 - cut)) cut++;
  // The second half of a character, whose first half differs.
  if (cut && /[\uDC00-\uDFFF]/.test(a.at(-cut)!)) cut--;
  return { from, cut };
}

/** Positions that follow one another, as ranges. */
function runsOf(at: number[]): { from: number; to: number }[] {
  const runs: { from: number; to: number }[] = [];
  for (const pos of at) {
    const last = runs.at(-1);
    if (last?.to === pos) last.to++;
    else runs.push({ from: pos, to: pos + 1 });
  }
  return runs;
}

function fileName(path: string): string {
  return (
    path
      .split('/')
      .pop()
      ?.replace(/\.(md|markdown)$/i, '') || path
  );
}
