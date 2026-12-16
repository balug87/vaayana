import { useEffect, useState } from 'react';
import { Download, Upload, Check, Trash2, Plus } from 'lucide-react';
import type { CatalogImportOptions, ImportDecisions, ImportPreview, LibrarySnapshot, Settings as Preferences, TagKind } from '../domain/types';
import * as repository from '../data/repository';
import { enableSemantic, cancelSemantic, removeSemanticModel, clearMetadataCache, SEMANTIC_MODEL } from '../services';
import { useSemantic } from '../hooks/useSemantic';
import { ErrorMessage } from './ui';
import { ImportFormats } from './ImportFormats';
import { ImportReview } from './ImportReview';
import type { useOffline } from '../hooks/useOffline';
import { BookCoverSettings } from './BookCoverSettings';
import { setNetworkPreferences } from '../services/network';
import { normalizeCoverPhoto } from '../services/cover-photo';

/** Embedded EPUB covers get the same small, metadata-free JPEG treatment as uploaded photos. */
const prepareCover = async (image: Blob) => (await normalizeCoverPhoto(new File([image], 'cover'))).blob;

/** The visible button text is also the input's accessible name (WCAG 2.5.3, Label in Name). */
const LIBRARY_IMPORT_LABEL = 'Import from Goodreads, Kindle, Audible or EPUB';
type InstallPrompt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> };
export default function Settings({ snapshot, offline, notify, onSelectBook, onReviewCovers }: { snapshot: LibrarySnapshot; offline: ReturnType<typeof useOffline>; notify: (text: string) => void; onSelectBook?: (id: string) => void; onReviewCovers?: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportPreview>();
  const [importText, setImportText] = useState('');
  const [importFiles, setImportFiles] = useState<repository.LibraryInputFile[]>();
  const [decisions, setDecisions] = useState<ImportDecisions>({});
  const [reviewed, setReviewed] = useState(false);
  const [modelConsent, setModelConsent] = useState(false);
  const [persisted, setPersisted] = useState<boolean>();
  const [storage, setStorage] = useState<{ usage?: number; quota?: number }>({});
  const [tagName, setTagName] = useState('');
  const [tagKind, setTagKind] = useState<TagKind>('topic');
  const [renameId, setRenameId] = useState('');
  const [renameText, setRenameText] = useState('');
  const [mergeFrom, setMergeFrom] = useState('');
  const [mergeTo, setMergeTo] = useState('');
  const [install, setInstall] = useState<InstallPrompt>();
  const semantic = useSemantic();
  const settings = snapshot.settings;
  useEffect(() => {
    void navigator.storage?.persisted?.().then(setPersisted).catch(() => {});
    void navigator.storage?.estimate?.().then(setStorage).catch(() => {});
    const prompt = (event: Event) => { event.preventDefault(); setInstall(event as InstallPrompt); };
    window.addEventListener('beforeinstallprompt', prompt);
    return () => window.removeEventListener('beforeinstallprompt', prompt);
  }, []);
  async function run(action: () => Promise<unknown>, message?: string) {
    setBusy(true); setError('');
    try { await action(); if (message) notify(message); } catch (e) { setError(e instanceof Error ? e.message : 'That action could not finish. Your library has not been replaced.'); }
    finally { setBusy(false); }
  }
  async function save(patch: Partial<Preferences>) {
    if (patch.onlineAccess === false || patch.loadCovers === false) {
      const next = { ...settings, ...patch };
      setNetworkPreferences({ onlineLookup: next.onlineAccess, covers: next.loadCovers, autoFetchCovers: next.autoFetchCovers });
    }
    await run(() => repository.saveSettings(patch));
  }
  async function downloadModel() {
    await repository.saveSettings({ modelConsent: true, modelVersion: SEMANTIC_MODEL.revision });
    try {
      const result = await enableSemantic({ consent: true });
      notify(result.mode === 'semantic-ready' ? 'The local semantic model is ready. Use semantic matching in Discover.' : result.message);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        notify('Optional model download cancelled. Basic matching remains available.');
        return;
      }
      throw error;
    }
  }
  function clearImport() {
    if (preview) repository.cancelImport(preview.token);
    setPreview(undefined); setImportText(''); setImportFiles(undefined); setDecisions({}); setReviewed(false);
  }
  async function stageImport(text: string, options?: CatalogImportOptions) {
    clearImport();
    const next = await repository.previewImport(text, options);
    setImportText(text); setPreview(next);
  }
  async function stageLibraryImport(files: repository.LibraryInputFile[]) {
    clearImport();
    const next = await repository.previewLibraryImport(files, { prepareCover });
    setImportFiles(files); setPreview(next);
  }
  async function exportFile() {
    const text = await repository.exportBackup();
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a');
    link.href = url; link.download = `vaayana-backup-${new Date().toISOString().slice(0, 10)}.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (preview && importFiles) await stageLibraryImport(importFiles);
    else if (preview && importText) await stageImport(importText, preview.format === 'book-catalog' ? preview.defaults : undefined);
    notify('Backup download prepared. Check that the file was saved.');
  }
  async function readImport(file?: File) {
    if (!file) return;
    await run(async () => {
      clearImport();
      if (file.size > repository.BACKUP_LIMITS.bytes) throw new Error('This file exceeds the supported 20 MiB import limit.');
      await stageImport(await file.text());
    });
  }
  async function readLibraryImport(list?: FileList | null) {
    const files = [...(list ?? [])].map(file => ({ name: file.name, blob: file as Blob }));
    if (!files.length) return;
    await run(() => stageLibraryImport(files));
  }
  const activeTags = snapshot.tags.filter(t => !t.archived);
  return <>
    <div className="page-heading"><div><h1>Settings</h1></div></div>
    <ErrorMessage message={error} />
    <div className="settings-layout"><div className="settings-main">
      <BookCoverSettings settings={settings} notify={notify} onSelectBook={onSelectBook} onReviewCovers={onReviewCovers} />
      <section className="settings-card" id="backup"><div className="settings-title"><div><h2>Backup</h2><p>Your library lives only in this browser. Clearing browser data removes it.</p></div></div><p className="small-print">Last export: {settings.lastExportAt ? new Date(settings.lastExportAt).toLocaleString() : 'never'}. The file includes your notes and is not encrypted.</p><div className="inline-actions"><button className="primary-button" disabled={busy} onClick={() => void run(exportFile)}><Download size={17} /> Export backup</button><label className="secondary-button file-button"><Upload size={17} /> Import backup or catalog<input aria-label="Import backup or catalog" disabled={busy} type="file" accept=".json,application/json" onChange={e => { void readImport(e.target.files?.[0]); e.target.value = ''; }} /></label><label className="secondary-button file-button"><Upload size={17} /> {LIBRARY_IMPORT_LABEL}<input aria-label={LIBRARY_IMPORT_LABEL} disabled={busy} type="file" multiple accept={repository.LIBRARY_FILE_ACCEPT} onChange={e => { void readLibraryImport(e.target.files); e.target.value = ''; }} /></label></div><details className="settings-more"><summary>Import formats and limits</summary><p className="small-print">JSON only · {repository.BACKUP_LIMITS.bytes / 1024 / 1024} MiB · {repository.BACKUP_LIMITS.records.toLocaleString()} records max. Backups merge; catalogs add books. Nothing is written before you review it.</p><p className="small-print">{repository.ACCEPTED_LIBRARY_FILES} You can choose several files at once.</p><ImportFormats /></details>
        {preview && <ImportReview preview={preview} decisions={decisions} reviewed={reviewed} busy={busy}
          onDefaultsChange={options => void run(() => stageImport(importText, options))}
          onDecision={(id, decision) => { setDecisions({ ...decisions, [id]: decision }); setReviewed(false); }}
          onReviewed={setReviewed}
          onBackup={() => void run(exportFile)}
          onCancel={clearImport}
          onCommit={() => void run(async () => {
            const result = await repository.commitImport(preview.token, decisions);
            clearImport();
            notify(`Import complete: ${result.added} added, ${result.updated} updated, ${result.deleted} deleted.`);
          })}
        />}

      </section>
      <section className="settings-card"><div className="settings-title"><div><h2>Online</h2></div></div><Toggle label="Online lookup" description="Search Open Library by title, author, ISBN or topic." checked={settings.onlineAccess} onChange={v => void save({ onlineAccess: v })} /><Toggle label="Load book covers" description="Load cover images from Open Library." checked={settings.loadCovers} onChange={v => void save({ loadCovers: v })} /><Toggle label="Use library topics in Discover" description="Your tags can shape discovery searches." checked={settings.useLibraryInterests} onChange={v => void save({ useLibraryInterests: v })} /><p className="small-print">Notes and reading history are never sent. No accounts, no telemetry.</p><button className="text-button" onClick={() => void run(clearMetadataCache, 'Metadata cache cleared.')}>Clear metadata cache</button></section>
      <section className="settings-card" id="semantic"><div className="settings-title"><div><h2>Semantic matching</h2><p>Optional on-device model for better Discover ranking.</p></div></div><span className="mode-badge">{semantic.mode === 'semantic-ready' ? 'Semantic ready' : semantic.mode === 'downloading' ? 'Downloading' : semantic.mode === 'basic-fallback' ? 'Basic fallback' : 'Rule-based'}</span><p className="small-print">{SEMANTIC_MODEL.downloadNotice} The model reads book metadata, not your notes.</p><p role="status" className="semantic-message">{semantic.message}</p>{semantic.mode === 'downloading' && <><progress aria-label="Model download progress" max={1} value={semantic.progress} /><p className="small-print">{(semantic.loadedBytes / 1_000_000).toFixed(1)} MB{semantic.totalBytes ? ` / ${(semantic.totalBytes / 1_000_000).toFixed(1)} MB` : ''}</p></>}
        {semantic.mode !== 'semantic-ready' && semantic.mode !== 'downloading' && <label className="inline-check model-consent"><input type="checkbox" checked={modelConsent} onChange={e => setModelConsent(e.target.checked)} />I agree to download the optional model and runtime (about {Math.round(SEMANTIC_MODEL.estimatedTotalBytes / 1_000_000)} MB plus worker assets).</label>}
        <div className="inline-actions">{semantic.mode === 'downloading' ? <button className="secondary-button" onClick={() => { cancelSemantic(); void repository.saveSettings({ modelConsent: false }); }}>Cancel model download</button> : semantic.mode !== 'semantic-ready' ? <button className="primary-button" disabled={!modelConsent || !settings.onlineAccess || busy} onClick={() => void run(downloadModel)}><Download size={17} /> Download optional model</button> : <p className="text-link"><Check size={16} /> Ready</p>}<button className="text-button danger-text" onClick={() => { if (confirm('Remove optional model assets? Your library and basic recommendations will stay.')) void run(async () => { await removeSemanticModel(); await repository.saveSettings({ modelConsent: false, modelVersion: undefined }); }, 'Optional model removed. Your library is untouched.'); }}><Trash2 size={14} /> Remove model</button></div>{!settings.onlineAccess && <p className="small-print">Turn on online lookup first.</p>}<p className="small-print"><a href={`${import.meta.env.BASE_URL}notices/`} target="_blank" rel="noopener noreferrer">Third-party licenses</a></p>
      </section>
      <section className="settings-card"><div className="settings-title"><div><h2>Tags</h2></div></div><form className="inline-form" onSubmit={e => { e.preventDefault(); void run(async () => { await repository.createTag(tagName, tagKind); setTagName(''); }, 'Tag created.'); }}><input aria-label="Tag name" placeholder="New tag" required value={tagName} onChange={e => setTagName(e.target.value)} /><select aria-label="Tag kind" value={tagKind} onChange={e => setTagKind(e.target.value as TagKind)}>{['topic', 'purpose', 'mood', 'context'].map(kind => <option key={kind}>{kind}</option>)}</select><button className="secondary-button"><Plus size={16} /> Create tag</button></form><div className="tag-manager">{snapshot.tags.map(tag => <div className="suggestion-row" key={tag.id}>{renameId === tag.id ? <form className="inline-form" onSubmit={e => { e.preventDefault(); void run(async () => { await repository.renameTag(tag.id, renameText); setRenameId(''); }); }}><input aria-label="Rename tag" value={renameText} onChange={e => setRenameText(e.target.value)} /><button className="text-button">Save</button><button type="button" className="text-button" onClick={() => setRenameId('')}>Cancel</button></form> : <><span><strong>{tag.name}{tag.archived ? ' (archived)' : ''}</strong><small>{tag.kind} · {tag.aliases.length ? `Aliases: ${tag.aliases.join(', ')}` : ''}</small></span><button className="text-button" onClick={() => { setRenameId(tag.id); setRenameText(tag.name); }}>Rename</button><button className="text-button muted" onClick={() => void run(() => repository.archiveTag(tag.id, !tag.archived), tag.archived ? 'Tag restored.' : 'Tag archived.')}>{tag.archived ? 'Restore' : 'Archive'}</button></>}</div>)}</div>{activeTags.length > 1 && <form className="merge-tags" onSubmit={e => { e.preventDefault(); if (confirm('Merge these tags? Associations and aliases are retained, but the source tag will redirect to the destination.')) void run(async () => { await repository.mergeTags(mergeFrom, mergeTo); setMergeFrom(''); setMergeTo(''); }, 'Tags merged.'); }}><h4>Merge tags</h4><div className="form-grid"><label>Merge from<select required value={mergeFrom} onChange={e => setMergeFrom(e.target.value)}><option value="">Choose source</option>{activeTags.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label><label>Keep name<select required value={mergeTo} onChange={e => setMergeTo(e.target.value)}><option value="">Choose destination</option>{activeTags.filter(t => t.id !== mergeFrom).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label></div><button className="secondary-button" disabled={!mergeFrom || !mergeTo || mergeFrom === mergeTo}>Merge with review</button></form>}</section>
    </div><aside className="settings-aside"><section className="settings-card"><h3>Storage</h3><p className={`offline-status ${offline.state}`}><span className="status-dot" />{offline.state === 'ready' ? 'Offline ready' : offline.state === 'checking' ? 'Checking offline readiness' : offline.state === 'error' ? 'Offline setup error' : 'Offline not ready'}</p>{import.meta.env.DEV && <p className="small-print">Development mode: offline install needs a production build.</p>}<button className="text-button" onClick={() => void run(offline.retry)}>Recheck offline setup</button><p className="small-print">{storage.usage !== undefined ? `${(storage.usage / 1_000_000).toFixed(1)} MB used` : 'Usage unknown'} · {persisted === undefined ? 'persistence unknown' : persisted ? 'persistent' : 'best-effort'}</p><button className="secondary-button compact" onClick={() => void run(async () => { if (!navigator.storage?.persist) throw new Error('Persistent storage is not supported here. Export backups instead.'); const granted = await navigator.storage.persist(); setPersisted(granted); notify(granted ? 'Persistence granted. Still keep backups.' : 'Persistence was not granted. Your library is still usable; keep backups.'); })}>Request persistent storage</button></section><section className="settings-card"><h3>Install</h3>{install && <button className="primary-button" onClick={() => void run(async () => { await install.prompt(); await install.userChoice; setInstall(undefined); })}>Install Vaayana</button>}<p className="small-print">Safari: Share → Add to Home Screen or Add to Dock. Chrome: Install.</p></section><section className="settings-card"><h3>Motion</h3><Toggle label="Reduce motion" description="Your system setting is always respected." checked={settings.reducedMotion} onChange={v => void save({ reducedMotion: v })} /></section><section className="settings-card about-card"><span className="brand-word">vaayana</span><p className="small-print">Local-first. No account. Metadata from Open Library. No cross-device sync.</p></section></aside></div>
  </>;
}
function Toggle({ label, description, checked, onChange }: { label: string; description: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <label className="setting-toggle"><span><strong>{label}</strong><small>{description}</small></span><span className="toggle-control"><input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} /><span aria-hidden="true" /></span></label>;
}
