import { useEffect, useRef, useState } from 'react';
import { Link2, Search } from 'lucide-react';
import type { Book, CoverReviewCandidate, CoverReviewEntry } from '../domain/types';
import { approveCoverCandidate, getCoverReviewEntries, getCoverTargets, revertUploadedCover, saveUploadedCover } from '../data/repository';
import { normalizeCoverPhoto } from '../services/cover-photo';
import { CoverReviewError, fetchCoverReviewOptions } from '../services/cover-review';
import { parseCoverQuery } from '../services/covers';
import { CoverLinkError, downloadCoverLink, pastedPicture } from '../services/cover-link';
import { candidateKey } from '../domain/cover-options';
import { BookCover, ErrorMessage } from './ui';
import { ScanIsbn } from './ScanIsbn';

/** The option key of the cover the book shows now, so that option can be marked "Current". */
function currentKey(book: Book): string | undefined {
  if (book.cover?.kind === 'google') return `google:${book.cover.volumeId}`;
  if (book.cover?.kind === 'provider') return `ol:${book.cover.coverId}`;
  return undefined;
}

export function BookCoverPhoto({ book, notify, covers = true }: { book: Book; notify: (message: string) => void; covers?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Cover search: the saved lookup for this book, with the options found.
  const [found, setFound] = useState<CoverReviewEntry>();
  const [searching, setSearching] = useState(false);
  // Options whose picture does not load are hidden.
  const [missing, setMissing] = useState<Set<string>>(() => new Set());
  const controller = useRef<AbortController | undefined>(undefined);
  // Optional search text for Find cover (ISBN, ASIN, or title and author), and a pasted picture link.
  const [query, setQuery] = useState('');
  const [link, setLink] = useState('');
  // Stop a running search when the dialog closes.
  const linkController = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => { controller.current?.abort(); linkController.current?.abort(); }, []);
  const uploaded = book.cover?.kind === 'uploaded';
  async function upload(file: File) {
    // Capture BEFORE decoding. A later cover/photo change must never be overwritten by stale work.
    const expectedCoverRevision = book.cover?.revision ?? null;
    setBusy(true); setError('');
    try {
      const photo = await normalizeCoverPhoto(file);
      await saveUploadedCover(book.id, { jpeg: photo.blob }, { expectedCoverRevision });
      notify('Photo saved.');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'This photo could not be saved. Your current cover has not changed.'); }
    finally { setBusy(false); }
  }
  /** Loads the picture at a pasted link, then stores it like an uploaded photo. */
  async function fromLink() {
    // Closing the dialog cancels the download, so nothing is saved afterwards.
    const abort = new AbortController(); linkController.current = abort;
    setBusy(true); setError('');
    let file: File;
    try { file = await downloadCoverLink(link, abort.signal); }
    catch (reason) {
      if (abort.signal.aborted) return;
      setError(reason instanceof CoverLinkError ? reason.message : 'The picture could not be loaded. Your current cover has not changed.'); setBusy(false); return;
    }
    if (abort.signal.aborted) return;
    setBusy(false); setLink('');
    await upload(file);
  }
  async function remove() {
    const expectedCoverRevision = book.cover?.kind === 'uploaded' ? book.cover.revision : undefined;
    setBusy(true); setError('');
    try { await revertUploadedCover(book.id, { expectedCoverRevision }); notify('Photo removed.'); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'The cover could not be changed.'); }
    finally { setBusy(false); }
  }
  /**
   * Search Open Library (and Google Books, if a key is saved) for this book.
   * Works when the book already has a fetched cover. Nothing changes until an option is chosen.
   */
  async function search(typed = query) {
    setError(''); setFound(undefined); setMissing(new Set());
    // Your photo is always shown first, so a found cover would not be visible.
    if (uploaded) { setError('Remove your photo first. Your photo is always shown before found covers.'); return; }
    const abort = new AbortController(); controller.current = abort;
    setSearching(true);
    try {
      // The current lookup details for this book (title, authors, ISBN, cover revision).
      const target = (await getCoverTargets()).find(row => row.workId === book.id);
      if (!target) throw new CoverReviewError('This book could not be read. Try again.');
      // The lookup only needs the book and its details; the attempt ID comes from the new lookup.
      const start: CoverReviewEntry = { target, attemptId: '', queryFingerprint: target.queryFingerprint, expectedCoverRevision: target.coverRevision,
        candidates: [], decision: 'pending', status: 'running' };
      const parsed = parseCoverQuery(typed);
      const result = await fetchCoverReviewOptions(start, abort.signal, parsed);
      if (abort.signal.aborted) return;
      if (!result.applied) throw new CoverReviewError('This book changed during the search. Try again.');
      // Read back the saved options; they also show on the Covers page until one is chosen.
      const entry = (await getCoverReviewEntries({ includeSkipped: true })).find(row => row.target.workId === book.id);
      if (!entry?.candidates.length) setError(parsed ? 'No covers found for this search. Try an ISBN, an ASIN, or other words.' : 'No covers found for this title and author.');
      else setFound(entry);
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === 'AbortError') return;
      setError(reason instanceof CoverReviewError ? reason.message : 'The search could not finish. Your current cover is unchanged.');
    } finally {
      if (controller.current === abort) { controller.current = undefined; setSearching(false); }
    }
  }
  /** Apply one found option. Only the cover changes. */
  async function choose(candidate: CoverReviewCandidate) {
    if (!found) return;
    setBusy(true); setError('');
    try {
      const result = await approveCoverCandidate(book.id, { attemptId: found.attemptId, queryFingerprint: found.queryFingerprint,
        expectedCoverRevision: found.expectedCoverRevision, optionKey: candidateKey(candidate) });
      if (result.applied) { setFound(undefined); notify('Cover changed.'); }
      else setError('This book or its cover changed. Search again.');
    } catch { setError('The cover could not be saved. Your current cover is unchanged.'); }
    finally { setBusy(false); }
  }
  const options = found?.candidates.filter(candidate => !missing.has(candidateKey(candidate))) ?? [];
  const current = currentKey(book);
  return <section className="detail-section cover-photo-controls">
    <h3>Your cover</h3>
    <p className="small-print">Stored on this device. Always shown before fetched covers.</p>
    <div className="inline-actions">
      <label className="secondary-button file-button">{busy ? 'Preparing photo…' : uploaded ? 'Replace photo' : 'Upload photo'}<input aria-label="Upload cover photo" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file); }} /></label>
      {/* Search for a cover, also to replace a fetched one with a better picture. */}
      <button className="secondary-button" type="button" disabled={busy || searching} onClick={() => void search()}><Search size={15} /> {searching ? 'Searching…' : 'Find cover'}</button>
      {uploaded && <button className="text-button danger-text" type="button" disabled={busy} onClick={() => void remove()}>Remove custom cover</button>}
    </div>
    <p className="small-print">JPEG, PNG or WebP, up to 10 MiB.</p>
    <div className="inline-form cover-search-query">
      <input type="search" aria-label="Find cover by ISBN, ASIN, or title" placeholder="Optional: ISBN, ASIN, or title and author" value={query} disabled={searching}
        onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void search(); } }} />
      {/* Scanning fills in the ISBN and searches right away. */}
      <ScanIsbn label="Scan the book barcode" disabled={busy || searching} onIsbn={isbn => { setQuery(isbn); void search(isbn); }} />
    </div>
    <form className="inline-form cover-link-form" onSubmit={event => { event.preventDefault(); void fromLink(); }}>
      <input type="url" inputMode="url" aria-label="Picture link" placeholder="Paste a picture or its link" value={link} disabled={busy}
        onChange={event => setLink(event.target.value)}
        onPaste={event => { const file = pastedPicture(event.clipboardData); if (file) { event.preventDefault(); void upload(file); } }} />
      <button className="secondary-button" disabled={busy || !link.trim()}><Link2 size={15} /> Use picture link</button>
    </form>
    <ErrorMessage message={error} />
    {found && <div className="cover-search-results" aria-label="Found covers">
      {options.length ? <div className="cover-review-candidates">{options.map(candidate => {
        const key = candidateKey(candidate);
        const google = candidate.source === 'google-books';
        return <article className="cover-review-candidate" key={key}>
          <BookCover book={{ title: candidate.title, authors: candidate.authors, ...(google ? { cover: { kind: 'google', volumeId: candidate.volumeId } } : { coverId: candidate.coverId }) }} covers={covers} onImageUnavailable={() => setMissing(previous => new Set(previous).add(key))} />
          <p className="small-print">{google ? 'Google Books' : 'Open Library'}{candidate.publishedDate ? ` · ${candidate.publishedDate}` : ''}</p>
          <button className="secondary-button" type="button" disabled={busy || key === current} onClick={() => void choose(candidate)}>{key === current ? 'Current' : 'Use this cover'}</button>
        </article>;
      })}</div> : <p className="small-print">None of the found covers have a picture.</p>}
      <button className="text-button" type="button" onClick={() => setFound(undefined)}>Close</button>
    </div>}
  </section>;
}
