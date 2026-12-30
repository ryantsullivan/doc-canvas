/**
 * CSV for charts: RFC 4180 records, a header line, and cells read as numbers where they are written
 * as numbers (with thousands separators, a leading currency sign or a trailing %). The unit a column
 * is written in is kept in its format, so a chart prints "$1,200" and "12%" as the CSV did.
 */
import type { Row } from './kit/context.js';

/** How a numeric column is written: the unit around the number and its decimal places. */
export interface ColumnFormat {
  /** Written before the number, such as "$". */
  prefix: string;
  /** Written after the number, such as "%". */
  suffix: string;
  /** The most decimal places any cell in the column was written with (at most 3). */
  decimals: number;
}

export interface CsvTable {
  /** Column names from the header line, made unique and never empty. */
  columns: string[];
  rows: Row[];
  /** The format of each column that holds numbers. */
  formats: Record<string, ColumnFormat>;
}

/** What people write in a cell of a column of numbers that has none yet, or that has none. */
const NO_NUMBER =
  /^(?:n\.?\/?a\.?|#n\/a|tb[dcas]|none|null|nil|nan|unknown|pending|missing|[-\u2010-\u2015\u2212]+|\.{2,}|\u2026|\?+)$/i;

/** Parse CSV text into rows keyed by the header line. */
export function parseCsv(text: string): Row[] {
  return readCsv(text).rows;
}

/** Parse CSV text into its columns, rows and the format of each numeric column. */
export function readCsv(text: string): CsvTable {
  const records = parseRecords(text);
  const header = records.shift() ?? [];
  const columns = uniqueNames(header);
  const units = new Map<string, { prefix: Map<string, number>; suffix: Map<string, number> }>();
  const decimals = new Map<string, number>();
  const rows: Row[] = records.map((rec) => {
    const row: Row = {};
    columns.forEach((col, i) => {
      const cell = parseCell(rec[i] ?? '');
      row[col] = cell.value;
      if (typeof cell.value !== 'number') return;
      const u = units.get(col) ?? { prefix: new Map(), suffix: new Map() };
      u.prefix.set(cell.prefix, (u.prefix.get(cell.prefix) ?? 0) + 1);
      u.suffix.set(cell.suffix, (u.suffix.get(cell.suffix) ?? 0) + 1);
      units.set(col, u);
      decimals.set(col, Math.max(decimals.get(col) ?? 0, cell.decimals));
    });
    return row;
  });
  const formats: Record<string, ColumnFormat> = {};
  for (const [col, u] of units) {
    // Beside numbers, "n/a" and the like stand for a number that is not there: a gap, as an empty cell is.
    // The first column names the rows, so its words stay.
    const words = col === columns[0] ? [] : rows.filter((row) => typeof row[col] === 'string');
    if (words.every((row) => NO_NUMBER.test(row[col] as string)))
      for (const row of words) row[col] = null;
    formats[col] = {
      prefix: commonest(u.prefix),
      suffix: commonest(u.suffix),
      decimals: Math.min(3, decimals.get(col) ?? 0),
    };
  }
  return { columns, rows, formats };
}

/** Split CSV text into records of fields (RFC 4180), dropping blank lines. */
export function parseRecords(text: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const out: string[][] = [];
  let rec: string[] = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  let wasQuotedRecord = false;
  const endField = () => {
    rec.push(wasQuoted ? field : field.trim());
    field = '';
    wasQuoted = false;
  };
  const endRecord = () => {
    endField();
    if (!(rec.length === 1 && rec[0] === '' && !wasQuotedRecord)) out.push(rec);
    rec = [];
    wasQuotedRecord = false;
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field.trim() === '') {
      quoted = true;
      wasQuoted = true;
      wasQuotedRecord = true;
      field = '';
    } else if (ch === ',') endField();
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRecord();
    } else field += ch;
  }
  if (field !== '' || rec.length > 0 || wasQuoted) endRecord();
  return out;
}

export interface Cell {
  value: number | string | null;
  prefix: string;
  suffix: string;
  decimals: number;
}

const CURRENCY = '$€£¥₹₩₽₺₪';
const NUMBER = new RegExp(
  `^([-+\u2212]?)\\s*([${CURRENCY}]?)\\s*([-+\u2212]?)((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.(\\d+))?|\\.(\\d+))\\s*(%?)$`,
);
const SCIENTIFIC = /^[-+]?(?:\d+\.?\d*|\.\d+)e[-+]?\d+$/i;

/** Read one cell: a number where it is written as one, else the text; empty is null. */
export function parseCell(raw: string): Cell {
  const text = raw.trim();
  const none = { prefix: '', suffix: '', decimals: 0 };
  if (text === '') return { value: null, ...none };
  if (SCIENTIFIC.test(text)) return { value: Number(text), ...none };
  // Accounting negatives: (1,200) or ($1,200).
  const paren = /^\((.+)\)$/.exec(text);
  const body = paren ? paren[1]!.trim() : text;
  const m = NUMBER.exec(body);
  if (!m) return { value: text, ...none };
  const [, sign1, prefix, sign2, digits, frac, frac2, suffix] = m;
  if (sign1 && sign2) return { value: text, ...none };
  if (paren && (sign1 || sign2)) return { value: text, ...none };
  // "007" is an identifier, not seven.
  if (/^0\d/.test(digits!) && !frac) return { value: text, ...none };
  const sign = sign1 || sign2;
  const n = Number(digits!.replace(/,/g, ''));
  if (!Number.isFinite(n)) return { value: text, ...none };
  const negative = paren || sign === '-' || sign === '\u2212';
  return {
    value: negative ? -n : n,
    prefix: prefix ?? '',
    suffix: suffix ?? '',
    decimals: (frac ?? frac2 ?? '').length,
  };
}

function uniqueNames(header: string[]): string[] {
  const bases = header.map((h, i) => h.trim() || `column ${i + 1}`);
  // Names as written are kept first; a repeat takes the next "<name> N" that nobody else has.
  const taken = new Set<string>();
  const out: string[] = [];
  bases.forEach((base, i) => {
    if (!taken.has(base) && bases.indexOf(base) === i) {
      taken.add(base);
      out.push(base);
      return;
    }
    let n = 2;
    while (taken.has(`${base} ${n}`) || bases.includes(`${base} ${n}`)) n++;
    taken.add(`${base} ${n}`);
    out.push(`${base} ${n}`);
  });
  return out;
}

function commonest(counts: Map<string, number>): string {
  let best = '';
  let n = -1;
  for (const [k, c] of counts) {
    if (c > n) {
      best = k;
      n = c;
    }
  }
  return best;
}

export interface FormatOptions {
  /** Shorten to K, M, B and T at a thousand and above. */
  compact?: boolean;
  /** Decimal places; defaults to the column's, else to the number's own (at most 2). */
  decimals?: number;
}

const formatters = new Map<number, Intl.NumberFormat>();

function grouped(n: number, decimals: number): string {
  let f = formatters.get(decimals);
  if (!f) {
    f = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    formatters.set(decimals, f);
  }
  return f.format(n);
}

/** The decimal places a number needs, at most `max`. */
export function decimalsOf(n: number, max = 2): number {
  for (let d = 0; d < max; d++) {
    if (Math.abs(Math.round(n * 10 ** d) - n * 10 ** d) < 1e-9 * Math.max(1, Math.abs(n) * 10 ** d))
      return d;
  }
  return max;
}

/** Write a number the way its column is written: "$1,200", "12.5%", or "1.2M" when compact. */
export function formatValue(
  value: number,
  format: Partial<ColumnFormat> = {},
  opts: FormatOptions = {},
): string {
  const prefix = format.prefix ?? '';
  const suffix = format.suffix ?? '';
  const a = Math.abs(value);
  let body: string;
  if (opts.compact && a >= 1000) {
    const [div, unit] =
      a >= 1e12 ? [1e12, 'T'] : a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : [1e3, 'K'];
    const q = a / div;
    const d = opts.decimals ?? (q < 100 ? 1 : 0);
    body = `${grouped(q, decimalsOf(q, d))}${unit}`;
  } else {
    const d = opts.decimals ?? format.decimals ?? decimalsOf(a);
    body = grouped(a, d);
  }
  const negative = value < 0 && body.replace(/[^1-9]/g, '') !== '';
  return `${negative ? '-' : ''}${prefix}${body}${suffix}`;
}
