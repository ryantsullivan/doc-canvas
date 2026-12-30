import { useEffect } from 'react';
import { useCurrentEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { useSession } from '../../editor/Editor';
import {
  fromKeyboard,
  menuOn,
  openContextMenu,
  stayInPlace,
  wantsContextMenu,
} from '../../lib/contextMenu';
import { isPageHidden } from '../../app/usePageHidden';
import { pageMenu, shellMenu } from './pageMenu';
import { selectUnderPointer } from './place';
import { watchPastePermission } from './clipboard';

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Opens the canvas's own menu on a right-click, the menu key or Shift-F10: the page's in the document,
 * and a short one wherever nothing has a menu of its own.
 */
export function PageContextMenu() {
  const { editor } = useCurrentEditor();
  const session = useSession();

  useEffect(watchPastePermission, []);

  useEffect(() => {
    if (!editor) return;
    const { dom } = editor.view;
    // The press comes first, and would move the cursor or drop a selection of table cells. What a
    // right-click selects is decided once, when the menu opens.
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 2 && !(isMac && e.button === 0 && e.ctrlKey)) return;
      if (!wantsContextMenu(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onMenu = (e: MouseEvent) => {
      if (!wantsContextMenu(e)) return;
      e.preventDefault();
      const target = e.target instanceof Element ? e.target : null;
      const keyboard = fromKeyboard();
      stayInPlace();
      const pos = keyboard ? editor.state.selection.from : selectUnderPointer(editor, e);
      const at = keyboard ? cursorPoint(editor, target) : { x: e.clientX, y: e.clientY };
      openContextMenu(at, pageMenu(editor, session, { target, pos, keyboard }));
    };
    dom.addEventListener('mousedown', onMouseDown, true);
    dom.addEventListener('contextmenu', onMenu);
    return () => {
      dom.removeEventListener('mousedown', onMouseDown, true);
      dom.removeEventListener('contextmenu', onMenu);
    };
  }, [editor, session]);

  useEffect(() => {
    if (!editor) return;
    // On the document, so that everything on the page that has its own menu goes first.
    const onMenu = (e: MouseEvent) => {
      if (e.defaultPrevented || !(e.target instanceof Element)) return;
      const shell = e.target.closest('.dc-shell');
      if (!shell || e.target.closest('[role="menu"], [role="dialog"], [contenteditable="true"]'))
        return;
      menuOn(e, fromKeyboard() ? e.target : shell, () => shellMenu(editor, isPageHidden(session)));
    };
    document.addEventListener('contextmenu', onMenu);
    return () => document.removeEventListener('contextmenu', onMenu);
  }, [editor, session]);

  return null;
}

/** Where the menu goes when a key opens it: at the cursor, or on the part or block in focus. */
function cursorPoint(editor: Editor, target: Element | null): { x: number; y: number } {
  const { view, state } = editor;
  const { selection } = state;
  const part = target?.closest('[data-anchor]');
  const el = part ?? (selection instanceof NodeSelection ? view.nodeDOM(selection.from) : null);
  const inView = (y: number) => Math.min(Math.max(y, 8), innerHeight - 8);
  if (el instanceof Element) {
    const box = el.getBoundingClientRect();
    return { x: box.left + 12, y: inView(box.top + 12) };
  }
  const caret = view.coordsAtPos(selection.head);
  return { x: caret.left, y: inView(caret.bottom) };
}
