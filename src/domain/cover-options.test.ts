import { describe, expect, it } from 'vitest';
import type { CoverReviewCandidate } from './types';
import { bestGuess } from './cover-options';

const work = (coverId: number, evidence: CoverReviewCandidate['evidence'] = 'exact-title-author'): CoverReviewCandidate =>
  ({ source: 'open-library', coverId, providerKey: `/works/OL${coverId}W`, title: 'An Invented Title', authors: ['Invented Writer'], evidence });
const edition = (coverId: number, evidence: CoverReviewCandidate['evidence'] = 'exact-title-author'): CoverReviewCandidate =>
  ({ source: 'open-library', coverId, providerKey: `/books/OL${coverId}M`, title: 'An Invented Title', authors: ['Invented Writer'], evidence });
const google = (volumeId: string): CoverReviewCandidate =>
  ({ source: 'google-books', volumeId, title: 'An Invented Title', authors: ['Invented Writer'], evidence: 'exact-title-author' });

describe('best guess', () => {
  it('prefers an edition record, then a work cover, then Google Books, and says why', () => {
    expect(bestGuess([google('invented01'), work(2), edition(3)])).toEqual({ key: 'ol:3', reason: 'Edition record, title and author match' });
    expect(bestGuess([google('invented01'), work(2)])).toEqual({ key: 'ol:2', reason: 'Title and author match (Open Library work cover)' });
    expect(bestGuess([google('invented01')])).toEqual({ key: 'google:invented01', reason: 'Title and author match (Google Books)' });
  });
  it('never guesses from a title, author or identifier that does not match', () => {
    expect(bestGuess([work(1, 'title-differs'), work(2, 'author-differs'), work(3, 'author-unverified'), edition(4, 'identifier-unconfirmed')])).toBeUndefined();
    expect(bestGuess([])).toBeUndefined();
  });
  it('keeps provider order within a rank, says when others are similar, and skips missing pictures', () => {
    expect(bestGuess([work(5), work(6)])).toEqual({ key: 'ol:5', reason: 'Title and author match (Open Library work cover). First of 2 similar options' });
    expect(bestGuess([work(5), work(6)], new Set(['ol:5']))?.key).toBe('ol:6');
  });
  it('ranks an ISBN match first, then an ASIN match, even when the title differs', () => {
    const isbn = { ...edition(7, 'isbn-match'), authors: [] };
    const asin = work(8, 'asin-match');
    const googleIsbn: CoverReviewCandidate = { ...google('invented02'), evidence: 'isbn-match' };
    expect(bestGuess([edition(3), asin, googleIsbn, isbn])).toEqual({ key: 'ol:7', reason: 'ISBN matches this edition' });
    expect(bestGuess([edition(3), asin, googleIsbn])).toEqual({ key: 'google:invented02', reason: 'ISBN matches (Google Books)' });
    expect(bestGuess([edition(3), asin])).toEqual({ key: 'ol:8', reason: 'ASIN matches this book' });
  });
});
