import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { Goal, LibrarySnapshot } from '../domain/types';
import { saveGoal, deleteGoal } from '../data/repository';
import { BookCover, EmptyState, ErrorMessage, Progress } from './ui';
import { today } from './BookDetail';

export default function Reading({ snapshot, onSelect, onAdd, notify }: { snapshot: LibrarySnapshot; onSelect: (id: string) => void; onAdd: () => void; notify: (text: string) => void }) {
  const reading = snapshot.books.filter(b => ['reading', 'paused'].includes(b.status));
  const [goalForm, setGoalForm] = useState(false);
  const [goalId, setGoalId] = useState<string>();
  const [metric, setMetric] = useState<Goal['metric']>('books');
  const [target, setTarget] = useState('12');
  const [start, setStart] = useState(`${new Date().getFullYear()}-01-01`);
  const [end, setEnd] = useState(`${new Date().getFullYear()}-12-31`);
  const [error, setError] = useState('');
  return <>
    <div className="page-heading"><div><h1>Reading</h1></div></div>
    <div className="reading-stats"><div><strong>{snapshot.readingCycles.filter(c => c.status === 'finished').length}</strong><span>finished</span></div><div><strong>{snapshot.sessions.reduce((n, s) => n + s.minutes, 0)}</strong><span>minutes</span></div><div><strong>{snapshot.sessions.reduce((n, s) => n + s.pages, 0)}</strong><span>pages</span></div></div>
    <div className="section-inline section-title"><h2>Current</h2></div>
    {reading.length ? <div className="currently-reading">{reading.map(b => <button key={b.id} className="currently-card" onClick={() => onSelect(b.id)}><BookCover book={b} covers={snapshot.settings.onlineAccess && snapshot.settings.loadCovers} /><span><small className="eyebrow">{b.status === 'paused' ? 'Paused' : 'Reading'}</small><strong>{b.title}</strong><span className="muted">{b.authors.join(', ')}</span><Progress book={b} /></span></button>)}</div> : <EmptyState title="Nothing in progress" action={<button className="secondary-button" onClick={onAdd}><Plus size={16} /> Add a book</button>}>Set a book to Reading to see it here.</EmptyState>}
    <div className="section-inline section-title"><h2>Goals</h2><button className="secondary-button" onClick={() => { setGoalId(undefined); setGoalForm(!goalForm); }}><Plus size={16} /> Set a goal</button></div>
    {goalForm && <form className="panel book-form" onSubmit={async e => { e.preventDefault(); setError(''); try { await saveGoal({ id: goalId, metric, target: Number(target), startDate: start, endDate: end }); setGoalForm(false); notify('Goal saved.'); } catch (err) { setError(err instanceof Error ? err.message : 'Could not save goal.'); } }}><h3>{goalId ? 'Edit goal' : 'New goal'}</h3><div className="form-grid"><label>Goal unit<select value={metric} onChange={e => setMetric(e.target.value as Goal['metric'])}><option value="books">Books finished</option><option value="pages">Pages read</option><option value="minutes">Minutes read</option></select></label><label>Goal target<input required type="number" min="1" max="1000000" value={target} onChange={e => setTarget(e.target.value)} /></label><label>Start date<input required type="date" value={start} onChange={e => setStart(e.target.value)} /></label><label>End date<input required type="date" min={start} value={end} onChange={e => setEnd(e.target.value)} /></label></div><ErrorMessage message={error} /><div className="inline-actions"><button type="button" className="text-button" onClick={() => setGoalForm(false)}>Cancel</button><button className="primary-button">Save goal</button></div></form>}
    <div className="goal-grid">{snapshot.goals.map(goal => <article className="goal-card" key={goal.id}><div className="section-inline"><span className="eyebrow">Goal</span><button className="icon-button" aria-label="Delete goal" onClick={async () => { if (confirm('Remove this goal? Your reading history will stay.')) { try { await deleteGoal(goal.id); } catch (e) { notify(e instanceof Error ? e.message : 'Could not delete goal.'); } } }}><Trash2 size={15} /></button></div><p className="goal-number">{goal.progress}<span> / {goal.target}</span></p><h3>{goal.metric === 'books' ? 'books finished' : `${goal.metric} read`}</h3><div className="progress-track"><span style={{ width: `${Math.min(100, goal.progress / goal.target * 100)}%` }} /></div><p className="small-print">{goal.startDate} to {goal.endDate}{goal.endDate < today() ? ' · ended' : ''}</p><button className="text-button" onClick={() => { setGoalId(goal.id); setMetric(goal.metric); setTarget(String(goal.target)); setStart(goal.startDate); setEnd(goal.endDate); setGoalForm(true); }}>Edit</button></article>)}</div>
    {!snapshot.goals.length && !goalForm && <p className="quiet-note">No goals.</p>}
    <details className="counting-rules"><summary>How progress is counted</summary><p>Books count once per explicitly completed reading cycle, including intentional rereads. Pages and minutes sum the amounts you log within each goal's dates. Finishing a book adds no extra pages. Percentage marks your place and is never converted to pages. Corrections update your totals. Date-only logs use the date you selected.</p></details>
  </>;
}
