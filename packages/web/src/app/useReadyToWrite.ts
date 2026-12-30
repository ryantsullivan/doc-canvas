import { useEffect } from 'react';
import { TextSelection } from '@tiptap/pm/state';
import { useCurrentEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { justMade } from '@canvas/design';
import { useSession } from '../editor/Editor';
import { useConnection } from '../lib/useSession';
import { hideToolbarOn } from '../features/menus/bubble';
import { forgetCreated, justCreated, markCreated } from '../features/workspace';

/**
 * A new doc opens with the cursor where the person writes first: on an empty page, and in a doc
 * that they have just made, below its title. A template's first hint is selected there, so typing replaces it.
 */
export function useReadyToWrite(): void {
  const { editor } = useCurrentEditor();
  const { path } = useSession();
  const { synced } = useConnection();
  useEffect(() => {
    if (!editor || !synced) return;
    // Kept here until the cursor is placed: the effect can run again before that.
    if (justMade.take('doc', path)) markCreated(path);
    const created = justCreated(path);
    if (!created && !editor.isEmpty) return;
    // On a touch screen, focus would open the keyboard over the page.
    if (matchMedia('(pointer: coarse)').matches) return;
    const frame = requestAnimationFrame(() => {
      forgetCreated();
      const at = document.activeElement;
      if (editor.isDestroyed || (at && at !== document.body)) return;
      if (created) belowTitle(editor);
      editor.commands.focus(undefined, { scrollIntoView: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [editor, path, synced]);
}

/** Puts the cursor where the first words go, on a template's first hint when it has one. */
export function belowTitle(editor: Editor): void {
  const { tr, schema } = editor.state;
  const title = tr.doc.firstChild;
  if (title?.type.name !== 'heading') return;
  let hint: { from: number; to: number } | null = null;
  tr.doc.descendants((node, pos) => {
    if (hint || !node.isTextblock || node.type.name === 'heading') return !hint;
    // The label of a field stays: "To: Who should read this".
    const text = node.textBetween(0, node.content.size, undefined, '\ufffc');
    const label = /^\p{L}[\p{L} ]{0,30}:\s+/u.exec(text)?.[0].length ?? 0;
    hint = { from: pos + 1 + label, to: pos + 1 + node.content.size };
    return false;
  });
  if (!hint) {
    const end = tr.doc.content.size;
    tr.insert(end, schema.nodes.paragraph!.create());
    hint = { from: end + 1, to: end + 1 };
  }
  const selection = TextSelection.create(tr.doc, hint.from, hint.to);
  hideToolbarOn(selection);
  editor.view.dispatch(tr.setSelection(selection).setMeta('addToHistory', false));
}
