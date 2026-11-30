import type { Book, CoverReviewCandidate } from '../domain/types';
import { MetadataClient, MetadataServiceError, metadataClient, normalizeIsbn, toIsbn13 } from './books';
import { abortError, canUseNetwork, getNetworkPreferences, subscribeNetworkPreferences, throwIfAborted } from './network';

export type CoverLookupInput = Pick<Book, 'title' | 'authors' | 'isbn' | 'workKey' | 'editionKey'>;
export type CoverResolution =
  | { status: 'found'; coverId: number; sourceUrl: string; fetchedAt: string; matchedBy: 'edition' | 'work' | 'isbn' | 'title-author' }
  | { status: 'no-match' | 'ambiguous'; reason: string; candidates?: CoverReviewCandidate[]; responseTruncated?: boolean };
export interface CoverRequestOptions { signal?: AbortSignal; beforeRequest?: () => void | Promise<void>; client?: MetadataClient }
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
function reviewCandidates(input: CoverLookupInput, values: unknown[], identifierUnconfirmed = false): CoverReviewCandidate[] {
  const candidates = new Map<number, CoverReviewCandidate>();
  const localAuthors = input.authors.map(normalizeCoverText).filter(Boolean);
  for (const value of values.slice(0, 12)) {
    const doc = record(value);
    if (typeof doc.key !== 'string' || doc.key.length > 100 || !/^\/(?:works\/OL\d+W|books\/OL\d+M)$/.test(doc.key) ||
      typeof doc.title !== 'string' || !doc.title.trim() || doc.title.length > 1000) continue;
    const title = doc.title.trim();
    const authors = Array.isArray(doc.author_name) ? doc.author_name.filter((v): v is string => typeof v === 'string').map(v => v.trim()).filter(v => v && v.length <= 500).slice(0, 20) : [];
    const names = authors.map(normalizeCoverText);
    const evidence: CoverReviewCandidate['evidence'] = normalizeCoverText(title) !== normalizeCoverText(input.title) ? 'title-differs' :
      !localAuthors.length || !names.length ? 'author-unverified' : !localAuthors.every(author => names.includes(author)) ? 'author-differs' :
      identifierUnconfirmed ? 'identifier-unconfirmed' : 'exact-title-author';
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
/** Resolves a cover reference only. It never imports metadata, notes, photos or diary data. */
async function lookupCover(input: CoverLookupInput, options: CoverRequestOptions, review = false): Promise<CoverResolution> {
  throwIfAborted(options.signal);
  const permitted = review ? canReviewCovers : canFetchCovers;
  if (!permitted()) throw new MetadataServiceError('OFFLINE', 'Enable online lookup and cover images, then connect to find cover options.');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (typeof window !== 'undefined') window.addEventListener('offline', cancel);
  options.signal?.addEventListener('abort', cancel, { once: true });
  const unsubscribe = subscribeNetworkPreferences(() => { if (!permitted()) cancel(); });
  const client = options.client ?? metadataClient;
  const guard = async () => {
    throwIfAborted(controller.signal);
    if (!permitted()) throw abortError();
    await options.beforeRequest?.();
    throwIfAborted(controller.signal);
    if (!permitted()) throw abortError();
  };
  try {
    let path: string;
    let matchedBy: 'edition' | 'work' | 'isbn' | 'title-author';
    if (!review && input.editionKey) { path = `${providerKey(input.editionKey, 'edition')}.json`; matchedBy = 'edition'; }
    else if (!review && input.workKey) { path = `${providerKey(input.workKey, 'work')}.json`; matchedBy = 'work'; }
    else if (!review && input.isbn && toIsbn13(input.isbn)) { path = `/isbn/${normalizeIsbn(input.isbn)}.json`; matchedBy = 'isbn'; }
    else {
      const authors = input.authors.map(normalizeCoverText).filter(Boolean);
      if (!normalizeCoverText(input.title) || !authors.length && !review) return { status: 'no-match', reason: 'A reliable title and author, ISBN, or provider record is needed.' };
      if (input.title.length > 1000 || input.authors.some(value => value.length > 500)) return { status: 'no-match', reason: 'The saved title or author is too long for a safe lookup.' };
      const params = new URLSearchParams({
        q: `title:"${escapeQuery(input.title)}"` + (authors.length ? ` AND author:"${escapeQuery(input.authors.find(author => normalizeCoverText(author))!)}"` : ''),
        fields: 'key,title,author_name,cover_i,first_publish_year', limit: '12',
      });
      path = `/search.json?${params}`; matchedBy = 'title-author';
    }
    await guard();
    const response = await client.request(path, { signal: controller.signal, beforeRequest: guard, force: review });
    await guard();
    const data = record(response.data);
    let selectedCover: number | undefined;
    let sourceUrl: string;
    if (matchedBy === 'title-author') {
      if (!Array.isArray(data.docs) || !Number.isSafeInteger(data.numFound) || Number(data.numFound) < 0) throw new MetadataServiceError('INVALID_RESPONSE', 'The cover search response was incomplete.');
      const docs = data.docs.slice(0, 12);
      const candidates = reviewCandidates(input, docs);
      const responseTruncated = Number(data.numFound) > docs.length || data.docs.length > 12 || data.numFoundExact === false;
      if (review) return { status: 'no-match', candidates, responseTruncated,
        reason: !candidates.length ? 'No cover options were found in this bounded search. Try another source or upload a photo.' :
          !input.authors.some(author => normalizeCoverText(author)) ? 'Title-only search: the saved author is unknown. Check each option carefully.' :
            responseTruncated ? 'Only the first 12 search records were checked. Review the title, author, and edition before approving.' : 'These are options, not verified choices. Compare the title, author, and edition before approving.' };
      if (responseTruncated) return { status: 'ambiguous', reason: 'Too many possible records. No cover was chosen automatically.', candidates, responseTruncated };
      const authors = input.authors.map(normalizeCoverText).filter(Boolean);
      const matches = new Map<string, Record<string, unknown>>();
      for (const value of docs) {
        const doc = record(value);
        if (typeof doc.key !== 'string' || !/^\/works\/OL\d+W$/.test(doc.key) || typeof doc.title !== 'string' || normalizeCoverText(doc.title) !== normalizeCoverText(input.title)) continue;
        const names = Array.isArray(doc.author_name) ? doc.author_name.filter((v): v is string => typeof v === 'string').map(normalizeCoverText) : [];
        if (authors.every(author => names.includes(author))) matches.set(doc.key, doc);
      }
      if (matches.size > 1) return { status: 'ambiguous', reason: 'More than one work has this title and author. No cover was chosen automatically.', candidates };
      if (!matches.size) return { status: 'no-match', reason: 'No exact title-and-author match was found.', candidates };
      const [key, doc] = [...matches][0];
      selectedCover = coverId(doc.cover_i); sourceUrl = `https://openlibrary.org${key}`;
    } else {
      const key = typeof data.key === 'string' ? data.key : '';
      if (matchedBy === 'edition' && key !== providerKey(input.editionKey!, 'edition') || matchedBy === 'work' && key !== providerKey(input.workKey!, 'work')) throw new MetadataServiceError('INVALID_RESPONSE', 'The provider returned a different record.');
      if (matchedBy === 'isbn') {
        const isbns = [data.isbn_10, data.isbn_13].flatMap(value => Array.isArray(value) ? value : []).filter((value): value is string => typeof value === 'string');
        if (!/^\/books\/OL\d+M$/.test(key) || !isbns.some(value => toIsbn13(value) === toIsbn13(input.isbn!))) return { status: 'no-match', reason: 'The provider did not confirm the saved ISBN.', candidates: reviewCandidates(input, [data], true) };
      }
      selectedCover = firstCover(data.covers); sourceUrl = `https://openlibrary.org${key}`;
    }
    return selectedCover ? { status: 'found', coverId: selectedCover, sourceUrl, fetchedAt: response.fetchedAt, matchedBy } : { status: 'no-match', reason: 'The matching provider record has no available cover.' };
  } catch (error) {
    if (error instanceof MetadataServiceError && error.code === 'NOT_FOUND') return { status: 'no-match', reason: 'The provider has no record for this identifier.' };
    throw error;
  } finally { unsubscribe(); options.signal?.removeEventListener('abort', cancel); if (typeof window !== 'undefined') window.removeEventListener('offline', cancel); }
}
export const resolveCover = (input: CoverLookupInput, options: CoverRequestOptions = {}): Promise<CoverResolution> => lookupCover(input, options);
/** Explicit human review only: even one exact option must be approved, never adopted here. */
export async function findCoverOptions(input: CoverLookupInput, options: CoverRequestOptions = {}): Promise<Exclude<CoverResolution, { status: 'found' }>> {
  const result = await lookupCover(input, options, true);
  if (result.status === 'found') throw new MetadataServiceError('INVALID_RESPONSE', 'Cover options require manual review.');
  return result;
}
