import type { CoverReviewCandidate } from './types';

/** Google Books volume IDs: letters, digits, "_" and "-" (for example "zyTCAlFPjgYC"). */
export const GOOGLE_VOLUME_ID = /^[A-Za-z0-9_-]{8,20}$/;

/** One stable text key per review option, unique across sources ("ol:123", "google:abc"). */
export function candidateKey(candidate: CoverReviewCandidate): string {
  return candidate.source === 'google-books' ? `google:${candidate.volumeId}` : `ol:${candidate.coverId}`;
}

/** The cover picture address for a Google Books volume (about 128 pixels wide). */
export function googleCoverUrl(volumeId: string): string {
  return `https://books.google.com/books/content?id=${encodeURIComponent(volumeId)}&printsec=frontcover&img=1&zoom=1`;
}

/** The option most likely to be the right cover, and why. Shown as a hint only: the reader still approves it. */
export interface CoverBestGuess { key: string; reason: string }

/**
 * Picks the best guess among a book's options, or none.
 * Only options found by ISBN or ASIN, or whose title and author both match, can be a best guess, ranked:
 * 1. Found by the ISBN (that exact edition), Open Library before Google Books.
 * 2. Found by the Amazon ASIN.
 * 3. An Open Library edition record with matching title and author (a specific printing of the book).
 * 4. An Open Library work cover (the book, edition not checked).
 * 5. A Google Books volume.
 * Within a rank the provider order wins (Open Library lists the work with the most editions first).
 * skip: option keys to leave out, for example options whose picture does not exist.
 */
export function bestGuess(candidates: CoverReviewCandidate[], skip: ReadonlySet<string> = new Set()): CoverBestGuess | undefined {
  const rank = (candidate: CoverReviewCandidate) => candidate.evidence === 'isbn-match' ? (candidate.source === 'google-books' ? 1 : 0) :
    candidate.evidence === 'asin-match' ? 2 : candidate.source === 'google-books' ? 5 : candidate.providerKey.startsWith('/books/') ? 3 : 4;
  const matches = candidates.filter(candidate => ['isbn-match', 'asin-match', 'exact-title-author'].includes(candidate.evidence) && !skip.has(candidateKey(candidate)));
  if (!matches.length) return undefined;
  const top = Math.min(...matches.map(rank));
  const tied = matches.filter(candidate => rank(candidate) === top);
  const reason = ['ISBN matches this edition', 'ISBN matches (Google Books)', 'ASIN matches this book', 'Edition record, title and author match',
    'Title and author match (Open Library work cover)', 'Title and author match (Google Books)'][top];
  return { key: candidateKey(tied[0]), reason: tied.length > 1 ? `${reason}. First of ${tied.length} similar options` : reason };
}
