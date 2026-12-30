/**
 * Charts from rows: bar, stacked bar, line, area, scatter and pie. The same row places each mark and prints its value,
 * every mark is a named part (`data-anchor`) carrying its row, series and value for the canvas's
 * hover, and a `<title>` so a plain SVG viewer shows the value too. Colours come from the tokens
 * only, and a series keeps its colour (its place among the `y` columns) whatever its size.
 */
import type { ReactNode } from 'react';
import { formatValue, type ColumnFormat } from '../csv.js';
import { token } from '../tokens.js';
import { useDiagram, type Row } from './context.js';
import { InFrame, Label, round, seriesColour } from './shapes.js';
import { lineHeight, measureText, wrapText, type Weight } from './text.js';

export interface ChartProps {
  /**
   * Prefixes every label and anchor id (`<id>.title`, `<id>.bar-…`), so two charts can share one
   * frame. Leave it out for a chart on its own.
   */
  id?: string;
  /** The rows to plot. Defaults to the rows the diagram was given. */
  rows?: Row[];
  /** The category column: one bar, point or slice for each row. */
  x: string;
  /** The value column, or several for grouped bars and several lines. */
  y: string | string[];
  title?: string;
  /** A quieter line under the title: what is measured, for whom and when. */
  subtitle?: string;
  /**
   * The categories or value columns that the chart is about. They keep their colour, and the rest turns
   * grey.
   */
  highlight?: readonly string[];
  /**
   * A few words about a category: over its bar where there is room, and otherwise under its place on the
   * axis. Along that axis, neighbours with the same words share them. Not for a pie.
   */
  notes?: readonly ChartNote[];
  /** Values to compare with, such as a target, each a dashed line with its name and value. Not for a pie. */
  lines?: readonly ChartLine[];
  /** Parts of the chart to shade: a range of values, or of categories. Not for a pie. */
  zones?: readonly ChartZone[];
  /** Where the chart sits inside an enclosing frame. */
  left?: number;
  top?: number;
  /** The chart's size. The width defaults to the frame's, the height to what its shape needs. */
  width?: number;
  height?: number;
  /** How each value column is written (unit and decimals), as `readCsv` reports it. */
  formats?: Record<string, Partial<ColumnFormat>>;
}

export interface ChartNote {
  /** The category, as the rows name it. */
  at: string;
  text: string;
}

export interface ChartLine {
  value: number;
  label?: string;
}

/**
 * A shaded part: the values above, below or between, the categories from the first to the last, or the gap
 * between two lines.
 */
export interface ChartZone {
  text: string;
  /** Red or green, for a part that is not right or is as it should be. */
  tone?: 'bad' | 'good';
  above?: number;
  below?: number;
  first?: string;
  last?: string;
  /** Two value columns of a line chart. */
  between?: readonly [string, string];
}

export interface BarChartProps extends ChartProps {
  /** Columns (vertical), bars (horizontal), or chosen from the labels (the default). */
  orientation?: 'auto' | 'vertical' | 'horizontal';
  /** Series on top of each other, with the total at the end, and not side by side. */
  stacked?: boolean;
}

/** The type sizes charts use. */
const TITLE = 15;
const AXIS = 11;
const CATEGORY = 12;
const VALUE = 11;
const LEGEND = 12;
const PAD = 12;
/** The thickest a bar may be, whatever room it has: on its own, and beside others. */
const BAR_MAX = 64;
const GROUPED_MAX = 40;
/** The space between touching marks. */
const GAP = 2;
const MAX_SLICES = 8;
const NOTE = 11;
/** The widest a note may be before it wraps. */
const NOTE_WIDTH = 168;

// ---------------------------------------------------------------------------------------------
// Ids and rows

/** Make ids that match /^[A-Za-z][\w.-]*$/ and are unique within one chart. */
export class IdMaker {
  private used = new Set<string>();
  constructor(private readonly ns?: string) {}
  make(prefix: string, ...parts: (string | number)[]): string {
    const tail = parts
      .map((p) => sanitize(String(p)))
      .filter(Boolean)
      .join('-');
    const own = tail ? `${prefix}-${tail}` : prefix;
    const base = this.ns ? `${this.ns}.${own}` : own;
    let id = base;
    for (let n = 2; this.used.has(id); n++) id = `${base}-${n}`;
    this.used.add(id);
    return id;
  }
}

/** A fixed label id within a chart, prefixed with the chart's id when it has one. */
function scoped(ns: string | undefined, id: string): string {
  return ns ? `${ns}.${id}` : id;
}

/** Letters, digits, `_`, `.` and `-` only; accents folded, anything else becomes `-`. */
export function sanitize(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w.-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
}

interface Category {
  label: string;
  /** The row's index in the rows given. */
  row: number;
}

interface Series {
  name: string;
  /** 1-based colour slot: the column's place among the `y` columns. */
  slot: number;
  values: (number | null)[];
  format: Partial<ColumnFormat>;
  compact: boolean;
}

interface Data {
  cats: Category[];
  series: Series[];
}

/** The text a category cell shows. */
export function categoryText(v: Row[string] | undefined): string {
  if (v == null || v === '') return '(blank)';
  return String(v);
}

export function prepare(props: ChartProps, envRows: Row[]): Data {
  const rows = props.rows ?? envRows;
  const ys = (Array.isArray(props.y) ? props.y : [props.y]).filter(Boolean);
  const cats = rows.map((r, i) => ({ label: categoryText(r[props.x]), row: i }));
  const series = ys.map((name, i) => {
    const values = rows.map((r) => {
      const v = r[name];
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    });
    const max = Math.max(0, ...values.map((v) => Math.abs(v ?? 0)));
    return { name, slot: i + 1, values, format: props.formats?.[name] ?? {}, compact: max >= 1e5 };
  });
  return { cats, series };
}

/** A value as the chart prints it: in its column's unit, compact from 100,000 up. */
export function valueText(v: number, s: Pick<Series, 'format' | 'compact'>): string {
  return formatValue(v, s.format, { compact: s.compact });
}

function hoverText(cat: string, series: string, value: string): string {
  return `${cat} · ${series}: ${value}`;
}

// ---------------------------------------------------------------------------------------------
// What the chart points out: highlighted marks, notes and lines to compare with

/** How names are compared: spaces around them and capitals do not matter. */
export function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

interface Paint {
  colour: string;
  /** The colour of a large area, such as a bar. */
  fill: string;
  /** Set for a mark that stands back but keeps its colour, so that the series can be told apart. */
  opacity?: number;
  isHighlight: boolean;
}

/** The colour of a mark, or of a series as a whole when no category is given. */
export function painter(data: Data, highlight: readonly string[] = []) {
  const isNamed = (name: string) => highlight.some((h) => sameName(h, name));
  const bySeries = data.series.some((s) => isNamed(s.name));
  const byCategory = data.cats.some((c) => isNamed(c.label));
  // A single series is in the accent, and so is the one that counts when all the others are grey.
  const isAlone = data.series.length === 1;
  const isOnly = data.series.filter((s) => isNamed(s.name)).length === 1;
  return (s: Pick<Series, 'name' | 'slot'>, cat?: Category): Paint => {
    const colour = isAlone || (isOnly && isNamed(s.name)) ? token('accent') : seriesColour(s.slot);
    const own = { colour, fill: colour };
    const isPart = (bySeries && isNamed(s.name)) || (byCategory && !!cat && isNamed(cat.label));
    if (isPart) return { ...own, isHighlight: true };
    if (bySeries || (byCategory && cat && data.series.length === 1))
      return { colour: token('ink-faint'), fill: token('back'), isHighlight: false };
    if (byCategory && cat) return { ...own, opacity: 0.35, isHighlight: false };
    return { ...own, isHighlight: false };
  };
}

interface Area {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** Words, which a line leaves a gap for. */
  isText?: boolean;
}

function overlaps(a: Area, b: Area): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

/** A note with the categories that it is about, from the first to the last. */
interface Span {
  key: string;
  text: string;
  first: number;
  last: number;
}

/**
 * The notes in the order of the categories, one for each. The same words on neighbours are one note about
 * them all, where the categories stand in the order of the rows (`isInOrder`).
 */
function spansOf(notes: readonly ChartNote[] | undefined, data: Data, isInOrder = true): Span[] {
  const texts = new Map<number, string[]>();
  for (const note of notes ?? []) {
    const index = data.cats.findIndex((c) => sameName(c.label, note.at));
    const text = note.text.trim();
    if (index >= 0 && text) texts.set(index, [...(texts.get(index) ?? []), text]);
  }
  const spans: Span[] = [];
  for (const [index, lines] of [...texts].sort(([a], [b]) => a - b)) {
    const text = lines.join('\n');
    const before = spans.at(-1);
    const { label } = data.cats[index]!;
    if (isInOrder && before && before.last === index - 1 && before.text === text) {
      before.last = index;
      before.key = `${data.cats[before.first]!.label} to ${label}`;
    } else spans.push({ key: label, text, first: index, last: index });
  }
  return spans;
}

interface PlacedNote {
  key: string;
  lines: string[];
  /** The middle of the words, and of the categories that they are about. */
  x: number;
  at: number;
  /** The middle of the first and of the last of those categories. */
  ends: [number, number];
  y: number;
  /** Whether a line can go up to the category without crossing another note. */
  isTied: boolean;
}

/** Notes under an axis, those that would touch below each other. `y` counts from the first one's top. */
function placeNotes(
  notes: readonly ChartNote[] | undefined,
  data: Data,
  places: readonly (number | null)[],
  box: Box,
  isInOrder = true,
): { placed: PlacedNote[]; height: number } {
  const lh = lineHeight(NOTE);
  const areas: Area[] = [];
  const spans = spansOf(notes, data, isInOrder).flatMap((span) => {
    const [a, b] = [places[span.first], places[span.last]];
    return a == null || b == null
      ? []
      : [{ ...span, ends: [a, b] as [number, number], at: (a + b) / 2 }];
  });
  const placed = spans.map(({ key, text: words, ends, at }, i): PlacedNote => {
    const near = [spans[i - 1], spans[i + 1]].map((o) => (o ? Math.abs(o.at - at) - 16 : Infinity));
    const fit = (text: string) => {
      const widest = Math.min(NOTE_WIDTH, box.x1 - box.x0);
      // Narrow enough to stand beside its neighbours, when that takes no more than three lines.
      const narrow = Math.min(widest, ...near);
      const word = Math.max(...text.split(/\s+/).map((w) => measureText(w, NOTE)));
      const beside = word <= narrow ? wrapText(text, narrow, NOTE, 400) : [];
      const isBeside = beside.length > 0 && beside.length <= 3;
      const lines = isBeside ? beside : wrapText(text, widest, NOTE, 400);
      const half = Math.max(...lines.map((l) => measureText(l, NOTE))) / 2;
      const x = Math.max(box.x0 + half, Math.min(box.x1 - half, at));
      const area = { x0: x - half - 8, x1: x + half + 8, y0: 0, y1: lines.length * lh + 4 };
      // Down until nothing is in the way.
      for (let hit; (hit = areas.find((other) => overlaps(area, other)));) {
        area.y1 += hit.y1 - area.y0;
        area.y0 = hit.y1;
      }
      const tie = { x0: at - 2, x1: at + 2, y0: 0, y1: area.y0 };
      const isInside = at > area.x0 && at < area.x1;
      return { lines, x, area, isTied: isInside && !areas.some((other) => overlaps(tie, other)) };
    };
    let found = fit(words);
    // Without a line to it, the words have to say what they are about.
    if (!found.isTied) found = { ...fit(`${key}: ${words}`), isTied: false };
    areas.push(found.area);
    if (found.isTied) areas.push({ x0: at - 4, x1: at + 4, y0: 0, y1: found.area.y0 });
    return {
      key,
      lines: found.lines,
      x: found.x,
      at,
      ends,
      y: found.area.y0,
      isTied: found.isTied,
    };
  });
  const height = Math.max(0, ...areas.map((a) => a.y1));
  return { placed, height: height ? height + TIE : 0 };
}

/** The room for the lines from the axis to the notes. */
const TIE = 12;

function drawNotes(placed: PlacedNote[], top: number, labels: IdMaker): ReactNode[] {
  return placed.map((n, i) => {
    const y = top + TIE + n.y;
    return (
      <g key={`note-${i}`} data-note={n.key}>
        {n.isTied ? (
          <path
            d={
              n.ends[0] === n.ends[1]
                ? `M${round(n.at)} ${round(top)}V${round(y - 3)}`
                : `M${round(n.ends[0])} ${round(top)}v4H${round(n.ends[1])}v-4M${round(n.at)} ${round(top + 4)}V${round(y - 3)}`
            }
            fill="none"
            stroke={token('line-strong')}
            strokeWidth={1}
          />
        ) : null}
        <Label
          id={labels.make('note', n.key)}
          x={n.x}
          y={y}
          size={NOTE}
          align="middle"
          valign="top"
        >
          {n.lines.join('\n')}
        </Label>
      </g>
    );
  });
}

/** The path of a line along x or along y, with a gap wherever it would cross words. */
function dashes(isAcross: boolean, at: number, from: number, to: number, areas: Area[]): string {
  const gaps = areas
    .filter((a) => a.isText && (isAcross ? at > a.y0 && at < a.y1 : at > a.x0 && at < a.x1))
    .map((a) => (isAcross ? [a.x0 - 2, a.x1 + 2] : [a.y0, a.y1]) as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const parts: string[] = [];
  let start = from;
  for (const [a, b] of [...gaps, [to, to] as const]) {
    const end = Math.min(a, to);
    if (end > start)
      parts.push(
        isAcross
          ? `M${round(start)} ${round(at)}H${round(end)}`
          : `M${round(at)} ${round(start)}V${round(end)}`,
      );
    start = Math.max(start, b);
  }
  return parts.join('');
}

const DASHED = {
  fill: 'none',
  stroke: token('ink-muted'),
  strokeWidth: 1,
  strokeDasharray: '4 4',
};

function lineValues(props: ChartProps): number[] {
  return (props.lines ?? []).map((l) => l.value).filter(Number.isFinite);
}

/** A range of values with those of the lines and the zones, so that each has a place in the chart. */
function withLines([lo, hi]: [number, number], props: ChartProps): [number, number] {
  const zones = props.zones ?? [];
  const edges = zones.flatMap((z) => [z.above, z.below]).filter((v) => v !== undefined);
  const values = [...lineValues(props), ...edges];
  const [least, most] = [Math.min(lo, ...values), Math.max(hi, ...values)];
  // Some of the part itself is seen, also when no value is in it.
  const some = (most - least || Math.abs(most) || 1) * 0.12;
  const under = zones.flatMap((z) => (z.below === undefined ? [] : [z.below - some]));
  const over = zones.flatMap((z) => (z.above === undefined ? [] : [z.above + some]));
  const bottom = Math.min(least, ...under);
  return [least >= 0 ? Math.max(0, bottom) : bottom, Math.max(most, ...over)];
}

// ---------------------------------------------------------------------------------------------
// Zones: shaded parts

const isOfValues = (zone: ChartZone) => zone.above !== undefined || zone.below !== undefined;

function toneOf(zone: ChartZone, otherwise: 'accent' | 'ink-faint'): string {
  if (zone.tone) return token(zone.tone === 'bad' ? 'series-8' : 'series-6');
  return token(otherwise);
}

/** Whether words hold this number as it is written, and not as a part of a longer one. */
function saysNumber(words: string, number: string): boolean {
  for (let at = words.indexOf(number); at >= 0; at = words.indexOf(number, at + 1)) {
    const isStart = !/[\p{L}\d\-−]$|\d[.,]$/u.test(words.slice(0, at));
    const isEnd = !/^[\p{L}\d%]|^[.,]\d|^-[\p{L}\d]/u.test(words.slice(at + number.length));
    if (isStart && isEnd) return true;
  }
  return false;
}

/** Whether a value is in a zone. The edges of "above" and "below" are not, those of a range are. */
function isIn({ above, below }: ChartZone, v: number): boolean {
  if (above !== undefined && below !== undefined) return v >= above && v <= below;
  return (above !== undefined && v > above) || (below !== undefined && v < below);
}

/** The words of a zone of values, with its edges when nothing else in the chart says them. */
function zoneText(zone: ChartZone, props: ChartProps, s: Pick<Series, 'format'>): string {
  const { above, below } = zone;
  const edges = [above, below].filter((v) => v !== undefined);
  const said = new Set(lineValues(props));
  const say = (v: number) => {
    const decimals = Math.max(s.format.decimals ?? 0, decimalsNeeded(Number(v.toPrecision(4))));
    return formatValue(v, { ...s.format, decimals }, { compact: false });
  };
  if (
    edges.every(
      (v) => said.has(v) || saysNumber(zone.text, say(v)) || saysNumber(zone.text, String(v)),
    )
  )
    return zone.text;
  const [a, b] = edges.map(say);
  const range =
    b === undefined ? `${above === undefined ? 'below' : 'above'} ${a}` : `${a} to ${b}`;
  return zone.text ? `${zone.text} (${range})` : range[0]!.toUpperCase() + range.slice(1);
}

/** A chart whose zones of values are named at their edge, as lines are. */
function namedAsLines<P extends ChartProps>(props: P, s: Pick<Series, 'format'>): P {
  const lines = [...(props.lines ?? [])];
  for (const zone of props.zones ?? []) {
    const { above, below } = zone;
    const edges = [above, below].filter((v) => v !== undefined);
    if (!edges.length) continue;
    const at = lines.findIndex((l) => edges.includes(l.value));
    if (at < 0) lines.push({ value: edges[0]!, label: zoneText(zone, props, s) });
    else if (zone.text) {
      const { value, label } = lines[at]!;
      const side = edges.length > 1 ? '' : above === undefined ? 'below: ' : 'above: ';
      lines[at] = {
        value,
        label: `${label?.trim() || lineName({ value }, { ...s, compact: false }, Infinity)} (${side}${zone.text})`,
      };
    }
  }
  return { ...props, lines };
}

/** The shade of the zones of values. `at` places a value, along y or along x. */
function shadeValues(
  props: ChartProps,
  [lo, hi]: [number, number],
  at: (v: number) => number,
  [from, to]: [number, number],
  isAcross = true,
): ReactNode[] {
  return (props.zones ?? []).filter(isOfValues).map((zone, i) => {
    const [a, b] = [at(Math.max(lo, zone.above ?? lo)), at(Math.min(hi, zone.below ?? hi))];
    const [start, size] = [round(Math.min(a, b)), round(Math.abs(b - a))];
    const [left, wide] = [round(from), round(to - from)];
    const place = isAcross
      ? { x: left, width: wide, y: start, height: size }
      : { x: start, width: size, y: left, height: wide };
    return (
      <rect
        key={`shade-${i}`}
        data-zone={zone.text}
        {...place}
        fill={toneOf(zone, 'ink-faint')}
        fillOpacity={0.1}
      />
    );
  });
}

interface GapZone {
  zone: ChartZone;
  /** The outline of each stretch where both lines have values. */
  d: string;
  /** Where its words go, when it has room for them. */
  at: Area | null;
}

/** The gaps between two lines, with the place in each where its words cover nothing. */
function gapZones(
  props: ChartProps,
  data: Data,
  xs: readonly number[],
  sy: (v: number) => number,
  taken: readonly Area[],
): GapZone[] {
  return (props.zones ?? []).flatMap((zone) => {
    const [a, b] = (zone.between ?? []).map((name) =>
      data.series.find((s) => sameName(s.name, name)),
    );
    if (!a || !b) return [];
    const runs: { x: number; a: number; b: number }[][] = [[]];
    for (const [i, x] of xs.entries()) {
      const [va, vb] = [a.values[i], b.values[i]];
      if (va == null || vb == null) runs.push([]);
      else runs.at(-1)!.push({ x, a: sy(va), b: sy(vb) });
    }
    const long = runs.filter((run) => run.length > 1);
    if (!long.length) return [];
    const way = (points: [number, number][]) =>
      points.map(([x, y]) => `${round(x)} ${round(y)}`).join('L');
    const d = long
      .map((run) => {
        const there = run.map((p): [number, number] => [p.x, p.a]);
        const back = run.map((p): [number, number] => [p.x, p.b]).reverse();
        return `M${way([...there, ...back])}Z`;
      })
      .join('');
    const [w, h] = [measureText(zone.text, NOTE, 600), lineHeight(NOTE)];
    let best: { room: number; at: Area } | null = null;
    for (const run of zone.text ? long : []) {
      const yAt = (x: number, of: 'a' | 'b') => {
        const next = Math.max(
          1,
          run.findIndex((p) => p.x >= x),
        );
        const [p, q] = [run[next - 1]!, run[next]!];
        return p[of] + ((q[of] - p[of]) * (x - p.x)) / (q.x - p.x);
      };
      for (let x0 = run[0]!.x + 4; x0 + w <= run.at(-1)!.x - 4; x0 += 6) {
        const across = [x0, ...run.map((p) => p.x).filter((x) => x > x0 && x < x0 + w), x0 + w];
        const upper = Math.max(...across.map((x) => Math.min(yAt(x, 'a'), yAt(x, 'b'))));
        const lower = Math.min(...across.map((x) => Math.max(yAt(x, 'a'), yAt(x, 'b'))));
        const room = lower - upper;
        if (room < h + 10 || (best && room <= best.room)) continue;
        for (let y0 = (upper + lower - h) / 2, tries = 0; tries < 2; tries++, y0 = upper + 5) {
          const at = { x0, x1: x0 + w, y0, y1: y0 + h, isText: true };
          if (taken.some((t) => overlaps(t, at))) continue;
          best = { room, at };
          break;
        }
      }
    }
    return [{ zone, d, at: best?.at ?? null }];
  });
}

interface CategoryZone {
  zone: ChartZone;
  /** The first and the last category in it. */
  first: number;
  last: number;
  x0: number;
  x1: number;
  text: string;
  textX: number;
  row: number;
}

/** The first and the last category of each zone of categories, in the order of the rows. */
function rangesOf(props: ChartProps, data: Data) {
  return (props.zones ?? []).flatMap((zone) => {
    if (isOfValues(zone) || zone.between) return [];
    const [a, b] = [zone.first, zone.last ?? zone.first].map((name) =>
      data.cats.findIndex((c) => sameName(c.label, name ?? '')),
    );
    return a! < 0 || b! < 0 ? [] : [{ zone, first: Math.min(a!, b!), last: Math.max(a!, b!) }];
  });
}

/**
 * The zones of categories, each with its name at its top, in rows that keep the names apart. `height` is
 * the room that those rows take.
 */
function categoryZones(
  props: ChartProps,
  data: Data,
  places: readonly (number | null)[],
  [left, right]: [number, number],
  isInOrder = true,
): { zones: CategoryZone[]; height: number } {
  const known = places.filter((x) => x != null).sort((a, b) => a - b);
  const ends: number[] = [];
  const zones = rangesOf(props, data).flatMap(({ zone, first, last }) => {
    const inside = (
      isInOrder ? places.slice(first, last + 1) : [places[first], places[last]]
    ).filter((x) => x != null);
    if (!inside.length) return [];
    const [a, b] = [Math.min(...inside), Math.max(...inside)];
    // To halfway the next category, or as far beyond the last one.
    const before = known.filter((x) => x < a).at(-1);
    const after = known.find((x) => x > b);
    const half = Math.min(
      ...[before, after].map((x, i) => (x === undefined ? Infinity : Math.abs(x - [a, b][i]!) / 2)),
    );
    const x0 = before === undefined ? Math.max(left, a - half) : (before + a) / 2;
    const x1 = after === undefined ? Math.min(right, b + half) : (after + b) / 2;
    const text = truncate(zone.text, right - left - 16, NOTE, 600);
    const w = measureText(text, NOTE, 600);
    const textX = Math.max(
      left,
      Math.min(right - w - 4, w + 12 > x1 - x0 ? (x0 + x1 - w) / 2 : x0 + 8),
    );
    return [{ zone, first, last, x0, x1, text, textX, row: 0 }];
  });
  for (const z of [...zones].sort((a, b) => a.textX - b.textX)) {
    if (!z.text) continue;
    while ((ends[z.row] ?? -Infinity) + 10 > z.textX) z.row++;
    ends[z.row] = z.textX + measureText(z.text, NOTE, 600);
  }
  return { zones, height: ends.length ? ends.length * lineHeight(NOTE) + 10 : 0 };
}

function drawCategoryZones(zones: CategoryZone[], top: number, bottom: number, labels: IdMaker) {
  return zones.map(({ zone, x0, x1, text, textX, row }, i) => (
    <g key={`zone-${i}`} data-zone={zone.text}>
      <rect
        x={round(x0)}
        y={round(top)}
        width={round(x1 - x0)}
        height={round(bottom - top)}
        fill={toneOf(zone, 'accent')}
        fillOpacity={0.08}
      />
      {text ? (
        <Label
          id={labels.make('zone', zone.text)}
          x={textX}
          y={top + 5 + row * lineHeight(NOTE)}
          size={NOTE}
          weight={600}
          valign="top"
        >
          {text}
        </Label>
      ) : null}
    </g>
  ));
}

/**
 * The name of a line, with its value when the name does not say it, in `max` pixels. The value is never
 * cut, and stands alone where there is no room for a name.
 */
export function lineName(
  line: ChartLine,
  s: Pick<Series, 'format' | 'compact'>,
  max: number,
): string {
  // A value between those of the column, or a long one, is still said as it is. An average is rounded.
  const isShort = Number(line.value.toPrecision(2)) === line.value;
  const decimals = Math.max(
    s.format.decimals ?? 0,
    decimalsNeeded(Number(line.value.toPrecision(4))),
  );
  const value =
    s.compact && isShort
      ? valueText(line.value, s)
      : formatValue(line.value, { ...s.format, decimals }, { compact: false });
  const label = line.label?.trim() ?? '';
  const says = [value, String(line.value)].some((v) => saysNumber(label, v));
  if (!label) return value;
  const full = says ? label : `${label}: ${value}`;
  if (measureText(full, NOTE, 600) <= max) return full;
  const room = max - measureText(`: ${value}`, NOTE, 600);
  return room < 24 ? value : `${truncate(label, room, NOTE, 600)}: ${value}`;
}

interface NamedLine extends ChartLine {
  y: number;
  text: string;
  /** Where the name goes, or nothing when it would cover something everywhere. */
  at: Area | undefined;
}

/**
 * The lines of a chart whose values go up, with their names above or below them, from the left, where
 * they cover neither a mark nor each other. Without such a place, a name has none when there can be a gutter
 * for it beside the lines, and is over the marks when there cannot (0).
 */
function nameLines(
  props: ChartProps,
  s: Pick<Series, 'format' | 'compact'>,
  sy: (v: number) => number,
  [left, right]: [number, number],
  top: number,
  taken: Area[],
  gutter?: number,
  /** What the names stay above, such as the words along the axis. */
  floor = Infinity,
): NamedLine[] {
  const lh = lineHeight(NOTE);
  const lines = (props.lines ?? []).filter((l) => Number.isFinite(l.value));
  const areas = [...taken];
  const isForced = gutter === 0;
  const names: Area[] = [];
  for (const l of lines) areas.push({ x0: left, x1: right, y0: sy(l.value), y1: sy(l.value) });
  return lines.map((l) => {
    const y = sy(l.value);
    const text = lineName(l, s, (right - left) * 0.6);
    const w = measureText(text, NOTE, 600);
    const places = [y - 3 - lh, y + 3].flatMap((y0) =>
      Array.from({ length: 25 }, (_, step) => {
        const x0 = left + ((right - left - w) * step) / 24;
        return { x0, x1: x0 + w, y0, y1: y0 + lh };
      }),
    );
    const isFree = ({ x0, x1, y0, y1 }: Area) =>
      y0 >= top &&
      y1 <= floor &&
      !areas.some((a) => overlaps(a, { x0: x0 - 4, x1: x1 + 4, y0, y1 }));
    const isApart = (p: Area) =>
      p.y0 >= top && p.y1 <= floor && !names.some((name) => overlaps(name, p));
    const at = places.find(isFree) ?? (isForced ? (places.find(isApart) ?? places[24]) : undefined);
    if (at) names.push(at);
    if (at) areas.push(at);
    return { ...l, y, text: at ? text : lineName(l, s, (gutter || Infinity) - 8), at };
  });
}

/** Lines with their names. One without a place has its name to the right of the line, at `right`. */
function drawLines(
  lines: NamedLine[],
  [left, right]: [number, number],
  taken: Area[],
  labels: IdMaker,
): ReactNode[] {
  const lh = lineHeight(NOTE);
  // The names beside the lines, from the top, each below the one before it.
  const beside = new Map<NamedLine, number>();
  let next = -Infinity;
  for (const l of lines.filter((l) => !l.at).sort((a, b) => a.y - b.y)) {
    const y = Math.max(l.y - lh / 2, next);
    beside.set(l, y);
    next = y + lh;
  }
  return lines.map((l, i) => (
    <g key={`line-${i}`} data-line={String(l.value)}>
      <path d={dashes(true, l.y, left, right, taken)} {...DASHED} />
      <Label
        id={labels.make('line', i + 1)}
        x={l.at ? l.at.x0 : right + 6}
        y={l.at ? l.at.y0 : beside.get(l)!}
        size={NOTE}
        weight={600}
        valign="top"
        halo
      >
        {l.text}
      </Label>
    </g>
  ));
}

// ---------------------------------------------------------------------------------------------
// Scales

export interface Ticks {
  ticks: number[];
  lo: number;
  hi: number;
  step: number;
}

/** Round tick values (1, 2 or 5 times a power of ten) covering `min` to `max`, about `count` of them. */
export function niceTicks(min: number, max: number, count = 5): Ticks {
  let a = Math.min(min, max);
  let b = Math.max(min, max);
  if (!Number.isFinite(a) || !Number.isFinite(b)) [a, b] = [0, 1];
  if (a === b) {
    if (a === 0) b = 1;
    else if (a > 0) a = 0;
    else b = 0;
  }
  const raw = (b - a) / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm >= 7.07 ? 10 : norm >= 3.16 ? 5 : norm >= 1.41 ? 2 : 1) * mag;
  const lo = Math.floor(a / step + 1e-9) * step;
  const hi = Math.ceil(b / step - 1e-9) * step;
  const ticks: number[] = [];
  // By index, with a bound: at very large magnitudes `lo + step` can round back to `lo`.
  const n = lo + step === lo ? 0 : Math.min(50, Math.round((hi - lo) / step));
  for (let i = 0; i <= n; i++) ticks.push(Number((lo + i * step).toPrecision(12)) + 0);
  if (n === 0 && hi !== lo) ticks.push(hi);
  return { ticks, lo: ticks[0]!, hi: ticks[ticks.length - 1]!, step };
}

function tickTexts(t: Ticks, format: Partial<ColumnFormat>): string[] {
  const compact = Math.max(...t.ticks.map(Math.abs)) >= 10000;
  const stepDecimals = decimalsNeeded(compact ? t.step / compactDivisor(t) : t.step);
  return t.ticks.map((v) =>
    formatValue(v, format, { compact, decimals: v === 0 && !compact ? 0 : stepDecimals }),
  );
}

function compactDivisor(t: Ticks): number {
  const m = Math.max(...t.ticks.map(Math.abs));
  return m >= 1e12 ? 1e12 : m >= 1e9 ? 1e9 : m >= 1e6 ? 1e6 : 1e3;
}

function decimalsNeeded(step: number): number {
  for (let d = 0; d < 6; d++)
    if (Math.abs(Math.round(step * 10 ** d) - step * 10 ** d) < 1e-6) return d;
  return 6;
}

function linear(d0: number, d1: number, r0: number, r1: number) {
  const span = d1 - d0 || 1;
  return (v: number) => r0 + ((v - d0) / span) * (r1 - r0);
}

function extent(series: Series[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series)
    for (const v of s.values) {
      if (v == null) continue;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  return lo === Infinity ? [0, 1] : [lo, hi];
}

// ---------------------------------------------------------------------------------------------
// Shared pieces: frame, header, legend

interface Box {
  /** The chart's id prefix, if any. */
  ns?: string;
  x0: number;
  x1: number;
  width: number;
}

function useBox(props: ChartProps): Box {
  const env = useDiagram();
  const width = props.width ?? env.width - (props.left ?? 0);
  return { ...(props.id ? { ns: props.id } : {}), x0: PAD, x1: width - PAD, width };
}

function ChartFrame({
  props,
  height,
  label,
  children,
}: {
  props: ChartProps;
  height: number;
  label: string;
  children: ReactNode;
}) {
  const left = props.left ?? 0;
  const top = props.top ?? 0;
  const moved = left !== 0 || top !== 0;
  return (
    <InFrame height={top + height} title={label}>
      <g data-chart="" {...(moved ? { transform: `translate(${round(left)} ${round(top)})` } : {})}>
        {children}
      </g>
    </InFrame>
  );
}

type Swatch = 'square' | 'line';

interface Header {
  nodes: ReactNode[];
  bottom: number;
}

/** The title, then a legend for two or more series, or the series' name when there is no title. */
function header(
  box: Box,
  { title, subtitle }: Pick<ChartProps, 'title' | 'subtitle'>,
  items: { id: string; text: string; colour: string }[],
  swatch: Swatch,
): Header {
  const nodes: ReactNode[] = [];
  let y = PAD;
  if (title) {
    const lines = wrapCount(title, box.x1 - box.x0, TITLE, 600);
    nodes.push(
      <Label
        key="title"
        id={scoped(box.ns, 'title')}
        x={box.x0}
        y={y}
        width={box.x1 - box.x0}
        size={TITLE}
        weight={600}
        valign="top"
      >
        {title}
      </Label>,
    );
    y += lines * lineHeight(TITLE) + 6;
  }
  if (subtitle) {
    const lines = wrapCount(subtitle, box.x1 - box.x0, LEGEND, 400);
    if (title) y -= 3;
    nodes.push(
      <Label
        key="subtitle"
        id={scoped(box.ns, 'subtitle')}
        x={box.x0}
        y={y}
        width={box.x1 - box.x0}
        size={LEGEND}
        valign="top"
        ink="muted"
      >
        {subtitle}
      </Label>,
    );
    y += lines * lineHeight(LEGEND) + 6;
  }
  if (items.length >= 2) {
    const lh = lineHeight(LEGEND);
    let x = box.x0;
    let row = y;
    items.forEach((it, i) => {
      const w = 18 + measureText(it.text, LEGEND);
      if (x > box.x0 && x + w > box.x1) {
        x = box.x0;
        row += lh + 4;
      }
      const cy = row + lh / 2;
      nodes.push(
        <g key={`legend-${i}`} data-legend={it.text}>
          {swatch === 'square' ? (
            <rect x={round(x)} y={round(cy - 5)} width={10} height={10} rx={2} fill={it.colour} />
          ) : (
            <line
              x1={round(x)}
              x2={round(x + 12)}
              y1={round(cy)}
              y2={round(cy)}
              stroke={it.colour}
              strokeWidth={2}
              strokeLinecap="round"
            />
          )}
          <Label
            id={it.id}
            x={x + (swatch === 'square' ? 16 : 18)}
            y={cy}
            size={LEGEND}
            valign="middle"
          >
            {it.text}
          </Label>
        </g>,
      );
      x += w + 18;
    });
    y = row + lh + 4;
  } else if (!title && !subtitle && items[0]) {
    nodes.push(
      <Label
        key="caption"
        id={scoped(box.ns, 'caption')}
        x={box.x0}
        y={y}
        size={LEGEND}
        weight={600}
        valign="top"
        ink="muted"
      >
        {items[0].text}
      </Label>,
    );
    y += lineHeight(LEGEND) + 4;
  }
  return { nodes, bottom: y };
}

function wrapCount(text: string, width: number, size: number, weight: Weight): number {
  // Mirrors Label's wrapping, so the header's height matches what is drawn.
  let lines = 1;
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (measureText(next, size, weight) <= width || !line) line = next;
    else {
      lines++;
      line = word;
    }
  }
  return lines;
}

/** Cut text to `max` pixels with an ellipsis. */
export function truncate(text: string, max: number, size: number, weight: Weight = 400): string {
  if (measureText(text, size, weight) <= max) return text;
  let out = text;
  while (out.length > 1 && measureText(`${out}…`, size, weight) > max) out = out.slice(0, -1);
  return `${out.trimEnd()}…`;
}

function legendItems(data: Data, ids: IdMaker, highlight?: readonly string[], isArea = true) {
  const paint = painter(data, highlight);
  return data.series.map((s) => ({
    id: ids.make('legend', s.name),
    text: s.name,
    colour: isArea ? paint(s).fill : paint(s).colour,
  }));
}

function Empty({ props, message }: { props: ChartProps; message: string }) {
  const box = useBox(props);
  const head = header(box, props, [], 'square');
  const h = head.bottom + 48;
  return (
    <ChartFrame props={props} height={h} label={props.title ?? message}>
      {head.nodes}
      <Label
        id={scoped(props.id, 'empty')}
        x={box.width / 2}
        y={head.bottom + 24}
        align="middle"
        valign="middle"
        ink="muted"
      >
        {message}
      </Label>
    </ChartFrame>
  );
}

function hasValues(data: Data): boolean {
  return data.cats.length > 0 && data.series.some((s) => s.values.some((v) => v != null));
}

const NO_VALUES = 'There are no values to plot yet.';

/** A bar with a slightly rounded data end and a square end at the baseline. */
function barPath(
  horizontal: boolean,
  base: number,
  tip: number,
  from: number,
  thick: number,
): string {
  const len = Math.abs(tip - base);
  const r = Math.min(2, thick / 2, len);
  const dir = tip >= base ? 1 : -1;
  const f = round(from);
  const t = round(from + thick);
  const b = round(base);
  const e = round(tip);
  const c = round(tip - dir * r);
  const R = round(r);
  if (!horizontal) {
    // Vertical: x runs across the bar, y from the baseline to the tip (up is smaller y).
    const up = tip < base;
    const cy = round(up ? tip + r : tip - r);
    const sw = up ? 1 : 0;
    return `M${f} ${b}V${cy}A${R} ${R} 0 0 ${sw} ${round(from + r)} ${e}H${round(from + thick - r)}A${R} ${R} 0 0 ${sw} ${t} ${cy}V${b}Z`;
  }
  const sweep = dir > 0 ? 1 : 0;
  return `M${b} ${f}H${c}A${R} ${R} 0 0 ${sweep} ${e} ${round(f + r)}V${round(t - r)}A${R} ${R} 0 0 ${sweep} ${c} ${t}H${b}Z`;
}

function markAttrs(cat: Category, s: Series, value: number | null, id: string) {
  return {
    'data-anchor': id,
    'data-row': String(cat.row),
    'data-x': cat.label,
    'data-series': s.name,
    'data-value': value == null ? '' : String(value),
  };
}

// ---------------------------------------------------------------------------------------------
// Bar

/** Whether bars go across, as they do for many categories or long names. `width` is what the chart has inside. */
export function areBarsAcross(props: BarChartProps, data: Data, width: number): boolean {
  if (props.orientation === 'horizontal' || props.orientation === 'vertical')
    return props.orientation === 'horizontal';
  const n = data.cats.length;
  const longest = Math.max(...data.cats.map((c) => measureText(c.label, CATEGORY)));
  return n > 12 || longest > (width - 48) / n - 8;
}

/** Columns for a few short categories; bars across when the labels are long or many. */
export function BarChart(props: BarChartProps) {
  const env = useDiagram();
  const data = prepare(props, env.rows);
  const box = useBox(props);
  if (!hasValues(data)) return <Empty props={props} message={NO_VALUES} />;
  return areBarsAcross(props, data, box.x1 - box.x0) ? (
    <HorizontalBars props={props} data={data} box={box} />
  ) : (
    <VerticalBars props={props} data={data} box={box} />
  );
}

/** Where each value starts, by series and row: at zero, or in a stack where the one before it ends. */
function startsOf(data: Data, stacked: boolean | undefined): number[][] {
  const up = data.cats.map(() => 0);
  const down = data.cats.map(() => 0);
  return data.series.map((s) =>
    s.values.map((v, i) => {
      if (!stacked || v == null) return 0;
      const side = v < 0 ? down : up;
      const start = side[i]!;
      side[i] = start + v;
      return start;
    }),
  );
}

/** The smallest and the largest value that bars reach. */
function reach(data: Data, starts: number[][]): [number, number] {
  const ends = data.series.map((s, i) => ({
    ...s,
    values: s.values.map((v, j) => (v == null ? null : v + starts[i]![j]!)),
  }));
  return extent(ends);
}

/** What a stack adds up to, with where it ends; nothing when it has values below zero. */
function totalsOf(data: Data): ({ value: number; text: string } | null)[] {
  return data.cats.map((_, i) => {
    const values = data.series.map((s) => s.values[i] ?? null).filter((v) => v != null);
    if (values.length < 2 || values.some((v) => v < 0)) return null;
    // Sums such as 0.1 + 0.2 are shown as people add them.
    const value = Number(values.reduce((a, b) => a + b, 0).toPrecision(12));
    const { format } = data.series[0]!;
    return { value, text: valueText(value, { format, compact: value >= 1e5 }) };
  });
}

interface PartProps {
  props: BarChartProps;
  data: Data;
  box: Box;
}

/** The room between the top of a bar with its value and a note about it. */
const NOTE_GAP = 4;

/** Each note over its bars, or nothing when one of them has no place there. */
function notesAbove(
  spans: Span[],
  linesOf: (span: Span) => string[] | null,
  left: number,
  band: number,
  top: number,
  taken: Area[],
  lineAt: number[],
): { key: string; lines: string[]; area: Area }[] | null {
  const placed = spans.map((span) => {
    const lines = linesOf(span);
    if (!lines) return null;
    const x0 = left + span.first * band;
    const x1 = left + (span.last + 1) * band;
    const under = taken.filter((a) => a.x0 < x1 && a.x1 > x0).map((a) => a.y0);
    if (!under.length) return null;
    const y1 = Math.min(...under) - NOTE_GAP;
    const y0 = y1 - lines.length * lineHeight(NOTE);
    const isFree = y0 >= top - 0.5 && !lineAt.some((y) => y > y0 - 2 && y < y1 + 2);
    return isFree ? { key: span.key, lines, area: { x0, x1, y0, y1, isText: true } } : null;
  });
  return placed.every((note) => note !== null) ? placed : null;
}

interface VerticalProps extends PartProps {
  /** The room to the right for the names of lines. Nothing before it is known whether one needs it. */
  gutter?: number;
  /** Set when a note has no place over its bar, so that they all go under the axis. */
  areNotesUnder?: boolean;
  /** The room that the names of zones take, once it is known to be more than at the full width. */
  zoneRoom?: number;
}

function VerticalBars(own: VerticalProps) {
  const { data, box, gutter, areNotesUnder } = own;
  const props = namedAsLines(own.props, data.series[0]!);
  const ids = new IdMaker(props.id);
  const labels = new IdMaker(props.id);
  const head = header(box, props, legendItems(data, labels, props.highlight), 'square');
  const plotHeight = props.height ?? defaultHeight(box.width);
  const { stacked } = props;
  const starts = startsOf(data, stacked);
  const [lo, hi] = withLines(reach(data, starts), props);
  const paint = painter(data, props.highlight);
  const k = stacked ? 1 : data.series.length;
  const n = data.cats.length;
  const plotBottom = plotHeight - PAD - lineHeight(CATEGORY) - 8;
  const plotRight = box.x1 - (gutter ?? 0);

  const middlesFrom = (left: number, band: number) =>
    data.cats.map((_, i) => left + (i + 0.5) * band);
  const zonesIn = (left: number) =>
    categoryZones(props, data, middlesFrom(left, (plotRight - left) / n), [left, plotRight]);
  const zoneTop = head.bottom;
  // The names of the zones have rows of their own, above everything else.
  const zoneRoom = own.zoneRoom ?? zonesIn(box.x0).height;
  head.bottom += zoneRoom;

  // Value labels first: do they fit over every bar? (All or none, so the chart reads evenly.)
  const texts = data.series.map((s) => s.values.map((v) => (v == null ? '' : valueText(v, s))));
  const totals = stacked ? totalsOf(data) : [];
  const weight = props.highlight?.length ? 600 : 400;
  const barsIn = (left: number) => {
    const band = (plotRight - left) / n;
    const max = k === 1 ? BAR_MAX : GROUPED_MAX;
    const groupW = Math.min(band * 0.76, k * max + (k - 1) * GAP);
    const thick = Math.max(2, (groupW - (k - 1) * GAP) / k);
    const room = k === 1 ? band - 6 : thick + GAP;
    const showValues = stacked
      ? totals.every((t) => !t || measureText(t.text, VALUE, 600) <= room)
      : texts.every((row) => row.every((text) => measureText(text, VALUE, weight) <= room));
    return { plotLeft: left, band, groupW, thick, showValues };
  };
  // With every value over its bar, a scale beside them would only say it again.
  const withoutScale = barsIn(box.x0);
  const hasScale = stacked || !withoutScale.showValues;
  const t = niceTicks(Math.min(0, lo), Math.max(0, hi), tickCount(plotBottom - head.bottom - 24));
  const scale = tickTexts(t, data.series[0]!.format);
  const axisW = Math.max(...scale.map((s) => measureText(s, AXIS))) + 8;
  const tickLabels = hasScale ? scale : [];
  const { plotLeft, band, groupW, thick, showValues } = hasScale
    ? barsIn(box.x0 + axisW)
    : withoutScale;
  const zones = zonesIn(plotLeft);
  if (zones.height > zoneRoom) return <VerticalBars {...own} zoneRoom={zones.height} />;
  const bottom = plotBottom - (showValues && lo < 0 ? 16 : 0);
  const [d0, d1] = hasScale || lo === hi ? [t.lo, t.hi] : [Math.min(0, lo), Math.max(0, hi)];

  // Room at the top for the notes that go over their bars.
  const spans = spansOf(props.notes, data);
  const linesOf = (span: Span) => {
    const width = band * (span.last - span.first + 1) - 8;
    const words = span.text.split(/\s+/);
    if (words.some((word) => measureText(word, NOTE) > width)) return null;
    const lines = wrapText(span.text, width, NOTE, 400);
    return lines.length <= 4 ? lines : null;
  };
  const above = head.bottom + (showValues ? 24 : 10);
  if (!areNotesUnder && !spans.every(linesOf)) return <VerticalBars {...own} areNotesUnder />;
  const tops = (areNotesUnder ? [] : spans).map((span) => {
    const rows = data.cats.slice(span.first, span.last + 1).map((_, i) => span.first + i);
    const ends = data.series.flatMap((s, si) =>
      rows.map((row) => starts[si]![row]! + (s.values[row] ?? 0)),
    );
    const share = (Math.max(0, ...ends) - d0) / (d1 - d0);
    const words = (linesOf(span)?.length ?? 0) * lineHeight(NOTE) + NOTE_GAP;
    return share > 0 ? bottom - (bottom - above - words) / share : above;
  });
  const isRoomy = (top: number) => bottom - top >= (bottom - above) * 0.6;
  const highest = Math.max(above, ...tops);
  const plotTop = isRoomy(highest) ? highest : above;
  const sy = linear(d0, d1, bottom, plotTop);
  const middles = middlesFrom(plotLeft, band);
  /** What the names of lines keep clear of. */
  const taken: Area[] = [];

  // The value of a grey bar stands in it, so that nothing but the bars that count reaches over the others.
  // A line to compare with never runs through a value when the other side of the end is free.
  const lineAt = lineValues(props).map(sy);
  const valueH = lineHeight(VALUE) + 4;
  const isGrey = (s: Series, cat: Category) =>
    k === 1 && !stacked && !!props.highlight?.length && !paint(s, cat).isHighlight;
  const greys = data.series.flatMap((s) =>
    data.cats.flatMap((cat, ci) => (isGrey(s, cat) && s.values[ci] ? [s.values[ci]!] : [])),
  );
  const hasRoom = (v: number) => Math.abs(sy(v) - sy(0)) >= valueH + 4;
  const areGreysIn = greys.length < n && greys.every(hasRoom);
  const isValueIn = (s: Series, cat: Category, v: number) => {
    if (!isGrey(s, cat) || !hasRoom(v)) return false;
    const [tip, way] = [sy(v), v < 0 ? -1 : 1];
    const isStruck = (from: number, to: number) =>
      lineAt.some((y) => y > Math.min(from, to) - 1 && y < Math.max(from, to) + 1);
    const [inside, outside] = [
      isStruck(tip, tip + way * valueH),
      isStruck(tip, tip - way * valueH),
    ];
    return areGreysIn ? !inside || outside : outside && !inside;
  };

  const nodes: ReactNode[] = [];
  if (!hasScale) {
    const y = round(sy(0)) + 0.5;
    nodes.push(
      <line
        key="base"
        x1={round(plotLeft)}
        x2={round(plotRight)}
        y1={y}
        y2={y}
        stroke={token('line')}
        strokeWidth={1}
      />,
    );
  }
  tickLabels.forEach((text, i) => {
    const v = t.ticks[i]!;
    const y = round(sy(v)) + 0.5;
    nodes.push(
      <line
        key={`grid-${i}`}
        x1={round(plotLeft)}
        x2={round(plotRight)}
        y1={y}
        y2={y}
        stroke={v === 0 ? token('line') : token('grid')}
        strokeWidth={1}
      />,
      <Label
        key={`tick-${i}`}
        id={labels.make('axis-y', i)}
        x={plotLeft - 8}
        y={sy(v)}
        size={AXIS}
        align="end"
        valign="middle"
        ink="muted"
      >
        {text}
      </Label>,
    );
  });
  data.cats.forEach((cat, ci) => {
    const bx = plotLeft + ci * band;
    nodes.push(
      <Label
        key={`cat-${ci}`}
        id={labels.make('axis-x', ci)}
        x={bx + band / 2}
        y={plotBottom + 8}
        size={CATEGORY}
        align="middle"
        valign="top"
        ink="muted"
      >
        {cat.label}
      </Label>,
    );
    data.series.forEach((s, si) => {
      const v = s.values[ci] ?? null;
      if (v == null) return;
      const id = ids.make('bar', cat.label, s.name);
      const from = bx + (band - groupW) / 2 + (stacked ? 0 : si * (thick + GAP));
      const start = sy(starts[si]![ci]!);
      const tip = sy(starts[si]![ci]! + v);
      const text = texts[si]![ci]!;
      const { fill, opacity, isHighlight } = paint(s, cat);
      taken.push({
        x0: from,
        x1: from + thick,
        y0: Math.min(start, tip),
        y1: Math.max(start, tip),
      });
      const isIn = isValueIn(s, cat, v);
      const isUnder = v < 0 !== isIn;
      if (showValues && !stacked) {
        const half = measureText(text, VALUE, isHighlight ? 600 : 400) / 2;
        const x = from + thick / 2;
        const y0 = isUnder ? tip : tip - valueH;
        taken.push({ x0: x - half, x1: x + half, y0, y1: y0 + valueH, isText: true });
      }
      nodes.push(
        <g key={id} {...markAttrs(cat, s, v, id)}>
          <title>{hoverText(cat.label, s.name, text)}</title>
          {Math.abs(tip - start) >= 0.5 ? (
            <path
              d={barPath(false, start, tip, from, thick)}
              fill={fill}
              {...(opacity ? { fillOpacity: opacity } : {})}
              {...(stacked ? { stroke: token('page'), strokeWidth: 1 } : {})}
            />
          ) : null}
          {showValues && !stacked ? (
            <Label
              id={labels.make('value', id)}
              x={from + thick / 2}
              y={isUnder ? tip + 4 : tip - 4}
              size={VALUE}
              weight={isHighlight ? 600 : 400}
              align="middle"
              valign={isUnder ? 'top' : 'bottom'}
            >
              {text}
            </Label>
          ) : null}
        </g>,
      );
    });
    const total = totals[ci];
    if (total && showValues) {
      const half = measureText(total.text, VALUE, 600) / 2;
      const [x, y] = [bx + band / 2, sy(total.value)];
      const y0 = y - lineHeight(VALUE) - 4;
      taken.push({ x0: x - half, x1: x + half, y0, y1: y, isText: true });
      nodes.push(
        <Label
          key={`total-${ci}`}
          id={labels.make('total', cat.label)}
          x={bx + band / 2}
          y={sy(total.value) - 4}
          size={VALUE}
          weight={600}
          align="middle"
          valign="bottom"
        >
          {total.text}
        </Label>,
      );
    }
  });
  const over = areNotesUnder
    ? []
    : notesAbove(spans, linesOf, plotLeft, band, head.bottom, taken, lineAt);
  if (!over) return <VerticalBars {...own} areNotesUnder />;
  taken.push(...over.map((note) => note.area));
  const lines = nameLines(
    props,
    data.series[0]!,
    sy,
    [plotLeft, plotRight],
    head.bottom,
    taken,
    gutter,
    plotBottom + 8,
  );
  // The bars make room for a name that has no place among them, as long as their own names still fit.
  if (gutter === undefined && lines.some((l) => !l.at)) {
    const widest = Math.max(...lines.map((l) => measureText(l.text, NOTE, 600))) + 8;
    const longest = Math.max(...data.cats.map((c) => measureText(c.label, CATEGORY)));
    // Narrower bars can need a scale, which takes room of its own.
    const plotW = plotRight - box.x0 - axisW;
    const room = Math.min(plotW * 0.25, plotW - n * (longest + 8));
    const least = Math.max(
      ...lines.map((l) => measureText(lineName(l, data.series[0]!, 0), NOTE, 600)),
    );
    return <VerticalBars {...own} gutter={room < least + 8 ? 0 : Math.min(widest, room)} />;
  }
  const under = placeNotes(areNotesUnder ? props.notes : [], data, middles, box);
  return (
    <ChartFrame
      props={props}
      height={plotHeight + under.height}
      label={chartLabel(props, data, 'Bar chart')}
    >
      {head.nodes}
      {drawCategoryZones(zones.zones, zoneTop, plotBottom, labels)}
      {shadeValues(props, [d0, d1], sy, [plotLeft, plotRight])}
      {nodes}
      {drawLines(lines, [plotLeft, plotRight], taken, labels)}
      {over.map(({ key, lines, area }) => (
        <g key={`note-${key}`} data-note={key}>
          <Label
            id={labels.make('note', key)}
            x={(area.x0 + area.x1) / 2}
            y={area.y0}
            size={NOTE}
            align="middle"
            valign="top"
            ink="muted"
            halo
          >
            {lines.join('\n')}
          </Label>
        </g>
      ))}
      {drawNotes(under.placed, plotBottom + 8 + lineHeight(CATEGORY), labels)}
    </ChartFrame>
  );
}

function HorizontalBars({ props: given, data, box }: PartProps) {
  const props = namedAsLines(given, data.series[0]!);
  const ids = new IdMaker(props.id);
  const labels = new IdMaker(props.id);
  const head = header(box, props, legendItems(data, labels, props.highlight), 'square');
  const { stacked } = props;
  const starts = startsOf(data, stacked);
  const totals = stacked ? totalsOf(data) : [];
  const [lo, hi] = withLines(reach(data, starts), props);
  const paint = painter(data, props.highlight);
  const k = stacked ? 1 : data.series.length;
  const n = data.cats.length;
  const thick = k === 1 ? 22 : 16;
  const natural = k * thick + (k - 1) * GAP + (k === 1 ? 12 : 14);
  const lines = (props.lines ?? []).filter((l) => Number.isFinite(l.value));
  // The names of the lines go above the bars, each in a row of its own.
  const plotTop = head.bottom + 6 + lines.length * (lineHeight(NOTE) + 2);
  // Every bar has its value beside it. Only the parts of a stack need a scale to be read from.
  const tickBand = stacked ? 8 + lineHeight(AXIS) : 0;
  const band = props.height
    ? Math.max(natural, Math.min(natural * 1.6, (props.height - plotTop - tickBand - PAD) / n))
    : natural;
  const catW = Math.min(
    Math.max(...data.cats.map((c) => measureText(c.label, CATEGORY))),
    (box.x1 - box.x0) * 0.34,
  );
  const plotLeft = box.x0 + catW + 10;
  // A note goes under its bars, and moves the ones after it down.
  const notes = data.cats.map((c) => {
    const texts = (props.notes ?? []).filter((note) => sameName(note.at, c.label));
    return texts.flatMap((note) => wrapText(note.text.trim(), box.x1 - plotLeft - 8, NOTE, 400));
  });
  // The name of a zone has a row of its own above its first bar.
  const ranges = rangesOf(props, data);
  const zoneRow = lineHeight(NOTE) + 6;
  const zoneTops = new Map<number, number>();
  const tops: number[] = [];
  let next = plotTop;
  for (const [ci, note] of notes.entries()) {
    const starting = ranges.filter((range) => range.first === ci);
    zoneTops.set(ci, next);
    next += starting.length * zoneRow;
    tops.push(next);
    next += band + (note.length ? note.length * lineHeight(NOTE) + 4 : 0);
  }
  const plotBottom = next;
  const height = plotBottom + tickBand + PAD;

  const texts = data.series.map((s) => s.values.map((v) => (v == null ? '' : valueText(v, s))));
  const ends = stacked ? totals.map((t) => t?.text ?? '') : texts.flat();
  const valueW = Math.max(
    0,
    ...ends.map((s) => measureText(s, VALUE, stacked || props.highlight?.length ? 600 : 400)),
  );
  // Pick a tick count whose labels sit apart along the axis.
  let t = niceTicks(Math.min(0, lo), Math.max(0, hi), 5);
  let tickLabels = tickTexts(t, data.series[0]!.format);
  let sx = linear(0, 1, 0, 1);
  const negReserve = lo < 0 ? valueW + 6 : 0;
  for (let count = Math.max(2, Math.floor((box.x1 - plotLeft) / 90)); count >= 1; count--) {
    t = niceTicks(Math.min(0, lo), Math.max(0, hi), count);
    tickLabels = tickTexts(t, data.series[0]!.format);
    const lastHalf = measureText(tickLabels[tickLabels.length - 1]!, AXIS) / 2;
    const firstHalf = measureText(tickLabels[0]!, AXIS) / 2;
    const plotRight = box.x1 - Math.max(valueW + 6, lastHalf);
    const [d0, d1] = stacked || lo === hi ? [t.lo, t.hi] : [Math.min(0, lo), Math.max(0, hi)];
    sx = linear(d0, d1, plotLeft + Math.max(negReserve, firstHalf - 10, 0), plotRight);
    const xs = t.ticks.map((v) => sx(v));
    const fits = xs.every(
      (x, i) =>
        i === 0 ||
        x - xs[i - 1]! >=
          (measureText(tickLabels[i]!, AXIS) + measureText(tickLabels[i - 1]!, AXIS)) / 2 + 12,
    );
    if (fits) break;
  }
  const nodes: ReactNode[] = [];
  ranges.forEach(({ zone, first, last }, i) => {
    const row = ranges.slice(0, i).filter((range) => range.first === first).length;
    const top = zoneTops.get(first)! + row * zoneRow;
    const bottom = last + 1 < n ? zoneTops.get(last + 1)! : plotBottom;
    nodes.push(
      <g key={`zone-${i}`} data-zone={zone.text}>
        <rect
          x={round(box.x0)}
          y={round(top)}
          width={round(box.x1 - box.x0)}
          height={round(bottom - top)}
          fill={toneOf(zone, 'accent')}
          fillOpacity={0.08}
        />
        <Label
          id={labels.make('zone', zone.text)}
          x={box.x0 + 8}
          y={top + 4}
          size={NOTE}
          weight={600}
          valign="top"
        >
          {truncate(zone.text, box.x1 - box.x0 - 16, NOTE, 600)}
        </Label>
      </g>,
    );
  });
  const domain: [number, number] =
    stacked || lo === hi ? [t.lo, t.hi] : [Math.min(0, lo), Math.max(0, hi)];
  nodes.push(...shadeValues(props, domain, sx, [plotTop, plotBottom], false));
  const scale = stacked ? t.ticks : [0];
  scale.forEach((v, i) => {
    const x = round(sx(v)) + 0.5;
    nodes.push(
      <line
        key={`grid-${i}`}
        x1={x}
        x2={x}
        y1={round(plotTop)}
        y2={round(plotBottom)}
        stroke={v === 0 ? token('line') : token('grid')}
        strokeWidth={1}
      />,
    );
    if (!stacked) return;
    nodes.push(
      <Label
        key={`tick-${i}`}
        id={labels.make('axis-x', i)}
        x={sx(v)}
        y={plotBottom + 8}
        size={AXIS}
        align="middle"
        valign="top"
        ink="muted"
      >
        {tickLabels[i]}
      </Label>,
    );
  });
  /** What the lines leave a gap for: the words beside the end of a bar, and the notes. */
  const taken: Area[] = [];
  const takeText = (tip: number, y: number, text: string, weight: Weight, isLeft: boolean) => {
    const w = measureText(text, VALUE, weight);
    const x0 = isLeft ? tip - 6 - w : tip + 6;
    const half = lineHeight(VALUE) / 2;
    taken.push({ x0: x0 - 2, x1: x0 + w + 2, y0: y - half, y1: y + half, isText: true });
  };
  data.cats.forEach((cat, ci) => {
    const by = tops[ci]!;
    const groupH = k * thick + (k - 1) * GAP;
    nodes.push(
      <Label
        key={`cat-${ci}`}
        id={labels.make('axis-y', ci)}
        x={plotLeft - 10}
        y={by + band / 2}
        size={CATEGORY}
        align="end"
        valign="middle"
      >
        {truncate(cat.label, catW, CATEGORY)}
      </Label>,
    );
    data.series.forEach((s, si) => {
      const v = s.values[ci] ?? null;
      if (v == null) return;
      const id = ids.make('bar', cat.label, s.name);
      const from = by + (band - groupH) / 2 + (stacked ? 0 : si * (thick + GAP));
      const start = sx(starts[si]![ci]!);
      const tip = sx(starts[si]![ci]! + v);
      const text = texts[si]![ci]!;
      const { fill, opacity, isHighlight } = paint(s, cat);
      if (!stacked) takeText(tip, from + thick / 2, text, isHighlight ? 600 : 400, v < 0);
      nodes.push(
        <g key={id} {...markAttrs(cat, s, v, id)}>
          <title>{hoverText(cat.label, s.name, text)}</title>
          {Math.abs(tip - start) >= 0.5 ? (
            <path
              d={barPath(true, start, tip, from, thick)}
              fill={fill}
              {...(opacity ? { fillOpacity: opacity } : {})}
              {...(stacked ? { stroke: token('page'), strokeWidth: 1 } : {})}
            />
          ) : null}
          {stacked ? null : (
            <Label
              id={labels.make('value', id)}
              x={v < 0 ? tip - 6 : tip + 6}
              y={from + thick / 2}
              size={VALUE}
              weight={isHighlight ? 600 : 400}
              align={v < 0 ? 'end' : 'start'}
              valign="middle"
            >
              {text}
            </Label>
          )}
        </g>,
      );
    });
    if (notes[ci]!.length) {
      const y0 = by + band - 3;
      const w = Math.max(...notes[ci]!.map((line) => measureText(line, NOTE)));
      const y1 = y0 + notes[ci]!.length * lineHeight(NOTE);
      const x = Math.min(sx(0) + 6, box.x1 - w);
      taken.push({ x0: x - 2, x1: x + 2 + w, y0, y1, isText: true });
      nodes.push(
        <g key={`note-${ci}`} data-note={cat.label}>
          <Label
            id={labels.make('note', cat.label)}
            x={x}
            y={y0}
            size={NOTE}
            valign="top"
            ink="muted"
            halo
          >
            {notes[ci]!.join('\n')}
          </Label>
        </g>,
      );
    }
    const total = totals[ci];
    if (total) {
      takeText(sx(total.value), by + band / 2, total.text, 600, false);
      nodes.push(
        <Label
          key={`total-${ci}`}
          id={labels.make('total', cat.label)}
          x={sx(total.value) + 6}
          y={by + band / 2}
          size={VALUE}
          weight={600}
          valign="middle"
        >
          {total.text}
        </Label>,
      );
    }
  });
  lines.forEach((l, i) => {
    const x = sx(l.value);
    const top = head.bottom + 6 + i * (lineHeight(NOTE) + 2);
    const text = lineName(l, data.series[0]!, box.x1 - box.x0);
    const half = measureText(text, NOTE, 600) / 2;
    nodes.push(
      <g key={`line-${i}`} data-line={String(l.value)}>
        <path d={dashes(false, x, top + lineHeight(NOTE), plotBottom, taken)} {...DASHED} />
        <Label
          id={labels.make('line', i + 1)}
          x={Math.max(box.x0 + half, Math.min(box.x1 - half, x))}
          y={top}
          size={NOTE}
          weight={600}
          align="middle"
          valign="top"
          halo
        >
          {text}
        </Label>
      </g>,
    );
  });
  return (
    <ChartFrame props={props} height={height} label={chartLabel(props, data, 'Bar chart')}>
      {head.nodes}
      {nodes}
    </ChartFrame>
  );
}

/** Bars with the series on top of each other, and what they add up to at the end. */
export function StackedBarChart(props: BarChartProps) {
  return <BarChart {...props} stacked />;
}

function defaultHeight(width: number): number {
  return Math.round(Math.min(360, Math.max(232, width * 0.37)));
}

function tickCount(plotH: number): number {
  return Math.max(2, Math.min(6, Math.round(plotH / 56)));
}

function chartLabel(props: ChartProps, data: Data, kind: string): string {
  if (props.title) return props.title;
  return `${kind} of ${data.series.map((s) => s.name).join(', ')} by ${props.x}`;
}

// ---------------------------------------------------------------------------------------------
// Line and area

/** One line per value column, with its name and its last value beside its end where they fit. */
export function LineChart(props: ChartProps) {
  return <Trend props={props} area={false} />;
}

/** Lines with a light wash down to a zero baseline. */
export function AreaChart(props: ChartProps) {
  return <Trend props={props} area />;
}

interface TrendProps {
  props: ChartProps;
  area: boolean;
  /** Set when the names of the lines do not fit beside their ends. */
  hasLegend?: boolean;
  /** Set when the values do not all fit beside their points. */
  hasScale?: boolean;
  /** The room that the names of zones take, once it is known to be more than at the full width. */
  zoneRoom?: number;
}

/** The most points in a line, and lines in a chart, for every point to say its value. */
const MAX_SAID = 10;
const MAX_SAID_SERIES = 2;
const MAX_NAMED_SERIES = 5;

/** The line that a chart is about: the only one, or the only one that is highlighted. */
function mainSeries(data: Data, highlight: readonly string[] = []): Series | undefined {
  if (data.series.length === 1) return data.series[0];
  const named = data.series.filter((s) => highlight.some((name) => sameName(name, s.name)));
  return named.length === 1 ? named[0] : undefined;
}

/** Whether the categories are numbers that need the name of their column: not years. */
function areBareNumbers(props: ChartProps, envRows: Row[]): boolean {
  const cells = (props.rows ?? envRows).map((r) => r[props.x]);
  const isYear = (v: unknown) => Number.isInteger(v) && Number(v) >= 1500 && Number(v) <= 2200;
  return cells.every((v) => typeof v === 'number') && !cells.every(isYear);
}

interface EndName {
  s: Series;
  value: string;
  lines: string[];
  at: number;
  y: number;
  half: number;
}

/** The words beside the ends of the lines, moved apart, or nothing when that takes them from their line. */
function placeEnds(ends: EndName[]): EndName[] | null {
  const sorted = ends.map((e) => ({ ...e })).sort((a, b) => a.y - b.y);
  // Nobody can tell which name belongs to which of two lines that end at one place.
  if (sorted.some((e, i) => i > 0 && e.at - sorted[i - 1]!.at < 6)) return null;
  for (let round = 0; round < 12; round++)
    for (const [i, e] of sorted.entries()) {
      const before = sorted[i - 1];
      if (!before) continue;
      const short = before.half + e.half + 1 - (e.y - before.y);
      if (short <= 0) continue;
      before.y -= short / 2;
      e.y += short / 2;
    }
  const isClose = sorted.every((e) => Math.abs(e.y - e.at) <= 12);
  const isApart = sorted.every((e, i) => {
    const before = sorted[i - 1];
    return !before || e.y - before.y >= before.half + e.half - 0.5;
  });
  return isClose && isApart ? sorted : null;
}

interface PointNote {
  key: string;
  lines: string[];
  area: Area;
  align: 'start' | 'middle' | 'end';
  /** The line from the words to the point. */
  tie: { x: number; y0: number; y1: number };
}

/** A note in the open space above or below its point, or nothing when there is none. */
function noteAtPoint(
  span: Span,
  x: number,
  y: number,
  bounds: Area,
  taken: readonly Area[],
): PointNote | null {
  const lh = lineHeight(NOTE);
  const lines = wrapText(span.text, NOTE_WIDTH, NOTE, 400);
  const w = Math.max(...lines.map((l) => measureText(l, NOTE)));
  const h = lines.length * lh;
  // What belongs to the point itself does not stand in the way of a line to it.
  const others = taken.filter(
    (a) => !(a.x0 < x + 9 && a.x1 > x - 9 && a.y0 < y + 9 && a.y1 > y - 9),
  );
  for (let gap = 14; gap <= 110; gap += 6)
    for (const isAbove of [true, false])
      for (const align of ['middle', 'start', 'end'] as const) {
        const x0 = align === 'middle' ? x - w / 2 : align === 'start' ? x - 4 : x + 4 - w;
        const y0 = isAbove ? y - gap - h : y + gap;
        const area = { x0, x1: x0 + w, y0, y1: y0 + h, isText: true };
        const isInside =
          x0 >= bounds.x0 && area.x1 <= bounds.x1 && y0 >= bounds.y0 && area.y1 <= bounds.y1;
        if (!isInside) continue;
        const wide = { x0: x0 - 5, x1: area.x1 + 5, y0: y0 - 3, y1: area.y1 + 3 };
        if (taken.some((a) => overlaps(a, wide))) continue;
        // The line stops short of the value beside the point.
        const own = taken.filter((a) => a.isText && Math.abs((a.x0 + a.x1) / 2 - x) < 12);
        const edges = own
          .filter((a) => (isAbove ? a.y1 <= y && a.y1 > y - 24 : a.y0 >= y && a.y0 < y + 24))
          .map((a) => (isAbove ? a.y0 : a.y1));
        const near = isAbove ? Math.min(y - 7, ...edges) : Math.max(y + 7, ...edges);
        const tie = isAbove
          ? { x, y0: area.y1 + 2, y1: near - 1 }
          : { x, y0: near + 1, y1: y0 - 2 };
        const line = { x0: x - 1, x1: x + 1, y0: tie.y0, y1: Math.max(tie.y0, tie.y1) };
        const inTheWay = others.filter((a) => !own.includes(a));
        if (tie.y1 > tie.y0 && inTheWay.some((a) => overlaps(a, line))) continue;
        return { key: span.key, lines, area, align, tie };
      }
  return null;
}

/** Where the name of a zone of values goes: inside it at its edge, where it covers the least. */
function placeZoneName(text: string, zone: Area, isFromTop: boolean, taken: readonly Area[]): Area {
  const lh = lineHeight(NOTE);
  const w = measureText(text, NOTE, 600);
  // At its edge if that is free, and otherwise ever further into it.
  const depth = Math.max(1, Math.floor((zone.y1 - zone.y0 - 10 - lh) / 8) + 1);
  const tops = Array.from({ length: depth }, (_, step) =>
    isFromTop ? zone.y0 + 5 + step * 8 : zone.y1 - 5 - lh - step * 8,
  );
  const places = tops.flatMap((y0) =>
    Array.from({ length: 25 }, (_, step) => {
      const x0 = zone.x0 + 8 + ((zone.x1 - zone.x0 - w - 16) * step) / 24;
      return { x0, x1: x0 + w, y0, y1: y0 + lh, isText: true };
    }),
  );
  const covered = (p: Area) =>
    taken
      .filter((a) => overlaps(a, { x0: p.x0 - 4, x1: p.x1 + 4, y0: p.y0, y1: p.y1 }))
      .reduce((sum, a) => sum + (a.isText ? 100 : 1), 0);
  return places.reduce((best, p) => (covered(p) < covered(best) ? p : best));
}

function Trend(own: TrendProps) {
  const { props, area, hasLegend, hasScale } = own;
  const env = useDiagram();
  const data = prepare(props, env.rows);
  const box = useBox(props);
  if (!hasValues(data)) return <Empty props={props} message={NO_VALUES} />;
  const ids = new IdMaker(props.id);
  const labels = new IdMaker(props.id);
  const n = data.cats.length;
  const paint = painter(data, props.highlight);
  const main = mainSeries(data, props.highlight);
  const plotHeight = props.height ?? defaultHeight(box.width);

  // The last point of each series.
  const ends = data.series
    .map((s) => {
      let i = s.values.length - 1;
      while (i >= 0 && s.values[i] == null) i--;
      return i < 0 ? null : { s, i, v: s.values[i]!, text: valueText(s.values[i]!, s) };
    })
    .filter((e): e is NonNullable<typeof e> => e !== null);
  // A name beside its line needs no legend. A line that ends early would have it in the way of others.
  const isNamed =
    !hasLegend &&
    data.series.length > 1 &&
    data.series.length <= MAX_NAMED_SERIES &&
    ends.length === data.series.length &&
    ends.every((e) => e.i === n - 1);
  const items = legendItems(data, labels, props.highlight, false);
  const head = header(box, props, isNamed ? [] : items, area ? 'square' : 'line');
  const isSaid = !hasScale && n > 1 && n <= MAX_SAID && data.series.length <= MAX_SAID_SERIES;

  const nameW = Math.min(170, box.width * 0.24);
  const names = new Map(
    isNamed ? data.series.map((s) => [s, wrapText(s.name, nameW, LEGEND, 600)]) : [],
  );
  const widestName = Math.max(
    0,
    ...[...names.values()].flat().map((line) => measureText(line, LEGEND, 600)),
  );
  const endW = isSaid ? 0 : Math.max(0, ...ends.map((e) => measureText(e.text, VALUE, 600)));
  const besideW = endW + (isNamed ? widestName + (endW ? 6 : 0) : 0);

  const [dlo, dhi] = withLines(extent(data.series), props);
  // From zero, unless that would press the lines together: a cut axis makes a change look larger.
  const withZero = area || (dlo >= 0 && dlo <= dhi * 0.6) || (dhi <= 0 && dhi >= dlo * 0.6);
  const catW = data.cats.map((c) => measureText(c.label, CATEGORY));
  const firstHalf = catW[0]! / 2;
  const lastHalf = catW[n - 1]! / 2;
  const across = (axisW: number) => {
    const plotLeft = box.x0 + axisW;
    const insetL = Math.max(isSaid ? 16 : 8, firstHalf - axisW + 2);
    const lastX = box.x1 - Math.max(besideW + 12, lastHalf, isSaid ? 16 : 0);
    const firstX = plotLeft + insetL;
    const xs = data.cats.map((_, i) =>
      n === 1 ? (firstX + lastX) / 2 : firstX + ((lastX - firstX) * i) / (n - 1),
    );
    const right = lastX + (isSaid ? 6 : 4);
    return {
      plotLeft,
      lastX,
      firstX,
      xs,
      right,
      ...categoryZones(props, data, xs, [plotLeft, right]),
    };
  };
  const zoneTop = head.bottom + 4;
  const caption = areBareNumbers(props, env.rows) ? lineHeight(AXIS) + 4 : 0;
  const plotBottom = plotHeight - PAD - lineHeight(CATEGORY) - 8;
  const zoneRoom = own.zoneRoom ?? across(0).height;
  const top = head.bottom + zoneRoom;
  // The values beside the points take some room above the highest and below the lowest one.
  const plotTop = top + (isSaid ? 24 : 12);
  const lowest = plotBottom - (isSaid && !withZero ? 20 : 0);
  const t = niceTicks(
    withZero ? Math.min(0, dlo) : dlo,
    withZero ? Math.max(0, dhi) : dhi,
    tickCount(lowest - plotTop),
  );
  const tickLabels = isSaid ? [] : tickTexts(t, data.series[0]!.format);
  const axisW = isSaid ? 0 : Math.max(...tickLabels.map((s) => measureText(s, AXIS))) + 8;
  const {
    plotLeft,
    lastX,
    firstX,
    xs,
    right: gridRight,
    zones,
    height: zonesHeight,
  } = across(axisW);
  if (zonesHeight > zoneRoom) return <Trend {...own} zoneRoom={zonesHeight} />;
  // Without a scale, the lines use the whole height.
  const [d0, d1] =
    isSaid && dlo !== dhi
      ? [withZero ? Math.min(0, dlo) : dlo, withZero ? Math.max(0, dhi) : dhi]
      : [t.lo, t.hi];
  const sy = linear(d0, d1, lowest, plotTop);

  // Show every `step`-th category so the labels never touch.
  let step = 1;
  for (; step < n; step++) {
    let ok = true;
    for (let i = step; i < n; i += step)
      if (xs[i]! - xs[i - step]! < (catW[i]! + catW[i - step]!) / 2 + 10) ok = false;
    if (ok) break;
  }

  const nodes: ReactNode[] = [];
  // Values on both sides of zero are read from there, and others from the bottom.
  const isAround = d0 < 0 && d1 > 0;
  const baseline = isAround ? sy(0) : plotBottom;
  if (isSaid)
    nodes.push(
      <line
        key="base"
        x1={round(plotLeft)}
        x2={round(gridRight)}
        y1={round(baseline) + 0.5}
        y2={round(baseline) + 0.5}
        stroke={token('line')}
        strokeWidth={1}
      />,
    );
  tickLabels.forEach((text, i) => {
    const v = t.ticks[i]!;
    const y = round(sy(v)) + 0.5;
    nodes.push(
      <line
        key={`grid-${i}`}
        x1={round(plotLeft)}
        x2={round(gridRight)}
        y1={y}
        y2={y}
        stroke={v === 0 ? token('line') : token('grid')}
        strokeWidth={1}
      />,
      <Label
        key={`tick-${i}`}
        id={labels.make('axis-y', i)}
        x={plotLeft - 8}
        y={sy(v)}
        size={AXIS}
        align="end"
        valign="middle"
        ink="muted"
      >
        {text}
      </Label>,
    );
  });
  data.cats.forEach((cat, i) => {
    if (i % step !== 0) return;
    nodes.push(
      <Label
        key={`cat-${i}`}
        id={labels.make('axis-x', i)}
        x={xs[i]!}
        y={plotBottom + 8}
        size={CATEGORY}
        align="middle"
        valign="top"
        ink="muted"
      >
        {cat.label}
      </Label>,
    );
  });

  const base = sy(Math.max(d0, Math.min(d1, 0)));
  const showDots = n <= 16;
  const hit = Math.max(6, Math.min(12, (lastX - firstX) / Math.max(1, n - 1) / 2));
  const marks: ReactNode[] = [];
  const washes: ReactNode[] = [];
  // What the chart is about is drawn last, over the rest.
  const inOrder = [...data.series].sort(
    (a, b) => Number(paint(a).isHighlight) - Number(paint(b).isHighlight),
  );
  inOrder.forEach((s) => {
    const runs: [number, number][][] = [];
    let run: [number, number][] = [];
    s.values.forEach((v, i) => {
      if (v == null) {
        if (run.length) runs.push(run);
        run = [];
      } else run.push([xs[i]!, sy(v)]);
    });
    if (run.length) runs.push(run);
    const d = runs
      .map((r) => r.map((p, j) => `${j ? 'L' : 'M'}${round(p[0])} ${round(p[1])}`).join(''))
      .join('');
    if (area) {
      const fill = runs
        .filter((r) => r.length > 1)
        .map(
          (r) =>
            `M${round(r[0]![0])} ${round(base)}${r.map((p) => `L${round(p[0])} ${round(p[1])}`).join('')}L${round(r[r.length - 1]![0])} ${round(base)}Z`,
        )
        .join('');
      if (fill)
        washes.push(
          <path
            key={`area-${s.slot}`}
            data-anchor={ids.make('area', s.name)}
            data-series={s.name}
            d={fill}
            fill={paint(s).colour}
            fillOpacity={0.1}
          />,
        );
    }
    marks.push(
      <path
        key={`line-${s.slot}`}
        data-anchor={ids.make('line', s.name)}
        data-series={s.name}
        d={d}
        fill="none"
        stroke={paint(s).colour}
        strokeWidth={s === main ? 2.5 : 2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />,
    );
  });
  // Points after every line, so each dot's ring sits over the lines it crosses.
  const last = new Map(ends.map((e) => [e.s.slot, e.i]));
  const taken: Area[] = [];
  inOrder.forEach((s) => {
    s.values.forEach((v, i) => {
      if (v == null) return;
      const [x, y] = [xs[i]!, sy(v)];
      taken.push({ x0: x - 6, x1: x + 6, y0: y - 6, y1: y + 6 });
      const next = s.values[i + 1];
      if (next != null) {
        const [dx, dy] = [xs[i + 1]! - x, sy(next) - y];
        const parts = Math.max(12, Math.ceil(Math.abs(dy) / 6));
        for (let part = 1; part < parts; part++) {
          const [px, py] = [x + (dx * part) / parts, y + (dy * part) / parts];
          taken.push({ x0: px - 3, x1: px + 3, y0: py - 3, y1: py + 3 });
        }
      }
      const cat = data.cats[i]!;
      const id = ids.make('point', cat.label, s.name);
      const isPoint = props.highlight?.some((name) => sameName(name, cat.label));
      const visible = showDots || last.get(s.slot) === i || isolated(s.values, i) || isPoint;
      // A point in a part that is marked good or bad has its colour.
      const zone = s === main ? props.zones?.find((z) => z.tone && isIn(z, v)) : undefined;
      marks.push(
        <g key={id} {...markAttrs(cat, s, v, id)}>
          <title>{hoverText(cat.label, s.name, valueText(v, s))}</title>
          <circle
            cx={round(xs[i]!)}
            cy={round(sy(v))}
            r={round(hit)}
            fill="none"
            pointerEvents="all"
          />
          {visible ? (
            <circle
              cx={round(xs[i]!)}
              cy={round(sy(v))}
              r={isPoint ? 6 : s === main ? 5 : 4}
              fill={zone ? toneOf(zone, 'accent') : paint(s).colour}
              stroke={token('page')}
              strokeWidth={2}
            />
          ) : null}
        </g>,
      );
    });
  });

  // The names beside the ends of the lines, with the last values where the points do not say them.
  const words: ReactNode[] = [];
  const beside = ends.map((e): EndName => {
    const lines = names.get(e.s) ?? [];
    const y = sy(e.v);
    const half = Math.max(lineHeight(VALUE), lines.length * lineHeight(LEGEND)) / 2;
    return { s: e.s, value: isSaid ? '' : e.text, lines, at: y, y, half };
  });
  const apart = isNamed ? placeEnds(beside) : [];
  if (!apart) return <Trend {...own} hasLegend />;
  for (const e of apart) {
    const x = lastX + 9;
    const isStrong = paint(e.s).isHighlight || !props.highlight?.length || !main;
    // The name of the line that counts has its colour, so that nobody has to match the two.
    const ink = isStrong ? (e.s === main ? 'accent' : 'ink') : 'muted';
    taken.push({ x0: x, x1: box.x1, y0: e.y - e.half, y1: e.y + e.half, isText: true });
    if (e.value)
      words.push(
        <Label
          key={`end-${e.s.slot}`}
          id={labels.make('value', 'end', e.s.name)}
          x={x}
          y={e.y}
          size={VALUE}
          weight={600}
          valign="middle"
          ink={ink}
        >
          {e.value}
        </Label>,
      );
    words.push(
      <g key={`name-${e.s.slot}`} data-legend={e.s.name}>
        <Label
          id={items[data.series.indexOf(e.s)]!.id}
          x={x + (endW ? endW + 6 : 0)}
          y={e.y}
          size={LEGEND}
          weight={600}
          valign="middle"
          ink={ink}
        >
          {e.lines.join('\n')}
        </Label>
      </g>,
    );
  }
  if (!isNamed && !isSaid) {
    const kept: number[] = [];
    for (const e of [...ends].sort((a, b) => sy(a.v) - sy(b.v))) {
      const y = sy(e.v);
      if (kept.some((k) => Math.abs(k - y) < lineHeight(VALUE))) continue;
      kept.push(y);
      words.push(
        <Label
          key={`end-${e.s.slot}`}
          id={labels.make('value', 'end', e.s.name)}
          x={xs[e.i]! + 9}
          y={y}
          size={VALUE}
          weight={600}
          valign="middle"
        >
          {e.text}
        </Label>,
      );
    }
  }
  // A zone of values has a line at its edge, unless the chart draws one there already.
  const drawn = lineValues(props);
  const edges = (props.zones ?? []).flatMap((zone) =>
    [zone.above, zone.below]
      .filter((v) => v !== undefined && !drawn.includes(v))
      .map((v) => ({ y: sy(v!), colour: toneOf(zone, 'ink-faint') })),
  );
  const levels: Area[] = [
    ...drawn.map(sy),
    ...edges.map((e) => e.y),
    ...(isAround ? [baseline] : []),
  ].map((y) => ({
    x0: plotLeft,
    x1: gridRight,
    y0: y - 1,
    y1: y + 1,
  }));
  if (isSaid) {
    const lh = lineHeight(VALUE);
    for (const s of [...inOrder].reverse())
      for (const [i, v] of s.values.entries()) {
        if (v == null) continue;
        const text = valueText(v, s);
        const weight = s === main || !main ? 600 : 400;
        const half = measureText(text, VALUE, weight) / 2;
        const y = sy(v);
        // Away from the other line, and otherwise above.
        const other = data.series.find((o) => o !== s)?.values[i];
        const isBelow = other != null && other > v;
        const places = (isBelow ? [false, true] : [true, false])
          .flatMap((isAbove) =>
            [0, 6, -6, 12, -12].map((dx) => {
              const x = xs[i]! + dx;
              const y0 = isAbove ? y - 7 - lh : y + 7;
              return { x0: x - half, x1: x + half, y0, y1: y0 + lh, isText: true };
            }),
          )
          .filter(
            (p) =>
              p.y0 >= top - 1 &&
              p.y1 <= plotBottom + 1 &&
              p.x0 >= box.x0 - 2 &&
              p.x1 <= box.x1 + 2 &&
              !taken.some((a) => overlaps(a, p)),
          );
        // Off the lines to compare with, too, where there is such a place.
        const place = places.find((p) => !levels.some((a) => overlaps(a, p))) ?? places[0];
        if (!place) return <Trend {...own} hasScale />;
        taken.push(place);
        words.push(
          <Label
            key={`value-${s.slot}-${i}`}
            id={labels.make('value', data.cats[i]!.label, s.name)}
            x={(place.x0 + place.x1) / 2}
            y={place.y0}
            size={VALUE}
            weight={weight}
            align="middle"
            valign="top"
            ink={weight === 600 ? 'ink' : 'muted'}
          >
            {text}
          </Label>,
        );
      }
  }

  const lines = nameLines(props, data.series[0]!, sy, [plotLeft, gridRight], top, taken, 0);
  for (const l of lines) if (l.at) taken.push({ ...l.at, isText: true });
  // The words in a gap between two lines come first, since they fit nowhere else.
  const plot = { x0: plotLeft, x1: gridRight, y0: top, y1: plotBottom };
  const gaps = (area ? [] : gapZones(props, data, xs, sy, taken)).map((gap) => {
    const text = truncate(gap.zone.text, plot.x1 - plot.x0 - 16, NOTE, 600);
    const at = gap.at ?? (text ? placeZoneName(text, plot, true, taken) : null);
    if (at) taken.push(at);
    return { ...gap, text, at };
  });
  // Notes stand beside their point when the chart is about one line, and otherwise under the axis.
  const near: PointNote[] = [];
  const under: ChartNote[] = [];
  const bounds = { x0: plotLeft, x1: box.x1, y0: top, y1: plotBottom - 3 };
  for (const span of spansOf(props.notes, data)) {
    const v = main?.values[span.first];
    const found =
      span.first === span.last && v != null
        ? noteAtPoint(span, xs[span.first]!, sy(v), bounds, [...taken, ...levels])
        : null;
    if (found) {
      near.push(found);
      taken.push(found.area, {
        x0: found.tie.x - 2,
        x1: found.tie.x + 2,
        y0: found.tie.y0,
        y1: found.tie.y1,
      });
    } else
      for (let i = span.first; i <= span.last; i++)
        under.push({ at: data.cats[i]!.label, text: span.text });
  }
  const notes = placeNotes(under, data, xs, box);

  let isCovering = false;
  const zoneNames = (props.zones ?? []).filter(isOfValues).flatMap((zone, i) => {
    const text = truncate(
      zoneText(zone, props, data.series[0]!),
      gridRight - plotLeft - 16,
      NOTE,
      600,
    );
    const [a, b] = [sy(Math.min(d1, zone.below ?? d1)), sy(Math.max(d0, zone.above ?? d0))];
    const isLowest = zone.above === undefined;
    const shade = { x0: plotLeft, x1: gridRight, y0: a, y1: isLowest ? plotBottom : b };
    const at = placeZoneName(text, shade, isLowest, taken);
    isCovering ||= taken.some((a) => a.isText && overlaps(a, at));
    taken.push(at);
    return (
      <Label
        key={`zone-name-${i}`}
        id={labels.make('zone', zone.text)}
        x={at.x0}
        y={at.y0}
        size={NOTE}
        weight={600}
        valign="top"
        halo
      >
        {text}
      </Label>
    );
  });

  // The values beside the points give way to the name of a thin zone.
  if (isCovering && isSaid) return <Trend {...own} hasScale />;

  return (
    <ChartFrame
      props={props}
      height={plotHeight + caption + notes.height}
      label={chartLabel(props, data, area ? 'Area chart' : 'Line chart')}
    >
      {head.nodes}
      {drawCategoryZones(zones, zoneTop, plotBottom, labels)}
      {shadeValues(
        props,
        [d0 - (isSaid && !withZero ? (20 * (d1 - d0)) / (lowest - plotTop) : 0), d1],
        sy,
        [plotLeft, gridRight],
      )}
      {edges.map(({ y, colour }, i) => (
        <path
          key={`edge-${i}`}
          d={dashes(true, y, plotLeft, gridRight, taken)}
          {...DASHED}
          stroke={colour}
        />
      ))}
      {nodes}
      {washes}
      {gaps.map(({ zone, d }, i) => (
        <path
          key={`gap-${i}`}
          data-zone={zone.text}
          d={d}
          fill={toneOf(zone, 'accent')}
          fillOpacity={0.12}
        />
      ))}
      {marks}
      {words}
      {gaps.map(({ zone, text, at }, i) =>
        at ? (
          <Label
            key={`gap-name-${i}`}
            id={labels.make('zone', zone.text)}
            x={at.x0}
            y={at.y0}
            size={NOTE}
            weight={600}
            valign="top"
            ink={zone.tone === 'bad' ? 'red' : zone.tone === 'good' ? 'green' : 'accent'}
          >
            {text}
          </Label>
        ) : null,
      )}
      {drawLines(
        lines,
        [plotLeft, gridRight],
        taken.filter((a) => !lines.some((l) => l.at?.y0 === a.y0)),
        labels,
      )}
      {near.map(({ key, lines: said, area: at, align, tie }) => (
        <g key={`near-${key}`} data-note={key}>
          {tie.y1 - tie.y0 > 3 ? (
            <path
              d={`M${round(tie.x)} ${round(tie.y0)}V${round(tie.y1)}`}
              fill="none"
              stroke={token('line-strong')}
              strokeWidth={1}
            />
          ) : null}
          <Label
            id={labels.make('note', key)}
            x={align === 'middle' ? (at.x0 + at.x1) / 2 : align === 'start' ? at.x0 : at.x1}
            y={at.y0}
            size={NOTE}
            align={align}
            valign="top"
            halo
          >
            {said.join('\n')}
          </Label>
        </g>
      ))}
      {zoneNames}
      {drawNotes(notes.placed, plotBottom + 8 + lineHeight(CATEGORY), labels)}
      {caption ? (
        <Label
          id={labels.make('name-x')}
          x={(plotLeft + gridRight) / 2}
          y={plotHeight - PAD + notes.height + 2}
          size={AXIS}
          align="middle"
          valign="top"
          ink="muted"
        >
          {truncate(props.x, gridRight - plotLeft, AXIS)}
        </Label>
      ) : null}
    </ChartFrame>
  );
}

function isolated(values: (number | null)[], i: number): boolean {
  return (i === 0 || values[i - 1] == null) && (i === values.length - 1 || values[i + 1] == null);
}

// ---------------------------------------------------------------------------------------------
// Scatter

/**
 * A dot for each row, where its number in `x` and its number in `y` meet. When `x` holds words and not
 * numbers, each has a place of its own along the axis.
 */
export function ScatterChart(given: ChartProps) {
  const env = useDiagram();
  const rows = given.rows ?? env.rows;
  const data = prepare(given, env.rows);
  const box = useBox(given);
  if (!hasValues(data)) return <Empty props={given} message={NO_VALUES} />;
  const props = namedAsLines(given, data.series[0]!);
  const across = rows.map((r) => {
    const v = r[props.x];
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  });
  const isNumeric =
    across.some((v) => v != null) &&
    rows.every((r) => r[props.x] == null || r[props.x] === '' || typeof r[props.x] === 'number');
  const ids = new IdMaker(props.id);
  const labels = new IdMaker(props.id);
  const head = header(box, props, legendItems(data, labels, props.highlight), 'square');
  const plotHeight = props.height ?? defaultHeight(box.width);
  const paint = painter(data, props.highlight);
  const n = data.cats.length;
  // The names of both axes: without them, nobody can tell what a dot means.
  const caption = lineHeight(AXIS) + 4;
  const single = data.series.length === 1 ? data.series[0]!.name : null;
  // A row for the name of each zone of categories, above everything else.
  const named = rangesOf(props, data).length;
  const zoneTop = head.bottom + (single && props.title ? caption : 0);
  const plotTop = zoneTop + 12 + (named ? named * lineHeight(NOTE) + 4 : 0);
  const plotBottom = plotHeight - PAD - lineHeight(CATEGORY) - 8 - caption;
  /** From zero unless that would press the dots together. */
  const span = (lo: number, hi: number, count: number) =>
    lo >= 0 && lo <= hi / 3 ? niceTicks(0, hi, count) : niceTicks(lo, hi, count);
  const t = span(...withLines(extent(data.series), props), tickCount(plotBottom - plotTop));
  const tickLabels = tickTexts(t, data.series[0]!.format);
  const axisW = Math.max(...tickLabels.map((s) => measureText(s, AXIS))) + 8;
  const plotLeft = box.x0 + axisW;
  const plotRight = box.x1 - 12;
  const sy = linear(t.lo, t.hi, plotBottom, plotTop);

  let places: (number | null)[];
  let marks: { x: number; text: string }[];
  if (isNumeric) {
    const known = across.filter((v) => v != null);
    const tx = span(Math.min(...known), Math.max(...known), 6);
    const texts = tickTexts(tx, props.formats?.[props.x] ?? {});
    const sx = linear(tx.lo, tx.hi, plotLeft + 8, plotRight - measureText(texts.at(-1)!, AXIS) / 2);
    places = across.map((v) => (v == null ? null : sx(v)));
    marks = tx.ticks.map((v, i) => ({ x: sx(v), text: texts[i]! }));
  } else {
    const band = (plotRight - plotLeft) / n;
    places = data.cats.map((_, i) => plotLeft + (i + 0.5) * band);
    marks = data.cats.map((c, i) => ({ x: places[i]!, text: c.label }));
  }
  const notes = placeNotes(props.notes, data, places, box, !isNumeric);
  const height = plotHeight + notes.height;
  const taken: Area[] = [];
  const nodes: ReactNode[] = [];
  t.ticks.forEach((v, i) => {
    const y = round(sy(v)) + 0.5;
    nodes.push(
      <line
        key={`grid-${i}`}
        x1={round(plotLeft)}
        x2={round(plotRight)}
        y1={y}
        y2={y}
        stroke={i === 0 ? token('line') : token('grid')}
        strokeWidth={1}
      />,
      <Label
        key={`tick-${i}`}
        id={labels.make('axis-y', i)}
        x={plotLeft - 8}
        y={sy(v)}
        size={AXIS}
        align="end"
        valign="middle"
        ink="muted"
      >
        {tickLabels[i]}
      </Label>,
    );
  });
  let filled = -Infinity;
  marks.forEach((m, i) => {
    const half = measureText(m.text, CATEGORY) / 2;
    if (m.x - half < filled + 10) return;
    filled = m.x + half;
    nodes.push(
      <Label
        key={`cat-${i}`}
        id={labels.make('axis-x', i)}
        x={m.x}
        y={plotBottom + 8}
        size={CATEGORY}
        align="middle"
        valign="top"
        ink="muted"
      >
        {m.text}
      </Label>,
    );
  });
  nodes.push(
    <Label
      key="name-x"
      id={labels.make('name-x')}
      x={(plotLeft + plotRight) / 2}
      y={plotBottom + 8 + lineHeight(CATEGORY) + 2}
      size={AXIS}
      align="middle"
      valign="top"
      ink="muted"
    >
      {truncate(props.x, plotRight - plotLeft, AXIS)}
    </Label>,
  );
  if (single && props.title)
    nodes.push(
      <Label
        key="name-y"
        id={labels.make('name-y')}
        x={box.x0}
        y={head.bottom}
        size={AXIS}
        valign="top"
        ink="muted"
      >
        {truncate(single, box.x1 - box.x0, AXIS)}
      </Label>,
    );
  data.series.forEach((s) => {
    s.values.forEach((v, i) => {
      const x = places[i];
      if (v == null || x == null) return;
      const cat = data.cats[i]!;
      const { colour, opacity } = paint(s, cat);
      const zone =
        s === mainSeries(data, props.highlight)
          ? props.zones?.find((z) => z.tone && isIn(z, v))
          : undefined;
      taken.push({ x0: x - 6, x1: x + 6, y0: sy(v) - 6, y1: sy(v) + 6 });
      const id = ids.make('point', cat.label, s.name);
      nodes.push(
        <g key={id} {...markAttrs(cat, s, v, id)}>
          <title>{hoverText(cat.label, s.name, valueText(v, s))}</title>
          <circle
            cx={round(x)}
            cy={round(sy(v))}
            r={5}
            fill={zone ? toneOf(zone, 'accent') : colour}
            {...(opacity ? { fillOpacity: opacity } : {})}
            stroke={token('page')}
            strokeWidth={1.5}
          />
        </g>,
      );
    });
  });
  return (
    <ChartFrame props={props} height={height} label={chartLabel(props, data, 'Scatter chart')}>
      {head.nodes}
      {drawCategoryZones(
        categoryZones(props, data, places, [plotLeft, plotRight], !isNumeric).zones,
        zoneTop,
        plotBottom,
        labels,
      )}
      {shadeValues(props, [t.lo, t.hi], sy, [plotLeft, plotRight])}
      {nodes}
      {drawLines(
        nameLines(props, data.series[0]!, sy, [plotLeft, plotRight], plotTop - 12, taken, 0),
        [plotLeft, plotRight],
        taken,
        labels,
      )}
      {drawNotes(notes.placed, plotHeight - PAD, labels)}
    </ChartFrame>
  );
}

// ---------------------------------------------------------------------------------------------
// Pie

export interface Slice {
  label: string;
  value: number;
  /** The rows folded into this slice (one, or several for "Other"). */
  rows: number[];
  /** 1-based colour slot, or 0 for "Other". */
  slot: number;
}

/** Slices in row order, the largest seven kept and the rest folded into "Other" past eight. */
export function pieSlices(cats: Category[], values: (number | null)[]): Slice[] {
  const all = cats
    .map((c, i) => ({ label: c.label, value: values[i] ?? 0, rows: [c.row] }))
    .filter((s) => s.value > 0);
  if (all.length <= MAX_SLICES) return all.map((s, i) => ({ ...s, slot: i + 1 }));
  const keep = new Set(
    [...all]
      .map((s, i) => [s.value, i] as const)
      .sort((a, b) => b[0] - a[0] || a[1] - b[1])
      .slice(0, MAX_SLICES - 1)
      .map(([, i]) => i),
  );
  const kept = all.filter((_, i) => keep.has(i)).map((s, i) => ({ ...s, slot: i + 1 }));
  const rest = all.filter((_, i) => !keep.has(i));
  return [
    ...kept,
    {
      label: 'Other',
      value: rest.reduce((a, s) => a + s.value, 0),
      rows: rest.flatMap((s) => s.rows),
      slot: 0,
    },
  ];
}

/** Share of the whole as printed: whole percents, one decimal under 10%. */
export function shareText(part: number, total: number): string {
  const p = (part / total) * 100;
  return `${p < 10 ? p.toFixed(1) : Math.round(p)}%`;
}

/** The colour of each slice: grey for the rest, and for all but the highlighted ones. */
export function sliceColours(slices: Slice[], highlight: readonly string[] = []): string[] {
  const isNamed = (slice: Slice) => highlight.some((h) => sameName(h, slice.label));
  const isPicky = slices.some(isNamed);
  return slices.map((slice) => {
    if (slice.slot && (!isPicky || isNamed(slice))) return seriesColour(slice.slot);
    return isPicky ? token('line') : token('ink-faint');
  });
}

/** A donut of the first value column, with names, values and shares in a legend beside it. */
export function PieChart(props: ChartProps) {
  const env = useDiagram();
  const data = prepare(props, env.rows);
  const box = useBox(props);
  const s = data.series[0];
  if (!s || !hasValues(data)) return <Empty props={props} message={NO_VALUES} />;
  const slices = pieSlices(data.cats, s.values);
  const colours = sliceColours(slices, props.highlight);
  if (!slices.length)
    return <Empty props={props} message="A pie needs at least one value above zero." />;
  const ids = new IdMaker(props.id);
  const labels = new IdMaker(props.id);
  const head = header(box, props, [], 'square');
  const total = slices.reduce((a, x) => a + x.value, 0);

  const rowH = 26;
  const values = slices.map((x) => valueText(x.value, s));
  const shares = slices.map((x) => shareText(x.value, total));
  const valueW = Math.max(...values.map((v) => measureText(v, LEGEND)));
  // A column of percentages that adds up to 100 already is the share: print it once.
  const isShare = s.format.suffix === '%' && Math.abs(total - 100) < 0.5;
  const shareW = isShare ? 0 : Math.max(...shares.map((v) => measureText(v, LEGEND)));
  const nameW = Math.max(...slices.map((x) => measureText(x.label, LEGEND)));
  const inner = box.x1 - box.x0;
  const legendNeed = 18 + nameW + 24 + valueW + (isShare ? 0 : 16 + shareW);
  const D = Math.round(
    Math.max(120, Math.min(220, inner * 0.36, inner - Math.min(legendNeed, inner * 0.55) - 40)),
  );
  const R = D / 2;
  const r = R * 0.6;
  const legendH = slices.length * rowH;
  const blockTop = head.bottom + 10;
  const blockH = Math.max(D, legendH);
  const cx = box.x0 + R + 4;
  const cy = blockTop + blockH / 2;
  const lx = cx + R + 40;
  const legendW = Math.min(legendNeed, box.x1 - lx);
  const shareX = lx + legendW;
  const valueX = isShare ? shareX : shareX - shareW - 16;
  const nameMax = valueX - valueW - 24 - (lx + 18);
  const height = blockTop + blockH + PAD + 6;

  const nodes: ReactNode[] = [];
  let a0 = -Math.PI / 2;
  slices.forEach((sl, i) => {
    const a1 = a0 + (sl.value / total) * Math.PI * 2;
    const colour = colours[i]!;
    const id = ids.make('slice', sl.label);
    const text = values[i]!;
    nodes.push(
      <g
        key={id}
        data-anchor={id}
        data-row={sl.rows.join(',')}
        data-x={sl.label}
        data-series={s.name}
        data-value={String(sl.value)}
        data-share={shares[i]}
      >
        <title>{`${hoverText(sl.label, s.name, text)} (${shares[i]})`}</title>
        <path
          d={arcPath(cx, cy, R, r, a0, a1)}
          fill={colour}
          stroke={slices.length > 1 ? token('page') : 'none'}
          strokeWidth={2}
          strokeLinejoin="round"
        />
      </g>,
    );
    const ly = blockTop + (blockH - legendH) / 2 + i * rowH + rowH / 2;
    nodes.push(
      <g key={`legend-${i}`} data-legend={sl.label}>
        <rect x={round(lx)} y={round(ly - 5)} width={10} height={10} rx={2} fill={colour} />
        <Label
          id={labels.make('legend', sl.label)}
          x={lx + 18}
          y={ly}
          size={LEGEND}
          valign="middle"
        >
          {truncate(sl.label, Math.max(40, nameMax), LEGEND)}
        </Label>
        <Label
          id={labels.make('legend-value', sl.label)}
          x={valueX}
          y={ly}
          size={LEGEND}
          align="end"
          valign="middle"
        >
          {text}
        </Label>
        {isShare ? null : (
          <Label
            id={labels.make('legend-share', sl.label)}
            x={shareX}
            y={ly}
            size={LEGEND}
            align="end"
            valign="middle"
            ink="muted"
          >
            {shares[i]}
          </Label>
        )}
      </g>,
    );
    a0 = a1;
  });
  const totalText = valueText(total, s);
  if (!isShare && measureText(totalText, 16, 600) <= r * 1.6) {
    nodes.push(
      <Label
        key="total"
        id={scoped(props.id, 'total')}
        x={cx}
        y={cy - 1}
        size={16}
        weight={600}
        align="middle"
        valign="bottom"
      >
        {totalText}
      </Label>,
      <Label
        key="total-label"
        id={scoped(props.id, 'total-label')}
        x={cx}
        y={cy + 3}
        size={AXIS}
        align="middle"
        valign="top"
        ink="muted"
      >
        Total
      </Label>,
    );
  }
  return (
    <ChartFrame props={props} height={height} label={props.title ?? `${s.name} by ${props.x}`}>
      {head.nodes}
      {nodes}
    </ChartFrame>
  );
}

function arcPath(cx: number, cy: number, R: number, r: number, a0: number, a1: number): string {
  const p = (rad: number, a: number) =>
    `${round(cx + rad * Math.cos(a))} ${round(cy + rad * Math.sin(a))}`;
  if (a1 - a0 >= Math.PI * 2 - 1e-6) {
    const m = a0 + Math.PI;
    return `M${p(R, a0)}A${R} ${R} 0 1 1 ${p(R, m)}A${R} ${R} 0 1 1 ${p(R, a0)}ZM${p(r, a0)}A${r} ${r} 0 1 0 ${p(r, m)}A${r} ${r} 0 1 0 ${p(r, a0)}Z`;
  }
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${p(R, a0)}A${round(R)} ${round(R)} 0 ${large} 1 ${p(R, a1)}L${p(r, a1)}A${round(r)} ${round(r)} 0 ${large} 0 ${p(r, a0)}Z`;
}
