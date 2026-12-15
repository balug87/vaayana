import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LibraryImportPreview } from '../domain/types';
import { db } from './db';
import { addBook, deleteBook, getSnapshot, logSession, setStatus, updateBook } from './library';
import { commitImport, exportBackup, previewImport, previewLibraryImport } from './backup';
import { parseBackup } from './backup-validation';
import { parseCsv } from './csv';
import { parseGoodreads } from './importers/goodreads';
import { authorKeys, mainTitleKey, titleKey } from './library-import';

const goodreadsText = readFileSync(join(__dirname, 'fixtures', 'goodreads-library.csv'), 'utf8');
const file = (text: string, name = 'goodreads_library_export.csv') => ({ name, blob: new Blob([text], { type: 'text/csv' }) });
const preview = async (text = goodreadsText) => await previewLibraryImport([file(text)]) as LibraryImportPreview;
const importAll = async (text = goodreadsText, decisions = {}) => commitImport((await preview(text)).token, decisions);
const byTitle = async (title: string) => (await getSnapshot()).books.find((book) => book.title === title)!;
async function fresh() { db.close(); await db.delete(); await db.open(); }
beforeEach(fresh);

describe('CSV reading', () => {
  it('handles quoted commas, quoted line breaks, doubled quotes, a byte order mark and semicolons', () => {
    const table = parseCsv('﻿Title,Note\n"Commas, here","Line one\nline two"\n"Say ""hi""",x\n');
    expect(table.rows).toEqual([['Commas, here', 'Line one\nline two'], ['Say "hi"', 'x']]);
    expect(parseCsv('Title;Author\r\nOne;Two\r\n').rows).toEqual([['One', 'Two']]);
    expect(parseCsv('asin\ttitle\nB0FAKE0001\tTabbed\n').rows).toEqual([['B0FAKE0001', 'Tabbed']]);
  });
});

describe('matching keys', () => {
  it('keeps real subtitles but ignores series notes, genre-only subtitles, articles, accents and name order', () => {
    expect(titleKey('The Lantern Cartographer (Tidewater Chronicles, #1)')).toBe(titleKey('Lantern Cartographer: A Novel (Tidewater Chronicles Book 1)'));
    expect(titleKey('Quiet Engines: A History of Small Machines')).toBe('quiet engines a history of small machines');
    expect(mainTitleKey('Quiet Engines: A History of Small Machines')).toBe('quiet engines');
    expect(titleKey('Notebooks: 1935-1942')).not.toBe(titleKey('Notebooks: 1942-1951'));
    expect([...authorKeys(['Ferreira, Ana Lucía'])]).toEqual([...authorKeys(['Ana Lucia Ferreira'])]);
    expect(titleKey(':')).toBe('');
  });
});

describe('Goodreads library export', () => {
  it('reads shelves, ratings, read dates and wrapped ISBNs', () => {
    const parsed = parseGoodreads(parseCsv(goodreadsText), 'export.csv');
    const [lantern, salt, notes, orchard, engines, rivers] = parsed.books;
    expect(lantern).toMatchObject({ key: 'goodreads:9000001', goodreadsId: '9000001', isbns: ['9798000000014'], format: 'physical', rating: 5,
      reading: { status: 'finished', startedAt: '2024-03-14T12:00:00.000Z', finishedAt: '2024-03-14T12:00:00.000Z' }, shelves: ['favorites', 'sea-stories'] });
    expect(lantern.notes).toBe('A slow, generous book.\n\nLoved the maps.\n\nLent to a friend in May.');
    expect(salt).toMatchObject({ isbns: [], reading: { status: 'reading', startedAt: '2025-11-01T12:00:00.000Z' } });
    expect(salt.format).toBeUndefined();
    expect(notes.isbns).toEqual(['9780999999011']);
    expect(orchard).toMatchObject({ reading: { status: 'abandoned' }, shelves: ['did-not-finish'] });
    expect(engines).toMatchObject({ format: 'audio', reading: { status: 'finished', startedAt: '2022-10-10T12:00:00.000Z' } });
    expect(engines.reading?.finishedAt).toBeUndefined();
    expect(rivers.authors).toEqual(['Ana Lucía Ferreira', 'Kenji Mori']);
    expect(parsed.warnings.some((warning) => warning.includes('read more than once'))).toBe(true);
  });

  it('previews without writing, then imports books with history, ratings, notes, shelves and owned formats', async () => {
    const before = await getSnapshot();
    const staged = await preview();
    expect(staged).toMatchObject({ format: 'library-import', total: 6, counts: { added: 6, updated: 0, unchanged: 0, deleted: 0 }, conflicts: [] });
    expect(staged.files).toEqual([{ name: 'goodreads_library_export.csv', source: 'goodreads', description: 'Goodreads library export', rows: 6 }]);
    expect((await getSnapshot()).revision).toBe(before.revision);
    expect(await importAll()).toEqual({ added: 6, updated: 0, deleted: 0 });
    const snapshot = await getSnapshot();
    expect(snapshot.books).toHaveLength(6);
    const lantern = await byTitle('The Lantern Cartographer (Tidewater Chronicles, #1)');
    expect(lantern).toMatchObject({ status: 'finished', personalRating: 5, formats: ['physical'], isbn: '9798000000014', publisher: 'Invented Harbour Press', pageCount: 312 });
    expect(lantern.tags.map((tag) => tag.name).sort()).toEqual(['favorites', 'sea-stories']);
    expect(lantern.notes).toContain('Loved the maps.');
    expect(snapshot.readingCycles.find((cycle) => cycle.workId === lantern.id)?.finishedAt).toBe('2024-03-14T12:00:00.000Z');
    expect((await byTitle('Salt and Static')).status).toBe('reading');
    expect((await byTitle('Notes from a Paper Moon')).status).toBe('to-read');
    expect((await byTitle('The Unfinished Orchard')).status).toBe('abandoned');
    expect((await byTitle('Quiet Engines: A History of Small Machines')).formats).toEqual(['audio']);
    expect((await db.entity('identifiers').toArray()).filter((row) => row.scheme === 'goodreads')).toHaveLength(6);
    expect(parseBackup(await exportBackup()).entities.works).toHaveLength(6);
  });

  it('repeating the same file or a newer export never duplicates books, cycles or ratings', async () => {
    await importAll();
    const once = parseBackup(await exportBackup()).entities;
    const again = await preview();
    expect(again.alreadyImported).toBe(true);
    await commitImport(again.token);
    const newer = goodreadsText + '9000007,The Glass Allotment,Rowan Achebe-Lind,"Achebe-Lind, Rowan",,="",="",0,3.5,Fictional Folio,Paperback,,2026,2026,,2026/12/01,to-read,,to-read,,,,0,0\n';
    const next = await preview(newer);
    expect(next.counts).toEqual({ added: 1, updated: 0, unchanged: 6, deleted: 0 });
    await commitImport(next.token);
    const twice = parseBackup(await exportBackup()).entities;
    expect(twice.works).toHaveLength(7);
    for (const table of ['readingCycles', 'statusEvents', 'personalRatings', 'notes', 'tags', 'tagAssignments', 'holdings', 'sessions'] as const) {
      expect(twice[table], table).toEqual(once[table]);
    }
    expect(twice.identifiers).toHaveLength(once.identifiers.length + 1);
  });

  it('merges a book you already own into one work, adding the format and filling an untouched to-read history', async () => {
    const workId = await addBook({ title: 'Lantern Cartographer', authors: ['Mira Okonkwo-Hale'], formats: ['digital'] });
    const staged = await preview();
    expect(staged.counts).toMatchObject({ added: 5, updated: 1 });
    expect(staged.matches).toEqual([{ incomingTitle: 'The Lantern Cartographer (Tidewater Chronicles, #1)', existingTitle: 'Lantern Cartographer', rule: 'title-author', sameImport: false }]);
    expect(await commitImport(staged.token)).toEqual({ added: 5, updated: 1, deleted: 0 });
    const book = (await getSnapshot()).books.find((item) => item.id === workId)!;
    expect(book.title).toBe('Lantern Cartographer');
    expect(book.formats).toEqual(['physical', 'digital']);
    expect(book.editions).toHaveLength(2);
    expect(book).toMatchObject({ status: 'finished', personalRating: 5 });
    expect((await getSnapshot()).books).toHaveLength(6);
  });

  it('matches by ISBN even when titles differ, and keeps local edits', async () => {
    const workId = await addBook({ title: 'Rivers Roads Lines', isbn: '9798000000038', formats: ['physical'] });
    await updateBook(workId, { title: 'My Corrected Title' });
    const staged = await preview();
    expect(staged.matches[0]).toMatchObject({ rule: 'isbn', existingTitle: 'My Corrected Title' });
    await commitImport(staged.token);
    const book = (await getSnapshot()).books.find((item) => item.id === workId)!;
    expect(book.title).toBe('My Corrected Title');
    expect(book.editions).toHaveLength(1);
    expect(book).toMatchObject({ status: 'finished', personalRating: 3 });
  });

  it('never rewrites reading history you already recorded', async () => {
    const workId = await addBook({ title: 'Salt and Static', authors: ['Devan Ruiz'] });
    await setStatus(workId, 'reading');
    await logSession({ workId, pages: 12, minutes: 20 });
    await setStatus(workId, 'finished');
    await updateBook(workId, { personalRating: 1, notes: 'My own note.' });
    const lantern = await addBook({ title: 'The Lantern Cartographer', authors: ['Mira Okonkwo-Hale'] });
    await setStatus(lantern, 'reading');
    await logSession({ workId: lantern, pages: 5 });
    const cyclesBefore = (await db.entity('readingCycles').toArray()).length;
    await importAll();
    const salt = (await getSnapshot()).books.find((item) => item.id === workId)!;
    expect(salt).toMatchObject({ status: 'finished', personalRating: 1, notes: 'My own note.' });
    expect((await getSnapshot()).books.find((item) => item.id === lantern)!.status).toBe('reading');
    expect((await db.entity('readingCycles').toArray()).filter((row) => row.workId === workId || row.workId === lantern)).toHaveLength(cyclesBefore);
  });

  it('asks before merging a same-title book with an unknown author, and skips it by default', async () => {
    await addBook({ title: 'Notes from a Paper Moon', authors: [] });
    const staged = await preview();
    expect(staged.conflicts).toHaveLength(1);
    expect(staged.conflicts[0]).toMatchObject({ kind: 'identity', entryTitle: 'Notes from a Paper Moon', defaultDecision: 'keep-local' });
    await commitImport(staged.token);
    expect((await getSnapshot()).books.filter((book) => book.title === 'Notes from a Paper Moon')).toHaveLength(1);
    await fresh();
    await addBook({ title: 'Notes from a Paper Moon', authors: [] });
    const second = await preview();
    await commitImport(second.token, { [second.conflicts[0].id]: 'use-import' });
    expect((await getSnapshot()).books.filter((book) => book.title === 'Notes from a Paper Moon')).toHaveLength(2);
  });

  it('keeps a book you deleted after an earlier import deleted unless you restore it', async () => {
    await importAll();
    const orchard = await byTitle('The Unfinished Orchard');
    await deleteBook(orchard.id);
    const newer = goodreadsText + '9000008,An Invented Afterword,Lio Brandt,"Brandt, Lio",,="",="",0,3,Fictional Folio,Paperback,,2026,2026,,2026/12/02,to-read,,to-read,,,,0,0\n';
    const staged = await preview(newer);
    expect(staged.conflicts).toEqual([expect.objectContaining({ kind: 'deleted', entryTitle: 'The Unfinished Orchard' })]);
    await commitImport(staged.token);
    expect((await getSnapshot()).books.some((book) => book.title === 'The Unfinished Orchard')).toBe(false);
    const restore = await preview(newer + '9000009,Another Invented Afterword,Lio Brandt,"Brandt, Lio",,="",="",0,3,Fictional Folio,Paperback,,2026,2026,,2026/12/03,to-read,,to-read,,,,0,0\n');
    await commitImport(restore.token, { [restore.conflicts[0].id]: 'use-import' });
    expect((await byTitle('The Unfinished Orchard')).status).toBe('abandoned');
  });

  it('keeps different volumes with the same main title and author as separate books', async () => {
    const volumes = readFileSync(join(__dirname, 'fixtures', 'goodreads-volumes.csv'), 'utf8');
    const staged = await preview(volumes);
    expect(staged.counts).toMatchObject({ added: 2, updated: 0 });
    expect(staged.matches).toEqual([]);
    expect(staged.warnings.some((warning) => warning.includes('more than once'))).toBe(false);
    await commitImport(staged.token);
    expect((await getSnapshot()).books.map((book) => book.title).sort()).toEqual(['Notebooks: 1935-1942', 'Notebooks: 1942-1951']);
  });

  it('never gives one volume another volume\'s reading history or rating', async () => {
    const workId = await addBook({ title: 'Notebooks: 1935-1942', authors: ['Wren Halloway'], formats: ['physical'] });
    const volumes = readFileSync(join(__dirname, 'fixtures', 'goodreads-volumes.csv'), 'utf8');
    const staged = await preview(volumes);
    expect(staged.counts).toMatchObject({ added: 1, updated: 1 });
    await commitImport(staged.token);
    const books = (await getSnapshot()).books;
    expect(books).toHaveLength(2);
    expect(books.find((book) => book.id === workId)).toMatchObject({ personalRating: 4, status: 'finished' });
    expect(books.find((book) => book.title === 'Notebooks: 1942-1951')).toMatchObject({ personalRating: 5, status: 'finished' });
    const cycles = (await getSnapshot()).readingCycles.filter((cycle) => cycle.workId === workId);
    expect(cycles.map((cycle) => cycle.finishedAt)).toEqual(['2023-02-10T12:00:00.000Z']);
  });

  it('asks before adding a subtitled volume to a book saved without a subtitle, and skips it by default', async () => {
    const workId = await addBook({ title: 'Notebooks', authors: ['Wren Halloway'] });
    const volumes = readFileSync(join(__dirname, 'fixtures', 'goodreads-volumes.csv'), 'utf8');
    const staged = await preview(volumes);
    expect(staged.conflicts).toHaveLength(2);
    expect(staged.conflicts[0]).toMatchObject({ entityId: workId, mergeInto: 'Notebooks', entryTitle: 'Notebooks: 1935-1942', defaultDecision: 'keep-local' });
    await commitImport(staged.token);
    expect((await getSnapshot()).books).toHaveLength(1);
    expect((await getSnapshot()).books[0].personalRating).toBeUndefined();
    await fresh();
    const second = await addBook({ title: 'Notebooks', authors: ['Wren Halloway'] });
    const again = await preview(volumes);
    await commitImport(again.token, { [again.conflicts[0].id]: 'use-import' });
    const books = (await getSnapshot()).books;
    expect(books).toHaveLength(1);
    expect(books[0]).toMatchObject({ id: second, title: 'Notebooks', personalRating: 4, status: 'finished', formats: ['physical'] });
  });

  it('a newer export moves a book on from Reading to Finished when only imports wrote its history', async () => {
    await importAll();
    expect((await byTitle('Salt and Static')).status).toBe('reading');
    const finished = goodreadsText.replace('9000002,Salt and Static,Devan Ruiz,"Ruiz, Devan",,="",="",0,3.80,Made-Up Media,Kindle Edition,240,2025,2025,,2025/11/01,currently-reading,currently-reading (#2),currently-reading,',
      '9000002,Salt and Static,Devan Ruiz,"Ruiz, Devan",,="",="",4,3.80,Made-Up Media,Kindle Edition,240,2025,2025,2025/12/05,2025/11/01,read,read (#2),read,');
    expect(finished).not.toBe(goodreadsText);
    const staged = await preview(finished);
    expect(staged.counts).toMatchObject({ updated: 1, unchanged: 5 });
    await commitImport(staged.token);
    const salt = await byTitle('Salt and Static');
    expect(salt).toMatchObject({ status: 'finished', personalRating: 4 });
    const cycles = (await getSnapshot()).readingCycles.filter((cycle) => cycle.workId === salt.id);
    expect(cycles).toHaveLength(1);
    expect(cycles[0]).toMatchObject({ startedAt: '2025-11-01T12:00:00.000Z', finishedAt: '2025-12-05T12:00:00.000Z' });
  });

  it('a format, rating or note you removed after importing stays removed on the next import', async () => {
    await importAll();
    const lantern = await byTitle('The Lantern Cartographer (Tidewater Chronicles, #1)');
    await updateBook(lantern.id, { formats: [], personalRating: null, notes: '' });
    const newer = goodreadsText + '9000010,An Invented Coda,Lio Brandt,"Brandt, Lio",,="",="",0,3,Fictional Folio,Paperback,,2026,2026,,2026/12/04,to-read,,to-read,,,,0,0\n';
    const staged = await preview(newer);
    expect(staged.counts).toMatchObject({ added: 1, updated: 0, unchanged: 6 });
    expect(staged.conflicts).toEqual([]);
    expect(staged.warnings.some((warning) => warning.includes('will stay removed'))).toBe(true);
    await commitImport(staged.token);
    expect(await byTitle('The Lantern Cartographer (Tidewater Chronicles, #1)')).toMatchObject({ formats: [], notes: '' });
    expect((await byTitle('The Lantern Cartographer (Tidewater Chronicles, #1)')).personalRating).toBeUndefined();
  });

  it('a shelf tag you removed is not added again and gets no second assignment row', async () => {
    await importAll();
    const lantern = await byTitle('The Lantern Cartographer (Tidewater Chronicles, #1)');
    const kept = lantern.tags.filter((tag) => tag.name !== 'favorites').map((tag) => tag.id);
    await updateBook(lantern.id, { tagIds: kept });
    const newer = goodreadsText + '9000011,An Invented Encore,Lio Brandt,"Brandt, Lio",,="",="",0,3,Fictional Folio,Paperback,,2026,2026,,2026/12/05,to-read,,to-read,,,,0,0\n';
    await commitImport((await preview(newer)).token);
    const favorites = (await getSnapshot()).tags.find((tag) => tag.name === 'favorites')!;
    expect(favorites.pinned).toBe(false);
    const pair = (await db.entity('tagAssignments').toArray()).filter((row) => row.workId === lantern.id && row.tagId === favorites.id);
    expect(pair.map((row) => row.state)).toEqual(['rejected']);
    expect((await byTitle('The Lantern Cartographer (Tidewater Chronicles, #1)')).tags.map((tag) => tag.name)).toEqual(['sea-stories']);
  });

  it('rejects files it does not recognise without changing the library', async () => {
    await expect(previewLibraryImport([file('Name,Colour\nInvented,Blue\n', 'other.csv')])).rejects.toThrow('other.csv was not recognised');
    await expect(previewImport(goodreadsText)).rejects.toThrow();
    expect((await getSnapshot()).books).toHaveLength(0);
  });
});
