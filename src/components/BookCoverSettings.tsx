import { useState } from 'react';
import type { Settings } from '../domain/types';
import { saveSettings } from '../data/repository';
import { coverQueue, useCoverQueue } from '../hooks/useCoverQueue';
import { setNetworkPreferences } from '../services/network';
import { getGoogleBooksKey, setGoogleBooksKey } from '../services/google-books';
import { ErrorMessage } from './ui';

export function BookCoverSettings({ settings, notify, onSelectBook, onReviewCovers }: {
  settings: Settings; notify: (message: string) => void; onSelectBook?: (id: string) => void; onReviewCovers?: () => void;
}) {
  const state = useCoverQueue();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [shown, setShown] = useState(20);
  const permitted = settings.autoFetchCovers === true && settings.onlineAccess && settings.loadCovers;
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch { setError('Cover fetching could not start. Check local storage and try again. Your saved covers are unchanged.'); }
    finally { setBusy(false); }
  }
  async function consent(enabled: boolean) {
    if (!enabled) setNetworkPreferences({ onlineLookup: settings.onlineAccess, covers: false, autoFetchCovers: false });
    await saveSettings(enabled ? { autoFetchCovers: true, onlineAccess: true, loadCovers: true } : { autoFetchCovers: false, loadCovers: false });
    setNetworkPreferences({ onlineLookup: enabled || settings.onlineAccess, covers: enabled, autoFetchCovers: enabled });
    if (enabled) await coverQueue.resume();
    notify(enabled ? 'Automatic cover fetching is on. Matching runs gradually while Vaayana is open; your diary and photos stay private.' : 'Automatic cover fetching and online cover images are off. Local photos remain available.');
  }
  return <section className="settings-card" id="book-covers">
    <div className="settings-title"><div><h2>Book covers</h2></div></div>
    <label className="setting-toggle"><span><strong>Automatically fetch book covers</strong><small>Also turns on online lookup and cover images. Sends titles, authors or ISBNs to Open Library.</small></span><span className="toggle-control"><input aria-label="Automatically fetch book covers" type="checkbox" disabled={busy} checked={settings.autoFetchCovers === true} onChange={event => void run(() => consent(event.target.checked))} /><span aria-hidden="true" /></span></label>
    <GoogleBooksSetting notify={notify} afterChange={permitted && online ? () => coverQueue.resume('all') : undefined} />
    <ErrorMessage message={error || state.error} />
    <p className="small-print">Only exact matches are saved. Your photos are never replaced. Keep the app open while it runs.</p>
    <div className="cover-fetch-status" role="status" aria-live="polite" aria-label="Cover fetching status">
      <strong>{!permitted ? 'Automatic lookup is off or paused by your online settings.' : state.error ? 'Cover fetching stopped. Check available storage, then choose Fetch missing covers to retry.' : !online ? 'Offline. Cover fetching will continue when you reconnect.' : state.mode === 'paused' ? 'Cover fetching is cancelled. Resume when you are ready.' : state.mode === 'working' ? state.activeTitle ? `Finding a cover for ${state.activeTitle}…` : 'Checking missing covers…' : 'Cover checks are up to date.'}</strong>
      <p>{state.found} found · {state.alreadyCovered} already covered · {state.noMatch} unmatched · {state.failed} failed · {state.cancelled} cancelled · {state.remaining} remaining</p>
      {state.total > 0 && <progress aria-label="Cover lookup progress" max={state.total} value={state.total - state.remaining} />}
    </div>
    <div className="inline-actions cover-actions">
      {onReviewCovers && <button className="secondary-button" onClick={onReviewCovers}>Review cover options</button>}
      <button className="secondary-button" disabled={busy || !permitted || !online} onClick={() => void run(() => coverQueue.resume('all'))}>Fetch missing covers</button>
      {state.mode === 'paused' ? <button className="secondary-button" disabled={busy || !permitted || !online} onClick={() => void run(() => coverQueue.resume())}>Resume cover fetching</button> : <button className="text-button" disabled={busy || !permitted} onClick={() => void run(() => coverQueue.cancel())}>Cancel cover fetching</button>}
      {(state.issues.length > 0 || state.error) && <button className="text-button" disabled={busy || !permitted || !online} onClick={() => void run(() => coverQueue.resume('all'))}>Retry unmatched and failed</button>}
    </div>
    {state.issues.length > 0 && <details className="cover-issues"><summary>Covers needing attention ({state.issues.length})</summary><p className="small-print">Use Review cover options to pick one, or upload a photo from the book.</p><ul>{state.issues.slice(0, shown).map(issue => <li key={issue.workId}>{onSelectBook ? <button className="text-button" onClick={() => onSelectBook(issue.workId)}>{issue.title}</button> : <strong>{issue.title}</strong>}<span>{issue.failureCode === 'ambiguous' ? 'Ambiguous match, skipped' : issue.failureCode === 'interrupted' ? 'Interrupted; retry when ready' : issue.status === 'no-match' ? 'No available confident match' : issue.status === 'cancelled' ? 'Cancelled' : 'Could not fetch or save'}</span></li>)}</ul>{shown < state.issues.length && <button className="text-button" onClick={() => setShown(value => value + 20)}>Show more unmatched books</button>}</details>}
  </section>;
}

/**
 * Google Books cover options: save or remove the API key for this browser.
 * afterChange: re-check unmatched books, so Google options appear without clicking.
 */
function GoogleBooksSetting({ notify, afterChange }: { notify: (message: string) => void; afterChange?: () => Promise<void> }) {
  const [saved, setSaved] = useState(() => !!getGoogleBooksKey());
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  async function save(key: string | undefined) {
    setError('');
    try { setGoogleBooksKey(key); } catch (cause) { setError(cause instanceof Error ? cause.message : 'The key could not be saved.'); return; }
    setSaved(!!key); setValue('');
    notify(key ? 'Google Books key saved in this browser. Unmatched books are being checked again.' : 'Google Books key removed. Google options are no longer searched.');
    if (key) await afterChange?.().catch(() => undefined);
  }
  return <div className="google-books-setting">
    <h3>Google Books cover options</h3>
    <p className="small-print">Adds Google Books covers as options on the Covers page. Nothing is applied without your approval. Sends titles and authors to Google, and pictures load from Google. The key stays in this browser and is not in backups.</p>
    {saved ? <p className="inline-actions"><span>On · key saved in this browser</span><button className="text-button" onClick={() => void save(undefined)}>Remove key</button></p>
      : <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void save(value); }}>
        <input type="password" aria-label="Google Books API key" autoComplete="off" spellCheck={false} placeholder="API key" value={value} onChange={(event) => setValue(event.target.value)} />
        <button className="secondary-button" disabled={!value.trim()}>Save key</button>
      </form>}
    <ErrorMessage message={error} />
  </div>;
}
