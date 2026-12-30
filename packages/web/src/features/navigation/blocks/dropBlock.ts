import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, Plugin, type Selection } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import { canJoin, dropPoint } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import { besideMoved, isList, listOf } from './blockOps';

/** Where a block that is dragged by its handle goes: between two blocks, or between two items of a list. */
export interface Gap {
  pos: number;
  /** Items join the list that is there. */
  joins: boolean;
}

/** How far left of a list its handle is: a pointer beyond that is not in the list, but in what it is in. */
const HANDLE_ROOM = 30;

/** The kind of list that a dragged block is from, or is, and its items; null for any other block. */
function itemsOf(view: EditorView, from: number): { list: PMNode; items: PMNode[] } | null {
  const $from = view.state.doc.resolve(from);
  const node = $from.nodeAfter;
  if (!node) return null;
  if (isList($from.parent)) return { list: $from.parent, items: [node] };
  if (!isList(node)) return null;
  return { list: node, items: Array.from({ length: node.childCount }, (_, i) => node.child(i)) };
}

const boxAt = (view: EditorView, pos: number): DOMRect | null => {
  const dom = view.nodeDOM(pos);
  return dom instanceof HTMLElement ? dom.getBoundingClientRect() : null;
};

/** The gap between two items of the list at `pos` that is nearest to the pointer. */
function gapInList(view: EditorView, pos: number, x: number, y: number, inner: boolean): number {
  const list = view.state.doc.nodeAt(pos)!;
  let gap = pos + 1;
  let at = pos + 1;
  for (let i = 0; i < list.childCount; i++) {
    const item = list.child(i);
    const box = boxAt(view, at);
    // Above this one, so where the one before it left off.
    if (!box || y < box.top) break;
    const end = at + item.nodeSize;
    gap = y < (box.top + box.bottom) / 2 ? at : end;
    if (inner) {
      let words = box.bottom;
      item.forEach((child, offset) => {
        const start = at + 1 + offset;
        const nested = isList(child) ? boxAt(view, start) : null;
        if (!nested) return;
        // Its own words end where the first list in it starts.
        if (words === box.bottom) {
          words = nested.top;
          if (y < nested.top) gap = y < (box.top + nested.top) / 2 ? at : start + 1;
        }
        if (y < nested.top) return;
        const place = gapInList(view, start, x, y, true);
        const past =
          place === start + child.nodeSize - 1 && offset + child.nodeSize === item.content.size;
        // After the last of the inner ones and left of them, it is after the whole item.
        gap = past && x < nested.left - HANDLE_ROOM ? end : place;
      });
    }
    if (y <= box.bottom) break;
    at = end;
  }
  return gap;
}

/** Where the block that starts at `from` goes when it is let go at a place on the screen. */
export function gapAt(view: EditorView, from: number, x: number, y: number): Gap | null {
  const { doc } = view.state;
  const hit = view.posAtCoords({ left: x, top: y });
  const node = doc.nodeAt(from);
  if (!hit || !node) return null;
  const own = itemsOf(view, from);
  const $hit = doc.resolve(hit.inside >= 0 && !hit.pos ? hit.inside : hit.pos);
  let depth = 0;
  while (depth < $hit.depth && !isList($hit.node(depth + 1))) depth++;
  if (depth < $hit.depth) {
    const list = $hit.before(depth + 1);
    const pos = gapInList(view, list, x, y, !!own);
    if (own) return { pos, joins: true };
    const $pos = doc.resolve(pos);
    const block = $hit.node(depth);
    const index = $hit.index(depth);
    if (!block.canReplaceWith(index, index, node.type)) return null;
    if ($pos.index() === 0) return { pos: list, joins: false };
    if ($pos.index() === $pos.parent.childCount) return { pos: pos + 1, joins: false };
    return { pos, joins: false };
  }
  const block = own && !isList(node) ? listOf(own.list, own.items) : node;
  const pos = dropPoint(doc, hit.pos, new Slice(Fragment.from(block), 0, 0));
  if (pos === null) return null;
  if (own) {
    const { nodeBefore, nodeAfter } = doc.resolve(pos);
    if (nodeBefore?.type === own.list.type) return { pos: pos - 1, joins: true };
    if (nodeAfter?.type === own.list.type) return { pos: pos + 1, joins: true };
  }
  return { pos, joins: false };
}

/** The block that a grip selected to drag it. A table selected that way has all its cells selected. */
export function grippedBlock(selection: Selection): { from: number; to: number } | null {
  if (selection instanceof NodeSelection) return { from: selection.from, to: selection.to };
  if (!(selection instanceof CellSelection)) return null;
  const table = selection.$anchorCell;
  return { from: table.before(-1), to: table.after(-1) };
}

/** Moves the selected block, or puts a copy of it, into the gap under the pointer. */
function dropBlock(view: EditorView, x: number, y: number, move: boolean): void {
  const { doc, selection, tr } = view.state;
  const block = grippedBlock(selection);
  if (!block) return;
  const { from, to } = block;
  const $from = doc.resolve(from);
  const node = $from.nodeAfter!;
  const gap = gapAt(view, from, x, y);
  // Where it is already, or in itself.
  if (!gap || (move && gap.pos >= from && gap.pos <= to)) return;
  const own = itemsOf(view, from);
  const $gap = doc.resolve(gap.pos);
  const inList = isList($gap.parent);
  let blocks = [node];
  let at = gap.pos;
  if (own && inList) {
    // An item takes the kind of the list that it lands in.
    const type = $gap.parent.type.contentMatch.defaultType!;
    if (move && isList(node) && $gap.start() - 1 === from) return;
    blocks = own.items.map((item) =>
      item.type === type ? item : type.create({ bid: item.attrs.bid ?? null }, item.content),
    );
  } else if (own && !isList(node)) blocks = [listOf(own.list, own.items)];
  else if (inList) {
    const { attrs, type } = $gap.parent;
    const next = 'start' in attrs && { start: Number(attrs.start ?? 1) + $gap.index() };
    tr.split(at, 1, [{ type, attrs: { ...attrs, bid: null, ...next } }]);
    at += 1;
  }
  tr.insert(at, blocks);
  let start = at;
  if (move) {
    const before = tr.steps.length;
    let [cutFrom, cutTo] = [from, to];
    // A list, and an item that only held it, have no place without their items.
    if (isList($from.parent) && $from.parent.childCount === 1)
      [cutFrom, cutTo] = [from - 1, to + 1];
    [cutFrom, cutTo] = [tr.mapping.map(cutFrom, 1), tr.mapping.map(cutTo, -1)];
    tr.delete(cutFrom, cutTo);
    start = tr.mapping.slice(before).map(start, 1);
    // What stood on both sides of it is one list again.
    const left = tr.mapping.slice(before).map(cutFrom);
    const { nodeBefore, nodeAfter } = tr.doc.resolve(left);
    if (nodeBefore && isList(nodeBefore) && nodeBefore.type === nodeAfter?.type && start !== left)
      if (canJoin(tr.doc, left)) {
        tr.join(left);
        if (start > left) start -= 2;
      }
  }
  if (own && !inList && !isList(node)) start += 1;
  tr.setSelection(besideMoved(tr.doc, start)).setMeta('uiEvent', 'drop');
  view.dispatch(tr);
  view.focus();
}

/** Whether a block is being dragged by its handle, and in which view. */
let dragged: EditorView | null = null;

export const dragBlock = (view: EditorView | null): void => void (dragged = view);

const copies = (event: DragEvent) =>
  /Mac|iP/.test(navigator.platform) ? event.altKey : event.ctrlKey;

/** Shows with a line where a block that is dragged by its handle will go, and puts it there. */
export function dropBlockPlugin(): Plugin {
  return new Plugin({
    props: {
      handleDrop: (view, event) => {
        if (dragged !== view) return false;
        dropBlock(view, event.clientX, event.clientY, !copies(event));
        return true;
      },
    },
    view: (view) => {
      const line = document.createElement('div');
      line.className = 'dc-drop-line';
      line.hidden = true;
      document.body.append(line);
      const hide = () => {
        line.hidden = true;
      };
      const leave = (event: DragEvent) => {
        if (!(event.relatedTarget instanceof Node && view.dom.contains(event.relatedTarget)))
          hide();
      };
      const show = (event: DragEvent) => {
        const block = dragged === view && grippedBlock(view.state.selection);
        const gap = block && gapAt(view, block.from, event.clientX, event.clientY);
        const place = gap && placeOf(view, gap.pos);
        line.hidden = !place;
        if (!place) return;
        line.style.top = `${place.y + scrollY - 1}px`;
        line.style.left = `${place.left + scrollX}px`;
        line.style.width = `${place.width}px`;
      };
      view.dom.addEventListener('dragover', show);
      view.dom.addEventListener('dragleave', leave);
      addEventListener('drop', hide, true);
      addEventListener('dragend', hide, true);
      return {
        destroy: () => {
          view.dom.removeEventListener('dragover', show);
          view.dom.removeEventListener('dragleave', leave);
          removeEventListener('drop', hide, true);
          removeEventListener('dragend', hide, true);
          line.remove();
        },
      };
    },
  });
}

/** The place of a gap on the screen: halfway between what is on both sides of it. */
function placeOf(view: EditorView, pos: number): { y: number; left: number; width: number } | null {
  const { nodeBefore, nodeAfter } = view.state.doc.resolve(pos);
  const above = nodeBefore && boxAt(view, pos - nodeBefore.nodeSize);
  const below = nodeAfter && boxAt(view, pos);
  const beside = above ?? below;
  if (!beside) return null;
  const y =
    above && below ? (above.bottom + below.top) / 2 : above ? above.bottom + 2 : below!.top - 2;
  return { y, left: beside.left, width: beside.width };
}
