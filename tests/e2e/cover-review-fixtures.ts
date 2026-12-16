import { expect, type BrowserContext } from '@playwright/test';

/** Invented public-shaped provider data, never a saved personal library. */
export function reviewProviderDoc(coverId: number, title: string, extra: Record<string, unknown> = {}) {
  return {
    key: `/works/OL${coverId}W`,
    title,
    author_name: ['Synthetic Review Author'],
    cover_i: coverId,
    first_publish_year: 2024,
    edition_key: [`OL${coverId}M`],
    ...extra,
  };
}

export interface ReviewReply {
  docs?: unknown[];
  json?: unknown;
  status?: number;
  hold?: string;
}

interface ObservedRequest {
  url: string;
  method: string;
  body: string | null;
  referer?: string;
  startedAt: number;
}

// A 4x6 grey picture for Google covers (the app treats a 1-pixel picture as "no picture").
const generatedGoogleCover = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAGCAIAAABrW6giAAAADklEQVR4nGNoQAIMlHIAfJkkAYJY1OYAAAAASUVORK5CYII=', 'base64');
const generatedPixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

/**
 * Fail closed for every external request. The only provider replies and images
 * come from this fixture; held replies exercise cancellation/stale-response races.
 */
export async function mockReviewNetwork(
  context: BrowserContext,
  baseURL: string,
  respond: ReviewReply[] | ((url: URL, index: number) => ReviewReply),
  options: { holdImages?: boolean; missingImages?: number[]; googleItems?: unknown[] } = {},
) {
  const origin = new URL(baseURL).origin;
  const searches: ObservedRequest[] = [];
  // Free-text fallback searches, kept apart so the numbered replies still line up.
  const fallbacks: ObservedRequest[] = [];
  const images: ObservedRequest[] = [];
  // Google Books searches and pictures (only when the test gives googleItems).
  const googleSearches: ObservedRequest[] = [];
  const googleImages: ObservedRequest[] = [];
  const unexpected: string[] = [];
  const failed: string[] = [];
  const held = new Map<string, { promise: Promise<void>; resolve(): void }>();
  const released = new Set<string>();
  let releaseEverything = false;
  let activeSearches = 0;
  let maximumActiveSearches = 0;

  function wait(label: string) {
    if (releaseEverything || released.has(label)) return Promise.resolve();
    const pending = held.get(label);
    if (pending) return pending.promise;
    let resolve!: () => void;
    const promise = new Promise<void>(finish => { resolve = finish; });
    held.set(label, { promise, resolve });
    return promise;
  }

  function release(label: string) {
    const pending = held.get(label);
    if (!pending) throw new Error(`Synthetic review reply "${label}" is not pending`);
    released.add(label);
    held.delete(label);
    pending.resolve();
  }

  function releaseAll() {
    releaseEverything = true;
    for (const pending of held.values()) pending.resolve();
    held.clear();
  }

  context.on('requestfailed', request => {
    if (new URL(request.url()).origin !== origin) failed.push(request.url());
  });

  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) {
      // The barcode reader's WASM is allowed: it loads when the reader taps Scan. Any other WASM is the optional model.
      if (/semantic[.-]worker|\.onnx(?:$|\?)|\.wasm(?:$|\?)/.test(url.pathname) && !/\/zxing_reader-[\w-]+\.wasm$/.test(url.pathname)) {
        unexpected.push('optional-model-asset');
        return route.abort();
      }
      return route.continue();
    }

    const observed: ObservedRequest = {
      url: request.url(), method: request.method(), body: request.postData(),
      referer: request.headers().referer, startedAt: Date.now(),
    };
    if (request.method() !== 'GET' || request.postData() !== null) {
      unexpected.push('non-GET-provider-request');
      return route.abort();
    }

    if (options.googleItems && url.origin === 'https://www.googleapis.com' && url.pathname === '/books/v1/volumes') {
      googleSearches.push(observed);
      return route.fulfill({ json: { items: options.googleItems }, headers: { 'access-control-allow-origin': '*' } }).catch(() => {});
    }
    if (options.googleItems && url.origin === 'https://books.google.com' && url.pathname === '/books/content') {
      googleImages.push(observed);
      return route.fulfill({ contentType: 'image/png', body: generatedGoogleCover }).catch(() => {});
    }
    if (url.origin === 'https://covers.openlibrary.org') {
      const match = url.pathname.match(/^\/b\/id\/([1-9]\d*)-[SML]\.jpg$/);
      if (!match || Number(match[1]) > 1_000_000_000) {
        unexpected.push('invalid-cover-image-id');
        return route.abort();
      }
      images.push(observed);
      // Open Library answers a missing picture with a 404 that has no CORS header.
      if (options.missingImages?.includes(Number(match[1]))) return route.fulfill({ status: 404, body: 'Not found' }).catch(() => {});
      if (options.holdImages) await wait(`image-${images.length}`);
      return route.fulfill({
        contentType: 'image/png', body: generatedPixel,
        headers: { 'access-control-allow-origin': '*' },
      }).catch(() => { /* An intentionally revoked image request can already be gone. */ });
    }

    if (url.origin !== 'https://openlibrary.org' || url.pathname !== '/search.json') {
      unexpected.push(url.origin + url.pathname);
      return route.abort();
    }

    // The free-text fallback (no "title:" phrase) answers empty and stays out of the numbered replies.
    if (!(url.searchParams.get('q') ?? '').startsWith('title:')) {
      fallbacks.push(observed);
      return route.fulfill({ json: { numFound: 0, start: 0, numFoundExact: true, docs: [] }, headers: { 'access-control-allow-origin': '*' } }).catch(() => {});
    }
    const index = searches.length;
    searches.push(observed);
    const reply = typeof respond === 'function' ? respond(url, index) : respond[index];
    if (!reply) {
      unexpected.push('unexpected-extra-review-search');
      return route.abort();
    }
    activeSearches++;
    maximumActiveSearches = Math.max(maximumActiveSearches, activeSearches);
    try {
      if (reply.hold) await wait(reply.hold);
      const docs = reply.docs ?? [];
      await route.fulfill({
        status: reply.status ?? 200,
        json: reply.json ?? { numFound: docs.length, start: 0, numFoundExact: true, docs },
        headers: { 'access-control-allow-origin': '*' },
      }).catch(() => { /* An intentionally cancelled search can already be gone. */ });
    } finally { activeSearches--; }
  });

  return {
    searches, images, googleSearches, googleImages, unexpected, failed, release, releaseAll,
    heldLabels: () => [...held.keys()],
    maximumActiveSearches: () => maximumActiveSearches,
  };
}

export function expectReviewPrivacy(
  network: Awaited<ReturnType<typeof mockReviewNetwork>>,
  forbidden: string[] = [],
) {
  expect(network.unexpected).toEqual([]);
  for (const request of [...network.searches, ...network.images]) {
    expect(request.method).toBe('GET');
    expect(request.body).toBeNull();
    expect(request.referer).toBeUndefined();
    for (const marker of forbidden) {
      expect(request.url).not.toContain(marker);
      expect(request.url).not.toContain(encodeURIComponent(marker));
    }
  }
}
