import { useState, type FormEvent } from 'react';
import { Check, RefreshCw, Plus, Trash2, Bookmark, ArrowUpRight } from 'lucide-react';
import type { Book, BookFormat, LayerAssignment, LayerId, LibrarySnapshot, MetadataCandidate, MetadataDiff, ReadingSession, ReadingStatus } from '../domain/types';
import { LAYERS } from '../domain/layers';
import * as repository from '../data/repository';
import { refreshMetadata, searchBooks } from '../services';
import { BookCover, ErrorMessage, ExternalLink, Modal, Progress, STATUS_NAMES } from './ui';
import { useSyncedDraft } from '../hooks/useSyncedDraft';
import { bookDetailsPatch, metadataLookupQuery } from '../ui/bookDetailsPatch';
import { BookCoverPhoto } from './BookCoverPhoto';

export function today() { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
export default function BookDetail({ book, snapshot, onClose, notify }: { book: Book; snapshot: LibrarySnapshot; onClose: () => void; notify: (text: string) => void }) {
  const [tab, setTab] = useState('Details');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useSyncedDraft(book.title);
  const [author, setAuthor] = useSyncedDraft(book.authors.join(', '));
  const [pages, setPages] = useSyncedDraft(book.pageCount?.toString() ?? '');
  const [purpose, setPurpose] = useSyncedDraft(book.purpose);
  const [primary, setPrimary] = useSyncedDraft<string>(book.primaryLayer ?? '');
  const [secondary, setSecondary] = useSyncedDraft<LayerId[]>(book.secondaryLayers);
  const [layerLabel, setLayerLabel] = useSyncedDraft<LayerAssignment['label']>(book.layerAssignment?.label ?? 'user-selected');
  const [layerEvidence, setLayerEvidence] = useSyncedDraft(book.layerAssignment?.evidence ?? '');
  const [formats, setFormats] = useSyncedDraft(book.formats);
  const [notes, setNotes] = useSyncedDraft(book.notes);
  const [rating, setRating] = useSyncedDraft(book.personalRating?.toString() ?? '');
  const [tagName, setTagName] = useState('');
  const [metadata, setMetadata] = useState<MetadataCandidate>();
  const [diff, setDiff] = useState<MetadataDiff[]>();
  const [lookup, setLookup] = useState<MetadataCandidate[]>([]);
  const [review, setReview] = useState({ title: '', source: '', url: '', kind: 'professional' as 'professional' | 'reader', verified: false });
  async function run(action: () => Promise<unknown>, message?: string) {
    setBusy(true); setError('');
    try { await action(); if (message) notify(message); } catch (e) { setError(e instanceof Error ? e.message : 'Could not save. Please try again.'); }
    finally { setBusy(false); }
  }
  function saveDetails(event: FormEvent) {
    event.preventDefault();
    void run(() => repository.updateBook(book.id, bookDetailsPatch(book, { title, author, pages, formats, purpose, primary, secondary, layerLabel, layerEvidence })), 'Book details saved.');
  }
  async function preview(candidate: MetadataCandidate) {
    const fresh = await refreshMetadata(candidate);
    const changes = await repository.previewMetadataRefresh(book.id, fresh);
    setMetadata(fresh); setDiff(changes); setLookup([]);
  }
  function refresh() {
    void run(async () => {
      if (book.metadataSnapshot) await preview(book.metadataSnapshot.candidate);
      else setLookup(await searchBooks(metadataLookupQuery(book)));
    });
  }
  const sessions = snapshot.sessions.filter(s => s.workId === book.id).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  const history = snapshot.statusEvents.filter(s => s.workId === book.id).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  return <Modal title={book.title} onClose={onClose} wide>
    <div className="detail-hero"><BookCover book={book} covers={snapshot.settings.onlineAccess && snapshot.settings.loadCovers} /><div><span className={`status-pill ${book.status}`}>{STATUS_NAMES[book.status]}</span><p className="detail-author">{book.authors.join(', ') || 'Unknown author'}</p><p className="muted">{book.publisher || 'Publisher unknown'}{book.publishedDate && ` · ${book.publishedDate}`}</p><p className="small-print">{book.formats.length ? book.formats.map(f => f === 'physical' ? 'Physical' : 'Digital').join(' + ') : 'No owned copy'} · {book.editions.length} edition{book.editions.length === 1 ? '' : 's'}{book.isbn && ` · ISBN ${book.isbn}`}</p><Progress book={book} /></div></div>
    <div className="tabs detail-tabs" role="tablist" aria-label="Book sections">{['Details', 'Reading', 'Notes', 'Sources'].map(name => <button key={name} role="tab" aria-selected={tab === name} onClick={() => { setTab(name); setError(''); }}>{name}</button>)}</div>
    <ErrorMessage message={error} />
    {tab === 'Details' && <BookCoverPhoto book={book} notify={notify} covers={snapshot.settings.onlineAccess && snapshot.settings.loadCovers} />}
    {tab === 'Details' && <form className="book-form" onSubmit={saveDetails}>
      <div className="form-grid"><label className="full">Title<input required value={title} onChange={e => setTitle(e.target.value)} /></label><label className="full">Author<input value={author} onChange={e => setAuthor(e.target.value)} /></label><label>Page count<input type="number" min="1" max="1000000" value={pages} onChange={e => setPages(e.target.value)} /></label><label>Primary Layer<select value={primary} onChange={e => setPrimary(e.target.value)}><option value="">Unknown / unassigned</option>{LAYERS.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label></div>
      <fieldset><legend>Your formats</legend><div className="choice-row">{(['physical', 'digital'] as BookFormat[]).map(f => <label key={f} className="choice-chip"><input type="checkbox" checked={formats.includes(f)} onChange={e => setFormats(e.target.checked ? [...formats, f] : formats.filter(v => v !== f))} />{f === 'physical' ? 'Physical' : 'Digital'}</label>)}</div></fieldset>
      <label>Reading purpose<input value={purpose} maxLength={1000} onChange={e => setPurpose(e.target.value)} placeholder="Optional" /></label>
      <fieldset><legend>Secondary Layers (optional)</legend><div className="layer-checkboxes">{LAYERS.filter(l => l.id !== primary).map(l => <label key={l.id}><input type="checkbox" checked={secondary.includes(l.id)} onChange={e => setSecondary(e.target.checked ? [...secondary, l.id] : secondary.filter(id => id !== l.id))} /><span><strong>{l.name}</strong><small>{l.purpose}</small></span></label>)}</div></fieldset>
      <div className="form-grid"><label>Classification confidence<select value={layerLabel} onChange={e => setLayerLabel(e.target.value as LayerAssignment['label'])}><option value="user-selected">User selected / confirmed</option><option value="tentative">Tentative</option><option value="needs-review">Needs review</option></select></label><label>Classification rationale<input value={layerEvidence} maxLength={1000} placeholder="What supports this purpose?" onChange={e => setLayerEvidence(e.target.value)} /></label></div>
      {book.layerAssignment && <p className="small-print">{book.layerAssignment.origin} · {book.layerAssignment.label}{book.layerAssignment.evidence ? ` · ${book.layerAssignment.evidence}` : ''}</p>}
      <button className="primary-button" disabled={busy}><Check size={17} /> Save details</button>
      <section className="detail-section"><h3>Tags</h3><div className="tag-cloud">{book.tags.map(tag => <button type="button" key={tag.id} className="tag" aria-label={`Remove tag ${tag.name}`} onClick={() => void run(() => repository.updateBook(book.id, { tagIds: book.tags.filter(t => t.id !== tag.id).map(t => t.id) }))}>{tag.name} ×</button>)}</div><div className="inline-form"><input aria-label="New tag" placeholder="New tag" value={tagName} onChange={e => setTagName(e.target.value)} /><button type="button" className="secondary-button" disabled={!tagName.trim() || busy} onClick={() => void run(async () => { const id = await repository.createTag(tagName); await repository.updateBook(book.id, { tagIds: [...book.tags.map(t => t.id), id] }); setTagName(''); })}><Plus size={16} /> Add tag</button></div>
        <label>Attach an existing tag<select value="" onChange={e => { if (e.target.value) void run(() => repository.updateBook(book.id, { tagIds: [...book.tags.map(t => t.id), e.target.value] })); }}><option value="">Choose a tag</option>{snapshot.tags.filter(t => !t.archived && !book.tags.some(bt => bt.id === t.id)).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        {book.tagSuggestions.length > 0 && <div className="suggestions"><h4>Suggested</h4>{book.tagSuggestions.map(s => <div className="suggestion-row" key={s.id}><span><strong>{s.tag.name}</strong><small>{s.origin} · {s.version || 'provider subject'} · {s.sourceRef || 'Metadata subject'}</small></span><button type="button" className="text-button" onClick={() => void run(() => repository.acceptTag(book.id, s.tagId))}>Accept</button><button type="button" className="text-button muted" onClick={() => void run(() => repository.rejectTag(book.id, s.tagId))}>Reject</button></div>)}</div>}
      </section>
    </form>}
    {tab === 'Reading' && <div className="book-form"><div className="form-grid"><label>Reading status<select aria-label="Reading status" value={book.status} onChange={e => void run(() => repository.setStatus(book.id, e.target.value as ReadingStatus), 'Reading status updated.')}>{Object.entries(STATUS_NAMES).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label><div className="align-end"><button className="secondary-button" onClick={() => void run(() => repository.setStatus(book.id, 'reading', { reread: true }), 'Reread started.')}><RefreshCw size={15} /> Start a reread</button></div></div><SessionForm book={book} onSave={async input => { await repository.logSession(input); notify('Reading logged.'); }} />
      <section className="detail-section"><h3>History</h3>{!sessions.length && !history.length && <p className="muted">No entries.</p>}{sessions.map(session => <SessionRow key={session.id} book={book} session={session} run={run} />)}{history.map(event => <div className="history-event" key={event.id}><Bookmark size={13} /><span>{STATUS_NAMES[event.status]}</span><time>{new Date(event.occurredAt).toLocaleDateString()}</time></div>)}</section></div>}
    {tab === 'Notes' && <form className="book-form" onSubmit={e => { e.preventDefault(); void run(() => repository.updateBook(book.id, { notes, personalRating: rating ? Number(rating) : null }), 'Notes saved.'); }}><label>Notes<textarea rows={10} maxLength={20000} value={notes} onChange={e => setNotes(e.target.value)} placeholder="" /></label><label>Your rating<select value={rating} onChange={e => setRating(e.target.value)}><option value="">Not rated</option>{[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n} / 5</option>)}</select></label><p className="small-print">Notes stay on this device.</p><button className="primary-button" disabled={busy}><Check size={17} /> Save notes</button></form>}
    {tab === 'Sources' && <div className="book-form">
      {book.catalogProvenance.length > 0 && <section className="catalog-provenance"><h3>Unverified catalog sources</h3>{book.catalogProvenance.map((source, index) => <details key={`${source.catalogId}:${source.entryId}`}><summary>Catalog source {index + 1} · unverified</summary><p><strong>Original title:</strong> {source.originalTitle}</p><p><strong>Original author:</strong> {source.originalAuthor?.trim() ? source.originalAuthor : 'Unknown author'}</p><p><strong>Image references:</strong> {source.sourceImages.length ? source.sourceImages.join(', ') : 'None supplied'}</p>{source.notes !== undefined && <div className="catalog-source-note"><strong>Source entry notes (not your reading notes)</strong><p>{source.notes}</p></div>}</details>)}</section>}
      <section><div className="section-inline"><h3>Bibliographic metadata</h3><button className="secondary-button compact" disabled={busy || !snapshot.settings.onlineAccess || !navigator.onLine} onClick={refresh}><RefreshCw size={15} className={busy ? 'spin' : ''} /> Refresh metadata</button></div>{!snapshot.settings.onlineAccess && <p className="muted">Enable online lookup in Settings to refresh.</p>}{book.metadataSnapshot && <p><ExternalLink href={book.metadataSnapshot.candidate.sourceUrl}>Open Library record</ExternalLink><span className="small-print"> · Retrieved {new Date(book.metadataSnapshot.candidate.fetchedAt).toLocaleDateString()}</span></p>}
        {lookup.length > 0 && <div className="search-results"><p>Choose the matching work to compare its metadata:</p>{lookup.map(c => <button key={c.workId} className="search-result" onClick={() => void run(() => preview(c))}><span><strong>{c.title}</strong><span>{c.authors.join(', ')}</span></span><ArrowUpRight size={17} /></button>)}</div>}
        {diff && <div className="metadata-diff"><h4>Review provider changes</h4>{!diff.length ? <p>No bibliographic changes found. Applying still updates source freshness.</p> : diff.map(d => <div key={d.field}><strong>{d.field}{d.overridden && <span className="tag">Your correction stays</span>}</strong><p><span className="muted">Before: </span>{displayValue(d.previous)}</p><p><span className="muted">Provider: </span>{displayValue(d.incoming)}</p></div>)}<button className="primary-button" disabled={busy} onClick={() => void run(async () => { if (metadata) await repository.applyMetadataRefresh(book.id, metadata); setDiff(undefined); }, 'Metadata refreshed. Personal corrections preserved.')}>Apply provider refresh</button></div>}
        {book.overrides.length > 0 && <div className="detail-section"><h4>Your protected corrections</h4>{book.overrides.map(o => <div className="suggestion-row" key={o.id}><span>{o.field}: {displayValue(o.value)}</span><button className="text-button" onClick={() => { if (confirm(`Use the saved provider value for ${o.field} instead of your correction?`)) void run(() => repository.resetFieldOverride(book.id, o.field), 'Provider value restored.'); }}>Use provider value again</button></div>)}</div>}
      </section>
      <section className="detail-section"><h3>Reader rating</h3>{book.readerRating ? <div className="rating-card"><strong>{book.readerRating.average.toFixed(1)}<small> / 5</small></strong><span>Open Library reader rating<br /><small>{book.readerRating.count.toLocaleString()} ratings · retrieved {new Date(book.readerRating.fetchedAt).toLocaleDateString()}</small></span></div> : <p className="muted">None available.</p>}</section>
      <section className="detail-section"><h3>Reviews</h3>{(['professional', 'reader'] as const).map(kind => <div className="review-group" key={kind}><h4>{kind === 'professional' ? 'Professional criticism' : 'Reader reviews'}</h4>{book.reviewLinks.filter(l => l.kind === kind).map(l => <div className="suggestion-row" key={l.id}><span><ExternalLink href={l.url}>{l.title}</ExternalLink><small>{l.source} · Verified by you · {new Date(l.verifiedAt).toLocaleDateString()}</small></span><button className="icon-button" aria-label={`Delete review link ${l.title}`} onClick={() => { if (confirm('Remove this saved review link?')) void run(() => repository.deleteReviewLink(l.id)); }}><Trash2 size={15} /></button></div>)}{!book.reviewLinks.some(l => l.kind === kind) && <p className="muted">No {kind} reviews saved.</p>}</div>)}<div className="external-actions"><ExternalLink href={`https://www.goodreads.com/search?q=${encodeURIComponent(book.title + ' ' + book.authors.join(' '))}`}>Search Goodreads</ExternalLink><ExternalLink href={`https://www.kirkusreviews.com/search/?q=${encodeURIComponent(book.title)}`}>Find a Kirkus review</ExternalLink></div></section>
      <form className="detail-section book-form" onSubmit={e => { e.preventDefault(); void run(async () => { await repository.saveReviewLink({ workId: book.id, ...review }); setReview({ title: '', source: '', url: '', kind: 'professional', verified: false }); }, 'Verified review link saved.'); }}><h4>Add a review link</h4><div className="form-grid"><label>Review title<input required value={review.title} onChange={e => setReview({ ...review, title: e.target.value })} /></label><label>Publication / source<input required value={review.source} onChange={e => setReview({ ...review, source: e.target.value })} /></label><label className="full">Review URL<input required type="url" placeholder="https://…" value={review.url} onChange={e => setReview({ ...review, url: e.target.value })} /></label><label>Review kind<select value={review.kind} onChange={e => setReview({ ...review, kind: e.target.value as typeof review.kind })}><option value="professional">Professional</option><option value="reader">Reader</option></select></label></div><label className="inline-check"><input required type="checkbox" checked={review.verified} onChange={e => setReview({ ...review, verified: e.target.checked })} />I checked that this link points to a real review of this book.</label><button className="secondary-button" disabled={busy}><Plus size={16} /> Save review link</button></form>
    </div>}
  </Modal>;
}
function displayValue(value: unknown) { return Array.isArray(value) ? value.join(', ') : value === undefined || value === null ? 'Unknown' : String(value); }

export function SessionForm({ book, onSave, session, onCancel }: { book: Book; onSave: (input: { workId: string; editionId: string; pages?: number; minutes?: number; page?: number; percent?: number; occurredAt: string }) => Promise<void>; session?: ReadingSession; onCancel?: () => void }) {
  const [pages, setPages] = useState(session?.pages?.toString() ?? '');
  const [minutes, setMinutes] = useState(session?.minutes?.toString() ?? '');
  const [page, setPage] = useState(session?.page?.toString() ?? '');
  const [percent, setPercent] = useState(session?.percent?.toString() ?? '');
  const [date, setDate] = useState(session?.occurredAt.slice(0, 10) ?? today());
  const [edition, setEdition] = useState(session?.editionId ?? book.editionId);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <form className="session-form" onSubmit={async e => { e.preventDefault(); setBusy(true); setError(''); try { await onSave({ workId: book.id, editionId: edition, pages: pages ? Number(pages) : undefined, minutes: minutes ? Number(minutes) : undefined, page: page ? Number(page) : undefined, percent: percent ? Number(percent) : undefined, occurredAt: `${date}T12:00:00.000Z` }); if (!session) { setPages(''); setMinutes(''); } } catch (err) { setError(err instanceof Error ? err.message : 'Could not log reading.'); } finally { setBusy(false); } }}>
    <h3>{session ? 'Edit entry' : 'Log reading'}</h3><div className="form-grid"><label>Pages read this session<input type="number" min="0" max="1000000" value={pages} onChange={e => setPages(e.target.value)} /></label><label>Minutes read<input type="number" min="0" max="1000000" value={minutes} onChange={e => setMinutes(e.target.value)} /></label><label>Current page<input type="number" min="0" max={book.pageCount ?? 1000000} value={page} onChange={e => setPage(e.target.value)} /></label><label>Digital progress (%)<input type="number" min="0" max="100" step="0.1" value={percent} onChange={e => setPercent(e.target.value)} /></label><label>Reading date<input required type="date" value={date} onChange={e => setDate(e.target.value)} /></label><label>Edition read<select value={edition} onChange={e => setEdition(e.target.value)}>{book.editions.map(ed => <option key={ed.id} value={ed.id}>{ed.metadata.publisher || ed.metadata.title} · {ed.metadata.language || 'Language unknown'}{ed.metadata.pageCount ? ` · ${ed.metadata.pageCount}p` : ''}</option>)}</select></label></div><p className="small-print">Pages and minutes are for this session only.</p><ErrorMessage message={error} /><div className="inline-actions">{onCancel && <button type="button" className="text-button" onClick={onCancel}>Cancel</button>}<button className="primary-button" disabled={busy}><Plus size={16} />{session ? 'Save correction' : 'Log reading'}</button></div>
  </form>;
}
function SessionRow({ book, session, run }: { book: Book; session: ReadingSession; run: (action: () => Promise<unknown>, message?: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  return <div className="session-entry">{editing ? <SessionForm book={book} session={session} onCancel={() => setEditing(false)} onSave={async input => { await repository.updateSession(session.id, input); setEditing(false); }} /> : <div className="suggestion-row"><span><strong>{session.pages} pages · {session.minutes} minutes{session.percent !== undefined ? ` · ${session.percent}%` : ''}{session.page !== undefined ? ` · page ${session.page}` : ''}</strong><small>{new Date(session.occurredAt).toLocaleDateString()} · edition {session.editionId === book.editionId ? 'current' : 'other'}</small></span><button className="text-button" onClick={() => setEditing(true)}>Correct</button><button className="icon-button" aria-label="Delete reading session" onClick={() => { if (confirm('Delete this reading session? Your goals will be recalculated.')) void run(() => repository.deleteSession(session.id)); }}><Trash2 size={15} /></button></div>}</div>;
}
