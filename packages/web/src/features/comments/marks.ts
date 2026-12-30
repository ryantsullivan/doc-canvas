import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import {
  COMMENT_BLOCKS,
  findAnchor,
  indexText,
  makeAnchor,
  type Anchor,
  type PMNode as CoreNode,
} from '@doc-canvas/core';
import { commentedText } from '../../lib/inDoc';

export interface Range {
  from: number;
  to: number;
}

/** The span of each comment mark in the doc, by thread id (first to last character it covers). */
export function commentRanges(doc: PMNode): Map<string, Range> {
  const ranges = new Map<string, Range>();
  for (const { id, from, to } of commentedText(doc)) {
    if (!id) continue;
    const r = ranges.get(id);
    if (r) {
      r.from = Math.min(r.from, from);
      r.to = Math.max(r.to, to);
    } else ranges.set(id, { from, to });
  }
  return ranges;
}

/** The thread ids whose mark covers the given position (innermost last). */
export function commentsAt(doc: PMNode, pos: number): string[] {
  const $pos = doc.resolve(pos);
  const marks = [...($pos.nodeAfter?.marks ?? []), ...($pos.nodeBefore?.marks ?? [])];
  const ids = marks
    .filter((m) => m.type.name === 'comment' && m.attrs.id)
    .map((m) => m.attrs.id as string);
  return [...new Set(ids)];
}

/** An anchor (quote plus context) for document positions `[from, to)`. */
export function anchorFor(doc: PMNode, from: number, to: number): Anchor {
  const { text, positions } = indexText(doc.toJSON() as CoreNode);
  const offset = (pos: number) => {
    const i = positions.findIndex((p) => p >= pos);
    return i < 0 ? text.length : i;
  };
  const a = Math.min(offset(from), text.length);
  const b = Math.max(a, Math.min(offset(to), text.length));
  return makeAnchor(text, a, b);
}

/** Removes the comment mark of one thread wherever it is. */
export function removeCommentMark(tr: Transaction, id: string): Transaction {
  const type = tr.doc.type.schema.marks.comment;
  if (!type) return tr;
  const range = commentRanges(tr.doc).get(id);
  if (range) tr.removeMark(range.from, range.to, type.create({ id }));
  return tr;
}

/** Puts a thread's mark back on the words its anchor names, if they are still there. */
export function restoreCommentMark(tr: Transaction, id: string, anchor: Anchor): Transaction {
  const type = tr.doc.type.schema.marks.comment;
  if (!type || !anchor.quote || anchor.part) return tr;
  const { text, positions } = indexText(tr.doc.toJSON() as CoreNode);
  const found = findAnchor(text, anchor);
  if (found) tr.addMark(positions[found.from]!, positions[found.to - 1]! + 1, type.create({ id }));
  return tr;
}

/** Whether a block takes no comment marks, so that a comment on it is on the whole block. */
export function isWordless(node: PMNode): boolean {
  return node.isBlock && (node.isAtom || node.type.name === 'codeBlock');
}

/** What the person calls a block without words. */
export function blockName(node: PMNode): string {
  return COMMENT_BLOCKS[node.type.name] ?? 'block';
}

/** What a request at the cursor sits on: a range of words, or a whole block that takes no marks. */
export interface Spot extends Range {
  block: PMNode | null;
}

/**
 * Where a request at the cursor goes, since a comment needs something to be on: the block the cursor
 * is in, or the nearest one before it that has words or is a picture, a chart or the like. Null when
 * there is nothing (an empty page).
 */
export function spotBefore({ doc, schema, selection }: EditorState): Spot | null {
  const comment = schema.marks.comment;
  let found: Spot | null = null;
  doc.nodesBetween(0, Math.min(selection.to + 1, doc.content.size), (node, pos) => {
    if (pos >= selection.to || !node.isBlock) return false;
    const holdsWords = node.isTextblock && !!comment && node.type.allowsMarkType(comment);
    if (!holdsWords) {
      if (!node.isTextblock && !node.isAtom) return true;
      if (COMMENT_BLOCKS[node.type.name])
        found = { from: pos, to: pos + node.nodeSize, block: node };
      return false;
    }
    // Without the slash and the query that opened the menu.
    const own = pos + node.nodeSize > selection.from;
    const text = own ? node.textContent.replace(/(^|\s)\/[^/]*$/, '') : node.textContent;
    if (text.trim()) found = { from: pos + 1, to: pos + 1 + node.content.size, block: null };
    return false;
  });
  return found;
}
