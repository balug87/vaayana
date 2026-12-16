import { cell, hasAnyColumn, hasColumns, type CsvTable } from '../csv';
import { cleanAsin, importDate, splitNames, type ExternalBook, type ParsedLibraryFile } from '../library-import';

/**
 * Libation "Export library" (CSV, or JSON with property names). Column names come from Libation's
 * ExportDto: "Audible Product Id", "Title", "Authors", "Is Finished?", "My Rating: Overall" and so on.
 */
export const isLibation = (table: CsvTable): boolean => hasAnyColumn(table, 'Audible Product Id', 'AudibleProductId') && hasColumns(table, 'Title');
/** audible-cli `audible library export` (TSV by default, or CSV/JSON): asin, title, authors, is_finished, percent_complete... */
export const isAudibleCli = (table: CsvTable): boolean => hasColumns(table, 'asin', 'title') && hasAnyColumn(table, 'runtime_length_min', 'percent_complete');

const truthy = (value: string) => /^(true|yes|1|finished)$/i.test(value.trim());
const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

export function parseAudibleTable(table: CsvTable, fileName: string, tool: 'libation' | 'audible-cli'): ParsedLibraryFile {
  const books: ExternalBook[] = [];
  let skipped = 0, episodes = 0;
  for (const row of table.rows) {
    const asin = cleanAsin(cell(table, row, 'Audible Product Id', 'AudibleProductId', 'asin'));
    const title = cell(table, row, 'Title');
    if (!asin || !title) { skipped++; continue; }
    // Podcast series and episodes are not books.
    if (/episode|parent|podcast/i.test(cell(table, row, 'Content Type', 'ContentType'))) { episodes++; continue; }
    const finished = truthy(cell(table, row, 'Is Finished?', 'IsFinished', 'is_finished'));
    // Audible Plus titles are available only while subscribed, like a loan, so they get no owned holding.
    const plus = truthy(cell(table, row, 'Is Audible Plus?', 'IsAudiblePlus'));
    const percent = Number(cell(table, row, 'percent_complete'));
    const added = importDate(cell(table, row, 'Date Added to library', 'DateAdded', 'date_added', 'purchase_date'));
    const released = importDate(cell(table, row, 'Date Published', 'DatePublished', 'release_date'))?.slice(0, 10);
    const rating = Number(cell(table, row, 'My Rating: Overall', 'MyRatingOverall'));
    const subjects = splitNames(cell(table, row, 'Categories', 'CategoriesNames', 'genres')).slice(0, 20);
    books.push({
      key: `audible:${asin}`, title, asins: [asin], ...(plus ? {} : { format: 'audio' as const }),
      authors: splitNames(cell(table, row, 'Authors', 'AuthorNames', 'authors')),
      metadata: {
        ...(cell(table, row, 'Subtitle', 'subtitle') ? { subtitle: cell(table, row, 'Subtitle', 'subtitle') } : {}),
        ...(cell(table, row, 'Publisher') ? { publisher: cell(table, row, 'Publisher') } : {}),
        ...(cell(table, row, 'Language') ? { language: cell(table, row, 'Language') } : {}),
        ...(released ? { publishedDate: released } : {}),
        ...(cell(table, row, 'Description', 'extended_product_description') ? { description: plain(cell(table, row, 'Description', 'extended_product_description')) } : {}),
        ...(subjects.length ? { subjects } : {}),
      },
      ...(finished ? { reading: { status: 'finished' as const, ...(added ? { startedAt: added } : {}) } }
        : percent > 0 ? { reading: { status: 'reading' as const, ...(added ? { startedAt: added } : {}) } } : {}),
      ...(rating > 0 && rating <= 5 ? { rating } : {}),
      ...(tool === 'libation' && cell(table, row, 'My Libation Tags', 'MyLibationTags') ? { shelves: cell(table, row, 'My Libation Tags', 'MyLibationTags').split(/\s+/) } : {}),
    });
  }
  const warnings: string[] = [];
  if (skipped) warnings.push(`${skipped} ${tool === 'libation' ? 'Libation' : 'audible-cli'} ${skipped === 1 ? 'row has' : 'rows have'} no ASIN or title and will be skipped.`);
  if (episodes) warnings.push(`${episodes} podcast ${episodes === 1 ? 'entry was' : 'entries were'} left out.`);
  return { file: { name: fileName, source: 'audible', description: tool === 'libation' ? 'Libation Audible library export' : 'audible-cli Audible library export', rows: table.rows.length }, books, warnings };
}
