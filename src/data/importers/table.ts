import { headerKey, type CsvTable } from '../csv';

/** Presents a JSON array of flat objects (Libation, audible-cli) as a table with the same lookups as CSV. */
export function jsonTable(value: unknown): CsvTable | undefined {
  if (!Array.isArray(value) || !value.length || !value.every((row) => row && typeof row === 'object' && !Array.isArray(row))) return undefined;
  const headers = [...new Set(value.flatMap((row) => Object.keys(row as object)))].slice(0, 200);
  const text = (field: unknown): string => field === null || field === undefined ? '' : Array.isArray(field)
    ? field.map((item) => item && typeof item === 'object' && 'name' in item ? String((item as { name: unknown }).name) : text(item)).join(', ')
    : typeof field === 'object' ? '' : String(field);
  const index = new Map<string, number>();
  headers.forEach((header, position) => { const key = headerKey(header); if (key && !index.has(key)) index.set(key, position); });
  return { headers, index, rows: value.map((row) => headers.map((header) => text((row as Record<string, unknown>)[header]))) };
}
