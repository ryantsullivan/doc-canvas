/**
 * Charts from rows for a `:::chart` block: pick the columns, draw the chart with the kit's chart
 * components and render it to SVG like any diagram.
 */
import { createElement, type ComponentType } from 'react';
import { parseCell, readCsv, type ColumnFormat } from './csv.js';
import type { Row } from './kit/context.js';
import {
  AreaChart,
  BarChart,
  LineChart,
  PieChart,
  ScatterChart,
  StackedBarChart,
  areBarsAcross,
  categoryText,
  lineName,
  painter,
  pieSlices,
  prepare,
  sameName,
  sliceColours,
  type ChartLine,
  type ChartNote,
  type ChartProps,
  type ChartZone,
} from './kit/charts.js';
import { Frame, Label } from './kit/shapes.js';
import { renderToSvg, type Rendered } from './render.js';
import type { DiagramProps } from './runtime.js';
import type { SvgIssue } from './svg-check.js';
import { resolveTokens, type Theme, type TokenValues } from './tokens.js';

export { parseRecords, readCsv } from './csv.js';

export const CHART_KINDS = ['bar', 'stacked-bar', 'line', 'area', 'scatter', 'pie'] as const;
export type ChartKind = (typeof CHART_KINDS)[number];

export interface ChartOptions {
  kind: ChartKind;
  /** The category column. Defaults to the first column of text. */
  x?: string;
  /** The value column or columns. Defaults to every numeric column but `x`. */
  y?: string | string[];
  title?: string;
  /** A quieter line under the title. */
  subtitle?: string;
  /** The categories or value columns that keep their colour, while the rest turns grey. */
  highlight?: string[];
  /** Words about a category, by its name. */
  notes?: ChartNote[];
  /** Values to compare with, drawn as dashed lines. */
  lines?: ChartLine[];
  /** Parts to shade: values or categories. */
  zones?: ChartZone[];
  width?: number;
  height?: number;
  /** Leave colours as CSS variables (the default), or resolve them for a standalone file. */
  tokens?: Theme | Partial<TokenValues>;
  /** How each column is written, from `readCsv`, so labels keep "$" and "%". */
  formats?: Record<string, Partial<ColumnFormat>>;
  /** Bars only: force columns or bars across instead of choosing from the labels. */
  orientation?: 'auto' | 'vertical' | 'horizontal';
}

export interface ChartIssue {
  /** `mark` is for something that is left out of a chart which is right without it. */
  code: 'data' | 'csv' | 'column' | 'numeric' | 'kind' | 'mark' | SvgIssue['code'];
  message: string;
}

export interface ChartResult extends Omit<Rendered, 'issues'> {
  issues: ChartIssue[];
  kind: ChartKind;
  /** The columns drawn, after defaults. */
  x: string;
  y: string[];
  rows: Row[];
  formats: Record<string, ColumnFormat>;
}

const COMPONENTS: Record<ChartKind, ComponentType<ChartProps>> = {
  bar: BarChart,
  'stacked-bar': StackedBarChart,
  line: LineChart,
  area: AreaChart,
  scatter: ScatterChart,
  pie: PieChart,
};

/** The columns of a set of rows, in the order they first appear. */
export function columnsOf(rows: Row[]): string[] {
  const out = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) out.add(k);
  return [...out];
}

/** A column holds numbers when it has at least one and nothing but numbers or blanks. */
export function isNumericColumn(rows: Row[], col: string): boolean {
  let any = false;
  for (const r of rows) {
    const v = r[col];
    if (v == null || v === '') continue;
    if (typeof v !== 'number') return false;
    any = true;
  }
  return any;
}

export interface Columns {
  x: string;
  y: string[];
  issues: ChartIssue[];
}

/** Settle the columns to draw: check the ones named, and choose the rest. */
export function resolveColumns(
  rows: Row[],
  x: string | undefined,
  y: string | string[] | undefined,
  kind: ChartKind = 'bar',
): Columns {
  const issues: ChartIssue[] = [];
  const columns = columnsOf(rows);
  const find = (name: string) =>
    columns.find((c) => c === name) ??
    columns.find((c) => c.trim().toLowerCase() === name.trim().toLowerCase());
  const list = columns.length ? `The columns are ${quoteList(columns)}.` : '';
  const named = Array.isArray(y) ? y.map((s) => s.trim()).filter(Boolean) : namesIn(y, find);
  let xs = x?.trim() ? find(x) : undefined;
  if (x?.trim() && !xs) {
    issues.push({
      code: 'column',
      message: `There is no column called "${x.trim()}" to use for x. ${list}`.trim(),
    });
  }
  // A scatter chart compares two columns of numbers, so words are its last choice.
  if (!xs && kind === 'scatter') {
    const taken = new Set(named);
    const numeric = columns.filter((c) => isNumericColumn(rows, c));
    if (numeric.length > 1) xs = numeric.find((c) => !taken.has(c));
  }
  xs ??= columns.find((c) => !isNumericColumn(rows, c)) ?? columns[0] ?? '';
  let ys: string[] = [];
  if (named.length) {
    for (const name of named) {
      const col = find(name);
      if (!col) {
        issues.push({
          code: 'column',
          message: `There is no column called "${name}" to use for y. ${list}`.trim(),
        });
      } else if (!isNumericColumn(rows, col) && !rows.some((r) => typeof r[col] === 'number')) {
        issues.push({
          code: 'numeric',
          message: `The column "${col}" holds no numbers, so it cannot be plotted.`,
        });
      } else ys.push(col);
    }
  } else {
    ys = columns.filter((c) => c !== xs && isNumericColumn(rows, c));
    if (rows.length && !ys.length) {
      issues.push({
        code: 'numeric',
        message: `None of the columns holds numbers, so there is nothing to plot. ${list}`.trim(),
      });
    }
  }
  if (kind === 'pie' && ys.length > 1) ys = ys.slice(0, 1);
  return { x: xs, y: ys, issues };
}

/** The names in a list with commas between them. A column that has a comma in its own name is one name. */
export function namesIn(list: string | undefined, find: (name: string) => unknown): string[] {
  const parts = (list ?? '').split(',');
  const names: string[] = [];
  for (let from = 0; from < parts.length;) {
    let to = parts.length;
    while (to > from + 1 && !find(parts.slice(from, to).join(','))) to--;
    names.push(parts.slice(from, to).join(',').trim());
    from = to;
  }
  return names.filter(Boolean);
}

function quoteList(cols: string[]): string {
  const q = cols.map((c) => `"${c}"`);
  return q.length <= 1 ? q.join('') : `${q.slice(0, -1).join(', ')} and ${q[q.length - 1]}`;
}

/** Draw rows as a chart and render it to SVG. Missing x or y columns are chosen from the rows. */
export function chartToSvg(rows: Row[], opts: ChartOptions): Rendered {
  const { issues, ok, svg, width, height, labels, anchors } = drawChart(rows, opts, {});
  return { ok, svg, width, height, labels, anchors, issues: issues.map(asSvgIssue), notes: [] };
}

function asSvgIssue(i: ChartIssue): SvgIssue {
  const svgCodes: string[] = [
    'render',
    'root',
    'width',
    'element',
    'colour',
    'network',
    'handler',
    'duplicate-id',
  ];
  return svgCodes.includes(i.code) ? (i as SvgIssue) : { code: 'render', message: i.message };
}

function drawChart(
  rows: Row[],
  opts: ChartOptions,
  formats: Record<string, ColumnFormat>,
  noRows = 'The chart has no rows to plot.',
): ChartResult {
  const issues: ChartIssue[] = [];
  if (!rows.length) issues.push({ code: 'data', message: noRows });
  let kind = opts.kind;
  if (!CHART_KINDS.includes(kind)) {
    issues.push({
      code: 'kind',
      message: `"${String(kind)}" is not a chart type; use bar, stacked-bar, line, area, scatter or pie.`,
    });
    kind = 'bar';
  }
  const cols = resolveColumns(rows, opts.x, opts.y, kind);
  if (rows.length) issues.push(...cols.issues);
  const width = opts.width ?? 720;
  const allFormats = { ...formats, ...opts.formats };
  let component: ComponentType<DiagramProps>;
  if (issues.length && (!rows.length || !cols.y.length)) {
    const message = issues[0]!.message;
    component = () => createElement(Placeholder, { title: opts.title, message, width });
  } else {
    issues.push(...markIssues(rows, cols, kind, opts));
    const Chart = COMPONENTS[kind];
    const props: ChartProps & { orientation?: ChartOptions['orientation'] } = {
      x: cols.x,
      y: cols.y,
      formats: allFormats,
      ...(opts.title ? { title: opts.title } : {}),
      ...(opts.subtitle ? { subtitle: opts.subtitle } : {}),
      ...(opts.highlight?.length ? { highlight: opts.highlight } : {}),
      ...(opts.notes?.length ? { notes: opts.notes } : {}),
      ...(opts.lines?.length ? { lines: opts.lines } : {}),
      ...(opts.zones?.length ? { zones: opts.zones } : {}),
      ...(opts.height ? { height: opts.height } : {}),
      ...(opts.orientation ? { orientation: opts.orientation } : {}),
    };
    component = () => createElement(Chart, props);
  }
  const rendered = renderToSvg(component, {
    width,
    rows,
    ...(opts.tokens ? { tokens: opts.tokens } : {}),
  });
  const all = [...issues, ...rendered.issues];
  return {
    ...rendered,
    ok: all.every((issue) => issue.code === 'mark'),
    issues: all,
    kind,
    x: cols.x,
    y: cols.y,
    rows,
    formats,
  };
}

/** What is to be pointed out in a chart, and is not in it. */
function markIssues(
  rows: Row[],
  { x, y }: Columns,
  kind: ChartKind,
  { highlight = [], notes = [], lines = [], zones = [] }: ChartOptions,
): ChartIssue[] {
  const issues: ChartIssue[] = [];
  const add = (message: string) => issues.push({ code: 'mark', message });
  const hasCategory = (name: string) => rows.some((r) => sameName(categoryText(r[x]), name));
  for (const name of highlight)
    if (!hasCategory(name) && !y.some((col) => sameName(col, name)))
      add(`There is nothing called "${name}" in the chart to highlight.`);
  if (kind === 'pie' && (notes.length || lines.length || zones.length))
    add('A pie has no place for notes, lines or shaded parts, so they are left out.');
  else {
    for (const note of notes)
      if (!hasCategory(note.at)) add(`There is no "${note.at}" in the column "${x}" for a note.`);
    if (kind !== 'line' && zones.some((zone) => zone.between))
      add('Only a line chart shades the gap between two columns, so it is left out.');
    else
      for (const { between } of zones) {
        if (!between) continue;
        const [a, b] = between.map((name) => y.find((col) => sameName(col, name)) ?? name) as [
          string,
          string,
        ];
        const hasBoth = (r: Row | undefined) =>
          typeof r?.[a] === 'number' && typeof r[b] === 'number';
        if (!rows.some((r, i) => hasBoth(r) && hasBoth(rows[i + 1])))
          add(
            `"${a}" and "${b}" never have values in two rows after each other, so there is no gap to shade.`,
          );
      }
    for (const name of zones.flatMap((zone) => [zone.first, zone.last]))
      if (name !== undefined && !hasCategory(name))
        add(`There is no "${name}" in the column "${x}" to shade.`);
  }
  return issues;
}

/** The parts of an attribute that holds several, as in `highlight="June | July"`. */
function partsOf(text: string | undefined): string[] {
  return (text ?? '')
    .split('|')
    .map((part) => part.trim())
    .filter(Boolean);
}

/** `June: Tested | July: Changed` as notes. A category can have a colon in it too. */
function readNotes(text: string | undefined, categories: string[]): ChartNote[] {
  return partsOf(text).map((part) => {
    const colons = [...part.matchAll(/:/g)].map((m) => m.index);
    const known = colons.filter((i) => categories.some((c) => sameName(c, part.slice(0, i))));
    const at = known.at(-1) ?? colons[0] ?? part.length;
    return { at: part.slice(0, at).trim(), text: part.slice(at + 1).trim() };
  });
}

/** `20%: Target | 12: Last year` as lines, and what is wrong with those that have no number. */
function readLines(text: string | undefined): { lines: ChartLine[]; issues: ChartIssue[] } {
  const lines: ChartLine[] = [];
  const issues: ChartIssue[] = [];
  for (const part of partsOf(text)) {
    const at = part.indexOf(':') < 0 ? part.length : part.indexOf(':');
    const { value } = parseCell(part.slice(0, at));
    if (typeof value === 'number') lines.push({ value, label: part.slice(at + 1).trim() });
    else
      issues.push({
        code: 'mark',
        message: `A line starts with its number, as in "20: Target"; "${part}" does not.`,
      });
  }
  return { lines, issues };
}

/**
 * What a zone is about: `below 60`, `above 80`, `40 to 60`, `Jun to Aug`, `Jun`, or the gap between two
 * columns as in `Harbor to Hill Street`, after `bad` or `good` when it has a tone. Categories come first, for a
 * chart whose categories are numbers too.
 */
function readRange(
  words: string,
  categories: string[],
  values: number[],
  columns: string[],
): Omit<ChartZone, 'text'> | undefined {
  const isColumn = (name: string) => columns.some((c) => sameName(c, name));
  const isCategory = (name: string) => categories.some((c) => sameName(c, name));
  const number = (text: string) => {
    const { value } = parseCell(text);
    return typeof value === 'number' ? value : undefined;
  };
  // Columns can have numbers as names, such as the percentiles 10 and 50. Values between the two come first.
  const isBand = (from: string, to: string) => {
    const [a, b] = [number(from), number(to)];
    if (a === undefined || b === undefined) return false;
    return values.some((v) => v >= Math.min(a, b) && v <= Math.max(a, b));
  };
  const said = words.trim();
  if (isCategory(said)) return { first: said, last: said };
  const pairs = [...said.matchAll(/\s+to\s+/gi)].map((m) => [
    said.slice(0, m.index).trim(),
    said.slice(m.index + m[0].length).trim(),
  ]) as [string, string][];
  for (const [first, last] of pairs)
    if (isCategory(first) && isCategory(last)) return { first, last };
  for (const [a, b] of pairs)
    if (isColumn(a) && isColumn(b) && !sameName(a, b) && !isBand(a, b)) return { between: [a, b] };
  const toned = /^(bad|good)\s+(.+)$/i.exec(said);
  if (toned) {
    const range = readRange(toned[2]!, categories, values, columns);
    return range && { tone: toned[1]!.toLowerCase() as 'bad' | 'good', ...range };
  }
  const side = /^(below|under|above|over)\s+(.+)$/i.exec(said);
  if (side) {
    const value = number(side[2]!);
    const isBelow = /^(below|under)$/i.test(side[1]!);
    return value === undefined ? undefined : isBelow ? { below: value } : { above: value };
  }
  for (const [from, to] of pairs) {
    const [a, b] = [number(from), number(to)];
    if (a === undefined || b === undefined || a === b) continue;
    const range = { above: Math.min(a, b), below: Math.max(a, b) };
    // With one end among the categories, the other can be a missing one, such as a year.
    const isOfValues = values.some((v) => v >= range.above && v <= range.below);
    if (isOfValues || !(isCategory(from) || isCategory(to))) return range;
  }
  return undefined;
}

/** `bad below 60: Too cold | Jun to Aug: Trial` as zones, and what is wrong with those that name no part. */
function readZones(
  text: string | undefined,
  categories: string[],
  values: number[],
  columns: string[],
): { zones: ChartZone[]; issues: ChartIssue[] } {
  const zones: ChartZone[] = [];
  const issues: ChartIssue[] = [];
  for (const part of partsOf(text)) {
    // The words come after a colon, and a category can have one in it too.
    const ends = [...[...part.matchAll(/:/g)].map((m) => m.index), part.length];
    const end = ends.find((at) => readRange(part.slice(0, at), categories, values, columns));
    if (end === undefined)
      issues.push({
        code: 'mark',
        message: `A shaded part starts with values or categories that the chart has, as in "below 60: Too cold" or "June to August: Trial", or names two lines to shade the gap between them; "${part}" does not.`,
      });
    else
      zones.push({
        ...readRange(part.slice(0, end), categories, values, columns)!,
        text: part.slice(end + 1).trim(),
      });
  }
  return { zones, issues };
}

/** A quiet frame that says why the chart could not be drawn. */
function Placeholder({
  title,
  message,
  width,
}: {
  title?: string | undefined;
  message: string;
  width: number;
}) {
  const top = title ? 40 : 16;
  return createElement(
    Frame,
    { height: top + 56, title: title ?? message },
    title
      ? createElement(
          Label,
          { id: 'title', x: 12, y: 12, size: 15, weight: 600, valign: 'top' },
          title,
        )
      : null,
    createElement(
      Label,
      {
        id: 'empty',
        x: width / 2,
        y: top + 20,
        width: width - 48,
        align: 'middle',
        valign: 'top',
        ink: 'muted',
      },
      message,
    ),
  );
}

export interface ChartBlock {
  /** One of `CHART_KINDS`. */
  kind?: string;
  /** Inline CSV, from the fenced csv block inside the chart. */
  data?: string;
  x?: string;
  /** One column, or several separated by commas. */
  y?: string;
  title?: string;
  subtitle?: string;
  /** Categories or value columns, with `|` between them. */
  highlight?: string;
  /** `<category>: <words>`, with `|` between them. */
  notes?: string;
  /** `<number>: <name>`, with `|` between them. */
  lines?: string;
  /** `<values or categories>: <words>`, with `|` between them. */
  zones?: string;
  /** The CSV file's path, for messages. */
  src?: string;
}

export interface ChartBlockOptions {
  width?: number;
  tokens?: Theme | Partial<TokenValues>;
}

/** The rows of a block, how it says that they are drawn, and what is wrong with it. */
function readBlock(block: ChartBlock, csvText: string | undefined) {
  const kind = (block.kind?.trim() || 'bar').toLowerCase() as ChartKind;
  const text = csvText ?? block.data ?? '';
  const table = readCsv(text);
  const pre: ChartIssue[] = [];
  if (!text.trim()) {
    pre.push({
      code: 'data',
      message: block.src
        ? `The file ${block.src} is empty, so there is nothing to plot.`
        : 'The chart has no data yet. Point src at a CSV file, or add rows in a csv block inside it.',
    });
  } else if (!table.rows.length) {
    pre.push({
      code: 'csv',
      message: 'The CSV has a header line but no rows under it.',
    });
  }
  const { x, y } = resolveColumns(table.rows, block.x, block.y, kind);
  const categories = table.rows.map((r) => categoryText(r[x]));
  const values = table.rows.flatMap((row) =>
    y.map((col) => row[col]).filter((v) => typeof v === 'number'),
  );
  const { lines, issues: unread } = readLines(block.lines);
  const { zones, issues: unshaded } = readZones(block.zones, categories, values, y);
  const options: ChartOptions = {
    kind,
    ...(block.x ? { x: block.x } : {}),
    ...(block.y ? { y: block.y } : {}),
    ...(block.title ? { title: block.title } : {}),
    ...(block.subtitle ? { subtitle: block.subtitle } : {}),
    highlight: partsOf(block.highlight),
    notes: readNotes(block.notes, categories),
    lines,
    zones,
  };
  return { table, options, pre, unread: [...unread, ...unshaded] };
}

/**
 * Draw a `:::chart` block: from the file's CSV text when given (the block's `src`), else from its
 * inline CSV. Returns the SVG and plain-language issues for anything missing.
 */
export function chartFromBlock(
  block: ChartBlock,
  csvText?: string,
  opts: ChartBlockOptions = {},
): ChartResult {
  const { table, options, pre, unread } = readBlock(block, csvText);
  const drawn = drawChart(
    table.rows,
    {
      ...options,
      ...(opts.width ? { width: opts.width } : {}),
      ...(opts.tokens ? { tokens: opts.tokens } : {}),
    },
    table.formats,
    pre[0]?.message,
  );
  const result = { ...drawn, issues: [...drawn.issues, ...unread] };
  if (pre.length) return { ...result, ok: false, issues: [pre[0]!, ...result.issues.slice(1)] };
  return result;
}

/** A chart for a program that draws it itself: its numbers and colours, and no picture. */
export interface PlainChart {
  kind: ChartKind;
  title?: string;
  subtitle?: string;
  x: string;
  categories: (string | number | null)[];
  series: {
    name: string;
    values: (number | null)[];
    format: Partial<ColumnFormat>;
    /** Six hex digits, as in the light theme. */
    colour: string;
    /** The colours of its bars or slices, where they are not all the same. */
    colours?: string[];
  }[];
  isAcross?: boolean;
  lines?: { value: number; name: string }[];
  width: number;
  height: number;
}

/** Six digits of a colour from the tokens, over white when it is see-through. */
function hexOf(colour: string, opacity = 1): string {
  const digits = resolveTokens(colour, 'light').replace('#', '');
  const mixed = [0, 2, 4].map((at) =>
    Math.round(parseInt(digits.slice(at, at + 2), 16) * opacity + 255 * (1 - opacity)),
  );
  return mixed
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

/**
 * A `:::chart` block as numbers and colours, chosen as in the canvas's own picture of it. Null when it has
 * something that other programs have no mark for, such as a note or a shaded part, or when it cannot be drawn.
 */
export function plainChart(block: ChartBlock, csvText?: string): PlainChart | null {
  const { table, options } = readBlock(block, csvText);
  if (options.notes?.length || options.zones?.length) return null;
  const drawn = chartFromBlock(block, csvText);
  if (!drawn.ok) return null;
  const { kind, x, width, height } = drawn;
  // A point needs a place along x.
  const rows = kind === 'scatter' ? drawn.rows.filter((row) => row[x] != null) : drawn.rows;
  if (kind === 'scatter' && (options.highlight?.length || !isNumericColumn(rows, x))) return null;
  const props = { ...options, x, y: drawn.y, formats: table.formats };
  const data = prepare(props, rows);
  const about = {
    kind,
    ...(options.title ? { title: options.title } : {}),
    ...(options.subtitle ? { subtitle: options.subtitle } : {}),
    x,
    width,
    height,
  };
  if (kind === 'pie') {
    const [s] = data.series;
    const slices = s ? pieSlices(data.cats, s.values) : [];
    if (!s || !slices.length) return null;
    const colours = sliceColours(slices, options.highlight).map((c) => hexOf(c));
    const values = slices.map((slice) => slice.value);
    return {
      ...about,
      categories: slices.map((slice) => slice.label),
      series: [{ name: s.name, values, format: s.format, colour: colours[0]!, colours }],
    };
  }
  // A point of a line that stands out is larger, and other programs would show nothing of it.
  const isTrend = kind === 'line' || kind === 'area';
  if (isTrend && data.cats.some((cat) => options.highlight?.some((h) => sameName(h, cat.label))))
    return null;
  const paint = painter(data, options.highlight);
  const isBars = kind === 'bar' || kind === 'stacked-bar';
  const [first] = data.series;
  const lines = (options.lines ?? []).map((line) => ({
    value: line.value,
    name: lineName(line, first!, Infinity),
  }));
  return {
    ...about,
    categories: rows.map((row, i) =>
      kind === 'scatter' ? ((row[x] ?? null) as number | null) : data.cats[i]!.label,
    ),
    series: data.series.map((s) => {
      const own = paint(s);
      const colour = isBars ? hexOf(own.fill, own.opacity) : hexOf(own.colour, own.opacity);
      const colours = data.cats.map((cat) => {
        const mark = paint(s, cat);
        return hexOf(mark.fill, mark.opacity);
      });
      const isPainted = isBars && colours.some((c) => c !== colour);
      return {
        name: s.name,
        values: s.values,
        format: s.format,
        colour,
        ...(isPainted ? { colours } : {}),
      };
    }),
    ...(isBars && areBarsAcross(props, data, width - 24) ? { isAcross: true } : {}),
    ...(lines.length ? { lines } : {}),
  };
}
