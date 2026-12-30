import { Extension, type Editor } from '@tiptap/core';

/** What closes the card that is docked over the page of an editor, while there is one. */
const closers = new WeakMap<Editor, () => void>();

export function onEscapeInPage(editor: Editor, close: () => void): () => void {
  closers.set(editor, close);
  return () => {
    if (closers.get(editor) === close) closers.delete(editor);
  };
}

/** Escape in the page closes a docked card, once nothing else there has a use for the key. */
export const DockKeys = Extension.create({
  name: 'dcDockKeys',
  priority: 1,
  addKeyboardShortcuts() {
    return {
      Escape: () => {
        const close = closers.get(this.editor);
        close?.();
        return !!close;
      },
    };
  },
});
