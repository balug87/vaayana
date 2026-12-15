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
 * Only options whose title and author both match can be a best guess, ranked:
 * 1. An Open Library edition record (a specific printing of the book).
 * 2. An Open Library work cover (the book, edition not checked).
 * 3. A Google Books volume.
 * Within a rank the provider order wins (Open Library lists the work with the most editions first).
 * skip: option keys to leave out, for example options whose picture does not exist.
 */
export function bestGuess(candidates: CoverReviewCandidate[], skip: ReadonlySet<string> = new Set()): CoverBestGuess | undefined {
  const rank = (candidate: CoverReviewCandidate) => candidate.source === 'google-books' ? 3 : candidate.providerKey.startsWith('/books/') ? 1 : 2;
  const matches = candidates.filter(candidate => candidate.evidence === 'exact-title-author' && !skip.has(candidateKey(candidate)));
  if (!matches.length) return undefined;
  const top = Math.min(...matches.map(rank));
  const tied = matches.filter(candidate => rank(candidate) === top);
  const reason = top === 1 ? 'Edition record, title and author match' : top === 2 ? 'Title and author match (Open Library work cover)' : 'Title and author match (Google Books)';
  return { key: candidateKey(tied[0]), reason: tied.length > 1 ? `${reason}. First of ${tied.length} similar options` : reason };
}
