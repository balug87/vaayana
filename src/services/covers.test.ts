import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MetadataClient } from './books';
import { findCoverOptions, resolveCover } from './covers';
import { setNetworkPreferences } from './network';
const input = { title: 'The Imaginary Orchard', authors: ['Nora Example'] };
const doc = { key: '/works/OL123W', title: input.title, author_name: input.authors, cover_i: 345 };
const clients: MetadataClient[] = [];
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
    expect(url.searchParams.get('fields')).toBe('key,title,author_name,cover_i,first_publish_year');
    expect(input).toEqual(original);
  });
  it('does not choose between multiple matching works, even if only one has a cover', async () => {
    const options = client({ numFound: 2, docs: [doc, { ...doc, key: '/works/OL456W', cover_i: undefined }] });
    expect(await resolveCover(input, options)).toMatchObject({ status: 'ambiguous' });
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
  it('rejects truncated result sets instead of guessing uniqueness', async () => {
    expect(await resolveCover(input, client({ numFound: 50, docs: [doc] }))).toMatchObject({ status: 'ambiguous' });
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
    expect(await resolveCover({ ...input, isbn: '0141033576' }, client({ ...data, isbn_13: [] }))).toMatchObject({ status: 'no-match' });
  });
  it('reports missing covers/404s honestly and rejects foreign records', async () => {
    expect(await resolveCover(input, client({ numFound: 1, docs: [{ ...doc, cover_i: undefined }] }))).toMatchObject({ status: 'no-match' });
    expect(await resolveCover({ ...input, workKey: '/works/OL123W' }, client({}, 404))).toMatchObject({ status: 'no-match' });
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
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
      starts.push(Date.now());
      const values = starts.length === 1 ? [] : starts.length === 2 ? docs : [{ ...doc, cover_i: 347 }];
      return new Response(JSON.stringify({ numFound: values.length, docs: values }));
    });
    const api = new MetadataClient(fetcher); clients.push(api);
    expect(await resolveCover(input, { client: api })).toMatchObject({ status: 'no-match', candidates: [] });
    expect(await resolveCover(input, { client: api })).toMatchObject({ status: 'no-match', candidates: [] });
    expect(fetcher).toHaveBeenCalledOnce(); // Automatic lookups still use their normal cache.
    const guard = vi.fn();
    expect(await findCoverOptions(input, { client: api, beforeRequest: guard })).toMatchObject({ status: 'no-match', candidates: [{ coverId: 345 }, { coverId: 346 }] });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(guard).toHaveBeenCalledTimes(3); // Before queueing, immediately before actual fetch, and after the response.
    expect(await resolveCover(input, { client: api })).toMatchObject({ status: 'ambiguous' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await findCoverOptions(input, { client: api })).toMatchObject({ status: 'no-match', candidates: [{ coverId: 347 }] });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(new Set(fetcher.mock.calls.map(call => String(call[0]))).size).toBe(1); // No cache-busting URL or extra fields.
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(1000);
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(1000);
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
    expect(result.candidates?.slice(1).every(candidate => candidate.firstPublishYear === undefined)).toBe(true);
    const unsafe = [null, { ...doc, key: 'https://untrusted.invalid/works/OL1W' }, { ...doc, cover_i: -1 }, { ...doc, title: 'x'.repeat(1001) }, { ...doc, key: `/works/OL${'1'.repeat(110)}W` }];
    expect((await findCoverOptions(input, client({ numFound: unsafe.length, docs: unsafe }))).candidates).toEqual([]);
  });
  it('labels author differences and does not request or leak diary/photo fields', async () => {
    const options = client({ numFound: 1, docs: [{ ...doc, author_name: ['Different Example'] }] });
    expect(await findCoverOptions(input, options)).toMatchObject({ status: 'no-match', candidates: [{ evidence: 'author-differs' }] });
    const url = new URL(String(options.fetcher.mock.calls[0][0]));
    expect([...url.searchParams.keys()].sort()).toEqual(['fields', 'limit', 'q']);
    expect(url.searchParams.get('limit')).toBe('12');
    expect(url.searchParams.get('fields')).toBe('key,title,author_name,cover_i,first_publish_year');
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
