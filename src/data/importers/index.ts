import { parseCsv } from '../csv';
import type { ExternalBook, ParsedLibraryFile } from '../library-import';
import { assert } from '../validation';
import { findEntry, looksLikeZip, openZip, readText } from '../zip';
import { parseEpub, type CoverPreparer } from './epub';
import { isGoodreadsCsv, parseGoodreads } from './goodreads';

export const LIBRARY_FILE_LIMIT_BYTES = 200 * 1024 * 1024;
export const LIBRARY_FILE_COUNT_LIMIT = 2_000;
export const LIBRARY_FILE_ACCEPT = '.csv,.tsv,.epub,text/csv,text/tab-separated-values,application/epub+zip';
export const ACCEPTED_LIBRARY_FILES = 'Supported files: a Goodreads library export (CSV) and DRM-free EPUB books.';

/** A chosen file. Blob keeps large archives on disk until a part is needed. */
export interface LibraryInputFile { name: string; blob: Blob; }
export interface ReadLibraryOptions { prepareCover?: CoverPreparer; }

/** An EPUB is a ZIP whose first entry, mimetype, says so; the file name is not trusted. */
async function isEpubArchive(blob: Blob): Promise<boolean> {
  if (!await looksLikeZip(blob)) return false;
  try {
    const archive = await openZip(blob);
    const mimetype = findEntry(archive, 'mimetype');
    return Boolean(mimetype && (await readText(archive, mimetype, 100)).trim() === 'application/epub+zip');
  } catch { return false; }
}

export async function readLibraryFiles(files: LibraryInputFile[], options: ReadLibraryOptions = {}): Promise<ParsedLibraryFile[]> {
  assert(files.length <= LIBRARY_FILE_COUNT_LIMIT, `Choose at most ${LIBRARY_FILE_COUNT_LIMIT.toLocaleString()} files at a time.`);
  const parsed: ParsedLibraryFile[] = [];
  const epubBooks: ExternalBook[] = [], epubWarnings: string[] = [];
  let epubFiles = 0;
  for (const file of files) {
    assert(file.blob.size <= LIBRARY_FILE_LIMIT_BYTES, `${file.name} is larger than the ${LIBRARY_FILE_LIMIT_BYTES / 1024 / 1024} MiB import limit.`);
    if (/\.epub$/i.test(file.name) || await isEpubArchive(file.blob)) {
      epubFiles++;
      const result = await parseEpub(file.name, file.blob, options.prepareCover);
      if (result.book) epubBooks.push(result.book);
      if (result.warning) epubWarnings.push(result.warning);
      continue;
    }
    const table = parseCsv(await file.blob.text());
    if (isGoodreadsCsv(table)) { parsed.push(parseGoodreads(table, file.name)); continue; }
    throw new Error(`${file.name} was not recognised. ${ACCEPTED_LIBRARY_FILES}`);
  }
  if (epubFiles) {
    // Many EPUBs read as one source, so the preview lists one line instead of hundreds.
    const name = epubFiles === 1 ? files.find((file) => /\.epub$/i.test(file.name))?.name ?? 'EPUB file' : `${epubFiles.toLocaleString()} EPUB files`;
    parsed.push({ file: { name, source: 'epub', description: 'EPUB books', rows: epubFiles }, books: epubBooks, warnings: epubWarnings });
  }
  return parsed;
}
