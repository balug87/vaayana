import { useEffect, useRef, useState } from 'react';
import { Images, Search, X } from 'lucide-react';
import type { CoverReviewCandidate, CoverReviewEntry, Settings } from '../domain/types';
import type { CoverReviewsState } from '../hooks/useCoverReviews';
import { approveCoverCandidate, saveSettings, skipCoverReview } from '../data/repository';
import { fetchCoverReviewOptions, CoverReviewError } from '../services/cover-review';
import { canReviewCovers, hasCoverReviewConsent } from '../services/covers';
import { setNetworkPreferences, subscribeNetworkPreferences } from '../services/network';
import { BookCover, EmptyState, ErrorMessage, ExternalLink } from './ui';

const evidence: Record<CoverReviewCandidate['evidence'], string> = {
  'exact-title-author': 'Title and author match. Check the edition and artwork.',
  'title-differs': 'Title differs. Check symbols, wording, and volume numbers.',
  'author-differs': 'The provider author does not match every saved author.',
  'author-unverified': 'Author information is missing. This match is not verified.',
  'identifier-unconfirmed': 'The provider did not confirm the saved identifier.',
};
const identity = (entry: CoverReviewEntry) => ({ attemptId: entry.attemptId, queryFingerprint: entry.queryFingerprint, expectedCoverRevision: entry.expectedCoverRevision });
type Operation = { kind: 'find' | 'approve' | 'skip' | 'enable'; workId?: string; index?: number; total?: number };

export default function CoverReview({ reviews, settings, notify, onSelectBook }: {
  reviews: CoverReviewsState; settings: Settings; notify(message: string): void; onSelectBook(id: string): void;
}) {
  const [filter, setFilter] = useState<'pending' | 'skipped'>('pending');
  const [page, setPage] = useState(0);
  const [shown, setShown] = useState<Record<string, number>>({});
  const [operation, setOperation] = useState<Operation>();
  const [active, setActive] = useState<CoverReviewEntry>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const controller = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = subscribeNetworkPreferences(() => { if (!canReviewCovers()) controller.current?.abort(); });
    const offline = () => controller.current?.abort();
    window.addEventListener('offline', offline);
    return () => { mounted.current = false; controller.current?.abort(); unsubscribe(); window.removeEventListener('offline', offline); };
  }, []);
  const permitted = settings.onlineAccess && settings.loadCovers;
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  const busy = Boolean(operation);
  const currentActive = active && reviews.targets.some(target => target.workId === active.target.workId &&
    target.queryFingerprint === active.queryFingerprint && target.coverRevision === active.expectedCoverRevision && target.cover.kind !== 'uploaded') ? active : undefined;
  const merged = [...reviews.entries];
  if (currentActive && !merged.some(entry => entry.target.workId === currentActive.target.workId)) merged.push(currentActive);
  merged.sort((a, b) => a.target.title.localeCompare(b.target.title) || a.target.workId.localeCompare(b.target.workId));
  const filtered = merged.filter(entry => entry.decision === filter);
  const pageIndex = Math.min(page, Math.max(0, Math.ceil(filtered.length / 6) - 1));
  const visible = filtered.slice(pageIndex * 6, (pageIndex + 1) * 6);
  const errorFor = (workId: string, value: string) => setErrors(previous => ({ ...previous, [workId]: value }));
  async function find(entries: CoverReviewEntry[]) {
    if (busy) return;
    const abort = new AbortController(); controller.current = abort; setMessage('');
    if (entries[0]?.decision === 'skipped') {
      setFilter('pending');
      const first = entries[0];
      const before = reviews.entries.filter(entry => entry.decision === 'pending' &&
        (entry.target.title.localeCompare(first.target.title) < 0 || entry.target.title === first.target.title && entry.target.workId.localeCompare(first.target.workId) < 0)).length;
      setPage(Math.floor(before / 6));
    }
    try {
      for (let index = 0; index < Math.min(entries.length, 6); index++) {
        if (abort.signal.aborted) break;
        const entry = entries[index], workId = entry.target.workId;
        setOperation({ kind: 'find', workId, index: index + 1, total: entries.length });
        setActive({ ...entry, decision: 'pending', candidates: [], status: 'running' }); errorFor(workId, '');
        try {
          const result = await fetchCoverReviewOptions(entry, abort.signal);
          if (mounted.current && !result.applied) errorFor(workId, 'This book or its cover changed. Use its current details to find options again.');
        } catch (error) {
          if (!mounted.current || error instanceof DOMException && error.name === 'AbortError') break;
          errorFor(workId, error instanceof CoverReviewError ? error.message : 'Cover options could not be prepared. Your current cover is unchanged.');
          break; // No hidden retries, including storage failures.
        }
      }
    } finally {
      if (mounted.current) { setOperation(undefined); setActive(undefined); setMessage(abort.signal.aborted ? 'Finding options stopped. Your covers are unchanged.' : 'Cover option checks finished. Nothing is applied until you approve it.'); }
      if (controller.current === abort) controller.current = undefined;
    }
  }
  async function approve(entry: CoverReviewEntry, coverId: number) {
    if (busy || !hasCoverReviewConsent()) return;
    const workId = entry.target.workId; setOperation({ kind: 'approve', workId }); errorFor(workId, '');
    try {
      const result = await approveCoverCandidate(workId, { ...identity(entry), coverId });
      if (result.applied) { setMessage('Cover approved. Only the cover changed.'); notify('Cover approved. Your book details, diary, and photos were not replaced.'); }
      else errorFor(workId, 'This choice is no longer current, or online/cover permission changed. Review the current book and find options again.');
    } catch { errorFor(workId, 'This cover could not be saved. Your previous cover is unchanged. Check local storage and try again.'); }
    finally { if (mounted.current) setOperation(undefined); }
  }
  async function skip(entry: CoverReviewEntry) {
    if (busy) return;
    const workId = entry.target.workId; setOperation({ kind: 'skip', workId }); errorFor(workId, '');
    try {
      const result = await skipCoverReview(workId, identity(entry));
      if (result.applied) setMessage('Book skipped. It stays skipped until you explicitly find options again.');
      else errorFor(workId, 'This book changed. Review its current details before skipping it.');
    } catch { errorFor(workId, 'The skip could not be saved. Check local storage and try again.'); }
    finally { if (mounted.current) setOperation(undefined); }
  }
  async function enable() {
    if (busy) return;
    setOperation({ kind: 'enable' }); setMessage('');
    try {
      await saveSettings({ onlineAccess: true, loadCovers: true });
      setNetworkPreferences({ onlineLookup: true, covers: true, autoFetchCovers: settings.autoFetchCovers });
      setMessage('Online lookup and cover previews are enabled. Automatic fetching and AI settings have not changed. Choose Find options when ready.');
    } catch { setMessage('Permissions could not be saved. Check local storage and try again.'); }
    finally { if (mounted.current) setOperation(undefined); }
  }
  return <>
    <div className="page-heading"><div><div className="eyebrow"><span /> YOUR CHOICE, ONE COVER AT A TIME</div><h1>Review covers<span className="heading-dot">.</span></h1><p>Compare the pictures and provider details with your saved book. Nothing here is approved automatically.</p></div><Images size={30} aria-hidden="true" /></div>
    {!permitted && <section className="notice warning cover-review-permission" aria-label="Cover review permissions"><div><strong>Online lookup and cover previews are off.</strong><p>You can read saved options and skip books. Finding or approving covers needs both permissions. Enabling them sends book titles/authors or identifiers and cover requests to Open Library, never your notes or photos. It does not enable automatic fetching or AI.</p><button className="secondary-button" disabled={busy} onClick={() => void enable()}>Enable online lookup and cover previews</button></div></section>}
    {permitted && !online && <p className="notice subtle">You’re offline. Saved option text remains available, and you can approve a saved choice locally. Finding new options and uncached pictures need a connection.</p>}
    <div className="cover-review-tools">
      <div className="view-switch" role="group" aria-label="Cover review filter">{(['pending', 'skipped'] as const).map(value => <button key={value} aria-pressed={filter === value} onClick={() => { setFilter(value); setPage(0); }}>{value === 'pending' ? 'Needs review' : 'Skipped'} ({merged.filter(entry => entry.decision === value).length})</button>)}</div>
      <button className="secondary-button" disabled={busy || !permitted || !online || !visible.length} onClick={() => void find(visible)}><Search size={16} /> Find options for these books</button>
      {operation?.kind === 'find' && <button className="text-button" onClick={() => controller.current?.abort()}><X size={15} /> Cancel finding options</button>}
    </div>
    <p className="small-print">Up to 6 books per page and 12 distinct cover options per book. Searches run one at a time through the shared provider queue. Opening this page starts no searches; previews load only near the screen. Saved options and skips stay on this device; only an approved cover is included in backups.</p>
    <div role="status" aria-live="polite" aria-label="Cover review status" className="cover-review-status">{operation?.kind === 'find' ? `Finding options ${operation.index} of ${operation.total}…` : message}</div>
    <ErrorMessage message={reviews.error} />
    {reviews.error && <button className="secondary-button" onClick={reviews.reload}>Retry loading cover review</button>}
    {reviews.loading ? <p role="status">Loading saved cover options…</p> : !filtered.length && !reviews.error ? <EmptyState title={filter === 'skipped' ? 'No skipped books' : 'No covers waiting for review'}>{filter === 'skipped' ? 'Books you skip will appear here. Find options again when you want to revisit one.' : 'Uncertain and unmatched cover lookups appear here. Uploaded photos and approved covers are protected.'}</EmptyState> : null}
    <div className="cover-review-board" aria-label="Books needing cover review">
      {visible.map(entry => {
        const workId = entry.target.workId, finding = operation?.kind === 'find' && operation.workId === workId;
        const cards = entry.candidates.slice(0, shown[workId] ?? 6);
        return <section className="cover-review-book" key={workId} aria-label={`Cover review for ${entry.target.title}`} aria-busy={finding}>
          <div className="cover-review-local"><BookCover book={{ title: entry.target.title, authors: entry.target.authors, cover: entry.target.cover, id: workId }} covers={permitted} /><div><span className="eyebrow">YOUR SAVED BOOK</span><h2>{entry.target.title}</h2><p>{entry.target.authors.join(' · ') || 'Author unknown'}</p><p className="small-print">Only the cover can change here.</p><button className="text-button" onClick={() => onSelectBook(workId)}>Open book / upload photo</button></div></div>
          <div className="cover-review-options">
            <p className="cover-review-reason">{entry.reason || (entry.failureCode === 'ambiguous' ? 'Several records may match. No cover was chosen automatically.' : 'No verified cover is saved from this lookup. Find options to compare them yourself.')}</p>
            {entry.responseTruncated && <p className="small-print">More search records exist. These options are not the complete catalog and do not establish a unique match.</p>}
            <ErrorMessage message={errors[workId]} />
            <div className="inline-actions cover-review-book-actions"><button className="secondary-button" disabled={busy || !permitted || !online} onClick={() => void find([entry])}>{finding ? 'Finding options…' : entry.decision === 'skipped' ? 'Find options again' : 'Find options'}</button>{entry.decision !== 'skipped' && <button className="text-button" disabled={busy} onClick={() => void skip(entry)}>Skip this book</button>}</div>
            {finding ? <p role="status">Finding cover options. Your current cover is unchanged…</p> : !entry.candidates.length ? <p className="cover-review-no-options">No saved cover options. Choose Find options to search from this book’s current details. Older unmatched lookups did not retain pictures.</p> : <>
              <div className="cover-review-candidates">{cards.map((candidate, index) => <article className="cover-review-candidate" key={candidate.coverId} aria-label={`Cover option ${index + 1} for ${entry.target.title}`}>
                <BookCover book={{ title: candidate.title, authors: candidate.authors, coverId: candidate.coverId }} covers={permitted} />
                <h3>{candidate.title}</h3><p className="cover-review-author">{candidate.authors.join(' · ') || 'Provider author not supplied'}</p>
                <p className="cover-review-evidence">{evidence[candidate.evidence]}</p>
                <p className="small-print">{candidate.providerKey.startsWith('/books/') ? 'Edition record' : 'Work-level cover · edition not verified'}{candidate.publishedDate ? ` · Edition published ${candidate.publishedDate}` : candidate.firstPublishYear ? ` · First published ${candidate.firstPublishYear}` : ' · Publication year not supplied'}</p>
                <ExternalLink href={`https://openlibrary.org${candidate.providerKey}`}>Open Library record</ExternalLink>
                <button className="primary-button" disabled={busy || !permitted || entry.decision === 'skipped'} onClick={() => void approve(entry, candidate.coverId)}>Approve cover</button>
              </article>)}</div>
              {cards.length < entry.candidates.length && <button className="text-button" disabled={busy} onClick={() => setShown(previous => ({ ...previous, [workId]: 12 }))}>Show more cover options ({entry.candidates.length - cards.length})</button>}
              {entry.decision === 'skipped' && <p className="small-print">Skipped choices cannot be approved. Find options again to reopen this book.</p>}
            </>}
          </div>
        </section>;
      })}
    </div>
    {filtered.length > 0 && <nav className="cover-review-pagination" aria-label="Cover review pages"><button className="secondary-button" disabled={busy || pageIndex === 0} onClick={() => setPage(pageIndex - 1)}>Previous books</button><span>Books {pageIndex * 6 + 1}–{Math.min((pageIndex + 1) * 6, filtered.length)} of {filtered.length}</span><button className="secondary-button" disabled={busy || (pageIndex + 1) * 6 >= filtered.length} onClick={() => setPage(pageIndex + 1)}>Next books</button></nav>}
  </>;
}
