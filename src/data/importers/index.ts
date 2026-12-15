import { parseCsv, type CsvTable } from '../csv';
import type { ExternalBook, ParsedLibraryFile } from '../library-import';
import { assert } from '../validation';
import { findEntry, looksLikeZip, openZip, readEntry, readText, type ZipArchive } from '../zip';
import { AmazonExport } from './amazon';
import { isAudibleCli, isLibation, parseAudibleTable } from './audible';
import { parseEpub, type CoverPreparer } from './epub';
import { isGoodreadsCsv, parseGoodreads } from './goodreads';
import { jsonTable } from './table';

export const LIBRARY_FILE_LIMIT_BYTES = 200 * 1024 * 1024;
/** Archives are read piece by piece, so the whole Amazon export can be chosen. */
export const LIBRARY_ARCHIVE_LIMIT_BYTES = 8 * 1024 * 1024 * 1024;
export const LIBRARY_FILE_COUNT_LIMIT = 2_000;
export const LIBRARY_FILE_ACCEPT = '.csv,.tsv,.json,.zip,.epub,text/csv,text/tab-separated-values,application/json,application/zip,application/epub+zip';
export const ACCEPTED_LIBRARY_FILES = 'Supported files: a Goodreads library export (CSV), DRM-free EPUB books, an Amazon "Request your data" export (the ZIP, or the Kindle and Audible CSV and JSON files inside it), and a Libation or audible-cli library export.';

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
const ENTRY_LIMIT = 64 * 1024 * 1024;
const isTable = (name: string) => /\.(csv|tsv|txt)$/i.test(name);

export async function readLibraryFiles(files: LibraryInputFile[], options: ReadLibraryOptions = {}): Promise<ParsedLibraryFile[]> {
  assert(files.length <= LIBRARY_FILE_COUNT_LIMIT, `Choose at most ${LIBRARY_FILE_COUNT_LIMIT.toLocaleString()} files at a time.`);
  const parsed: ParsedLibraryFile[] = [];
  const amazon = new AmazonExport();
  const epubBooks: ExternalBook[] = [], epubWarnings: string[] = [];
  let epubFiles = 0;

  /** Returns false when a table belongs to no supported export. */
  const readTable = (path: string, table: CsvTable): boolean => {
    const name = path.split('/').at(-1) ?? path;
    if (isGoodreadsCsv(table)) { parsed.push(parseGoodreads(table, name)); return true; }
    if (isLibation(table)) { parsed.push(parseAudibleTable(table, name, 'libation')); return true; }
    if (isAudibleCli(table)) { parsed.push(parseAudibleTable(table, name, 'audible-cli')); return true; }
    return amazon.addTable(path, table);
  };
  const readJson = (path: string, text: string): boolean => {
    let value: unknown;
    try { value = JSON.parse(text); } catch { return false; }
    const table = jsonTable(value);
    if (table && (isLibation(table) || isAudibleCli(table))) return readTable(path, table);
    return amazon.addOwnershipJson(path, value);
  };
  const readArchive = async (archive: ZipArchive, prefix: string, depth: number): Promise<number> => {
    let recognised = 0;
    for (const entry of archive.entries) {
      if (entry.encrypted || entry.name.endsWith('/') || /(^|\/)(__MACOSX|\.)/.test(entry.name)) continue;
      if (entry.size > ENTRY_LIMIT) {
        if (/\.(csv|tsv|txt|json|zip)$/i.test(entry.name)) amazon.warn(`${entry.name} is larger than ${ENTRY_LIMIT / 1024 / 1024} MiB and was not read.`);
        continue;
      }
      const path = `${prefix}${entry.name}`;
      if (isTable(entry.name)) { if (readTable(path, parseCsv(await readText(archive, entry, ENTRY_LIMIT)))) recognised++; }
      else if (/\.json$/i.test(entry.name)) { if (readJson(path, await readText(archive, entry, ENTRY_LIMIT))) recognised++; }
      else if (/\.zip$/i.test(entry.name) && depth < 2) {
        // Amazon sometimes packs each dataset as its own ZIP inside the download.
        const inner = await openZip(new Blob([(await readEntry(archive, entry, ENTRY_LIMIT)).buffer as ArrayBuffer]));
        recognised += await readArchive(inner, `${path}/`, depth + 1);
      }
    }
    return recognised;
  };

  for (const file of files) {
    const archiveLike = /\.zip$/i.test(file.name);
    assert(file.blob.size <= (archiveLike ? LIBRARY_ARCHIVE_LIMIT_BYTES : LIBRARY_FILE_LIMIT_BYTES), `${file.name} is too large to import.`);
    if (/\.epub$/i.test(file.name) || (!archiveLike && await isEpubArchive(file.blob))) {
      epubFiles++;
      const result = await parseEpub(file.name, file.blob, options.prepareCover);
      if (result.book) epubBooks.push(result.book);
      if (result.warning) epubWarnings.push(result.warning);
      continue;
    }
    if (archiveLike || await looksLikeZip(file.blob)) {
      const archive = await openZip(file.blob);
      assert(await readArchive(archive, `${file.name}/`, 0) > 0, `${file.name} has no files Vaayana recognises. ${ACCEPTED_LIBRARY_FILES}`);
      continue;
    }
    const text = await file.blob.text();
    const recognised = /\.json$/i.test(file.name) || /^\s*[[{]/.test(text) ? readJson(file.name, text) : readTable(file.name, parseCsv(text));
    if (!recognised) throw new Error(`${file.name} was not recognised. ${ACCEPTED_LIBRARY_FILES}`);
  }
  if (epubFiles) {
    // Many EPUBs read as one source, so the preview lists one line instead of hundreds.
    const name = epubFiles === 1 ? files.find((file) => /\.epub$/i.test(file.name))?.name ?? 'EPUB file' : `${epubFiles.toLocaleString()} EPUB files`;
    parsed.push({ file: { name, source: 'epub', description: 'EPUB books', rows: epubFiles }, books: epubBooks, warnings: epubWarnings });
  }
  if (!amazon.empty) parsed.push(...amazon.finish());
  return parsed;
}
