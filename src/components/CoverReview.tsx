import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CheckCheck, Search, Undo2, X } from 'lucide-react';
import type { CoverReviewCandidate, CoverReviewEntry, Settings } from '../domain/types';
import type { CoverReviewsState } from '../hooks/useCoverReviews';
import { approveCoverCandidate, saveSettings, skipCoverReview, undoCoverApproval, type CoverApprovalUndo } from '../data/repository';
import { fetchCoverReviewOptions, CoverReviewError } from '../services/cover-review';
import { canReviewCovers, hasCoverReviewConsent, parseCoverQuery, type CoverQuery } from '../services/covers';
import { setNetworkPreferences, subscribeNetworkPreferences } from '../services/network';
import { BookCover, EmptyState, ErrorMessage, ExternalLink } from './ui';
import { bestGuess, candidateKey } from '../domain/cover-options';
import { ScanIsbn } from './ScanIsbn';

const evidence: Record<CoverReviewCandidate['evidence'], string> = {
  'isbn-match': 'Found by ISBN. Check that the artwork matches your copy.',
  'asin-match': 'Found by Amazon ASIN. Check the edition and artwork.',
  'exact-title-author': 'Title and author match. Check the edition and artwork.',
  'title-differs': 'Title differs. Check symbols, wording, and volume numbers.',
  'author-differs': 'The provider author does not match every saved author.',
  'author-unverified': 'Author information is missing. This match is not verified.',
  'identifier-unconfirmed': 'The provider did not confirm the saved identifier.',
};
const identity = (entry: CoverReviewEntry) => ({ attemptId: entry.attemptId, queryFingerprint: entry.queryFingerprint, expectedCoverRevision: entry.expectedCoverRevision });
type Operation = { kind: 'find' | 'approve' | 'skip' | 'enable' | 'undo'; workId?: string; index?: number; total?: number };
const PAGE = 6;
/**
 * Keys for fast review. They only work while focus is inside the list of books (WCAG 2.1.4: single-key
 * shortcuts active only on focus), so they never act from a dialog or another part of the page.
 * Ignored while typing in a field or with Ctrl, Cmd or Alt held.
 */
const KEYS = { next: ['j', 'ArrowDown'], previous: ['k', 'ArrowUp'], approve: ['a'], skip: ['s'], undo: ['u'] };
const typing = (target: EventTarget | null) => target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

export default function CoverReview({ reviews, settings, notify, onSelectBook }: {
  reviews: CoverReviewsState; settings: Settings; notify(message: string): void; onSelectBook(id: string): void;
}) {
  // 'options' shows only books that already have pictures to approve. The page opens on it once, when
  // options exist at load; after that the tab only changes when the reader picks one.
  const [filter, setFilter] = useState<'options' | 'pending' | 'skipped'>('pending');
  const tabChosen = useRef(false);
  // Options (by option key) whose picture does not exist: their cards are hidden.
  const [missing, setMissing] = useState<Set<string>>(() => new Set());
  const markMissing = (key: string) => setMissing(previous => previous.has(key) ? previous : new Set(previous).add(key));
  const [page, setPage] = useState(0);
  const [shown, setShown] = useState<Record<string, number>>({});
  const [operation, setOperation] = useState<Operation>();
  const [active, setActive] = useState<CoverReviewEntry>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  // Keyboard review: the current book on this page, and the option picked for each book (by option key).
  const [current, setCurrent] = useState(0);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const bookRefs = useRef(new Map<string, HTMLElement>()), board = useRef<HTMLDivElement>(null);
  const keyboard = useRef(false);
  // The last approval or batch of approvals, until something else is approved or it is undone.
  const [undoable, setUndoable] = useState<CoverApprovalUndo[]>([]);
  const [confirmBulk, setConfirmBulk] = useState(false);
  const confirmButton = useRef<HTMLButtonElement>(null), bulkButton = useRef<HTMLButtonElement>(null);
  const cancelled = useRef(false);
  const cancelBulk = () => { cancelled.current = true; setConfirmBulk(false); };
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
  // Books in review that already have saved cover options.
  const hasOptions = (entry: CoverReviewEntry) => entry.decision === 'pending' && entry.candidates.length > 0;
  const inFilter = (entry: CoverReviewEntry, value: 'options' | 'pending' | 'skipped') => value === 'options' ? hasOptions(entry) : entry.decision === value;
  const optionCount = merged.filter(hasOptions).length;
  // With no options saved, the "With options" tab is hidden and "Needs review" shows instead.
  const activeTab = filter === 'options' && optionCount === 0 ? 'pending' : filter;
  // Choose the first tab once, after the saved reviews have loaded.
  useEffect(() => {
    if (reviews.loading || tabChosen.current) return;
    tabChosen.current = true;
    if (optionCount > 0) setFilter('options');
  }, [reviews.loading, optionCount]);
  const filtered = merged.filter(entry => inFilter(entry, activeTab));
  const pageIndex = Math.min(page, Math.max(0, Math.ceil(filtered.length / PAGE) - 1));
  const visible = filtered.slice(pageIndex * PAGE, (pageIndex + 1) * PAGE);
  const currentIndex = Math.min(current, Math.max(0, visible.length - 1));
  // The option each book would approve with A: the reader's pick, else the best guess. Never applied without a key press or click.
  const usableFor = (entry: CoverReviewEntry) => entry.candidates.filter(candidate => !missing.has(candidateKey(candidate)));
  const guessFor = (entry: CoverReviewEntry) => entry.decision === 'pending' && entry.status === 'no-match' ? bestGuess(entry.candidates, missing) : undefined;
  const chosenFor = (entry: CoverReviewEntry) => {
    const key = picked[entry.target.workId];
    return key && usableFor(entry).some(candidate => candidateKey(candidate) === key) ? key : guessFor(entry)?.key;
  };
  const guesses = visible.flatMap(entry => { const guess = guessFor(entry); return guess ? [{ entry, guess }] : []; });
  const visibleIds = visible.map(entry => entry.target.workId).join('|');
  // Keep keyboard focus on the current book, also when an approved or skipped book leaves the page.
  useEffect(() => {
    if (!keyboard.current) return;
    const active = document.activeElement;
    // Only move focus that is already in the list of books (or was lost when a book left the page).
    if (active && active !== document.body && document.contains(active) && !board.current?.contains(active)) return;
    const element = bookRefs.current.get(visible[currentIndex]?.target.workId ?? '');
    if (element && element !== active) { element.focus({ preventScroll: true }); element.scrollIntoView?.({ block: 'nearest' }); }
  }, [visibleIds, currentIndex]); // eslint-disable-line react-hooks/exhaustive-deps
  // Focus the confirm button when the panel opens, and go back to the bulk button when it is cancelled.
  useEffect(() => {
    if (confirmBulk) confirmButton.current?.focus();
    else if (cancelled.current) { cancelled.current = false; bulkButton.current?.focus(); }
  }, [confirmBulk]);
  const errorFor = (workId: string, value: string) => setErrors(previous => ({ ...previous, [workId]: value }));
  // What the reader typed in each book's search field (ISBN, ASIN, or title and author).
  const [queries, setQueries] = useState<Record<string, string>>({});
  async function find(entries: CoverReviewEntry[], query?: CoverQuery) {
    if (busy) return;
    const abort = new AbortController(); controller.current = abort; setMessage('');
    if (entries[0]?.decision === 'skipped') {
      setFilter('pending');
      const first = entries[0];
      const before = reviews.entries.filter(entry => entry.decision === 'pending' &&
        (entry.target.title.localeCompare(first.target.title) < 0 || entry.target.title === first.target.title && entry.target.workId.localeCompare(first.target.workId) < 0)).length;
      setPage(Math.floor(before / PAGE));
    }
    try {
      for (let index = 0; index < Math.min(entries.length, PAGE); index++) {
        if (abort.signal.aborted) break;
        const entry = entries[index], workId = entry.target.workId;
        setOperation({ kind: 'find', workId, index: index + 1, total: entries.length });
        setActive({ ...entry, decision: 'pending', candidates: [], status: 'running' }); errorFor(workId, '');
        try {
          const result = await fetchCoverReviewOptions(entry, abort.signal, query);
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
  async function approve(entry: CoverReviewEntry, optionKey: string) {
    if (busy || !hasCoverReviewConsent()) return;
    const workId = entry.target.workId; setOperation({ kind: 'approve', workId }); errorFor(workId, '');
    try {
      const result = await approveCoverCandidate(workId, { ...identity(entry), optionKey });
      if (result.applied) {
        setUndoable(result.undo ? [result.undo] : []);
        setMessage('Cover approved. Only the cover changed.');
        notify('Cover approved. Your book details, diary, and photos were not replaced.');
      }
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
  /** Approves the best guess of every book on this page, after the reader confirmed the list. */
  async function approveGuesses() {
    setConfirmBulk(false);
    if (busy || !hasCoverReviewConsent() || !guesses.length) return;
    const done: CoverApprovalUndo[] = [];
    let failed = 0;
    setOperation({ kind: 'approve' }); setMessage('');
    try {
      for (const { entry, guess } of guesses) {
        try {
          const result = await approveCoverCandidate(entry.target.workId, { ...identity(entry), optionKey: guess.key });
          if (result.applied && result.undo) done.push(result.undo); else failed++;
        } catch { failed++; }
      }
    } finally {
      if (mounted.current) {
        // A batch where nothing was approved keeps the earlier undo.
        setOperation(undefined); if (done.length) setUndoable(done);
        setMessage(`Approved ${done.length} ${done.length === 1 ? 'cover' : 'covers'}.${failed ? ` ${failed} could not be approved because the book or its cover changed. Review them again.` : ''} Only covers changed.`);
      }
    }
  }
  /** Puts back the covers replaced by the last approval or batch. */
  async function undo() {
    if (busy || !undoable.length) return;
    const batch = undoable;
    let restored = 0;
    setOperation({ kind: 'undo' }); setMessage('');
    try {
      for (const item of [...batch].reverse()) {
        try { if ((await undoCoverApproval(item)).applied) restored++; } catch { /* Counted below as not undone. */ }
      }
    } finally {
      if (mounted.current) {
        setOperation(undefined); setUndoable([]);
        const left = batch.length - restored;
        setMessage(`Undone. ${restored} ${restored === 1 ? 'book is' : 'books are'} back in review with ${restored === 1 ? 'its' : 'their'} earlier cover.${left ? ` ${left} could not be undone because the cover changed again since.` : ''}`);
      }
    }
  }
  function move(step: 1 | -1, from = currentIndex) {
    keyboard.current = true;
    const next = from + step;
    if (next >= 0 && next < visible.length) { setCurrent(next); return; }
    // Past the end of the page: go to the next or previous page.
    if (step === 1 && (pageIndex + 1) * PAGE < filtered.length) { setPage(pageIndex + 1); setCurrent(0); }
    else if (step === -1 && pageIndex > 0) { setPage(pageIndex - 1); setCurrent(PAGE - 1); }
    else bookRefs.current.get(visible[from]?.target.workId ?? '')?.focus();
  }
  // Keyboard review: attached to the list of books, so it only hears keys pressed while a book has focus.
  function onKey(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || typing(event.target) || confirmBulk) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    // The book that has focus (or contains it) is the one the key acts on.
    const focused = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-work-id]')?.dataset.workId : undefined;
    const focusedIndex = visible.findIndex(row => row.target.workId === focused);
    const from = focusedIndex >= 0 ? focusedIndex : currentIndex, entry = visible[from];
    if (from !== currentIndex) setCurrent(from);
    if (KEYS.next.includes(key)) { event.preventDefault(); move(1, from); }
    else if (KEYS.previous.includes(key)) { event.preventDefault(); move(-1, from); }
    else if (KEYS.undo.includes(key)) { event.preventDefault(); void undo(); }
    else if (!entry) return;
    else if (KEYS.approve.includes(key)) {
      event.preventDefault(); keyboard.current = true;
      const option = chosenFor(entry);
      if (!option) setMessage(`No option is picked for ${entry.target.title}. Press 1 to ${Math.min(9, usableFor(entry).length) || 1} to pick one first.`);
      else if (entry.decision === 'skipped') setMessage('Skipped books cannot be approved. Find options again to reopen this book.');
      else if (!permitted) setMessage('Enable online lookup and cover previews to approve covers.');
      else void approve(entry, option);
    } else if (KEYS.skip.includes(key) && entry.decision !== 'skipped') { event.preventDefault(); keyboard.current = true; void skip(entry); }
    else if (/^[1-9]$/.test(key)) {
      const option = usableFor(entry).slice(0, shown[entry.target.workId] ?? 6)[Number(key) - 1];
      if (option) { event.preventDefault(); keyboard.current = true; setPicked(previous => ({ ...previous, [entry.target.workId]: candidateKey(option) })); }
    }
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
    <div className="page-heading"><div><h1>Covers</h1><p>Nothing is applied until you approve it.</p></div></div>
    {!permitted && <section className="notice warning cover-review-permission" aria-label="Cover review permissions"><div><strong>Online lookup and cover previews are off.</strong><p>Needed to find and approve covers. Sends titles and authors to Open Library.</p><button className="secondary-button" disabled={busy} onClick={() => void enable()}>Enable online lookup and cover previews</button></div></section>}
    {permitted && !online && <p className="notice subtle">You’re offline. You can still approve saved options.</p>}
    <div className="cover-review-tools">
      <div className="view-switch" role="group" aria-label="Cover review filter">{(optionCount ? ['options', 'pending', 'skipped'] as const : ['pending', 'skipped'] as const).map(value => <button key={value} aria-pressed={activeTab === value} onClick={() => { setFilter(value); setPage(0); setCurrent(0); }}>{value === 'options' ? 'With options' : value === 'pending' ? 'Needs review' : 'Skipped'} ({merged.filter(entry => inFilter(entry, value)).length})</button>)}</div>
      <button className="secondary-button" disabled={busy || !permitted || !online || !visible.length} onClick={() => void find(visible)}><Search size={16} /> Find options for these books</button>
      {operation?.kind === 'find' && <button className="text-button" onClick={() => controller.current?.abort()}><X size={15} /> Cancel finding options</button>}
      <button ref={bulkButton} className="secondary-button" disabled={busy || !permitted || !guesses.length || confirmBulk} onClick={() => setConfirmBulk(true)}><CheckCheck size={16} /> Approve best guesses on this page ({guesses.length})</button>
    </div>
    <div className="cover-review-keys" role="note" aria-label="Keyboard shortcuts"><span>Tab to a book or click it, then:</span><span><kbd>J</kbd> or <kbd>↓</kbd> next book</span><span><kbd>K</kbd> or <kbd>↑</kbd> previous</span><span><kbd>1</kbd>–<kbd>9</kbd> pick option</span><span><kbd>A</kbd> approve</span><span><kbd>S</kbd> skip</span><span><kbd>U</kbd> undo</span></div>
    {confirmBulk && <section className="notice cover-review-confirm" role="group" aria-label="Confirm approving best guesses"
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); cancelBulk(); } }}>
      <strong>Approve {guesses.length} best {guesses.length === 1 ? 'guess' : 'guesses'} on this page?</strong>
      <p className="small-print">Only these covers change. You can undo the whole batch afterwards.</p>
      <ul>{guesses.map(({ entry, guess }) => <li key={entry.target.workId}><strong>{entry.target.title}</strong>: {guess.reason}</li>)}</ul>
      <div className="inline-actions"><button ref={confirmButton} className="primary-button" onClick={() => void approveGuesses()}>Approve {guesses.length} {guesses.length === 1 ? 'cover' : 'covers'}</button><button className="text-button" onClick={cancelBulk}>Cancel</button></div>
    </section>}
    <div className="cover-review-status-row">
      <div role="status" aria-live="polite" aria-label="Cover review status" className="cover-review-status">{operation?.kind === 'find' ? `Finding options ${operation.index} of ${operation.total}…` : message}</div>
      {undoable.length > 0 && <button className="text-button" disabled={busy} onClick={() => void undo()}><Undo2 size={15} /> {undoable.length === 1 ? 'Undo approval' : `Undo ${undoable.length} approvals`}</button>}
    </div>
    <ErrorMessage message={reviews.error} />
    {reviews.error && <button className="secondary-button" onClick={reviews.reload}>Retry loading cover review</button>}
    {reviews.loading ? <p role="status">Loading saved cover options…</p> : !filtered.length && !reviews.error ? <EmptyState title={activeTab === 'skipped' ? 'No skipped books' : 'No covers waiting for review'}>{''}</EmptyState> : null}
    <div ref={board} className="cover-review-board" aria-label="Books needing cover review" onKeyDown={onKey}>
      {visible.map((entry, bookIndex) => {
        const workId = entry.target.workId, finding = operation?.kind === 'find' && operation.workId === workId;
        // Hide options with no real picture; if every saved option is missing, say so instead.
        const usable = usableFor(entry);
        const cards = usable.slice(0, shown[workId] ?? 6);
        const guess = guessFor(entry), chosen = chosenFor(entry);
        return <section className={`cover-review-book${bookIndex === currentIndex ? ' is-current' : ''}`} key={workId} aria-label={`Cover review for ${entry.target.title}`} aria-busy={finding}
          tabIndex={-1} data-work-id={workId} aria-current={bookIndex === currentIndex ? 'true' : undefined}
          ref={element => { if (element) bookRefs.current.set(workId, element); else bookRefs.current.delete(workId); }}
          onFocus={() => setCurrent(bookIndex)}>
          <div className="cover-review-local"><BookCover book={{ title: entry.target.title, authors: entry.target.authors, cover: entry.target.cover, id: workId }} covers={permitted} /><div><span className="eyebrow">Your book</span><h2>{entry.target.title}</h2><p>{entry.target.authors.join(' · ') || 'Author unknown'}</p><button className="text-button" onClick={() => onSelectBook(workId)}>Open book / upload photo</button></div></div>
          <div className="cover-review-options">
            <p className="cover-review-reason">{entry.reason || (entry.failureCode === 'ambiguous' ? 'Several records may match. No cover was chosen automatically.' : 'No verified cover is saved from this lookup. Find options to compare them yourself.')}</p>
            {entry.responseTruncated && <p className="small-print">More search records exist. These options are not the complete catalog and do not establish a unique match.</p>}
            <ErrorMessage message={errors[workId]} />
            <div className="inline-actions cover-review-book-actions"><button className="secondary-button" disabled={busy || !permitted || !online} onClick={() => void find([entry])}>{finding ? 'Finding options…' : entry.decision === 'skipped' ? 'Find options again' : 'Find options'}</button>{entry.decision !== 'skipped' && <button className="text-button" disabled={busy} onClick={() => void skip(entry)}>Skip this book{bookIndex === currentIndex ? <kbd aria-hidden="true">S</kbd> : null}</button>}</div>
            <form className="inline-form cover-review-search" onSubmit={event => { event.preventDefault(); const query = parseCoverQuery(queries[workId] ?? ''); if (query) void find([entry], query); }}>
              <input type="search" aria-label={`Cover search for ${entry.target.title}`} placeholder="ISBN, ASIN, or title and author" value={queries[workId] ?? ''} onChange={event => setQueries(previous => ({ ...previous, [workId]: event.target.value }))} />
              <button className="secondary-button" aria-label={`Search covers for ${entry.target.title}`} disabled={busy || !permitted || !online || !parseCoverQuery(queries[workId] ?? '')}>Search</button>
              <ScanIsbn compact label={`Scan the barcode of ${entry.target.title}`} stopLabel={`Stop scanning the barcode of ${entry.target.title}`} disabled={busy || !permitted || !online}
                onIsbn={isbn => { setQueries(previous => ({ ...previous, [workId]: isbn })); void find([entry], { kind: 'isbn', isbn }); }} />
            </form>
            {finding ? <p role="status">Finding cover options. Your current cover is unchanged…</p> : !entry.candidates.length ? <p className="cover-review-no-options">No saved cover options. Choose Find options to search again, or upload a photo.</p> : !usable.length ? <p className="cover-review-no-options">The listed covers for this book have no pictures. Upload a photo instead.</p> : <>
              <div className="cover-review-candidates">{cards.map((candidate, index) => {
                // Each option is an Open Library cover or a Google Books cover; both show the same facts.
                const key = candidateKey(candidate);
                const google = candidate.source === 'google-books';
                const isGuess = guess?.key === key, isChosen = chosen === key;
                const details = google ? `Google Books${candidate.publishedDate ? ` · Published ${candidate.publishedDate}` : ''}` :
                  `${candidate.providerKey.startsWith('/books/') ? 'Edition record' : 'Work-level cover · edition not verified'}${candidate.publishedDate ? ` · Edition published ${candidate.publishedDate}` : candidate.firstPublishYear ? ` · First published ${candidate.firstPublishYear}` : ' · Publication year not supplied'}`;
                return <article className={`cover-review-candidate${isChosen ? ' is-chosen' : ''}`} key={key} aria-label={`Cover option ${index + 1} for ${entry.target.title}`}>
                  {index < 9 && <span className="cover-review-option-key" aria-hidden="true"><kbd>{index + 1}</kbd></span>}
                  <BookCover book={{ title: candidate.title, authors: candidate.authors, ...(google ? { cover: { kind: 'google', volumeId: candidate.volumeId } } : { coverId: candidate.coverId }) }} covers={permitted} onImageUnavailable={() => markMissing(key)} />
                  {isGuess && <p className="cover-review-guess"><strong>Best guess</strong> {guess.reason}</p>}
                  <h3>{candidate.title}</h3><p className="cover-review-author">{candidate.authors.join(' · ') || 'Provider author not supplied'}</p>
                  <p className="cover-review-evidence">{evidence[candidate.evidence]}</p>
                  <p className="small-print">{details}</p>
                  {google ? <ExternalLink href={`https://books.google.com/books?id=${encodeURIComponent(candidate.volumeId)}`}>Google Books page</ExternalLink>
                    : <ExternalLink href={`https://openlibrary.org${candidate.providerKey}`}>Open Library record</ExternalLink>}
                  <button className="primary-button" disabled={busy || !permitted || entry.decision === 'skipped'} onClick={() => void approve(entry, key)}>Approve cover{isChosen && bookIndex === currentIndex ? <kbd aria-hidden="true">A</kbd> : null}</button>
                </article>;
              })}</div>
              {cards.length < usable.length && <button className="text-button" disabled={busy} onClick={() => setShown(previous => ({ ...previous, [workId]: 12 }))}>Show more cover options ({usable.length - cards.length})</button>}
              {entry.decision === 'skipped' && <p className="small-print">Skipped choices cannot be approved. Find options again to reopen this book.</p>}
            </>}
          </div>
        </section>;
      })}
    </div>
    {filtered.length > 0 && <nav className="cover-review-pagination" aria-label="Cover review pages"><button className="secondary-button" disabled={busy || pageIndex === 0} onClick={() => { setPage(pageIndex - 1); setCurrent(0); }}>Previous books</button><span>Books {pageIndex * PAGE + 1}–{Math.min((pageIndex + 1) * PAGE, filtered.length)} of {filtered.length}</span><button className="secondary-button" disabled={busy || (pageIndex + 1) * PAGE >= filtered.length} onClick={() => { setPage(pageIndex + 1); setCurrent(0); }}>Next books</button></nav>}
  </>;
}
