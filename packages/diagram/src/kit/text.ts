import { ADVANCES, METRIC_CHARS, UNITS_PER_EM } from './metrics.js';

export type Weight = 400 | 600;

const INDEX = new Map<string, number>([...METRIC_CHARS].map((c, i) => [c, i]));
/** Width of a glyph we have no metrics for (CJK and others): about one em. */
const WIDE = UNITS_PER_EM * 0.95;
/** Fallback for other narrow scripts: the width of a lowercase "n". */
const NARROW = ADVANCES[400][INDEX.get('n')!]!;

/** The width of a line of text set in Inter at this size and weight, in pixels. */
export function measureText(text: string, size = 13, weight: Weight = 400): number {
  const table = ADVANCES[nearestWeight(weight)];
  let units = 0;
  for (const ch of text) {
    const i = INDEX.get(ch);
    if (i !== undefined) units += table[i]!;
    else units += isWide(ch) ? WIDE : NARROW;
  }
  return (units / UNITS_PER_EM) * size;
}

/** The metrics table for any weight: 500 and up use the semibold widths, the rest the regular. */
export function nearestWeight(weight: unknown): Weight {
  const n = weight === 'bold' ? 700 : Number(weight);
  return Number.isFinite(n) && n >= 500 ? 600 : 400;
}

function isWide(ch: string): boolean {
  const c = ch.codePointAt(0)!;
  return (
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0x1f300 && c <= 0x1faff) ||
    (c >= 0x20000 && c <= 0x3fffd)
  );
}

/**
 * Break text into lines no wider than `maxWidth`, at spaces where it can, inside a word where it
 * must. An explicit "\n" always starts a new line.
 */
export function wrapText(
  text: string,
  maxWidth: number,
  size = 13,
  weight: Weight = 400,
): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push('');
      continue;
    }
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (measureText(next, size, weight) <= maxWidth) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      if (measureText(word, size, weight) <= maxWidth) {
        line = word;
        continue;
      }
      // A word longer than the line: break it by characters.
      let part = '';
      for (const ch of word) {
        if (part && measureText(part + ch, size, weight) > maxWidth) {
          out.push(part);
          part = '';
        }
        part += ch;
      }
      line = part;
    }
    out.push(line);
  }
  return out;
}

/** The line height used for labels: 1.3 times the font size, rounded to a half pixel. */
export function lineHeight(size: number): number {
  return Math.round(size * 1.3 * 2) / 2;
}

/** The size of a block of wrapped text. */
export function textBlock(
  text: string,
  maxWidth: number,
  size = 13,
  weight: Weight = 400,
): { lines: string[]; width: number; height: number } {
  const lines = wrapText(text, maxWidth, size, weight);
  const width = Math.max(0, ...lines.map((l) => measureText(l, size, weight)));
  return { lines, width, height: lines.length * lineHeight(size) };
}
