import type { PMNode } from '@doc-canvas/core';

/** What an export says in place of an embed that it cannot hold. */
export function leftOut(attrs: Record<string, unknown>): string {
  const what = String(attrs.title || attrs.src || '');
  const open = 'Open the document in the canvas to see it.';
  if (attrs.kind)
    return `A part of ${what || 'another file'} could not be drawn in this copy. ${open}`;
  return `An embedded page${what ? `, ${what},` : ''} is not included in this copy. ${open}`;
}

/** Leaf nodes the Markdown writer counts when it decides a block is wholly a suggestion. */
export const INLINE_LEAVES = new Set([
  'text',
  'hardBreak',
  'footnoteRef',
  'inlineMath',
  'rawInline',
]);

/** Blocks with no content of their own, which always count as shown. */
export const BLOCK_ATOMS = new Set([
  'codeBlock',
  'horizontalRule',
  'image',
  'blockMath',
  'diagram',
  'chart',
  'embed',
  'rawBlock',
]);

/** What a node's leaves show: none counted, all left out, or at least one shown. */
const EMPTY = 0;
const HIDDEN = 1;
const SHOWN = 2;

/**
 * As core's serializer: a block whose every leaf is left out (a proposed insertion, or accepted, a
 * deletion) goes whole, so no empty paragraph, heading or bullet is left behind. `attrHidden` says
 * whether a node tracked by its `suggestion` attribute is left out, `textHidden` whether an inline
 * leaf is. The answer for each node is kept, so asking about every node of a doc stays linear.
 */
export function wholeBlockHidden(
  attrHidden: (node: PMNode) => boolean,
  textHidden: (node: PMNode) => boolean,
): (node: PMNode) => boolean {
  const known = new WeakMap<PMNode, number>();
  const state = (n: PMNode): number => {
    const cached = known.get(n);
    if (cached !== undefined) return cached;
    let s: number;
    if (n.attrs && n.attrs.suggestion != null) s = attrHidden(n) ? HIDDEN : SHOWN;
    else if (INLINE_LEAVES.has(n.type)) s = textHidden(n) ? HIDDEN : SHOWN;
    else if (!n.content?.length && BLOCK_ATOMS.has(n.type)) s = SHOWN;
    else {
      s = EMPTY;
      for (const c of n.content ?? []) {
        s = Math.max(s, state(c));
        if (s === SHOWN) break;
      }
    }
    known.set(n, s);
    return s;
  };
  return (node) => attrHidden(node) || state(node) === HIDDEN;
}
