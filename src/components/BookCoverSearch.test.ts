// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { createElement } from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookCoverPhoto } from './BookCoverPhoto';
import { addBook, db, getSnapshot, initializeLibrary, saveSettings } from '../data/repository';
import { findCoverOptions } from '../services/covers';
import { setNetworkPreferences } from '../services/network';

// Keep the real matcher rules, but answer the search without a network request.
vi.mock('../services/covers', async (original) => ({ ...(await original<typeof import('../services/covers')>()), findCoverOptions: vi.fn() }));

// Two Open Library options for the test book.
const option = (coverId: number) => ({ source: 'open-library' as const, coverId, providerKey: '/works/OL1W', title: 'Invented search book', authors: ['Example Author'], evidence: 'exact-title-author' as const });

beforeEach(async () => {
  await db.delete(); await db.open(); await initializeLibrary();
  // Online lookup and cover previews on: the search needs both.
  await saveSettings({ onlineAccess: true, loadCovers: true });
  setNetworkPreferences({ onlineLookup: true, covers: true });
  vi.mocked(findCoverOptions).mockResolvedValue({ status: 'no-match', reason: 'Test options.', candidates: [option(111), option(222)] });
});
afterEach(async () => { cleanup(); await db.delete(); vi.mocked(findCoverOptions).mockReset(); setNetworkPreferences({ onlineLookup: false, covers: false }); });

describe('Find cover in the book dialog', () => {
  it('finds and applies a cover, then replaces it with a better one', async () => {
    await addBook({ title: 'Invented search book', authors: ['Example Author'] });
    const notify = vi.fn();
    let book = (await getSnapshot()).books[0];
    const view = render(createElement(BookCoverPhoto, { book, notify, covers: false }));

    // First search: the book has no cover yet.
    fireEvent.click(view.getByRole('button', { name: 'Find cover' }));
    const first = await view.findAllByRole('button', { name: 'Use this cover' });
    fireEvent.click(first[0]);
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Cover changed.'));
    book = (await getSnapshot()).books[0];
    expect(book.cover).toMatchObject({ kind: 'provider', coverId: 111 });

    // Second search: works although a cover exists; the current one is marked.
    view.rerender(createElement(BookCoverPhoto, { book, notify, covers: false }));
    fireEvent.click(view.getByRole('button', { name: 'Find cover' }));
    expect(await view.findByRole('button', { name: 'Current' })).toHaveProperty('disabled', true);
    fireEvent.click(view.getByRole('button', { name: 'Use this cover' }));
    await waitFor(async () => expect((await getSnapshot()).books[0].cover).toMatchObject({ kind: 'provider', coverId: 222 }));
  });

  it('says so when nothing is found', async () => {
    vi.mocked(findCoverOptions).mockResolvedValue({ status: 'no-match', reason: 'No options.', candidates: [] });
    await addBook({ title: 'Invented search book', authors: ['Example Author'] });
    const view = render(createElement(BookCoverPhoto, { book: (await getSnapshot()).books[0], notify: vi.fn(), covers: false }));
    fireEvent.click(view.getByRole('button', { name: 'Find cover' }));
    await view.findByText('No covers found for this title and author.');
  });
});
