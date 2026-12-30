import { strToU8, zipSync } from 'fflate';

/*
 * Charts as Word makes its own: they are drawn by Word, take other colours and sizes there, and "Edit data"
 * opens their numbers. Each has a part for the drawing and a small workbook with its rows.
 */

/** What Word needs to draw a chart. Colours are six hex digits. */
export interface WordChart {
  kind: 'bar' | 'stacked-bar' | 'line' | 'area' | 'scatter' | 'pie';
  title?: string;
  subtitle?: string;
  /** The name of the column that the categories, or the values along x, are from. */
  x: string;
  /** A category for each row. For a scatter chart, the numbers along x. */
  categories: (string | number | null)[];
  series: WordSeries[];
  /** Bars that go across, as for long names. */
  isAcross?: boolean;
  /** Values to compare with, each a dashed line. Not for a pie, a scatter chart or bars that go across. */
  lines?: { value: number; name: string }[];
  /** The size in the document, in pixels. */
  width: number;
  height: number;
}

export interface WordSeries {
  name: string;
  values: (number | null)[];
  format: { prefix?: string; suffix?: string; decimals?: number };
  colour: string;
  /** The colours of its bars or slices, where they are not all the same. */
  colours?: string[];
}

const INK = '1F1E1C';
const MUTED = '5F5D58';
const LINE = 'C9C6BF';
const GRID = 'E8E6E1';
/** The most points that are marked, with their values. With more there is a scale. */
const MAX_POINTS_SAID = 10;
/** The width of a digit in the size of the values, and the height of a bar with its value beside it. */
const DIGIT_PX = 6.3;
const LEAST_BAR_PX = 13;
const CAT_AXIS = 111111111;
const VAL_AXIS = 222222222;

const escaped = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const val = (tag: string, value: string | number) => `<c:${tag} val="${value}"/>`;
const solid = (colour: string) => `<a:solidFill><a:srgbClr val="${colour}"/></a:solidFill>`;
const NO_LINE = '<a:ln><a:noFill/></a:ln>';
const stroke = (colour: string, points: number, rest = '') =>
  `<a:ln w="${Math.round(points * 12700)}" cap="rnd">${solid(colour)}${rest}<a:round/></a:ln>`;

const letters = (points: number, colour: string, bold = false) =>
  `sz="${Math.round(points * 100)}" b="${bold ? 1 : 0}">${solid(colour)}`;
const textLook = (points: number, colour: string, bold = false) =>
  `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr ${letters(points, colour, bold)}</a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;

type Format = WordSeries['format'];

const UNITS = [
  { least: 1e12, scale: ',,,,', name: 'T' },
  { least: 1e9, scale: ',,,', name: 'B' },
  { least: 1e6, scale: ',,', name: 'M' },
  { least: 1e3, scale: ',', name: 'K' },
];
/** From here the canvas writes values short, as in $250K. On a scale it starts sooner. */
const SHORT_FROM = 1e5;
const SHORT_SCALE_FROM = 1e4;

const most = (values: readonly (number | null)[]) =>
  values.reduce<number>((max, v) => Math.max(max, Math.abs(v ?? 0)), 0);
const unitOf = (value: number) => UNITS.find((unit) => Math.abs(value) >= unit.least);
/** The digits after the point that a value needs, up to `max`. */
const decimalsIn = (value: number, max: number) => {
  for (let d = 0; d < max; d++) {
    const moved = Math.abs(value) * 10 ** d;
    if (Math.abs(moved - Math.round(moved)) < 1e-6) return d;
  }
  return max;
};
const digits = (decimals: number) => (decimals ? `#,##0.${'0'.repeat(decimals)}` : '#,##0');

/** A number format with the words around its digits. */
function around({ prefix = '', suffix = '' }: Format) {
  const said = (text: string) => (text ? `"${text.replace(/"/g, '')}"` : '');
  return (inside: string, unit = '') => `${said(prefix)}${inside}${said(`${unit}${suffix}`)}`;
}

/**
 * A format with a part for each unit. `decimals` says how many digits a part needs after the point. A format
 * has room for two conditions, and with values below zero all of them are written in the largest unit.
 */
function shortFormat(
  values: readonly number[],
  written: ReturnType<typeof around>,
  decimals: (unit: (typeof UNITS)[number]) => number,
  plain: string,
): string {
  const part = (unit: (typeof UNITS)[number]) =>
    written(`${digits(decimals(unit))}${unit.scale}`, unit.name);
  const used = UNITS.filter((unit) => values.some((v) => unitOf(v) === unit));
  if (used.length > 2 || values.some((v) => v < 0)) {
    const all = part(used[0]!);
    return `${all};-${all};${written('0')}`;
  }
  return [...used.map((unit) => `[>=${unit.least}]${part(unit)}`), plain].join(';');
}

/** How the values of a column are written, as a number format: `"$"#,##0.0`. */
export function numberFormat(format: Format, own: readonly (number | null)[]): string {
  const values = own.filter((v) => v !== null);
  const written = around(format);
  const plain = written(
    digits(format.decimals ?? Math.max(0, ...values.map((v) => decimalsIn(v, 2)))),
  );
  if (most(values) < SHORT_FROM) return plain;
  const decimals = ({ least }: { least: number }) =>
    Math.max(
      0,
      ...values
        .filter((v) => unitOf(v)?.least === least && Math.abs(v) < 100 * least)
        .map((v) => decimalsIn(v / least, 1)),
    );
  return shortFormat(values, written, decimals, plain);
}

/** How the numbers on a scale from `low` to `high` are written. The program chooses its steps. */
export function scaleFormat(format: Format, low: number, high: number): string {
  const written = around(format);
  const top = most([low, high]);
  // As many digits as the number has.
  if (top < 1000) return written('General');
  const step = (high - low) / 10;
  const needed = (unit: number) => (step >= unit ? 0 : step >= unit / 10 ? 1 : 2);
  if (top < SHORT_SCALE_FROM) return written(digits(needed(1)));
  const isBelow = low < 0;
  const units = UNITS.filter(({ least }) => top >= least).slice(0, 2);
  const values = isBelow ? [low, high] : units.map((unit) => unit.least);
  return shortFormat(values, written, ({ least }) => needed(least), written('General'));
}

/** About how wide a value is beside its mark, in pixels. */
function widthOf(
  value: number | null,
  { prefix = '', suffix = '', decimals }: Format,
  max: number,
) {
  if (value === null) return 0;
  const unit = max >= SHORT_FROM ? unitOf(value) : undefined;
  const number = value / (unit?.least ?? 1);
  const after = unit ? (Math.abs(number) < 100 ? 1 : 0) : (decimals ?? 2);
  const text = number.toLocaleString('en-US', {
    minimumFractionDigits: unit ? 0 : (decimals ?? 0),
    maximumFractionDigits: after,
  });
  return (prefix.length + text.length + (unit ? 1 : 0) + suffix.length) * DIGIT_PX;
}

/** The letters of a column: A, B, … Z, AA. */
function columnName(index: number): string {
  const last = String.fromCharCode(65 + (index % 26));
  return index < 26 ? last : columnName(Math.floor(index / 26) - 1) + last;
}

const place = (column: number, from: number, to = from) => {
  const name = `$${columnName(column)}$`;
  return from === to ? `Sheet1!${name}${from}` : `Sheet1!${name}${from}:${name}${to}`;
};

function numbers(values: (number | null)[], column: number, format = 'General'): string {
  const points = values
    .map((v, i) => (v === null ? '' : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`))
    .join('');
  return `<c:numRef><c:f>${place(column, 2, values.length + 1)}</c:f><c:numCache><c:formatCode>${escaped(format)}</c:formatCode>${val('ptCount', values.length)}${points}</c:numCache></c:numRef>`;
}

function words(texts: string[], ref: string): string {
  const points = texts
    .map((text, i) => `<c:pt idx="${i}"><c:v>${escaped(text)}</c:v></c:pt>`)
    .join('');
  return `<c:strRef><c:f>${ref}</c:f><c:strCache>${val('ptCount', texts.length)}${points}</c:strCache></c:strRef>`;
}

const formatOf = (series: WordSeries) => numberFormat(series.format, series.values);

const SAYS_NOTHING =
  '<c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/>';

/** Values beside their marks, or none. */
function said(format: string | null, position = '', bold = false): string {
  if (format === null) return `<c:dLbls>${SAYS_NOTHING}</c:dLbls>`;
  return `<c:dLbls><c:numFmt formatCode="${escaped(format)}" sourceLinked="0"/><c:spPr><a:noFill/>${NO_LINE}</c:spPr>${textLook(8.5, INK, bold)}${position && val('dLblPos', position)}${SAYS_NOTHING.replace('showVal val="0"', 'showVal val="1"')}</c:dLbls>`;
}

const names = (chart: WordChart) => chart.categories.map((c) => String(c ?? ''));

/** The start of a series: its number, its name and its place in the workbook. */
const head = (column: number, name: string, index = column) =>
  `${val('idx', index)}${val('order', index)}<c:tx>${words([name], place(column + 1, 1))}</c:tx>`;

const categoriesOf = (chart: WordChart) =>
  `<c:cat>${words(names(chart), place(0, 2, chart.categories.length + 1))}</c:cat>`;

const axes = val('axId', CAT_AXIS) + val('axId', VAL_AXIS);

/** Whether the values stand beside their marks. Then a scale would only say them again. */
function areSaid(chart: WordChart): boolean {
  const { kind, series } = chart;
  if (kind === 'bar' && chart.isAcross) return true;
  if (kind !== 'bar' && (kind !== 'line' || series.length > 1)) return false;
  if (kind === 'line' && chart.categories.length > MAX_POINTS_SAID) return false;
  const room = roomAt(chart);
  return series.every((s) => s.values.every((v) => widthOf(v, s.format, most(s.values)) <= room));
}

const GAP = 55;
const GAP_OF_GROUPS = 45;

/** How wide a value can be over a bar or a point without touching the next one. */
function roomAt(chart: WordChart): number {
  const band = (chart.width - 24) / chart.categories.length;
  const isGrouped = chart.kind === 'bar' && chart.series.length > 1;
  return isGrouped ? band / (chart.series.length + GAP_OF_GROUPS / 100) : band - 6;
}

/** What each stack adds up to, where the canvas says it: not with values below zero, or without room. */
function totalsOf(chart: WordChart): WordSeries | null {
  if (chart.kind !== 'stacked-bar') return null;
  const values = chart.categories.map((_, i) => {
    const own = chart.series.map((s) => s.values[i] ?? null).filter((v) => v !== null);
    if (own.length < 2 || own.some((v) => v < 0)) return null;
    return Number(own.reduce((sum, v) => sum + v, 0).toPrecision(12));
  });
  const { format } = chart.series[0]!;
  if (values.every((v) => v === null)) return null;
  const isWide = values.some((v) => widthOf(v, format, most(values)) > roomAt(chart));
  return !chart.isAcross && isWide ? null : { name: 'Total', values, format, colour: INK };
}

function bars(chart: WordChart): string {
  const isStacked = chart.kind === 'stacked-bar';
  const series = chart.series.map((s, i) => {
    const points = (s.colours ?? [])
      .map((colour, at) =>
        colour === s.colour
          ? ''
          : `<c:dPt>${val('idx', at)}${val('invertIfNegative', 0)}${val('bubble3D', 0)}<c:spPr>${solid(colour)}</c:spPr></c:dPt>`,
      )
      .join('');
    const labels = said(areSaid(chart) ? formatOf(s) : null, 'outEnd');
    return `<c:ser>${head(i, s.name)}<c:spPr>${solid(s.colour)}</c:spPr>${val('invertIfNegative', 0)}${points}${labels}${categoriesOf(chart)}<c:val>${numbers(s.values, i + 1, formatOf(s))}</c:val></c:ser>`;
  });
  const gap = chart.series.length > 1 && !isStacked ? GAP_OF_GROUPS : GAP;
  return `<c:barChart>${val('barDir', chart.isAcross ? 'bar' : 'col')}${val('grouping', isStacked ? 'stacked' : 'clustered')}${val('varyColors', 0)}${series.join('')}${val('gapWidth', gap)}${val('overlap', isStacked ? 100 : -4)}${axes}</c:barChart>`;
}

/** Lines through the values. Those over an area are the same series again, so they read the same cells. */
function lines(chart: WordChart): string[] {
  const isOverArea = chart.kind === 'area';
  const hasPoints = !isOverArea && chart.categories.length <= MAX_POINTS_SAID;
  return chart.series.map((s, i) => {
    const dot = `${val('symbol', 'circle')}${val('size', 5)}<c:spPr>${solid(s.colour)}${NO_LINE}</c:spPr>`;
    const marker = hasPoints ? dot : val('symbol', 'none');
    // No line goes to a value between two gaps, so it needs a dot to be seen.
    const alone = s.values.map((v, at) =>
      hasPoints || v === null || (s.values[at - 1] ?? s.values[at + 1] ?? null) !== null
        ? ''
        : `<c:dPt>${val('idx', at)}<c:marker>${dot}</c:marker>${val('bubble3D', 0)}</c:dPt>`,
    );
    const labels = said(areSaid(chart) ? formatOf(s) : null, 't');
    const index = isOverArea ? i + chart.series.length : i;
    return `<c:ser>${head(i, s.name, index)}<c:spPr>${stroke(s.colour, 1.75)}</c:spPr><c:marker>${marker}</c:marker>${alone.join('')}${labels}${categoriesOf(chart)}<c:val>${numbers(s.values, i + 1, formatOf(s))}</c:val>${val('smooth', 0)}</c:ser>`;
  });
}

/** How many series are drawn before the lines to compare with. Some programs count them in this order. */
const drawnBefore = (chart: WordChart) => chart.series.length * (chart.kind === 'area' ? 2 : 1);

function areas(chart: WordChart): string {
  const series = chart.series.map(
    (s, i) =>
      `<c:ser>${head(i, s.name)}<c:spPr><a:solidFill><a:srgbClr val="${s.colour}"><a:alpha val="18000"/></a:srgbClr></a:solidFill>${NO_LINE}</c:spPr>${said(null)}${categoriesOf(chart)}<c:val>${numbers(s.values, i + 1, formatOf(s))}</c:val></c:ser>`,
  );
  return `<c:areaChart>${val('grouping', 'standard')}${val('varyColors', 0)}${series.join('')}${axes}</c:areaChart>`;
}

interface NamePlace {
  index: number;
  side: 't' | 'b';
}

/** The height of a line of small letters, as a share of the plot, and about the width of a letter in pixels. */
const LETTERS = 0.1;
const LETTER_PX = 6;

/**
 * Where the name of each line to compare with covers neither a mark nor another name: at which category, and
 * above or below its line. Null when one has no such place.
 */
function placesOfNames(chart: WordChart): NamePlace[] | null {
  const isBars = chart.kind === 'bar' || chart.kind === 'stacked-bar';
  const wanted = chart.lines ?? [];
  const stacks = chart.categories.map((_, i) =>
    chart.series.reduce((sum, s) => sum + Math.max(0, s.values[i] ?? 0), 0),
  );
  const values = chart.kind === 'stacked-bar' ? [stacks] : chart.series.map((s) => s.values);
  const all = [0, ...values.flat().map((v) => v ?? 0), ...wanted.map((l) => l.value)];
  const range = Math.max(...all) - Math.min(...all) || 1;
  const room = LETTERS * range;
  /** What the marks of a series take at a category, with the value over each. */
  const taken = (series: (number | null)[], at: number): [number, number] | null => {
    const own = series[at];
    if (isBars) return own == null ? null : [Math.min(0, own), Math.max(0, own) + room];
    const near = [-1, 0, 1].flatMap((step) => {
      const v = series[at + step];
      if (v == null) return [];
      return step && own != null ? [(v + own) / 2] : [v];
    });
    return near.length ? [Math.min(...near) - room / 3, Math.max(...near) + room] : null;
  };
  const found: NamePlace[] = [];
  const names: { x: number; half: number; low: number; high: number }[] = [];
  const count = chart.categories.length;
  // Beside the plot there is a scale.
  const plot = chart.width - 48;
  const isToEdge = chart.kind === 'area';
  const band = plot / (isToEdge ? Math.max(1, count - 1) : count);
  const middle = (index: number) => (index + (isToEdge ? 0 : 0.5)) * band;
  for (const line of wanted) {
    const half = (line.name.length * LETTER_PX) / 2;
    const place = chart.categories
      .flatMap((_, index) => [
        { index, side: 't' as const, low: line.value, high: line.value + room },
        { index, side: 'b' as const, low: line.value - room, high: line.value },
      ])
      .reverse()
      .find(({ index, low, high }) => {
        const x = middle(index);
        if (x < half || x + half > plot) return false;
        const isApart = (a: number, b: number) => b <= low || a >= high;
        const isClear = (at: number) =>
          Math.abs(middle(at) - x) >= half + band * (isBars ? 0.4 : 0.5) ||
          values.every((series) => {
            const marks = taken(series, at);
            return !marks || isApart(...marks);
          });
        return (
          chart.categories.every((_, at) => isClear(at)) &&
          names.every((n) => Math.abs(n.x - x) > n.half + half || isApart(n.low, n.high)) &&
          wanted.every((l) => l === line || l.value <= low || l.value >= high)
        );
      });
    if (!place) return null;
    found.push({ index: place.index, side: place.side });
    names.push({ x: middle(place.index), half, low: place.low, high: place.high });
  }
  return found;
}

function hasNarrowSlices(values: (number | null)[]): boolean {
  const total = values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
  const share = (at: number) => (values[at % values.length] ?? 0) / total;
  return values.length > 1 && values.some((_, i) => share(i) + share(i + 1) < 0.14);
}

/** Whether Word can draw it as well as the canvas does. */
export function canWordDraw(chart: WordChart): boolean {
  const { kind, categories, series } = chart;
  if (!categories.length || !series.length) return false;
  // Word draws an area down to zero where a value is missing.
  if (kind === 'area' && (categories.length < 2 || series.some((s) => s.values.includes(null))))
    return false;
  // The names of narrow slices beside each other would be on top of each other.
  if (kind === 'pie' && hasNarrowSlices(series[0]!.values)) return false;
  if (chart.isAcross) {
    // Word has no place for the total of a stack that goes across.
    if (totalsOf(chart)) return false;
    const perGroup = kind === 'stacked-bar' ? 1 : series.length;
    if (chart.height / (categories.length * perGroup) < LEAST_BAR_PX) return false;
  }
  if (!chart.lines?.length) return true;
  // A line goes from the first category to the last.
  if (categories.length < 2) return false;
  const isUpright = chart.kind !== 'pie' && chart.kind !== 'scatter' && !chart.isAcross;
  return isUpright && placesOfNames(chart) !== null;
}

/** The values to compare with, each a dashed line from the first category to the last, with its name on it. */
function comparisons(chart: WordChart): string[] {
  const places = placesOfNames(chart);
  return (chart.lines ?? []).map((line, i) => {
    const column = chart.series.length + i;
    const at = places?.[i] ?? { index: 0, side: 't' };
    const name = `<c:dLbl>${val('idx', at.index)}<c:spPr><a:noFill/>${NO_LINE}</c:spPr>${textLook(8.5, INK, true)}${val('dLblPos', at.side)}${SAYS_NOTHING.replace('showSerName val="0"', 'showSerName val="1"')}</c:dLbl>`;
    const values = chart.categories.map(() => line.value);
    return `<c:ser>${head(column, line.name, drawnBefore(chart) + i)}<c:spPr>${stroke(MUTED, 1, '<a:prstDash val="dash"/>')}</c:spPr><c:marker>${val('symbol', 'none')}</c:marker><c:dLbls>${name}${SAYS_NOTHING}</c:dLbls>${categoriesOf(chart)}<c:val>${numbers(values, column + 1)}</c:val>${val('smooth', 0)}</c:ser>`;
  });
}

/** The totals over stacks: a line that is not seen, with its values. */
function totals(chart: WordChart): string[] {
  const sums = totalsOf(chart);
  if (!sums) return [];
  const before = chart.series.length + (chart.lines?.length ?? 0);
  const format = formatOf(sums);
  return [
    `<c:ser>${head(before, sums.name)}<c:spPr>${NO_LINE}</c:spPr><c:marker>${val('symbol', 'none')}</c:marker>${said(format, 't', true)}${categoriesOf(chart)}<c:val>${numbers(sums.values, before + 1, format)}</c:val>${val('smooth', 0)}</c:ser>`,
  ];
}

/** All that is drawn as lines, over the bars or the areas. */
function linesOver(chart: WordChart): string {
  const isTrend = chart.kind === 'line' || chart.kind === 'area';
  const series = [...(isTrend ? lines(chart) : []), ...comparisons(chart), ...totals(chart)];
  if (!series.length) return '';
  return `<c:lineChart>${val('grouping', 'standard')}${val('varyColors', 0)}${series.join('')}${val('marker', 1)}${axes}</c:lineChart>`;
}

function points(chart: WordChart): string {
  const along = chart.categories.map((c) => (typeof c === 'number' ? c : null));
  const series = chart.series.map(
    (s, i) =>
      `<c:ser>${head(i, s.name)}<c:spPr><a:ln w="19050"><a:noFill/></a:ln></c:spPr><c:marker>${val('symbol', 'circle')}${val('size', 7)}<c:spPr>${solid(s.colour)}${NO_LINE}</c:spPr></c:marker>${said(null)}<c:xVal>${numbers(along, 0)}</c:xVal><c:yVal>${numbers(s.values, i + 1, formatOf(s))}</c:yVal>${val('smooth', 0)}</c:ser>`,
  );
  return `<c:scatterChart>${val('scatterStyle', 'lineMarker')}${val('varyColors', 0)}${series.join('')}${axes}</c:scatterChart>`;
}

/** Slices, each with its name, its value and its share. */
function slices(chart: WordChart): string {
  const s = chart.series[0]!;
  const parts = s.values
    .map(
      (_, i) =>
        `<c:dPt>${val('idx', i)}${val('bubble3D', 0)}<c:spPr>${solid(s.colours?.[i] ?? s.colour)}<a:ln w="19050">${solid('FFFFFF')}</a:ln></c:spPr></c:dPt>`,
    )
    .join('');
  const total = s.values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
  // Values that are shares already are not said twice.
  const isShare = s.format.suffix === '%' && Math.abs(total - 100) < 0.5;
  const shown = ['Val', 'CatName', ...(isShare ? [] : ['Percent'])].reduce(
    (all, what) => all.replace(`show${what} val="0"`, `show${what} val="1"`),
    SAYS_NOTHING,
  );
  // A format here would be the one of the shares too, so the values take the one of their cells.
  const format = isShare
    ? `<c:numFmt formatCode="${escaped(formatOf(s))}" sourceLinked="0"/>`
    : '<c:numFmt formatCode="General" sourceLinked="1"/>';
  const labels = `<c:dLbls>${format}<c:spPr><a:noFill/>${NO_LINE}</c:spPr>${textLook(9, INK)}${val('dLblPos', 'outEnd')}${shown}<c:separator>  </c:separator>${val('showLeaderLines', 0)}</c:dLbls>`;
  return `<c:pieChart>${val('varyColors', 1)}<c:ser>${head(0, s.name)}${parts}${labels}${categoriesOf(chart)}<c:val>${numbers(s.values, 1, formatOf(s))}</c:val></c:ser>${val('firstSliceAng', 0)}</c:pieChart>`;
}

function axisTitle(text: string, isTurned = false): string {
  const body = isTurned ? '<a:bodyPr rot="-5400000" vert="horz"/>' : '<a:bodyPr/>';
  return `<c:title><c:tx><c:rich>${body}<a:lstStyle/><a:p><a:pPr><a:defRPr ${letters(9, MUTED)}</a:defRPr></a:pPr><a:r><a:rPr lang="en-US" ${letters(9, MUTED)}</a:rPr><a:t>${escaped(text)}</a:t></a:r></a:p></c:rich></c:tx>${val('overlay', 0)}</c:title>`;
}

/** Where each stack starts and ends. */
const stacksOf = (chart: WordChart) =>
  chart.categories.flatMap((_, i) => {
    const values = chart.series.map((s) => s.values[i] ?? 0);
    const sum = (list: number[]) => list.reduce((all, v) => all + v, 0);
    return [sum(values.filter((v) => v < 0)), sum(values.filter((v) => v > 0))];
  });

function axesOf(chart: WordChart): string {
  if (chart.kind === 'pie') return '';
  const isScatter = chart.kind === 'scatter';
  const isAcross = chart.isAcross === true;
  const hasScale = !areSaid(chart);
  const first = chart.series[0]!;
  const grid = `<c:majorGridlines><c:spPr><a:ln w="9525">${solid(GRID)}</a:ln></c:spPr></c:majorGridlines>`;
  const ticks = `${val('majorTickMark', 'none')}${val('minorTickMark', 'none')}`;
  const line = `<c:spPr><a:ln w="9525">${solid(LINE)}</a:ln></c:spPr>`;
  // The names stay at the edge, also where bars go below zero.
  const labels = val('tickLblPos', 'low');
  const order = `<c:scaling>${val('orientation', isAcross ? 'maxMin' : 'minMax')}</c:scaling>`;
  const along = `${val('axId', CAT_AXIS)}${order}${val('delete', 0)}${val('axPos', isAcross ? 'l' : 'b')}`;
  const alongEnd = `${ticks}${labels}${line}${textLook(9, INK)}${val('crossAx', VAL_AXIS)}${val('crosses', 'autoZero')}`;
  const category = isScatter
    ? `<c:valAx>${along}${axisTitle(chart.x)}<c:numFmt formatCode="General" sourceLinked="0"/>${alongEnd}${val('crossBetween', 'midCat')}</c:valAx>`
    : `<c:catAx>${along}<c:numFmt formatCode="General" sourceLinked="0"/>${alongEnd}${val('auto', 0)}${val('lblAlgn', 'ctr')}${val('lblOffset', 100)}${val('noMultiLvlLbl', 1)}</c:catAx>`;
  const all = [
    ...chart.series.flatMap((s) => s.values.map((v) => v ?? 0)),
    ...(chart.lines ?? []).map((line) => line.value),
  ];
  // Word can start a scale above zero when the values are close, and then bars tell a wrong story.
  const isFromZero = !isScatter && chart.kind !== 'line';
  const isUp = all.every((v) => v >= 0);
  const isDown = !isUp && all.every((v) => v <= 0);
  const zero = isFromZero && (isUp || isDown) ? val(isUp ? 'min' : 'max', 0) : '';
  const isStacked = chart.kind === 'stacked-bar';
  const ends = isStacked ? stacksOf(chart) : all;
  const reach = [
    ...ends,
    ...(chart.lines ?? []).map((line) => line.value),
    ...(isFromZero ? [0] : []),
  ];
  const format = escaped(scaleFormat(first.format, Math.min(...reach), Math.max(...reach)));
  const between = chart.kind === 'area' ? 'midCat' : 'between';
  // With the first bar at the top the scale would be there too, so it crosses at the other end.
  const crosses = val('crosses', isAcross ? 'max' : 'autoZero');
  const values = `<c:valAx>${val('axId', VAL_AXIS)}<c:scaling>${val('orientation', 'minMax')}${zero}</c:scaling>${val('delete', hasScale ? 0 : 1)}${val('axPos', isAcross ? 'b' : 'l')}${hasScale ? grid : ''}${isScatter && chart.series.length === 1 ? axisTitle(first.name, true) : ''}<c:numFmt formatCode="${format}" sourceLinked="0"/>${ticks}${val('tickLblPos', 'nextTo')}<c:spPr>${NO_LINE}</c:spPr>${textLook(8.5, MUTED)}${val('crossAx', CAT_AXIS)}${crosses}${val('crossBetween', isScatter ? 'midCat' : between)}</c:valAx>`;
  return category + values;
}

/** The title and the quieter line under it, at the left as in the canvas. */
function titleOf({ title, subtitle }: WordChart): string {
  const line = (text: string | undefined, look: string) =>
    text
      ? `<a:p><a:pPr algn="l"><a:defRPr ${look}</a:defRPr></a:pPr><a:r><a:rPr lang="en-US" ${look}</a:rPr><a:t>${escaped(text)}</a:t></a:r></a:p>`
      : '';
  const lines = line(title, letters(11.5, INK, true)) + line(subtitle, letters(9, MUTED));
  if (!lines) return val('autoTitleDeleted', 1);
  const corner = `<c:layout><c:manualLayout>${val('xMode', 'edge')}${val('yMode', 'edge')}${val('x', 0.012)}${val('y', 0.02)}</c:manualLayout></c:layout>`;
  return `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/>${lines}</c:rich></c:tx>${corner}${val('overlay', 0)}</c:title>${val('autoTitleDeleted', 0)}`;
}

function legendOf(chart: WordChart): string {
  if (chart.kind === 'pie' || chart.series.length < 2) return '';
  // The dashed lines have their names on them, and an area is named by the line over it.
  const before = drawnBefore(chart);
  const areas = chart.kind === 'area' ? chart.series.map((_, i) => i) : [];
  const others = (chart.lines?.length ?? 0) + (totalsOf(chart) ? 1 : 0);
  const without = [...areas, ...Array.from({ length: others }, (_, i) => before + i)]
    .map((i) => `<c:legendEntry>${val('idx', i)}${val('delete', 1)}</c:legendEntry>`)
    .join('');
  return `<c:legend>${val('legendPos', 't')}${without}${val('overlay', 0)}${textLook(9, INK)}</c:legend>`;
}

/** The part that says how a chart is drawn, and has its values too. */
export function chartXml(chart: WordChart): string {
  const marks = {
    bar: bars,
    'stacked-bar': bars,
    line: () => '',
    area: areas,
    scatter: points,
    pie: slices,
  }[chart.kind](chart);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${val('date1904', 0)}${val('roundedCorners', 0)}<c:chart>${titleOf(chart)}<c:plotArea><c:layout/>${marks}${linesOver(chart)}${axesOf(chart)}<c:spPr><a:noFill/>${NO_LINE}</c:spPr></c:plotArea>${legendOf(chart)}${val('plotVisOnly', 1)}${val('dispBlanksAs', 'gap')}</c:chart><c:spPr><a:noFill/>${NO_LINE}</c:spPr><c:externalData r:id="rId1">${val('autoUpdate', 0)}</c:externalData></c:chartSpace>`;
}

/** A workbook with the rows of a chart, which "Edit data" opens. */
export function chartWorkbook(chart: WordChart): Uint8Array {
  const sums = totalsOf(chart);
  const columns: (string | number | null)[][] = [
    [chart.x, ...chart.categories],
    ...chart.series.map((s) => [s.name, ...s.values]),
    ...(chart.lines ?? []).map((line) => [line.name, ...chart.categories.map(() => line.value)]),
    ...(sums ? [[sums.name, ...sums.values]] : []),
  ];
  const last = columnName(chart.series.length);
  // The chart takes the formats of its cells again when somebody opens them.
  const lineFormats = (chart.lines ?? []).map(() => 'General');
  const formats = [
    ...chart.series.map(formatOf),
    ...lineFormats,
    ...(sums ? [formatOf(sums)] : []),
  ];
  const looks = formats.map((_, i) => `<xf numFmtId="${200 + i}" applyNumberFormat="1"/>`).join('');
  const written = formats
    .map((format, i) => `<numFmt numFmtId="${200 + i}" formatCode="${escaped(format)}"/>`)
    .join('');
  const cell = (value: string | number | null | undefined, column: number, row: number) => {
    const at = `r="${columnName(column)}${row}"`;
    if (value === null || value === undefined) return '';
    // The totals follow when somebody changes a value.
    if (sums && row > 1 && column === columns.length - 1)
      return `<c ${at} s="${column}"><f>SUM(B${row}:${last}${row})</f><v>${value}</v></c>`;
    return typeof value === 'number'
      ? `<c ${at} s="${column}"><v>${value}</v></c>`
      : `<c ${at} t="inlineStr"><is><t xml:space="preserve">${escaped(value)}</t></is></c>`;
  };
  const rows = Array.from({ length: chart.categories.length + 1 }, (_, i) => {
    const cells = columns.map((column, j) => cell(column[i], j, i + 1)).join('');
    return `<row r="${i + 1}">${cells}</row>`;
  });
  const start = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const files = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': relations([['officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${OFFICE}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': relations([
      ['worksheet', 'worksheets/sheet1.xml'],
      ['styles', 'styles.xml'],
    ]),
    'xl/styles.xml': `<styleSheet xmlns="${main}"><numFmts count="${formats.length}">${written}</numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellXfs count="${formats.length + 1}"><xf/>${looks}</cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetData>${rows.join('')}</sheetData></worksheet>`,
  };
  return zipSync(
    Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(start + text)])),
  );
}

const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relations = (list: [kind: string, target: string][]) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([kind, target], i) => `<Relationship Id="rId${i + 1}" Type="${OFFICE}/${kind}" Target="${target}"/>`).join('')}</Relationships>`;

const relationOf = (index: number) => `rIdChart${index + 1}`;

/** A chart in the text. `index` is its place among the charts of the document. */
export function chartDrawing(chart: WordChart, index: number, title: string): string {
  const size = `cx="${Math.round(chart.width * 9525)}" cy="${Math.round(chart.height * 9525)}"`;
  const uri = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
  return `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent ${size}/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${900_000 + index}" name="Chart ${index + 1}" descr="${escaped(title)}"/><wp:cNvGraphicFramePr/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="${uri}"><c:chart xmlns:c="${uri}" r:id="${relationOf(index)}"/></a:graphicData></a:graphic></wp:inline></w:drawing>`;
}

/** Adds the parts of the charts to the files of a Word document. */
export function addCharts(
  files: Map<string, string | Uint8Array>,
  charts: readonly WordChart[],
): Map<string, string | Uint8Array> {
  if (!charts.length) return files;
  const edit = (path: string, end: string, more: string) => {
    const text = files.get(path);
    if (typeof text !== 'string' || !text.includes(end)) throw new Error(`No ${end} in ${path}.`);
    files.set(
      path,
      text.replace(end, () => more + end),
    );
  };
  const types = [
    '<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>',
  ];
  const links: string[] = [];
  charts.forEach((chart, i) => {
    const name = `chart${i + 1}`;
    files.set(`word/charts/${name}.xml`, chartXml(chart));
    files.set(
      `word/charts/_rels/${name}.xml.rels`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${relations([['package', `../embeddings/${name}.xlsx`]])}`,
    );
    files.set(`word/embeddings/${name}.xlsx`, chartWorkbook(chart));
    types.push(
      `<Override PartName="/word/charts/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`,
    );
    links.push(
      `<Relationship Id="${relationOf(i)}" Type="${OFFICE}/chart" Target="charts/${name}.xml"/>`,
    );
  });
  edit('[Content_Types].xml', '</Types>', types.join(''));
  edit('word/_rels/document.xml.rels', '</Relationships>', links.join(''));
  return files;
}
