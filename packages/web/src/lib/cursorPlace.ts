import { Extension, type Editor } from '@tiptap/core';
import { Plugin, Selection } from '@tiptap/pm/state';

/** The pages someone has clicked in, or typed or moved in. */
const placed = new WeakSet<object>();

/** Notices when the person puts the cursor somewhere themselves. */
export const CursorPlace = Extension.create({
  name: 'dcCursorPlace',
  addProseMirrorPlugins() {
    const mark = () => void placed.add(this.editor);
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            pointerdown: mark,
            keydown: (_view, e) => {
              if (!e.ctrlKey && !e.metaKey && !/^(Escape|Tab|Shift|Alt|Control|Meta)$/.test(e.key))
                mark();
            },
          },
        },
      }),
    ];
  },
});

/**
 * Puts the cursor in what the person is looking at when they never put it anywhere: it is still at the
 * very start then, and what they insert would land above the title.
 */
export function placeCursor(editor: Editor): void {
  const { doc, selection } = editor.state;
  if (placed.has(editor) || !selection.eq(Selection.atStart(doc))) return;
  let at = 0;
  doc.forEach((node, pos) => {
    const el = editor.view.nodeDOM(pos);
    if (!(el instanceof HTMLElement)) return;
    const { top, bottom } = el.getBoundingClientRect();
    if (top >= 0 && bottom <= window.innerHeight) at = pos + node.nodeSize;
  });
  editor.commands.setTextSelection(Selection.near(doc.resolve(at || doc.content.size), -1));
}
