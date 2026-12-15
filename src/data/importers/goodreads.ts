import type { BookFormat, ReadingStatus } from '../../domain/types';
import { cell, hasColumns, type CsvTable } from '../csv';
import { cleanIsbn, importDate, splitNames, type ExternalBook, type ParsedLibraryFile } from '../library-import';

/** Goodreads "Export Library" CSV: My Books, Import and export, Export library. */
export const isGoodreadsCsv = (table: CsvTable): boolean => hasColumns(table, 'Book Id', 'Title', 'Exclusive Shelf');

const EXCLUSIVE: Record<string, ReadingStatus> = { read: 'finished', 'currently-reading': 'reading', 'to-read': 'to-read' };
function shelfStatus(shelf: string): ReadingStatus {
  const name = shelf.toLocaleLowerCase();
  if (EXCLUSIVE[name]) return EXCLUSIVE[name];
  if (/did-?not-?finish|\bdnf\b|abandon/.test(name)) return 'abandoned';
  if (/pause|on-?hold/.test(name)) return 'paused';
  if (/wish/.test(name)) return 'wishlist';
  return 'to-read';
}
function bindingFormat(binding: string): BookFormat {
  if (/audio|audible|mp3|\bcd\b/i.test(binding)) return 'audio';
  if (/kindle|e-?book|nook|kobo|digital|epub/i.test(binding)) return 'digital';
  return 'physical';
}
const plainText = (html: string) => html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
const authorFromLastFirst = (value: string) => { const [last, first] = value.split(',').map((part) => part.trim()); return first ? `${first} ${last}` : last; };

export function parseGoodreads(table: CsvTable, fileName: string): ParsedLibraryFile {
  const books: ExternalBook[] = [];
  let skipped = 0, rereads = 0, customShelves = 0;
  for (const row of table.rows) {
    const title = cell(table, row, 'Title');
    const id = cell(table, row, 'Book Id');
    if (!title || !id) { skipped++; continue; }
    const primary = cell(table, row, 'Author') || authorFromLastFirst(cell(table, row, 'Author l-f'));
    const authors = [primary, ...splitNames(cell(table, row, 'Additional Authors'))].filter(Boolean);
    const exclusive = cell(table, row, 'Exclusive Shelf') || 'to-read';
    const status = shelfStatus(exclusive);
    if (!EXCLUSIVE[exclusive.toLocaleLowerCase()] && status === 'to-read') customShelves++;
    const dateRead = importDate(cell(table, row, 'Date Read'));
    const dateAdded = importDate(cell(table, row, 'Date Added'));
    const dateStarted = importDate(cell(table, row, 'Date Started'));
    const readCount = Number(cell(table, row, 'Read Count'));
    if (status === 'finished' && readCount > 1) rereads++;
    const owned = Number(cell(table, row, 'Owned Copies')) > 0;
    const shelves = cell(table, row, 'Bookshelves').split(',').map((shelf) => shelf.trim())
      .filter((shelf) => shelf && !EXCLUSIVE[shelf.toLocaleLowerCase()]);
    if (!EXCLUSIVE[exclusive.toLocaleLowerCase()] && !shelves.includes(exclusive)) shelves.push(exclusive);
    const notes = [plainText(cell(table, row, 'My Review')), plainText(cell(table, row, 'Private Notes'))].filter(Boolean).join('\n\n');
    const pages = Number(cell(table, row, 'Number of Pages'));
    const year = cell(table, row, 'Year Published', 'Original Publication Year');
    books.push({
      key: `goodreads:${id}`, title, authors, goodreadsId: id,
      isbns: [cleanIsbn(cell(table, row, 'ISBN13')), cleanIsbn(cell(table, row, 'ISBN'))].filter((isbn): isbn is string => Boolean(isbn)),
      ...(owned ? { format: bindingFormat(cell(table, row, 'Binding')) } : {}),
      metadata: {
        ...(cell(table, row, 'Publisher') ? { publisher: cell(table, row, 'Publisher') } : {}),
        ...(Number.isInteger(pages) && pages > 0 ? { pageCount: pages } : {}),
        ...(/^\d{4}$/.test(year) ? { publishedDate: year } : {}),
      },
      reading: {
        status,
        ...(status === 'finished' ? { startedAt: dateStarted ?? dateRead ?? dateAdded, ...(dateRead ? { finishedAt: dateRead } : {}) } :
          ['reading', 'paused', 'abandoned'].includes(status) ? { startedAt: dateStarted ?? dateAdded } : {}),
      },
      rating: Number(cell(table, row, 'My Rating')) || undefined,
      ...(notes ? { notes } : {}),
      shelves,
    });
  }
  const warnings: string[] = [];
  if (skipped) warnings.push(`${skipped} Goodreads ${skipped === 1 ? 'row has' : 'rows have'} no title or book ID and will be skipped.`);
  if (rereads) warnings.push(`${rereads} Goodreads ${rereads === 1 ? 'book was' : 'books were'} read more than once. Goodreads exports only the latest read date, so one finished read is imported for each.`);
  if (customShelves) warnings.push(`${customShelves} Goodreads ${customShelves === 1 ? 'book is' : 'books are'} on a custom shelf Vaayana does not recognise as a reading status, so ${customShelves === 1 ? 'it starts' : 'they start'} as To read. The shelf is kept as a tag.`);
  return { file: { name: fileName, source: 'goodreads', description: 'Goodreads library export', rows: table.rows.length }, books, warnings };
}
