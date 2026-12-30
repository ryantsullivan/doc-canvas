import { indexText, makeAnchor, matchAround, findAnchor, type TextIndex } from './anchor.js';
import type { PMNode } from './markdown/types.js';
import type { Anchor, AnchorPart } from './sidecar.js';

/**
 * What people call the blocks that take no marks. A comment on one is on the whole block: its anchor
 * quotes the one character the block is in the text (a code block's first line), and its `part` names the kind of
 * block, with no diagram, and the words that tell it from others.
 */
export const COMMENT_BLOCKS: Record<string, string> = {
  image: 'image',
  diagram: 'diagram',
  chart: 'chart',
  codeBlock: 'code block',
  blockMath: 'formula',
  embed: 'embed',
  horizontalRule: 'line',
};

/** The kind of block a comment is on as a whole, in words; null for any other comment. */
export function commentedBlock(anchor: Anchor | undefined): string | null {
  const part = anchor?.part;
  if (!part || part.diagram !== '' || typeof part.name !== 'string') return null;
  return Object.values(COMMENT_BLOCKS).includes(part.name) ? part.name : null;
}

const firstLine = (s: string) => (s.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 80);

/** The words that tell a block from others of its kind: its alt text, title, or first line. */
function wordsOf(node: PMNode): string {
  const a = node.attrs ?? {};
  switch (node.type) {
    case 'codeBlock':
      return firstLine((node.content ?? []).map((c) => c.text ?? '').join(''));
    case 'blockMath':
      return firstLine(String(a.latex ?? ''));
    case 'chart':
      return firstLine(String(a.title || a.src || ''));
    case 'embed':
      return firstLine(String(a.title || a.src || ''));
    default:
      return firstLine(String(a.alt || a.src || ''));
  }
}

interface Spot {
  words: string;
  /** Text offsets of what the anchor quotes. */
  from: number;
  to: number;
  /** The block's position in the document. */
  pos: number;
}

/** Every block of one kind, with its place in the text. */
function spotsOf(doc: PMNode, { text, positions }: TextIndex, kind: string): Spot[] {
  const out: Spot[] = [];
  // Positions only grow, so each search starts where the last one ended.
  let at = 0;
  const walk = (node: PMNode, pos: number): number => {
    if (node.type === 'text') return pos + (node.text ?? '').length;
    if (COMMENT_BLOCKS[node.type] === kind) {
      const atom = node.type !== 'codeBlock';
      const start = atom ? pos : pos + 1;
      while (at < positions.length && positions[at]! < start) at++;
      const words = wordsOf(node);
      let from = at;
      let to = at + 1;
      if (!atom) {
        const code = (node.content ?? []).map((c) => c.text ?? '').join('');
        from = at + Math.max(0, code.indexOf(words));
        to = from + words.length;
      }
      out.push({ words, from, to: Math.min(to, text.length), pos });
    }
    if (!node.content) return pos + (LEAVES.has(node.type) ? 1 : 2);
    let inner = node.type === 'doc' ? pos : pos + 1;
    for (const c of node.content) inner = walk(c, inner);
    return node.type === 'doc' ? inner : inner + 1;
  };
  walk(doc, 0);
  return out;
}

/** Nodes that hold nothing and are one position long; an empty block is two. */
const LEAVES = new Set([
  'horizontalRule',
  'image',
  'blockMath',
  'diagram',
  'chart',
  'embed',
  'rawBlock',
  'hardBreak',
  'footnoteRef',
  'inlineMath',
  'rawInline',
]);

/** An anchor for a comment on the whole block at `pos`. Null when that block carries marks itself. */
export function blockAnchor(doc: PMNode, pos: number, type: string): Anchor | null {
  const kind = COMMENT_BLOCKS[type];
  if (!kind) return null;
  const idx = indexText(doc);
  const spot = spotsOf(doc, idx, kind).find((s) => s.pos === pos);
  if (!spot) return null;
  const part: AnchorPart = { diagram: '', name: kind, ...(spot.words ? { text: spot.words } : {}) };
  return { ...makeAnchor(idx.text, spot.from, spot.to), part };
}

/**
 * Finds the block a comment is on again: the one of its kind with the same words, or failing that the
 * one with the same text around it, so a new picture in the same place keeps its comments while a
 * picture that was deleted does not hand them to another.
 */
export function findCommentedBlock(
  doc: PMNode,
  anchor: Anchor,
  idx = indexText(doc),
): { from: number; to: number; pos: number } | null {
  const kind = commentedBlock(anchor);
  if (!kind) return null;
  let best: { spot: Spot; score: number } | null = null;
  for (const spot of spotsOf(doc, idx, kind)) {
    const near = matchAround(idx.text, spot.from, spot.to, anchor);
    const same = spot.words === (anchor.part?.text ?? '');
    const whole = anchor.prefix.length + anchor.suffix.length;
    if (!same && near < Math.min(8, whole)) continue;
    const score = near + (same ? 100 : 0);
    if (!best || score > best.score) best = { spot, score };
  }
  return best && { from: best.spot.from, to: best.spot.to, pos: best.spot.pos };
}

/** Finds any thread's anchor in the text: on a whole block, or on words. */
export function findThread(
  doc: PMNode,
  idx: TextIndex,
  anchor: Anchor,
): { from: number; to: number } | null {
  return commentedBlock(anchor)
    ? findCommentedBlock(doc, anchor, idx)
    : findAnchor(idx.text, anchor);
}
