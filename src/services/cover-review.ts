import type { CoverReviewEntry } from '../domain/types';
import * as repository from '../data/repository';
import { canReviewCovers, findCoverOptions, type CoverQuery } from './covers';
import { abortError } from './network';

export class CoverReviewError extends Error {}
/**
 * An explicit, bounded lookup. Saving options never applies a cover or refreshes metadata.
 * query: what the reader typed (ISBN, ASIN or text); without it the saved title, author and ISBN are used.
 */
export async function fetchCoverReviewOptions(entry: CoverReviewEntry, signal: AbortSignal, query?: CoverQuery): Promise<{ applied: boolean }> {
  if (signal.aborted) throw abortError();
  if (!canReviewCovers()) throw new CoverReviewError('Enable online lookup and cover previews, then connect to find options.');
  let claim;
  try { claim = await repository.beginCoverLookup(entry.target.workId, { queryFingerprint: entry.queryFingerprint, manual: true, retry: true }); }
  catch { throw new CoverReviewError('Cover options could not start. Check local storage and try again.'); }
  if (!claim) throw new CoverReviewError('Another cover lookup may be active, or this book changed. Wait for fetching to finish, then try again.');
  const identity = { attemptId: claim.attemptId, queryFingerprint: claim.target.queryFingerprint };
  const guard = async () => {
    if (signal.aborted || !canReviewCovers() || !(await repository.isCoverLookupClaimActive(entry.target.workId, identity))) throw abortError();
  };
  try {
    await guard();
    const result = await findCoverOptions(claim.target, { signal, beforeRequest: guard, ...(query ? { query } : {}) });
    await guard();
    return await repository.completeCoverLookup(entry.target.workId, { ...identity, result: {
      status: 'no-match', failureCode: result.status === 'ambiguous' ? 'ambiguous' : 'no-match',
      candidates: result.candidates ?? [], reason: result.reason, responseTruncated: result.responseTruncated === true,
    } });
  } catch (error) {
    const cancelled = signal.aborted || !canReviewCovers() || error instanceof DOMException && error.name === 'AbortError';
    try { await repository.completeCoverLookup(entry.target.workId, { ...identity, result: { status: cancelled ? 'cancelled' : 'failed', failureCode: cancelled ? 'cancelled' : 'network' } }); }
    catch { throw new CoverReviewError('Cover options could not be saved. Check local storage and try again.'); }
    if (cancelled) throw abortError();
    throw new CoverReviewError('Cover options could not be fetched or saved. Your current cover is unchanged. Try again when online and storage is available.');
  }
}
