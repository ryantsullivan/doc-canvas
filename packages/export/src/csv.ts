/**
 * RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF. Pass `'\t'` to read TSV. Chart rows in
 * both the HTML and the Word export are read with it.
 */
export function parseCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  // Whether the line held anything at all: only a truly empty line is skipped, so `,,` and `""`
  // rows (and an empty header) stay.
  let touched = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c !== '\n' && c !== '\r') touched = true;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      if (touched) rows.push(row);
      row = [];
      field = '';
      touched = false;
    } else field += c;
  }
  row.push(field);
  if (touched) rows.push(row);
  return rows;
}

/**
 * A chart's rows: its inline `data`, or else the CSV or TSV file its `src` names, as `read` gives
 * that file's text (null when it cannot be read). Only a file named `.csv` or `.tsv` is read, so a
 * chart cannot carry another repo file into an export.
 */
export function chartRows(
  attrs: Record<string, unknown>,
  read: (src: string) => string | null,
): string[][] {
  let csv = String(attrs.data ?? '');
  const src = String(attrs.src ?? '');
  const path = src.split(/[?#]/)[0]!;
  if (!csv && /\.(csv|tsv)$/i.test(path)) csv = read(src) ?? '';
  return parseCsv(csv, !attrs.data && /\.tsv$/i.test(path) ? '\t' : ',');
}
