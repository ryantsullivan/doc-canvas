import { Extension } from '@tiptap/core';
import { NodeSelection, Plugin, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node } from '@tiptap/pm/model';
import { isRightToLeft } from '@doc-canvas/core';
import { isWordless } from '../comments/marks';
import { allOf } from '../../lib/inDoc';

/** Blocks that have something at the side where their words begin: bullets, numbers, a bar, columns. */
const SIDED = ['bulletList', 'orderedList', 'taskList', 'blockquote', 'table'] as const;

/** By node, which stays the same object until something in it changes. */
const known = new WeakMap<Node, boolean | null>();

/** The direction of the first letters in a node; null when it has none. */
function directionOf(node: Node): boolean | null {
  if (node.isText) return isRightToLeft(node.text!);
  let found = known.get(node);
  if (found === undefined) {
    found = null;
    for (let i = 0; i < node.childCount && found === null; i++) found = directionOf(node.child(i));
    known.set(node, found);
  }
  return found;
}

/** Puts bullets, numbers, the bar of a quote and the first column at the right for such scripts. */
export const RightToLeft = Extension.create({
  name: 'dcRightToLeft',
  addProseMirrorPlugins() {
    const draw = (doc: Node) => {
      const found = SIDED.flatMap((name) => allOf(doc, name))
        .filter(({ node }) => directionOf(node))
        .map(({ node, pos }) => Decoration.node(pos, pos + node.nodeSize, { dir: 'rtl' }));
      return found.length ? DecorationSet.create(doc, found) : DecorationSet.empty;
    };
    const plugin: Plugin<DecorationSet> = new Plugin<DecorationSet>({
      state: {
        init: (_, state) => draw(state.doc),
        apply: (tr, old) => (tr.docChanged ? draw(tr.doc) : old),
      },
      props: { decorations: (state) => plugin.getState(state) },
    });
    return [plugin];
  },
});

/** Typing while a picture, a chart or the like is selected goes after it, and does not replace it. */
export const AroundBlocks = Extension.create({
  name: 'dcAroundBlocks',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleTextInput(view, _from, _to, text) {
            const { selection, schema, tr } = view.state;
            if (!(selection instanceof NodeSelection) || !isWordless(selection.node)) return false;
            const paragraph = schema.nodes.paragraph!;
            const at = selection.to;
            if (
              !selection.$to.parent.canReplaceWith(
                selection.$to.index(),
                selection.$to.index(),
                paragraph,
              )
            )
              return false;
            tr.insert(at, paragraph.create(null, schema.text(text)));
            view.dispatch(
              tr.setSelection(TextSelection.create(tr.doc, at + 1 + text.length)).scrollIntoView(),
            );
            return true;
          },
        },
      }),
    ];
  },
});
