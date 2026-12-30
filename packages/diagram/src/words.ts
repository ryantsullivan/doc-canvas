import { measureText, nearestWeight, type Weight } from './kit/text.js';
import { unescape } from './util.js';

interface Line {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** What text inherits from the elements around it. `at` is null where a transform is more than a move. */
interface Around {
  tag: string;
  at: { x: number; y: number } | null;
  size: number;
  weight: Weight;
  anchor: string;
}

const TAG_RE = /<(\/?)([a-zA-Z]+)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g;
/** What is in these shows somewhere else, if at all. */
const ASIDE = /^(?:defs|marker|clipPath|mask|pattern|symbol|title|desc)$/;
const MOVE_RE = /^\s*translate\(\s*(-?[\d.]+)(?:[\s,]+(-?[\d.]+))?\s*\)\s*$/;

/** How many places to name: the rest often have the same cause. */
const MOST = 8;

/**
 * What is wrong with where the words of a drawing stand: words that the edge cuts off, and words on
 * other words. The picture still draws, so these are notes for whoever drew it. Words inside a
 * turned or scaled part are not looked at.
 */
export function checkWords(svg: string): string[] {
  const root = /^<svg\b[^>]*>/.exec(svg)?.[0] ?? '';
  const box = /\sviewBox="([^"]*)"/.exec(root)?.[1];
  const [x, y, width, height] = box
    ? box
        .trim()
        .split(/[\s,]+/)
        .map(Number)
    : [0, 0, number(root, 'width'), number(root, 'height')];
  if (![x, y, width, height].every(Number.isFinite)) return [];

  const lines = linesOf(svg);
  const notes: string[] = [];
  const say = (line: Line) =>
    `"${line.text.length > 60 ? `${line.text.slice(0, 59)}…` : line.text}"`;
  for (const line of lines) {
    const over = [
      ['top', y! - line.top],
      ['bottom', line.bottom - (y! + height!)],
      ['left', x! - line.left],
      ['right', line.right - (x! + width!)],
    ] as const;
    const [side, by] = over.reduce((most, next) => (next[1] > most[1] ? next : most));
    if (by > 1.5) notes.push(`${say(line)} is cut off at the ${side}, by ${Math.ceil(by)} px.`);
  }
  for (const [index, a] of lines.entries()) {
    for (const b of lines.slice(index + 1)) {
      const wide = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const high = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      // The same words twice are an outline around them.
      if (wide > 3 && high > 3 && a.text !== b.text) notes.push(`${say(a)} and ${say(b)} overlap.`);
    }
  }
  const more = notes.length - MOST;
  return more > 0 ? [...notes.slice(0, MOST), `${more} more like these.`] : notes;
}

function linesOf(svg: string): Line[] {
  const lines: Line[] = [];
  const stack: Around[] = [];
  let aside = 0;
  let pen = { x: 0, y: 0 };
  let line: { words: string; x: number; y: number; around: Around } | undefined;
  const end = () => {
    const words = line && unescape(line.words).trim();
    if (line && words && line.around.at) lines.push(lineOf(words, line));
    line = undefined;
  };
  for (const [, close, tag, attributes = '', alone, words] of svg.matchAll(TAG_RE)) {
    if (words !== undefined) {
      if (line) line.words += words;
      continue;
    }
    if (close) {
      if (ASIDE.test(tag!)) aside--;
      else if (aside) continue;
      else if (stack.at(-1)?.tag === tag) stack.pop();
      if (tag === 'text') end();
      continue;
    }
    if (ASIDE.test(tag!)) {
      if (!alone) aside++;
      continue;
    }
    if (aside) continue;
    const around = inside(stack.at(-1), tag!, attributes);
    if (tag === 'text') {
      end();
      pen = { x: number(attributes, 'x') || 0, y: number(attributes, 'y') || 0 };
    }
    if (tag === 'text' || (tag === 'tspan' && line)) {
      const [toX, toY] = [number(attributes, 'x'), number(attributes, 'y')];
      const down = length(attributes, 'dy', around.size);
      // Words that only move up or down stay beside the ones before them. When those are centred or end at a
      // place, all of them do so together, as one line.
      const isMoved = down !== 0 && around.anchor === 'start';
      if (tag === 'tspan' && (Number.isFinite(toX) || Number.isFinite(toY) || isMoved)) {
        const y = pen.y;
        if (line) pen.x += measureText(unescape(line.words), line.around.size, line.around.weight);
        end();
        pen = { x: Number.isFinite(toX) ? toX : pen.x, y: Number.isFinite(toY) ? toY : y };
      }
      pen.y += down;
      line ??= { words: '', ...pen, around };
    }
    if (!alone) stack.push(around);
    else if (tag === 'text') end();
  }
  return lines;
}

function lineOf(text: string, { x, y, around }: { x: number; y: number; around: Around }): Line {
  const { size, weight, anchor, at } = around;
  const width = measureText(text, size, weight);
  const left = at!.x + x - (anchor === 'end' ? width : anchor === 'middle' ? width / 2 : 0);
  const base = at!.y + y;
  const under = /[gjpqy,;()Q]/.test(text) ? size * 0.2 : 0;
  return { text, left, right: left + width, top: base - size * 0.73, bottom: base + under };
}

function inside(outer: Around | undefined, tag: string, attributes: string): Around {
  const value = (name: string) =>
    new RegExp(`\\s${name}="([^"]*)"`).exec(attributes)?.[1] ?? undefined;
  const transform = value('transform');
  let at = outer ? outer.at : { x: 0, y: 0 };
  if (outer && tag === 'svg') at = null;
  // Its baseline is not where the numbers say.
  if (value('dominant-baseline') || value('style')) at = null;
  if (transform && at) {
    const move = MOVE_RE.exec(transform);
    at = move ? { x: at.x + Number(move[1]), y: at.y + Number(move[2] ?? 0) } : null;
  }
  const size = number(attributes, 'font-size');
  const weight = value('font-weight');
  return {
    tag,
    at,
    size: Number.isFinite(size) ? size : (outer?.size ?? 16),
    weight: weight === undefined ? (outer?.weight ?? 400) : nearestWeight(weight),
    anchor: value('text-anchor') ?? outer?.anchor ?? 'start',
  };
}

/** NaN when it is not there or no plain number. */
function number(attributes: string, name: string): number {
  const value = new RegExp(`\\s${name}="([^"]*)"`).exec(attributes)?.[1];
  return value ? Number(value.replace(/px$/, '')) : NaN;
}

function length(attributes: string, name: string, size: number): number {
  const value = new RegExp(`\\s${name}="([^"]*)"`).exec(attributes)?.[1] ?? '';
  return value.endsWith('em') ? Number(value.slice(0, -2)) * size : number(attributes, name) || 0;
}
