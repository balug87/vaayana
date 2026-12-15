import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MetadataClient } from './books';
import { findCoverOptions, parseCoverQuery, resolveCover } from './covers';
import { setNetworkPreferences } from './network';
const input = { title: 'The Imaginary Orchard', authors: ['Nora Example'] };
const doc = { key: '/works/OL123W', title: input.title, author_name: input.authors, cover_i: 345 };
const clients: MetadataClient[] = [];
// True for the exact title/author phrase searches, false for the free-text fallback.
const isPhrase = (url: unknown) => new URL(String(url)).searchParams.get('q')?.startsWith('title:') ?? false;
/** A client that answers each request path with its own data (404 when no route matches). */
function routed(route: (url: URL) => unknown) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    const data = route(new URL(String(url)));
    return data === undefined ? new Response('{}', { status: 404 }) : new Response(JSON.stringify(data));
  });
  const api = new MetadataClient(fetcher, 0); clients.push(api); return { client: api, fetcher };
}
function client(data: unknown, status = 200) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(data), { status }));
  const api = new MetadataClient(fetcher, 0); clients.push(api); return { client: api, fetcher };
}
beforeEach(() => setNetworkPreferences({ onlineLookup: true, covers: true, autoFetchCovers: true }));
afterEach(() => { clients.splice(0).forEach(api => api.dispose()); setNetworkPreferences({ onlineLookup: false, covers: false }); vi.unstubAllGlobals(); });
describe('conservative cover-only lookup', () => {
  it('requires NEW explicit cover consent, not old image or online consent', async () => {
    const options = client({ numFound: 1, docs: [doc] });
    setNetworkPreferences({ onlineLookup: true, covers: true });
    await expect(resolveCover(input, options)).rejects.toMatchObject({ code: 'OFFLINE' });
    expect(options.fetcher).not.toHaveBeenCalled();
  });
  it('matches one exact normalized title/author, requests only cover fields and never mutates the input', async () => {
    const options = client({ numFound: 1, docs: [{ ...doc, title: 'ｔｈｅ imaginary   ORCHARD', author_name: ['Nora Example'] }] });
    const original = structuredClone(input);
    expect(await resolveCover(input, options)).toMatchObject({ status: 'found', coverId: 345, matchedBy: 'title-author', sourceUrl: 'https://openlibrary.org/works/OL123W' });
    const url = new URL(String(options.fetcher.mock.calls[0][0]));
    expect(url.searchParams.get('q')).toBe('title:"The Imaginary Orchard" AND author:"Nora Example"');
    expect(url.searchParams.get('fields')).toBe('key,title,author_name,cover_i,first_publish_year,edition_count,editions,editions.key,editions.title,editions.cover_i');
    expect(input).toEqual(original);
  });
  it('picks the only matching work with a cover when Open Library has a duplicate work without one', async () => {
    const options = client({ numFound: 2, docs: [doc, { ...doc, key: '/works/OL456W', cover_i: undefined }] });
    expect(await resolveCover(input, options)).toMatchObject({ status: 'found', coverId: 345, sourceUrl: 'https://openlibrary.org/works/OL123W' });
  });
  it('picks the duplicate with clearly the most editions, and stays ambiguous on a tie', async () => {
    const docs = [{ ...doc, edition_count: 3 }, { ...doc, key: '/works/OL456W', cover_i: 346, edition_count: 40 }];
    expect(await resolveCover(input, client({ numFound: 2, docs }))).toMatchObject({ status: 'found', coverId: 346 });
    const tie = [{ ...doc, edition_count: 5 }, { ...doc, key: '/works/OL456W', cover_i: 346, edition_count: 5 }];
    expect(await resolveCover(input, client({ numFound: 2, docs: tie }))).toMatchObject({ status: 'ambiguous' });
  });
  it('retries without the subtitle and matches a provider title that has no subtitle', async () => {
    const options = routed(url => url.searchParams.get('q') === 'title:"The Imaginary Orchard" AND author:"Nora Example"' ? { numFound: 1, docs: [doc] } : { numFound: 0, docs: [] });
    expect(await resolveCover({ ...input, title: 'The Imaginary Orchard: A Gardener’s Story' }, options)).toMatchObject({ status: 'found', coverId: 345 });
    expect(options.fetcher).toHaveBeenCalledTimes(2);
  });
  it('never drops a subtitle that has a number, such as a volume or edition', async () => {
    const options = client({ numFound: 1, docs: [doc] });
    expect(await resolveCover({ ...input, title: 'The Imaginary Orchard (Vol. 2)' }, options)).toMatchObject({ status: 'no-match' });
    expect(await resolveCover({ ...input, title: 'The Imaginary Orchard (Twenty-Ninth Edition)' }, client({ numFound: 1, docs: [doc] }))).toMatchObject({ status: 'no-match' });
  });
  it('splits co-authors saved in one field, drops bracketed notes, and keeps "Last, First" together', async () => {
    const options = client({ numFound: 1, docs: [{ ...doc, author_name: ['Nora Example', 'Second Person'] }] });
    expect(await resolveCover({ ...input, authors: ['Nora Example, Second Person'] }, options)).toMatchObject({ status: 'found' });
    expect(new URL(String(options.fetcher.mock.calls[0][0])).searchParams.get('q')).toBe('title:"The Imaginary Orchard" AND author:"Nora Example"');
    const noted = client({ numFound: 1, docs: [doc] });
    expect(await resolveCover({ ...input, authors: ['Nora Example (trans. Someone Else)'] }, noted)).toMatchObject({ status: 'found' });
    const reversed = client({ numFound: 0, docs: [] });
    await resolveCover({ ...input, authors: ['Example, Nora'] }, reversed);
    expect(new URL(String(reversed.fetcher.mock.calls[0][0])).searchParams.get('q')).toBe('title:"The Imaginary Orchard" AND author:"Example, Nora"');
  });
  it('accepts provider names that only add a bracketed full name or drop periods', async () => {
    const options = client({ numFound: 1, docs: [{ ...doc, author_name: ['Nora (Nora Jane) Example'] }] });
    expect(await resolveCover(input, options)).toMatchObject({ status: 'found' });
  });
  it('uses free-text search for review options only, never for an automatic cover', async () => {
    const options = routed(url => isPhrase(url) ? { numFound: 0, docs: [] } : { numFound: 1, docs: [doc] });
    expect(await resolveCover(input, options)).toMatchObject({ status: 'no-match', candidates: [{ coverId: 345 }] });
    expect(options.fetcher).toHaveBeenCalledTimes(2);
  });
  it('falls back to title search when a saved identifier has no cover or no record', async () => {
    const options = routed(url => url.pathname === '/works/OL123W.json' ? { key: '/works/OL123W', covers: [] } : url.pathname === '/search.json' ? { numFound: 1, docs: [doc] } : undefined);
    expect(await resolveCover({ ...input, workKey: '/works/OL123W' }, options)).toMatchObject({ status: 'found', matchedBy: 'title-author', coverId: 345 });
    const missing = routed(url => url.pathname === '/search.json' ? { numFound: 1, docs: [doc] } : undefined);
    expect(await resolveCover({ ...input, isbn: '0141033576' }, missing)).toMatchObject({ status: 'found', matchedBy: 'title-author' });
  });
  it.each([
    ['C++: The Invented Field Guide', 'C: The Invented Field Guide'],
    ['C#: The Invented Field Guide', 'C: The Invented Field Guide'],
    ['C++: The Invented Field Guide', 'C#: The Invented Field Guide'],
    ['Invented Roads / Rivers', 'Invented Roads Rivers'],
    ['Invented Guide Vol. 2', 'Invented Guide Vol. 1'],
  ])('never collapses meaningful title symbols/volume identity: %s versus %s', async (title, providerTitle) => {
    expect(await resolveCover({ ...input, title }, client({ numFound: 1, docs: [{ ...doc, title: providerTitle }] }))).toMatchObject({ status: 'no-match' });
  });
  it('matches a translated edition title and uses that edition and its cover', async () => {
    // The work is filed under its original title; the English edition matched the search.
    const work = { ...doc, title: 'Les vergers imaginaires', cover_i: 100, edition_count: 30,
      editions: { numFound: 1, docs: [{ key: '/books/OL55M', title: 'The Imaginary Orchard', cover_i: 555 }] } };
    expect(await resolveCover(input, client({ numFound: 1, docs: [work] }))).toMatchObject({ status: 'found', coverId: 555, sourceUrl: 'https://openlibrary.org/books/OL55M' });
    // Without an edition cover, the work cover is used.
    const noEditionCover = { ...work, editions: { numFound: 1, docs: [{ key: '/books/OL55M', title: 'The Imaginary Orchard' }] } };
    expect(await resolveCover(input, client({ numFound: 1, docs: [noEditionCover] }))).toMatchObject({ status: 'found', coverId: 100 });
    // An edition with the same title as its work is not added twice (no false tie).
    const same = { ...doc, edition_count: 3, editions: { numFound: 1, docs: [{ key: '/books/OL56M', title: 'The Imaginary Orchard', cover_i: 556 }] } };
    expect(await resolveCover(input, client({ numFound: 1, docs: [same] }))).toMatchObject({ status: 'found', coverId: 345 });
  });
  it('rejects truncated result sets instead of guessing uniqueness', async () => {
    expect(await resolveCover(input, client({ numFound: 50, docs: [doc] }))).toMatchObject({ status: 'ambiguous' });
  });
  it('on a cut-off page sorted by editions, picks only a work with more editions than any unseen work', async () => {
    const page = [{ ...doc, edition_count: 90 }, { ...doc, key: '/works/OL2W', title: 'Other Book', cover_i: 2, edition_count: 4 }];
    expect(await resolveCover(input, client({ numFound: 50, docs: page }))).toMatchObject({ status: 'found', coverId: 345 });
    const flat = [{ ...doc, edition_count: 4 }, { ...doc, key: '/works/OL2W', title: 'Other Book', cover_i: 2, edition_count: 4 }];
    expect(await resolveCover(input, client({ numFound: 50, docs: flat }))).toMatchObject({ status: 'ambiguous' });
  });
  it('prefers a full-title match, and refuses a short match when the author has similarly named books', async () => {
    const local = { ...input, title: 'The Imaginary Orchard: Winter Notes' };
    const both = [{ ...doc, edition_count: 20 }, { ...doc, key: '/works/OL9W', title: 'The Imaginary Orchard -- Winter Notes', cover_i: 9, edition_count: 1 }];
    expect(await resolveCover(local, client({ numFound: 2, docs: both }))).toMatchObject({ status: 'found', coverId: 9 });
    const risky = [doc, { ...doc, key: '/works/OL8W', title: 'The Imaginary Orchard: Summer Notes', cover_i: 8 }];
    expect(await resolveCover(local, client({ numFound: 2, docs: risky }))).toMatchObject({ status: 'ambiguous' });
  });
  it('does not fuzzy-match a different author or infer an unknown author', async () => {
    expect(await resolveCover(input, client({ numFound: 1, docs: [{ ...doc, author_name: ['N. Example'] }] }))).toMatchObject({ status: 'no-match' });
    const options = client({});
    expect(await resolveCover({ ...input, authors: [] }, options)).toMatchObject({ status: 'no-match' });
    expect(options.fetcher).not.toHaveBeenCalled();
  });
  it('prefers the exact known edition and does not fetch general metadata or authors', async () => {
    const options = client({ key: '/books/OL12M', covers: [-1, 88], title: 'Provider title never imported', works: [{ key: '/works/OL123W' }] });
    expect(await resolveCover({ ...input, editionKey: '/books/OL12M' }, options)).toMatchObject({ status: 'found', coverId: 88, matchedBy: 'edition' });
    expect(String(options.fetcher.mock.calls[0][0])).toBe('https://openlibrary.org/books/OL12M.json');
    expect(options.fetcher).toHaveBeenCalledOnce();
  });
  it('uses ISBN identity only if the provider confirms the equivalent ISBN', async () => {
    const data = { key: '/books/OL12M', covers: [88], isbn_13: ['9780141033570'] };
    expect(await resolveCover({ ...input, isbn: '0141033576' }, client(data))).toMatchObject({ status: 'found', matchedBy: 'isbn' });
    // An unconfirmed ISBN is not used; the title search then finds nothing here.
    const unconfirmed = routed(url => url.pathname === '/search.json' ? { numFound: 0, docs: [] } : { ...data, isbn_13: [] });
    expect(await resolveCover({ ...input, isbn: '0141033576' }, unconfirmed)).toMatchObject({ status: 'no-match' });
  });
  it('reports missing covers/404s honestly and rejects foreign records', async () => {
    expect(await resolveCover(input, client({ numFound: 1, docs: [{ ...doc, cover_i: undefined }] }))).toMatchObject({ status: 'no-match' });
    expect(await resolveCover({ ...input, workKey: '/works/OL123W' }, routed(() => undefined))).toMatchObject({ status: 'no-match' });
    await expect(resolveCover({ ...input, editionKey: '/books/OL12M' }, client({ key: '/books/OL999M', covers: [88] }))).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
  it('runs durable authorization after queue waiting and before every retry', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'retry-after': '0' } })).mockResolvedValueOnce(new Response(JSON.stringify({ numFound: 1, docs: [doc] })));
    const api = new MetadataClient(fetcher, 0); clients.push(api);
    const beforeRequest = vi.fn(async () => {});
    expect(await resolveCover(input, { client: api, beforeRequest })).toMatchObject({ status: 'found' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(beforeRequest.mock.calls.length).toBeGreaterThanOrEqual(4);
  });
  it('aborts active cover lookup on image or automatic consent revocation', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, options) => new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')))));
    const api = new MetadataClient(fetcher, 0); clients.push(api);
    const operation = resolveCover(input, { client: api });
    const rejected = expect(operation).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    setNetworkPreferences({ onlineLookup: true, covers: false, autoFetchCovers: true });
    await rejected;
  });
  it('does not fetch while offline or after durable authorization refuses a stale claim', async () => {
    const options = client({});
    await expect(resolveCover(input, { ...options, beforeRequest: () => { throw new DOMException('Stale', 'AbortError'); } })).rejects.toMatchObject({ name: 'AbortError' });
    vi.stubGlobal('navigator', { onLine: false });
    await expect(resolveCover(input, options)).rejects.toMatchObject({ code: 'OFFLINE' });
    expect(options.fetcher).not.toHaveBeenCalled();
  });
  it('retains uncertain automatic results from the SAME bounded request without adopting them', async () => {
    const options = client({ numFound: 2, docs: [doc, { ...doc, key: '/works/OL456W', cover_i: 346, first_publish_year: 1998 }] });
    const result = await resolveCover(input, options);
    expect(result).toMatchObject({ status: 'ambiguous', candidates: [
      { coverId: 345, providerKey: '/works/OL123W', evidence: 'exact-title-author' },
      { coverId: 346, firstPublishYear: 1998, evidence: 'exact-title-author' },
    ] });
    expect(options.fetcher).toHaveBeenCalledOnce();
  });
  it('manual review works with automatic fetching off and NEVER adopts even one exact option', async () => {
    setNetworkPreferences({ onlineLookup: true, covers: true, autoFetchCovers: false });
    const options = client({ numFound: 1, docs: [doc] });
    expect(await findCoverOptions(input, options)).toMatchObject({ status: 'no-match', candidates: [{ coverId: 345, evidence: 'exact-title-author' }] });
    expect(options.fetcher).toHaveBeenCalledOnce();
    await expect(resolveCover(input, options)).rejects.toMatchObject({ code: 'OFFLINE' });
  });
  it('explicit Find refreshes cached automatic results and repeated choices through the same rate-limited client', async () => {
    const starts: number[] = [];
    const docs = [doc, { ...doc, key: '/works/OL456W', cover_i: 346 }];
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      starts.push(Date.now());
      if (!isPhrase(url)) return new Response(JSON.stringify({ numFound: 0, docs: [] }));
      const phrase = fetcher.mock.calls.filter(call => isPhrase(call[0])).length;
      const values = phrase === 1 ? [] : phrase === 2 ? docs : [{ ...doc, cover_i: 347 }];
      return new Response(JSON.stringify({ numFound: values.length, docs: values }));
    });
    const api = new MetadataClient(fetcher); clients.push(api);
    expect(await resolveCover(input, { client: api })).toMatchObject({ status: 'no-match', candidates: [] });
    expect(await resolveCover(input, { client: api })).toMatchObject({ status: 'no-match', candidates: [] });
    expect(fetcher).toHaveBeenCalledTimes(2); // Exact search plus free-text fallback; the repeat uses the cache.
    const guard = vi.fn();
    expect(await findCoverOptions(input, { client: api, beforeRequest: guard })).toMatchObject({ status: 'no-match', candidates: [{ coverId: 345 }, { coverId: 346 }] });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(guard).toHaveBeenCalledTimes(3); // Before queueing, immediately before actual fetch, and after the response.
    expect(await resolveCover(input, { client: api })).toMatchObject({ status: 'ambiguous' });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(await findCoverOptions(input, { client: api })).toMatchObject({ status: 'no-match', candidates: [{ coverId: 347 }] });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(new Set(fetcher.mock.calls.map(call => String(call[0]))).size).toBe(2); // Exact and free-text URLs only: no cache-busting.
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(1000);
  });
  it('a forced manual refresh still checks durable authorization before each real retry', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'retry-after': '0' } })).mockResolvedValueOnce(new Response(JSON.stringify({ numFound: 1, docs: [doc] })));
    const api = new MetadataClient(fetcher, 0); clients.push(api);
    let checks = 0;
    await expect(findCoverOptions(input, { client: api, beforeRequest: () => { if (++checks > 2) throw new DOMException('Stale', 'AbortError'); } })).rejects.toMatchObject({ name: 'AbortError' });
    expect(checks).toBe(3); expect(fetcher).toHaveBeenCalledOnce();
  });
  it('only explicit review searches an unknown author, once, with a title-only warning', async () => {
    const options = client({ numFound: 1, docs: [doc] });
    const result = await findCoverOptions({ ...input, authors: [] }, options);
    expect(result).toMatchObject({ status: 'no-match', candidates: [{ evidence: 'author-unverified' }] });
    expect(result.reason).toContain('Title-only');
    expect(new URL(String(options.fetcher.mock.calls[0][0])).searchParams.get('q')).toBe('title:"The Imaginary Orchard"');
    expect(options.fetcher).toHaveBeenCalledOnce();
  });
  it.each([['C++: The Invented Field Guide', 'C: The Invented Field Guide'], ['C#: The Invented Field Guide', 'C++: The Invented Field Guide']])('labels meaningful-symbol title differences for manual review: %s vs %s', async (title, providerTitle) => {
    expect(await findCoverOptions({ ...input, title }, client({ numFound: 1, docs: [{ ...doc, title: providerTitle }] }))).toMatchObject({
      status: 'no-match', candidates: [{ title: providerTitle, evidence: 'title-differs' }],
    });
  });
  it('bounds/deduplicates candidate metadata and never invents edition years or trusts arbitrary URLs', async () => {
    const docs = Array.from({ length: 50 }, (_, index) => ({ ...doc, key: `/works/OL${index + 1}W`, cover_i: index < 2 ? 10 : index + 10, first_publish_year: index === 0 ? 2020 : 10000, publish_date: '2021', sourceUrl: 'https://untrusted.invalid/secret' }));
    const result = await findCoverOptions(input, client({ numFound: 50, docs }));
    expect(result.responseTruncated).toBe(true);
    expect(result.candidates).toHaveLength(11);
    expect(result.candidates?.[0]).toMatchObject({ coverId: 10, firstPublishYear: 2020 });
    expect(result.candidates?.every(candidate => !('sourceUrl' in candidate) && !('publishedDate' in candidate))).toBe(true);
    expect(result.candidates?.slice(1).every(candidate => candidate.source === 'open-library' && candidate.firstPublishYear === undefined)).toBe(true);
    const unsafe = [null, { ...doc, key: 'https://untrusted.invalid/works/OL1W' }, { ...doc, cover_i: -1 }, { ...doc, title: 'x'.repeat(1001) }, { ...doc, key: `/works/OL${'1'.repeat(110)}W` }];
    expect((await findCoverOptions(input, client({ numFound: unsafe.length, docs: unsafe }))).candidates).toEqual([]);
  });
  it('labels author differences and does not request or leak diary/photo fields', async () => {
    const options = client({ numFound: 1, docs: [{ ...doc, author_name: ['Different Example'] }] });
    expect(await findCoverOptions(input, options)).toMatchObject({ status: 'no-match', candidates: [{ evidence: 'author-differs' }] });
    const url = new URL(String(options.fetcher.mock.calls[0][0]));
    expect([...url.searchParams.keys()].sort()).toEqual(['fields', 'limit', 'q', 'sort']);
    expect(url.searchParams.get('sort')).toBe('editions');
    expect(url.searchParams.get('limit')).toBe('12');
    expect(url.searchParams.get('fields')).toBe('key,title,author_name,cover_i,first_publish_year,edition_count,editions,editions.key,editions.title,editions.cover_i');
  });
  it('manual review honors master/image consent, offline state and revocation without requiring automatic consent', async () => {
    const options = client({});
    setNetworkPreferences({ onlineLookup: false, covers: true });
    await expect(findCoverOptions(input, options)).rejects.toMatchObject({ code: 'OFFLINE' });
    setNetworkPreferences({ onlineLookup: true, covers: false });
    await expect(findCoverOptions(input, options)).rejects.toMatchObject({ code: 'OFFLINE' });
    expect(options.fetcher).not.toHaveBeenCalled();
    setNetworkPreferences({ onlineLookup: true, covers: true, autoFetchCovers: false });
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, settings) => new Promise((_resolve, reject) => settings?.signal?.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')))));
    const api = new MetadataClient(fetcher, 0); clients.push(api);
    const operation = findCoverOptions(input, { client: api });
    const rejected = expect(operation).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    setNetworkPreferences({ onlineLookup: true, covers: false });
    await rejected;
  });
});

describe('Google Books review options', () => {
  // In-memory localStorage for the API key (unit tests run in Node).
  const values = new Map<string, string>();
  const googleFetch = vi.fn<typeof fetch>();
  beforeEach(() => {
    values.clear(); googleFetch.mockReset();
    vi.stubGlobal('localStorage', { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => void values.set(k, v), removeItem: (k: string) => void values.delete(k) });
    vi.stubGlobal('fetch', googleFetch);
    values.set('vaayana:google-books-api-key', 'AIzaSyTestKey_ABCDEFGHIJKLMNOPQRSTUVW');
    setNetworkPreferences({ onlineLookup: true, covers: true, autoFetchCovers: true });
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const input = { title: 'The Imaginary Orchard', authors: ['Nora Example'] };
  const volume = { id: 'gVolume12345', volumeInfo: { title: 'The Imaginary Orchard', authors: ['Nora Example'], publishedDate: '2019', imageLinks: { thumbnail: 'http://x' } } };
  const empty = () => new MetadataClient(vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ numFound: 0, docs: [] }))), 0);

  it('adds Google options after Open Library ones, for review only', async () => {
    googleFetch.mockResolvedValue(new Response(JSON.stringify({ items: [volume] })));
    const result = await resolveCover(input, { client: empty() });
    // Never applied automatically, even with the same title and author.
    expect(result).toMatchObject({ status: 'no-match', candidates: [{ source: 'google-books', volumeId: 'gVolume12345', evidence: 'exact-title-author', publishedDate: '2019' }] });
    expect(googleFetch).toHaveBeenCalledOnce();
  });

  it('keeps the Open Library options when Google fails', async () => {
    googleFetch.mockResolvedValue(new Response('{}', { status: 429 }));
    const docs = [{ key: '/works/OL1W', title: 'Another Orchard', author_name: ['Nora Example'], cover_i: 9 }];
    const client = new MetadataClient(vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ numFound: 1, docs }))), 0);
    const result = await resolveCover(input, { client });
    expect(result).toMatchObject({ status: 'no-match', candidates: [{ source: 'open-library', coverId: 9 }] });
    expect(result.status === 'no-match' && result.candidates?.length).toBe(1);
  });

  it('does not ask Google when Open Library already found the cover', async () => {
    const docs = [{ key: '/works/OL1W', title: 'The Imaginary Orchard', author_name: ['Nora Example'], cover_i: 9 }];
    const client = new MetadataClient(vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ numFound: 1, docs }))), 0);
    expect(await resolveCover(input, { client })).toMatchObject({ status: 'found', coverId: 9 });
    expect(googleFetch).not.toHaveBeenCalled();
  });

  it('searches Google Books by ISBN, and marks only volumes that list that ISBN', async () => {
    const listed = { ...volume, id: 'gVolumeListed', volumeInfo: { ...volume.volumeInfo, title: 'Other Title', industryIdentifiers: [{ type: 'ISBN_10', identifier: '0306406152' }] } };
    const unlisted = { ...volume, id: 'gVolumeOther1', volumeInfo: { ...volume.volumeInfo, title: 'Other Title', industryIdentifiers: [{ type: 'ISBN_13', identifier: '9781234567897' }] } };
    const bare = { ...volume, id: 'gVolumeBare01' };
    googleFetch.mockResolvedValue(new Response(JSON.stringify({ items: [listed, unlisted, bare] })));
    const result = await findCoverOptions(input, { client: empty(), query: { kind: 'isbn', isbn: '9780306406157' } });
    // An unverified volume falls back to the usual title and author check, so it cannot outrank a real ISBN match.
    expect(result.candidates).toEqual([
      expect.objectContaining({ volumeId: 'gVolumeListed', evidence: 'isbn-match' }),
      expect.objectContaining({ volumeId: 'gVolumeOther1', evidence: 'title-differs' }),
      expect.objectContaining({ volumeId: 'gVolumeBare01', evidence: 'exact-title-author' }),
    ]);
    expect(new URL(String(googleFetch.mock.calls[0][0])).searchParams.get('fields')).toContain('industryIdentifiers');
    expect(new URL(String(googleFetch.mock.calls[0][0])).searchParams.get('q')).toBe('isbn:9780306406157');
  });
  it('adds Google options in a manual review too', async () => {
    googleFetch.mockResolvedValue(new Response(JSON.stringify({ items: [volume] })));
    expect(await findCoverOptions(input, { client: empty() })).toMatchObject({ candidates: [{ source: 'google-books' }] });
  });
});

describe('search by ISBN, ASIN or text', () => {
  // An invented edition record with a valid ISBN-13 (978-0-306-40615-7).
  const isbn = '9780306406157';
  const edition = { key: '/books/OL77M', title: 'The Imaginary Orchard (Pocket Edition)', isbn_13: [isbn], covers: [777], publish_date: '2011' };
  it('reads ISBNs, ASINs and free text', () => {
    expect(parseCoverQuery(' 978-0-306-40615-7 ')).toEqual({ kind: 'isbn', isbn });
    expect(parseCoverQuery('0306406152')).toEqual({ kind: 'isbn', isbn });
    expect(parseCoverQuery('ISBN: 0-306-40615-2')).toEqual({ kind: 'isbn', isbn });
    expect(parseCoverQuery('b00inv3nt1')).toEqual({ kind: 'asin', asin: 'B00INV3NT1' });
    expect(parseCoverQuery('ASIN B00INV3NT1')).toEqual({ kind: 'asin', asin: 'B00INV3NT1' });
    expect(parseCoverQuery('9780306406158')).toEqual({ kind: 'text', text: '9780306406158' }); // Bad check digit: not an ISBN.
    expect(parseCoverQuery('  Imaginary   Orchard Nora  ')).toEqual({ kind: 'text', text: 'Imaginary Orchard Nora' });
    expect(parseCoverQuery('   ')).toBeUndefined();
    expect((parseCoverQuery('x'.repeat(400)) as { text: string }).text).toHaveLength(300);
  });
  it('an ISBN search puts the edition with that ISBN first, then works found by the ISBN', async () => {
    const options = routed(url => url.pathname === `/isbn/${isbn}.json` ? edition :
      url.pathname === '/search.json' && url.searchParams.get('q') === `isbn:${isbn}` ? { numFound: 1, docs: [doc] } : undefined);
    const result = await findCoverOptions(input, { ...options, query: { kind: 'isbn', isbn } });
    expect(result.candidates).toEqual([
      { source: 'open-library', coverId: 777, providerKey: '/books/OL77M', title: edition.title, authors: [], evidence: 'isbn-match', publishedDate: '2011' },
      expect.objectContaining({ coverId: 345, evidence: 'exact-title-author' }),
    ]);
    expect(result.reason).toBe(`Results for ISBN ${isbn}. Compare the title, author, and edition before approving.`);
    expect(options.fetcher).toHaveBeenCalledTimes(2);
  });
  it('ignores an ISBN record that does not list the ISBN or has no cover', async () => {
    for (const wrong of [{ ...edition, isbn_13: ['9781234567897'] }, { ...edition, covers: [] }]) {
      const options = routed(url => url.pathname === `/isbn/${isbn}.json` ? wrong : { numFound: 0, docs: [] });
      expect((await findCoverOptions(input, { ...options, query: { kind: 'isbn', isbn } })).candidates).toEqual([]);
    }
  });
  it('an ASIN search uses the Open Library Amazon ID index and marks the matches', async () => {
    const options = routed(url => url.searchParams.get('q') === 'id_amazon:B00INV3NT1' ? { numFound: 1, docs: [{ ...doc, title: 'Another Title' }] } : undefined);
    const result = await findCoverOptions(input, { ...options, query: { kind: 'asin', asin: 'B00INV3NT1' } });
    expect(result.candidates).toEqual([expect.objectContaining({ coverId: 345, evidence: 'asin-match' })]);
    expect(options.fetcher).toHaveBeenCalledOnce();
  });
  it('a text search sends the typed words, and says when nothing was found', async () => {
    const options = routed(url => url.searchParams.get('q') === 'Orchard and Nora' ? { numFound: 0, docs: [] } : undefined);
    const result = await findCoverOptions(input, { ...options, query: { kind: 'text', text: 'Orchard & Nora' } });
    expect(result.candidates).toEqual([]);
    expect(result.reason).toBe('No covers were found for “Orchard & Nora”. Try another search, or upload a photo.');
  });
  it('Find options with a saved ISBN shows that edition first and still searches title and author', async () => {
    const options = routed(url => url.pathname === `/isbn/${isbn}.json` ? edition : url.pathname === '/search.json' ? { numFound: 1, docs: [doc] } : undefined);
    const result = await findCoverOptions({ ...input, isbn: '0-306-40615-2' }, options);
    expect(result.candidates?.map(candidate => candidate.evidence)).toEqual(['isbn-match', 'exact-title-author']);
  });
  it('a failing saved-ISBN request does not stop the title and author searches', async () => {
    const options = routed(url => url.pathname === `/isbn/${isbn}.json` ? 'not a record' : url.pathname === '/search.json' ? { numFound: 1, docs: [doc] } : undefined);
    const fetcher = options.fetcher.getMockImplementation()!;
    options.fetcher.mockImplementation(async (url, init) => String(url).includes('/isbn/') ? new Response('<html>Server error</html>', { status: 200 }) : fetcher(url, init));
    const result = await findCoverOptions({ ...input, isbn }, options);
    expect(result.candidates).toEqual([expect.objectContaining({ coverId: 345, evidence: 'exact-title-author' })]);
    expect(options.fetcher.mock.calls.some(call => String(call[0]).includes('/isbn/'))).toBe(true);
  });
  it('an automatic lookup never applies a typed search', async () => {
    const options = routed(() => ({ numFound: 0, docs: [] }));
    expect(await resolveCover(input, { ...options, query: { kind: 'isbn', isbn } })).toMatchObject({ status: 'no-match' });
    expect(options.fetcher.mock.calls.some(call => String(call[0]).includes('/isbn/'))).toBe(false);
  });
});
