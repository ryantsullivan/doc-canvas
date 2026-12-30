import type { Anchor } from './sidecar.js';
import type { PMNode } from './markdown/types.js';

const CONTEXT = 32;
/** Stands in for an inline atom (a footnote marker, inline math) in the plain text. */
export const OBJECT_CHAR = '\uFFFC';

/**
 * The plain text of a ProseMirror document, with a map back to document positions. Blocks are joined
 * by `\n`; each atom, inline or block, is one {@link OBJECT_CHAR}. `positions[i]` is the document position right
 * before text character `i`; `positions[text.length]` closes the last character.
 */
export interface TextIndex {
  text: string;
  positions: number[];
}

export function indexText(doc: PMNode, isText = defaultIsTextBlock): TextIndex {
  let text = '';
  const positions: number[] = [];
  let lastEnd = 0;
  const walk = (node: PMNode, pos: number): number => {
    if (node.type === 'text') {
      const t = node.text ?? '';
      for (let i = 0; i < t.length; i++) positions.push(pos + i);
      text += t;
      lastEnd = pos + t.length;
      return pos + t.length;
    }
    const children = node.content;
    if (isInlineAtom(node.type) || BLOCK_ATOMS.has(node.type)) {
      if (isInlineAtom(node.type)) {
        positions.push(pos);
        text += OBJECT_CHAR;
        lastEnd = pos + 1;
      } else {
        // A block atom (image, rule, diagram) is a line of its own holding one object character, so
        // an anchor can cover it.
        if (text.length > 0) {
          positions.push(lastEnd);
          text += '\n';
        }
        positions.push(pos);
        text += OBJECT_CHAR;
        lastEnd = pos + 1;
      }
      return pos + 1;
    }
    // Entering a node opens one position (the doc itself opens none).
    let inner = node.type === 'doc' ? pos : pos + 1;
    const textBlock = node.type === 'paragraph' || node.type === 'heading' || isText(node.type);
    if (textBlock && text.length > 0) {
      positions.push(lastEnd);
      text += '\n';
    }
    if (textBlock) lastEnd = inner;
    for (const c of children ?? []) inner = walk(c, inner);
    return node.type === 'doc' ? inner : inner + 1;
  };
  walk(doc, 0);
  positions.push(lastEnd);
  return { text, positions };
}

function defaultIsTextBlock(type: string): boolean {
  return type === 'codeBlock' || type === 'detailsSummary';
}

function isInlineAtom(type: string): boolean {
  return (
    type === 'hardBreak' || type === 'footnoteRef' || type === 'inlineMath' || type === 'rawInline'
  );
}

/** Blocks that hold nothing; any other block without content is only empty. */
const BLOCK_ATOMS = new Set([
  'horizontalRule',
  'image',
  'blockMath',
  'diagram',
  'chart',
  'embed',
  'rawBlock',
]);

/** An anchor for text offsets `[from, to)` of `text`. */
export function makeAnchor(text: string, from: number, to: number): Anchor {
  return {
    quote: text.slice(from, to),
    // Never half an emoji, which a file cannot hold.
    prefix: text.slice(Math.max(0, from - CONTEXT), from).replace(/^[\udc00-\udfff]/, ''),
    suffix: text.slice(to, to + CONTEXT).replace(/[\ud800-\udbff]$/, ''),
  };
}

/**
 * Find an anchor in `text` again. Prefers the occurrence of the quote whose surroundings match best;
 * returns text offsets, or null when the quoted text is gone.
 */
export function findAnchor(text: string, anchor: Anchor): { from: number; to: number } | null {
  const { quote, prefix, suffix } = anchor;
  if (!quote) {
    // A pure insertion point: between its prefix and suffix.
    if (!prefix && !suffix) return { from: 0, to: 0 };
    const exact = text.indexOf(prefix + suffix);
    if (exact >= 0) return { from: exact + prefix.length, to: exact + prefix.length };
    const p = prefix ? lastIndexOfTail(text, prefix) : -1;
    if (p >= 0) return { from: p, to: p };
    const s = suffix ? text.indexOf(suffix.slice(0, Math.min(12, suffix.length))) : -1;
    return s >= 0 ? { from: s, to: s } : null;
  }
  let best: { from: number; score: number } | null = null;
  for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + 1)) {
    const score = matchAround(text, i, i + quote.length, anchor);
    if (!best || score > best.score) best = { from: i, score };
  }
  return best ? { from: best.from, to: best.from + quote.length } : null;
}

/** How many characters around text offsets `[from, to)` are those the anchor remembers. */
export function matchAround(
  text: string,
  from: number,
  to: number,
  { prefix, suffix }: Pick<Anchor, 'prefix' | 'suffix'>,
): number {
  return (
    commonSuffix(text.slice(Math.max(0, from - prefix.length), from), prefix) +
    commonPrefix(text.slice(to, to + suffix.length), suffix)
  );
}

function commonSuffix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/** The offset right after the longest tail of `prefix` (at least 8 characters) found in `text`. */
function lastIndexOfTail(text: string, prefix: string): number {
  for (let len = prefix.length; len >= Math.min(8, prefix.length); len--) {
    const tail = prefix.slice(prefix.length - len);
    const at = text.indexOf(tail);
    if (at >= 0) return at + tail.length;
  }
  return -1;
}
