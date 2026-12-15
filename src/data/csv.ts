import { assert } from './validation';

export const CSV_LIMITS = { rows: 200_000, columns: 200, cellLength: 100_000 } as const;

/** A parsed table whose rows are looked up through normalized header names. */
export interface CsvTable {
  headers: string[];
  /** Normalized header (lowercase letters and digits only) to column index. */
  index: Map<string, number>;
  rows: string[][];
}

/** "Date Added to library", "date_added" and "DateAdded" all become "dateaddedtolibrary"/"dateadded". */
export const headerKey = (value: string): string => value.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function detectDelimiter(firstLine: string): string {
  // Libation writes CSV in the reader's locale, so some files use semicolons.
  const counts = [',', ';', '\t'].map((delimiter) => {
    let count = 0, quoted = false;
    for (const char of firstLine) { if (char === '"') quoted = !quoted; else if (!quoted && char === delimiter) count++; }
    return [delimiter, count] as const;
  });
  return counts.sort((a, b) => b[1] - a[1])[0][1] > 0 ? counts[0][0] : ',';
}

/** RFC 4180 CSV/TSV: quoted fields, doubled quotes, CRLF or LF, a leading byte order mark. */
export function parseCsv(text: string): CsvTable {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const firstBreak = source.search(/\r?\n/);
  const delimiter = detectDelimiter(firstBreak < 0 ? source : source.slice(0, firstBreak));
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false, i = 0;
  const pushCell = () => {
    assert(cell.length <= CSV_LIMITS.cellLength, 'A spreadsheet cell is too long to import.');
    row.push(cell); cell = '';
    assert(row.length <= CSV_LIMITS.columns, 'The spreadsheet has too many columns to import.');
  };
  const pushRow = () => {
    pushCell();
    if (row.some((value) => value.trim())) rows.push(row);
    assert(rows.length <= CSV_LIMITS.rows + 1, `The spreadsheet has more than ${CSV_LIMITS.rows.toLocaleString()} rows.`);
    row = [];
  };
  while (i < source.length) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { cell += '"'; i += 2; continue; }
      if (char === '"') { quoted = false; i++; continue; }
      cell += char; i++; continue;
    }
    if (char === '"' && cell === '') { quoted = true; i++; continue; }
    if (char === delimiter) { pushCell(); i++; continue; }
    if (char === '\r' && source[i + 1] === '\n') { pushRow(); i += 2; continue; }
    if (char === '\n' || char === '\r') { pushRow(); i++; continue; }
    cell += char; i++;
  }
  if (cell !== '' || row.length) pushRow();
  const [headers = [], ...body] = rows;
  const index = new Map<string, number>();
  headers.forEach((header, position) => { const key = headerKey(header); if (key && !index.has(key)) index.set(key, position); });
  return { headers, index, rows: body };
}

/** The first non-blank value among several accepted spellings of a column. */
export function cell(table: CsvTable, row: string[], ...names: string[]): string {
  for (const name of names) {
    const position = table.index.get(headerKey(name));
    const value = position === undefined ? undefined : row[position]?.trim();
    if (value) return value;
  }
  return '';
}
export const hasColumns = (table: CsvTable, ...names: string[]): boolean => names.every((name) => table.index.has(headerKey(name)));
export const hasAnyColumn = (table: CsvTable, ...names: string[]): boolean => names.some((name) => table.index.has(headerKey(name)));
