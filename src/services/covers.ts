import type { Book, CoverReviewCandidate, GoogleBooksCoverCandidate, OpenLibraryCoverCandidate } from '../domain/types';
import { getGoogleBooksKey, searchGoogleVolumes } from './google-books';
import { candidateKey } from '../domain/cover-options';
import { MetadataClient, MetadataServiceError, metadataClient, isValidIsbn, normalizeIsbn, toIsbn13 } from './books';
import { abortError, canUseNetwork, getNetworkPreferences, subscribeNetworkPreferences, throwIfAborted } from './network';

export type CoverLookupInput = Pick<Book, 'title' | 'authors' | 'isbn' | 'workKey' | 'editionKey'>;
export type CoverResolution =
  | { status: 'found'; coverId: number; sourceUrl: string; fetchedAt: string; matchedBy: 'edition' | 'work' | 'isbn' | 'title-author' }
  | { status: 'no-match' | 'ambiguous'; reason: string; candidates?: CoverReviewCandidate[]; responseTruncated?: boolean };
export interface CoverRequestOptions { signal?: AbortSignal; beforeRequest?: () => void | Promise<void>; client?: MetadataClient; query?: CoverQuery }
/** What the reader typed to search covers: an ISBN, an Amazon ASIN, or free text (title and author). */
export type CoverQuery = { kind: 'isbn'; isbn: string } | { kind: 'asin'; asin: string } | { kind: 'text'; text: string };
/**
 * Reads a cover search. Spaces and hyphens in numbers are ignored.
 * - A valid ISBN-10 or ISBN-13 is an ISBN (a 10-digit book ASIN is the same as its ISBN-10).
 * - "B0" and 8 more letters or digits is a Kindle or other Amazon ASIN.
 * - Anything else is free text, at most 300 characters. Empty text gives undefined.
 */
export function parseCoverQuery(value: string): CoverQuery | undefined {
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  const compact = normalizeIsbn(text.replace(/^(?:isbn|asin)[:\s]*/i, ''));
  if (isValidIsbn(compact)) return { kind: 'isbn', isbn: toIsbn13(compact)! };
  if (/^B0[0-9A-Z]{8}$/.test(compact)) return { kind: 'asin', asin: compact };
  return { kind: 'text', text: text.slice(0, 300) };
}
export function hasCoverReviewConsent(): boolean {
  const preferences = getNetworkPreferences();
  return preferences.onlineLookup && preferences.covers;
}
export const canReviewCovers = (): boolean => hasCoverReviewConsent() && canUseNetwork();
export function hasCoverConsent(): boolean {
  const preferences = getNetworkPreferences();
  return preferences.onlineLookup && preferences.covers && preferences.autoFetchCovers === true;
}
export const canFetchCovers = (): boolean => hasCoverConsent() && canUseNetwork();
export const normalizeCoverText = (value: string): string => value.normalize('NFKC').toLowerCase().replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010-\u2015]/g, '-').replace(/\s+/g, ' ').trim();
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const coverId = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 1_000_000_000 ? value : undefined;
const firstCover = (value: unknown): number | undefined => Array.isArray(value) ? value.map(coverId).find(Boolean) : undefined;
const escapeQuery = (value: string) => value.replace(/[\\"]/g, '\\$&');
function reviewCandidates(input: CoverLookupInput, values: unknown[], override?: 'identifier-unconfirmed' | 'asin-match'): OpenLibraryCoverCandidate[] {
  const candidates = new Map<number, OpenLibraryCoverCandidate>();
  // Cleaned names, so "A Person, B Person" or "(trans. ...)" notes do not hide a real match.
  const localAuthors = cleanAuthorNames(input.authors).map(nameKey);
  for (const value of values.slice(0, 12)) {
    const doc = record(value);
    if (typeof doc.key !== 'string' || doc.key.length > 100 || !/^\/(?:works\/OL\d+W|books\/OL\d+M)$/.test(doc.key) ||
      typeof doc.title !== 'string' || !doc.title.trim() || doc.title.length > 1000) continue;
    const title = doc.title.trim();
    const authors = Array.isArray(doc.author_name) ? doc.author_name.filter((v): v is string => typeof v === 'string').map(v => v.trim()).filter(v => v && v.length <= 500).slice(0, 20) : [];
    const names = authors.map(nameKey);
    // An ASIN match is about the record itself, so it wins over title and author checks.
    const evidence: OpenLibraryCoverCandidate['evidence'] = override === 'asin-match' ? 'asin-match' : !titlesMatch(input.title, title) ? 'title-differs' :
      !localAuthors.length || !names.length ? 'author-unverified' : !names.includes(localAuthors[0]) ? 'author-differs' :
      override ?? 'exact-title-author';
    const ids = doc.cover_i !== undefined ? [doc.cover_i] : Array.isArray(doc.covers) ? doc.covers : [];
    for (const value of ids) {
      const id = coverId(value);
      if (!id || candidates.has(id) || candidates.size >= 12) continue;
      const firstPublishYear = Number.isInteger(doc.first_publish_year) && Number(doc.first_publish_year) >= 1 && Number(doc.first_publish_year) <= 9999 ? Number(doc.first_publish_year) : undefined;
      const publishedDate = doc.key.startsWith('/books/') && typeof doc.publish_date === 'string' && doc.publish_date.trim() && doc.publish_date.length <= 100 ? doc.publish_date.trim() : undefined;
      candidates.set(id, { coverId: id, source: 'open-library', providerKey: doc.key, title, authors, evidence,
        ...(firstPublishYear ? { firstPublishYear } : {}), ...(publishedDate ? { publishedDate } : {}) });
    }
  }
  return [...candidates.values()];
}
function providerKey(value: string, kind: 'edition' | 'work'): string {
  const prefix = kind === 'edition' ? '/books/' : '/works/';
  const expression = kind === 'edition' ? /^(?:\/books\/)?OL\d+M$/ : /^(?:\/works\/)?OL\d+W$/;
  if (!expression.test(value)) throw new MetadataServiceError('INVALID_QUERY', 'The saved provider identifier is invalid.');
  return prefix + value.split('/').pop();
}
/* ---------- Matching helpers (cover lookups only) ---------- */

/** Bump this when the matching rules change, so older no-match results are looked up again once. */
export const COVER_MATCHER_VERSION = 3;

/** Text used to compare names: also ignores punctuation that only changes the spelling of initials. */
const nameKey = (value: string): string => normalizeCoverText(value).replace(/\([^)]*\)/g, ' ').replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Turns saved author text into separate, clean names.
 * - Removes notes in brackets, for example "(trans. A Person)" or "(ed.)".
 * - Splits "A Person, B Person", "A & B", "A and B" and "A; B" into names.
 * - Keeps "Crouch, Blake" as one name: a comma only splits when every part has two or more words.
 */
export function cleanAuthorNames(authors: string[]): string[] {
  const names: string[] = [];
  for (const raw of authors) {
    // Remove bracketed notes and tidy the spaces.
    const text = raw.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    // Split on clear separators first.
    for (const part of text.split(/\s*(?:;|&|\band\b)\s*/i)) {
      const pieces = part.split(/\s*,\s*/).filter(Boolean);
      // A comma separates people only when each piece looks like a full name.
      const commaList = pieces.length > 1 && pieces.every(piece => piece.split(' ').length >= 2);
      for (const name of commaList ? pieces : [part]) if (name.trim()) names.push(name.trim());
    }
  }
  return [...new Set(names)];
}

/** Compares titles: case, spacing, "&"/"and" and light punctuation only. Symbols such as + # / and numbers still count. */
const titleKey = (value: string): string => normalizeCoverText(value).replace(/&/g, ' and ').replace(/\s*-{2,}\s*|\s+-\s+/g, ' ').replace(/[,.'"!?:;]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * The title without its subtitle: the text before ": " or " (".
 * Returns undefined when there is no subtitle, or when the subtitle names a number, edition,
 * volume or part (for example "Vol. 2" or "Twenty-Ninth Edition"): then it identifies a different book.
 */
export function mainTitle(title: string): string | undefined {
  const match = /^(.+?)(?:\s*:\s+|\s+\()(.+)$/.exec(title.trim());
  if (!match || /\d|\b(?:edition|ed\.|vol\.?|volume|book|part|revised)\b/i.test(match[2])) return undefined;
  return match[1].trim() || undefined;
}

/** How a provider title matches: 'full' (same title), 'short' (same once one side drops its subtitle), or not at all. */
function titleMatch(local: string, provider: string): 'full' | 'short' | undefined {
  const a = titleKey(local), b = titleKey(provider);
  if (a === b) return 'full';
  const localMain = mainTitle(local), providerMain = mainTitle(provider);
  return localMain !== undefined && titleKey(localMain) === b || providerMain !== undefined && titleKey(providerMain) === a ? 'short' : undefined;
}
/** True when the provider title is the same book title (full or short match). */
const titlesMatch = (local: string, provider: string): boolean => titleMatch(local, provider) !== undefined;

/** One provider search document, read safely. */
interface SearchDoc { key: string; title: string; names: string[]; cover?: number; editions: number }
function readDoc(value: unknown): SearchDoc | undefined {
  const doc = record(value);
  if (typeof doc.key !== 'string' || !/^\/(?:works\/OL\d+W|books\/OL\d+M)$/.test(doc.key) || typeof doc.title !== 'string' || !doc.title.trim()) return undefined;
  const names = Array.isArray(doc.author_name) ? doc.author_name.filter((v): v is string => typeof v === 'string').map(nameKey) : [];
  const editions = Number.isSafeInteger(doc.edition_count) && Number(doc.edition_count) > 0 ? Number(doc.edition_count) : 0;
  return { key: doc.key, title: doc.title, names, cover: coverId(doc.cover_i), editions };
}

/**
 * Picks one cover from search documents, or explains why it cannot.
 * Rules:
 * - The first saved author is listed, and the work has a cover.
 * - A full-title match always wins over a short (subtitle dropped) match.
 * - A short match is refused when the same author has other works that start with the
 *   same short title (for example "India", "India: A Wounded Civilization"): too risky.
 * - Open Library often has duplicate works of one book: the work with clearly the most
 *   editions wins. A tie is ambiguous.
 * - truncatedFloor: when the page was cut off (results sorted by editions), a pick must have
 *   more editions than this, so no unseen work can have as many.
 */
function pickCover(input: CoverLookupInput, docs: unknown[], truncatedFloor?: number): { doc?: SearchDoc; ambiguous?: boolean } {
  const primary = cleanAuthorNames(input.authors)[0];
  if (!primary) return {};
  const author = nameKey(primary);
  const byAuthor = docs.map(readDoc).filter((doc): doc is SearchDoc => !!doc && doc.names.includes(author));
  // Sort matching works with a cover into full and short matches, one entry per work.
  const full = new Map<string, SearchDoc>(), short = new Map<string, SearchDoc>();
  for (const doc of byAuthor) {
    const match = titleMatch(input.title, doc.title);
    if (doc.cover && match) (match === 'full' ? full : short).set(doc.key, doc);
  }
  let pool = [...full.values()];
  if (!pool.length && short.size) {
    // Refuse short matches when the author has similarly named books by the same short title.
    const shortKey = titleKey(mainTitle(input.title) ?? input.title);
    const similar = byAuthor.some(doc => titleKey(doc.title).startsWith(shortKey + ' ') && titleMatch(input.title, doc.title) !== 'full');
    if (similar) return { ambiguous: true };
    pool = [...short.values()];
  }
  const sorted = pool.sort((a, b) => b.editions - a.editions);
  if (!sorted.length) return {};
  if (sorted.length > 1 && sorted[0].editions === sorted[1].editions) return { ambiguous: true };
  if (truncatedFloor !== undefined && sorted[0].editions <= truncatedFloor) return { ambiguous: true };
  return { doc: sorted[0] };
}

/** Search fields: only what the cover decision needs. */
const SEARCH_FIELDS = 'key,title,author_name,cover_i,first_publish_year,edition_count,editions,editions.key,editions.title,editions.cover_i';

/**
 * Open Library files a book under its work title, often the original-language title
 * ("Les particules élémentaires"). A translated title ("Atomised") exists only on its edition.
 * The search can return the edition that matched: when its title differs from the work title,
 * add it as its own entry (edition key, edition title, edition cover), just before its work.
 */
export function withMatchedEditions(docs: unknown[]): unknown[] {
  const result: unknown[] = [];
  for (const value of docs) {
    const doc = record(value);
    const edition = record(Array.isArray(record(doc.editions).docs) ? (record(doc.editions).docs as unknown[])[0] : undefined);
    // Only an edition with a valid key, a real title and a title different from the work title.
    if (typeof edition.key === 'string' && /^\/books\/OL\d+M$/.test(edition.key) && typeof edition.title === 'string' && edition.title.trim() &&
      typeof doc.title === 'string' && titleKey(edition.title) !== titleKey(doc.title)) {
      result.push({ key: edition.key, title: edition.title, author_name: doc.author_name, edition_count: doc.edition_count,
        cover_i: coverId(edition.cover_i) ?? doc.cover_i });
    }
    result.push(value);
  }
  return result;
}

/**
 * The searches to try, in order. Each one is a separate, rate-limited request.
 * 1. Full title and first author, as exact phrases.
 * 2. Title without subtitle and first author (only when the title has a subtitle).
 * 3. Free-text search of title and author: gives options for review, never an automatic pick.
 */
function searchPlan(input: CoverLookupInput): { query: URLSearchParams; canAutoPick: boolean }[] {
  const author = cleanAuthorNames(input.authors)[0];
  const main = mainTitle(input.title);
  const phrase = (title: string) => `title:"${escapeQuery(title)}"` + (author ? ` AND author:"${escapeQuery(author)}"` : '');
  // Exact searches are sorted by edition count: a cut-off page then still holds the largest works.
  const plan = [{ query: new URLSearchParams({ q: phrase(input.title), fields: SEARCH_FIELDS, limit: '12', sort: 'editions' }), canAutoPick: true }];
  if (main) plan.push({ query: new URLSearchParams({ q: phrase(main), fields: SEARCH_FIELDS, limit: '12', sort: 'editions' }), canAutoPick: true });
  // Free-text search returns nothing when the text has "&", so write it as "and" here (exact searches keep "&").
  const freeText = [main ?? input.title, author].filter(Boolean).join(' ').replace(/\s*&\s*/g, ' and ');
  plan.push({ query: new URLSearchParams({ q: freeText, fields: SEARCH_FIELDS, limit: '12' }), canAutoPick: false });
  return plan;
}

/**
 * Google Books review options for a book (at most 6). Returns [] when Google Books is off or fails:
 * a Google error must never hide the Open Library options. Cancellation is passed on.
 */
async function googleCandidates(input: CoverLookupInput, signal: AbortSignal, guard: () => Promise<void>, query?: { isbn: string } | { text: string }): Promise<GoogleBooksCoverCandidate[]> {
  if (!getGoogleBooksKey()) return [];
  const author = cleanAuthorNames(input.authors)[0];
  try {
    await guard();
    const volumes = await searchGoogleVolumes(query ?? { title: mainTitle(input.title) ?? input.title, author }, signal);
    await guard();
    const local = author ? nameKey(author) : undefined;
    // Same labels as Open Library options: the reader sees how well each one matches.
    return volumes.slice(0, 6).map(volume => ({
      source: 'google-books' as const, volumeId: volume.volumeId, title: volume.title, authors: volume.authors,
      // isbn-match only when the volume itself lists the searched ISBN; otherwise the usual title and author check.
      evidence: query && 'isbn' in query && volume.isbns.includes(query.isbn) ? 'isbn-match' as const : !titlesMatch(input.title, volume.title) ? 'title-differs' as const : !local || !volume.authors.length ? 'author-unverified' as const :
        volume.authors.map(nameKey).includes(local) ? 'exact-title-author' as const : 'author-differs' as const,
      ...(volume.publishedDate ? { publishedDate: volume.publishedDate } : {}),
    }));
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return [];
  }
}

/** Resolves a cover reference only. It never imports metadata, notes, photos or diary data. */
async function lookupCover(input: CoverLookupInput, options: CoverRequestOptions, review = false): Promise<CoverResolution> {
  throwIfAborted(options.signal);
  const permitted = review ? canReviewCovers : canFetchCovers;
  if (!permitted()) throw new MetadataServiceError('OFFLINE', 'Enable online lookup and cover images, then connect to find cover options.');
  // Stop the lookup when the browser goes offline, the caller aborts, or consent is removed.
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (typeof window !== 'undefined') window.addEventListener('offline', cancel);
  options.signal?.addEventListener('abort', cancel, { once: true });
  const unsubscribe = subscribeNetworkPreferences(() => { if (!permitted()) cancel(); });
  const client = options.client ?? metadataClient;
  // Checked before and after every request, including queue waits and retries.
  const guard = async () => {
    throwIfAborted(controller.signal);
    if (!permitted()) throw abortError();
    await options.beforeRequest?.();
    throwIfAborted(controller.signal);
    if (!permitted()) throw abortError();
  };
  // One guarded request through the shared, rate-limited client.
  const get = async (path: string) => {
    await guard();
    const response = await client.request(path, { signal: controller.signal, beforeRequest: guard, force: review });
    await guard();
    return response;
  };
  /** The Open Library edition with this ISBN (13 digits), as a review option, when it has a cover. */
  const isbnEdition = async (isbn: string): Promise<OpenLibraryCoverCandidate[]> => {
    try {
      const data = record((await get(`/isbn/${isbn}.json`)).data);
      const key = typeof data.key === 'string' ? data.key : '';
      const isbns = [data.isbn_10, data.isbn_13].flatMap(value => Array.isArray(value) ? value : []).filter((value): value is string => typeof value === 'string');
      const id = firstCover(data.covers);
      if (!id || !/^\/books\/OL\d+M$/.test(key) || !isbns.some(value => toIsbn13(value) === isbn) ||
        typeof data.title !== 'string' || !data.title.trim() || data.title.length > 1000) return [];
      const publishedDate = typeof data.publish_date === 'string' && data.publish_date.trim() && data.publish_date.length <= 100 ? data.publish_date.trim() : undefined;
      // Edition records list authors by reference only, so no names are shown.
      return [{ source: 'open-library', coverId: id, providerKey: key, title: data.title.trim(), authors: [], evidence: 'isbn-match', ...(publishedDate ? { publishedDate } : {}) }];
    } catch (error) {
      if (error instanceof MetadataServiceError && error.code === 'NOT_FOUND') return [];
      throw error;
    }
  };
  /** Up to 12 options in order, no option twice; Google options get room for up to 4. */
  const merge = (openLibrary: CoverReviewCandidate[], google: CoverReviewCandidate[]) => {
    const unique = [...new Map(openLibrary.map(candidate => [candidateKey(candidate), candidate])).values()];
    return [...unique.slice(0, 12 - Math.min(google.length, 4)), ...google].slice(0, 12);
  };
  try {
    /* ----- A search the reader typed (review only): ISBN, ASIN or free text ----- */
    if (review && options.query) {
      const query = options.query;
      const found: CoverReviewCandidate[] = [];
      let responseTruncated = false;
      const search = async (q: string, override?: 'asin-match') => {
        let response;
        try { response = await get(`/search.json?${new URLSearchParams({ q, fields: SEARCH_FIELDS, limit: '12' })}`); }
        catch (error) { if (error instanceof MetadataServiceError && error.code === 'NOT_FOUND') return; throw error; }
        const data = record(response.data);
        if (!Array.isArray(data.docs) || !Number.isSafeInteger(data.numFound)) throw new MetadataServiceError('INVALID_RESPONSE', 'The cover search response was incomplete.');
        found.push(...reviewCandidates(input, withMatchedEditions(data.docs.slice(0, 12)), override));
        responseTruncated ||= Number(data.numFound) > data.docs.length || data.docs.length > 12;
      };
      if (query.kind === 'isbn') { found.push(...await isbnEdition(query.isbn)); await search(`isbn:${query.isbn}`); }
      else if (query.kind === 'asin') await search(`id_amazon:${query.asin}`, 'asin-match');
      else await search(query.text.replace(/\s*&\s*/g, ' and '));
      // Google Books has no ASIN search.
      const google = query.kind === 'asin' ? [] : await googleCandidates(input, controller.signal, guard, query.kind === 'isbn' ? { isbn: query.isbn } : { text: query.text });
      const candidates = merge(found, google);
      const label = query.kind === 'isbn' ? `ISBN ${query.isbn}` : query.kind === 'asin' ? `ASIN ${query.asin}` : `“${query.text}”`;
      return { status: 'no-match', candidates, responseTruncated, reason: candidates.length ?
        `Results for ${label}. Compare the title, author, and edition before approving.` : `No covers were found for ${label}. Try another search, or upload a photo.` };
    }

    // Candidates from an identifier lookup, kept for review if the searches find nothing better.
    const identifierCandidates: OpenLibraryCoverCandidate[] = [];
    // Review: the edition with the saved ISBN comes first, and the title searches still run.
    const savedIsbn = review && input.isbn ? toIsbn13(input.isbn) : undefined;
    // This extra request can only add options: if it fails, the title and author searches still run.
    const isbnFirst = savedIsbn ? await isbnEdition(savedIsbn).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError' || controller.signal.aborted) throw error;
      return [];
    }) : [];

    /* ----- Step A: saved identifiers (automatic lookups only) ----- */
    if (!review && (input.editionKey || input.workKey || input.isbn && toIsbn13(input.isbn))) {
      const matchedBy = input.editionKey ? 'edition' : input.workKey ? 'work' : 'isbn';
      const path = matchedBy === 'edition' ? `${providerKey(input.editionKey!, 'edition')}.json` :
        matchedBy === 'work' ? `${providerKey(input.workKey!, 'work')}.json` : `/isbn/${normalizeIsbn(input.isbn!)}.json`;
      try {
        const response = await get(path);
        const data = record(response.data);
        const key = typeof data.key === 'string' ? data.key : '';
        // A different record than the one asked for is a provider error, not a fallback case.
        if (matchedBy === 'edition' && key !== providerKey(input.editionKey!, 'edition') || matchedBy === 'work' && key !== providerKey(input.workKey!, 'work')) throw new MetadataServiceError('INVALID_RESPONSE', 'The provider returned a different record.');
        let confirmed = true;
        if (matchedBy === 'isbn') {
          const isbns = [data.isbn_10, data.isbn_13].flatMap(value => Array.isArray(value) ? value : []).filter((value): value is string => typeof value === 'string');
          confirmed = /^\/books\/OL\d+M$/.test(key) && isbns.some(value => toIsbn13(value) === toIsbn13(input.isbn!));
          if (!confirmed) identifierCandidates.push(...reviewCandidates(input, [data], 'identifier-unconfirmed'));
        }
        const selected = confirmed ? firstCover(data.covers) : undefined;
        if (selected) return { status: 'found', coverId: selected, sourceUrl: `https://openlibrary.org${key}`, fetchedAt: response.fetchedAt, matchedBy };
      } catch (error) {
        // A missing record falls through to the title search; other errors stop the lookup.
        if (!(error instanceof MetadataServiceError && error.code === 'NOT_FOUND')) throw error;
      }
      // Without a known author, a title search is not reliable enough for an automatic cover.
      if (!cleanAuthorNames(input.authors).length) return { status: 'no-match', reason: 'The saved identifier has no cover, and no author is saved for a title search.', ...(identifierCandidates.length ? { candidates: identifierCandidates } : {}) };
    }

    /* ----- Step B: title and author searches ----- */
    const authors = cleanAuthorNames(input.authors);
    if (!normalizeCoverText(input.title) || !authors.length && !review) return { status: 'no-match', reason: 'A reliable title and author, ISBN, or provider record is needed.' };
    if (input.title.length > 1000 || input.authors.some(value => value.length > 500)) return { status: 'no-match', reason: 'The saved title or author is too long for a safe lookup.' };

    const candidates = new Map<string, CoverReviewCandidate>(identifierCandidates.map(c => [candidateKey(c), c]));
    let responseTruncated = false, ambiguous = false;
    for (const step of searchPlan(input)) {
      // Review stops once it has options. Automatic lookups always try the subtitle-free search
      // (an earlier page can hold only near-misses), and use free text only when there are no options at all.
      if (candidates.size && (review || !step.canAutoPick)) break;
      let response;
      try { response = await get(`/search.json?${step.query}`); }
      catch (error) { if (error instanceof MetadataServiceError && error.code === 'NOT_FOUND') continue; throw error; }
      const data = record(response.data);
      if (!Array.isArray(data.docs) || !Number.isSafeInteger(data.numFound) || Number(data.numFound) < 0) throw new MetadataServiceError('INVALID_RESPONSE', 'The cover search response was incomplete.');
      const docs = withMatchedEditions(data.docs.slice(0, 12));
      // Collect review options from every search (at most 12, no duplicates).
      for (const candidate of reviewCandidates(input, docs)) if (candidates.size < 12 && !candidates.has(candidateKey(candidate))) candidates.set(candidateKey(candidate), candidate);
      const truncated = Number(data.numFound) > docs.length || data.docs.length > 12 || data.numFoundExact === false;
      if (review || !step.canAutoPick) { responseTruncated ||= truncated; continue; }
      // Cut-off page: only pick a work with more editions than any work on the page (see pickCover).
      // The last document on a page sorted by editions has the fewest; a missing count means "unknown", so refuse.
      const lastEditions = record(docs[docs.length - 1]).edition_count;
      const floor = !truncated ? undefined : Number.isSafeInteger(lastEditions) ? Number(lastEditions) : Infinity;
      const pick = pickCover(input, docs, floor);
      if (truncated && !pick.doc) responseTruncated = true;
      if (pick.doc) return { status: 'found', coverId: pick.doc.cover!, sourceUrl: `https://openlibrary.org${pick.doc.key}`, fetchedAt: response.fetchedAt, matchedBy: 'title-author' };
      ambiguous ||= pick.ambiguous === true;
    }
    // Google Books options come after Open Library ones: 12 at most, up to 6 from Google, with at least 4 places kept for Google.
    const google = await googleCandidates(input, controller.signal, guard);
    const options_ = merge([...isbnFirst, ...candidates.values()], google);
    if (review) return { status: 'no-match', candidates: options_, responseTruncated,
      reason: !options_.length ? 'No cover options were found. Try editing the title or author, or upload a photo.' :
        !authors.length ? 'Title-only search: the saved author is unknown. Check each option carefully.' :
          'These are options, not verified choices. Compare the title, author, and edition before approving.' };
    if (ambiguous || responseTruncated) return { status: 'ambiguous', reason: ambiguous ? 'More than one work with a cover has this title and author. No cover was chosen automatically.' : 'Too many possible records. No cover was chosen automatically.', candidates: options_, responseTruncated };
    return { status: 'no-match', reason: options_.length ? 'No exact title-and-author match with a cover was found. Review the options.' : 'No matching record with a cover was found.', candidates: options_ };
  } finally { unsubscribe(); options.signal?.removeEventListener('abort', cancel); if (typeof window !== 'undefined') window.removeEventListener('offline', cancel); }
}
export const resolveCover = (input: CoverLookupInput, options: CoverRequestOptions = {}): Promise<CoverResolution> => lookupCover(input, options);
/** Explicit human review only: even one exact option must be approved, never adopted here. */
export async function findCoverOptions(input: CoverLookupInput, options: CoverRequestOptions = {}): Promise<Exclude<CoverResolution, { status: 'found' }>> {
  const result = await lookupCover(input, options, true);
  if (result.status === 'found') throw new MetadataServiceError('INVALID_RESPONSE', 'Cover options require manual review.');
  return result;
}
