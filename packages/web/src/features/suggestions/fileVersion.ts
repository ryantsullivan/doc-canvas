import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { Node } from '@tiptap/pm/model';
import { SKIP_TRACKING } from '@doc-canvas/core';
import { ySyncPluginKey } from '@tiptap/y-tiptap';

const key = new PluginKey('dc-file-version');

/**
 * When a file and the page change the same paragraph, the file's version is a suggestion that takes the
 * paragraph's place. The person can still be writing in it then: what they add is of the version that would
 * go, so that accepting the other one leaves no half a sentence behind.
 */
export function fileVersionPlugin(isFromFile: (state: EditorState, id: string) => boolean): Plugin {
  return new Plugin({
    key,
    appendTransaction(transactions, _old, state) {
      const own = transactions.filter(
        (tr) => tr.getMeta(key) || (tr.docChanged && !tr.getMeta(ySyncPluginKey)),
      );
      // Words that an input method is still composing are left alone until it is done.
      if (!own.length || own.some((tr) => tr.getMeta('composition') !== undefined)) return null;
      const { parent, depth } = state.selection.$from;
      if (!depth || !parent.isTextblock) return null;
      return strike(state, parent, state.selection.$from.start(), isFromFile);
    },
    props: {
      handleDOMEvents: {
        compositionend(view) {
          setTimeout(() => {
            if (!view.isDestroyed && !view.composing)
              view.dispatch(view.state.tr.setMeta(key, true).setMeta('addToHistory', false));
          }, 50);
          return false;
        },
      },
    },
  });
}

function strike(
  state: EditorState,
  block: Node,
  start: number,
  isFromFile: (state: EditorState, id: string) => boolean,
): Transaction | null {
  const mark = block.children
    .flatMap((node) => node.marks)
    .find((m) => m.type.name === 'suggestionDelete' && isFromFile(state, String(m.attrs.id)));
  if (!mark) return null;
  const { tr } = state;
  block.forEach((node, offset) => {
    if (node.marks.some((m) => m.type.name.startsWith('suggestion'))) return;
    tr.addMark(start + offset, start + offset + node.nodeSize, mark);
  });
  return tr.docChanged ? tr.setMeta(SKIP_TRACKING, true) : null;
}
