import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection } from '@tiptap/pm/state';

/** The selected block or formula, when it is one of these kinds. */
export function selectedNode(
  editor: Editor,
  names: string[],
): { node: PMNode; pos: number } | null {
  const sel = editor.state.selection;
  if (sel instanceof NodeSelection && names.includes(sel.node.type.name)) {
    return { node: sel.node, pos: sel.from };
  }
  return null;
}
