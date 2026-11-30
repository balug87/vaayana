import { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import type { CoverLookupTarget, CoverReviewEntry } from '../domain/types';
import { getCoverReviewEntries, getCoverTargets } from '../data/repository';

export interface CoverReviewsState {
  entries: CoverReviewEntry[]; targets: CoverLookupTarget[]; loading: boolean; error?: string; reload(): void;
}
/** One read-only subscription in App; opening or refreshing review never starts a provider query. */
export function useCoverReviews(): CoverReviewsState {
  const [generation, setGeneration] = useState(0);
  const [state, setState] = useState<Omit<CoverReviewsState, 'reload'>>({ entries: [], targets: [], loading: true });
  useEffect(() => {
    setState(previous => ({ ...previous, loading: true, error: undefined }));
    const subscription = liveQuery(async () => ({
      entries: await getCoverReviewEntries({ includeSkipped: true }), targets: await getCoverTargets(),
    })).subscribe({
      next: value => setState({ ...value, loading: false }),
      error: () => setState({ entries: [], targets: [], loading: false, error: 'Cover review could not read local storage. Your saved covers are unchanged.' }),
    });
    return () => subscription.unsubscribe();
  }, [generation]);
  return { ...state, reload: () => setGeneration(value => value + 1) };
}
