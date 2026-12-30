import { Extension } from '@tiptap/core';
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { allOf } from '../lib/inDoc';

/** What the empty block at the cursor says: what goes there. */
function hintAt($pos: ResolvedPos): string {
  const node = $pos.parent;
  if (node.type.name === 'heading') return `Heading ${String(node.attrs.level)}`;
  if (node.type.name !== 'paragraph') return '';
  const around = $pos.node(-1);
  switch (around.type.name) {
    case 'doc':
      return $pos.before() === 0 ? 'Start writing, or press / for blocks' : 'Press / for blocks';
    case 'taskItem':
      return around.attrs.plain ? '' : 'To do';
    case 'detailsContent':
      return 'What the toggle hides';
    case 'callout':
      return 'Write the note';
    default:
      return '';
  }
}

const hint = (pos: number, node: PMNode, text: string) =>
  Decoration.node(pos, pos + node.nodeSize, { class: 'is-empty', 'data-placeholder': text });

/** A toggle with no title is only an arrow, so it says so wherever the cursor is. */
function untitledToggles(doc: PMNode): Decoration[] {
  return allOf(doc, 'detailsSummary')
    .filter(({ node }) => !node.content.size)
    .map(({ node, pos }) => hint(pos, node, 'Toggle title'));
}

const key = new PluginKey<Decoration[]>('dcPlaceholder');

function decorate(state: EditorState): DecorationSet | null {
  const decorations = [...(key.getState(state) ?? [])];
  const { $anchor } = state.selection;
  const { parent } = $anchor;
  if ($anchor.depth > 0 && parent.isTextblock && !parent.content.size) {
    const text = hintAt($anchor);
    if (text) decorations.push(hint($anchor.before(), parent, text));
  }
  return decorations.length ? DecorationSet.create(state.doc, decorations) : null;
}

/** Quiet words in empty blocks, drawn by `.is-empty::before`. */
export const Placeholder = Extension.create({
  name: 'dcPlaceholder',
  addProseMirrorPlugins: () => [
    new Plugin<Decoration[]>({
      key,
      state: {
        init: (_, { doc }) => untitledToggles(doc),
        apply: (tr, value) => (tr.docChanged ? untitledToggles(tr.doc) : value),
      },
      props: { decorations: decorate },
    }),
  ],
});
