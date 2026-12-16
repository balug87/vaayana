import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LibraryImportPreview } from '../domain/types';
import { db } from './db';
import { addBook, getSnapshot } from './library';
import { cancelImport, commitImport, exportBackup, previewLibraryImport } from './backup';
import { parseBackup } from './backup-validation';
import { amazonExportZip } from './fixtures/amazon-export-zip';

const fixture = (path: string, name = path.split('/').at(-1)!) => ({ name, blob: new Blob([readFileSync(join(__dirname, 'fixtures', path))]) });
const amazonZip = () => ({ name: 'amazon-export.zip', blob: new Blob([new Uint8Array(amazonExportZip())]) });
const acceptAll = (staged: LibraryImportPreview) => Object.fromEntries(staged.conflicts.map((conflict) => [conflict.id, 'use-import' as const]));
const tokens: string[] = [];
const preview = async (...files: ReturnType<typeof fixture>[]) => { const staged = await previewLibraryImport(files) as LibraryImportPreview; tokens.push(staged.token); return staged; };
const book = async (title: RegExp) => (await getSnapshot()).books.filter((item) => title.test(item.title));
async function fresh() { db.close(); await db.delete(); await db.open(); }
beforeEach(fresh);
afterEach(() => { for (const token of tokens.splice(0)) cancelImport(token); });

describe('Amazon "Request your data" export', () => {
  it('reads the whole ZIP, including a nested ZIP, and ignores unrelated Amazon files', async () => {
    const staged = await preview(amazonZip());
    expect(staged.files).toEqual([
      { name: '5 Amazon Kindle files', source: 'kindle', description: 'Amazon Kindle data export', rows: 15 },
      { name: '2 Amazon Audible files', source: 'audible', description: 'Amazon Audible data export', rows: 4 },
    ]);
    expect(staged.warnings).toEqual(expect.arrayContaining([
      expect.stringContaining('1 Kindle sample was left out'),
      expect.stringContaining('Reading time for 1 item was left out'),
    ]));
    // Kindle "The Lantern Cartographer: A Novel" has no author, so joining the Audible copy is the reader's decision.
    expect(staged.matches).toEqual([]);
    expect(staged.conflicts).toEqual([expect.objectContaining({ entryTitle: 'The Lantern Cartographer: A Novel (Tidewater Chronicles Book 1)', mergeInto: 'The Lantern Cartographer', defaultDecision: 'keep-local' })]);
    expect(staged.counts.added).toBe(3);
  });

  it('never imports order history or app purchases as books', async () => {
    await commitImport((await preview(amazonZip())).token);
    const titles = (await getSnapshot()).books.map((item) => item.title);
    expect(titles).not.toContain('An Invented Desk Lamp');
    expect(titles).not.toContain('An Invented USB Cable');
    expect(titles).not.toContain('An Invented Puzzle App');
    const loose = await previewLibraryImport([fixture('amazon-export/Retail.OrderHistory.1/Retail.OrderHistory.1.csv', 'Retail.OrderHistory.1.csv')]).catch((error: Error) => error);
    expect(loose).toBeInstanceOf(Error);
  });

  it('imports owned formats, finishes, borrowed books and per-day reading time', async () => {
    const staged = await preview(amazonZip());
    await commitImport(staged.token, acceptAll(staged));
    const [lantern] = await book(/Lantern/);
    expect(lantern).toMatchObject({ title: 'The Lantern Cartographer', formats: ['digital', 'audio'], status: 'finished' });
    const snapshot = await getSnapshot();
    expect(snapshot.readingCycles.filter((row) => row.workId === lantern.id)).toHaveLength(1);
    // The same sessions appear in two Kindle files; each day keeps the larger total, never the sum.
    expect(snapshot.sessions.filter((row) => row.workId === lantern.id).map((row) => [row.occurredAt.slice(0, 10), row.minutes]).sort()).toEqual([['2024-01-05', 60], ['2024-01-09', 45]]);
    const [salt] = await book(/Salt and Static/);
    expect(salt).toMatchObject({ formats: [], status: 'reading' });
    const [engines] = await book(/Quiet Engines/);
    expect(engines).toMatchObject({ formats: ['audio'], status: 'paused' });
    expect(snapshot.sessions.filter((row) => row.workId === engines.id).reduce((total, row) => total + row.minutes, 0)).toBe(150);
    expect((await db.entity('identifiers').toArray()).filter((row) => row.scheme === 'asin').map((row) => row.value).sort()).toEqual(['B0FAKEA001', 'B0FAKEA002', 'B0FAKEK001', 'B0FAKEK002']);
    expect(parseBackup(await exportBackup()).entities.works).toHaveLength(3);
  });

  it('accepts the loose CSV and JSON files from inside the export as well as the ZIP', async () => {
    const files = [
      'Kindle/Digital.SeriesContent.Relation.2/BookRelation.csv', 'Kindle/Digital.Content.Ownership/Digital.Content.Ownership.1.json',
      'Audible/Audible.Library/Audible.Library.csv',
    ].map((path) => fixture(`amazon-export/${path}`, path));
    const staged = await preview(...files);
    expect(staged.files.map((file) => file.source)).toEqual(['kindle', 'audible']);
    expect(staged.counts.added).toBe(3);
  });

  it('a later reading-time file adds time to a Kindle book imported before', async () => {
    await commitImport((await preview(fixture('amazon-export/Kindle/Digital.SeriesContent.Relation.2/BookRelation.csv', 'BookRelation.csv'))).token);
    const [lantern] = await book(/Lantern/);
    expect(lantern.status).toBe('to-read');
    const sessions = fixture('amazon-export/Kindle/Kindle.ReadingInsights/datasets/Kindle.reading-insights-sessions_with_adjustments/Kindle.reading-insights-sessions_with_adjustments.csv', 'Kindle/sessions.csv');
    const staged = await preview(sessions);
    expect(staged.counts).toMatchObject({ added: 0, updated: 2 });
    await commitImport(staged.token);
    expect((await getSnapshot()).sessions.filter((row) => row.workId === lantern.id)).toHaveLength(2);
  });
});

describe('Libation and audible-cli exports', () => {
  it('reads a Libation CSV: audiobook holdings, finished state, personal rating and tags, without podcasts', async () => {
    const staged = await preview(fixture('libation-library.csv'));
    expect(staged.files[0]).toMatchObject({ source: 'audible', description: 'Libation Audible library export', rows: 3 });
    expect(staged.warnings).toContain('1 podcast entry was left out.');
    await commitImport(staged.token);
    const [lantern] = await book(/Lantern/);
    expect(lantern).toMatchObject({ formats: ['audio'], status: 'finished', personalRating: 5, subtitle: 'Tidewater Chronicles', publisher: 'Sample Sound', language: 'English' });
    expect(lantern.tags.map((tag) => tag.name)).toEqual(['favourite']);
    expect((await book(/Quiet Engines/))[0]).toMatchObject({ status: 'to-read', formats: ['audio'] });
  });

  it('reads an audible-cli TSV, using percent complete for books in progress and ignoring the community rating', async () => {
    await commitImport((await preview(fixture('audible-cli-library.tsv'))).token);
    expect((await book(/Glass Allotment/))[0]).toMatchObject({ status: 'reading', formats: ['audio'] });
    expect((await book(/Lantern/))[0]).toMatchObject({ status: 'finished' });
    expect((await book(/Lantern/))[0].personalRating).toBeUndefined();
  });

  it('accepts audible-cli JSON', async () => {
    const json = JSON.stringify([{ asin: 'B0FAKEA003', title: 'The Glass Allotment', authors: 'Rowan Achebe-Lind', narrators: 'Invented Voice', runtime_length_min: 300, is_finished: false, percent_complete: 0 }]);
    const staged = await previewLibraryImport([{ name: 'library.json', blob: new Blob([json]) }]) as LibraryImportPreview;
    tokens.push(staged.token);
    expect(staged.files[0].description).toBe('audible-cli Audible library export');
  });
});

describe('one book owned in several formats', () => {
  it('a paperback, its Kindle edition and its Audible edition stay one book with three formats', async () => {
    const workId = await addBook({ title: 'The Lantern Cartographer', authors: ['Mira Okonkwo-Hale'], formats: ['physical'] });
    const amazon = await preview(amazonZip());
    expect(amazon.conflicts.map((conflict) => conflict.mergeInto)).toEqual(['The Lantern Cartographer']);
    await commitImport(amazon.token, acceptAll(amazon));
    await commitImport((await preview(fixture('libation-library.csv'))).token);
    const lanterns = await book(/Lantern/);
    expect(lanterns).toHaveLength(1);
    expect(lanterns[0]).toMatchObject({ id: workId, formats: ['physical', 'digital', 'audio'], status: 'finished' });
    expect(lanterns[0].editions).toHaveLength(3);
    const again = await preview(amazonZip());
    expect(again.alreadyImported).toBe(true);
  });

  it('counts a book you own once when several files in one import update it', async () => {
    await addBook({ title: 'The Lantern Cartographer', authors: ['Mira Okonkwo-Hale'], formats: ['physical'] });
    const staged = await preview(amazonZip(), fixture('libation-library.csv'));
    expect(staged.counts).toEqual({ added: 2, updated: 1, unchanged: 0, deleted: 0 });
    expect(await commitImport(staged.token)).toMatchObject({ added: 2, updated: 1 });
  });

  it('an author-less Kindle row is only suggested, even with a store subtitle, and never merges into another author\'s book on its own', async () => {
    const owned = await addBook({ title: 'Harbor Lights', authors: ['Imaginary Vale'], formats: ['physical'] });
    const letters = await addBook({ title: 'Quiet Letters', authors: ['Imaginary Vale'], formats: ['physical'] });
    const csv = 'ASIN,Product Name\nB0FAKEK101,Harbor Lights: An Inspector Vale Mystery\nB0FAKEK102,Quiet Letters: 1990-1995\n';
    const staged = await previewLibraryImport([{ name: 'Kindle/BookRelation.csv', blob: new Blob([csv]) }]) as LibraryImportPreview;
    tokens.push(staged.token);
    expect(staged.matches).toEqual([]);
    expect(staged.counts).toMatchObject({ added: 0, updated: 0 });
    expect(staged.conflicts.map((conflict) => [conflict.entityId, conflict.mergeInto])).toEqual([[owned, 'Harbor Lights'], [letters, 'Quiet Letters']]);
    await commitImport(staged.token, { [staged.conflicts[0].id]: 'use-import' });
    const books = (await getSnapshot()).books;
    expect(books).toHaveLength(2);
    expect(books.find((item) => item.id === owned)?.formats).toEqual(['physical', 'digital']);
    expect(books.find((item) => item.id === letters)?.formats).toEqual(['physical']);
  });

  it('Audible Plus titles are imported without an owned holding', async () => {
    const csv = readFileSync(join(__dirname, 'fixtures', 'libation-library.csv'), 'utf8').replace('reader@example.invalid,2022-10-01 09:00:00,False', 'reader@example.invalid,2022-10-01 09:00:00,True');
    const staged = await previewLibraryImport([{ name: 'libation.csv', blob: new Blob([csv]) }]) as LibraryImportPreview;
    await commitImport(staged.token);
    expect((await book(/Quiet Engines/))[0].formats).toEqual([]);
    expect((await book(/Lantern/))[0].formats).toEqual(['audio']);
  });

  it('zero-duration with unit suffix in value does not trigger warning', async () => {
    const titles = 'ASIN,Product Name\nB0FAKEK201,An Invented Short Read\n';
    // Value is "0ms" but header is "total_reading_millis" which has a unit
    const zeroWithUnit = 'ASIN,start_timestamp,total_reading_millis\nB0FAKEK201,2024-03-01T20:00:00Z,0ms\nB0FAKEK201,2024-03-02T20:00:00Z,600000\n';
    const staged = await previewLibraryImport([
      { name: 'Kindle/BookRelation.csv', blob: new Blob([titles]) },
      { name: 'Kindle/Kindle.Devices.ReadingSession.csv', blob: new Blob([zeroWithUnit]) },
    ]) as LibraryImportPreview;
    tokens.push(staged.token);
    // Should NOT warn because the header has a unit (total_reading_millis contains "millis")
    expect(staged.warnings.some((warning) => warning.includes('without a unit'))).toBe(false);
    await commitImport(staged.token);
    // 600000ms = 10 minutes
    expect((await getSnapshot()).sessions.map((row) => [row.occurredAt.slice(0, 10), row.minutes])).toEqual([['2024-03-02', 10]]);
  });

  it('rejects an archive with nothing it recognises', async () => {
    const { blob } = fixture('epub/small-weather.epub');
    await expect(previewLibraryImport([{ name: 'export.zip', blob }])).rejects.toThrow('has no files Vaayana recognises');
  });
});
