import { describe, expect, it } from 'vitest';
import { chartFromBlock, plainChart } from '../src/chart.js';

const data = 'Month,North,East\nJan,$12,22\nFeb,$15,18\nMar,n/a,16\nApr,$22,12';
const one = 'Month,Boats\nJan,12\nFeb,15\nMar,9';

describe('plainChart', () => {
  it('has the columns, colours and size of the picture', () => {
    const plain = plainChart({ kind: 'line', data, title: 'Two', lines: '20: Limit' })!;
    const drawn = chartFromBlock({ kind: 'line', data, title: 'Two', lines: '20: Limit' });
    expect(plain).toMatchObject({
      kind: 'line',
      title: 'Two',
      x: 'Month',
      categories: ['Jan', 'Feb', 'Mar', 'Apr'],
      series: [
        { name: 'North', values: [12, 15, null, 22], format: { prefix: '$' } },
        { name: 'East', values: [22, 18, 16, 12] },
      ],
      lines: [{ value: 20, name: 'Limit: $20' }],
      width: drawn.width,
      height: drawn.height,
    });
    const [north, east] = plain.series;
    expect(north!.colour).toMatch(/^[0-9A-F]{6}$/);
    expect(north!.colour).not.toBe(east!.colour);
  });

  it('greys what is not highlighted, and says when bars go across', () => {
    const [boats] = plainChart({ data: one, highlight: 'Feb' })!.series;
    const [jan, feb, mar] = boats!.colours!;
    expect(jan).toBe(mar);
    expect(feb).not.toBe(jan);
    expect(plainChart({ data: one })!.series[0]!.colours).toBeUndefined();
    expect(plainChart({ data: one })!.isAcross).toBeUndefined();
    const long = one.replace(
      'Jan',
      'A name that is far too long to stand under a single bar of these',
    );
    expect(plainChart({ data: long })!.isAcross).toBe(true);
  });

  it('has the slices of a pie, the small ones together', () => {
    const rows = Array.from({ length: 12 }, (_, i) => `Kind ${i},${20 - i}`).join('\n');
    const pie = plainChart({ kind: 'pie', data: `Kind,Trips\n${rows}\nNone,0` })!;
    expect(pie.categories).toHaveLength(8);
    expect(pie.categories.at(-1)).toBe('Other');
    expect(new Set(pie.series[0]!.colours).size).toBe(8);
  });

  it('is nothing for what other programs have no mark for', () => {
    expect(plainChart({ data: one, notes: 'Feb: Storm' })).toBeNull();
    expect(plainChart({ data: one, zones: 'below 10: Too few' })).toBeNull();
    expect(plainChart({ data: '' })).toBeNull();
    expect(plainChart({ kind: 'scatter', data: one })).toBeNull();
    expect(plainChart({ kind: 'line', data: one, highlight: 'Feb' })).toBeNull();
    expect(plainChart({ kind: 'scatter', data: 'Age,Price\n1,30\n,50\n2,20' })!.categories).toEqual(
      [1, 2],
    );
  });
});
