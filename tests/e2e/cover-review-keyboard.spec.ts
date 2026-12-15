import { expect, test, type Page } from '@playwright/test';
import { addManual, closeDetail, navigate, setPreference } from './helpers';
import { expectReviewPrivacy, mockReviewNetwork, reviewProviderDoc } from './cover-review-fixtures';

// Invented books and provider replies only. No real provider traffic.
test.use({ serviceWorkers: 'block', trace: 'off', screenshot: 'off', video: 'off' });
test.setTimeout(90_000);

const author = 'Synthetic Review Author';
const alpha = 'Synthetic Keys Alpha', beta = 'Synthetic Keys Beta', gamma = 'Synthetic Keys Gamma';
const region = (page: Page, title: string) => page.getByRole('region', { name: `Cover review for ${title}`, exact: true });
/** Set LOW5_SCREENSHOTS to a folder to save review screenshots for the pull request. */
// Touch screens get a viewport shot: a full-page shot resizes the page and drops the touch emulation.
const shot = async (page: Page, name: string, fullPage = true) => {
  if (process.env.LOW5_SCREENSHOTS) await page.screenshot({ path: `${process.env.LOW5_SCREENSHOTS}/${name}.png`, fullPage });
};

/** Three unmatched books; the manual search then gives Alpha and Gamma an exact match and Beta only near-misses. */
async function prepare(page: Page, context: Parameters<typeof mockReviewNetwork>[0], baseURL: string) {
  let manual = false;
  const network = await mockReviewNetwork(context, baseURL, (url) => {
    const q = url.searchParams.get('q') ?? '';
    if (!manual) return { docs: [] };
    if (q.includes(alpha)) return { docs: [reviewProviderDoc(9101, alpha), reviewProviderDoc(9102, `${alpha}: A Different Volume 2`)] };
    if (q.includes(beta)) return { docs: [reviewProviderDoc(9201, `${beta} Companion`), reviewProviderDoc(9202, `${beta} Workbook`)] };
    return { docs: [reviewProviderDoc(9301, gamma)] };
  });
  await page.goto('./');
  for (const title of [alpha, beta, gamma]) { await addManual(page, title, ['Physical'], 100, author); await closeDetail(page); }
  await navigate(page, 'Settings');
  await setPreference(page, /^Automatically fetch book covers/, true);
  await expect(page.getByLabel('Cover fetching status', { exact: true })).toContainText('3 unmatched', { timeout: 25_000 });
  await setPreference(page, /^Automatically fetch book covers/, false);
  manual = true;
  await navigate(page, 'Covers');
  await page.getByRole('button', { name: 'Enable online lookup and cover previews', exact: true }).click();
  await page.getByRole('button', { name: 'Find options for these books', exact: true }).click();
  await expect(page.getByLabel('Cover review status', { exact: true })).toContainText('checks finished');
  await expect(region(page, gamma).getByRole('article')).toHaveCount(1);
  return network;
}

test('bulk approve shows the best guesses, needs a confirm, and the whole batch can be undone', async ({ page, context, baseURL }) => {
  const network = await prepare(page, context, baseURL!);
  try {
    // Best guesses are marked with the reason, and nothing is applied yet.
    await expect(region(page, alpha).getByRole('article', { name: `Cover option 1 for ${alpha}` })).toContainText('Best guess');
    await expect(region(page, beta).getByText('Best guess')).toHaveCount(0);
    await expect(page.getByLabel('Keyboard shortcuts')).toBeVisible();
    await shot(page, 'covers-desktop-best-guess');
    const bulk = page.getByRole('button', { name: 'Approve best guesses on this page (2)', exact: true });
    await bulk.click();
    const confirm = page.getByRole('group', { name: 'Confirm approving best guesses' });
    await expect(confirm.getByRole('listitem')).toHaveText([`${alpha}: Title and author match (Open Library work cover)`, `${gamma}: Title and author match (Open Library work cover)`]);
    await expect(confirm.getByRole('button', { name: 'Approve 2 covers', exact: true })).toBeFocused();
    await shot(page, 'covers-desktop-bulk-confirm');
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(region(page, alpha)).toBeVisible();
    await bulk.click();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Cover review status', { exact: true })).toContainText('Approved 2 covers.');
    await expect(region(page, alpha)).toHaveCount(0);
    await expect(region(page, gamma)).toHaveCount(0);
    await expect(region(page, beta)).toBeVisible();
    await shot(page, 'covers-desktop-bulk-undo');
    await page.getByRole('button', { name: 'Undo 2 approvals', exact: true }).click();
    await expect(page.getByLabel('Cover review status', { exact: true })).toContainText('2 books are back in review');
    await expect(region(page, alpha).getByRole('article')).toHaveCount(2);
    await expect(region(page, gamma).getByRole('article')).toHaveCount(1);
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

test('keyboard review: next, pick, approve, skip and undo without the mouse', async ({ page, context, baseURL }) => {
  const network = await prepare(page, context, baseURL!);
  try {
    // Keys do nothing until a book has focus; Tab reaches the first book's controls.
    await page.keyboard.press('j');
    await expect(region(page, beta)).not.toBeFocused();
    await region(page, alpha).getByRole('button', { name: 'Open book / upload photo', exact: true }).focus();
    await page.keyboard.press('j');
    await expect(region(page, beta)).toBeFocused();
    await page.keyboard.press('k');
    await expect(region(page, alpha)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(region(page, beta)).toBeFocused();
    // Beta has no best guess; 2 picks its second option and A approves it.
    await page.keyboard.press('2');
    await expect(region(page, beta).getByRole('article', { name: `Cover option 2 for ${beta}` })).toHaveClass(/is-chosen/);
    await page.keyboard.press('a');
    await expect(region(page, beta)).toHaveCount(0);
    // Gamma moves up into Beta's place and keeps focus.
    await expect(region(page, gamma)).toBeFocused();
    await page.keyboard.press('k');
    await expect(region(page, alpha)).toBeFocused();
    await page.keyboard.press('a');
    await expect(region(page, alpha)).toHaveCount(0);
    // Gamma moves up and keeps focus; U undoes the approval once it has finished.
    await expect(region(page, gamma)).toBeFocused();
    await expect(page.getByRole('button', { name: 'Undo approval', exact: true })).toBeEnabled();
    await page.keyboard.press('u');
    await expect(region(page, alpha)).toBeVisible();
    await expect(page.getByLabel('Cover review status', { exact: true })).toContainText('1 book is back in review');
    // S skips the focused book.
    await region(page, gamma).focus();
    await page.keyboard.press('s');
    await expect(region(page, gamma)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Skipped (1)', exact: true })).toBeVisible();
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

test('review keys do nothing while the book dialog is open on top of the Covers page', async ({ page, context, baseURL }) => {
  const network = await prepare(page, context, baseURL!);
  try {
    await region(page, alpha).getByRole('button', { name: 'Open book / upload photo', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: alpha, exact: true });
    await expect(dialog).toBeVisible();
    // Focus a button inside the dialog, then press every review key.
    await dialog.getByRole('button', { name: 'Find cover', exact: true }).focus();
    for (const key of ['j', 'k', 'ArrowDown', '1', '2', 'a', 's', 'u']) await page.keyboard.press(key);
    await expect(dialog.getByRole('button', { name: 'Find cover', exact: true })).toBeFocused();
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
    // Nothing behind the dialog was picked, approved or skipped.
    await expect(page.getByRole('button', { name: 'Skipped (0)', exact: true })).toBeVisible();
    await expect(page.getByLabel('Cover review status', { exact: true })).not.toContainText(/approved|skipped/i);
    for (const title of [alpha, beta, gamma]) await expect(region(page, title)).toBeVisible();
    await expect(region(page, alpha).locator('.is-chosen')).toHaveCount(1); // Still the best guess, not option 2.
    await expect(region(page, alpha).getByRole('article', { name: `Cover option 1 for ${alpha}` })).toHaveClass(/is-chosen/);
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});

test.describe('on an iPhone-sized touch screen', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('key hints are hidden, and the best guess and bulk approve stay reachable', async ({ page, context, baseURL }) => {
  const network = await prepare(page, context, baseURL!);
  try {
    await expect(page.getByLabel('Keyboard shortcuts')).toBeHidden();
    await expect(region(page, alpha).getByRole('article', { name: `Cover option 1 for ${alpha}` })).toContainText('Best guess');
    await expect(page.getByRole('button', { name: 'Approve best guesses on this page (2)', exact: true })).toBeVisible();
    await region(page, alpha).scrollIntoViewIfNeeded();
    await shot(page, 'covers-iphone-best-guess', false);
    expectReviewPrivacy(network);
  } finally { network.releaseAll(); }
});
});
