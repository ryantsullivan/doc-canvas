import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node } from '@tiptap/pm/model';
import { suggestionRanges } from '@doc-canvas/core';
import { reading, type Reading } from './store';

/** The side of a change that is not shown while reading the text without its changes. */
const HIDDEN = { new: 'delete', old: 'insert' } as const;

/** Whether a node is there only with the changes, or only without them. */
function isOnly(node: Node, kind: 'insert' | 'delete'): boolean {
  const own = node.attrs.suggestion as { kind?: string } | null | undefined;
  if (own) return own.kind === kind;
  if (node.isInline) {
    const mark = kind === 'insert' ? 'suggestionInsert' : 'suggestionDelete';
    return node.marks.some((m) => m.type.name === mark);
  }
  if (!node.childCount) return false;
  for (let i = 0; i < node.childCount; i++) if (!isOnly(node.child(i), kind)) return false;
  return true;
}

function hide(doc: Node, how: Reading): DecorationSet {
  if (how === 'changes') return DecorationSet.empty;
  const kind = HIDDEN[how];
  const hidden: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.isInline) return false;
    if (!isOnly(node, kind)) return true;
    hidden.push(Decoration.node(pos, pos + node.nodeSize, { class: 'dc-not-shown' }));
    return false;
  });
  return DecorationSet.create(doc, hidden);
}

const key = new PluginKey<DecorationSet>('dc-reading');

/**
 * Shows the page as it would be with every suggestion accepted, or as it was, without a mark of what
 * changes. Nobody types into words that they cannot see, so the page is for reading only meanwhile.
 */
export const readingPlugin = () =>
  new Plugin<DecorationSet>({
    key,
    state: {
      init: (_, state) => hide(state.doc, reading.get()),
      apply: (tr, value) =>
        tr.docChanged || tr.getMeta(key) ? hide(tr.doc, reading.get()) : value,
    },
    props: {
      decorations: (state) => key.getState(state),
      editable: () => reading.get() === 'changes',
      attributes: () => ({ 'data-reading': reading.get() }),
    },
    view(view) {
      const show = () => !view.isDestroyed && view.dispatch(view.state.tr.setMeta(key, true));
      const stop = reading.subscribe(show);
      return {
        update() {
          // With nothing left to decide there is one text.
          if (reading.get() !== 'changes' && !suggestionRanges(view.state.doc).length)
            queueMicrotask(() => reading.set('changes'));
        },
        destroy() {
          stop();
          reading.set('changes');
        },
      };
    },
  });
