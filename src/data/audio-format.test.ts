import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { BackupDocument } from '../domain/types';
import { db, stamp } from './db';
import { addBook, getSnapshot, updateBook } from './library';
import { commitImport, exportBackup, previewImport } from './backup';
import { CURRENT_BACKUP_SCHEMA, parseBackup } from './backup-validation';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');
async function fresh() { db.close(); await db.delete(); await db.open(); }
beforeEach(fresh);

describe('audiobook format and backup schema 4', () => {
  it('saves, edits and exports an audiobook holding next to physical and digital', async () => {
    const workId = await addBook({ title: 'The Invented Listening Room', authors: ['Imaginary Narrator'], formats: ['audio'] });
    expect((await getSnapshot()).books[0].formats).toEqual(['audio']);
    await updateBook(workId, { formats: ['physical', 'audio'] });
    expect((await getSnapshot()).books[0].formats).toEqual(['physical', 'audio']);
    const document = parseBackup(await exportBackup());
    expect(document.schemaVersion).toBe(CURRENT_BACKUP_SCHEMA);
    expect(document.entities.holdings.map((row) => row.format).sort()).toEqual(['audio', 'physical']);
  });

  it('round trips audio holdings and ASIN/Goodreads identifiers into an empty library', async () => {
    const workId = await addBook({ title: 'A Made-Up Audio Atlas', formats: ['digital', 'audio'] });
    const editionId = (await getSnapshot()).books[0].editionId;
    await db.entity('identifiers').bulkAdd([
      stamp({ entityId: editionId, entityType: 'edition' as const, scheme: 'asin' as const, value: 'B0FAKE1234' }),
      stamp({ entityId: editionId, entityType: 'edition' as const, scheme: 'goodreads' as const, value: '12345' }),
    ]);
    const text = await exportBackup();
    await fresh();
    await commitImport((await previewImport(text)).token);
    const book = (await getSnapshot()).books[0];
    expect(book.id).toBe(workId);
    expect(book.formats).toEqual(['digital', 'audio']);
    expect((await db.entity('identifiers').toArray()).map((row) => `${row.scheme}:${row.value}`).sort()).toEqual(['asin:B0FAKE1234', 'goodreads:12345']);
  });

  it('still imports an unedited schema 3 backup, upgrading it to schema 4 without changing records', async () => {
    const text = fixture('backup-schema3.example.json');
    const original = JSON.parse(text) as BackupDocument;
    expect(original.schemaVersion).toBe(3);
    expect(parseBackup(text).schemaVersion).toBe(4);
    await commitImport((await previewImport(text)).token);
    const snapshot = await getSnapshot();
    expect(snapshot.books.map((book) => book.title).sort()).toEqual(original.entities.works.map((work) => work.title).sort());
    const exported = parseBackup(await exportBackup());
    expect(exported.entities.holdings).toEqual(original.entities.holdings);
    expect(exported.entities.sessions).toEqual(original.entities.sessions);
    expect(exported.entities.coverStates).toEqual(original.entities.coverStates);
  });

  it('still imports schema 1 and 2 backups', async () => {
    type Loose = { schemaVersion: number; entities: Record<string, unknown> & { settings: { value: Record<string, unknown> }[] } };
    const current = JSON.parse(fixture('backup-schema3.example.json')) as Loose;
    const schema2 = structuredClone(current); schema2.schemaVersion = 2;
    delete schema2.entities.coverStates;
    for (const row of schema2.entities.settings) delete row.value.autoFetchCovers;
    expect(parseBackup(JSON.stringify(schema2)).schemaVersion).toBe(4);
    const schema1 = structuredClone(schema2); schema1.schemaVersion = 1;
    for (const table of ['tombstones', 'mergeLineage', 'importReceipts']) delete schema1.entities[table];
    expect(parseBackup(JSON.stringify(schema1)).schemaVersion).toBe(4);
  });

  it('rejects schema 4 values hidden inside an older schema version', async () => {
    await addBook({ title: 'An Invented Mislabelled Backup', formats: ['audio'] });
    const audio = JSON.parse(await exportBackup()) as BackupDocument;
    audio.schemaVersion = 3;
    await expect(previewImport(JSON.stringify(audio))).rejects.toThrow('Audiobook holdings require backup schema version 4');
    await fresh();
    await addBook({ title: 'Another Invented Mislabelled Backup', formats: ['digital'] });
    const editionId = (await getSnapshot()).books[0].editionId;
    await db.entity('identifiers').add(stamp({ entityId: editionId, entityType: 'edition' as const, scheme: 'asin' as const, value: 'B0FAKE9999' }));
    const asin = JSON.parse(await exportBackup()) as BackupDocument;
    asin.schemaVersion = 3;
    await expect(previewImport(JSON.stringify(asin))).rejects.toThrow('ASIN and Goodreads identifiers require backup schema version 4');
  });

  it('rejects malformed external identifiers and unknown formats', async () => {
    await addBook({ title: 'An Invented Strict Shelf', formats: ['digital'] });
    const editionId = (await getSnapshot()).books[0].editionId;
    const base = JSON.parse(await exportBackup()) as BackupDocument;
    const badAsin = structuredClone(base);
    badAsin.entities.identifiers.push(stamp({ entityId: editionId, entityType: 'edition' as const, scheme: 'asin' as const, value: 'not-an-asin' }));
    expect(() => parseBackup(JSON.stringify(badAsin))).toThrow('Invalid external identifier');
    const badFormat = structuredClone(base);
    (badFormat.entities.holdings[0] as { format: string }).format = 'cassette';
    expect(() => parseBackup(JSON.stringify(badFormat))).toThrow('Invalid enum value');
    await expect(addBook({ title: 'Unknown format', formats: ['cassette' as never] })).rejects.toThrow('Unknown holding format');
  });
});
