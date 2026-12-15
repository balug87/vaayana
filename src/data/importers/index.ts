import { parseCsv } from '../csv';
import type { ParsedLibraryFile } from '../library-import';
import { assert } from '../validation';
import { isGoodreadsCsv, parseGoodreads } from './goodreads';

export const LIBRARY_FILE_LIMIT_BYTES = 100 * 1024 * 1024;
export const LIBRARY_FILE_ACCEPT = '.csv,.tsv,text/csv,text/tab-separated-values';
export const ACCEPTED_LIBRARY_FILES = 'Supported files: a Goodreads library export (CSV).';

/** A chosen file. Blob keeps large archives on disk until a part is needed. */
export interface LibraryInputFile { name: string; blob: Blob; }

export async function readLibraryFiles(files: LibraryInputFile[]): Promise<ParsedLibraryFile[]> {
  const parsed: ParsedLibraryFile[] = [];
  for (const file of files) {
    assert(file.blob.size <= LIBRARY_FILE_LIMIT_BYTES, `${file.name} is larger than the ${LIBRARY_FILE_LIMIT_BYTES / 1024 / 1024} MiB import limit.`);
    const table = parseCsv(await file.blob.text());
    if (isGoodreadsCsv(table)) { parsed.push(parseGoodreads(table, file.name)); continue; }
    throw new Error(`${file.name} was not recognised. ${ACCEPTED_LIBRARY_FILES}`);
  }
  return parsed;
}
