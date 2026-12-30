import { Extension, type Editor } from '@tiptap/core';
import { NodeSelection, TextSelection, type Selection } from '@tiptap/pm/state';
import { Fragment, type Node as PMNode, type ResolvedPos } from '@tiptap/pm/model';
import { dropBlockPlugin } from './dropBlock';

/** A block that is acted on as one: a block of the page itself, or an item of a list. */
export interface BlockRef {
  /** Its place among the ones beside it, and how many there are. */
  index: number;
  count: number;
  pos: number;
  node: PMNode;
}

/** Blocks that stand together in the page or in one list, by their places in it. */
interface Run {
  parent: PMNode;
  /** How deep `parent` is: 0 for the page itself. */
  depth: number;
  first: number;
  /** The place after the last. */
  end: number;
  from: number;
  to: number;
}

export const isList = (node: PMNode) => /^(?:bullet|ordered|task)List$/.test(node.type.name);

/** The block of the page at a position. */
export function blockAt(doc: PMNode, pos: number): BlockRef | null {
  if (!doc.childCount) return null;
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(clamped);
  let index = $pos.index(0);
  if (index >= doc.childCount) index = doc.childCount - 1;
  const start = $pos.depth > 0 ? $pos.before(1) : $pos.posAtIndex(index, 0);
  return { index, count: doc.childCount, pos: start, node: doc.child(index) };
}

/** The block that starts at `pos`, which can be an item of a list. */
export function blockFrom(doc: PMNode, pos: number): BlockRef | null {
  if (pos >= doc.content.size) return null;
  const $pos = doc.resolve(pos);
  const node = $pos.nodeAfter;
  if (!node?.isBlock) return null;
  return { index: $pos.index(), count: $pos.parent.childCount, pos, node };
}

/** The blocks from `$from` to `$to`: items where both are in one list, or else blocks of the page. */
function runOf($from: ResolvedPos, $to: ResolvedPos): Run | null {
  const range = $from.blockRange($to, (node) => isList(node) || node.type.name === 'doc');
  if (!range) return null;
  const { parent, depth, startIndex: first, endIndex: end, start: from, end: to } = range;
  // All items of a list are the list, and that goes with what it is in.
  if (depth > 0 && end - first === parent.childCount)
    return runOf($from.doc.resolve(from - 1), $from.doc.resolve(to + 1));
  return { parent, depth, first, end, from, to };
}

function runAt(editor: Editor, at?: number): Run | null {
  const { doc, selection } = editor.state;
  if (at === undefined) return runOf(selection.$from, selection.$to);
  const block = blockFrom(doc, at);
  if (!block) return null;
  const $pos = doc.resolve(at);
  return {
    parent: $pos.parent,
    depth: $pos.depth,
    first: block.index,
    end: block.index + 1,
    from: at,
    to: at + block.node.nodeSize,
  };
}

/**
 * The selection after the block at `start` was moved: the cursor at the end of its words, or the block
 * itself where it has none. A selected block of words shows as nothing, and the next key would replace it.
 */
export function besideMoved(doc: PMNode, start: number): Selection {
  const node = doc.nodeAt(start)!;
  const end = TextSelection.near(doc.resolve(start + node.nodeSize - 1), -1);
  return end instanceof TextSelection && end.from > start ? end : NodeSelection.create(doc, start);
}

/** Maps a selection inside blocks that moved from `oldStart` to `newStart`. */
function shiftSelection(sel: Selection, oldStart: number, newStart: number, doc: PMNode) {
  const d = newStart - oldStart;
  if (sel instanceof NodeSelection) return NodeSelection.create(doc, sel.from + d);
  return TextSelection.create(doc, sel.anchor + d, sel.head + d);
}

/** Whether there is a place to move to in that direction. */
export function canMove(editor: Editor, dir: -1 | 1, at?: number): boolean {
  const run = runAt(editor, at);
  if (!run) return false;
  if (dir < 0 ? run.first > 0 : run.end < run.parent.childCount) return true;
  if (run.depth !== 1) return false;
  const list = editor.state.doc.resolve(run.from).index(0);
  return dir < 0 ? list > 0 : list < editor.state.doc.childCount - 1;
}

/**
 * Moves the blocks the selection is in, or the one that starts at `at`, one place up or down; the cursor
 * moves with them. An item of a list moves in its list, and from the end of it past what is next to it.
 */
export function moveBlock(editor: Editor, dir: -1 | 1, at?: number): boolean {
  const { doc, selection, tr } = editor.state;
  const run = runAt(editor, at);
  if (!run || !canMove(editor, dir, at)) return false;
  const { parent, from, to } = run;
  const moved: PMNode[] = [];
  for (let i = run.first; i < run.end; i++) moved.push(parent.child(i));
  const next = dir < 0 ? run.first - 1 : run.end;
  let start: number;
  tr.delete(from, to);
  if (next >= 0 && next < parent.childCount) {
    start = from + dir * parent.child(next).nodeSize;
    tr.insert(start, moved);
  } else {
    const index = doc.resolve(from).index(0);
    const past = doc.child(index + dir);
    const beyond = doc.maybeChild(index + 2 * dir);
    const listStart = doc.resolve(from).before(1);
    // The place on the far side of the block that it passes.
    const place =
      dir < 0
        ? listStart - past.nodeSize
        : listStart + parent.nodeSize - (to - from) + past.nodeSize;
    if (past.type === parent.type) start = dir < 0 ? listStart - 1 : place - past.nodeSize + 1;
    else if (beyond?.type === parent.type) start = place + dir;
    else start = place + 1;
    const joins = past.type === parent.type || beyond?.type === parent.type;
    tr.insert(joins ? start : place, joins ? moved : listOf(parent, moved));
  }
  if (at === undefined) tr.setSelection(shiftSelection(selection, from, start, tr.doc));
  else tr.setSelection(besideMoved(tr.doc, start));
  // Two lists of a kind next to each other are one.
  if (moved.length === 1 && isList(moved[0]!))
    for (const edge of [start + moved[0]!.nodeSize, start]) {
      const { nodeBefore, nodeAfter } = tr.doc.resolve(edge);
      if (nodeBefore && nodeBefore.type === nodeAfter?.type) tr.join(edge);
    }
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

export function duplicateBlock(editor: Editor, at?: number): boolean {
  const run = runAt(editor, at);
  if (!run) return false;
  const { tr, doc } = editor.state;
  tr.insert(run.to, doc.slice(run.from, run.to).content);
  tr.setSelection(TextSelection.near(tr.doc.resolve(run.to + 1)));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

export function deleteBlock(editor: Editor, at?: number): boolean {
  const run = runAt(editor, at);
  if (!run) return false;
  const { tr, doc, schema } = editor.state;
  let { from, to } = run;
  // A list has no place without its items.
  if (run.depth > 0 && to - from === run.parent.content.size) [from, to] = [from - 1, to + 1];
  if (to - from === doc.content.size) tr.replaceWith(from, to, schema.nodes.paragraph!.create());
  else tr.delete(from, to);
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(from, tr.doc.content.size))));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** Items in a list of their own, of the kind that they come from. */
export function listOf(list: PMNode, items: PMNode[]): PMNode {
  const start = 'start' in list.attrs && { start: 1 };
  return list.type.create({ ...list.attrs, bid: null, ...start }, Fragment.from(items));
}

/** Keys for moving the block that holds the cursor, and what a drag of a list's item does. */
export const BlockMoveKeys = Extension.create({
  name: 'dcBlockMoveKeys',
  addProseMirrorPlugins: () => [dropBlockPlugin()],
  addKeyboardShortcuts() {
    return {
      'Mod-Shift-ArrowUp': () => moveBlock(this.editor, -1),
      'Mod-Shift-ArrowDown': () => moveBlock(this.editor, 1),
    };
  },
});
