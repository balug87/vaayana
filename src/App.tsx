import { useCallback, useEffect, useRef, useState, Component, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { MotionConfig, motion } from 'motion/react';
import { BookOpen, LibraryBig, Compass, Layers3, Settings2, Images, Menu, X } from 'lucide-react';
import { getSnapshot, saveSettings, initializeLibrary } from './data/repository';
import { setNetworkPreferences } from './services';
import Library from './components/Library';
import Reading from './components/Reading';
import Discover from './components/Discover';
import Layers from './components/Layers';
import Settings from './components/Settings';
import AddBook from './components/AddBook';
import BookDetail from './components/BookDetail';
import { Toast } from './components/ui';
import { useOffline } from './hooks/useOffline';
import { useCoverAutomation } from './hooks/useCoverQueue';
import { useCoverReviews } from './hooks/useCoverReviews';
import CoverReview from './components/CoverReview';

const NAV = [
  { id: 'library', name: 'Library', icon: LibraryBig },
  { id: 'covers', name: 'Covers', icon: Images },
  { id: 'reading', name: 'Reading', icon: BookOpen },
  { id: 'discover', name: 'Discover', icon: Compass },
  { id: 'layers', name: 'Layers', icon: Layers3 },
  { id: 'settings', name: 'Settings', icon: Settings2 },
] as const;
type Page = typeof NAV[number]['id'];
const currentPage = (): Page => NAV.find(n => n.id === location.hash.slice(1))?.id ?? 'library';
export default function App() { return <AppErrorBoundary><Startup /></AppErrorBoundary>; }
function Startup() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let mounted = true;
    void initializeLibrary().then(() => { if (mounted) setReady(true); }).catch(reason => { if (mounted) setError(reason instanceof Error ? reason.message : 'Local storage initialization failed.'); });
    return () => { mounted = false; };
  }, []);
  if (error) throw new Error(error);
  return ready ? <ReadingRoom /> : <Loading />;
}
function ReadingRoom() {
  const snapshot = useLiveQuery(() => getSnapshot(), []);
  const [page, setPage] = useState<Page>(currentPage);
  const [mobileNav, setMobileNav] = useState(false);
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [toast, setToast] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const offline = useOffline();
  const coverReviews = useCoverReviews();
  const coverReviewCount = coverReviews.entries.filter(entry => entry.decision === 'pending').length;
  const notify = useCallback((text: string) => { clearTimeout(timer.current); setToast(text); timer.current = setTimeout(() => setToast(''), 6500); }, []);
  useEffect(() => { const listener = () => setPage(currentPage()); window.addEventListener('hashchange', listener); return () => window.removeEventListener('hashchange', listener); }, []);
  useCoverAutomation(snapshot?.settings);
  useEffect(() => () => clearTimeout(timer.current), []);
  function navigate(next: Page) { location.hash = next; setPage(next); setMobileNav(false); document.getElementById('main-content')?.focus(); }
  if (!snapshot) return <Loading />;
  const settings = snapshot.settings;
  const book = snapshot.books.find(b => b.id === selected);
  const reduce = settings.reducedMotion;
  return <MotionConfig reducedMotion={reduce ? 'always' : 'user'}>
    <div className="app-shell" data-reduced-motion={reduce ? 'true' : undefined}>
      <a className="skip-link" href="#main-content" onClick={e => { e.preventDefault(); document.getElementById('main-content')?.focus(); }}>Skip to content</a>
      {mobileNav && <button className="nav-scrim" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
      <aside className={`sidebar ${mobileNav ? 'is-open' : ''}`}>
        <a className="brand" href="#library" aria-label="Vaayana home" onClick={() => navigate('library')}><span className="brand-word">vaayana</span></a>
        <button className="icon-button mobile-nav-close" aria-label="Close navigation" onClick={() => setMobileNav(false)}><X size={20} /></button>
        <nav aria-label="Main navigation">{NAV.map(({ id, name, icon: Icon }) => <button key={id} aria-current={page === id ? 'page' : undefined} className={`nav-item ${page === id ? 'active' : ''}`} onClick={() => navigate(id)}><Icon size={16} strokeWidth={1.75} /><span>{name}</span>{id === 'library' && <small>{snapshot.books.length}</small>}{id === 'covers' && coverReviewCount > 0 && <small>{coverReviewCount}</small>}</button>)}</nav>
      </aside>
      <div className="main-area"><header className="topbar"><button className="icon-button mobile-menu" onClick={() => setMobileNav(true)} aria-label="Open navigation" aria-expanded={mobileNav}><Menu size={20} /></button><span className="brand-word mobile-brand">vaayana</span>{!offline.online && <span className="connection-state is-offline">Offline</span>}</header>
        <main id="main-content" tabIndex={-1} className="main-content">
          {!settings.onboardingComplete && page === 'library' && <div className="onboarding-notice"><p>Your library is stored in this browser. Export a backup in Settings.</p><button className="text-button" onClick={() => void saveSettings({ onboardingComplete: true }).catch(e => notify(e.message))}>Dismiss</button></div>}
          <motion.div className="page-content" key={page} initial={{ opacity: 0, y: reduce ? 0 : 5 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}>
            {page === 'library' && <Library snapshot={snapshot} onAdd={() => setAdding(true)} onSelect={setSelected} onView={view => void saveSettings({ view }).catch(e => notify(e.message))} coverReviewCount={coverReviewCount} onReviewCovers={() => navigate('covers')} />}
            {page === 'covers' && <CoverReview reviews={coverReviews} settings={settings} notify={notify} onSelectBook={setSelected} />}
            {page === 'reading' && <Reading snapshot={snapshot} onSelect={setSelected} onAdd={() => setAdding(true)} notify={notify} />}
            {page === 'discover' && <Discover snapshot={snapshot} notify={notify} onSettings={() => navigate('settings')} />}
            {page === 'layers' && <Layers snapshot={snapshot} onSelect={setSelected} />}
            {page === 'settings' && <Settings snapshot={snapshot} offline={offline} notify={notify} onSelectBook={setSelected} onReviewCovers={() => navigate('covers')} />}
          </motion.div>
        </main>
      </div>
      {adding && <AddBook books={snapshot.books} settings={settings} onClose={() => setAdding(false)} onSaved={id => { setAdding(false); setSelected(id); notify('Book saved.'); }} onOnline={async () => { setNetworkPreferences({ onlineLookup: true, covers: settings.loadCovers, autoFetchCovers: settings.autoFetchCovers }); await saveSettings({ onlineAccess: true }); }} />}
      {book && !adding && <BookDetail key={book.id} book={book} snapshot={snapshot} onClose={() => setSelected(undefined)} notify={notify} />}
      <Toast message={toast} />
    </div>
  </MotionConfig>;
}
function Loading() { return <div className="loading-room"><span className="brand-word">vaayana</span><p>Loading…</p></div>; }
class AppErrorBoundary extends Component<{ children: ReactNode }, { error?: string }> {
  state: { error?: string } = {};
  static getDerivedStateFromError(error: Error) { return { error: error.message }; }
  render() {
    return this.state.error ? <main className="recovery-page"><BookOpen size={30} /><h1>Could not open local storage</h1><p>No data has been deleted.</p><p className="error-message" role="alert">{this.state.error}</p><p>Check browser storage permissions or leave private browsing, then try again.</p><button className="primary-button" onClick={() => location.reload()}>Try again</button></main> : this.props.children;
  }
}
