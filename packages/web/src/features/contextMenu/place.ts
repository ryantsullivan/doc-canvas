import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, Selection, TextSelection, type EditorState } from '@tiptap/pm/state';

/** Whether `pos` is in what is selected now, table cells included. */
export function inSelection(selection: Selection, pos: number): boolean {
  return !selection.empty && selection.ranges.some((r) => r.$from.pos <= pos && pos <= r.$to.pos);
}

/**
 * What a right-click at a place selects, as in other editors: nothing new inside the selection, the
 * whole of a picture, diagram, chart or formula, and otherwise the cursor goes there. `inside` is the
 * position of the innermost node at that place, or -1.
 */
export function selectionAt(state: EditorState, pos: number, inside: number): Selection {
  const { doc, selection } = state;
  const node = inside >= 0 ? doc.nodeAt(inside) : null;
  if (node && node.isAtom && !node.isText && NodeSelection.isSelectable(node)) {
    if (!(selection instanceof NodeSelection) && inSelection(selection, inside)) return selection;
    return NodeSelection.create(doc, inside);
  }
  if (inSelection(selection, pos)) return selection;
  return Selection.near(doc.resolve(pos));
}

/**
 * Moves the selection to what is under the pointer, and returns the position there. Clicks on a link
 * put the cursor in the link.
 */
export function selectUnderPointer(editor: Editor, e: MouseEvent): number | null {
  const { view, state } = editor;
  const at = view.posAtCoords({ left: e.clientX, top: e.clientY });
  if (!at) return null;
  let { pos } = at;
  const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
  if (link && view.dom.contains(link) && !inSelection(state.selection, pos)) {
    const start = view.posAtDOM(link, 0);
    const end = start + (link.textContent?.length ?? 0);
    pos = Math.min(Math.max(pos, start + 1), Math.max(start + 1, end - 1));
  }
  const next = selectionAt(state, pos, at.inside);
  if (!next.eq(state.selection)) view.dispatch(state.tr.setSelection(next));
  return pos;
}

export interface TextBlock {
  from: number;
  to: number;
  /** What the person would call it. */
  noun: 'heading' | 'cell' | 'item' | 'paragraph';
}

/** The block of text the cursor is in, when it has words that can carry a comment. */
export function commentableBlock(state: EditorState): TextBlock | null {
  const { $from, empty } = state.selection;
  const { parent } = $from;
  const comment = state.schema.marks.comment;
  if (!empty || !comment || !parent.isTextblock || !parent.type.allowsMarkType(comment))
    return null;
  if (!parent.textContent.trim()) return null;
  return { from: $from.start(), to: $from.end(), noun: nounFor(state) };
}

function nounFor({ selection: { $from } }: EditorState): TextBlock['noun'] {
  if ($from.parent.type.name === 'heading') return 'heading';
  for (let d = $from.depth - 1; d > 0; d--) {
    const { name } = $from.node(d).type;
    if (name === 'tableCell' || name === 'tableHeader') return 'cell';
    if (name === 'listItem' || name === 'taskItem') return 'item';
  }
  return 'paragraph';
}

/** A heading's section: from the heading to the next one at its level or above. */
export function sectionRange(doc: PMNode, pos: number): { from: number; to: number } | null {
  const heading = doc.nodeAt(pos);
  if (heading?.type.name !== 'heading') return null;
  const $pos = doc.resolve(pos);
  const { parent } = $pos;
  let end = pos + heading.nodeSize;
  for (let i = $pos.index() + 1; i < parent.childCount; i++) {
    const node = parent.child(i);
    if (node.type.name === 'heading' && node.attrs.level <= heading.attrs.level) break;
    end += node.nodeSize;
  }
  return { from: pos, to: end };
}

/** Selects a section's words. A selection of text ends in text, so a picture last in it stays out. */
export function sectionSelection(doc: PMNode, pos: number): Selection | null {
  const range = sectionRange(doc, pos);
  return range && TextSelection.between(doc.resolve(pos + 1), doc.resolve(range.to), -1);
}
