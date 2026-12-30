import { Fragment, type Node } from '@tiptap/pm/model';
import { Selection, TextSelection, type Transaction } from '@tiptap/pm/state';
import {
  BLOCK_SUGGESTION_TYPES,
  rejectSuggestion,
  suggestDeleteRange,
  suggestInsertBlocks,
  suggestReplace,
  type BlockSuggestionAttr,
  type SuggestionMeta,
} from '@doc-canvas/core';

/**
 * Suggesting a change to the blocks themselves: a paragraph split or joined, a list made or taken apart, a
 * row, a column, a checked box, the width of a picture. The two documents are compared, whatever steps lead
 * from one to the other. The blocks as they were are struck out, and the blocks as they would be are
 * proposed after them. A split or a join moves only the words it is about.
 */

const INS = 'suggestionInsert';
const DEL = 'suggestionDelete';
const blockTypes = new Set<string>(BLOCK_SUGGESTION_TYPES);
/** What a block keeps for the page, which nobody would want to decide on. */
const OWN_ATTRS = new Set(['bid', 'open', 'suggestion']);

/** Blocks that lie beside each other in one parent, before and after. */
interface Change {
  /** Where they start, in both documents: all before it is the same. */
  start: number;
  before: Node[];
  after: Node[];
  parent: Node;
  index: number;
}

export type Structure =
  /** Nothing to decide on: blank blocks, or blocks that the person has only proposed. */
  | { kind: 'none' }
  /** Someone has to decide on an open suggestion first. */
  | { kind: 'taken' }
  | ({ kind: 'split' | 'join' | 'blocks' | 'again' } & Change);

/** What an edit did to the blocks. */
export function structureOf(before: Node, after: Node, author: string): Structure {
  const change = changeOf(before, after);
  if (!change) return { kind: 'none' };
  const [old, now] = [change.before.filter(hasContent), change.after.filter(hasContent)];
  if (old.length === now.length && old.every((node, i) => isShaped(node, now[i]!)))
    return { kind: 'none' };
  // What is only proposed is the person's draft, to change as they like.
  const mine = [...old, ...now].every((node) => isOwn(node, author));
  if (mine) return { kind: 'none' };
  // Words in which someone else suggests something move as they are, with what is suggested.
  const moves = isSplit(change) ? 'split' : isJoin(change) ? 'join' : null;
  if (moves) {
    const moved = moves === 'split' ? change.after[1]! : change.before[1]!;
    if (hasOthers(moved, author) || (moves === 'split' && isOwn(moved, author)))
      return { kind: 'none' };
    return { kind: moves, ...change };
  }
  if (!old.length) return { kind: 'none' };
  if (old.length === 1 && now.length === 1 && replacement(change, author))
    return { kind: 'again', ...change };
  if (old.some((node) => isTaken(node, author))) return { kind: 'taken' };
  return { kind: 'blocks', ...change };
}

/**
 * Makes the edit from `before` to `after` a suggestion. `tr` is at `before` again; `selection` is where the
 * edit left the cursor.
 */
export function suggestStructure(
  tr: Transaction,
  structure: Exclude<Structure, { kind: 'none' | 'taken' }>,
  after: Node,
  selection: { from: number; to: number },
  meta: SuggestionMeta,
  author: string,
): boolean {
  const { start, before: old, after: now } = structure;
  const size = Fragment.fromArray(now).size;
  const places = [selection.from, selection.to].map((pos) => placeOf(after, start, size, pos));
  const steps = tr.mapping.maps.length;
  const end = start + Fragment.fromArray(old).size;

  if (structure.kind === 'split') {
    const [first] = old as [Node];
    const at = start + sharedStart(first, now[0]!);
    suggestDeleteRange(tr, at, end, meta);
    suggestInsertBlocks(tr, tr.mapping.slice(steps).map(end, 1), [asNew(now[1]!)], meta);
  } else if (structure.kind === 'join') {
    const [first, second] = old as [Node, Node];
    const at = start + first.nodeSize - 1;
    const undone = takenBack(first, second, author);
    if (undone) rejectSuggestion(tr, undone);
    else {
      suggestDeleteRange(tr, at + 1, end, meta);
      suggestReplace(tr, at, at, asNew(second).content, meta);
    }
  } else if (structure.kind === 'again') {
    const next = replacement(structure, author)!;
    const at = end;
    tr.setNodeMarkup(at, undefined, {
      ...now[0]!.attrs,
      bid: next.attrs.bid as unknown,
      suggestion: next.attrs.suggestion as unknown,
    });
  } else {
    replaceBlocks(tr, structure, meta);
  }
  if (tr.mapping.maps.length === steps) return false;

  const last = tr.mapping.slice(steps).map(end, 1);
  const [from, to] = places.map((place) => positionOf(tr.doc, start, last, place));
  if (from === undefined || to === undefined) return true;
  const [$from, $to] = [tr.doc.resolve(from), tr.doc.resolve(to)];
  tr.setSelection(
    from === to || !$from.parent.isTextblock || !$to.parent.isTextblock
      ? Selection.near($from, -1)
      : TextSelection.between($from, $to),
  );
  return true;
}

/** Strikes out blocks and proposes others after them, but for the items that a list keeps. */
function replaceBlocks(tr: Transaction, change: Change, meta: SuggestionMeta): void {
  const steps = tr.mapping.maps.length;
  const old = [...change.before];
  const now = [...change.after];
  let at = change.start;
  if (old[0] && now[0] && resize(tr, at, old[0], now[0], meta)) {
    at += old.shift()!.nodeSize;
    now.shift();
  }
  const end = at + Fragment.fromArray(old).size;
  if (old.length) {
    const map = tr.mapping.slice(steps);
    suggestDeleteRange(tr, map.map(at, 1), map.map(end, -1), meta);
  }
  const blocks = now.filter(hasContent).map(asNew);
  if (blocks.length) suggestInsertBlocks(tr, tr.mapping.slice(steps).map(end, 1), blocks, meta);
}

/** Keeps a list or an item at `at` that only gets longer or shorter at its end, as one that is indented does. */
function resize(tr: Transaction, at: number, a: Node, b: Node, meta: SuggestionMeta): boolean {
  if (!GROWS.has(a.type.name) || a.type !== b.type || !sameAttrs(a, b)) return false;
  let kept = 0;
  let size = 1;
  while (kept < a.childCount && kept < b.childCount && same(a.child(kept), b.child(kept)))
    size += a.child(kept++).nodeSize;
  if (kept < a.childCount && kept === b.childCount - 1)
    return kept === a.childCount - 1 && resize(tr, at + size, a.child(kept), b.child(kept), meta);
  const end = at + a.nodeSize - 1;
  if (kept === a.childCount) suggestInsertBlocks(tr, end, b.children.slice(kept).map(asNew), meta);
  else if (kept === b.childCount) suggestDeleteRange(tr, at + size, end, meta);
  return kept === a.childCount || kept === b.childCount;
}

/* ---- what changed ---- */

function changeOf(before: Node, after: Node): Change | null {
  let [a, b] = [before, after];
  let start = 0;
  let change: Change | null = null;
  for (;;) {
    const [old, now] = [a.children, b.children];
    let first = 0;
    while (first < old.length && first < now.length && same(old[first]!, now[first]!)) first++;
    let last = 0;
    const most = Math.min(old.length, now.length) - first;
    while (last < most && same(old[old.length - 1 - last]!, now[now.length - 1 - last]!)) last++;
    const from = start + old.slice(0, first).reduce((sum, node) => sum + node.nodeSize, 0);
    const next: Change = {
      start: from,
      before: old.slice(first, old.length - last),
      after: now.slice(first, now.length - last),
      parent: a,
      index: first,
    };
    if (!next.before.length && !next.after.length) return change;
    // Not where the old and the new blocks cannot stand beside each other.
    if (!fits(next)) return change;
    change = next;
    const [x, y] = [next.before[0], next.after[0]];
    if (next.before.length !== 1 || next.after.length !== 1) return change;
    if (x!.type !== y!.type || !sameAttrs(x!, y!)) return change;
    if (x!.isTextblock || x!.isLeaf || columns(x!) !== columns(y!)) return change;
    [a, b] = [x!, y!];
    start = from + 1;
  }
}

function fits({ parent, index, before, after }: Change): boolean {
  if (parent.type.name === 'tableRow') return false;
  const at = index + before.length;
  return parent.canReplace(at, at, Fragment.fromArray(after));
}

/** How many columns a table has; the same number for all else. */
function columns(node: Node): number {
  if (node.type.name !== 'table') return 0;
  let most = 0;
  node.forEach((row) => {
    let count = 0;
    row.forEach((cell) => (count += Number(cell.attrs.colspan ?? 1)));
    most = Math.max(most, count);
  });
  return most;
}

/** Lists, and the items in them. */
const GROWS = new Set(['bulletList', 'orderedList', 'taskList', 'listItem', 'taskItem']);

function sameAttrs(a: Node, b: Node): boolean {
  return Object.keys(a.attrs).every(
    (name) =>
      OWN_ATTRS.has(name) || JSON.stringify(a.attrs[name]) === JSON.stringify(b.attrs[name]),
  );
}

/** Whether two blocks are the same to a reader. */
function same(a: Node, b: Node): boolean {
  if (a === b) return true;
  if (a.isText || b.isText) return a.eq(b);
  if (a.type !== b.type || a.childCount !== b.childCount || !sameAttrs(a, b)) return false;
  if (a.isInline && !a.eq(b)) return false;
  return a.children.every((child, i) => same(child, b.child(i)));
}

/** Whether two blocks are the same but for the words in them and how they look. */
function isShaped(a: Node, b: Node): boolean {
  if (a.type !== b.type || !sameAttrs(a, b)) return false;
  if (a.isTextblock) return true;
  return a.childCount === b.childCount && a.children.every((c, i) => isShaped(c, b.child(i)));
}

/** Whether there is anything in a block to see. */
function hasContent(node: Node): boolean {
  if (node.isTextblock) return node.content.size > 0 || !!node.type.spec.code;
  if (node.isAtom) return true;
  return node.children.some(hasContent);
}

/** Calls `see` for the suggestion, or null, on each stretch of words and each block that has its own. */
function each(node: Node, see: (s: { kind: string; author: string; id: string } | null) => void) {
  if (blockTypes.has(node.type.name)) {
    see((node.attrs.suggestion as BlockSuggestionAttr | null | undefined) ?? null);
  } else if (node.isInline) {
    const mark = node.marks.find((m) => m.type.name === INS || m.type.name === DEL);
    const kind = mark?.type.name === INS ? 'insert' : 'delete';
    const { author, id } = mark?.attrs ?? {};
    see(mark ? { kind, author: String(author), id: String(id) } : null);
  } else node.forEach((child) => each(child, see));
}

/** Whether all in a block is only proposed, and by the person. */
function isOwn(node: Node, author: string): boolean {
  let own = true;
  each(node, (s) => (own &&= s?.kind === 'insert' && s.author === author));
  return own;
}

function hasOthers(node: Node, author: string): boolean {
  let others = false;
  each(node, (s) => (others ||= !!s && s.author !== author));
  return others;
}

/** Whether another suggestion is in the way: of someone else, or to take all of the block out. */
function isTaken(node: Node, author: string): boolean {
  let stays = false;
  each(node, (s) => (stays ||= s?.kind !== 'delete'));
  return hasOthers(node, author) || !stays;
}

/** How far into a block the start of it goes that `part` is, as when it was cut there. */
function sharedStart(whole: Node, part: Node): number {
  let [a, b] = [whole, part];
  let size = 1;
  for (;;) {
    if (a.isTextblock) return size + b.content.size;
    const last = b.childCount - 1;
    size += b.children.slice(0, last).reduce((sum, node) => sum + node.nodeSize, 0) + 1;
    [a, b] = [a.child(last), b.child(last)];
  }
}

/** Whether `part` is the start of `whole`, up to a place in its words. */
function starts(whole: Node, part: Node): boolean {
  if (whole.type !== part.type || !sameAttrs(whole, part)) return false;
  if (whole.isTextblock) return whole.content.cut(0, part.content.size).eq(part.content);
  const last = part.childCount - 1;
  if (last < 0 || last >= whole.childCount) return false;
  for (let i = 0; i < last; i++) if (!same(whole.child(i), part.child(i))) return false;
  return starts(whole.child(last), part.child(last));
}

/** Whether a block became two, with nothing in them but what it had. */
function isSplit({ before, after }: Change): boolean {
  if (before.length !== 1 || after.length !== 2) return false;
  const [whole, first, second] = [before[0]!, after[0]!, after[1]!];
  if (whole.type.spec.code || !hasContent(first) || !starts(whole, first)) return false;
  const rest = whole.slice(sharedStart(whole, first) - 1).content;
  const words = (content: Fragment) => content.textBetween(0, content.size, '\n', '\ufffc');
  // Between the two, words may have been selected and gone.
  return words(rest).endsWith(words(second.content));
}

/** Whether two blocks of text became one. */
function isJoin({ before, after }: Change): boolean {
  if (before.length !== 2 || after.length !== 1) return false;
  const [first, second, whole] = [before[0]!, before[1]!, after[0]!];
  if (!first.isTextblock || !second.isTextblock || !first.sameMarkup(asLike(first, whole)))
    return false;
  if (first.type.spec.code || second.type.spec.code || !hasContent(first)) return false;
  return first.content.append(second.content).eq(whole.content);
}

/** `node` with what `like` keeps for the page. */
const asLike = (like: Node, node: Node) => {
  const own = Object.fromEntries(
    Object.entries(like.attrs).filter(([name]) => OWN_ATTRS.has(name)),
  );
  return node.type.create({ ...node.attrs, ...own }, node.content, node.marks);
};

/** The suggestion that split a paragraph, when joining its halves takes just that back. */
function takenBack(first: Node, second: Node, author: string): string | null {
  const ids = new Set<string>();
  each(second, (s) => ids.add(s?.kind === 'insert' && s.author === author ? s.id : ''));
  const [id] = ids;
  if (ids.size !== 1 || !id) return null;
  let cut = '';
  first.forEach((node) => {
    if (node.marks.some((m) => m.type.name === DEL && m.attrs.id === id)) cut += node.textContent;
    else cut = '';
  });
  return cut && cut === second.textContent ? id : null;
}

/** What the person has proposed in place of a block that they now change again as it was. */
function replacement(change: Change, author: string): Node | null {
  const old = change.before[0]!;
  const s = old.attrs.suggestion as BlockSuggestionAttr | null | undefined;
  if (s?.kind !== 'delete' || s.author !== author) return null;
  const next = change.parent.maybeChild(change.index + 1);
  const its = next?.attrs.suggestion as BlockSuggestionAttr | null | undefined;
  return next?.type === old.type && its?.id === s.id && its.kind === 'insert' ? next : null;
}

/** A block as it is once the suggestions in it are accepted, to stand beside the one that it was. */
function asNew(node: Node): Node {
  const nodes: Node[] = [];
  node.forEach((child) => {
    if (child.marks.some((m) => m.type.name === DEL)) return;
    const s = child.attrs.suggestion as BlockSuggestionAttr | null | undefined;
    if (s?.kind === 'delete') return;
    const marks = child.marks.filter((m) => m.type.name !== INS);
    nodes.push(child.isInline ? child.mark(marks) : asNew(child));
  });
  const attrs = { ...node.attrs };
  if ('bid' in attrs) attrs.bid = null;
  if ('suggestion' in attrs) attrs.suggestion = null;
  return node.type.create(attrs, nodes, node.marks);
}

/* ---- the cursor ---- */

/** A place in the words of some blocks: how many blocks of text come first, and how much of the last one. */
interface Place {
  blocks: number;
  size: number;
}

const isGone = (node: Node) => node.marks.some((m) => m.type.name === DEL);
/** Whether a block of text is one that would stay. */
const isLive = (node: Node) =>
  node.isTextblock &&
  (node.attrs.suggestion as BlockSuggestionAttr | null | undefined)?.kind !== 'delete' &&
  (!node.childCount || !node.children.every(isGone));

function placeOf(doc: Node, start: number, size: number, pos: number): Place | null {
  if (pos < start || pos > start + size) return null;
  const place: Place = { blocks: 0, size: 0 };
  doc.nodesBetween(start, Math.min(start + size, doc.content.size), (node, at) => {
    if (at >= pos) return false;
    if (!isLive(node)) return !node.isTextblock;
    place.blocks++;
    place.size = 0;
    node.forEach((child, offset) => {
      const from = at + 1 + offset;
      if (!isGone(child)) place.size += Math.max(0, Math.min(pos - from, child.nodeSize));
    });
    return false;
  });
  return place.blocks ? place : null;
}

function positionOf(doc: Node, start: number, end: number, place: Place | null) {
  let found: number | undefined;
  let left = place?.blocks ?? 0;
  if (!place) return found;
  doc.nodesBetween(start, Math.min(end, doc.content.size), (node, at) => {
    if (found !== undefined) return false;
    if (at < start || !isLive(node)) return !node.isTextblock;
    if (--left > 0) return false;
    let size = place.size;
    found = at + 1;
    node.forEach((child, offset) => {
      if (isGone(child) || size <= 0) return;
      found = at + 1 + offset + Math.min(size, child.nodeSize);
      size -= child.nodeSize;
    });
    return false;
  });
  return found;
}
