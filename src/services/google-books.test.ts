import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGoogleBooksKey, searchGoogleVolumes, setGoogleBooksKey } from './google-books';

// A small in-memory localStorage: the unit tests run in Node, which has none.
function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => void values.set(k, v), removeItem: (k: string) => void values.delete(k) };
}
const KEY = 'AIzaSyTestKey_ABCDEFGHIJKLMNOPQRSTUVW';

describe('Google Books cover search', () => {
  beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('is off without a key, and rejects text that is not a key', async () => {
    const fetcher = vi.fn<typeof fetch>();
    expect(await searchGoogleVolumes({ title: 'Atomised' }, undefined, fetcher)).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(() => setGoogleBooksKey('not a key')).toThrow();
    setGoogleBooksKey(` ${KEY} `);
    expect(getGoogleBooksKey()).toBe(KEY);
    setGoogleBooksKey(undefined);
    expect(getGoogleBooksKey()).toBeUndefined();
  });

  it('sends only the title and author, and keeps only valid volumes that have a cover', async () => {
    setGoogleBooksKey(KEY);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ items: [
      { id: 'abcDEF123456', volumeInfo: { title: 'Atomised', authors: ['Michel Houellebecq'], publishedDate: '2001', imageLinks: { thumbnail: 'http://x' },
        industryIdentifiers: [{ type: 'ISBN_10', identifier: '0306406152' }, { type: 'OTHER', identifier: 'X:1' }, { type: 'ISBN_13', identifier: '9781234567890' }] } },
      { id: 'noCover12345', volumeInfo: { title: 'Atomised', authors: ['Michel Houellebecq'] } },
      { id: 'bad id!', volumeInfo: { title: 'Atomised', imageLinks: { thumbnail: 'http://x' } } },
      { id: 'abcDEF123456', volumeInfo: { title: 'Duplicate', imageLinks: { thumbnail: 'http://x' } } },
      { id: 'sub123456789', volumeInfo: { title: 'Atomised', subtitle: 'A Novel', imageLinks: { thumbnail: 'http://x' } } },
    ] })));
    const volumes = await searchGoogleVolumes({ title: 'Atomised', author: 'Michel "M" Houellebecq' }, undefined, fetcher);
    expect(volumes).toEqual([
      // ISBNs as ISBN-13; other identifier types and invalid ISBNs are dropped.
      { volumeId: 'abcDEF123456', title: 'Atomised', authors: ['Michel Houellebecq'], publishedDate: '2001', isbns: ['9780306406157'] },
      { volumeId: 'sub123456789', title: 'Atomised: A Novel', authors: [], isbns: [] },
    ]);
    const [url, init] = fetcher.mock.calls[0];
    const params = new URL(String(url)).searchParams;
    expect(params.get('q')).toBe('intitle:"Atomised" inauthor:"Michel M Houellebecq"');
    expect(params.get('key')).toBe(KEY);
    // The site address is sent (the key only works from this site); cookies are not.
    expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'strict-origin' });
  });

  it('reports a failed request as an error', async () => {
    setGoogleBooksKey(KEY);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 429 }));
    await expect(searchGoogleVolumes({ title: 'Atomised' }, undefined, fetcher)).rejects.toThrow('429');
  });
});
