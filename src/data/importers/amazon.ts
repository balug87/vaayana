import type { ReadingStatus } from '../../domain/types';
import { cell, hasAnyColumn, headerKey, type CsvTable } from '../csv';
import { cleanAsin, importDate, splitNames, type ExternalBook, type ParsedLibraryFile } from '../library-import';

/**
 * Amazon "Request your data" exports. Amazon does not publish column layouts and they change, so
 * headers are matched loosely and every file is read for what it can prove:
 * - titles: any table with an ASIN and a "Product Name" or "Title" (BookRelation.csv,
 *   Kindle.KindleContentUpdate.ContentUpdates.csv, whispersync.csv, Kindle.KindleDocs.DocumentMetadata.csv, Audible library files)
 * - reading time: an ASIN with a start time and a duration (Kindle.Devices.ReadingSession.csv,
 *   Kindle.reading-insights-sessions_with_adjustments.csv, Audible listening files)
 * - completion: an ASIN with a column named for finishing or completing
 * - ownership: Digital.Content.Ownership JSON files (resource ASIN and Product Name, plus rights)
 * Files under an "Audible" folder are audiobooks; everything else is Kindle.
 */
const ASIN = ['ASIN', 'Asin', 'Product ASIN', 'ProductAsin', 'Content ASIN', 'DocumentId', 'Document Id'];
const TITLE = ['Product Name', 'ProductName', 'Title', 'Book Title', 'Content Title'];
const AUTHOR = ['Author', 'Authors', 'Author Name', 'AuthorNames', 'Contributor', 'Contributors'];
const START = ['start_timestamp', 'start_time', 'Start Time', 'StartTime', 'Start Date', 'StartDate', 'Listening Start', 'Session Start', 'Event Date', 'Date'];
const ADDED = ['Date Added', 'DateAdded', 'Purchase Date', 'PurchaseDate', 'Order Date', 'OrderDate', 'Acquired Date', 'Library Add Date'];
/**
 * Only Kindle and Audible datasets are read. Order history, "Digital Items.csv" and other purchase records
 * also carry ASINs and product names, but they list lamps, cables and apps as well as books.
 */
const BOOK_DATASET = /kindle|audible|bookrelation|whispersync|digital\.content\.ownership|digital\.seriescontent|documentmetadata|contentupdate|readingsession|reading-insights/i;
const PURCHASE_RECORDS = /retail\.|digital-ordering|digital items|orderhistory|order history|purchases and rentals/i;
export const isBookDataset = (path: string) => BOOK_DATASET.test(path) && !PURCHASE_RECORDS.test(path);
const NOT_AVAILABLE = /^(not available|n\/a|unknown|-)?$/i;

type Kind = 'kindle' | 'audible';
interface Item { kind: Kind; title?: string; authors: Set<string>; owned?: boolean; borrowed?: boolean; sample?: boolean; added?: string; finished?: boolean; finishedAt?: string; days: Map<string, number>; }

const columnMatching = (table: CsvTable, pattern: RegExp) => table.headers.find((header) => pattern.test(headerKey(header)));
function minutes(header: string, raw: string): number | undefined {
  const value = raw.trim();
  if (!value || NOT_AVAILABLE.test(value)) return undefined;
  if (/^\d+:\d{1,2}(:\d{1,2})?$/.test(value)) { const parts = value.split(':').map(Number); return parts.length === 3 ? parts[0] * 60 + parts[1] + parts[2] / 60 : parts[0] + parts[1] / 60; }
  const number = Number(value.replace(/,/g, ''));
  if (!Number.isFinite(number) || number < 0) return undefined;
  // A zero-length session (common in total_reading_millis) is a known amount: nothing to add.
  if (number === 0) return 0;
  const key = headerKey(header);
  if (/milli|ms$/.test(key)) return number / 60_000;
  if (/second|secs?$/.test(key)) return number / 60;
  if (/hour/.test(key)) return number * 60;
  if (/minute|mins?$/.test(key)) return number;
  // No unit in the header: guessing could turn one minute into a thousand, so the value is not used.
  return undefined;
}

export class AmazonExport {
  private items = new Map<string, Item>();
  private files: { kind: Kind; name: string; rows: number }[] = [];
  private warnings: string[] = [];
  private sessionSources = new Map<string, Map<string, number>>();
  private unitless = new Set<string>();

  private item(asin: string, kind: Kind): Item {
    const key = `${kind}:${asin}`;
    let item = this.items.get(key);
    if (!item) { item = { kind, authors: new Set(), days: new Map() }; this.items.set(key, item); }
    return item;
  }

  /** Reads one table. Returns false when it holds nothing this importer understands. */
  addTable(path: string, table: CsvTable): boolean {
    const unitless = this.unitless;
    if (!isBookDataset(path) || !hasAnyColumn(table, ...ASIN)) return false;
    const kind: Kind = /audible/i.test(path) ? 'audible' : 'kindle';
    const name = path.split('/').at(-1) ?? path;
    const hasTitle = hasAnyColumn(table, ...TITLE);
    const durationHeader = columnMatching(table, /millis|milliseconds|duration|listeningtime|readingtime|minutes|seconds/);
    const startHeader = START.find((header) => table.index.has(headerKey(header)));
    const finishHeader = table.headers.find((header) => !/percent|progress/.test(headerKey(header)) && /finish|complet|markasread|markedasread|isread$/.test(headerKey(header)));
    if (!hasTitle && !(durationHeader && startHeader) && !finishHeader) return false;
    for (const row of table.rows) {
      const asin = cleanAsin(cell(table, row, ...ASIN));
      if (!asin) continue;
      const item = this.item(asin, kind);
      const title = cell(table, row, ...TITLE);
      if (hasTitle && title && !NOT_AVAILABLE.test(title) && !item.title) item.title = title;
      for (const author of splitNames(cell(table, row, ...AUTHOR))) item.authors.add(author);
      const added = importDate(cell(table, row, ...ADDED));
      if (added && (!item.added || added < item.added)) item.added = added;
      if (finishHeader) {
        const value = row[table.index.get(headerKey(finishHeader))!]?.trim() ?? '';
        const date = /\d{4}/.test(value) ? importDate(value) : undefined;
        if (date || /^(true|yes|1|finished|complete|completed)$/i.test(value)) {
          item.finished = true;
          if (date && (!item.finishedAt || date > item.finishedAt)) item.finishedAt = date;
        }
      }
      if (durationHeader && startHeader) {
        const day = importDate(cell(table, row, startHeader))?.slice(0, 10);
        const spent = minutes(durationHeader, row[table.index.get(headerKey(durationHeader))!] ?? '');
        // Warn only if minutes() returns undefined and the duration header has no unit (not millis/seconds/minutes)
        const headerWithoutUnit = spent === undefined && /^\d/.test((row[table.index.get(headerKey(durationHeader))!] ?? '').trim()) && !unitless.has(path) && !/milli|second|minute/i.test(durationHeader);
        if (headerWithoutUnit) {
          unitless.add(path); this.warnings.push(`${name} has a duration column without a unit, so its reading time was left out.`);
        }
        if (day && spent) {
          // Different Amazon files repeat the same sessions, so each file is summed alone and files are combined by maximum.
          const sourceKey = `${path}\u0000${kind}:${asin}`;
          const perFile = this.sessionSources.get(sourceKey) ?? new Map<string, number>();
          perFile.set(day, (perFile.get(day) ?? 0) + spent);
          this.sessionSources.set(sourceKey, perFile);
        }
      }
    }
    this.files.push({ kind, name, rows: table.rows.length });
    return true;
  }

  /** Digital.Content.Ownership JSON: one object per right, or arrays of them. */
  addOwnershipJson(path: string, value: unknown): boolean {
    if (!isBookDataset(path)) return false;
    let found = 0;
    const kind: Kind = /audible/i.test(path) ? 'audible' : 'kindle';
    const visit = (node: unknown, depth: number) => {
      if (!node || typeof node !== 'object' || depth > 6) return;
      if (Array.isArray(node)) { node.forEach((child) => visit(child, depth + 1)); return; }
      const record = node as Record<string, unknown>;
      const resource = record.resource as Record<string, unknown> | undefined;
      const asin = resource && typeof resource === 'object' ? cleanAsin(String(resource.ASIN ?? resource.asin ?? '')) : undefined;
      if (asin) {
        found++;
        const item = this.item(asin, kind);
        const title = String(resource!['Product Name'] ?? resource!.productName ?? resource!.title ?? '');
        if (title && !NOT_AVAILABLE.test(title) && !item.title) item.title = title;
        const rights = JSON.stringify(record.rights ?? record.right ?? '');
        if (/purchase/i.test(rights)) item.owned = true;
        else if (/kindleunlimited|lending|koll|prime|rental|borrow|comicsunlimited/i.test(rights)) item.borrowed = true;
        else if (/sample|freetrial/i.test(rights)) item.sample = true;
        return;
      }
      for (const child of Object.values(record)) visit(child, depth + 1);
    };
    visit(value, 0);
    if (found) this.files.push({ kind, name: path.split('/').at(-1) ?? path, rows: found });
    return found > 0;
  }

  warn(message: string): void { this.warnings.push(message); }

  get empty(): boolean { return !this.files.length; }

  finish(): ParsedLibraryFile[] {
    for (const [sourceKey, perFile] of this.sessionSources) {
      const item = this.items.get(sourceKey.split('\u0000')[1])!;
      for (const [day, spent] of perFile) item.days.set(day, Math.max(item.days.get(day) ?? 0, spent));
    }
    const latestDay = [...this.items.values()].flatMap((item) => [...item.days.keys()]).sort().at(-1);
    const recent = (day: string) => latestDay !== undefined && Date.parse(latestDay) - Date.parse(day) <= 30 * 86_400_000;
    const result: ParsedLibraryFile[] = [];
    for (const kind of ['kindle', 'audible'] as const) {
      const files = this.files.filter((file) => file.kind === kind);
      if (!files.length) continue;
      const books: ExternalBook[] = [];
      let samples = 0;
      for (const [key, item] of this.items) {
        if (item.kind !== kind) continue;
        if (item.sample && !item.owned && !item.days.size && !item.finished) { samples++; continue; }
        if (!item.title && !item.days.size && !item.finished) continue;
        const asin = key.slice(kind.length + 1);
        const days = [...item.days.entries()].sort(([a], [b]) => a.localeCompare(b));
        const firstDay = days[0]?.[0];
        let status: ReadingStatus | undefined;
        if (item.finished) status = 'finished';
        else if (days.length) status = recent(days.at(-1)![0]) ? 'reading' : 'paused';
        const startedAt = firstDay ? `${firstDay}T12:00:00.000Z` : item.added ?? item.finishedAt;
        books.push({
          key: `${kind}:${asin}`, title: item.title ?? '', authors: [...item.authors], asins: [asin],
          ...(!item.title ? { attachOnly: true } : {}),
          ...(item.borrowed && !item.owned ? {} : { format: kind === 'audible' ? 'audio' as const : 'digital' as const }),
          ...(status ? { reading: { status, ...(startedAt ? { startedAt } : {}), ...(item.finishedAt ? { finishedAt: item.finishedAt } : {}) } } : {}),
          // Sessions are per day, capped at 24 hours to absorb runaway app sessions.
          sessions: days.map(([day, spent]) => ({ occurredAt: `${day}T12:00:00.000Z`, minutes: Math.min(spent, 1_440) })),
        });
      }
      const warnings = [...this.warnings];
      if (samples) warnings.push(`${samples} Kindle ${samples === 1 ? 'sample was' : 'samples were'} left out.`);
      const name = files.length === 1 ? files[0].name : `${files.length} Amazon ${kind === 'kindle' ? 'Kindle' : 'Audible'} files`;
      result.push({ file: { name, source: kind, description: kind === 'kindle' ? 'Amazon Kindle data export' : 'Amazon Audible data export',
        rows: files.reduce((total, file) => total + file.rows, 0) }, books, warnings });
    }
    return result;
  }
}
