import type { PMNode } from './markdown/types.js';

const WORD = /[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu;

/** How many words a text has. The engine counts them the same way (`words.rs`). */
export function countWords(text: string): number {
  return text.match(WORD)?.length ?? 0;
}

/** The words of a doc, each block on a line of its own. */
export function plainText(node: PMNode): string {
  if (node.type === 'text') return node.text ?? '';
  return `${(node.content ?? []).map(plainText).join('')}\n`;
}

const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;

/** Whether a text starts in a script that runs from right to left; null when it has no letters. */
export function isRightToLeft(text: string): boolean | null {
  const first = /\p{L}/u.exec(text)?.[0];
  return first ? RIGHT_TO_LEFT.test(first) : null;
}
