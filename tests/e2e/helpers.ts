import { expect, type BrowserContext, type Page } from '@playwright/test';
import type { BackupDocument } from '../../src/domain/types';

export async function navigate(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Main navigation', includeHidden: true }).waitFor({ state: 'attached' });
  const counted = name === 'Library' || name === 'Covers';
  const button = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', {
    name: counted ? new RegExp(`^${name}(?:\\s|$)`) : name, exact: !counted,
  });
  const toggle = page.getByRole('button', { name: 'Open navigation', exact: true });
  // CSS-translated drawer items remain "visible" to Playwright while offscreen.
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  else if (!await button.isVisible()) await toggle.click();
  await button.click();
  if (await toggle.isVisible()) await expect(toggle).toHaveAttribute('aria-expanded', 'false');
}

export async function closeDetail(page: Page) {
  const dialog = page.getByRole('dialog');
  if (await dialog.isVisible()) {
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
    await expect(dialog).not.toBeVisible();
  }
}

export async function addManual(page: Page, title: string, formats: ('Physical' | 'Digital' | 'Audiobook')[] = ['Physical'], pages?: number, author = 'A. Reader') {
  await page.getByRole('button', { name: 'Add a book', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add a book', exact: true });
  await dialog.getByRole('tab', { name: 'Enter manually', exact: true }).click();
  await dialog.getByLabel('Title', { exact: true }).fill(title);
  await dialog.getByLabel('Author', { exact: true }).fill(author);
  if (pages) await dialog.getByLabel('Page count', { exact: true }).fill(String(pages));
  for (const format of ['Physical', 'Digital', 'Audiobook'] as const) await dialog.getByLabel(format, { exact: true }).setChecked(formats.includes(format));
  await dialog.getByRole('button', { name: 'Save book', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const detail = page.getByRole('dialog', { name: title, exact: true });
  await expect(detail).toBeVisible();
  return detail;
}

export async function enableOnline(page: Page) {
  await navigate(page, 'Settings');
  await setPreference(page, /^Online lookup/, true);
}

export async function setPreference(page: Page, name: RegExp, enabled: boolean) {
  const checkbox = page.getByRole('checkbox', { name });
  if (await checkbox.isChecked() !== enabled) await checkbox.click();
  if (enabled) await expect(checkbox).toBeChecked();
  else await expect(checkbox).not.toBeChecked();
}

export async function exportBackup(page: Page): Promise<{ text: string; document: BackupDocument }> {
  await navigate(page, 'Settings');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export backup', exact: true }).click();
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  if (!stream) throw new Error('Backup download stream missing');
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString('utf8');
  return { text, document: JSON.parse(text) as BackupDocument };
}

export async function addGoal(page: Page, metric: 'books' | 'pages' | 'minutes', target: number) {
  await navigate(page, 'Reading');
  await page.getByRole('button', { name: 'Set a goal', exact: true }).click();
  await page.getByRole('combobox', { name: 'Goal unit', exact: true }).selectOption(metric);
  await page.getByLabel('Goal target', { exact: true }).fill(String(target));
  await page.getByRole('button', { name: 'Save goal', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save goal', exact: true })).not.toBeVisible();
}

export function goalCard(page: Page, metric: string) {
  return page.getByRole('article').filter({ has: page.getByRole('heading', { name: metric, exact: true }) });
}

// SEMANTIC_MODEL.revision. Not imported: semantic-info needs Vite's import.meta.env, which tests do not have.
const MODEL_REVISION = '751bff37182d3f1213fa05d7196b954e230abad9';

/** Records Hugging Face model file paths (from the page and its workers) so a test can require the pinned revision. */
export function watchModelRequests(context: BrowserContext) {
  const paths: string[] = [];
  context.on('request', request => {
    const url = new URL(request.url());
    if (url.hostname === 'huggingface.co' && url.pathname.includes('/resolve/')) paths.push(url.pathname);
  });
  return paths;
}

/** Every model request must name the pinned commit: a "main" request misses the offline cache and can change files. */
export function expectPinnedModelRequests(paths: string[]) {
  expect(paths.length).toBeGreaterThan(0);
  expect(paths.filter(path => !path.includes(`/resolve/${MODEL_REVISION}/`))).toEqual([]);
}

/**
 * Where a spec saves QA evidence (screenshots, observation JSON). The tracked copies in docs/qa are only
 * rewritten when VAAYANA_UPDATE_QA=1, so a normal test run leaves the working tree clean.
 */
export async function qaPath(name: string): Promise<string> {
  const path = process.env.VAAYANA_UPDATE_QA === '1' ? `docs/qa/${name}` : `test-results/qa/${name}`;
  const { mkdir } = await import('node:fs/promises');
  await mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  return path;
}
