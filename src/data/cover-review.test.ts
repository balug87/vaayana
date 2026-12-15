import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoverLookupResult, CoverReviewCandidate, CoverReviewEntry, OpenLibraryCoverCandidate, EntityTable } from '../domain/types';
import { db, readEntities, stamp } from './db';
import { addBook, deleteBook, getSnapshot, saveSettings, updateBook } from './library';
import { approveCoverCandidate, beginCoverLookup, completeCoverLookup, getCoverQueueSnapshot, getCoverReviewEntries,
  getCoverTargets, revertUploadedCover, saveUploadedCover, setCoverQueuePaused, skipCoverReview, undoCoverApproval } from './repository';
import { BACKUP_LIMITS, commitImport, exportBackup, previewImport } from './backup';
import { serializePortableBackup } from './portable-backup';
import { parseBackup } from './backup-validation';
import { exampleCoverJpeg } from './cover-test-fixtures';

async function fresh() { db.close(); await db.delete(); await db.open(); }
beforeEach(fresh);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const option = (coverId = 45): OpenLibraryCoverCandidate => ({ coverId, source: 'open-library', providerKey: '/works/OL45W',
  title: 'The Invented Review Option', authors: ['Fictional Writer'], evidence: 'title-differs', firstPublishYear: 2001 });
const identity = (entry: CoverReviewEntry) => ({ attemptId: entry.attemptId, queryFingerprint: entry.queryFingerprint,
  expectedCoverRevision: entry.expectedCoverRevision });
const target = async (id: string) => (await getCoverTargets()).find((row) => row.workId === id)!;
async function manualClaim(id: string) {
  const current = await target(id);
  return (await beginCoverLookup(id, { queryFingerprint: current.queryFingerprint, manual: true, retry: true }))!;
}
async function unresolved(id: string, candidates: CoverReviewCandidate[] = [option()]) {
  const claim = await manualClaim(id);
  expect(claim).toBeDefined();
  await completeCoverLookup(id, { attemptId: claim.attemptId, queryFingerprint: claim.target.queryFingerprint,
    result: { status: 'no-match', failureCode: 'ambiguous', candidates, reason: 'Choose a cover after checking its title and author.', responseTruncated: true } });
  return (await getCoverReviewEntries()).find((entry) => entry.target.workId === id)!;
}
async function preparedPhoto() {
  const bytes = await exampleCoverJpeg();
  return { jpeg: new Blob([bytes.buffer as ArrayBuffer], { type: 'image/jpeg' }) };
}
async function permitted() { await saveSettings({ onlineAccess: true, loadCovers: true, autoFetchCovers: false }); }

describe('device-local cover review', () => {
  it('stores bounded options without network, content revision, bibliography, history or portable schema changes', async () => {
    const id = await addBook({ title: 'The Saved Invented Book', authors: ['Saved Writer'] });
    await updateBook(id, { notes: 'Keep my private diary.' });
    await permitted();
    const before = await readEntities(), revision = (await getSnapshot()).revision;
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network is needed'));
    const entry = await unresolved(id);
    expect(entry).toMatchObject({ target: { workId: id }, decision: 'pending', candidates: [option()], responseTruncated: true });
    expect(entry.expectedCoverRevision).toBeNull();
    expect((await getSnapshot()).revision).toBe(revision);
    expect(await readEntities()).toEqual(before);
    expect(JSON.stringify(await getSnapshot())).not.toContain('The Invented Review Option');
    db.close(); await db.open();
    expect(await getCoverReviewEntries()).toEqual([entry]);
    expect((await getSnapshot()).settings.autoFetchCovers).toBe(false);
    const exported = JSON.parse(await exportBackup());
    expect(exported.schemaVersion).toBe(4);
    expect(exported.entities.coverJobs).toBeUndefined();
    expect(JSON.stringify(exported).includes('The Invented Review Option')).toBe(false);
    expect(JSON.stringify(exported).includes('responseTruncated')).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(db.verno).toBe(4);
  });

  it.each([
    { status: 'no-match', failureCode: 'ambiguous' },
    { status: 'no-match', failureCode: 'no-match' },
    { status: 'failed', failureCode: 'network' },
    { status: 'cancelled', failureCode: 'cancelled' },
  ] satisfies CoverLookupResult[])('recovers a legacy $status/$failureCode job with no candidate cache through real public APIs', async (result) => {
    const id = await addBook({ title: `Existing ${result.failureCode} saved catalog book` });
    await saveSettings({ onlineAccess: true, loadCovers: true, autoFetchCovers: true });
    const current = await target(id);
    const old = (await beginCoverLookup(id, { queryFingerprint: current.queryFingerprint }))!;
    // This is the pre-review release's exact public result shape, not an IDB seed or a new import.
    await completeCoverLookup(id, { attemptId: old.attemptId, queryFingerprint: current.queryFingerprint, result });
    await saveSettings({ autoFetchCovers: false });
    db.close(); await db.open();
    const [legacy] = await getCoverReviewEntries();
    expect(legacy).toMatchObject({ target: { workId: id, editionId: current.editionId }, candidates: [], status: result.status, decision: 'pending' });
    expect((await getSnapshot()).books.map((book) => book.id)).toEqual([id]);
    expect(await beginCoverLookup(id, { queryFingerprint: current.queryFingerprint })).toBeUndefined();
    const entry = await unresolved(id);
    expect(entry.attemptId).not.toBe(old.attemptId);
    expect(await approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:45' })).toMatchObject({ applied: true });
    expect((await getSnapshot()).books[0].cover).toMatchObject({ kind: 'provider', coverId: 45 });
    expect((await getSnapshot()).settings.autoFetchCovers).toBe(false);
    expect(await getCoverReviewEntries()).toEqual([]);
  });

  it('approves a Google Books option as a google cover that survives backup, and rejects invalid Google options', async () => {
    const id = await addBook({ title: 'Saved Google option book', authors: ['Saved Author'] });
    await permitted();
    const google: CoverReviewCandidate = { source: 'google-books', volumeId: 'gVolume12345', title: 'Saved Google option book', authors: ['Saved Author'], evidence: 'exact-title-author', publishedDate: '2019' };
    const entry = await unresolved(id, [option(), google]);
    expect(entry.candidates.map((row) => row.source)).toEqual(['open-library', 'google-books']);
    expect(await approveCoverCandidate(id, { ...identity(entry), optionKey: 'google:gVolume12345' })).toMatchObject({ applied: true });
    expect((await getSnapshot()).books[0].cover).toMatchObject({ kind: 'google', volumeId: 'gVolume12345' });
    // The choice travels in backups and comes back on import.
    const exported = await exportBackup();
    expect(parseBackup(exported).entities.coverStates[0].google?.volumeId).toBe('gVolume12345');
    await fresh(); await commitImport((await previewImport(exported)).token);
    expect((await getSnapshot()).books[0].cover).toMatchObject({ kind: 'google', volumeId: 'gVolume12345' });
    // Invalid Google options are refused before anything is saved.
    const other = await addBook({ title: 'Second Google book', authors: ['Saved Author'] });
    const claim = await manualClaim(other);
    for (const bad of [{ ...google, volumeId: 'bad id' }, { ...google, coverId: 1 }, { ...google, providerKey: '/works/OL1W' }]) {
      await expect(completeCoverLookup(other, { attemptId: claim.attemptId, queryFingerprint: claim.target.queryFingerprint,
        result: { status: 'no-match', candidates: [bad as CoverReviewCandidate] } })).rejects.toThrow();
    }
  });

  it('approves only a retained option locally after lease expiry, queue pause and automatic lookup being off', async () => {
    const id = await addBook({ title: 'Saved approval-only book', authors: ['Saved Author'], purpose: 'Keep purpose' });
    await updateBook(id, { notes: 'Keep diary' });
    await permitted();
    const entry = await unresolved(id);
    const nonCover = db.tables.map((row) => row.name).filter((name) => !['coverStates', 'coverJobs', 'meta'].includes(name)) as EntityTable[];
    const records = await Promise.all(nonCover.map((name) => db.table(name).toArray()));
    const job = await db.table('coverJobs').get(id);
    await db.table('coverJobs').put({ ...job, leaseUntil: 0 });
    await setCoverQueuePaused(true);
    const revision = (await getSnapshot()).revision;
    vi.stubGlobal('navigator', { onLine: false });
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Approval saves a local reference'));
    expect(await approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:999' })).toEqual({ applied: false });
    const results = await Promise.all([
      approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:45' }),
      approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:45' }),
    ]);
    expect(results.filter((row) => row.applied)).toHaveLength(1);
    expect((await getSnapshot()).revision).toBe(revision + 1);
    expect((await getCoverQueueSnapshot()).jobs[0]).toMatchObject({ status: 'found', reviewDecision: 'approved' });
    expect(await Promise.all(nonCover.map((name) => db.table(name).toArray()))).toEqual(records);
    expect(fetch).not.toHaveBeenCalled();
    const exported = await exportBackup();
    expect(parseBackup(exported).entities.coverStates[0].provider?.coverId).toBe(45);
    await fresh(); await commitImport((await previewImport(exported)).token);
    expect((await getSnapshot()).books[0].cover).toMatchObject({ kind: 'provider', coverId: 45 });
    expect((await getSnapshot()).settings.autoFetchCovers).toBe(false);
    expect((await getCoverQueueSnapshot()).jobs).toEqual([]);
  });

  it('keeps skip durable without content revisions or automatic retries, and reopens only on explicit manual Find', async () => {
    const id = await addBook({ title: 'Saved skipped choice' }); await permitted();
    const entry = await unresolved(id), revision = (await getSnapshot()).revision;
    expect(await skipCoverReview(id, identity(entry))).toEqual({ applied: true });
    expect((await getSnapshot()).revision).toBe(revision);
    expect(await getCoverReviewEntries()).toEqual([]);
    expect((await getCoverReviewEntries({ includeSkipped: true }))[0]).toMatchObject({ decision: 'skipped', candidates: [option()] });
    expect(await approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:45' })).toEqual({ applied: false });
    db.close(); await db.open(); await saveSettings({ autoFetchCovers: true });
    expect(await getCoverReviewEntries()).toEqual([]);
    expect(await beginCoverLookup(id, { queryFingerprint: entry.queryFingerprint, retry: true })).toBeUndefined();
    const replacement = await unresolved(id, [option(46)]);
    expect(replacement.decision).toBe('pending');
    expect(replacement.attemptId).not.toBe(entry.attemptId);
    expect(await approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:45' })).toEqual({ applied: false });
    expect(await approveCoverCandidate(id, { ...identity(replacement), optionKey: 'ol:46' })).toMatchObject({ applied: true });
  });

  it('drops stale cached options but leaves edited existing books findable, and skips against the current saved identity', async () => {
    const id = await addBook({ title: 'Old saved title' }); await permitted();
    const old = await unresolved(id);
    await updateBook(id, { title: 'A new saved title' });
    expect(await skipCoverReview(id, identity(old))).toEqual({ applied: false });
    expect(await approveCoverCandidate(id, { ...identity(old), optionKey: 'ol:45' })).toEqual({ applied: false });
    const [current] = await getCoverReviewEntries();
    expect(current).toMatchObject({ target: { workId: id, title: 'A new saved title' }, attemptId: old.attemptId, candidates: [] });
    expect(current.queryFingerprint).not.toBe(old.queryFingerprint);
    expect(current.reason).toBeUndefined();
    const revision = (await getSnapshot()).revision;
    expect(await skipCoverReview(id, identity(current))).toEqual({ applied: true });
    expect((await getSnapshot()).revision).toBe(revision);
    expect((await getCoverQueueSnapshot()).jobs[0]).toMatchObject({ queryFingerprint: current.queryFingerprint, reviewDecision: 'skipped' });
    expect((await getCoverQueueSnapshot()).jobs[0].candidates).toBeUndefined();
    await saveSettings({ autoFetchCovers: true }); db.close(); await db.open();
    expect(await beginCoverLookup(id, { queryFingerprint: current.queryFingerprint })).toBeUndefined();
    expect(await beginCoverLookup(id, { queryFingerprint: current.queryFingerprint, retry: true })).toBeUndefined();
    expect(await approveCoverCandidate(id, { ...identity(current), optionKey: 'ol:45' })).toEqual({ applied: false });
    expect((await getCoverReviewEntries({ includeSkipped: true }))[0].candidates).toEqual([]);
  });

  it('hides live claims and rejects old completion, skip and approval after a replacement attempt', async () => {
    const id = await addBook({ title: 'Saved attempt race' }); await permitted();
    const old = await unresolved(id), replacement = await manualClaim(id);
    expect(await getCoverReviewEntries({ includeSkipped: true })).toEqual([]);
    expect(await approveCoverCandidate(id, { ...identity(old), optionKey: 'ol:45' })).toEqual({ applied: false });
    expect(await skipCoverReview(id, identity(old))).toEqual({ applied: false });
    expect(await completeCoverLookup(id, { attemptId: old.attemptId, queryFingerprint: old.queryFingerprint,
      result: { status: 'no-match', candidates: [option(99)] } })).toEqual({ applied: false });
    await completeCoverLookup(id, { attemptId: replacement.attemptId, queryFingerprint: replacement.target.queryFingerprint,
      result: { status: 'no-match', candidates: [option(46)] } });
    expect((await getCoverReviewEntries())[0].candidates).toEqual([option(46)]);
  });
  it('lets a current manual running attempt be skipped atomically without exposing running entries or accepting its late result', async () => {
    const id = await addBook({ title: 'Saved manual skip in flight' }); await permitted();
    const claim = await manualClaim(id), revision = (await getSnapshot()).revision;
    expect(await getCoverReviewEntries({ includeSkipped: true })).toEqual([]);
    const current = { attemptId: claim.attemptId, queryFingerprint: claim.target.queryFingerprint,
      expectedCoverRevision: claim.target.coverRevision };
    expect(await skipCoverReview(id, current)).toEqual({ applied: true });
    expect((await getSnapshot()).revision).toBe(revision);
    expect(await completeCoverLookup(id, { attemptId: claim.attemptId, queryFingerprint: claim.target.queryFingerprint,
      result: { status: 'no-match', candidates: [option()] } })).toEqual({ applied: false });
    expect((await getCoverQueueSnapshot()).jobs[0]).toMatchObject({ status: 'cancelled', reviewDecision: 'skipped' });
    expect((await getCoverQueueSnapshot()).jobs[0].candidates).toBeUndefined();
    expect(await getCoverReviewEntries()).toEqual([]);
    expect((await getCoverReviewEntries({ includeSkipped: true }))[0]).toMatchObject({ decision: 'skipped', candidates: [] });
  });
  it.each(['edit', 'upload', 'delete', 'master-off', 'covers-off', 'pause'] as const)(
    'does not cache a late candidate list after %s invalidates the active manual claim', async (change) => {
      const id = await addBook({ title: 'Saved late candidate request' }); await permitted();
      const claim = await manualClaim(id);
      if (change === 'edit') await updateBook(id, { title: 'Changed during candidate lookup' });
      if (change === 'upload') await saveUploadedCover(id, await preparedPhoto(), { expectedCoverRevision: null });
      if (change === 'delete') await deleteBook(id);
      if (change === 'master-off') await saveSettings({ onlineAccess: false });
      if (change === 'covers-off') await saveSettings({ loadCovers: false });
      if (change === 'pause') await setCoverQueuePaused(true);
      expect(await completeCoverLookup(id, { attemptId: claim.attemptId, queryFingerprint: claim.target.queryFingerprint,
        result: { status: 'no-match', candidates: [option()] } })).toEqual({ applied: false });
      expect((await getCoverQueueSnapshot()).jobs[0]?.candidates).toBeUndefined();
      expect((await db.entity('coverStates').where('workId').equals(id).first())?.provider).toBeUndefined();
    });

  it.each(['title', 'author', 'upload', 'upload-remove', 'delete', 'master-off', 'covers-off'] as const)(
    'cannot approve or retain a late fetched review after %s changes the saved target', async (change) => {
      const id = await addBook({ title: 'Saved stale review', authors: ['Original Author'] }); await permitted();
      const entry = await unresolved(id);
      if (change === 'title') await updateBook(id, { title: 'Changed book identity' });
      if (change === 'author') await updateBook(id, { authors: ['Changed Author'] });
      if (change === 'upload' || change === 'upload-remove') {
        await saveUploadedCover(id, await preparedPhoto(), { expectedCoverRevision: null });
        if (change === 'upload-remove') await revertUploadedCover(id);
      }
      if (change === 'delete') await deleteBook(id);
      if (change === 'master-off') await saveSettings({ onlineAccess: false });
      if (change === 'covers-off') await saveSettings({ loadCovers: false });
      const revision = (await getSnapshot()).revision;
      expect(await approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:45' })).toEqual({ applied: false });
      expect((await getSnapshot()).revision).toBe(revision);
      expect((await db.entity('coverStates').where('workId').equals(id).first())?.provider).toBeUndefined();
      if (change === 'upload') expect(await getCoverReviewEntries({ includeSkipped: true })).toEqual([]);
      if (change === 'delete') {
        expect(await db.table('coverJobs').get(id)).toBeUndefined();
        expect(await getCoverReviewEntries()).toEqual([]);
        expect(JSON.stringify(await db.entity('tombstones').toArray())).not.toContain('The Invented Review Option');
      }
    });

  it('protects bibliographic provider covers against an unreviewed concurrent replacement even with a null portable revision', async () => {
    const id = await addBook({ title: 'Saved bibliographic provider cover' });
    await updateBook(id, { coverId: 40 }); await permitted();
    const entry = await unresolved(id);
    expect(entry.expectedCoverRevision).toBeNull();
    expect(entry.target.cover).toEqual({ kind: 'provider', coverId: 40 });
    await updateBook(id, { coverId: 41 });
    expect((await getCoverReviewEntries())[0].candidates).toEqual([]);
    expect(await approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:45' })).toEqual({ applied: false });
    expect((await getSnapshot()).books[0].cover).toEqual({ kind: 'provider', coverId: 41 });
    const corrected = await unresolved(id);
    expect(await approveCoverCandidate(id, { ...identity(corrected), optionKey: 'ol:45' })).toMatchObject({ applied: true });
    expect((await getSnapshot()).books[0].cover).toMatchObject({ kind: 'provider', coverId: 45 });
  });

  it('retains cached text under disabled permissions without fetching, but blocks approval and manual acquisition', async () => {
    const id = await addBook({ title: 'Saved offline review' }); await permitted();
    const entry = await unresolved(id);
    await saveSettings({ onlineAccess: false, loadCovers: false });
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No remote access'));
    expect((await getCoverReviewEntries())[0].candidates).toEqual([option()]);
    expect(await approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:45' })).toEqual({ applied: false });
    expect(await manualClaim(id)).toBeUndefined();
    expect(await skipCoverReview(id, identity(entry))).toEqual({ applied: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rolls back both portable approval and operational decision when its final storage write fails', async () => {
    const id = await addBook({ title: 'Saved quota race' }); await permitted();
    const entry = await unresolved(id), revision = (await getSnapshot()).revision;
    const spy = vi.spyOn(db.table('coverJobs'), 'put').mockRejectedValueOnce(new DOMException('Storage quota', 'QuotaExceededError'));
    await expect(approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:45' })).rejects.toThrow('Storage quota');
    spy.mockRestore();
    expect((await getSnapshot()).revision).toBe(revision);
    expect(await db.entity('coverStates').count()).toBe(0);
    expect((await getCoverReviewEntries())[0]).toEqual(entry);
  });
});

describe('strict operational cover-review validation', () => {
  it('accepts all declared bounds and evidence labels without storing arbitrary provider metadata', async () => {
    const id = await addBook({ title: 'Saved bounded candidates' }); await permitted();
    const evidence = ['exact-title-author', 'title-differs', 'author-differs', 'author-unverified', 'identifier-unconfirmed'] as const;
    const candidates = Array.from({ length: 12 }, (_, index): OpenLibraryCoverCandidate => ({
      ...option(index ? index : 1_000_000_000), providerKey: `/books/OL${index}M`, title: 't'.repeat(1000),
      authors: Array.from({ length: 20 }, () => 'a'.repeat(500)), evidence: evidence[index % evidence.length],
      firstPublishYear: index % 2 ? 1 : 9999, publishedDate: 'd'.repeat(100),
    }));
    const claim = await manualClaim(id), revision = (await getSnapshot()).revision;
    expect(await completeCoverLookup(id, { attemptId: claim.attemptId, queryFingerprint: claim.target.queryFingerprint,
      result: { status: 'no-match', candidates, reason: 'r'.repeat(500), responseTruncated: false } })).toEqual({ applied: true });
    expect((await getCoverReviewEntries())[0].candidates).toEqual(candidates);
    expect((await getSnapshot()).revision).toBe(revision);
  });

  it('rejects unsafe IDs, sources, URLs, extra keys, fabricated confidence, oversize strings/arrays and invalid edition dates atomically', async () => {
    const id = await addBook({ title: 'Saved hostile provider payload' }); await permitted();
    const claim = await manualClaim(id), revision = (await getSnapshot()).revision;
    const base = option();
    const invalid = [
      { ...base, coverId: 0 }, { ...base, coverId: -1 }, { ...base, coverId: 1.5 }, { ...base, coverId: 1_000_000_001 },
      { ...base, coverId: Number.NaN }, { ...base, coverId: '45' }, { ...base, source: 'unknown' },
      { ...base, providerKey: 'https://openlibrary.org/works/OL45W' }, { ...base, providerKey: '/works/OL45W?private=yes' },
      { ...base, providerKey: '/books/OL45W' }, { ...base, providerKey: 'javascript:alert(1)' },
      { ...base, title: '' }, { ...base, title: 't'.repeat(1001) }, { ...base, authors: Array(21).fill('a') },
      { ...base, authors: ['a'.repeat(501)] }, { ...base, authors: [null] }, { ...base, authors: 'author' },
      { ...base, evidence: '99% confident' }, { ...base, confidence: 99 }, { ...base, sourceUrl: 'https://untrusted.invalid' },
      { ...base, firstPublishYear: 0 }, { ...base, firstPublishYear: 10_000 }, { ...base, firstPublishYear: 2001.5 },
      { ...base, publishedDate: '2001' }, { ...base, providerKey: '/books/OL45M', publishedDate: 'd'.repeat(101) },
      Object.assign(Object.create({ sourceUrl: 'https://untrusted.invalid' }), base),
      JSON.parse(JSON.stringify(base).replace('"title":', '"__proto__":{},"title":')),
    ];
    for (const candidate of invalid) {
      await expect(completeCoverLookup(id, { attemptId: claim.attemptId, queryFingerprint: claim.target.queryFingerprint,
        result: { status: 'no-match', candidates: [candidate as CoverReviewCandidate] } })).rejects.toThrow();
    }
    for (const result of [
      { status: 'no-match', candidates: [base, base] },
      { status: 'no-match', candidates: Array.from({ length: 13 }, (_, i) => option(i + 1)) },
      { status: 'no-match', reason: 'r'.repeat(501) }, { status: 'no-match', responseTruncated: 'yes' },
      { status: 'found', coverId: 45, candidates: [base] }, { status: 'failed', candidates: [base] },
    ]) await expect(completeCoverLookup(id, { attemptId: claim.attemptId, queryFingerprint: claim.target.queryFingerprint,
      result: result as CoverLookupResult })).rejects.toThrow();
    expect((await getSnapshot()).revision).toBe(revision);
    expect((await getCoverQueueSnapshot()).jobs[0]).toMatchObject({ status: 'running' });
    expect((await getCoverQueueSnapshot()).jobs[0].candidates).toBeUndefined();
    expect(await db.entity('coverStates').count()).toBe(0);
  });

  it('rejects approval that would exceed the exact canonical 20 MiB cap, without changing cover, job or content revision', async () => {
    const id = await addBook({ title: 'Saved near-cap approval' }); await permitted();
    const entry = await unresolved(id);
    const entities = await readEntities(), meta = await db.meta.get('library');
    // ASCII fixture notes let us fill measured UTF-8 headroom exactly without relaxing a record limit.
    entities.notes = Array.from({ length: 1020 }, () => stamp({ workId: id, text: 'x'.repeat(20_000) }));
    const baseBytes = new TextEncoder().encode(serializePortableBackup(meta!.libraryId, entities).text).byteLength;
    let remaining = BACKUP_LIMITS.bytes - 100 - baseBytes;
    expect(remaining).toBeGreaterThan(0);
    while (remaining > 21_000) {
      const note = stamp({ workId: id, text: 'x'.repeat(20_000) });
      entities.notes.push(note);
      remaining = BACKUP_LIMITS.bytes - 100 -
        new TextEncoder().encode(serializePortableBackup(meta!.libraryId, entities).text).byteLength;
    }
    const last = stamp({ workId: id, text: '' }); entities.notes.push(last);
    const overheadBytes = new TextEncoder().encode(serializePortableBackup(meta!.libraryId, entities).text).byteLength;
    last.text = 'x'.repeat(BACKUP_LIMITS.bytes - 100 - overheadBytes);
    expect(new TextEncoder().encode(serializePortableBackup(meta!.libraryId, entities).text).byteLength).toBe(BACKUP_LIMITS.bytes - 100);
    await db.entity('notes').bulkAdd(entities.notes);
    const revision = (await getSnapshot()).revision;
    await expect(approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:45' })).rejects.toThrow('20 MiB');
    expect((await getSnapshot()).revision).toBe(revision);
    expect(await db.entity('coverStates').count()).toBe(0);
    expect((await getCoverReviewEntries())[0]).toEqual(entry);
  }, 30_000);
  it('undoes an approval: the earlier cover returns and the book is back in review with the same options', async () => {
    await permitted();
    const id = await addBook({ title: 'The Undo Invented Book', authors: ['Fictional Writer'] });
    const entry = await unresolved(id, [option(45), option(46)]);
    const approved = await approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:46' });
    expect(approved.applied).toBe(true);
    expect((await getSnapshot()).books[0].cover).toMatchObject({ kind: 'provider', coverId: 46 });
    expect(await undoCoverApproval(approved.undo!)).toEqual({ applied: true });
    expect((await getSnapshot()).books[0].cover?.kind).toBe('none');
    const back = (await getCoverReviewEntries()).find((row) => row.target.workId === id)!;
    expect(back.candidates.map((row) => (row as OpenLibraryCoverCandidate).coverId)).toEqual([45, 46]);
    // The book can be approved again, and the same undo cannot run twice.
    expect(await undoCoverApproval(approved.undo!)).toEqual({ applied: false });
    expect((await approveCoverCandidate(id, { ...identity(back), optionKey: 'ol:45' })).applied).toBe(true);
    expect((await getSnapshot()).books[0].cover).toMatchObject({ kind: 'provider', coverId: 45 });
  });
  it('refuses an undo after anything else changed the cover, and never removes a photo', async () => {
    await permitted();
    const id = await addBook({ title: 'The Photo After Approval', authors: ['Fictional Writer'] });
    const entry = await unresolved(id);
    const approved = await approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:45' });
    const revision = (await target(id)).coverRevision;
    await saveUploadedCover(id, await preparedPhoto(), { expectedCoverRevision: revision });
    expect(await undoCoverApproval(approved.undo!)).toEqual({ applied: false });
    expect((await getSnapshot()).books[0].cover?.kind).toBe('uploaded');
  });
  it('restores an earlier Google Books choice when an Open Library approval is undone', async () => {
    await permitted();
    const id = await addBook({ title: 'The Google Then Library Book', authors: ['Fictional Writer'] });
    const google: CoverReviewCandidate = { source: 'google-books', volumeId: 'inventedVol1', title: 'The Google Then Library Book', authors: ['Fictional Writer'], evidence: 'exact-title-author' };
    let entry = await unresolved(id, [google]);
    expect((await approveCoverCandidate(id, { ...identity(entry), optionKey: 'google:inventedVol1' })).applied).toBe(true);
    entry = await unresolved(id, [option(47)]);
    const approved = await approveCoverCandidate(id, { ...identity(entry), optionKey: 'ol:47' });
    expect((await getSnapshot()).books[0].cover).toMatchObject({ kind: 'provider', coverId: 47 });
    expect((await undoCoverApproval(approved.undo!)).applied).toBe(true);
    expect((await getSnapshot()).books[0].cover).toMatchObject({ kind: 'google', volumeId: 'inventedVol1' });
  });
});
