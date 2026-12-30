import { Fragment, type Mark, type Node, type Schema } from '@tiptap/pm/model';
import type { Transform } from '@tiptap/pm/transform';
import { perDoc } from './per-doc.js';
import type { SuggestionMeta } from './sidecar.js';

/**
 * Tracked changes on a ProseMirror document. A suggestion is a set of ranges that share an `id`:
 * inline text with a `suggestionInsert` mark (proposed for adding) or a `suggestionDelete` mark
 * (proposed for removal), and blocks that cannot hold marks (code, rules, images, diagrams…) with a
 * `suggestion` node attribute `{ id, kind, author, reason, createdAt }`. These functions work on any
 * Transform, so the studio and the canvas apply the same edits.
 */

export interface SuggestionRange {
  id: string;
  kind: 'insert' | 'delete';
  from: number;
  to: number;
  attrs: Record<string, unknown>;
  /** True for a block tracked by its node attribute rather than by marks. */
  block: boolean;
}

export interface SuggestionSummary {
  id: string;
  author: string;
  reason: string;
  /** Proposed text to add, and text proposed for removal, for display. */
  inserted: string;
  deleted: string;
  /** Start of the first range and end of the last, for ordering and scrolling. */
  from: number;
  to: number;
}

export interface BlockSuggestionAttr {
  id: string;
  kind: 'insert' | 'delete';
  author: string;
  reason: string;
  createdAt: string;
}

const INS = 'suggestionInsert';
const DEL = 'suggestionDelete';

/** Whether the block tracks suggestions with its `suggestion` attribute. */
function tracksByAttr(node: Node): boolean {
  return !node.isInline && 'suggestion' in node.attrs;
}

/**
 * Every suggestion range in the document, in document order. Adjacent text with one id is merged. A block
 * that did not change is not read again: the page asks for these several times on each key.
 */
export const suggestionRanges = perDoc((doc): readonly SuggestionRange[] => {
  const out: SuggestionRange[] = [];
  doc.forEach((block, pos) => {
    for (const r of rangesOfBlock(block)) out.push({ ...r, from: r.from + pos, to: r.to + pos });
  });
  return out;
});

/** The ranges of a block at the top, and of what is in it, counted from its start. */
const rangesOfBlock = perDoc((block): readonly SuggestionRange[] => {
  const out: SuggestionRange[] = [];
  const visit = (node: Node, pos: number): boolean => {
    if (tracksByAttr(node)) {
      const s = node.attrs.suggestion as BlockSuggestionAttr | null;
      if (s)
        out.push({
          id: s.id,
          kind: s.kind,
          from: pos,
          to: pos + node.nodeSize,
          attrs: { ...s },
          block: true,
        });
      return false;
    }
    if (!node.isInline) return true;
    for (const mark of node.marks) {
      if (mark.type.name !== INS && mark.type.name !== DEL) continue;
      const kind = mark.type.name === INS ? 'insert' : 'delete';
      const id = String(mark.attrs.id);
      const last = out[out.length - 1];
      if (last && !last.block && last.id === id && last.kind === kind && last.to === pos) {
        last.to = pos + node.nodeSize;
      } else {
        out.push({
          id,
          kind,
          from: pos,
          to: pos + node.nodeSize,
          attrs: { ...mark.attrs },
          block: false,
        });
      }
    }
    return false;
  };
  if (visit(block, 0)) block.descendants((node, pos) => visit(node, pos + 1));
  return out;
});

/** One entry per suggestion id, in document order. */
export const listSuggestions = perDoc((doc): readonly SuggestionSummary[] => {
  const byId = new Map<string, SuggestionSummary>();
  /** What stands before the next text of a side: the suggestion may leave out what is between. */
  const between = new Map<string, { insert: string; delete: string }>();
  const ranges = suggestionRanges(doc);
  if (!ranges.length) return [];
  const read = rangeReader(doc);
  for (const r of ranges) {
    let s = byId.get(r.id);
    if (!s) {
      s = {
        id: r.id,
        author: String(r.attrs.author ?? ''),
        reason: String(r.attrs.reason ?? ''),
        inserted: '',
        deleted: '',
        from: r.from,
        to: r.to,
      };
      byId.set(r.id, s);
      between.set(r.id, { insert: '', delete: '' });
    }
    const gap = between.get(r.id)!;
    if (r.block) gap.insert = gap.delete = '\n';
    else if (r.from > s.to) gap.insert = gap.delete = read.text(s.to, r.from, '') ? ' … ' : '\n';
    const text = r.block ? blockLabel(doc.nodeAt(r.from)) : read.text(r.from, r.to, '\n');
    const side = r.kind === 'insert' ? 'inserted' : 'deleted';
    s[side] += (s[side] && gap[r.kind]) + text;
    gap[r.kind] = '';
    s.to = Math.max(s.to, r.to);
  }
  return [...byId.values()];
});

/** Reads ranges of a document from the blocks that they are in, and not by going past all that come before. */
export const rangeReader = perDoc((doc) => {
  const starts: number[] = [];
  doc.forEach((_, start) => void starts.push(start));
  /** The block at the top that a position is in or just before. */
  const blockAt = (pos: number) => {
    let [low, high] = [0, starts.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle]! <= pos) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  /** Each block that has some of the range, with what part of its content that is. */
  const parts = (from: number, to: number) => {
    const out: { block: Node; from: number; to: number }[] = [];
    for (let i = blockAt(from); i < starts.length && starts[i]! < to; i++) {
      const block = doc.child(i);
      const inside = starts[i]! + 1;
      const part = {
        block,
        from: Math.max(0, from - inside),
        to: Math.min(block.content.size, to - inside),
      };
      if (block.isLeaf ? from < inside : part.from < part.to) out.push(part);
    }
    return out;
  };
  const text = (from: number, to: number, separator: string) =>
    parts(from, to)
      .map((p) => (p.block.isLeaf ? ' ' : p.block.textBetween(p.from, p.to, separator, ' ')))
      .join(separator);
  return {
    /** The words, with a space for each picture and the like. */
    text,
    /** The text and the other nodes in a line. */
    inline(from: number, to: number): Node[] {
      const found: Node[] = [];
      for (const p of parts(from, to))
        if (!p.block.isLeaf)
          p.block.nodesBetween(p.from, p.to, (n) => void (n.isInline && found.push(n)));
      return found;
    },
  };
});

function blockLabel(node: Node | null): string {
  if (!node) return '';
  if (node.textContent) return node.textContent;
  return `[${node.type.name}]`;
}

/** The author string stored on marks: `claude` for Claude, the person's name otherwise. */
export function authorKey(meta: SuggestionMeta): string {
  return meta.author.kind === 'claude' ? 'claude' : meta.author.name;
}

function markAttrs(meta: SuggestionMeta): Record<string, unknown> {
  return { id: meta.id, author: authorKey(meta), reason: meta.reason, createdAt: meta.createdAt };
}

/**
 * Propose replacing `[from, to)` with `content` (a string, inline nodes, or a fragment). The old text
 * is marked for deletion and the new content is inserted right after it, marked as proposed. Text in
 * the range that the same author had only proposed is removed outright; other authors' open
 * suggestions in the range are left as they are.
 */
export function suggestReplace(
  tr: Transform,
  from: number,
  to: number,
  content: Fragment | readonly Node[] | string,
  meta: SuggestionMeta,
): Transform {
  const schema = tr.doc.type.schema;
  let fragment: Fragment;
  if (typeof content === 'string') {
    fragment = content ? Fragment.from(schema.text(content)) : Fragment.empty;
  } else if (content instanceof Fragment) {
    fragment = content;
  } else {
    fragment = Fragment.fromArray([...content]);
  }
  const start = tr.mapping.maps.length;
  if (to > from) markDeleted(tr, from, to, meta);
  const at = tr.mapping.slice(start).map(to, 1);
  if (fragment.size) tr.insert(at, proposeFragment(fragment, meta, schema));
  return tr;
}

/** Propose inserting block nodes at `pos` (a position between blocks). */
export function suggestInsertBlocks(
  tr: Transform,
  pos: number,
  blocks: readonly Node[],
  meta: SuggestionMeta,
): Transform {
  const schema = tr.doc.type.schema;
  tr.insert(pos, proposeFragment(Fragment.fromArray([...blocks]), meta, schema));
  return tr;
}

/** Propose deleting everything between `from` and `to`, whole blocks included. */
export function suggestDeleteRange(
  tr: Transform,
  from: number,
  to: number,
  meta: SuggestionMeta,
): Transform {
  markDeleted(tr, from, to, meta);
  return tr;
}

/**
 * Mark `[from, to)` as proposed for deletion. The author's own pending insertions are removed for real;
 * text already proposed for deletion, or proposed by another author, keeps its suggestion.
 */
function markDeleted(tr: Transform, from: number, to: number, meta: SuggestionMeta) {
  const schema = tr.doc.type.schema;
  const author = authorKey(meta);
  const start = tr.mapping.maps.length;
  removeOwnInsertions(tr, from, to, author);
  const map = tr.mapping.slice(start);
  const a = map.map(from, 1);
  const b = map.map(to, -1);
  if (b <= a) return;
  const delMark = schema.marks[DEL]!.create(markAttrs(meta));
  const marks: [number, number][] = [];
  const blocks: [number, Node][] = [];
  tr.doc.nodesBetween(a, b, (node, pos) => {
    if (tracksByAttr(node)) {
      // A mark-less block the range touches is proposed for deletion whole: its text cannot be
      // struck through in part.
      if (!node.attrs.suggestion) blocks.push([pos, node]);
      return false;
    }
    if (!node.isInline) return true;
    const taken = node.marks.some((m) => m.type.name === DEL || m.type.name === INS);
    if (!taken) marks.push([Math.max(a, pos), Math.min(b, pos + node.nodeSize)]);
    return false;
  });
  for (const [x, y] of marks) tr.addMark(x, y, delMark);
  // From the end backwards, because a block in an invalid place gets what it lacks before it.
  for (const [pos, node] of blocks.reverse()) {
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, suggestion: blockAttr(meta, 'delete') });
  }
}

function blockAttr(meta: SuggestionMeta, kind: 'insert' | 'delete'): BlockSuggestionAttr {
  return {
    id: meta.id,
    kind,
    author: authorKey(meta),
    reason: meta.reason,
    createdAt: meta.createdAt,
  };
}

function removeOwnInsertions(tr: Transform, from: number, to: number, author: string) {
  const ranges: [number, number][] = [];
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (tracksByAttr(node)) {
      const s = node.attrs.suggestion as BlockSuggestionAttr | null;
      if (s?.kind === 'insert' && s.author === author && pos >= from && pos + node.nodeSize <= to) {
        ranges.push([pos, pos + node.nodeSize]);
      }
      return false;
    }
    if (node.isInline && node.marks.some((m) => m.type.name === INS && m.attrs.author === author)) {
      ranges.push([Math.max(from, pos), Math.min(to, pos + node.nodeSize)]);
    }
    return true;
  });
  for (const [a, b] of ranges.reverse()) {
    const before = tr.mapping.maps.length;
    tr.delete(a, b);
    pruneEmpty(tr, tr.mapping.slice(before).map(a, -1));
  }
}

/** Mark every inline node and every mark-less block of a fragment as a proposed insertion. */
function proposeFragment(fragment: Fragment, meta: SuggestionMeta, schema: Schema): Fragment {
  const mark = schema.marks[INS]!.create(markAttrs(meta));
  return markFragment(fragment, mark, meta);
}

function markFragment(fragment: Fragment, mark: Mark, meta: SuggestionMeta): Fragment {
  const nodes: Node[] = [];
  fragment.forEach((node) => {
    if (tracksByAttr(node)) {
      nodes.push(
        node.type.create(
          { ...node.attrs, suggestion: blockAttr(meta, 'insert') },
          node.content,
          node.marks,
        ),
      );
    } else if (node.isInline) {
      nodes.push(node.mark(mark.addToSet(node.marks)));
    } else {
      nodes.push(node.copy(markFragment(node.content, mark, meta)));
    }
  });
  return Fragment.fromArray(nodes);
}

/** Accept a suggestion: its insertions become plain content and its deletions are removed. */
export function acceptSuggestion(tr: Transform, id: string): Transform {
  return settle(tr, id, 'accept');
}

/** Reject a suggestion: its insertions are removed and its deletions become plain content again. */
export function rejectSuggestion(tr: Transform, id: string): Transform {
  return settle(tr, id, 'reject');
}

/** Accept or reject every suggestion, or every suggestion from one author (see {@link authorKey}). */
export function settleAll(tr: Transform, how: 'accept' | 'reject', author?: string): Transform {
  const ids = new Set(
    suggestionRanges(tr.doc)
      .filter((r) => author === undefined || r.attrs.author === author)
      .map((r) => r.id),
  );
  for (const id of ids) settle(tr, id, how);
  return tr;
}

function settle(tr: Transform, id: string, how: 'accept' | 'reject'): Transform {
  const schema = tr.doc.type.schema;
  const ranges = suggestionRanges(tr.doc).filter((r) => r.id === id);
  const removeKind = how === 'accept' ? 'delete' : 'insert';
  const start = tr.mapping.maps.length;
  // Clear what stays first, then delete, both from the end backwards: a change can move what is after
  // it, also when it only clears an attribute, as a block in an invalid place gets what it lacks.
  for (const r of ranges.filter((r) => r.kind !== removeKind).reverse()) {
    if (r.block) {
      const node = tr.doc.nodeAt(r.from)!;
      tr.setNodeMarkup(r.from, undefined, { ...node.attrs, suggestion: null });
    } else {
      tr.removeMark(r.from, r.to, schema.marks[r.kind === 'insert' ? INS : DEL]!);
    }
  }
  const cleared = tr.mapping.slice(start);
  const doomed = ranges.filter((r) => r.kind === removeKind).sort((a, b) => b.from - a.from);
  for (const r of doomed) {
    const from = cleared.map(r.from, 1);
    const before = tr.mapping.maps.length;
    tr.delete(from, Math.max(from, cleared.map(r.to, -1)));
    pruneEmpty(tr, tr.mapping.slice(before).map(from, -1));
  }
  return tr;
}

/**
 * After a deletion at `pos`, remove the highest ancestor block that is now empty (no text and no
 * atoms), so a rejected list or table leaves nothing behind. The document keeps at least one block.
 */
function pruneEmpty(tr: Transform, pos: number) {
  const $pos = tr.doc.resolve(Math.max(0, Math.min(pos, tr.doc.content.size)));
  let target = -1;
  // An ancestor whose only content is an empty block is empty too, so this finds the highest one.
  for (let d = $pos.depth; d >= 1; d--) {
    if (isEmptyBlock($pos.node(d))) target = d;
    else break;
  }
  // A cell stays where it is, empty: without it, the rest of its row would move to other columns.
  if (target < 1 || $pos.node(target - 1).type.name === 'tableRow') return;
  const from = $pos.before(target);
  const to = $pos.after(target);
  if (target === 1 && tr.doc.childCount === 1) {
    // The document needs one block: leave an empty paragraph.
    if ($pos.node(1).type.name !== 'paragraph') {
      tr.replaceWith(from, to, tr.doc.type.schema.nodes.paragraph!.create());
    }
    return;
  }
  tr.delete(from, to);
}

function isEmptyBlock(node: Node): boolean {
  if (node.isTextblock) return node.content.size === 0;
  if (node.isLeaf) return false;
  let empty = true;
  node.descendants((child) => {
    if (!empty) return false;
    if (child.isText || child.isAtom || (child.isLeaf && !child.isTextblock)) empty = false;
    return empty;
  });
  return empty;
}
