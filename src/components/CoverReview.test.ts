// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { createElement } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoverReviewCandidate } from '../domain/types';
import * as repository from '../data/repository';
import { useCoverReviews } from '../hooks/useCoverReviews';
import { findCoverOptions } from '../services/covers';
import { getNetworkPreferences, setNetworkPreferences } from '../services/network';
import CoverReview from './CoverReview';
vi.mock('../services/covers', async original => ({ ...await original<typeof import('../services/covers')>(), findCoverOptions: vi.fn() }));
const candidate = (coverId: number): CoverReviewCandidate => ({ coverId, source: 'open-library', providerKey: `/works/OL${coverId}W`, title: `Invented Provider Option ${coverId}`, authors: ['Example Writer'], evidence: 'title-differs', firstPublishYear: 2000 });
const notify = vi.fn(), onSelectBook = vi.fn();
function Harness() {
  const reviews = useCoverReviews(), settings = useLiveQuery(async () => (await repository.getSnapshot()).settings, []);
  return settings ? createElement(CoverReview, { reviews, settings, notify, onSelectBook }) : null;
}
beforeEach(async () => {
  await repository.db.delete(); await repository.db.open(); await repository.initializeLibrary();
  await repository.saveSettings({ onlineAccess: true, loadCovers: true, autoFetchCovers: false });
  setNetworkPreferences({ onlineLookup: true, covers: true, autoFetchCovers: false });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn());
  vi.mocked(findCoverOptions).mockResolvedValue({ status: 'no-match', candidates: [candidate(51), candidate(52)], reason: 'Compare these invented options.' });
});
afterEach(async () => { cleanup(); await repository.db.delete(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.mocked(findCoverOptions).mockReset(); notify.mockReset(); onSelectBook.mockReset(); setNetworkPreferences({ onlineLookup: false, covers: false }); });
async function seed(title = 'Invented Local Book', candidates?: CoverReviewCandidate[]) {
  const id = await repository.addBook({ title, authors: ['Example Writer'] });
  const target = (await repository.getCoverTargets()).find(value => value.workId === id)!;
  const claim = await repository.beginCoverLookup(id, { queryFingerprint: target.queryFingerprint, manual: true });
  await repository.completeCoverLookup(id, { attemptId: claim!.attemptId, queryFingerprint: target.queryFingerprint, result: { status: 'no-match', failureCode: 'ambiguous', ...(candidates ? { candidates, reason: 'Several provider records need a human choice.' } : {}) } });
  return id;
}
describe('actual visual review controls and local repository', () => {
  it('shows provider cards beside local identity without searches, then approves ONLY the selected cover', async () => {
    const workId = await seed(undefined, [candidate(11), candidate(12)]);
    await repository.updateBook(workId, { notes: 'Invented local-only diary marker', personalRating: 4 });
    const before = (await repository.getSnapshot()).books[0];
    const view = render(createElement(Harness));
    const group = await view.findByRole('region', { name: 'Cover review for Invented Local Book' });
    expect(within(group).getAllByRole('article')).toHaveLength(2);
    expect(within(group).getAllByText('Title differs. Check symbols, wording, and volume numbers.')).toHaveLength(2);
    expect(within(group).getAllByText(/First published 2000/)).toHaveLength(2);
    expect(findCoverOptions).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
    const option = within(group).getByRole('article', { name: 'Cover option 2 for Invented Local Book' });
    fireEvent.click(within(option).getByRole('button', { name: 'Approve cover' }));
    await waitFor(async () => expect((await repository.getSnapshot()).books[0].cover).toMatchObject({ kind: 'provider', coverId: 12 }));
    const after = (await repository.getSnapshot()).books[0];
    expect([after.title, after.authors, after.notes, after.personalRating]).toEqual([before.title, before.authors, before.notes, before.personalRating]);
    await waitFor(() => expect(view.queryByRole('region', { name: 'Cover review for Invented Local Book' })).toBeNull());
    expect(findCoverOptions).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });
  it('starts from a legacy empty-options job, keeps a loading group, and discards options after a title edit', async () => {
    const workId = await seed();
    let finish!: (value: Awaited<ReturnType<typeof findCoverOptions>>) => void;
    vi.mocked(findCoverOptions).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const view = render(createElement(Harness));
    const group = await view.findByRole('region', { name: 'Cover review for Invented Local Book' });
    expect(within(group).queryAllByRole('article')).toHaveLength(0);
    fireEvent.click(within(group).getByRole('button', { name: 'Find options' }));
    await waitFor(() => expect(findCoverOptions).toHaveBeenCalledOnce());
    const pending = view.getByRole('region', { name: 'Cover review for Invented Local Book' });
    expect(pending.getAttribute('aria-busy')).toBe('true');
    expect((within(pending).getByRole('button', { name: 'Skip this book' }) as HTMLButtonElement).disabled).toBe(true);
    await repository.updateBook(workId, { title: 'Invented Current Edited Book' });
    finish({ status: 'no-match', candidates: [candidate(11)], reason: 'Stale options' });
    const current = await view.findByRole('region', { name: 'Cover review for Invented Current Edited Book' });
    expect(within(current).queryAllByRole('article')).toHaveLength(0);
    expect((await repository.getSnapshot()).books[0].cover?.kind).toBe('none');
  });
  it('persists Skip across remounts and explicitly reopens it without automatically adopting a choice', async () => {
    await seed(undefined, [candidate(11)]);
    const view = render(createElement(Harness));
    let group = await view.findByRole('region', { name: 'Cover review for Invented Local Book' });
    fireEvent.click(within(group).getByRole('button', { name: 'Skip this book' }));
    await waitFor(() => expect(view.queryByRole('region', { name: 'Cover review for Invented Local Book' })).toBeNull());
    view.unmount();
    const next = render(createElement(Harness));
    fireEvent.click(await next.findByRole('button', { name: /^Skipped \(1\)/ }));
    group = await next.findByRole('region', { name: 'Cover review for Invented Local Book' });
    expect((within(group).getByRole('button', { name: 'Approve cover' }) as HTMLButtonElement).disabled).toBe(true);
    expect(findCoverOptions).not.toHaveBeenCalled();
    fireEvent.click(within(group).getByRole('button', { name: 'Find options again' }));
    await waitFor(() => expect(next.getAllByRole('article')).toHaveLength(2));
    expect((next.getByRole('button', { name: /^Needs review \(1\)/ })).getAttribute('aria-pressed')).toBe('true');
    expect((await repository.getSnapshot()).books[0].cover?.kind).toBe('none');
    expect(findCoverOptions).toHaveBeenCalledOnce();
  });
  it('keeps cached text with consent off and enables ONLY online/previews without starting a query or model', async () => {
    await seed(undefined, [candidate(11)]);
    await repository.saveSettings({ onlineAccess: false, loadCovers: false });
    setNetworkPreferences({ onlineLookup: false, covers: false });
    const view = render(createElement(Harness));
    const group = await view.findByRole('region', { name: 'Cover review for Invented Local Book' });
    expect(within(group).getAllByRole('article')).toHaveLength(1);
    expect(group.querySelectorAll('img')).toHaveLength(0);
    expect((within(group).getByRole('button', { name: 'Approve cover' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(group).getByRole('button', { name: 'Find options' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(view.getByRole('button', { name: 'Enable online lookup and cover previews' }));
    await waitFor(async () => expect((await repository.getSnapshot()).settings).toMatchObject({ onlineAccess: true, loadCovers: true, autoFetchCovers: false, modelConsent: false }));
    expect(getNetworkPreferences()).toMatchObject({ onlineLookup: true, covers: true, autoFetchCovers: false });
    expect(findCoverOptions).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });
  it('bounds pagination to six books and six initial cards, expands to twelve, and searches only the visible page', async () => {
    for (let index = 1; index <= 7; index++) await seed(`Invented Book ${index}`, Array.from({ length: 12 }, (_, option) => candidate(index * 100 + option)));
    const view = render(createElement(Harness));
    const group = await view.findByRole('region', { name: 'Cover review for Invented Book 1' });
    expect(view.getAllByRole('region', { name: /^Cover review for / })).toHaveLength(6);
    expect(within(group).getAllByRole('article')).toHaveLength(6);
    fireEvent.click(within(group).getByRole('button', { name: 'Show more cover options (6)' }));
    expect(within(group).getAllByRole('article')).toHaveLength(12);
    fireEvent.click(view.getByRole('button', { name: 'Next books' }));
    expect(view.getAllByRole('region', { name: /^Cover review for / })).toHaveLength(1);
    expect(view.getByRole('region', { name: 'Cover review for Invented Book 7' })).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Previous books' }));
    fireEvent.click(view.getByRole('button', { name: 'Find options for these books' }));
    await waitFor(() => expect(findCoverOptions).toHaveBeenCalledTimes(6));
    await waitFor(() => expect(view.getByLabelText('Cover review status').textContent).toContain('checks finished'));
    expect((await repository.getSnapshot()).books.every(book => book.cover?.kind === 'none')).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });
});
