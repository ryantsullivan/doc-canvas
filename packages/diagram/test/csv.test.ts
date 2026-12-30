import { describe, expect, it } from 'vitest';
import { formatValue, parseCell, parseCsv, readCsv } from '../src/csv.js';

describe('parseCsv', () => {
  it('reads the header and rows', () => {
    expect(parseCsv('a,b\nx,1\ny,2')).toEqual([
      { a: 'x', b: 1 },
      { a: 'y', b: 2 },
    ]);
  });

  it('handles quotes, escaped quotes, commas and line breaks inside quotes', () => {
    const rows = parseCsv('name,note\n"Smith, Jo","said ""hi"""\n"two\nlines",ok');
    expect(rows).toEqual([
      { name: 'Smith, Jo', note: 'said "hi"' },
      { name: 'two\nlines', note: 'ok' },
    ]);
  });

  it('handles CRLF, a byte order mark and blank trailing lines', () => {
    const rows = parseCsv('\ufeffa,b\r\n1,2\r\n3,4\r\n\r\n\r\n');
    expect(rows).toEqual([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
  });

  it('makes empty cells null and pads short rows', () => {
    expect(parseCsv('a,b,c\n1,,\n2')).toEqual([
      { a: 1, b: null, c: null },
      { a: 2, b: null, c: null },
    ]);
  });

  it('reads "n/a" and the like as no number, but only beside numbers', () => {
    expect(parseCsv('a,b,c\n1,2,n/a\n2,n/a,-\nn/a,TBD,x\n3,–,y')).toEqual([
      { a: 1, b: 2, c: 'n/a' },
      { a: 2, b: null, c: '-' },
      { a: 'n/a', b: null, c: 'x' },
      { a: 3, b: null, c: 'y' },
    ]);
    expect(parseCsv('a,b\n1,2\n2,about 3')[1]).toEqual({ a: 2, b: 'about 3' });
  });

  it('names blank and repeated headers', () => {
    expect(readCsv('a,,a\n1,2,3').columns).toEqual(['a', 'column 2', 'a 2']);
  });

  it('returns no rows for empty text', () => {
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('a,b\n')).toEqual([]);
  });
});

describe('parseCell', () => {
  it.each([
    ['1,234', 1234],
    ['1,234.50', 1234.5],
    ['$1,200', 1200],
    ['-$1,200', -1200],
    ['($1,200)', -1200],
    ['€12', 12],
    ['12.5%', 12.5],
    ['-3', -3],
    ['.5', 0.5],
    ['1e3', 1000],
    ['0.25', 0.25],
  ])('reads %s as %d', (raw, value) => {
    expect(parseCell(raw).value).toBe(value);
  });

  it.each(['abc', '12 apples', '1,23', '007', 'Q1', '2024-01-05', '--1', '$'])(
    'keeps %s as text',
    (raw) => {
      expect(parseCell(raw).value).toBe(raw);
    },
  );

  it('remembers the unit and decimals', () => {
    expect(parseCell('$1,200.50')).toMatchObject({ prefix: '$', suffix: '', decimals: 2 });
    expect(parseCell('12.5%')).toMatchObject({ prefix: '', suffix: '%', decimals: 1 });
  });
});

describe('readCsv formats', () => {
  it('keeps each numeric column’s unit', () => {
    const t = readCsv('m,rev,share,n\nJan,"$1,000",10%,3\nFeb,"$2,500.5",12.5%,4');
    expect(t.formats.rev).toEqual({ prefix: '$', suffix: '', decimals: 1 });
    expect(t.formats.share).toEqual({ prefix: '', suffix: '%', decimals: 1 });
    expect(t.formats.n).toEqual({ prefix: '', suffix: '', decimals: 0 });
    expect(t.formats.m).toBeUndefined();
  });
});

describe('formatValue', () => {
  it('writes numbers in their unit', () => {
    expect(formatValue(1200, { prefix: '$' })).toBe('$1,200');
    expect(formatValue(-1200, { prefix: '$' })).toBe('-$1,200');
    expect(formatValue(12.5, { suffix: '%' })).toBe('12.5%');
    expect(formatValue(12, { suffix: '%', decimals: 1 })).toBe('12.0%');
    expect(formatValue(0.333333)).toBe('0.33');
  });

  it('compacts large numbers', () => {
    expect(formatValue(12500, {}, { compact: true })).toBe('12.5K');
    expect(formatValue(2_000_000, { prefix: '$' }, { compact: true })).toBe('$2M');
    expect(formatValue(999, {}, { compact: true })).toBe('999');
    expect(formatValue(3.2e9, {}, { compact: true })).toBe('3.2B');
  });
});
