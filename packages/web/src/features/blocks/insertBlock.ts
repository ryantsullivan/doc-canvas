import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { showBlock } from '../../lib/showBlock';
import { blockInsertPos } from './images';

/** Puts a block node in place of an empty paragraph at the cursor, or after the current block. */
export function insertBlock(editor: Editor, node: PMNode): number | null {
  let at: number | null = null;
  const ok = editor
    .chain()
    .focus()
    .command(({ tr }) => {
      const { $from } = tr.selection;
      const parent = $from.parent;
      if (parent.type.name === 'paragraph' && parent.content.size === 0 && $from.depth > 0) {
        const before = $from.before();
        const grand = $from.node(-1);
        const index = $from.index(-1);
        if (grand.canReplaceWith(index, index + 1, node.type)) {
          tr.replaceWith(before, $from.after(), node);
          at = before;
          return true;
        }
      }
      at = blockInsertPos(editor.state, tr.selection.to);
      tr.insert(at, node);
      return true;
    })
    .run();
  if (!ok || at === null) return null;
  showBlock(editor.view, at);
  return at;
}
