import { grid, longestWord, PAD, titleNote, TITLE } from './common.js';

export type NodeShape = 'rect' | 'pill' | 'circle' | 'diamond' | 'cylinder';

/**
 * The size of a box that holds `label` (and `note`) without overflow, for the shapes `Box` draws.
 * The label wraps at `maxWidth`; the box is never narrower than `minWidth`.
 */
export function nodeSize(
  label: string,
  note: string | undefined,
  shape: NodeShape = 'rect',
  maxWidth = 176,
  minWidth = 96,
  size = TITLE,
): { w: number; h: number } {
  // Never so narrow that an ordinary word has to break: widen up to 240px for the longest one.
  const lw = Math.max(longestWord(label, size, 600), note ? longestWord(note, size - 1, 400) : 0);
  const need =
    shape === 'diamond'
      ? (lw + 8) * 2 + 4
      : shape === 'circle'
        ? (lw + 8) / 0.7
        : shape === 'pill'
          ? lw + PAD * 2 + 20
          : lw + PAD * 2 + 4;
  maxWidth = Math.max(maxWidth, Math.min(240, Math.ceil(need)));
  const lo = Math.min(minWidth, maxWidth);
  switch (shape) {
    case 'diamond': {
      // Box wraps a diamond's label to half its width; the label fits inside the rhombus when it
      // spans at most half the width and half the height.
      const t = titleNote(label, note, Math.max(40, maxWidth / 2 - 8), size);
      return {
        w: grid(Math.max(lo, t.width * 2 + 16, 104)),
        h: grid(Math.max(56, t.height * 2 + 16)),
      };
    }
    case 'circle': {
      const t = titleNote(label, note, Math.max(40, maxWidth * 0.7 - 4), size);
      const w = grid(Math.max(lo, t.width / 0.7 + 4, 64));
      return { w, h: grid(Math.max(48, t.height * 1.5 + 16)) };
    }
    case 'pill': {
      const t = titleNote(label, note, Math.max(40, maxWidth - PAD * 2 - 16), size);
      return {
        w: grid(Math.max(lo, t.width + PAD * 2 + 16)),
        h: grid(Math.max(36, t.height + 16)),
      };
    }
    case 'cylinder': {
      const t = titleNote(label, note, Math.max(40, maxWidth - PAD * 2), size);
      return {
        w: grid(Math.max(lo, t.width + PAD * 2)),
        h: grid(Math.max(56, t.height + PAD * 2 + 20)),
      };
    }
    default: {
      const t = titleNote(label, note, Math.max(40, maxWidth - PAD * 2), size);
      return {
        w: grid(Math.max(lo, t.width + PAD * 2)),
        h: grid(Math.max(40, t.height + PAD * 2)),
      };
    }
  }
}
