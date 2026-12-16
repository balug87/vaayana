import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkCoverLink, CoverLinkError, downloadCoverLink, pastedPicture } from './cover-link';
import { setNetworkPreferences } from './network';

const link = 'https://m.media-amazon.com/images/I/invented-cover.jpg';
const picture = (headers: Record<string, string> = { 'content-type': 'image/jpeg' }, status = 200, body = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])) =>
  vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status, headers }));
beforeEach(() => setNetworkPreferences({ onlineLookup: true, covers: true }));
afterEach(() => setNetworkPreferences({ onlineLookup: false, covers: false }));

describe('picture links', () => {
  it('accepts https links to Amazon picture servers only', () => {
    expect(checkCoverLink(` ${link} `).hostname).toBe('m.media-amazon.com');
    for (const bad of ['not a link', 'http://m.media-amazon.com/a.jpg', 'https://user:pw@m.media-amazon.com/a.jpg', 'javascript:alert(1)', 'data:image/png;base64,AAAA']) {
      expect(() => checkCoverLink(bad)).toThrow('starts with https://');
    }
    expect(() => checkCoverLink('https://pictures.example.invalid/cover.jpg')).toThrow('copy the picture itself and paste it');
  });
  it('downloads without cookies, referrer or redirects, as a file for the upload path', async () => {
    const fetcher = picture();
    const file = await downloadCoverLink(link, undefined, fetcher);
    expect(file).toBeInstanceOf(File);
    expect(file.type).toBe('image/jpeg');
    expect(file.size).toBe(4);
    expect(fetcher).toHaveBeenCalledWith(link, expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' }));
  });
  it('refuses offline, failed, non-picture and oversized replies with a message the reader can act on', async () => {
    setNetworkPreferences({ onlineLookup: false, covers: false });
    const offline = picture();
    await expect(downloadCoverLink(link, undefined, offline)).rejects.toThrow('Turn on online lookup');
    expect(offline).not.toHaveBeenCalled();
    setNetworkPreferences({ onlineLookup: true, covers: true });
    await expect(downloadCoverLink(link, undefined, picture({ 'content-type': 'image/jpeg' }, 404))).rejects.toThrow('(404)');
    await expect(downloadCoverLink(link, undefined, picture({ 'content-type': 'text/html' }))).rejects.toThrow('not a JPEG, PNG, or WebP');
    await expect(downloadCoverLink(link, undefined, picture({ 'content-type': 'image/svg+xml' }))).rejects.toThrow('not a JPEG, PNG, or WebP');
    await expect(downloadCoverLink(link, undefined, picture({ 'content-type': 'image/png', 'content-length': String(11 * 1024 * 1024) }))).rejects.toThrow('larger than 10 MiB');
    await expect(downloadCoverLink(link, undefined, vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch')))).rejects.toBeInstanceOf(CoverLinkError);
  });
  it('stops reading a body larger than 10 MiB even without a length header', async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(1024 * 1024)); } });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { headers: { 'content-type': 'image/jpeg' } }));
    await expect(downloadCoverLink(link, undefined, fetcher)).rejects.toThrow('larger than 10 MiB');
    expect(pulled).toBeLessThan(14);
  });
  it('passes on a cancel from the caller', async () => {
    const controller = new AbortController(); controller.abort();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => { if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError'); return new Response(); });
    await expect(downloadCoverLink(link, controller.signal, fetcher)).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('finds a pasted picture file, and ignores pasted text', () => {
    const file = new File([new Uint8Array([1])], 'copied.png', { type: 'image/png' });
    const data = (items: unknown[]) => ({ items }) as unknown as DataTransfer;
    expect(pastedPicture(data([{ kind: 'string', type: 'text/plain' }, { kind: 'file', type: 'image/png', getAsFile: () => file }]))).toBe(file);
    expect(pastedPicture(data([{ kind: 'file', type: 'image/gif', getAsFile: () => file }]))).toBeUndefined();
    expect(pastedPicture(null)).toBeUndefined();
  });
});
