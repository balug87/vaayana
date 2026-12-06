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
