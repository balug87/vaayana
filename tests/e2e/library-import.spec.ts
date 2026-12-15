import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { addManual, closeDetail, exportBackup, navigate } from './helpers';

test.use({ serviceWorkers: 'block' });

/** Invented books only. Never replace these fixtures with a personal export. */
const fixture = (name: string) => readFileSync(new URL(`../../src/data/fixtures/${name}`, import.meta.url));
const goodreads = () => ({ name: 'goodreads_library_export.csv', mimeType: 'text/csv', buffer: fixture('goodreads-library.csv') });
const review = (page: Page) => page.getByRole('heading', { name: 'Review import before writing', exact: true });

async function commit(page: Page) {
  await page.getByRole('checkbox', { name: 'I reviewed the books, matches and any decisions.', exact: true }).check();
  await page.getByRole('button', { name: 'Import reviewed books', exact: true }).click();
  await expect(review(page)).not.toBeVisible();
}

test('a Goodreads export is previewed, then imported with shelves, ratings and read dates', async ({ page }) => {
  await page.goto('./');
  await navigate(page, 'Settings');
  await page.getByLabel('Import reading library files', { exact: true }).setInputFiles(goodreads());
  await expect(review(page)).toBeVisible();
  await expect(page.getByText('Detected format: Reading library export')).toBeVisible();
  await expect(page.getByText('goodreads_library_export.csv', { exact: true })).toBeVisible();
  await expect(page.locator('.import-counts')).toContainText('6new books');
  await navigate(page, 'Library');
  await expect(page.getByText('No books yet.')).toBeVisible();
  await navigate(page, 'Settings');
  await page.getByLabel('Import reading library files', { exact: true }).setInputFiles(goodreads());
  await commit(page);
  await expect(page.getByText('Import complete: 6 added, 0 updated, 0 deleted.')).toBeVisible();
  await navigate(page, 'Library');
  await page.getByRole('button', { name: /The Lantern Cartographer/ }).first().click();
  const detail = page.getByRole('dialog', { name: 'The Lantern Cartographer (Tidewater Chronicles, #1)', exact: true });
  await expect(detail.getByText('Finished', { exact: true }).first()).toBeVisible();
  await expect(detail.getByText(/Physical · 1 edition · ISBN 9798000000014/)).toBeVisible();
  await closeDetail(page);
  const exported = await exportBackup(page);
  expect(exported.document.entities.works).toHaveLength(6);
  expect(exported.document.entities.personalRatings.map((row: { value: number }) => row.value).sort()).toEqual([2, 3, 4, 5]);
  expect(exported.document.entities.readingCycles.some((row: { finishedAt?: string }) => row.finishedAt === '2024-03-14T12:00:00.000Z')).toBe(true);
});

test('a book you own as an ebook and on Goodreads stays one book with both formats', async ({ page }) => {
  await page.goto('./');
  await addManual(page, 'The Lantern Cartographer', ['Digital'], undefined, 'Mira Okonkwo-Hale');
  await closeDetail(page);
  await navigate(page, 'Settings');
  await page.getByLabel('Import reading library files', { exact: true }).setInputFiles(goodreads());
  await expect(page.getByText('1 matched to books you already have')).toBeVisible();
  await expect(page.locator('.import-matches')).toContainText('same title and author');
  await commit(page);
  await navigate(page, 'Library');
  await expect(page.getByRole('button', { name: /Lantern Cartographer/ })).toHaveCount(1);
  await page.getByRole('button', { name: /Lantern Cartographer/ }).first().click();
  await expect(page.getByRole('dialog', { name: 'The Lantern Cartographer', exact: true }).getByText(/Physical \+ Digital · 2 editions/)).toBeVisible();
});

test('an unrecognised spreadsheet is rejected without a preview', async ({ page }) => {
  await page.goto('./');
  await navigate(page, 'Settings');
  await page.getByLabel('Import reading library files', { exact: true }).setInputFiles({ name: 'other.csv', mimeType: 'text/csv', buffer: Buffer.from('Name,Colour\nInvented,Blue\n') });
  await expect(page.getByText(/other\.csv was not recognised/)).toBeVisible();
  await expect(review(page)).not.toBeVisible();
});
