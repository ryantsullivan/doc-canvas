import { standalone } from '../src/files.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHART_KINDS, chartFromBlock, chartToSvg, type ChartKind } from '../src/chart.js';
import { formatValue, readCsv } from '../src/csv.js';
import { niceTicks, pieSlices, shareText, sanitize } from '../src/kit/charts.js';
import { lineHeight, measureText, type Weight } from '../src/kit/text.js';
import { unescape } from '../src/util.js';

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/charts/${name}`, import.meta.url), 'utf8');

const KINDS = [...CHART_KINDS];

interface Mark {
  anchor: string;
  row: string;
  series: string;
  value: string;
  x: string;
  title: string;
}

/** Every mark group: an element with data-anchor and data-value, and its <title>. */
function marks(svg: string): Mark[] {
  const re = /<g\b([^>]*\sdata-value="[^"]*"[^>]*)><title>([^<]*)<\/title>/g;
  return [...svg.matchAll(re)].map((m) => {
    const a = (name: string) => unescape(new RegExp(`\\s${name}="([^"]*)"`).exec(m[1]!)?.[1] ?? '');
    return {
      anchor: a('data-anchor'),
      row: a('data-row'),
      series: a('data-series'),
      value: a('data-value'),
      x: a('data-x'),
      title: unescape(m[2]!),
    };
  });
}

interface TextBox {
  id: string;
  text: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** The box each label covers, measured with the same Inter metrics the layout uses. */
function textBoxes(svg: string): TextBox[] {
  const re = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
  return [...svg.matchAll(re)].map((m) => {
    const attr = (n: string) => new RegExp(`\\s${n}="([^"]*)"`).exec(m[1]!)?.[1];
    const size = Number(attr('font-size'));
    const weight = Number(attr('font-weight')) as Weight;
    const anchor = attr('text-anchor') ?? 'start';
    const x = Number(attr('x'));
    const y = Number(attr('y'));
    const tspans = [...m[2]!.matchAll(/<tspan\b[^>]*>([^<]*)<\/tspan>/g)].map((t) => t[1]!);
    const lines = (tspans.length ? tspans : [m[2]!]).map(unescape);
    const w = Math.max(...lines.map((l) => measureText(l, size, weight)));
    const x0 = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
    return {
      id: unescape(attr('data-label') ?? ''),
      text: lines.join('\n'),
      x0,
      x1: x0 + w,
      y0: y - size * 0.75,
      y1: y + size * 0.22 + (lines.length - 1) * lineHeight(size),
    };
  });
}

function layoutProblems(svg: string, width: number, height: number): string[] {
  const boxes = textBoxes(svg);
  const out: string[] = [];
  for (const b of boxes) {
    if (b.x0 < 0 || b.x1 > width || b.y0 < 0 || b.y1 > height)
      out.push(`"${b.text}" leaves the frame`);
  }
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      if (a.x0 < b.x1 - 0.5 && b.x0 < a.x1 - 0.5 && a.y0 < b.y1 - 0.5 && b.y0 < a.y1 - 0.5)
        out.push(`"${a.text}" overlaps "${b.text}"`);
    }
  return out;
}

const q3 = readCsv(fixture('q3.csv'));

describe('chartToSvg', () => {
  it.each(KINDS)('draws a %s chart with no issues', (kind) => {
    const r = chartToSvg(q3.rows, { kind, x: 'month', y: 'revenue', title: 'Q3 revenue' });
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.svg.startsWith('<svg')).toBe(true);
    expect(r.width).toBe(720);
    expect(r.labels.find((l) => l.id === 'title')?.text).toBe('Q3 revenue');
  });

  it('gives every mark an anchor, its row, series, value and a hover title', () => {
    for (const kind of KINDS) {
      const r = chartToSvg(q3.rows, { kind, x: 'month', y: 'revenue' });
      const ms = marks(r.svg);
      expect(ms).toHaveLength(6);
      ms.forEach((m, i) => {
        expect(m.anchor).toMatch(/^[A-Za-z][\w.-]*$/);
        expect(r.anchors).toContain(m.anchor);
        expect(m.row).toBe(String(i));
        expect(m.series).toBe('revenue');
        expect(Number(m.value)).toBe(q3.rows[i]!.revenue);
        expect(m.title.startsWith(`${q3.rows[i]!.month} · revenue: `)).toBe(true);
      });
    }
  });

  it('names marks after their row and series, uniquely', () => {
    const rows = [
      { name: 'A & B', v: 1, w: 2 },
      { name: 'A & B', v: 3, w: 4 },
      { name: '2024', v: 5, w: 6 },
    ];
    const r = chartToSvg(rows, { kind: 'bar', x: 'name', y: ['v', 'w'] });
    const ids = marks(r.svg).map((m) => m.anchor);
    expect(ids).toEqual([
      'bar-A-B-v',
      'bar-A-B-w',
      'bar-A-B-v-2',
      'bar-A-B-w-2',
      'bar-2024-v',
      'bar-2024-w',
    ]);
    expect(new Set(r.labels.map((l) => l.id)).size).toBe(r.labels.length);
    expect(sanitize('Café · 2024/Q1')).toBe('Cafe-2024-Q1');
  });

  it('prints the value of the same row that places each bar', () => {
    const t = readCsv(fixture('profit.csv'));
    const r = chartToSvg(t.rows, { kind: 'bar', x: 'quarter', y: 'profit', formats: t.formats });
    for (const m of marks(r.svg)) {
      const label = r.labels.find((l) => l.id === `value-${m.anchor}`);
      expect(label?.text).toBe(formatValue(Number(m.value), t.formats.profit));
    }
    expect(r.labels.filter((l) => l.id.startsWith('value-')).map((l) => l.text)).toEqual([
      '1,200',
      '-800',
      '450',
      '2,100',
    ]);
  });

  it('keeps the CSV’s units in printed values', () => {
    const r = chartFromBlock({ kind: 'bar', data: fixture('teams.csv') });
    const values = r.labels.filter((l) => l.id.startsWith('value-')).map((l) => l.text);
    expect(values[0]).toBe('34.0%');
    expect(values[1]).toBe('22.5%');
    const line = chartFromBlock({ kind: 'line', data: fixture('q3.csv') });
    expect(line.labels.find((l) => l.id === 'value-end-revenue')?.text).toBe('$18,300');
    expect(line.labels.find((l) => l.id === 'value-end-cost')?.text).toBe('$10,400');
  });

  it('labels the last point of each line', () => {
    const r = chartToSvg(q3.rows, { kind: 'line', x: 'month', y: 'revenue' });
    const end = r.labels.filter((l) => l.id.startsWith('value-'));
    expect(end).toEqual([{ id: 'value-end-revenue', text: '18,300' }]);
  });

  it('draws a legend for two or more series, colour following the column', () => {
    const r = chartToSvg(q3.rows, { kind: 'bar', x: 'month', y: ['revenue', 'cost'] });
    expect(r.labels.map((l) => l.id)).toEqual(
      expect.arrayContaining(['legend-revenue', 'legend-cost']),
    );
    const swapped = chartToSvg(q3.rows, { kind: 'bar', x: 'month', y: ['cost', 'revenue'] });
    const fillOf = (svg: string, anchor: string) =>
      new RegExp(
        `data-anchor="${anchor}"[^>]*><title>[^<]*</title><path d="[^"]*" fill="([^"]*)"`,
      ).exec(svg)?.[1];
    expect(fillOf(r.svg, 'bar-Jan-revenue')).toBe('var(--dc-diagram-series-1)');
    expect(fillOf(swapped.svg, 'bar-Jan-cost')).toBe('var(--dc-diagram-series-1)');
    const one = chartToSvg(q3.rows, { kind: 'bar', x: 'month', y: 'revenue', title: 'Q3' });
    expect(one.labels.some((l) => l.id.startsWith('legend-'))).toBe(false);
  });

  it('uses only token colours', () => {
    for (const kind of KINDS) {
      const r = chartToSvg(q3.rows, { kind, x: 'month', y: ['revenue', 'cost'] });
      for (const m of r.svg.matchAll(/\s(?:fill|stroke)="([^"]*)"/g))
        expect(m[1]).toMatch(/^(none|var\(--dc-diagram-[\w-]+\))$/);
    }
  });

  it('resolves tokens for a standalone file', () => {
    const r = chartToSvg(q3.rows, { kind: 'bar', x: 'month', y: 'revenue', tokens: 'dark' });
    expect(r.svg).not.toContain('var(');
  });

  it('puts the words of a label over its outline in a file, for programs that would not', () => {
    const out = standalone(
      '<text data-label="a" x="1" paint-order="stroke" stroke="#fff" stroke-width="4">to <tspan>b</tspan></text>',
    );
    expect(out).toBe(
      '<text aria-hidden="true" data-label="a" x="1" stroke="#fff" stroke-width="4">to <tspan>b</tspan></text>' +
        '<text data-label="a" x="1">to <tspan>b</tspan></text>\n',
    );
  });
});

describe('ticks', () => {
  it.each([
    [0, 18300, [0, 5000, 10000, 15000, 20000]],
    [0, 1, [0, 0.2, 0.4, 0.6, 0.8, 1]],
    [-800, 2100, [-1000, -500, 0, 500, 1000, 1500, 2000, 2500]],
    [0, 53, [0, 10, 20, 30, 40, 50, 60]],
    [5, 5, [0, 1, 2, 3, 4, 5]],
  ])('niceTicks(%d, %d) is round', (lo, hi, want) => {
    expect(niceTicks(lo, hi, 5).ticks).toEqual(want);
  });

  it('prints clean tick values on the axis', () => {
    const r = chartToSvg(q3.rows, {
      kind: 'stacked-bar',
      x: 'month',
      y: 'revenue',
      formats: q3.formats,
    });
    const ticks = r.labels.filter((l) => l.id.startsWith('axis-y-')).map((l) => l.text);
    expect(ticks).toEqual(['$0', '$5K', '$10K', '$15K', '$20K']);
    const small = chartToSvg(
      [
        { k: 'a', v: 0.2 },
        { k: 'b', v: 0.9 },
      ],
      { kind: 'stacked-bar', x: 'k', y: 'v' },
    );
    expect(small.labels.some((l) => l.id.startsWith('axis-y-'))).toBe(true);
    for (const l of small.labels.filter((l) => l.id.startsWith('axis-y-')))
      expect(l.text).toMatch(/^(0|0\.\d)$|^1(\.0)?$/);
  });
});

describe('bar orientation', () => {
  it('uses columns for a few short labels', () => {
    const r = chartToSvg(q3.rows, { kind: 'bar', x: 'month', y: 'revenue' });
    expect(r.labels.some((l) => l.id.startsWith('axis-x-') && l.text === 'Jan')).toBe(true);
  });

  it('switches to bars across for long labels', () => {
    const r = chartFromBlock({ kind: 'bar', data: fixture('teams.csv') });
    // The categories run down the vertical axis.
    expect(r.labels.find((l) => l.id === 'axis-y-0')?.text).toBe('Customer success and support');
    expect(r.svg).toMatch(/<path d="M[\d.]+ [\d.]+H/);
  });

  it('switches to bars across for many categories', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ k: `I${i}`, v: i + 1 }));
    const r = chartToSvg(rows, { kind: 'bar', x: 'k', y: 'v' });
    expect(r.labels.find((l) => l.id === 'axis-y-0')?.text).toBe('I0');
    expect(r.height).toBeGreaterThan(20 * 24);
  });
});

describe('pie', () => {
  it('folds past eight slices into Other', () => {
    const r = chartFromBlock({ kind: 'pie', data: fixture('browsers.csv') });
    expect(r.ok).toBe(true);
    const ms = marks(r.svg);
    expect(ms).toHaveLength(8);
    expect(ms.map((m) => m.x)).toEqual([
      'Chrome',
      'Safari',
      'Edge',
      'Firefox',
      'Samsung Internet',
      'Opera',
      'UC',
      'Other',
    ]);
    const other = ms[7]!;
    expect(other.value).toBe('120');
    expect(other.row).toBe('7,8,9');
    expect(r.labels.find((l) => l.id === 'legend-share-Chrome')?.text).toBe('64%');
    expect(r.labels.find((l) => l.id === 'legend-value-Other')?.text).toBe('120');
  });

  it('keeps row order and folds the smallest', () => {
    const cats = Array.from({ length: 10 }, (_, i) => ({ label: `c${i}`, row: i }));
    const values = [1, 50, 2, 40, 30, 20, 10, 9, 8, 7];
    const s = pieSlices(cats, values);
    expect(s.map((x) => x.label)).toEqual(['c1', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'Other']);
    expect(s[7]!.value).toBe(1 + 2 + 7);
    expect(s.map((x) => x.slot)).toEqual([1, 2, 3, 4, 5, 6, 7, 0]);
  });

  it('prints shares', () => {
    expect(shareText(1, 3)).toBe('33%');
    expect(shareText(3, 100)).toBe('3.0%');
  });
});

describe('chartFromBlock', () => {
  it('picks the first text column for x and numeric columns for y', () => {
    const r = chartFromBlock({ kind: 'line', data: fixture('q3.csv') });
    expect(r.ok).toBe(true);
    expect(r.x).toBe('month');
    expect(r.y).toEqual(['revenue', 'cost']);
  });

  it('uses the first column for x when every column is numeric', () => {
    const r = chartFromBlock({ kind: 'line', data: fixture('years.csv') });
    expect(r.x).toBe('year');
    expect(r.y).toEqual(['users', 'sessions']);
  });

  it('reads y as a comma list and matches names loosely', () => {
    const r = chartFromBlock({
      kind: 'bar',
      data: fixture('q3.csv'),
      x: 'Month',
      y: 'Revenue, cost',
    });
    expect(r.ok).toBe(true);
    expect(r.y).toEqual(['revenue', 'cost']);
  });

  it('prefers the file’s CSV over inline rows', () => {
    const r = chartFromBlock(
      { kind: 'bar', data: 'a,b\nx,1', src: 'data/q3.csv' },
      fixture('q3.csv'),
    );
    expect(r.x).toBe('month');
  });

  it('says plainly when a column is missing', () => {
    const r = chartFromBlock({ kind: 'bar', data: fixture('q3.csv'), x: 'month', y: 'profit' });
    expect(r.ok).toBe(false);
    expect(r.issues[0]!.message).toBe(
      'There is no column called "profit" to use for y. The columns are "month", "revenue" and "cost".',
    );
    expect(r.svg).toContain('There is no column called');
  });

  it('says plainly when nothing is numeric', () => {
    const r = chartFromBlock({ kind: 'bar', data: 'name,team\nAda,core\nBo,web' });
    expect(r.ok).toBe(false);
    expect(r.issues[0]!.code).toBe('numeric');
    expect(r.issues[0]!.message).toMatch(/^None of the columns holds numbers/);
  });

  it('says plainly when there is no data or an unknown kind', () => {
    expect(chartFromBlock({ kind: 'bar' }).issues[0]!.message).toMatch(/no data yet/);
    expect(chartFromBlock({ kind: 'bar', src: 'data/x.csv' }, '').issues[0]!.message).toBe(
      'The file data/x.csv is empty, so there is nothing to plot.',
    );
    const r = chartFromBlock({ kind: 'donut', data: fixture('q3.csv') });
    expect(r.issues[0]!.code).toBe('kind');
    expect(r.svg).toContain('data-anchor="bar-Jan-revenue"');
  });
});

describe('layout', () => {
  const cases: [string, ChartKind, string][] = [
    ['q3.csv', 'bar', 'Revenue and cost by month in the third quarter'],
    ['q3.csv', 'line', 'Q3'],
    ['q3.csv', 'area', ''],
    ['teams.csv', 'bar', 'Share of headcount'],
    ['teams.csv', 'pie', 'Share of headcount'],
    ['browsers.csv', 'pie', 'Visits by browser'],
    ['browsers.csv', 'bar', 'Visits by browser'],
    ['years.csv', 'line', 'Users and sessions since 2001'],
    ['years.csv', 'area', 'Users and sessions since 2001'],
    ['profit.csv', 'bar', 'Profit by quarter'],
    ['q3.csv', 'stacked-bar', 'Revenue and cost by month'],
    ['profit.csv', 'stacked-bar', 'Profit by quarter'],
    ['browsers.csv', 'stacked-bar', ''],
    ['q3.csv', 'scatter', 'Revenue and cost'],
    ['years.csv', 'scatter', 'Users and sessions since 2001'],
  ];
  it.each(cases)('%s as %s: no text overlaps or leaves the frame', (file, kind, title) => {
    for (const width of [720, 480]) {
      const r = chartFromBlock({ kind, data: fixture(file), title }, undefined, { width });
      expect(r.issues).toEqual([]);
      expect(textBoxes(r.svg).length).toBeGreaterThan(5);
      expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);
    }
  });

  it('the layout check catches overlapping text', () => {
    const svg =
      '<svg><text data-label="a" x="10" y="20" font-size="12" font-weight="400">Hello</text>' +
      '<text data-label="b" x="14" y="22" font-size="12" font-weight="400">World</text></svg>';
    expect(layoutProblems(svg, 100, 100)).toEqual(['"Hello" overlaps "World"']);
    expect(layoutProblems(svg, 30, 100)).toContain('"World" leaves the frame');
  });

  it('copes with nulls, one row and a long title', () => {
    const rows = [
      { k: 'a', v: 3, w: null },
      { k: 'b', v: null, w: 4 },
      { k: 'c', v: 5, w: 6 },
    ];
    for (const kind of KINDS) {
      const r = chartToSvg(rows, {
        kind,
        x: 'k',
        y: ['v', 'w'],
        title: 'A rather long title that has to wrap onto a second line when the frame is narrow',
        width: 400,
      });
      expect(r.issues).toEqual([]);
      expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);
      const single = chartToSvg([{ k: 'only', v: 7 }], { kind, x: 'k', y: 'v' });
      expect(single.ok).toBe(true);
      expect(layoutProblems(single.svg, single.width, single.height)).toEqual([]);
    }
  });
});

describe('stacked bars and scatter', () => {
  const data = 'day,adults,children\nMon,100,20\nTue,120,28\nWed,90,\n';

  it('puts the series on top of each other, with what they add up to', () => {
    const r = chartFromBlock({ kind: 'stacked-bar', data, title: 'Riders' });
    expect(r.issues).toEqual([]);
    const text = r.labels.map((l) => l.text);
    expect(text).toEqual(expect.arrayContaining(['120', '148']));
    // Both parts of a stack are at the same place across.
    const place = (id: string) =>
      new RegExp(`data-anchor="${id}"[\\s\\S]*?<path d="M([\\d.]+) `).exec(r.svg)![1];
    expect(place('bar-Mon-adults')).toBe(place('bar-Mon-children'));
    expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);
  });

  it('stacks across when the labels are long, and copes with values below zero', () => {
    const rows = 'team,a,b\n' + 'A rather long name of a team,5,-3\n'.repeat(3);
    const r = chartFromBlock({ kind: 'stacked-bar', data: rows });
    expect(r.issues).toEqual([]);
    expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);
  });

  it('places dots by the numbers of both columns, and names the axes', () => {
    const csv = 'city,rain,riders\nA,10,300\nB,40,120\nC,20,260\nD,,5\n';
    const r = chartFromBlock({ kind: 'scatter', data: csv, title: 'Rain and riders' });
    expect(r.issues).toEqual([]);
    expect([r.x, r.y]).toEqual(['rain', ['riders']]);
    expect(r.labels.map((l) => l.text)).toEqual(expect.arrayContaining(['rain', 'riders']));
    const across = [...r.svg.matchAll(/<circle cx="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(across).toHaveLength(3);
    expect(across[0]!).toBeLessThan(across[2]!);
    expect(across[2]!).toBeLessThan(across[1]!);
    expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);
  });

  it('gives words a place each along the axis of a scatter chart', () => {
    const r = chartFromBlock({ kind: 'scatter', data: 'day,rides\nMon,120\nTue,148\n' });
    expect([r.x, r.y]).toEqual(['day', ['rides']]);
    expect(r.issues).toEqual([]);
    expect(r.svg.match(/<circle/g)).toHaveLength(2);
  });
});

describe('what a chart points out', () => {
  const months = 'month,days\nMay,12\nJun,7\nJul,6\nAug,11';
  const block = {
    kind: 'bar',
    data: months,
    title: 'Faster in the trial',
    subtitle: 'Median days, all sites',
    highlight: 'jun | Jul',
    notes: 'Jun: Trial at one site | Jul: Trial at both: day and night',
    lines: '8: Target',
  };
  const said = (svg: string) => textBoxes(svg).map((b) => b.text.replace(/\n/g, ' '));
  const fills = (svg: string) =>
    [...svg.matchAll(/data-row="\d+"[\s\S]*?<path[^>]*fill="([^"]*)"/g)].map((m) => m[1]);

  it('keeps the colour of what is highlighted, and says the rest in words', () => {
    const r = chartFromBlock(block);
    expect(r).toMatchObject({ ok: true, issues: [] });
    expect(fills(r.svg)).toEqual(
      ['back', 'accent', 'accent', 'back'].map((name) => `var(--dc-diagram-${name})`),
    );
    const words = said(r.svg);
    expect(words).toContain('Median days, all sites');
    expect(words).toContain('Target: 8');
    expect(words.some((text) => text.includes('Trial at one site'))).toBe(true);
    // The first colon ends the category; the others are part of the note.
    expect(words.some((text) => text.includes('Trial at both: day and night'))).toBe(true);
  });

  it.each(KINDS.filter((kind) => kind !== 'pie'))('has room for it all in a %s chart', (kind) => {
    const notes = ['May', 'Jun', 'Jul', 'Aug'].map(
      (month) => `${month}: What happened in ${month} is long enough to need a second line`,
    );
    const r = chartFromBlock({
      ...block,
      kind,
      notes: notes.join('|'),
      lines: '8: Low | 12: High',
    });
    expect(r.issues).toEqual([]);
    expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);
    expect(r.svg.match(/data-note=/g)).toHaveLength(4);
    expect(r.svg.match(/data-line=/g)).toHaveLength(2);
  });

  it('puts them on bars that lie down too', () => {
    const data = months.replace(/(May|Jun|Jul|Aug)/g, '$1, as counted by the people on every site');
    const quoted = data.replace(/^((?!month).*),(\d+)$/gm, '"$1",$2');
    const at = 'Jun, as counted by the people on every site';
    const r = chartFromBlock({ ...block, data: quoted, highlight: at, notes: `${at}: The trial` });
    expect(r.issues).toEqual([]);
    expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);
    expect(said(r.svg)).toContain('The trial');
  });

  it('keeps the line from a note to its category off the words of the others', () => {
    const data = 'c,v\n' + ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((c) => `${c},5`).join('\n');
    const notes =
      'a: Twelve words | b: A note that fills its whole width once | c: Another that fills its width';
    const { svg } = chartFromBlock({ kind: 'line', data, notes });
    const ties = [...svg.matchAll(/data-note="[^"]*"><path d="M([\d.]+) ([\d.]+)V([\d.]+)"/g)];
    expect(ties.length).toBeGreaterThan(0);
    const boxes = textBoxes(svg).filter((b) => b.id.startsWith('note'));
    expect(boxes).toHaveLength(3);
    for (const [, x, y0, y1] of ties)
      for (const b of boxes)
        expect(+x! > b.x0 && +x! < b.x1 && b.y0 < +y1! && b.y1 > +y0!).toBe(false);
  });

  const box = (svg: string, text: string) =>
    textBoxes(svg).find((b) => b.text.replace(/\n/g, ' ') === text)!;

  it('has no scale beside bars that say their value', () => {
    const scale = (data: string, kind = 'bar') =>
      chartFromBlock({ kind, data }).labels.filter((l) => l.id.startsWith('axis-y-')).length;
    expect(scale(months)).toBe(0);
    // The parts of a stack do not say theirs.
    expect(scale('m,a,b\nMay,12,3\nJun,7,4', 'stacked-bar')).toBeGreaterThan(2);
  });

  it('has the values of grey bars in them, clear of a line', () => {
    const data = 'h,m\n8,12\n9,24\n10,47\n11,68\n12,44\n13,41\n14,15';
    const valueY = (svg: string, h: string) =>
      Number(new RegExp(`data-label="value-bar-${h}-m" x="[^"]*" y="([^"]*)"`).exec(svg)![1]);
    const top = (svg: string, h: string) =>
      Number(new RegExp(`data-anchor="bar-${h}-m".*?V([\\d.]+)A`).exec(svg)![1]);
    const plain = chartFromBlock({ kind: 'bar', data });
    const marked = chartFromBlock({ kind: 'bar', data, highlight: '10 | 11', lines: '45: Limit' });
    for (const h of ['8', '12', '13']) {
      expect(valueY(plain.svg, h)).toBeLessThan(top(plain.svg, h));
      expect(valueY(marked.svg, h)).toBeGreaterThan(top(marked.svg, h));
    }
    expect(valueY(marked.svg, '11')).toBeLessThan(top(marked.svg, '11'));
    // The line has no gap: it crosses no value.
    expect(marked.svg.match(/data-line="45"><path d="M[^M"]*"/)).not.toBeNull();
  });

  it('puts a note over its bar, once for neighbours with the same words', () => {
    const notes = 'Jun: Trial | Jul: Trial | Aug: Closed';
    const { svg } = chartFromBlock({ ...block, notes });
    expect([...svg.matchAll(/data-note="([^"]*)"/g)].map((m) => m[1])).toEqual([
      'Jun to Jul',
      'Aug',
    ]);
    const [trial, june, july] = [box(svg, 'Trial'), box(svg, '7'), box(svg, '6')];
    expect(trial.y1).toBeLessThanOrEqual(june.y0);
    expect((trial.x0 + trial.x1) / 2).toBeCloseTo((june.x0 + june.x1 + july.x0 + july.x1) / 4, 0);
    // One without room over its bar takes them all under the axis, where they line up.
    const long = `${notes} | May: ${'A longer story about this month '.repeat(6)}`;
    const under = chartFromBlock({ ...block, notes: long });
    expect(layoutProblems(under.svg, under.width, under.height)).toEqual([]);
    expect(box(under.svg, 'Trial').y0).toBeGreaterThan(box(under.svg, 'Jun').y1);
  });

  it('puts the name of a line beside the bars when it has no place among them', () => {
    const names = Array.from({ length: 9 }, (_, i) => `Week ${i + 1},${50 + i}`);
    const r = chartFromBlock({
      kind: 'bar',
      data: `w,v\n${names.join('\n')}`,
      lines: '9: Old way',
    });
    expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);
    expect(box(r.svg, 'Old way: 9').x0).toBeGreaterThan(box(r.svg, 'Week 9').x1);
  });

  it('says the value of a line as it is, also after a long name', () => {
    const line = (lines: string, data = months) =>
      said(chartFromBlock({ kind: 'bar', data, lines }).svg).find((text) => /: |…/.test(text));
    expect(line('7.5: Target')).toBe('Target: 7.5');
    expect(line('8: 8 days')).toBeUndefined();
    expect(line('1250000: Plan', 'm,v\nMay,1500000\nJun,2000000')).toBe('Plan: 1,250,000');
    expect(line(`8: ${'A long name '.repeat(20)} 8`)).toMatch(/…: 8$/);
    expect(line(`${25 / 3}: Average`)).toBe('Average: 8.333');
    expect(line(`8: ${'The target that the board agreed '.repeat(5)}`)).toMatch(
      /^The target.*…: 8$/,
    );
  });

  it('keeps two notes about one bar apart, and does not join points that stand apart', () => {
    const twice = chartFromBlock({ ...block, notes: 'Jun: Trial | Jun: New staff' });
    expect(layoutProblems(twice.svg, twice.width, twice.height)).toEqual([]);
    expect(said(twice.svg)).toContain('Trial New staff');
    const data = 'a,b\n1,5\n9,6\n5,7\n3,2';
    const dots = chartFromBlock({ kind: 'scatter', data, notes: '1: Same | 9: Same' });
    expect(dots.svg.match(/data-note=/g)).toHaveLength(2);
  });

  it('gives the room at the top back when the notes go under the axis', () => {
    const top = (notes: string) => box(chartFromBlock({ ...block, notes }).svg, '12').y0;
    const long = `Jun: ${'A longer story about this month '.repeat(6)}`;
    expect(top(`May: Counted by hand in the first week | ${long}`)).toBe(top(long));
  });

  it('has room for the names of lines, whatever the bars, the notes and the names', () => {
    // The same numbers every time, spread as chance would.
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 150; round++) {
      const n = 2 + next(10);
      const names = Array.from({ length: n }, (_, i) => `${next(2) ? 'Week ' : 'M'}${i + 1}`);
      const values = names.map(() => 1 + next(60));
      const words = ['Trial', 'Closed for the summer', 'Van in garage'];
      const lines = ['Old', 'Target for all', 'Average of the three years before the change came'];
      const r = chartFromBlock({
        kind: 'bar',
        title: 'A chart',
        data: `w,v\n${names.map((name, i) => `${name},${values[i]}`).join('\n')}`,
        notes: names
          .filter(() => next(4) === 0)
          .map((name) => `${name}: ${words[next(3)]}`)
          .join('|'),
        lines: `${1 + next(60)}: ${lines[next(3)]}`,
        highlight: names.filter(() => next(3) === 0).join('|'),
      });
      const problems = layoutProblems(r.svg, r.width, r.height);
      expect({ round, problems }).toEqual({ round, problems: [] });
    }
  });

  it('keeps the names of close lines apart when the bars leave them no room', () => {
    const names = Array.from({ length: 12 }, (_, i) => `Month ${i + 1},${900000 + i}`);
    const lines = '200000: Old | 210000: Target | 1250000: Plan';
    const r = chartFromBlock({ kind: 'bar', data: `m,v\n${names.join('\n')}`, lines });
    expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);
  });

  it('reaches a line that is above every value', () => {
    const r = chartFromBlock({ ...block, lines: '30: Limit' });
    const line = /data-line="30"><path d="M[\d.]+ ([\d.]+)/.exec(r.svg);
    expect(Number(line?.[1])).toBeGreaterThan(0);
    expect(said(r.svg)).toContain('Limit: 30');
  });

  it('draws the chart, and says what it could not find', () => {
    const r = chartFromBlock({ ...block, highlight: 'Dec', notes: 'Dec: x', lines: 'Target' });
    expect(r.ok).toBe(true);
    expect(r.issues.map((issue) => issue.code)).toEqual(['mark', 'mark', 'mark']);
    expect(fills(r.svg)).toEqual(Array(4).fill('var(--dc-diagram-accent)'));
    const pie = chartFromBlock({ ...block, kind: 'pie' });
    expect(pie.issues.map((issue) => issue.message)).toEqual([
      'A pie has no place for notes, lines or shaded parts, so they are left out.',
    ]);
  });

  it('starts a line at zero unless that presses it flat', () => {
    // More points than can say their value, so that there is a scale.
    const lowest = (values: number[]) => {
      const data = `m,v\n${[...values, ...values, ...values, ...values].map((v, i) => `m${i},${v}`).join('\n')}`;
      return said(chartFromBlock({ kind: 'line', data }).svg).filter((t) => /^\d+$/.test(t))[0];
    };
    expect(lowest([6, 13, 9])).toBe('0');
    expect(lowest([96, 98, 97])).not.toBe('0');
  });
});

describe('lines that say what they are', () => {
  const temperatures =
    'Minutes,South,North\n40,71,74\n60,69,73\n80,66,74\n100,63,72\n120,59,73\n140,56,74\n160,54,72\n180,51,73';
  const ids = (svg: string) => [...svg.matchAll(/data-label="([^"]*)"/g)].map((m) => m[1]!);

  it('names a line at its end and says every value, without a legend or a scale', () => {
    const { svg } = chartFromBlock({ kind: 'line', data: temperatures });
    expect(ids(svg).filter((id) => id.startsWith('value-'))).toHaveLength(16);
    expect(ids(svg).some((id) => id.startsWith('axis-y'))).toBe(false);
    const boxes = textBoxes(svg);
    const end = boxes.find((b) => b.text === 'North')!;
    const point = /data-x="180" data-series="North"[\s\S]*?cx="([\d.]+)"/.exec(svg);
    expect(end.x0).toBeGreaterThan(Number(point?.[1]));
    // Numbers on their own say nothing: the column is named under them.
    expect(boxes.some((b) => b.text === 'Minutes')).toBe(true);
  });

  it('does not name a column of years, and goes back to a legend and a scale when it must', () => {
    const years = chartFromBlock({ kind: 'line', data: 'Year,v\n2024,1\n2025,3\n2026,2' });
    expect(textBoxes(years.svg).some((b) => b.text === 'Year')).toBe(false);
    const close = chartFromBlock({ kind: 'line', data: 'm,a,b,c\nx,1,9,5\ny,5,5.01,5.02\n' });
    expect(ids(close.svg).some((id) => id.startsWith('axis-y'))).toBe(true);
    expect(layoutProblems(close.svg, close.width, close.height)).toEqual([]);
  });

  it('shows where zero is, and has a legend when two lines end at one place', () => {
    const { svg } = chartFromBlock({ kind: 'line', data: 'm,v\na,-5\nb,10\nc,0' });
    const zero = /data-x="c"[\s\S]*?cy="([\d.]+)"/.exec(svg)![1];
    const line = /<line [^>]*?y1="([\d.]+)"/.exec(svg)![1];
    expect(Math.abs(Number(line) - Number(zero))).toBeLessThan(1);
    const same = chartFromBlock({ kind: 'line', data: 'm,A,B\na,10,90\nb,20,70\nc,50,50' });
    expect(same.svg).toMatch(/data-legend="A"><line/);
  });

  it('puts a note at its point when the chart is about one line, and else under the axis', () => {
    const block = { kind: 'line', data: temperatures, notes: '120: Too cold from here' };
    const bottom = (svg: string) => textBoxes(svg).find((b) => b.text === '120')!.y0;
    const note = (svg: string) => textBoxes(svg).find((b) => b.text === 'Too cold from here')!;
    const about = chartFromBlock({ ...block, highlight: 'South' }).svg;
    expect(note(about).y1).toBeLessThan(bottom(about));
    const both = chartFromBlock(block).svg;
    expect(note(both).y0).toBeGreaterThan(bottom(both));
    // The one line that counts is in the accent, whatever its place among the columns.
    const north = chartFromBlock({ ...block, highlight: 'North' }).svg;
    expect(north).toMatch(/data-anchor="line-North"[^>]*stroke="var\(--dc-diagram-accent\)"/);
  });
});

describe('shaded parts', () => {
  const block = {
    x: 'Week',
    data: 'Week,South,North\nJan 4,54,58\nJan 11,55,88\nJan 18,51,86\nJan 25,56,97',
  };
  const texts = (svg: string) => textBoxes(svg).map((b) => b.text.replace(/\n/g, ' '));

  it.each(KINDS.filter((kind) => kind !== 'pie'))(
    'shades values and categories in a %s chart',
    (kind) => {
      const zones = 'bad below 60: Too few | Jan 11 to Jan 25: Trial';
      const r = chartFromBlock({ ...block, kind, zones, highlight: 'North' });
      expect(r.issues).toEqual([]);
      expect(r.svg.match(/data-zone=/g)).toHaveLength(2);
      expect(texts(r.svg)).toContain('Trial');
      // The edge is said, since nothing else in the chart says it.
      expect(texts(r.svg)).toContain('Too few (below 60)');
      expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);
    },
  );

  it('shades the values that it names', () => {
    const { svg } = chartFromBlock({
      ...block,
      kind: 'line',
      y: 'South',
      zones: 'bad below 55: Low',
    });
    const shade =
      /data-zone="Low"[^>]*? y="([\d.]+)"/.exec(svg) ??
      /data-zone="Low"[^>]*y="([\d.]+)"/.exec(svg);
    const y = (week: string) =>
      Number(new RegExp(`data-x="${week}"[\\s\\S]*?cy="([\\d.]+)"`).exec(svg)?.[1]);
    expect(Number(shade?.[1])).toBeCloseTo(y('Jan 11'), 0);
    const colour = (week: string) =>
      new RegExp(`data-x="${week}"[\\s\\S]*?r="5" fill="([^"]*)"`).exec(svg)?.[1];
    expect(colour('Jan 18')).toBe('var(--dc-diagram-series-8)');
    expect(colour('Jan 11')).toBe('var(--dc-diagram-accent)');
  });

  it('reads times, numbers that are categories and names with "to" in them', () => {
    const zones = (data: string, text: string) => {
      const r = chartFromBlock({ kind: 'line', data, zones: text });
      expect(r.issues).toEqual([]);
      return [...r.svg.matchAll(/<rect[^>]*?x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g)].map(
        (m) => [Number(m[1]), Number(m[1]) + Number(m[2])],
      )[0]!;
    };
    const day = 't,v\n9:00,1\n10:00,4\n11:00,2\n12:00,3';
    const [a, b] = zones(day, '10:00 to 11:00: Break: long');
    expect(b! - a!).toBeGreaterThan(200);
    expect(b! - a!).toBeLessThan(500);
    const [c, d] = zones('n,v\n1,10\n2,40\n3,20', '1 to 2: Start');
    expect(d! - c!).toBeLessThan(600);
    zones('n,v\nBack to front,10\nTop to toe,40\nx,20', 'Back to front to Top to toe: Moves');
  });

  it('shades the gap between two lines, with its words in the widest place', () => {
    const r = chartFromBlock({ ...block, kind: 'line', zones: 'north to South: Twice as many' });
    expect(r.issues).toEqual([]);
    const d = /<path[^>]*data-zone="Twice as many"[^>]*>/.exec(r.svg)![0];
    // There and back again: four points on each line.
    expect(/ d="([^"]*)"/.exec(d)![1]!.match(/[ML]/g)).toHaveLength(8);
    expect(d).toContain('var(--dc-diagram-accent)');
    const words = textBoxes(r.svg).find((b) => b.text === 'Twice as many')!;
    expect(words.x0).toBeGreaterThan(r.width / 2);
    expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);

    const bad = chartFromBlock({ ...block, kind: 'line', zones: 'bad South to North: Too many' });
    expect(/<path[^>]*data-zone="Too many"[^>]*>/.exec(bad.svg)![0]).toContain('series-8');
  });

  it('leaves a hole in the gap where a value is missing, and finds room for words that do not fit', () => {
    const data =
      'Week,South,North\nJan 4,54,58\nJan 11,55,60\nJan 18,,86\nJan 25,56,60\nFeb 1,57,60';
    const zones = 'South to North: Hardly any difference between the two';
    const r = chartFromBlock({ kind: 'line', data, zones });
    const d = /<path[^>]*data-zone="Hardly[^>]*>/.exec(r.svg)![0];
    expect(/ d="([^"]*)"/.exec(d)![1]!.match(/M/g)).toHaveLength(2);
    expect(texts(r.svg)).toContain('Hardly any difference between the two');
    expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);
  });

  it('says when two lines have no gap to shade, and cuts words that are longer than the chart', () => {
    const apart = 'Week,A,B\nJan 4,10,\nJan 11,,40\nJan 18,14,\nJan 25,,60';
    const none = chartFromBlock({ kind: 'line', data: apart, zones: 'A to B: More' });
    expect(none.issues.map((i) => i.message).join()).toContain('no gap to shade');
    const long = 'A sentence that goes on and on about the two of them '.repeat(4).trim();
    const r = chartFromBlock({ ...block, kind: 'line', zones: `South to North: ${long}` });
    expect(layoutProblems(r.svg, r.width, r.height)).toEqual([]);
  });

  it('shades values between two numbers that are columns too', () => {
    const data = 'Day,10,50\nMon,12,40\nTue,14,45';
    const r = chartFromBlock({ kind: 'line', data, y: '10,50', zones: '10 to 50: Normal' });
    expect(r.svg).toMatch(/<rect[^>]*data-zone="Normal"|data-zone="Normal"[^>]*><rect/);
  });

  it.each(['bar', 'area'])('says that only a line chart shades a gap, for a %s chart', (kind) => {
    const r = chartFromBlock({ ...block, kind, zones: 'South to North: More' });
    expect(r.ok).toBe(true);
    expect(r.issues.map((i) => i.message).join()).toContain('Only a line chart shades the gap');
    expect(r.svg).not.toContain('data-zone');
  });

  it('writes the name of the line that counts in its colour', () => {
    const r = chartFromBlock({ ...block, kind: 'line', highlight: 'North' });
    const name = (series: string) =>
      new RegExp(`<text[^>]*>(?:<tspan[^>]*>)?${series}<`).exec(r.svg)?.[0] ?? '';
    expect(name('North')).toContain('accent-ink');
    expect(name('South')).not.toContain('accent-ink');
  });

  it('says what it could not shade', () => {
    const r = chartFromBlock({ ...block, kind: 'line', zones: 'below: Low | Jun to Jul: Trial' });
    expect(r.ok).toBe(true);
    expect(r.issues).toHaveLength(2);
    expect(r.issues[0]!.message).toContain('"below: Low" does not');
  });

  it('says an edge once, also when it is long, and never shades what it does not name', () => {
    const bars = { kind: 'bar', data: 'm,v\na,900\nb,1500' };
    expect(texts(chartFromBlock({ ...bars, zones: 'bad below 1200: Low' }).svg)).toContain(
      'Low (below 1,200)',
    );
    expect(texts(chartFromBlock({ ...bars, lines: '1200: Goal of 1,200' }).svg)).toContain(
      'Goal of 1,200',
    );
    expect(texts(chartFromBlock({ ...bars, lines: '200: Goal of 1,200' }).svg)).toContain(
      'Goal of 1,200: 200',
    );
    expect(texts(chartFromBlock({ ...bars, lines: '30: 30-day average' }).svg)).toContain(
      '30-day average: 30',
    );
    expect(texts(chartFromBlock({ ...bars, lines: '5: Up from -5' }).svg)).toContain(
      'Up from -5: 5',
    );
    // Values that the chart has can be shaded, also when one end happens to be a category.
    const scores = { kind: 'line', data: 'age,score\n20,35\n40,55\n65,70' };
    expect(texts(chartFromBlock({ ...scores, zones: '40 to 60: Fine' }).svg)).toContain(
      'Fine (40 to 60)',
    );
    // Rows of a scatter chart are in any order.
    const dots = chartFromBlock({
      kind: 'scatter',
      data: 'x,v\n1,5\n10,6\n3,7\n20,8',
      zones: '1 to 3: Early',
    }).svg;
    const [, x, w] = /data-zone="Early"><rect x="([\d.]+)"[^>]*? width="([\d.]+)"/.exec(dots)!;
    const ten = /data-x="10"[\s\S]*?cx="([\d.]+)"/.exec(dots)![1];
    expect(Number(x) + Number(w)).toBeLessThan(Number(ten));
    // A year that is not there is not a value either.
    const years = 'Year,v\n2020,4\n2021,5\n2022,6';
    const r = chartFromBlock({ kind: 'line', data: years, zones: '2019 to 2021: Test' });
    expect(r.issues).toHaveLength(1);
    expect(r.svg).not.toContain('data-zone');
  });

  it('has room for every name, whatever the chart', () => {
    let seed = 11;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const words = ['Trial', 'Closed for the summer', 'Too cold to hand over at the door'];
    for (let round = 0; round < 300; round++) {
      const n = 2 + next(11);
      const names = Array.from({ length: n }, (_, i) => `${next(3) ? 'W' : 'Week '}${i + 1}`);
      const series = ['South round', 'North: trial with the oven', 'All'].slice(0, 1 + next(3));
      const rows = names.map((name) => [name, ...series.map(() => 20 + next(60))].join(','));
      const [from, to] = [next(n), next(n)].sort((a, b) => a - b);
      const zones = [
        `${names[from!]} to ${names[to!]}: ${words[next(3)]}`,
        ...(next(2) ? [`${names[next(n)]}: ${words[next(3)]}`] : []),
        ...(next(2)
          ? [`${next(2) ? 'bad below' : 'good above'} ${10 + next(80)}: ${words[next(3)]}`]
          : []),
      ];
      const kind = KINDS.filter((k) => k !== 'pie')[next(5)]!;
      const r = chartFromBlock({
        kind,
        title: 'A chart',
        data: `w,${series.join(',')}\n${rows.join('\n')}`,
        zones: zones.slice(next(2)).join('|'),
        notes: next(2) ? `${names[next(n)]}: ${words[next(3)]}` : '',
        lines: next(3) ? '' : `${20 + next(60)}: Goal`,
        highlight: next(2) ? series[next(series.length)] : '',
      });
      const problems = layoutProblems(r.svg, r.width, r.height);
      expect({ round, kind, problems }).toEqual({ round, kind, problems: [] });
    }
  });

  it('finds a column that has a comma in its name', () => {
    const r = chartFromBlock({ kind: 'bar', data: 'w,"Hot, now",b\nx,1,2', y: 'Hot, now,b' });
    expect(r).toMatchObject({ issues: [], y: ['Hot, now', 'b'] });
  });
});
