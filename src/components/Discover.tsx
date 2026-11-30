import { useState } from 'react';
import { ArrowUpRight, Compass, Sparkles, Plus, X, LoaderCircle } from 'lucide-react';
import type { LibrarySnapshot } from '../domain/types';
import { addBook, saveSettings, saveRecommendationFeedback } from '../data/repository';
import { discover, rerankSemantically, type Recommendation, type DiscoveryResult } from '../services';
import { useSemantic } from '../hooks/useSemantic';
import { BookCover, EmptyState, ErrorMessage, ExternalLink } from './ui';
import { buildRecommendationProfile } from '../ui/recommendationProfile';

export default function Discover({ snapshot, notify, onSettings }: { snapshot: LibrarySnapshot; notify: (message: string) => void; onSettings: () => void }) {
  const [interestText, setInterestText] = useState(snapshot.settings.interests.join(', '));
  const [lane, setLane] = useState<'deepen' | 'expand'>('deepen');
  const [results, setResults] = useState<Partial<Record<'deepen' | 'expand', DiscoveryResult>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [language, setLanguage] = useState('');
  const [hidden, setHidden] = useState<string[]>([]);
  const [excludedSuggestions, setExcludedSuggestions] = useState<string[]>([]);
  const semantic = useSemantic();
  const feedback = snapshot.recommendationFeedback ?? [];
  const interests = interestText.split(',').map(s => s.trim()).filter(Boolean);
  const profile = buildRecommendationProfile(snapshot, interests, excludedSuggestions);
  async function find() {
    setBusy(true); setError('');
    try {
      await saveSettings({ interests });
      const request = { interests: profile.interests, excludedWorkIds: [...snapshot.books.map(b => b.workKey).filter((id): id is string => Boolean(id)), ...feedback.filter(f => f.action === 'dismiss').map(f => f.workKey)], excludedIsbns: snapshot.books.map(b => b.isbn).filter((id): id is string => Boolean(id)), dislikedTopics: profile.dislikedTopics, language: language || undefined, limit: 12 };
      const [deepen, expand] = await Promise.all([discover({ ...request, lane: 'deepen' }), discover({ ...request, lane: 'expand' })]);
      setResults({ deepen, expand }); setHidden([]);
    } catch (e) { setError(e instanceof Error ? e.message : 'Discovery is unavailable. Your library is unaffected.'); }
    finally { setBusy(false); }
  }
  async function save(item: Recommendation) {
    try { await addBook({ title: item.book.title, authors: item.book.authors, candidate: item.book, status: 'wishlist', formats: [] }); notify('Saved to your wishlist.'); setHidden(h => [...h, item.book.workId]); } catch (e) { setError(e instanceof Error ? e.message : 'Could not save this book.'); }
  }
  async function dismiss(item: Recommendation, action: 'dismiss' | 'less-like-this') {
    try { await saveRecommendationFeedback(item.book.workId, action, item.matchedTopics); setHidden(h => [...h, item.book.workId]); notify(action === 'dismiss' ? 'Book dismissed. Saved in your local preferences.' : 'Preference saved. Future results will use this feedback.'); } catch (e) { setError(e instanceof Error ? e.message : 'Could not save feedback.'); }
  }
  const result = results[lane];
  const visible = result?.items.filter(i => !hidden.includes(i.book.workId) && !snapshot.books.some(b => b.workKey === i.book.workId) && !feedback.some(f => f.action === 'dismiss' && f.workKey === i.book.workId)) ?? [];
  return <>
    <div className="page-heading"><div><h1>Discover</h1></div><span className="mode-badge">{semantic.mode === 'semantic-ready' ? 'Semantic ready' : semantic.mode === 'downloading' ? 'Downloading' : semantic.mode === 'basic-fallback' ? 'Basic fallback' : 'Rule-based'}</span></div>
    <div className="interest-panel panel"><label>Interests<input value={interestText} placeholder="Psychology, design, history…" onChange={e => setInterestText(e.target.value)} /></label><div className="interest-chips">{['Psychology', 'History', 'Design', 'Science', 'Fiction', 'Finance'].map(topic => <button key={topic} className="tag" onClick={() => setInterestText([...new Set([...interests, topic])].join(', '))}>+ {topic}</button>)}</div>
      {snapshot.settings.useLibraryInterests && <div className="history-topics"><h4>From your reading</h4>{profile.suggested.map(s => <label className="inline-check" key={s.topic}><input type="checkbox" checked={!excludedSuggestions.includes(s.topic)} onChange={e => setExcludedSuggestions(e.target.checked ? excludedSuggestions.filter(t => t !== s.topic) : [...excludedSuggestions, s.topic])} /><span><strong>{s.topic}</strong><small>{s.evidence}</small></span></label>)}{!profile.suggested.length && <p className="small-print">None yet.</p>}</div>}
      <p className="small-print">Searching: {profile.interests.join(' · ') || 'none'}. Topics are sent to Open Library; notes are not.</p>
      <div className="interest-controls"><label>Book language<select value={language} onChange={e => setLanguage(e.target.value)}><option value="">Any language</option><option value="en">English</option><option value="ml">Malayalam</option><option value="hi">Hindi</option><option value="fr">French</option><option value="de">German</option><option value="es">Spanish</option></select></label><button className="primary-button" disabled={busy || !profile.interests.length} onClick={() => void find()}>{busy ? <LoaderCircle size={17} className="spin" /> : <Compass size={17} />} {busy ? 'Searching…' : 'Find books'}</button></div>{!snapshot.settings.onlineAccess && <p className="small-print">Online lookup is off. <button className="text-button" onClick={onSettings}>Turn it on in Settings</button>.</p>}</div>
    <div className="discovery-tabs" role="tablist" aria-label="Recommendation lane"><button className={lane === 'deepen' ? 'selected' : ''} role="tab" aria-selected={lane === 'deepen'} onClick={() => setLane('deepen')}><span><strong>Deepen</strong></span></button><button className={lane === 'expand' ? 'selected' : ''} role="tab" aria-selected={lane === 'expand'} onClick={() => setLane('expand')}><span><strong>Expand</strong></span></button></div>
    <ErrorMessage message={error} />
    {result && <div className="discovery-status"><span>{visible.length} results{result.status === 'offline' ? ' · offline' : result.status === 'partial' ? ' · partial' : ''}</span>{semantic.mode === 'semantic-ready' && visible.length > 0 && <button className="text-button" disabled={busy} onClick={async () => { setBusy(true); try { const ranked = await rerankSemantically(visible, profile.interests); setResults(old => ({ ...old, [lane]: { ...result, items: ranked } })); notify('Ranked locally with the semantic model.'); } catch (e) { setError(e instanceof Error ? e.message : 'Using basic matching.'); } finally { setBusy(false); } }}><Sparkles size={14} /> Use semantic matching</button>}</div>}
    {result?.errors.length ? <details className="provider-errors"><summary>Provider status ({result.errors.length})</summary>{result.errors.map((e, i) => <p key={i}>{e}</p>)}</details> : null}
    {visible.length ? <div className="recommendation-grid">{visible.map(item => <article className="recommendation-card" key={item.book.workId}><div className="recommendation-cover"><BookCover book={item.book} covers={snapshot.settings.onlineAccess && snapshot.settings.loadCovers} /><button className="icon-button dismiss-book" aria-label={`Dismiss ${item.book.title}`} onClick={() => void dismiss(item, 'dismiss')}><X size={16} /></button></div><div className="recommendation-info"><h3>{item.book.title}</h3><p className="muted">{item.book.authors.join(', ') || 'Unknown author'}</p>{item.bridge && <p className="bridge-label">{item.bridge.from} <ArrowUpRight size={13} /> {item.bridge.to}</p>}<p className="recommendation-reason">{item.reason}</p><div className="recommendation-actions"><button className="secondary-button compact" onClick={() => void save(item)}><Plus size={15} /> Wishlist</button><ExternalLink href={item.book.sourceUrl}>Source</ExternalLink></div><button className="text-button small-print" onClick={() => void dismiss(item, 'less-like-this')}>Less like this</button></div></article>)}</div> : <EmptyState title={busy ? 'Searching…' : result ? 'No results' : 'Add an interest to start'}>{result && !busy ? 'Try another topic or language.' : ''}</EmptyState>}
  </>;
}
