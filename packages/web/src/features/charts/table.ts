import { namesIn, parseRecords, readCsv } from '@doc-canvas/diagram/chart';

/** The rows of a chart as the editor shows them: the names of the columns first, all rows equally long. */
export type Cells = string[][];

/** The cells of CSV text, or a small table to start from when it holds none. */
export function cellsOf(csv: string): Cells {
  const rows = parseRecords(csv);
  return rows.length ? even(rows) : [...STARTER.map((r) => [...r])];
}

export const STARTER: Cells = [
  ['Item', 'Amount'],
  ['First', '10'],
  ['Second', '20'],
  ['Third', '15'],
];

/** CSV of the cells, without the rows that are empty. */
export function csvOf(cells: Cells): string {
  return cells
    .filter((row, i) => i === 0 || row.some((c) => c.trim()))
    .map((row) => row.map(quoted).join(','))
    .join('\n');
}

const quoted = (cell: string) =>
  /[",\r\n]|^\s|\s$/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;

/** Rows copied from a spreadsheet (tabs between cells) or CSV; null when it is one cell's words. */
export function pastedCells(text: string): Cells | null {
  const plain = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (plain.includes('\t')) return even(tabbed(plain));
  if (!plain.includes('\n')) return null;
  const rows = parseRecords(plain);
  return rows.length ? even(rows) : null;
}

/** Tabs between cells. A cell with a line break or a tab in it is quoted, as spreadsheets copy it. */
function tabbed(text: string): Cells {
  const rows: Cells = [[]];
  const cell = /"((?:[^"]|"")*)"(?=[\t\n]|$)|([^\t\n]*)/y;
  for (let at = 0; at <= text.length;) {
    cell.lastIndex = at;
    const m = cell.exec(text)!;
    rows.at(-1)!.push(m[1] === undefined ? m[2]! : m[1].replaceAll('""', '"'));
    at = cell.lastIndex;
    if (at >= text.length) break;
    if (text[at] === '\n') rows.push([]);
    at++;
  }
  return rows;
}

/** Puts `pasted` in the cells from one cell on, with as many new rows and columns as it needs. */
export function pasteAt(cells: Cells, pasted: Cells, row: number, col: number): Cells {
  const width = Math.max(cells[0]?.length ?? 0, col + (pasted[0]?.length ?? 0));
  const height = Math.max(cells.length, row + pasted.length);
  return Array.from({ length: height }, (_, r) =>
    Array.from({ length: width }, (_, c) => pasted[r - row]?.[c - col] ?? cells[r]?.[c] ?? ''),
  );
}

/**
 * Puts `pasted` in cells whose columns stay as they are. A table with the same columns, in any order, takes
 * the place of all rows; anything else goes in from one cell on, without a row of
 * names, as far as there are columns.
 */
export function pasteUnder(cells: Cells, pasted: Cells, row: number, col: number): Cells {
  const names = cells[0]!;
  const plain = (name: string) => name.trim().toLowerCase();
  const from = names.map((name) => pasted[0]!.findIndex((other) => plain(other) === plain(name)));
  if (pasted.length > 1 && from.every((at) => at >= 0))
    return [names, ...pasted.slice(1).map((r) => from.map((at) => r[at]!))];
  // Names of other columns are no row of numbers.
  const under = hasHeader(pasted) ? pasted.slice(1) : pasted;
  const rows = under.map((r) => r.slice(0, names.length - col));
  return pasteAt(cells, rows, Math.max(row, 1), col);
}

const isNumber = (cell: string) => /^[^\p{L}]*\d[^\p{L}]*[kmb]?$/iu.test(cell.trim());

/** Whether the first of the rows names the columns: it has words above a column of numbers. */
export function hasHeader(rows: Cells): boolean {
  const [first, ...rest] = rows;
  return (
    rest.length > 0 &&
    first!.some((name, i) => name.trim() !== '' && !isNumber(name) && isNumber(rest[0]![i] ?? ''))
  );
}

/** The rows with a row of names above them, if they have none. */
export function withHeader(rows: Cells): Cells {
  if (hasHeader(rows)) return rows;
  const names = rows[0]!.map((_, i) => (i === 0 ? 'Item' : i === 1 ? 'Amount' : `Amount ${i}`));
  return [names, ...rows];
}

/**
 * What a chart of the cells leaves out: a word in a column that has numbers too, which keeps the whole
 * column out of a chart that chooses its own (`y` names none).
 */
export function leftOut(data: string, x: string, y: string): string {
  const { columns, rows } = readCsv(data);
  for (const col of columns) {
    if (col === x || !rows.some((row) => typeof row[col] === 'number')) continue;
    const at = rows.findIndex((row) => typeof row[col] === 'string');
    if (at < 0) continue;
    const said = `“${String(rows[at]![col])}” in row ${at + 1} of “${col}” is not a number`;
    if (!y) return `${said}, so the chart leaves that column out.`;
    if (named(y, columns).includes(col.toLowerCase()))
      return `${said}, so the chart has a gap there.`;
  }
  return '';
}

const named = (names: string, columns: string[]) => {
  const there = new Set(columns.map((c) => c.trim().toLowerCase()));
  return namesIn(names, (n) => there.has(n.trim().toLowerCase())).map((n) => n.toLowerCase());
};

function even(rows: Cells): Cells {
  const width = rows.reduce((n, r) => Math.max(n, r.length), 1);
  return rows.map((r) => [...r, ...Array<string>(width - r.length).fill('')]);
}

/** A column named in `x` or `y` that is no longer there would stop the chart, so its name goes too. */
export function keptColumns(names: string, header: string[]): string {
  const there = new Set(header.map((h) => h.trim().toLowerCase()));
  const isThere = (n: string) => there.has(n.trim().toLowerCase());
  return namesIn(names, isThere).filter(isThere).join(',');
}
