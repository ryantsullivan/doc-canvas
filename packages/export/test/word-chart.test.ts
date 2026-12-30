import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '@doc-canvas/core';
import { exportDocx, type WordChart } from '../src/index.js';
import {
  canWordDraw,
  chartWorkbook,
  chartXml,
  numberFormat,
  scaleFormat,
} from '../src/word-chart.js';

const months = ['Jan', 'Feb', 'Mar', 'Apr'];
const series = (name: string, values: (number | null)[]) => ({
  name,
  values,
  format: { prefix: '$' },
  colour: '257DE0',
});
const chart = (more: Partial<WordChart> = {}): WordChart => ({
  kind: 'bar',
  title: 'Boats & "trains"',
  x: 'Month',
  categories: months,
  series: [series('Boats', [12, 15, 9, 22])],
  width: 600,
  height: 260,
  ...more,
});
const KINDS: WordChart['kind'][] = ['bar', 'stacked-bar', 'line', 'area', 'scatter', 'pie'];

/** The elements in the order of the schema. Word calls a file corrupt where they are in another. */
const ORDER: Record<string, string> = {
  chartSpace: 'date1904 roundedCorners chart spPr txPr externalData',
  chart: 'title autoTitleDeleted plotArea legend plotVisOnly dispBlanksAs',
  title: 'tx layout overlay',
  plotArea: 'layout barChart areaChart scatterChart pieChart lineChart catAx valAx valAx spPr',
  barChart: 'barDir grouping varyColors ser gapWidth overlap axId',
  areaChart: 'grouping varyColors ser axId',
  lineChart: 'grouping varyColors ser marker axId',
  scatterChart: 'scatterStyle varyColors ser axId',
  pieChart: 'varyColors ser firstSliceAng',
  ser: 'idx order tx spPr invertIfNegative marker dPt dLbls cat val xVal yVal smooth',
  dPt: 'idx invertIfNegative marker bubble3D spPr',
  marker: 'symbol size spPr',
  dLbls:
    'dLbl numFmt spPr txPr dLblPos showLegendKey showVal showCatName showSerName showPercent showBubbleSize separator showLeaderLines',
  dLbl: 'idx delete numFmt spPr txPr dLblPos showLegendKey showVal showCatName showSerName showPercent showBubbleSize',
  catAx:
    'axId scaling delete axPos title numFmt majorTickMark minorTickMark tickLblPos spPr txPr crossAx crosses auto lblAlgn lblOffset noMultiLvlLbl',
  valAx:
    'axId scaling delete axPos majorGridlines title numFmt majorTickMark minorTickMark tickLblPos spPr txPr crossAx crosses crossBetween',
  scaling: 'orientation max min',
  legend: 'legendPos legendEntry overlay txPr',
};

/** Reads the elements, and checks that each closes and that those in it are in order. */
function expectSound(xml: string) {
  const open: { name: string; inside: string[] }[] = [];
  const close = ({ name, inside }: { name: string; inside: string[] }) => {
    const order = name.startsWith('c:') ? ORDER[name.slice(2)]?.split(' ') : undefined;
    if (!order) return;
    let at = 0;
    for (const child of inside.map((n) => n.slice(2))) {
      const next = order.indexOf(child, at);
      expect(next, `${child} in ${name}, after ${order[at]}`).toBeGreaterThanOrEqual(0);
      at = next;
    }
  };
  for (const [, end, name, rest] of xml.matchAll(/<(\/?)([a-z]+:?\w*)([^>]*)>/gi)) {
    if (!end) {
      open.at(-1)?.inside.push(name!);
      const element = { name: name!, inside: [] };
      if (rest!.endsWith('/')) close(element);
      else open.push(element);
    } else {
      const last = open.pop()!;
      expect(last.name).toBe(name);
      close(last);
    }
  }
  expect(open).toEqual([]);
}

describe('charts that Word draws', () => {
  it('writes each kind in the order that Word asks for', () => {
    for (const kind of KINDS)
      for (const isAcross of [false, true])
        for (const more of [
          {},
          { series: [series('A', [1, null, -3, 4]), series('B', [2, 2, 2, 2])], subtitle: 'All' },
          { lines: [{ value: 30, name: 'Limit' }] },
          {
            series: [
              { ...series('A', [90, 1, 5, 4]), colours: ['E5E4E1', 'F47230', 'FFFFFF', '000000'] },
            ],
          },
        ]) {
          const categories = kind === 'scatter' ? [1, 2, 3, null] : months;
          const xml = chartXml(chart({ kind, categories, isAcross, ...more }));
          expectSound(xml);
          expect(xml).not.toMatch(/undefined|NaN|null|Infinity/);
        }
  });

  it('puts the chart, its numbers and what links them in the file', async () => {
    const md = ['one', 'two', 'three']
      .map((title) => `:::chart{type=bar title="${title}"}\n\`\`\`csv\na,b\nc,1\n\`\`\`\n:::\n`)
      .join('\n');
    const files = unzipSync(
      await exportDocx({
        path: 'a.md',
        ...parseMarkdown(md),
        // The second one has something that Word cannot draw. Rows of a file can have anything in them.
        wordChart: ({ title }) =>
          title === 'two'
            ? null
            : chart({ title: String(title), categories: ['J\u000ban', 'Feb', 'Mar', 'Apr'] }),
      }),
    );
    const text = (path: string) => strFromU8(files[path]!);
    const document = text('word/document.xml');
    const ids = [...document.matchAll(/<c:chart [^>]*r:id="([^"]+)"/g)].map((m) => m[1]!);
    expect(ids).toHaveLength(2);
    expect(document).toContain('two');
    for (const [i, id] of ids.entries()) {
      const target = new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`).exec(
        text('word/_rels/document.xml.rels'),
      )![1]!;
      expect(text(`word/${target}`)).toContain(['one', 'three'][i]);
      expect(text(`word/${target}`)).toContain('<c:v>J an</c:v>');
      expect(text('[Content_Types].xml')).toContain(`PartName="/word/${target}"`);
      const links = text(`word/${target.replace('charts/', 'charts/_rels/')}.rels`);
      const workbook = /Target="\.\.\/([^"]+)"/.exec(links)![1]!;
      const sheet = strFromU8(unzipSync(files[`word/${workbook}`]!)['xl/worksheets/sheet1.xml']!);
      expect([...sheet.matchAll(/<c r="(\w+)"/g)].map((m) => m[1])).toEqual([
        'A1',
        'B1',
        'A2',
        'B2',
        'A3',
        'B3',
        'A4',
        'B4',
        'A5',
        'B5',
      ]);
    }
    expect(text('[Content_Types].xml')).toContain('Extension="xlsx"');
  });

  it('starts the scale of bars at zero, however close the values are', () => {
    const close = [series('A', [96, 97, 98, 99])];
    expect(chartXml(chart({ series: close }))).toContain('<c:min val="0"/>');
    expect(chartXml(chart({ series: [series('A', [-9, -8, -9, -8])] }))).toContain(
      '<c:max val="0"/>',
    );
    expect(chartXml(chart({ kind: 'line', series: close }))).not.toContain('<c:min ');
  });

  it('leaves a line to the picture when its name would cover something', () => {
    const at = (value: number, name: string, more: Partial<WordChart> = {}) =>
      canWordDraw(chart({ lines: [{ value, name }], ...more }));
    expect(at(40, 'Limit: 40')).toBe(true);
    // Every bar is higher than the line.
    expect(at(5, 'Limit: 5', { series: [series('A', [50, 60, 55, 52])] })).toBe(false);
    expect(at(40, 'A name that is much longer than the chart is wide '.repeat(3))).toBe(false);
    expect(at(40, 'Limit', { isAcross: true })).toBe(false);
    expect(at(40, 'Limit', { kind: 'scatter' })).toBe(false);
    expect(canWordDraw(chart({ categories: [] }))).toBe(false);
  });

  it('writes numbers as the canvas does', () => {
    const dollars = { prefix: '$' };
    expect(numberFormat({ ...dollars, decimals: 2 }, [900])).toBe('"$"#,##0.00');
    expect(numberFormat({ suffix: '%', decimals: 1 }, [90, null])).toBe('#,##0.0"%"');
    expect(numberFormat({}, [1.5, 2])).toBe('#,##0.0');
    // $250K, $300K and $900.
    expect(numberFormat(dollars, [250_000, 300_000, 900])).toBe('[>=1000]"$"#,##0,"K";"$"#,##0');
    expect(numberFormat({}, [3_100_000, 42_500])).toBe(
      '[>=1000000]#,##0.0,,"M";[>=1000]#,##0.0,"K";#,##0',
    );
    expect(numberFormat({}, [-250_000, 100])).toBe('#,##0,"K";-#,##0,"K";0');
  });

  it('never says the same number twice on a scale', () => {
    // Up to two, Word goes in steps of a half.
    expect(scaleFormat({ prefix: '$' }, 0, 2)).toBe('"$"General');
    expect(scaleFormat({}, 0, 8000)).toBe('#,##0');
    expect(scaleFormat({}, 5000, 5004)).toBe('#,##0.0');
    expect(scaleFormat({}, 0, 250_000)).toBe('[>=1000]#,##0,"K";General');
    expect(scaleFormat({}, 0, 1_500_000)).toBe('[>=1000000]#,##0.0,,"M";[>=1000]#,##0,"K";General');
  });

  it('says the values where they have room, and else has a scale', () => {
    const isSaid = (more: Partial<WordChart>) => !chartXml(chart(more)).includes('majorGridlines');
    expect(isSaid({})).toBe(true);
    const year = Array.from({ length: 12 }, (_, i) => `M${i}`);
    const long = {
      ...series(
        'A',
        year.map(() => 12345.67),
      ),
      format: { prefix: '$', decimals: 2 },
    };
    expect(isSaid({ categories: year, series: [long] })).toBe(false);
    expect(
      isSaid({
        categories: year,
        series: [
          series(
            'A',
            year.map(() => 12),
          ),
        ],
      }),
    ).toBe(true);
    expect(isSaid({ width: 90 })).toBe(false);
  });

  it('writes what stacks add up to, also in the workbook', () => {
    const stacks = chart({
      kind: 'stacked-bar',
      series: [series('A', [0.1, 2, 3, null]), series('B', [0.2, 4, 5, 6])],
      lines: [{ value: 12, name: 'Goal: 12' }],
    });
    const total = chartXml(stacks).split('<c:v>Total</c:v>')[1]!.split('<c:val>')[1]!;
    expect(total).toContain('<c:pt idx="0"><c:v>0.3</c:v>');
    expect(total).not.toContain('<c:pt idx="3">');
    const sheet = unzipSync(chartWorkbook(stacks))['xl/worksheets/sheet1.xml']!;
    expect(strFromU8(sheet)).toContain('<c r="E3" s="4"><f>SUM(B3:C3)</f><v>6</v></c>');
    expect(canWordDraw(stacks)).toBe(true);
    expect(canWordDraw({ ...stacks, lines: [], isAcross: true })).toBe(false);
  });

  it('marks a point between two gaps, which no line goes to', () => {
    const values = months.concat(months, months).map((_, i) => ([5, 7].includes(i) ? null : i));
    const xml = chartXml(
      chart({
        kind: 'line',
        categories: values.map((_, i) => `M${i}`),
        series: [series('A', values)],
      }),
    );
    expect(xml.match(/<c:dPt><c:idx val="(\d+)"/g)).toEqual(['<c:dPt><c:idx val="6"']);
  });

  it('leaves to the picture what Word would draw wrong', () => {
    const can = (more: Partial<WordChart>) => canWordDraw(chart(more));
    expect(can({ kind: 'area' })).toBe(true);
    expect(can({ kind: 'area', series: [series('A', [1, null, 2, 3])] })).toBe(false);
    expect(
      can({ categories: ['a'], series: [series('A', [1])], lines: [{ value: 3, name: 'x' }] }),
    ).toBe(false);
    expect(can({ kind: 'pie', series: [series('A', [50, 15, 32, 3])] })).toBe(true);
    expect(can({ kind: 'pie', series: [series('A', [50, 46, 2, 2])] })).toBe(false);
    expect(can({ isAcross: true, height: 40 })).toBe(false);
  });

  it('has a line on the other side of zero on the scale', () => {
    const xml = chartXml(
      chart({ series: [series('A', [-9, -8, -9, -8])], lines: [{ value: 5, name: 'T' }] }),
    );
    expect(xml).not.toContain('<c:max ');
  });
});
