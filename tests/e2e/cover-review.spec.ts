import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import type { BackupDocument } from '../../src/domain/types';
import { addManual, closeDetail, exportBackup, navigate, setPreference } from './helpers';
import { fileUpload } from './fixtures';
import { expectReviewPrivacy, mockReviewNetwork, reviewProviderDoc } from './cover-review-fixtures';

// No real collections, photos, provider traffic, models, persistent profiles or recordings.
test.use({ serviceWorkers: 'block', trace: 'off', screenshot: 'off', video: 'off' });
test.setTimeout(60_000);

const author = 'Synthetic Review Author';
const diaryMarker = 'Synthetic review diary never belongs in a provider request.';
const bookRegion = (page: Page, title: string) =>
  page.getByRole('region', { name: `Cover review for ${title}`, exact: true });
const option = (page: Page, title: string, index = 1) =>
  page.getByRole('article', { name: `Cover option ${index} for ${title}`, exact: true });
const optionWithId = (page: Page, title: string, coverId: number) =>
  bookRegion(page, title).getByRole('article').filter({
    has: page.locator(`a[href="https://openlibrary.org/works/OL${coverId}W"]`),
  });

async function openReview(page: Page) {
  await navigate(page, 'Covers');
  await expect(page.getByRole('heading', { name: 'Covers', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/#covers$/);
}

function preferences(document: BackupDocument) {
  const row = document.entities.settings.find(value => value.id === 'preferences');
  if (!row) throw new Error('Synthetic backup has no preferences');
  return row.value;
}

function expectProtectedEntities(before: BackupDocument, after: BackupDocument) {
  for (const table of Object.keys(before.entities) as (keyof BackupDocument['entities'])[]) {
    if (table !== 'coverStates' && table !== 'settings') {
      expect(after.entities[table], `Cover approval must preserve ${table}`).toEqual(before.entities[table]);
    }
  }
  expect(Object.keys(after.entities)).not.toContain('coverJobs');
}

async function enableReviewOnly(page: Page) {
  const before = preferences((await exportBackup(page)).document);
  await openReview(page);
  await page.getByRole('button', { name: 'Enable online lookup and cover previews', exact: true }).click();
  const settings = preferences((await exportBackup(page)).document);
  // Each real export updates this audit timestamp, independently of the CTA.
  const { lastExportAt: beforeExportAt, ...beforePermissions } = before;
  const { lastExportAt: afterExportAt, ...afterPermissions } = settings;
  expect(Number.isFinite(Date.parse(beforeExportAt!))).toBe(true);
  expect(Number.isFinite(Date.parse(afterExportAt!))).toBe(true);
  expect(afterPermissions).toEqual({ ...beforePermissions, onlineAccess: true, loadCovers: true });
  expect(settings.autoFetchCovers).toBe(false);
  await openReview(page);
}

/** Real UI + empty provider replies create terminal jobs with no stored candidates. */
async function seedUnmatched(page: Page, titles: string[], withDiary = false) {
  await page.goto('./');
  for (const title of titles) {
    const detail = await addManual(page, title, ['Physical', 'Digital'], 120, author);
    if (withDiary) {
      await detail.getByLabel('Reading purpose', { exact: true }).fill('Synthetic personal reading purpose.');
      await detail.getByRole('button', { name: 'Save details', exact: true }).click();
      await detail.getByRole('tab', { name: 'Notes', exact: true }).click();
      await detail.getByRole('textbox', { name: 'Notes', exact: true }).fill(diaryMarker);
      await detail.getByRole('button', { name: 'Save notes', exact: true }).click();
      await expect(page.getByRole('status')).toContainText('Notes saved');
      await detail.getByRole('tab', { name: 'Reading', exact: true }).click();
      await detail.getByLabel('Pages read this session', { exact: true }).fill('7');
      await detail.getByRole('button', { name: 'Log reading', exact: true }).click();
      await expect(detail.getByText('7 pages · 0 minutes', { exact: true })).toBeVisible();
    }
    await closeDetail(page);
  }
  await navigate(page, 'Settings');
  if (withDiary) {
    await page.getByLabel('Tag name', { exact: true }).fill('Synthetic Review Tag');
    await page.getByRole('button', { name: 'Create tag', exact: true }).click();
    await expect(page.getByText('Synthetic Review Tag', { exact: true })).toBeVisible();
  }
  await setPreference(page, /^Automatically fetch book covers/, true);
  await expect(page.getByLabel('Cover fetching status', { exact: true }))
    .toContainText(`${titles.length} unmatched`, { timeout: 25_000 });
  await setPreference(page, /^Automatically fetch book covers/, false);
  return (await exportBackup(page)).document;
}

async function findOptions(page: Page, title: string) {
  await bookRegion(page, title).getByRole('button', { name: 'Find options', exact: true }).click();
  await expect(option(page, title)).toBeVisible();
  await expect(option(page, title).getByRole('button', { name: 'Approve cover', exact: true })).toBeEnabled();
}

async function generatedPhoto(page: Page) {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 768; canvas.height = 1024;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#527568'; context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  return { name: 'synthetic-review-local-photo.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
}

test('an existing no-candidate job gains visual choices without reimport, and approval changes only its cover', async ({ page, context, browser, baseURL }) => {
  const title = 'Synthetic Legacy Review Shelf';
  const alternate = 'Synthetic Alternate Cover Title';
  const network = await mockReviewNetwork(context, baseURL!, [
    { docs: [] },
    { docs: [reviewProviderDoc(8101, alternate), reviewProviderDoc(8102, title)] },
  ]);
  try {
    const before = await seedUnmatched(page, [title], true);
    expect(before.entities.notes).toHaveLength(1);
    expect(before.entities.sessions).toHaveLength(1);
    expect(before.entities.tags.length).toBeGreaterThan(0);
    await page.reload();
    const reloaded = (await exportBackup(page)).document;
    expect(reloaded.entities.works).toEqual(before.entities.works);
    await page.getByRole('button', { name: 'Review cover options', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Covers', exact: true })).toBeVisible();
    await expect(bookRegion(page, title)).toBeVisible();
    await expect(bookRegion(page, title).getByRole('article')).toHaveCount(0);
    expect(network.searches).toHaveLength(1);
    await navigate(page, 'Library');
    await page.getByRole('button', { name: /^\d+ covers? to review$/ }).click();
    expect(network.searches).toHaveLength(1);
    await enableReviewOnly(page);
    expect(network.searches).toHaveLength(1);
    await findOptions(page, title);
    expect(network.searches).toHaveLength(2);
    await expect(bookRegion(page, title).getByRole('article')).toHaveCount(2);
    await expect(bookRegion(page, title).getByRole('heading', { name: alternate, exact: true })).toBeVisible();
    await expect(optionWithId(page, title, 8101).getByText(
      'Title differs. Check symbols, wording, and volume numbers.', { exact: true },
    )).toBeVisible();
    await expect(optionWithId(page, title, 8102).getByText(
      'Title and author match. Check the edition and artwork.', { exact: true },
    )).toBeVisible();
    await expect(optionWithId(page, title, 8102).getByText(
      'Work-level cover · edition not verified · First published 2024', { exact: true },
    )).toBeVisible();
    expect((await exportBackup(page)).document.entities.coverStates).toHaveLength(0);
    await openReview(page);
    // Even an exact manual result needs explicit approval, which can use cached text offline.
    await context.setOffline(true);
    await navigate(page, 'Library');
    await openReview(page);
    await optionWithId(page, title, 8102).getByRole('button', { name: 'Approve cover', exact: true }).click();
    const approved = (await exportBackup(page)).document;
    expectProtectedEntities(before, approved);
    expect(approved.entities.coverStates).toHaveLength(1);
    expect(approved.entities.coverStates[0].provider?.coverId).toBe(8102);
    expect(preferences(approved).autoFetchCovers).toBe(false);
    expect(JSON.stringify(approved.entities)).not.toContain('"reviewDecision"');
    expectReviewPrivacy(network, [diaryMarker, 'synthetic-review-local-photo']);
    await context.setOffline(false);
    const destination = await browser.newContext({ baseURL, serviceWorkers: 'block' });
    try {
      const nextNetwork = await mockReviewNetwork(destination, baseURL!, []);
      const next = await destination.newPage();
      await next.goto('./');
      await navigate(next, 'Settings');
      await next.getByLabel('Import backup or catalog', { exact: true })
        .setInputFiles(fileUpload('synthetic-approved-cover.json', JSON.stringify(approved)));
      await expect(next.getByRole('heading', { name: 'Review import before writing', exact: true })).toBeVisible();
      await next.getByRole('checkbox', { name: 'I reviewed the merge and any restore decisions.', exact: true }).check();
      await next.getByRole('button', { name: 'Commit safe merge', exact: true }).click();
      await expect(next.getByRole('heading', { name: 'Review import before writing', exact: true })).not.toBeVisible();
      const restored = (await exportBackup(next)).document;
      expect(restored.entities.coverStates).toEqual(approved.entities.coverStates);
      expect(preferences(restored).autoFetchCovers).toBe(false);
      expect(nextNetwork.searches).toEqual([]);
      expectReviewPrivacy(nextNetwork);
    } finally { await destination.close(); }
  } finally { network.releaseAll(); }
});

test('Skip is durable and explicit Find options again reopens only that book', async ({ page, context, baseURL }) => {
  const title = 'Synthetic Durable Skipped Cover';
  const network = await mockReviewNetwork(context, baseURL!, [
    { docs: [] }, { docs: [reviewProviderDoc(8201, title)] }, { docs: [reviewProviderDoc(8202, title)] },
  ]);
  try {
    await seedUnmatched(page, [title]);
    await openReview(page); await enableReviewOnly(page);
    await findOptions(page, title);
    await bookRegion(page, title).getByRole('button', { name: 'Skip this book', exact: true }).click();
    await expect(bookRegion(page, title)).toHaveCount(0);
    await page.reload();
    await page.getByRole('group', { name: 'Cover review filter', exact: true })
      .getByRole('button', { name: /^Skipped \(/ }).click();
    await expect(bookRegion(page, title)).toBeVisible();
    expect(network.searches).toHaveLength(2);
    await bookRegion(page, title).getByRole('button', { name: 'Find options again', exact: true }).click();
    await page.getByRole('group', { name: 'Cover review filter', exact: true })
      .getByRole('button', { name: /^Needs review \(/ }).click();
    await expect(option(page, title)).toBeVisible();
    expect(network.searches).toHaveLength(3);
    expect((await exportBackup(page)).document.entities.coverStates).toHaveLength(0);
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

test('visible-page finding is serial and rate-limited, with six books and bounded six-to-twelve option cards', async ({ page, context, baseURL }) => {
  const titles = Array.from({ length: 7 }, (_, index) => `Synthetic Paged Review ${index + 1}`);
  const network = await mockReviewNetwork(context, baseURL!, (url, index) => {
    if (index < titles.length) return { docs: [] };
    const query = url.searchParams.get('q') ?? url.searchParams.get('title') ?? '';
    const title = titles.find(value => query.includes(value));
    if (!title) throw new Error('Manual page lookup did not include an invented title');
    return { docs: Array.from({ length: 16 }, (_, number) => reviewProviderDoc(8300 + number, `${title} option ${number + 1}`)) };
  });
  try {
    await seedUnmatched(page, titles);
    await openReview(page); await enableReviewOnly(page);
    await expect(page.getByRole('region', { name: /^Cover review for / })).toHaveCount(6);
    const visibleTitles = await page.getByRole('region', { name: /^Cover review for / })
      .evaluateAll(rows => rows.map(row => row.getAttribute('aria-label')!.replace('Cover review for ', '')));
    await page.getByRole('button', { name: 'Find options for these books', exact: true }).click();
    await expect.poll(() => network.searches.length, { timeout: 25_000 }).toBe(13);
    await expect(page.getByRole('button', { name: 'Cancel finding options', exact: true })).toHaveCount(0);
    expect(network.maximumActiveSearches()).toBe(1);
    const manual = network.searches.slice(7);
    for (let index = 1; index < manual.length; index++) {
      expect(manual[index].startedAt - manual[index - 1].startedAt).toBeGreaterThanOrEqual(1000);
    }
    const first = bookRegion(page, visibleTitles[0]);
    await expect(first.getByRole('article')).toHaveCount(6);
    await first.getByRole('button', { name: /^Show more cover options \(/ }).click();
    await expect(first.getByRole('article')).toHaveCount(12);
    const pagination = page.getByRole('navigation', { name: 'Cover review pages', exact: true });
    await pagination.getByRole('button', { name: 'Next books', exact: true }).click();
    await expect(page.getByRole('region', { name: /^Cover review for / })).toHaveCount(1);
    expect(network.searches).toHaveLength(13);
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

test('review thumbnails are lazy, abort offline or on revocation, and reconnect only with consent', async ({ page, context, baseURL }) => {
  page.setDefaultTimeout(10_000);
  const title = 'Synthetic Lazy Review Images';
  const network = await mockReviewNetwork(context, baseURL!, [
    { docs: [] },
    { docs: Array.from({ length: 6 }, (_, index) => reviewProviderDoc(8701 + index, `${title} option ${index + 1}`)) },
  ], { holdImages: true });
  try {
    // Keep the sixth card far below the near-viewport preload area.
    await page.setViewportSize({ width: 390, height: 600 });
    await seedUnmatched(page, [title]);
    await openReview(page); await enableReviewOnly(page);
    await findOptions(page, title);
    await expect.poll(() => network.images.length).toBeGreaterThan(0);
    await expect(option(page, title, 6)).not.toBeInViewport();
    const lastRecord = await option(page, title, 6).getByRole('link', { name: 'Open Library record', exact: true }).getAttribute('href');
    const lastId = lastRecord!.match(/OL(\d+)W$/)![1];
    expect(network.images.some(request => new URL(request.url).pathname.startsWith(`/b/id/${lastId}-`))).toBe(false);
    const pending = network.images[0].url;
    const failuresBeforeOffline = network.failed.filter(url => url === pending).length;
    await context.setOffline(true);
    await expect.poll(() => network.failed.filter(url => url === pending).length).toBeGreaterThan(failuresBeforeOffline);
    const offlineImageCount = network.images.length;
    // Remount the cached review while already offline, not just an offline event.
    await navigate(page, 'Library');
    await openReview(page);
    await expect(bookRegion(page, title).getByRole('heading', { name: `${title} option 1`, exact: true })).toBeVisible();
    expect(network.images).toHaveLength(offlineImageCount);
    await context.setOffline(false);
    await expect.poll(() => network.images.length).toBeGreaterThan(offlineImageCount);
    const reconnectedPending = network.images[network.images.length - 1].url;
    const failuresBeforeRevocation = network.failed.filter(url => url === reconnectedPending).length;
    const other = await context.newPage();
    await other.goto('./');
    await navigate(other, 'Settings');
    await setPreference(other, /^Load book covers/, false);
    await expect(bookRegion(page, title).locator('img')).toHaveCount(0);
    await expect(bookRegion(page, title).getByRole('heading', { name: `${title} option 1`, exact: true })).toBeVisible();
    await expect(bookRegion(page, title).getByRole('button', { name: 'Skip this book', exact: true })).toBeEnabled();
    await expect.poll(() => network.failed.filter(url => url === reconnectedPending).length).toBeGreaterThan(failuresBeforeRevocation);
    const revokedImageCount = network.images.length;
    await context.setOffline(true);
    await context.setOffline(false);
    await navigate(page, 'Library');
    await openReview(page);
    await expect(bookRegion(page, title).getByRole('button', { name: 'Find options', exact: true })).toBeDisabled();
    expect(network.images).toHaveLength(revokedImageCount);
    expect(network.searches).toHaveLength(2);
    expectReviewPrivacy(network);
    await other.close();
  } finally { network.releaseAll(); }
});

test('hostile provider fields cannot inject markup or remote image URLs and option count stays bounded', async ({ page, context, baseURL }) => {
  const title = 'Synthetic Bounded Review Input';
  const injection = '<img src="https://synthetic-invalid.example/" onerror="window.__qaReviewInjected=true">';
  const docs = [
      reviewProviderDoc(8801, injection, { cover_url: 'https://synthetic-invalid.example/photo.jpg', confidence: 0.99999 }),
      reviewProviderDoc(8801, 'Synthetic Duplicate ID'),
      reviewProviderDoc(1_000_000_001, 'Synthetic Overlarge ID'),
      reviewProviderDoc(-1, 'Synthetic Negative ID'),
      reviewProviderDoc(8802, 'Synthetic Unsafe Key', { key: 'https://synthetic-invalid.example/works/OL1W' }),
      ...Array.from({ length: 20 }, (_, index) => reviewProviderDoc(8810 + index, `${title} ${index + 1}`)),
  ];
  // Independent fixture positions: the first 12 raw records contain one
  // duplicate and three invalid records, so eight distinct choices survive.
  expect(docs.slice(0, 12).map(doc => doc.cover_i)).toEqual([
    8801, 8801, 1_000_000_001, -1, 8802, 8810, 8811, 8812, 8813, 8814, 8815, 8816,
  ]);
  const network = await mockReviewNetwork(context, baseURL!, [{ docs: [] }, { docs }]);
  try {
    await seedUnmatched(page, [title]);
    await openReview(page); await enableReviewOnly(page);
    await findOptions(page, title);
    const region = bookRegion(page, title);
    await expect(region.getByRole('article')).toHaveCount(6);
    await region.getByRole('button', { name: /^Show more cover options \(/ }).click();
    await expect(region.getByRole('article')).toHaveCount(8);
    const records = region.getByRole('link', { name: 'Open Library record', exact: true });
    const ids = await records.evaluateAll(links => links.map(
      link => Number((link as HTMLAnchorElement).pathname.match(/OL(\d+)W$/)![1]),
    ).sort((left, right) => left - right));
    expect(ids).toEqual([8801, 8810, 8811, 8812, 8813, 8814, 8815, 8816]);
    await expect(region.locator('script')).toHaveCount(0);
    await expect(region.getByRole('heading', { name: injection, exact: true })).toBeVisible();
    await expect(region.getByText('Synthetic Overlarge ID', { exact: true })).toHaveCount(0);
    await expect(region.getByText('Synthetic Negative ID', { exact: true })).toHaveCount(0);
    await expect(region.getByText('Synthetic Unsafe Key', { exact: true })).toHaveCount(0);
    for (const link of await region.getByRole('link', { name: 'Open Library record', exact: true }).all()) {
      await expect(link).toHaveAttribute('href', /^https:\/\/openlibrary\.org\/(?:works\/OL\d+W|books\/OL\d+M)$/);
    }
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__qaReviewInjected)).toBeUndefined();
    expect(await region.textContent()).not.toMatch(/\b\d+(?:\.\d+)?%/);
    expect((await exportBackup(page)).document.entities.coverStates).toHaveLength(0);
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

test('cancelling manual page finding discards its pending result without restarting the automatic queue', async ({ page, context, baseURL }) => {
  const titles = ['Synthetic Manual Cancel One', 'Synthetic Manual Cancel Two'];
  const network = await mockReviewNetwork(context, baseURL!, [
    { docs: [] }, { docs: [] },
    { docs: [reviewProviderDoc(8851, 'Synthetic Cancelled Option')], hold: 'cancelled-page' },
    { docs: [reviewProviderDoc(8852, 'Synthetic Explicit Retry Option')] },
  ]);
  try {
    await seedUnmatched(page, titles);
    await openReview(page); await enableReviewOnly(page);
    await page.getByRole('button', { name: 'Find options for these books', exact: true }).click();
    await expect.poll(() => network.searches.length).toBe(3);
    await page.getByRole('button', { name: 'Cancel finding options', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Cancel finding options', exact: true })).toHaveCount(0);
    network.release('cancelled-page');
    await page.reload();
    await expect(page.getByRole('article', { name: /^Cover option / })).toHaveCount(0);
    expect(network.searches).toHaveLength(3);
    const first = page.getByRole('region', { name: /^Cover review for / }).first();
    await first.getByRole('button', { name: 'Find options', exact: true }).click();
    await expect(first.getByRole('article')).toHaveCount(1);
    expect(network.searches).toHaveLength(4);
    const after = (await exportBackup(page)).document;
    expect(after.entities.coverStates).toHaveLength(0);
    expect(preferences(after).autoFetchCovers).toBe(false);
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

for (const terminal of ['failed', 'cancelled'] as const) {
  test(`a legacy-shaped ${terminal} job without candidates can be reviewed without resetting the book`, async ({ page, context, baseURL }) => {
    const title = `Synthetic Existing ${terminal} Review`;
    const network = await mockReviewNetwork(context, baseURL!, [
      terminal === 'failed' ? { json: { invalid: 'Synthetic malformed reply' } } : { docs: [], hold: 'legacy-cancelled' },
      { docs: [reviewProviderDoc(8901, title)] },
    ]);
    try {
      await page.goto('./');
      await addManual(page, title, ['Physical'], undefined, author); await closeDetail(page);
      const before = (await exportBackup(page)).document;
      await setPreference(page, /^Automatically fetch book covers/, true);
      await expect.poll(() => network.searches.length).toBe(1);
      if (terminal === 'cancelled') {
        await page.getByRole('button', { name: 'Cancel cover fetching', exact: true }).click();
      }
      await expect(page.getByLabel('Cover fetching status', { exact: true })).toContainText(`1 ${terminal}`);
      await setPreference(page, /^Automatically fetch book covers/, false);
      if (terminal === 'cancelled') network.release('legacy-cancelled');
      await page.reload();
      expect((await exportBackup(page)).document.entities.works).toEqual(before.entities.works);
      await openReview(page);
      await expect(bookRegion(page, title).getByRole('article')).toHaveCount(0);
      expect(network.searches).toHaveLength(1);
      await enableReviewOnly(page);
      await findOptions(page, title);
      expect(network.searches).toHaveLength(2);
      await option(page, title).getByRole('button', { name: 'Approve cover', exact: true }).click();
      const after = (await exportBackup(page)).document;
      expectProtectedEntities(before, after);
      expect(after.entities.coverStates[0].provider?.coverId).toBe(8901);
      expectReviewPrivacy(network);
    } finally { network.releaseAll(); }
  });
}

for (const stage of ['finding', 'displayed'] as const) {
  for (const mutation of ['edit', 'upload', 'online-off', 'previews-off'] as const) {
    test(`${mutation} invalidates ${stage} options without stale approval or photo replacement`, async ({ page, context, baseURL }) => {
      const title = `Synthetic ${stage} ${mutation} Cover`;
      const renamed = title + ' Corrected';
      const network = await mockReviewNetwork(context, baseURL!, [
        { docs: [] }, { docs: [reviewProviderDoc(8401, title)], ...(stage === 'finding' ? { hold: 'old-options' } : {}) },
      ]);
      try {
        await seedUnmatched(page, [title]);
        await openReview(page); await enableReviewOnly(page);
        await bookRegion(page, title).getByRole('button', { name: 'Find options', exact: true }).click();
        await expect.poll(() => network.searches.length).toBe(2);
        if (stage === 'finding') {
          await expect(bookRegion(page, title)).toHaveAttribute('aria-busy', 'true');
          await expect(bookRegion(page, title).getByRole('button', { name: 'Skip this book', exact: true })).toBeDisabled();
        } else await expect(option(page, title)).toBeVisible();
        const other = await context.newPage();
        await other.goto('./');
        if (mutation === 'online-off' || mutation === 'previews-off') {
          await navigate(other, 'Settings');
          await setPreference(other, mutation === 'online-off' ? /^Online lookup/ : /^Load book covers/, false);
        } else {
          await other.getByRole('button', { name: `Open ${title}`, exact: true }).click();
          const detail = other.getByRole('dialog', { name: title, exact: true });
          if (mutation === 'edit') {
            await detail.getByLabel('Title', { exact: true }).fill(renamed);
            await detail.getByRole('button', { name: 'Save details', exact: true }).click();
          } else {
            await detail.getByLabel('Upload cover photo', { exact: true }).setInputFiles(await generatedPhoto(other));
            await expect(detail.getByRole('button', { name: 'Remove custom cover', exact: true })).toBeVisible();
          }
          await closeDetail(other);
        }
        if (stage === 'finding') network.release('old-options');
        if (mutation === 'edit') {
          await expect(bookRegion(page, renamed)).toBeVisible();
          await expect(bookRegion(page, renamed).getByRole('article')).toHaveCount(0);
        } else if (mutation === 'upload') await expect(bookRegion(page, title)).toHaveCount(0);
        else {
          await expect(bookRegion(page, title).locator('img')).toHaveCount(0);
          await expect(bookRegion(page, title).getByRole('button', { name: /Find options/ })).toBeDisabled();
          const approvals = bookRegion(page, title).getByRole('button', { name: 'Approve cover', exact: true });
          for (const approval of await approvals.all()) await expect(approval).toBeDisabled();
        }
        const after = (await exportBackup(other)).document;
        if (mutation === 'upload') expect(after.entities.coverStates[0].uploaded).toBeTruthy();
        else expect(after.entities.coverStates).toHaveLength(0);
        expect(network.searches).toHaveLength(2);
        expectReviewPrivacy(network, [diaryMarker, 'synthetic-review-local-photo']);
        await other.close();
      } finally { network.releaseAll(); }
    });
  }
}

test('deleting an imported book while options are pending cannot recreate the book or its cover', async ({ page, context, baseURL }) => {
  const title = 'The Invented Observatory';
  const network = await mockReviewNetwork(context, baseURL!, [{ docs: [] }, { docs: [reviewProviderDoc(8501, title)], hold: 'deleted-options' }]);
  try {
    await page.goto('./');
    await navigate(page, 'Settings');
    for (const snapshot of ['before', 'after']) {
      await page.getByLabel('Import backup or catalog', { exact: true }).setInputFiles(
        fileURLToPath(new URL(`./fixtures/catalog-deletion-${snapshot}.backup.json`, import.meta.url)),
      );
      await expect(page.getByRole('heading', { name: 'Review import before writing', exact: true })).toBeVisible();
      if (snapshot === 'after') {
        for (const choice of await page.getByRole('combobox', { name: /^Resolve / }).all()) await choice.selectOption('use-import');
      }
      await page.getByRole('checkbox', { name: 'I reviewed the merge and any restore decisions.', exact: true }).check();
      await page.getByRole('button', { name: 'Commit safe merge', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Review import before writing', exact: true })).not.toBeVisible();
      if (snapshot === 'before') {
        await setPreference(page, /^Automatically fetch book covers/, true);
        await expect(page.getByLabel('Cover fetching status', { exact: true })).toContainText('1 unmatched');
        await setPreference(page, /^Automatically fetch book covers/, false);
        await openReview(page); await enableReviewOnly(page);
        await bookRegion(page, title).getByRole('button', { name: 'Find options', exact: true }).click();
        await expect.poll(() => network.searches.length).toBe(2);
        await navigate(page, 'Settings');
      }
    }
    network.release('deleted-options');
    await page.reload();
    const after = (await exportBackup(page)).document;
    expect(after.entities.works).toHaveLength(0);
    expect(after.entities.coverStates).toHaveLength(0);
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

for (const symbol of ['C++', 'C#']) {
  test(`automatic matching keeps ${symbol} distinct from C and exact manual options still require approval`, async ({ page, context, baseURL }) => {
    const title = `${symbol}: Synthetic Review Language`;
    const network = await mockReviewNetwork(context, baseURL!, [
      { docs: [reviewProviderDoc(8601, title.replace(symbol, 'C'))] },
      { docs: [] }, // Automatic retry with the title before the colon finds nothing.
      { docs: [reviewProviderDoc(8602, title)] },
    ]);
    try {
      await seedUnmatched(page, [title]);
      expect((await exportBackup(page)).document.entities.coverStates).toHaveLength(0);
      await openReview(page); await enableReviewOnly(page);
      await findOptions(page, title);
      expect((await exportBackup(page)).document.entities.coverStates).toHaveLength(0);
      expectReviewPrivacy(network);
    } finally { network.releaseAll(); }
  });
}

test('the page opens on books with saved options, and the tab stays where the reader puts it', async ({ page, context, baseURL }) => {
  const withOptions = 'Synthetic Tab With Options';
  const withoutOptions = 'Synthetic Tab Without Options';
  // Automatic lookups (two books) find nothing; the manual search for one book finds two options.
  const network = await mockReviewNetwork(context, baseURL!, [
    { docs: [] }, { docs: [] },
    { docs: [reviewProviderDoc(8801, withOptions), reviewProviderDoc(8802, withOptions)] },
  ]);
  try {
    await seedUnmatched(page, [withOptions, withoutOptions]);
    await openReview(page); await enableReviewOnly(page);
    // No options yet: only "Needs review" and "Skipped" exist.
    await expect(page.getByRole('button', { name: /^With options/ })).toHaveCount(0);
    await findOptions(page, withOptions);
    // Finding options does not move the reader to another tab.
    await expect(page.getByRole('button', { name: 'Needs review (2)', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(bookRegion(page, withoutOptions)).toBeVisible();
    // On the next visit, the page opens on the books that have pictures to approve.
    await page.reload();
    await openReview(page);
    await expect(page.getByRole('button', { name: 'With options (1)', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(bookRegion(page, withOptions)).toBeVisible();
    await expect(bookRegion(page, withoutOptions)).toHaveCount(0);
    await page.getByRole('button', { name: 'Needs review (2)', exact: true }).click();
    await expect(bookRegion(page, withoutOptions)).toBeVisible();
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

test('options whose picture does not exist are hidden, and a book with only missing pictures says so', async ({ page, context, baseURL }) => {
  const mixed = 'Synthetic Mixed Pictures';
  const dead = 'Synthetic Missing Pictures';
  // Automatic lookups find nothing; manual searches return options. 8902, 8903 and 8904 have no picture.
  const network = await mockReviewNetwork(context, baseURL!, [
    { docs: [] }, { docs: [] },
    { docs: [reviewProviderDoc(8901, mixed), reviewProviderDoc(8902, mixed)] },
    { docs: [reviewProviderDoc(8903, dead), reviewProviderDoc(8904, dead)] },
  ], { missingImages: [8902, 8903, 8904] });
  try {
    await seedUnmatched(page, [mixed, dead]);
    await openReview(page); await enableReviewOnly(page);
    await bookRegion(page, mixed).getByRole('button', { name: 'Find options', exact: true }).click();
    await expect(optionWithId(page, mixed, 8901)).toBeVisible();
    await expect(optionWithId(page, mixed, 8902)).toHaveCount(0);
    await expect(bookRegion(page, mixed).getByRole('article')).toHaveCount(1);
    await bookRegion(page, dead).getByRole('button', { name: 'Find options', exact: true }).click();
    await expect(bookRegion(page, dead).getByText('The listed covers for this book have no pictures. Upload a photo instead.', { exact: true })).toBeVisible();
    await expect(bookRegion(page, dead).getByRole('article')).toHaveCount(0);
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

test('a Google Books key in Settings adds Google options that are approved only by the reader, and the key is not exported', async ({ page, context, baseURL }) => {
  const title = 'Synthetic Google Option Book';
  const key = 'AIzaSyTestKey_ABCDEFGHIJKLMNOPQRSTUVW';
  const googleItems = [{ id: 'gVolume12345', volumeInfo: { title, authors: [author], publishedDate: '2019', imageLinks: { thumbnail: 'http://x' } } }];
  // Automatic lookup and the manual Open Library search find nothing; Google has one volume.
  const network = await mockReviewNetwork(context, baseURL!, [{ docs: [] }, { docs: [] }], { googleItems });
  try {
    await seedUnmatched(page, [title]);
    await openReview(page); await enableReviewOnly(page);
    // Save the key in Settings.
    await navigate(page, 'Settings');
    await page.getByLabel('Google Books API key', { exact: true }).fill(key);
    await page.getByRole('button', { name: 'Save key', exact: true }).click();
    await expect(page.getByText('On · key saved in this browser', { exact: true })).toBeVisible();
    // Find options: the Google option shows its picture and its Google Books page.
    await openReview(page);
    await findOptions(page, title);
    const googleOption = bookRegion(page, title).getByRole('article').filter({ has: page.getByRole('link', { name: 'Google Books page' }) });
    await expect(googleOption).toHaveCount(1);
    await expect(googleOption.locator('img')).toBeVisible();
    // The search sends the title, author and key, and no diary text; the site address is the only referrer.
    const search = new URL(network.googleSearches[0].url);
    expect(search.searchParams.get('q')).toBe(`intitle:"${title}" inauthor:"${author}"`);
    expect(search.searchParams.get('key')).toBe(key);
    expect(network.googleSearches[0].referer).toBe(`${new URL(baseURL!).origin}/`);
    expect(network.googleImages.length).toBeGreaterThan(0);
    // Approve: the book gets the Google cover.
    await googleOption.getByRole('button', { name: 'Approve cover', exact: true }).click();
    await expect(page.getByText('Cover approved. Only the cover changed.', { exact: true })).toBeVisible();
    const backup = await exportBackup(page);
    expect(backup.document.entities.coverStates[0].google?.volumeId).toBe('gVolume12345');
    // The key never goes into a backup.
    expect(JSON.stringify(backup.document)).not.toContain(key);
    expect(network.unexpected).toEqual([]);
  } finally { network.releaseAll(); }
});
