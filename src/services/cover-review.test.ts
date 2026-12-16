import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as repository from '../data/repository';
import { exampleCoverJpeg } from '../data/cover-test-fixtures';
import { fetchCoverReviewOptions } from './cover-review';
import { findCoverOptions } from './covers';
import { setNetworkPreferences } from './network';
import { MetadataClient, metadataClient } from './books';
import { candidateKey } from '../domain/cover-options';
vi.mock('./covers', async original => ({ ...await original<typeof import('./covers')>(), findCoverOptions: vi.fn() }));
const option = { coverId: 99, source: 'open-library' as const, providerKey: '/works/OL99W', title: 'Invented review book', authors: ['Example Writer'], evidence: 'exact-title-author' as const };
beforeEach(async () => {
  await repository.db.delete(); await repository.db.open(); await repository.initializeLibrary();
  await repository.saveSettings({ onlineAccess: true, loadCovers: true, autoFetchCovers: false });
  setNetworkPreferences({ onlineLookup: true, covers: true, autoFetchCovers: false });
});
afterEach(async () => { await repository.db.delete(); vi.restoreAllMocks(); vi.mocked(findCoverOptions).mockReset(); setNetworkPreferences({ onlineLookup: false, covers: false }); });
async function legacy() {
  const workId = await repository.addBook({ title: option.title, authors: option.authors });
  const target = (await repository.getCoverTargets())[0];
  const claim = await repository.beginCoverLookup(workId, { queryFingerprint: target.queryFingerprint, manual: true });
  await repository.completeCoverLookup(workId, { attemptId: claim!.attemptId, queryFingerprint: target.queryFingerprint, result: { status: 'no-match', failureCode: 'ambiguous' } });
  return (await repository.getCoverReviewEntries())[0];
}
describe('explicit cover option lookup through real saved-state guards', () => {
  it('uses the real shared resolver/client to refresh cached automatic no-match, reopen Skip from an old entry, and approve only the fresh choice', async () => {
    const actual = await vi.importActual<typeof import('./covers')>('./covers');
    vi.mocked(findCoverOptions).mockImplementation(actual.findCoverOptions);
    const doc = (id: number) => ({ key: `/works/OL${id}W`, title: option.title, author_name: option.authors, cover_i: id });
    const replies = [[], [doc(99), doc(100)], [doc(101)]];
    // Exact searches follow the reply sequence; the free-text fallback answers empty.
    const isPhrase = (url: unknown) => new URL(String(url)).searchParams.get('q')?.startsWith('title:') ?? false;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      const docs = isPhrase(url) ? replies[fetcher.mock.calls.filter(call => isPhrase(call[0])).length - 1] : [];
      return new Response(JSON.stringify({ numFound: docs.length, docs }));
    });
    const shared = new MetadataClient(fetcher, 0);
    vi.spyOn(metadataClient, 'request').mockImplementation((path, options) => shared.request(path, options));
    try {
      await repository.saveSettings({ autoFetchCovers: true });
      setNetworkPreferences({ onlineLookup: true, covers: true, autoFetchCovers: true });
      const workId = await repository.addBook({ title: option.title, authors: option.authors });
      await repository.updateBook(workId, { notes: 'Invented protected cache-regression diary', personalRating: 4 });
      const target = (await repository.getCoverTargets())[0];
      const claim = await repository.beginCoverLookup(workId, { queryFingerprint: target.queryFingerprint });
      const automatic = await actual.resolveCover(target, { client: shared });
      expect(automatic).toMatchObject({ status: 'no-match', candidates: [] });
      await repository.completeCoverLookup(workId, { attemptId: claim!.attemptId, queryFingerprint: target.queryFingerprint, result: { status: 'no-match', failureCode: 'no-match' } });
      await repository.saveSettings({ autoFetchCovers: false });
      setNetworkPreferences({ onlineLookup: true, covers: true, autoFetchCovers: false });
      const oldEntry = (await repository.getCoverReviewEntries())[0], before = (await repository.getSnapshot()).books[0];
      expect(await fetchCoverReviewOptions(oldEntry, new AbortController().signal)).toEqual({ applied: true });
      // Three calls so far: exact search and free-text fallback (automatic), then one exact search (review).
      expect(fetcher).toHaveBeenCalledTimes(3);
      const first = (await repository.getCoverReviewEntries())[0];
      expect(first.candidates.map(candidateKey)).toEqual(['ol:99', 'ol:100']);
      expect(first.decision).toBe('pending'); expect((await repository.getSnapshot()).books[0]).toEqual(before);
      expect(await repository.skipCoverReview(workId, { attemptId: first.attemptId, queryFingerprint: first.queryFingerprint, expectedCoverRevision: first.expectedCoverRevision })).toEqual({ applied: true });
      // Reusing a prior entry must still query the current saved identity, not reuse its cached options.
      expect(await fetchCoverReviewOptions(oldEntry, new AbortController().signal)).toEqual({ applied: true });
      expect(fetcher).toHaveBeenCalledTimes(4);
      const fresh = (await repository.getCoverReviewEntries())[0];
      expect(fresh.candidates.map(candidateKey)).toEqual(['ol:101']);
      expect(fresh.decision).toBe('pending'); expect(fresh.attemptId).not.toBe(first.attemptId);
      expect(await repository.approveCoverCandidate(workId, { attemptId: fresh.attemptId, queryFingerprint: fresh.queryFingerprint, expectedCoverRevision: fresh.expectedCoverRevision, optionKey: 'ol:101' })).toMatchObject({ applied: true });
      const after = (await repository.getSnapshot()).books[0];
      expect(after.cover).toMatchObject({ kind: 'provider', coverId: 101 });
      expect([after.title, after.authors, after.notes, after.personalRating]).toEqual([before.title, before.authors, before.notes, before.personalRating]);
      expect(new Set(fetcher.mock.calls.map(call => String(call[0]))).size).toBe(2); // The exact search URL and the free-text fallback URL only.
    } finally { shared.dispose(); }
  });
  it('revisits a legacy no-candidate attempt and saves options, NEVER a chosen cover or metadata', async () => {
    const entry = await legacy(), previous = (await repository.getSnapshot()).books[0];
    vi.mocked(findCoverOptions).mockImplementation(async (_input, options) => { await options?.beforeRequest?.(); return { status: 'no-match', candidates: [option], reason: 'Choose a cover.' }; });
    expect(await fetchCoverReviewOptions(entry, new AbortController().signal)).toEqual({ applied: true });
    const current = (await repository.getSnapshot()).books[0], saved = (await repository.getCoverReviewEntries())[0];
    expect(current).toEqual(previous);
    expect(saved).toMatchObject({ candidates: [option], decision: 'pending', status: 'no-match' });
    expect(saved.attemptId).not.toBe(entry.attemptId);
    const query = vi.mocked(findCoverOptions).mock.calls[0][0];
    expect(query).not.toHaveProperty('notes'); expect(query).not.toHaveProperty('uploaded');
    expect(findCoverOptions).toHaveBeenCalledOnce();
  });
  it('discards late options when an uploaded photo wins while the lookup is in flight', async () => {
    const entry = await legacy();
    let finish!: (value: Awaited<ReturnType<typeof findCoverOptions>>) => void;
    vi.mocked(findCoverOptions).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const operation = fetchCoverReviewOptions(entry, new AbortController().signal);
    const rejected = expect(operation).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(findCoverOptions).toHaveBeenCalledOnce());
    await repository.saveUploadedCover(entry.target.workId, { jpeg: new Blob([new Uint8Array(await exampleCoverJpeg()).buffer], { type: 'image/jpeg' }) }, { expectedCoverRevision: null });
    finish({ status: 'no-match', candidates: [option], reason: 'Old options' });
    await rejected;
    expect((await repository.getSnapshot()).books[0].cover?.kind).toBe('uploaded');
    expect(await repository.getCoverReviewEntries()).toEqual([]);
  });
  it('checks caller cancellation before claiming, and rechecks durable identity before saving', async () => {
    const entry = await legacy(), abort = new AbortController(); abort.abort();
    await expect(fetchCoverReviewOptions(entry, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(findCoverOptions).not.toHaveBeenCalled();
    vi.mocked(findCoverOptions).mockImplementation(async (_input, options) => {
      await options?.beforeRequest?.();
      await repository.updateBook(entry.target.workId, { title: 'Invented edited review title' });
      return { status: 'no-match', candidates: [option], reason: 'Old bibliography' };
    });
    await expect(fetchCoverReviewOptions(entry, new AbortController().signal)).rejects.toMatchObject({ name: 'AbortError' });
    const current = (await repository.getCoverReviewEntries())[0];
    expect(current.candidates).toEqual([]); expect(current.target.title).toBe('Invented edited review title');
    expect((await repository.getSnapshot()).books[0].cover?.kind).toBe('none');
  });
  it('exposes a generic storage error once, without retry loops or private error text', async () => {
    const entry = await legacy();
    const begin = vi.spyOn(repository, 'beginCoverLookup').mockRejectedValue(new DOMException('Private browser detail', 'QuotaExceededError'));
    await expect(fetchCoverReviewOptions(entry, new AbortController().signal)).rejects.toThrow('Check local storage');
    expect(begin).toHaveBeenCalledOnce(); expect(findCoverOptions).not.toHaveBeenCalled();
  });
});
