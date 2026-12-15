import { useState } from 'react';
import { motion } from 'motion/react';
import { Plus, Search, LayoutGrid, List, ArrowRight, SlidersHorizontal } from 'lucide-react';
import type { Book, BookFormat, LayerId, LibrarySnapshot, ReadingStatus } from '../domain/types';
import { LAYERS } from '../domain/layers';
import { BookCover, FORMAT_NAMES, FORMAT_ORDER, Progress, STATUS_NAMES } from './ui';

export default function Library({ snapshot, onAdd, onSelect, onView, coverReviewCount = 0, onReviewCovers }: { snapshot: LibrarySnapshot; onAdd: () => void; onSelect: (id: string) => void; onView: (view: 'shelf' | 'list') => void; coverReviewCount?: number; onReviewCovers?: () => void }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [layer, setLayer] = useState('');
  const [format, setFormat] = useState('');
  const [tag, setTag] = useState('');
  const [sort, setSort] = useState('recent');
  const [filters, setFilters] = useState(false);
  const { books, settings } = snapshot;
  const filtered = books.filter(book => (!query || `${book.title} ${book.authors.join(' ')} ${book.isbn ?? ''} ${book.tags.map(t => t.name).join(' ')}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())) && (!status || book.status === status) && (!format || book.formats.includes(format as BookFormat)) && (!layer || book.primaryLayer === layer || book.secondaryLayers.includes(layer as LayerId)) && (!tag || book.tags.some(t => t.id === tag)))
    .sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title) : sort === 'author' ? (a.authors[0] ?? '').localeCompare(b.authors[0] ?? '') : b.createdAt.localeCompare(a.createdAt));
  const reading = books.filter(b => b.status === 'reading');
  const covers = settings.onlineAccess && settings.loadCovers;
  return <>
    {/* Page title, one-line counts, and the main action. */}
    <div className="page-heading"><div><h1>Library</h1><p className="library-summary">{books.length} books · {reading.length} reading · {books.filter(b => b.status === 'finished').length} finished</p></div><button className="primary-button" onClick={onAdd}><Plus size={16} /> Add a book</button></div>
    {/* A single quiet line when covers wait for review. */}
    {coverReviewCount > 0 && <button className="cover-review-banner" onClick={onReviewCovers}>{coverReviewCount} {coverReviewCount === 1 ? 'cover' : 'covers'} to review <ArrowRight size={14} /></button>}
    {/* Search, status filter, extra filters, and view switch in one row. */}
    <div className="collection-tools"><div className="search-input"><Search size={16} /><input aria-label="Search your library" placeholder="Search" value={query} onChange={e => setQuery(e.target.value)} /></div><select aria-label="Filter by reading status" value={status} onChange={e => setStatus(e.target.value)}><option value="">All books</option>{Object.entries(STATUS_NAMES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select><button className={`secondary-button compact ${filters ? 'active' : ''}`} aria-expanded={filters} onClick={() => setFilters(!filters)}><SlidersHorizontal size={15} /> Filters</button><div className="view-switch" aria-label="Library view"><button aria-label="Shelf view" aria-pressed={settings.view === 'shelf'} onClick={() => onView('shelf')}><LayoutGrid size={16} /></button><button aria-label="List view" aria-pressed={settings.view === 'list'} onClick={() => onView('list')}><List size={16} /></button></div></div>
    {filters && <div className="filter-row"><label>Layer<select value={layer} onChange={e => setLayer(e.target.value)}><option value="">All Layers</option>{LAYERS.map(l => <option value={l.id} key={l.id}>{l.name}</option>)}</select></label><label>Format<select value={format} onChange={e => setFormat(e.target.value)}><option value="">All formats</option>{FORMAT_ORDER.map(f => <option key={f} value={f}>{FORMAT_NAMES[f]}</option>)}</select></label><label>Tag<select value={tag} onChange={e => setTag(e.target.value)}><option value="">All tags</option>{snapshot.tags.filter(t => !t.archived).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label><label>Sort<select value={sort} onChange={e => setSort(e.target.value)}><option value="recent">Recently added</option><option value="title">Title A–Z</option><option value="author">Author A–Z</option></select></label></div>}
    {/* Empty library: one sentence and one button. */}
    {!books.length ? <div className="empty-state"><p>No books yet.</p><button className="secondary-button" onClick={onAdd} aria-label="Add your first book"><Plus size={16} /> Add a book</button></div>
      : !filtered.length ? <p className="list-empty">No matches.</p>
      : settings.view === 'shelf' ? <div className="bookshelf">{filtered.map((book, i) => <BookTile key={book.id} book={book} covers={covers} index={i} onSelect={onSelect} />)}</div>
      : <div className="list-collection">{filtered.map(book => <button className="book-list-row" key={book.id} onClick={() => onSelect(book.id)}><BookCover book={book} covers={covers} small /><span className="list-book-name"><strong>{book.title}</strong><span>{book.authors.join(', ') || 'Unknown author'}</span></span><span className="list-book-format">{book.formats.join(' + ') || 'Wishlist'}</span><span className={`status-pill ${book.status}`}>{STATUS_NAMES[book.status]}</span></button>)}</div>}
  </>;
}
function BookTile({ book, covers, index, onSelect }: { book: Book; covers: boolean; index: number; onSelect: (id: string) => void }) {
  return <motion.button className="book-tile" onClick={() => onSelect(book.id)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: Math.min(index * 0.02, 0.2) }} aria-label={`Open ${book.title}`}>
    <BookCover book={book} covers={covers} /><div className="book-tile-info"><strong>{book.title}</strong><span>{book.authors.join(', ') || 'Unknown author'}</span>{(book.status === 'reading' || book.status === 'paused') && <Progress book={book} />}</div>
  </motion.button>;
}
