import { GOOGLE_VOLUME_ID } from '../domain/cover-options';
import { throwIfAborted } from './network';
import { toIsbn13 } from './books';

/**
 * Google Books cover options.
 * - The API key is kept only in this browser (localStorage). It is never put in backups or in the code.
 * - Requests send the title and author only, at most one per second.
 * - Results are review options only: Vaayana never applies a Google cover by itself.
 */
const KEY_STORAGE = 'vaayana:google-books-api-key';
const KEY_FORMAT = /^[A-Za-z0-9_-]{20,100}$/;
const listeners = new Set<() => void>();

/** The saved API key, or undefined when Google Books is off. */
export function getGoogleBooksKey(): string | undefined {
  try {
    const value = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY_STORAGE);
    return value && KEY_FORMAT.test(value) ? value : undefined;
  } catch { return undefined; }
}

/** Save a key (turns Google Books on) or remove it (undefined turns it off). Throws on an invalid key. */
export function setGoogleBooksKey(key: string | undefined): void {
  const value = key?.trim();
  if (value !== undefined && !KEY_FORMAT.test(value)) throw new Error('This does not look like a Google API key. Copy the whole key from Google Cloud.');
  if (value === undefined) localStorage.removeItem(KEY_STORAGE); else localStorage.setItem(KEY_STORAGE, value);
  for (const listener of listeners) listener();
}

/** Called when the key is saved or removed. Returns a function that stops listening. */
export function subscribeGoogleBooks(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** One volume as Vaayana needs it: ID, title, authors, publication date and its ISBNs (as ISBN-13). Only volumes with a cover. */
export interface GoogleVolume { volumeId: string; title: string; authors: string[]; publishedDate?: string; isbns: string[] }

// The time before which the next request must wait (one request per second).
let nextRequest = 0;

/**
 * Search Google Books for volumes with a cover. Returns [] when Google Books is off.
 * Errors (quota, network, bad key) are thrown so the caller can ignore them without losing Open Library results.
 */
export async function searchGoogleVolumes(query: { title: string; author?: string } | { isbn: string } | { text: string }, signal?: AbortSignal, fetcher: typeof fetch = (...args) => fetch(...args)): Promise<GoogleVolume[]> {
  const key = getGoogleBooksKey();
  if (!key) return [];
  // Wait for our turn, then reserve the next slot.
  const wait = nextRequest - Date.now();
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  throwIfAborted(signal);
  nextRequest = Date.now() + 1000;
  // Field search: intitle and inauthor. Quotes keep multi-word titles together.
  const clean = (value: string) => value.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
  // An ISBN search, a free-text search the reader typed, or a field search for the saved title and author.
  const q = 'isbn' in query ? `isbn:${query.isbn.replace(/[^0-9X]/gi, '')}` : 'text' in query ? clean(query.text) :
    `intitle:"${clean(query.title)}"` + (query.author ? ` inauthor:"${clean(query.author)}"` : '');
  const params = new URLSearchParams({ q, maxResults: '10', printType: 'books', key,
    fields: 'items(id,volumeInfo(title,subtitle,authors,publishedDate,industryIdentifiers,imageLinks/thumbnail))' });
  // The key only works from this website, so the browser must send the site address (not the full page address).
  const response = await fetcher(`https://www.googleapis.com/books/v1/volumes?${params}`, { signal, credentials: 'omit', referrerPolicy: 'strict-origin' });
  if (!response.ok) throw new Error(`Google Books lookup failed (${response.status}).`);
  const data = await response.json() as { items?: unknown[] };
  const volumes: GoogleVolume[] = [];
  for (const item of Array.isArray(data.items) ? data.items : []) {
    // Read each field defensively: the response is outside data.
    const row = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const info = row.volumeInfo && typeof row.volumeInfo === 'object' ? row.volumeInfo as Record<string, unknown> : {};
    const images = info.imageLinks && typeof info.imageLinks === 'object' ? info.imageLinks as Record<string, unknown> : {};
    if (typeof row.id !== 'string' || !GOOGLE_VOLUME_ID.test(row.id) || typeof images.thumbnail !== 'string') continue;
    if (typeof info.title !== 'string' || !info.title.trim() || info.title.length > 500) continue;
    const subtitle = typeof info.subtitle === 'string' && info.subtitle.trim() && info.subtitle.length <= 400 ? `: ${info.subtitle.trim()}` : '';
    const authors = Array.isArray(info.authors) ? info.authors.filter((v): v is string => typeof v === 'string' && !!v.trim() && v.length <= 500).map(v => v.trim()).slice(0, 20) : [];
    const publishedDate = typeof info.publishedDate === 'string' && info.publishedDate.trim() && info.publishedDate.length <= 100 ? info.publishedDate.trim() : undefined;
    if (volumes.some(volume => volume.volumeId === row.id)) continue;
    // ISBN-10 and ISBN-13 identifiers, as ISBN-13. Other identifier types are ignored.
    const isbns = (Array.isArray(info.industryIdentifiers) ? info.industryIdentifiers : []).slice(0, 10).flatMap(value => {
      const id = value && typeof value === 'object' ? value as Record<string, unknown> : {};
      const isbn = (id.type === 'ISBN_10' || id.type === 'ISBN_13') && typeof id.identifier === 'string' && id.identifier.length <= 20 ? toIsbn13(id.identifier) : undefined;
      return isbn ? [isbn] : [];
    });
    volumes.push({ volumeId: row.id, title: info.title.trim() + subtitle, authors, ...(publishedDate ? { publishedDate } : {}), isbns });
  }
  return volumes;
}
