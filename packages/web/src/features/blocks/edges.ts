import { Extension, type Editor } from '@tiptap/core';
import type { ResolvedPos } from '@tiptap/pm/model';
import { Selection, TextSelection } from '@tiptap/pm/state';

/** Blocks with words in them that the cursor cannot leave downwards at the end of the page. */
const HOLDERS = new Set(['callout', 'blockquote', 'details', 'table']);

/** Down from the last line of a callout, a quote, a toggle or a table that ends the page: a new line after it. */
function lineAfter(editor: Editor): boolean {
  // A list to choose from is open at the cursor, and the key moves in that.
  if (editor.view.dom.querySelector('.dc-slash-query, .dc-doc-query')) return false;
  const { doc, selection, schema, tr } = editor.state;
  const { $head, empty } = selection;
  if (!empty || !HOLDERS.has($head.node(1).type.name)) return false;
  if ($head.index(0) !== doc.childCount - 1 || !editor.view.endOfTextblock('down')) return false;
  // Something else follows in it, unless that is only further along the same row.
  const rest = Selection.findFrom(doc.resolve($head.after()), 1, true);
  const rowEnd = $head.node(1).type.name === 'table' ? $head.after(2) : $head.after();
  if (rest && rest.from > rowEnd) return false;
  tr.insert(doc.content.size, schema.nodes.paragraph!.create());
  tr.setSelection(TextSelection.create(tr.doc, doc.content.size + 1));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** Backspace at the start of a paragraph under a list puts its words after the last ones in the list. */
function joinList(editor: Editor): boolean {
  const { selection, tr } = editor.state;
  const { $from, empty } = selection;
  if (!empty || $from.parentOffset || $from.parent.type.name !== 'paragraph') return false;
  const start = $from.before();
  const before = editor.state.doc.resolve(start).nodeBefore;
  if (!before || !/List$/.test(before.type.name)) return false;
  let last = before;
  let end = start - 1;
  while (last.lastChild && !last.isTextblock) {
    last = last.lastChild;
    end -= 1;
  }
  if (last.type.name !== 'paragraph') return false;
  tr.delete(start, start + $from.parent.nodeSize).insert(end, $from.parent.content);
  editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, end)).scrollIntoView());
  return true;
}

/** Where the table that a place is in starts and ends, unless the place `from` is in it too. */
function tableAround($pos: ResolvedPos, from: number): { start: number; end: number } | null {
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.name !== 'table') continue;
    const [start, end] = [$pos.before(d), $pos.after(d)];
    return from > start && from < end ? null : { start, end };
  }
  return null;
}

/**
 * Shift and an arrow at the edge of a block, where the browser stops or gets caught in a cell: the
 * selection grows or shrinks past a whole table at once, and to the left or right also past a picture
 * and the like.
 */
function extend(editor: Editor, dir: 1 | -1, along: 'line' | 'block'): boolean {
  const { view, state } = editor;
  const { doc, selection, tr } = state;
  if (!(selection instanceof TextSelection)) return false;
  const { $head, anchor, head } = selection;
  const inside = tableAround($head, anchor);
  let edge = dir > 0 ? $head.after() : $head.before();
  if (!inside && along === 'line') {
    if (head !== (dir > 0 ? $head.end() : $head.start())) return false;
  } else if (!inside) {
    // Only from the last line of the block, or the first.
    const [at, end] = [head, dir > 0 ? $head.end() : $head.start()].map((p) => view.coordsAtPos(p));
    if (dir > 0 ? end!.top >= at!.bottom : end!.bottom <= at!.top) return false;
  } else edge = dir > 0 ? inside.end : inside.start;

  let next = Selection.findFrom(doc.resolve(edge), dir, true);
  let table = next && tableAround(next.$head, anchor);
  if (along === 'block' && !inside && !table) return false;
  let last = next;
  while (table) {
    const beyond = doc.resolve(dir > 0 ? table.end : table.start);
    last = Selection.near(doc.resolve(dir > 0 ? table.end - 1 : table.start + 1), -dir);
    next = Selection.findFrom(beyond, dir, true);
    table = next && tableAround(next.$head, anchor);
  }
  const to = (next ?? last)?.head;
  if (to === undefined) return false;
  view.dispatch(tr.setSelection(TextSelection.create(doc, anchor, to)).scrollIntoView());
  return true;
}

/** Keys where a list, a callout and the like meet what is around them. */
export const BlockEdges = Extension.create({
  name: 'dcBlockEdges',
  priority: 200,
  addKeyboardShortcuts() {
    return {
      ArrowDown: () => lineAfter(this.editor),
      'Shift-ArrowDown': () => extend(this.editor, 1, 'block'),
      'Shift-ArrowUp': () => extend(this.editor, -1, 'block'),
      'Shift-ArrowRight': () => extend(this.editor, 1, 'line'),
      'Shift-ArrowLeft': () => extend(this.editor, -1, 'line'),
      Backspace: () => joinList(this.editor),
    };
  },
});
