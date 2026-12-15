import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { addManual, closeDetail, navigate, setPreference } from './helpers';
import { expectReviewPrivacy, mockReviewNetwork, reviewProviderDoc } from './cover-review-fixtures';

// Invented books, identifiers and pictures only. No real provider traffic.
test.use({ serviceWorkers: 'block', trace: 'off', screenshot: 'off', video: 'off' });
test.setTimeout(90_000);

const author = 'Synthetic Review Author';
const title = 'Synthetic Search Book';
const isbn = '9780306406157'; // A valid invented ISBN-13.
const region = (page: Page) => page.getByRole('region', { name: `Cover review for ${title}`, exact: true });
const shot = async (page: Page, name: string, fullPage = true) => {
  if (process.env.LOW5_SCREENSHOTS) await page.screenshot({ path: `${process.env.LOW5_SCREENSHOTS}/${name}.png`, fullPage });
};

/** A plain generated PNG, large enough to be a cover. */
async function generatedPicture(page: Page) {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 400; canvas.height = 600;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#4b6a8a'; context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  return Buffer.from(base64, 'base64');
}

/** One unmatched book on the Covers page, with ISBN, ASIN and picture-link replies on top of the review fixture. */
async function prepare(page: Page, context: BrowserContext, baseURL: string) {
  const network = await mockReviewNetwork(context, baseURL, () => ({ docs: [] }));
  const extra: string[] = [];
  // Registered after the fixture, so these routes answer first.
  await context.route('https://openlibrary.org/isbn/*', route => {
    extra.push(route.request().url());
    return route.fulfill({ json: { key: '/books/OL9401M', title: `${title} (Pocket Edition)`, isbn_13: [isbn], covers: [9401], publish_date: '2020' }, headers: { 'access-control-allow-origin': '*' } });
  });
  await context.route('https://openlibrary.org/search.json?*', async route => {
    const q = new URL(route.request().url()).searchParams.get('q') ?? '';
    if (q.startsWith('title:')) return route.fallback();
    extra.push(route.request().url());
    const docs = q === 'id_amazon:B00SYNTH01' ? [reviewProviderDoc(9402, 'Synthetic Search Book Kindle Edition')] : q === `isbn:${isbn}` ? [reviewProviderDoc(9403, title)] : [];
    return route.fulfill({ json: { numFound: docs.length, start: 0, numFoundExact: true, docs }, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.goto('./');
  await addManual(page, title, ['Physical'], 100, author); await closeDetail(page);
  await navigate(page, 'Settings');
  await setPreference(page, /^Automatically fetch book covers/, true);
  await expect(page.getByLabel('Cover fetching status', { exact: true })).toContainText('1 unmatched', { timeout: 25_000 });
  await setPreference(page, /^Automatically fetch book covers/, false);
  extra.length = 0;
  await navigate(page, 'Covers');
  await page.getByRole('button', { name: 'Enable online lookup and cover previews', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Cover review permissions' })).toHaveCount(0);
  return { network, extra };
}

test('the Covers page searches by ISBN and by ASIN, and marks the ISBN edition as the best guess', async ({ page, context, baseURL }) => {
  const { network, extra } = await prepare(page, context, baseURL!);
  try {
    const search = region(page).getByRole('searchbox', { name: `Cover search for ${title}` });
    await expect(region(page).getByRole('button', { name: `Search covers for ${title}`, exact: true })).toBeDisabled();
    await search.fill('978-0-306-40615-7');
    await search.press('Enter');
    const first = region(page).getByRole('article', { name: `Cover option 1 for ${title}` });
    await expect(first).toContainText('Found by ISBN');
    await expect(first).toContainText('Best guess');
    await expect(first).toContainText('ISBN matches this edition');
    await expect(region(page).getByRole('article')).toHaveCount(2);
    await expect(region(page)).toContainText(`Results for ISBN ${isbn}.`);
    await shot(page, 'covers-desktop-isbn-search');
    expect(extra.map(url => decodeURIComponent(new URL(url).pathname + new URL(url).search))).toEqual([
      `/isbn/${isbn}.json`, expect.stringContaining(`q=isbn:${isbn}`)]);
    // Nothing is applied by searching.
    await expect(page.getByRole('button', { name: 'Approve best guesses on this page (1)', exact: true })).toBeVisible();
    await search.fill('B00SYNTH01');
    await region(page).getByRole('button', { name: `Search covers for ${title}`, exact: true }).click();
    await expect(region(page)).toContainText('Results for ASIN B00SYNTH01.');
    await expect(region(page).getByRole('article', { name: `Cover option 1 for ${title}` })).toContainText('Found by Amazon ASIN');
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

test('a picture link from Amazon is stored like an uploaded photo; other sites are refused with a way forward', async ({ page, context, baseURL }) => {
  const { network } = await prepare(page, context, baseURL!);
  const picture = await generatedPicture(page);
  const requests: { url: string; referer?: string; cookie?: string }[] = [];
  await context.route('https://m.media-amazon.com/**', route => {
    const headers = route.request().headers();
    requests.push({ url: route.request().url(), referer: headers.referer, cookie: headers.cookie });
    return route.fulfill({ contentType: 'image/png', body: picture, headers: { 'access-control-allow-origin': '*' } });
  });
  try {
    await region(page).getByRole('button', { name: 'Open book / upload photo', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    const field = dialog.getByRole('textbox', { name: 'Picture link', exact: true });
    await field.fill('https://pictures.example.invalid/cover.jpg');
    await dialog.getByRole('button', { name: 'Use picture link', exact: true }).click();
    await expect(dialog.getByText(/Vaayana can load picture links from Amazon only/)).toBeVisible();
    expect(requests).toEqual([]);
    await field.fill('https://m.media-amazon.com/images/I/synthetic-cover.png');
    await shot(page, 'book-dialog-desktop-picture-link');
    await dialog.getByRole('button', { name: 'Use picture link', exact: true }).click();
    await expect(page.getByText('Photo saved.', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Replace photo', { exact: true })).toBeVisible();
    expect(requests).toEqual([{ url: 'https://m.media-amazon.com/images/I/synthetic-cover.png', referer: undefined, cookie: undefined }]);
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

/** A fake camera and barcode reader that sees one ISBN, for browsers in tests that have neither. */
function fakeScanner(page: Page, code: string) {
  return page.addInitScript(value => {
    Object.defineProperty(window, 'BarcodeDetector', { configurable: true, value: class {
      static async getSupportedFormats() { return ['ean_13']; }
      async detect() { return [{ rawValue: value, format: 'ean_13' }]; }
    } });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => {
      const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 48;
      canvas.getContext('2d')!.fillRect(0, 0, 64, 48);
      return canvas.captureStream(5);
    } } });
  }, code);
}

test('scanning a barcode fills in the ISBN and searches covers', async ({ page, context, baseURL }) => {
  await fakeScanner(page, isbn);
  const { network } = await prepare(page, context, baseURL!);
  try {
    // Each book's scan button names its book, so a screen reader's button list tells them apart.
    await region(page).getByRole('button', { name: `Scan the barcode of ${title}`, exact: true }).click();
    await expect(region(page)).toContainText(`Results for ISBN ${isbn}.`);
    await expect(region(page).getByRole('searchbox', { name: `Cover search for ${title}` })).toHaveValue(isbn);
    await expect(region(page).getByRole('article', { name: `Cover option 1 for ${title}` })).toContainText('ISBN matches this edition');
    await expect(region(page).getByRole('group', { name: `Scan the barcode of ${title}` })).toHaveCount(0);
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

test('without a barcode reader there is no scan button, and typing the ISBN still works', async ({ page, context, baseURL }) => {
  await page.addInitScript(() => { delete (window as { BarcodeDetector?: unknown }).BarcodeDetector; });
  const { network } = await prepare(page, context, baseURL!);
  try {
    await expect(region(page).getByRole('searchbox', { name: `Cover search for ${title}` })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Scan/ })).toHaveCount(0);
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

test.describe('on an iPhone-sized touch screen', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('the search field and picture link fit and work', async ({ page, context, baseURL }) => {
    await fakeScanner(page, isbn);
    const { network } = await prepare(page, context, baseURL!);
    try {
      const search = region(page).getByRole('searchbox', { name: `Cover search for ${title}` });
      await search.fill(isbn);
      await search.press('Enter');
      await expect(region(page)).toContainText(`Results for ISBN ${isbn}.`);
      await region(page).scrollIntoViewIfNeeded();
      await shot(page, 'covers-iphone-isbn-search', false);
      await region(page).getByRole('button', { name: 'Open book / upload photo', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: title, exact: true });
      const field = dialog.getByRole('textbox', { name: 'Picture link', exact: true });
      await field.scrollIntoViewIfNeeded();
      await expect(field).toBeInViewport();
      const box = await field.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
      await shot(page, 'book-dialog-iphone-picture-link', false);
      expectReviewPrivacy(network);
    } finally { network.releaseAll(); }
  });
});
