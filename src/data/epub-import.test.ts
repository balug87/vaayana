import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LibraryImportPreview } from '../domain/types';
import { db } from './db';
import { addBook, getSnapshot } from './library';
import { cancelImport, commitImport, exportBackup, previewLibraryImport } from './backup';
import { saveUploadedCover } from './covers';
import { parseBackup } from './backup-validation';
import { parseEpub } from './importers/epub';
import { exampleCoverJpeg } from './cover-test-fixtures';
import { parseXml, findAll, textOf } from './xml';
import { openZip } from './zip';

const epub = (name: string) => ({ name, blob: new Blob([readFileSync(join(__dirname, 'fixtures', 'epub', name))]) });
/** Stands in for the browser's canvas normaliser: always returns a small generated JPEG. */
const prepareCover = async (image: Blob) => { expect(image.size).toBeGreaterThan(0); return new Blob([(await exampleCoverJpeg()).buffer as ArrayBuffer], { type: 'image/jpeg' }); };
async function fresh() { db.close(); await db.delete(); await db.open(); }
beforeEach(fresh);

describe('EPUB reading', () => {
  it('reads an EPUB 3 package: main title, authors only, ISBN, language, publisher and the cover-image item', async () => {
    const { name, blob } = epub('lantern-cartographer.epub');
    const result = await parseEpub(name, blob, prepareCover);
    expect(result.warning).toBeUndefined();
    expect(result.book).toMatchObject({
      key: 'epub:isbn:9798000000045', title: 'The Lantern Cartographer', authors: ['Mira Okonkwo-Hale'], isbns: ['9798000000045'], format: 'digital',
      metadata: { language: 'en', publisher: 'Invented Harbour Press & Sons', publishedDate: '2021-04-01', description: 'An invented sea story.', subjects: ['Invented maps'] },
    });
    expect(typeof result.book?.cover).toBe('function');
    expect(await (result.book?.cover as () => Promise<unknown>)()).toMatchObject({ mime: 'image/jpeg', width: 32, height: 48 });
  });

  it('reads an EPUB 2 package with opf:role creators, a UUID identifier, CDATA and a meta cover', async () => {
    const { name, blob } = epub('small-weather.epub');
    const result = await parseEpub(name, blob, prepareCover);
    expect(result.book).toMatchObject({ key: 'epub:id:urn:uuid:3f1d2c4b-0000-4000-8000-00000000e2b2', title: 'Small Weather, Large Rooms', authors: ['Lio Brandt'], isbns: [], metadata: { language: 'de' } });
    expect(await (result.book?.cover as () => Promise<{ mime: string }>)()).toMatchObject({ mime: 'image/jpeg' });
  });

  it('skips files that are not EPUBs and leaves out covers it cannot prepare', async () => {
    expect((await parseEpub('notes.epub', new Blob(['not a zip']))).warning).toContain('not a readable EPUB');
    const failing = await previewLibraryImport([epub('small-weather.epub')], { prepareCover: async () => { throw new Error('decode failed'); } }) as LibraryImportPreview;
    expect(failing.counts.added).toBe(1);
    expect(failing.warnings).toContain('1 embedded cover could not be read and was left out.');
    cancelImport(failing.token);
    await expect(previewLibraryImport([{ name: 'a.epub', blob: new Blob(['x']) }, { name: 'b.epub', blob: new Blob(['y']) }]))
      .rejects.toThrow('No books were found in the chosen files. a.epub is not a readable EPUB and was skipped. b.epub is not a readable EPUB and was skipped.');
  });

  it('prepares covers only for books that will get one, once per file', async () => {
    let prepared = 0;
    const counting = async (image: Blob) => { prepared++; return prepareCover(image); };
    const files = [epub('lantern-cartographer.epub'), epub('small-weather.epub')];
    await addBook({ title: 'The Lantern Cartographer', authors: ['Mira Okonkwo-Hale'] });
    const lantern = (await getSnapshot()).books[0];
    await saveUploadedCover(lantern.id, { jpeg: new Blob([(await exampleCoverJpeg()).buffer as ArrayBuffer], { type: 'image/jpeg' }) }, { expectedCoverRevision: null });
    const first = await previewLibraryImport(files, { prepareCover: counting });
    expect(prepared).toBe(1);
    cancelImport(first.token);
    // The same chosen files staged again, as "Download a pre-import backup" does, reuse the prepared cover.
    const again = await previewLibraryImport(files, { prepareCover: counting });
    expect(prepared).toBe(1);
    cancelImport(again.token);
  });

  it('keeps text and inline elements in document order', () => {
    expect(textOf(findAll(parseXml('<a><b>inner</b> outer <i>tail</i></a>'), 'a')[0])).toBe('inner outer tail');
  });

  it('reads stored and deflated ZIP entries and decodes XML entities without resolving anything external', async () => {
    const archive = await openZip(epub('lantern-cartographer.epub').blob);
    expect(archive.entries.find((entry) => entry.name === 'mimetype')?.method).toBe(0);
    expect(archive.entries.find((entry) => entry.name === 'OEBPS/content.opf')?.method).toBe(8);
    const doc = parseXml('<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><a b="&quot;1&quot;">&e; &#x41;&amp;<c/>tail</a>');
    expect(findAll(doc, 'a')[0].attributes.b).toBe('"1"');
    expect(textOf(findAll(doc, 'a')[0])).toBe('&e; A&tail');
  });
});

describe('EPUB import', () => {
  it('imports several EPUBs at once with their covers, which stay as uploaded covers in backups', async () => {
    const preview = await previewLibraryImport([epub('lantern-cartographer.epub'), epub('small-weather.epub')], { prepareCover }) as LibraryImportPreview;
    expect(preview.files).toEqual([{ name: '2 EPUB files', source: 'epub', description: 'EPUB books', rows: 2 }]);
    expect(preview.counts.added).toBe(2);
    await commitImport(preview.token);
    const books = (await getSnapshot()).books;
    expect(books.map((book) => book.title).sort()).toEqual(['Small Weather, Large Rooms', 'The Lantern Cartographer']);
    for (const book of books) expect(book).toMatchObject({ formats: ['digital'], cover: { kind: 'uploaded', mime: 'image/jpeg' } });
    expect(parseBackup(await exportBackup()).entities.coverStates).toHaveLength(2);
  });

  it('adds the ebook to a paperback you already have and uses the EPUB cover when the book had none', async () => {
    const workId = await addBook({ title: 'The Lantern Cartographer', authors: ['Mira Okonkwo-Hale'], formats: ['physical'] });
    const preview = await previewLibraryImport([epub('lantern-cartographer.epub')], { prepareCover }) as LibraryImportPreview;
    expect(preview.matches[0]).toMatchObject({ rule: 'title-author', existingTitle: 'The Lantern Cartographer' });
    await commitImport(preview.token);
    const book = (await getSnapshot()).books.find((item) => item.id === workId)!;
    expect(book.formats).toEqual(['physical', 'digital']);
    expect(book.cover?.kind).toBe('uploaded');
    const again = await previewLibraryImport([epub('lantern-cartographer.epub')], { prepareCover }) as LibraryImportPreview;
    expect(again.counts).toMatchObject({ added: 0, updated: 0, unchanged: 1 });
  });
});
