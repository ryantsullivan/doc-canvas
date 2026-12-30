import type { Node } from '@tiptap/pm/model';
import { perDoc } from '@doc-canvas/core';

/** What the page looks for in the whole document on each key. */
const LOOKED_FOR = [
  'heading',
  'codeBlock',
  'table',
  'bulletList',
  'orderedList',
  'taskList',
  'blockquote',
  'detailsSummary',
  'footnoteRef',
  'footnoteDef',
] as const;
type LookedFor = (typeof LOOKED_FOR)[number];
const NAMES: ReadonlySet<string> = new Set(LOOKED_FOR);

export interface Found {
  node: Node;
  pos: number;
}

const inBlock = perDoc((block): readonly Found[] => {
  const found: Found[] = [];
  if (NAMES.has(block.type.name)) found.push({ node: block, pos: 0 });
  block.descendants((node, pos) => {
    if (NAMES.has(node.type.name)) found.push({ node, pos: pos + 1 });
  });
  return found;
});

const byName = perDoc((doc) => {
  const all = new Map<string, Found[]>();
  doc.forEach((block, start) => {
    for (const { node, pos } of inBlock(block)) {
      const same = all.get(node.type.name);
      if (same) same.push({ node, pos: start + pos });
      else all.set(node.type.name, [{ node, pos: start + pos }]);
    }
  });
  return all;
});

/**
 * Every node of a kind, in document order, also inside of others. Quick however long the document is, as
 * only the blocks that changed are read again.
 */
export const allOf = (doc: Node, name: LookedFor): readonly Found[] => byName(doc).get(name) ?? [];

/** A stretch of text with a comment on it. */
export interface Commented {
  id: string;
  from: number;
  to: number;
}

const commentedInBlock = perDoc((block): readonly Commented[] => {
  const found: Commented[] = [];
  block.descendants((node, pos) => {
    if (!node.isText) return;
    for (const mark of node.marks)
      if (mark.type.name === 'comment')
        found.push({
          id: String(mark.attrs.id ?? ''),
          from: pos + 1,
          to: pos + 1 + node.nodeSize,
        });
  });
  return found;
});

/** Every text that a comment is on, in document order. */
export const commentedText = perDoc((doc): readonly Commented[] => {
  const found: Commented[] = [];
  doc.forEach((block, start) => {
    for (const { id, from, to } of commentedInBlock(block))
      found.push({ id, from: from + start, to: to + start });
  });
  return found;
});

/** Whether there is any text at all. */
export function hasText(doc: Node): boolean {
  for (let i = 0; i < doc.childCount; i++) if (doc.child(i).textContent) return true;
  return false;
}
