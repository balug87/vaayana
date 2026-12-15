import { COVER_PHOTO_LIMITS } from './cover-photo';
import { canUseNetwork, throwIfAborted } from './network';

/**
 * Picture links Vaayana may download. The browser only lets the app read a picture from another site
 * when that site allows it (CORS), and the app's security policy lists each site it may contact.
 * Amazon's picture servers allow it; most other sites do not. For those, copy the picture and paste it.
 * Keep this list in step with connect-src in vite.config.ts.
 */
export const COVER_LINK_HOSTS = ['m.media-amazon.com', 'images-na.ssl-images-amazon.com', 'images-eu.ssl-images-amazon.com'] as const;

export class CoverLinkError extends Error {}

/** Checks a pasted picture link. Returns the URL, or throws a CoverLinkError the reader can act on. */
export function checkCoverLink(value: string): URL {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new CoverLinkError('Paste a full picture link that starts with https://.'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new CoverLinkError('Paste a full picture link that starts with https://.');
  if (!(COVER_LINK_HOSTS as readonly string[]).includes(url.hostname)) {
    throw new CoverLinkError('Vaayana can load picture links from Amazon only. For other sites, copy the picture itself and paste it here, or save it and use Upload photo.');
  }
  return url;
}

/**
 * Downloads the picture at a checked link, as a file for normalizeCoverPhoto (the same path as Upload photo).
 * Sends no cookies or referrer. Gives up after 15 seconds.
 */
export async function downloadCoverLink(value: string, signal?: AbortSignal, fetcher: typeof fetch = (...args) => fetch(...args)): Promise<File> {
  const url = checkCoverLink(value);
  if (!canUseNetwork()) throw new CoverLinkError('Turn on online lookup in Settings, and connect, to load a picture link. You can still paste a copied picture.');
  throwIfAborted(signal);
  // One signal for the caller's cancel and the time limit (AbortSignal.any is missing on older iPhones).
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, 15_000);
  signal?.addEventListener('abort', stop, { once: true });
  let response: Response;
  try {
    response = await fetcher(url.href, { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new CoverLinkError('The picture could not be loaded. Check the link and your connection, or save the picture and use Upload photo.');
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
  if (!response.ok) throw new CoverLinkError(`The picture could not be loaded (${response.status}). Check the link, or save the picture and use Upload photo.`);
  const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) throw new CoverLinkError('This link is not a JPEG, PNG, or WebP picture.');
  const declared = Number(response.headers.get('content-length'));
  if (declared > COVER_PHOTO_LIMITS.sourceBytes) throw new CoverLinkError('This picture is larger than 10 MiB.');
  return new File([await readLimited(response, COVER_PHOTO_LIMITS.sourceBytes)], 'linked-cover', { type });
}

/** The first picture file in a paste, if any (for example a picture copied from a web page). */
export function pastedPicture(data: DataTransfer | null): File | undefined {
  for (const item of Array.from(data?.items ?? [])) {
    if (item.kind === 'file' && ['image/jpeg', 'image/png', 'image/webp'].includes(item.type)) return item.getAsFile() ?? undefined;
  }
  return undefined;
}

/** Reads a response body, stopping as soon as it passes limit bytes (a missing or wrong length header is not trusted). */
async function readLimited(response: Response, limit: number): Promise<Blob> {
  const tooLarge = () => new CoverLinkError('This picture is larger than 10 MiB.');
  if (!response.body) { const blob = await response.blob(); if (blob.size > limit) throw tooLarge(); return blob; }
  const reader = response.body.getReader(), chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) { await reader.cancel().catch(() => undefined); throw tooLarge(); }
    chunks.push(value as Uint8Array<ArrayBuffer>);
  }
  return new Blob(chunks);
}
