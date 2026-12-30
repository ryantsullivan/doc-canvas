import { lineHeight, measureText, wrapText, type Weight } from '../text.js';
import type { Rect } from '../geometry.js';

/**
 * Shared measures for the layout helpers, so every helper sets text and spacing the same way: a
 * 4px grid, 13px/600 titles, 12px notes, 11px small labels, 8px radii.
 */
export const TITLE = 13;
export const NOTE = 12;
export const SMALL = 11;
export const PAD = 12;
export const GAP = 16;
export const RADIUS = 8;

/** Where a helper draws: its own offsets and width, inside the frame. */
export interface Placement {
  /** Left edge in the frame. Defaults to 16 when the helper draws its own frame, else 0. */
  x?: number;
  /** Top edge in the frame. Defaults to 16 when the helper draws its own frame, else 0. */
  y?: number;
  /** The width to draw in. Defaults to the frame width less the margins. */
  width?: number;
  /** What the picture shows, for screen readers (used when the helper draws its own frame). */
  title?: string;
}

export interface Area {
  x: number;
  y: number;
  w: number;
  /** The frame height the helper needs to show `h` pixels of content when it draws its own frame. */
  frameHeight: (h: number) => number;
}

/** The rectangle a helper draws in, from its props and the frame width. */
export function placeArea(p: Placement, frameWidth: number, inFrame: boolean): Area {
  const margin = inFrame ? 0 : 16;
  const x = p.x ?? margin;
  const y = p.y ?? margin;
  const right = Math.min(x, 16);
  const w = Math.max(40, Math.min(p.width ?? frameWidth - x - right, frameWidth - x));
  const bottom = Math.min(y, 16);
  return { x, y, w, frameHeight: (h: number) => Math.ceil(y + h + bottom) };
}

/** Round up to the 4px grid. */
export function grid(n: number): number {
  return Math.ceil(n / 4 - 1e-6) * 4;
}

/** Round to the nearest 4px. */
export function snap(n: number): number {
  return Math.round(n / 4) * 4;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** The size of a block of wrapped text, with its lines. */
export interface TextSize {
  lines: string[];
  width: number;
  height: number;
}

export function sizeText(text: string, maxWidth: number, size: number, weight: Weight): TextSize {
  if (!text) return { lines: [], width: 0, height: 0 };
  const lines = wrapText(text, Math.max(8, maxWidth), size, weight);
  return {
    lines,
    width: Math.max(0, ...lines.map((l) => measureText(l, size, weight))),
    height: lines.length * lineHeight(size),
  };
}

/** The widest a single line of this text can be (its longest unbroken line). */
export function naturalWidth(text: string, size: number, weight: Weight): number {
  return Math.max(0, ...text.split('\n').map((l) => measureText(l, size, weight)));
}

/** The longest word, the narrowest a label can wrap to without breaking inside a word. */
export function longestWord(text: string, size: number, weight: Weight): number {
  return Math.max(0, ...text.split(/\s+/).map((w) => measureText(w, size, weight)));
}

/** A title with an optional note, as a Box draws them: the block's width and height. */
export function titleNote(
  label: string,
  note: string | undefined,
  maxWidth: number,
  size = TITLE,
): { width: number; height: number } {
  const t = label ? sizeText(label, maxWidth, size, 600) : { width: 0, height: 0 };
  const n = note ? sizeText(note, maxWidth, Math.max(10, size - 1), 400) : undefined;
  return {
    width: Math.max(t.width, n?.width ?? 0),
    height: t.height + (n && n.lines.length ? n.height + (label ? 2 : 0) : 0),
  };
}

/**
 * The box a Label occupies, using the same geometry as `Label`: the line boxes of its wrapped lines.
 */
export function labelRect(
  text: string,
  x: number,
  y: number,
  opts: {
    width?: number;
    size?: number;
    weight?: Weight;
    align?: 'start' | 'middle' | 'end';
    valign?: 'top' | 'middle' | 'bottom' | 'baseline';
  } = {},
): Rect {
  const size = opts.size ?? 13;
  const weight = opts.weight ?? 400;
  const lines = opts.width ? wrapText(text, opts.width, size, weight) : text.split('\n');
  const lh = lineHeight(size);
  const block = lines.length * lh;
  const w = Math.max(0, ...lines.map((l) => measureText(l, size, weight)));
  const ascent = size * 0.94 + (lh - size * 1.21) / 2;
  const v = opts.valign ?? 'baseline';
  const top =
    v === 'top' ? y : v === 'middle' ? y - block / 2 : v === 'bottom' ? y - block : y - ascent;
  const a = opts.align ?? 'start';
  const left = a === 'start' ? x : a === 'middle' ? x - w / 2 : x - w;
  return { x: left, y: top, w, h: block };
}

export function overlaps(a: Rect, b: Rect, margin = 0): boolean {
  return (
    a.x < b.x + b.w + margin &&
    b.x < a.x + a.w + margin &&
    a.y < b.y + b.h + margin &&
    b.y < a.y + a.h + margin
  );
}

export function inflate(r: Rect, by: number): Rect {
  return { x: r.x - by, y: r.y - by, w: r.w + by * 2, h: r.h + by * 2 };
}

export function contains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x - 0.01 &&
    inner.y >= outer.y - 0.01 &&
    inner.x + inner.w <= outer.x + outer.w + 0.01 &&
    inner.y + inner.h <= outer.y + outer.h + 0.01
  );
}

export function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** A label id for data that may have none: its own id, or one made from its position. */
export function idOf(item: { id?: string }, fallback: string): string {
  return item.id && /^[A-Za-z][\w.-]*$/.test(item.id) ? item.id : fallback;
}

/** Label ids the layouts derive from an item's id, as `<id>.<part>`: a note, a value, a date. */
export const DERIVED_PARTS = [
  'note',
  'date',
  'value',
  'conversion',
  'join',
  'label',
  'leader',
  'end',
];

/**
 * Ids made unique by suffixing repeats, so a slip in the data never breaks the render check. Pass
 * one `taken` set to every call a layout makes, so ids are unique across all it draws (tiers and
 * items, lanes and periods). A suffix never lands on an id the data uses elsewhere. An id also
 * clashes with the label ids derived from another (`a.note` beside `a`), whichever comes first.
 */
export function uniqueIds<T extends { id: string }>(
  items: T[],
  taken: Set<string> = new Set(),
): T[] {
  // Ids from data arrive as written, numbers included: compare them as the strings they render as.
  const written = new Set(items.map((it) => String(it.id)));
  const derivedFrom = (id: string): string | undefined => {
    const dot = id.lastIndexOf('.');
    return dot > 0 && DERIVED_PARTS.includes(id.slice(dot + 1)) ? id.slice(0, dot) : undefined;
  };
  const clashes = (id: string): boolean => {
    if (taken.has(id)) return true;
    const base = derivedFrom(id);
    if (base !== undefined && (taken.has(base) || written.has(base))) return true;
    return DERIVED_PARTS.some((part) => taken.has(`${id}.${part}`));
  };
  return items.map((it) => {
    const own = String(it.id);
    if (!clashes(own)) {
      taken.add(own);
      return it;
    }
    let n = 2;
    while (clashes(`${own}-${n}`) || written.has(`${own}-${n}`)) n++;
    const id = `${own}-${n}`;
    taken.add(id);
    return { ...it, id };
  });
}

/**
 * How the data's own ids map to the ids a layout gave them (after `idOf` and `uniqueIds`), so an
 * edge, link or reference written against the data still finds its node. The first item with a
 * given id wins, as it keeps that id.
 */
export function idMap(
  original: readonly { id?: unknown }[],
  assigned: readonly { id: string }[],
): Map<string, string> {
  const m = new Map<string, string>();
  original.forEach((o, i) => {
    const key = o.id == null ? undefined : String(o.id);
    if (key !== undefined && !m.has(key) && assigned[i]) m.set(key, assigned[i].id);
  });
  return m;
}

/** Text from a possibly missing or non-string value. */
export function str(v: unknown): string {
  return v == null ? '' : String(v);
}
