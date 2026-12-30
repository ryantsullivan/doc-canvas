/**
 * Splits the merged cells of pasted tables. A table in Markdown has none, so a number after a cell that
 * goes over two columns would be saved under the heading before its own. The words stay in the first of
 * the cells, and the others are empty: the page shows from the start what the file holds.
 */
export function splitMerged(html: string): string {
  if (!/\s(?:col|row)span\s*=/i.test(html)) return html;
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  for (const table of body.querySelectorAll('table')) split(table);
  return body.innerHTML;
}

function split(table: HTMLTableElement): void {
  const rows = [...table.rows];
  /** What stands at each column of each row: a cell, or the cell that is merged over it. */
  const grid: (HTMLTableCellElement | undefined)[][] = rows.map(() => []);
  /** The columns that a cell starts in. Word and web pages can merge over columns that hold nothing. */
  const starts = new Set<number>();
  for (const [r, row] of rows.entries()) {
    let col = 0;
    for (const cell of row.cells) {
      while (grid[r]![col]) col++;
      starts.add(col);
      // A cell goes no further down than its part of the table, and 0 is all of that.
      const part = rows.filter((other, i) => i >= r && other.parentNode === row.parentNode).length;
      const down = Math.min(cell.rowSpan || part, part);
      for (let y = r; y < r + down; y++)
        for (let x = col; x < col + cell.colSpan; x++) grid[y]![x] ??= cell;
      col += cell.colSpan;
    }
  }
  const columns = [...starts].sort((a, b) => a - b);
  const put = new Set<HTMLTableCellElement>();
  for (const [r, row] of rows.entries()) {
    const cells = columns.map((x) => {
      const cell = grid[r]![x];
      if (cell && !put.has(cell)) {
        put.add(cell);
        cell.removeAttribute('colspan');
        cell.removeAttribute('rowspan');
        return cell;
      }
      return table.ownerDocument.createElement(cell?.tagName ?? 'td');
    });
    row.replaceChildren(...cells);
  }
}
