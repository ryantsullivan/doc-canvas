import type { Node as PMNode } from '@tiptap/pm/model';
import { perDoc } from '@doc-canvas/core';
import { allOf } from '../../../lib/inDoc';

export interface OutlineHeading {
  /** Position before the heading node. */
  pos: number;
  level: number;
  text: string;
}

/** The doc's headings in order; headings with no text are left out. */
export function headingsOf(doc: PMNode): OutlineHeading[] {
  return allOf(doc, 'heading').flatMap(({ node, pos }) => {
    const { text } = wordsOf(node);
    return text ? [{ pos, level: Number(node.attrs.level) || 1, text }] : [];
  });
}

/** Of a heading with a suggestion, the new words, so that both do not run together. */
const wordsOf = perDoc((heading) => {
  let text = '';
  heading.descendants((n) => {
    if (!n.marks.some((m) => m.type.name === 'suggestionDelete')) text += n.text ?? '';
  });
  return { text: text.trim() };
});

/** Indent levels relative to the shallowest heading, so a doc that starts at H2 is not indented. */
export function indentLevels(headings: OutlineHeading[]): number[] {
  const min = Math.min(...headings.map((h) => h.level));
  return headings.map((h) => h.level - min);
}

/** The heading `h` was, after edits that may have moved it: the nearest with its words and level. */
export function sameHeading(now: OutlineHeading[], h: OutlineHeading): OutlineHeading | undefined {
  return now
    .filter((x) => x.text === h.text && x.level === h.level)
    .sort((a, b) => Math.abs(a.pos - h.pos) - Math.abs(b.pos - h.pos))[0];
}
