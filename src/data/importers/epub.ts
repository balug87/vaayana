import type { UploadedCover } from '../../domain/types';
import { bytesToBase64, COVER_LIMITS, validateCoverJpeg } from '../cover-validation';
import { cleanIsbn, titleKey, type ExternalBook } from '../library-import';
import { findAll, parseXml, textOf, type XmlElement } from '../xml';
import { findEntry, openZip, readEntry, readText } from '../zip';

/** Turns any picture into a small, metadata-free JPEG. The browser passes its canvas normaliser. */
export type CoverPreparer = (image: Blob) => Promise<Blob>;
export interface EpubResult { book?: ExternalBook; warning?: string; }

const AUTHOR_ROLES = new Set(['aut', 'author']);
const plain = (value: string) => value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const resolve = (base: string, href: string) => {
  const parts = (base.includes('/') ? base.slice(0, base.lastIndexOf('/') + 1) : '').concat(href.split('#')[0]).split('/');
  const out: string[] = [];
  for (const part of parts) { if (part === '..') out.pop(); else if (part && part !== '.') out.push(part); }
  try { return decodeURIComponent(out.join('/')); } catch { return out.join('/'); }
};

async function coverFrom(archive: Awaited<ReturnType<typeof openZip>>, path: string, prepare?: CoverPreparer): Promise<UploadedCover | undefined> {
  if (!prepare) return undefined;
  const entry = findEntry(archive, path);
  if (!entry || entry.encrypted) return undefined;
  const image = await readEntry(archive, entry, COVER_LIMITS.inputBytes);
  const jpeg = new Uint8Array(await (await prepare(new Blob([image.buffer as ArrayBuffer]))).arrayBuffer());
  const { width, height } = validateCoverJpeg(jpeg);
  return { mime: 'image/jpeg', width, height, byteLength: jpeg.length, jpegBase64: bytesToBase64(jpeg) };
}

function coverPath(metadata: XmlElement | undefined, manifest: XmlElement[]): string | undefined {
  const images = manifest.filter((item) => /^image\//.test(item.attributes['media-type'] ?? ''));
  const epub3 = images.find((item) => (item.attributes.properties ?? '').split(/\s+/).includes('cover-image'));
  const metaId = metadata && findAll(metadata, 'meta').find((meta) => meta.attributes.name === 'cover')?.attributes.content;
  const epub2 = metaId ? images.find((item) => item.attributes.id === metaId) : undefined;
  const guess = images.find((item) => /cover/i.test(`${item.attributes.id ?? ''} ${item.attributes.href ?? ''}`));
  return (epub3 ?? epub2 ?? guess)?.attributes.href;
}

/** Reads title, creators, ISBNs, language and the embedded cover from an EPUB 2 or 3 package. */
export async function parseEpub(name: string, blob: Blob, prepare?: CoverPreparer): Promise<EpubResult> {
  let archive;
  try { archive = await openZip(blob); } catch { return { warning: `${name} is not a readable EPUB and was skipped.` }; }
  const container = findEntry(archive, 'META-INF/container.xml');
  if (!container) return { warning: `${name} has no EPUB package description and was skipped.` };
  let packagePath: string | undefined, opf: XmlElement;
  try {
    packagePath = findAll(parseXml(await readText(archive, container, 1024 * 1024)), 'rootfile')[0]?.attributes['full-path'];
    const packageEntry = packagePath ? findEntry(archive, packagePath) : undefined;
    if (!packagePath || !packageEntry) return { warning: `${name} has no EPUB package file and was skipped.` };
    opf = parseXml(await readText(archive, packageEntry, 4 * 1024 * 1024));
  } catch { return { warning: `${name} has an unreadable EPUB package file and was skipped.` }; }
  const metadata = findAll(opf, 'metadata')[0];
  if (!metadata) return { warning: `${name} has no book details and was skipped.` };
  const refinements = new Map<string, Record<string, string>>();
  for (const meta of findAll(metadata, 'meta')) {
    const target = meta.attributes.refines?.replace(/^#/, ''), property = meta.attributes.property;
    if (target && property) refinements.set(target, { ...refinements.get(target), [property]: textOf(meta) });
  }
  const dc = (element: string) => findAll(metadata, element);
  const titles = dc('title');
  const title = textOf(titles.find((item) => refinements.get(item.attributes.id ?? '')?.['title-type'] === 'main') ?? titles[0] ?? { name: '', attributes: {}, children: [], text: '' });
  if (!title) return { warning: `${name} has no title and was skipped.` };
  const creators = dc('creator').filter((creator) => {
    const role = (creator.attributes.role ?? refinements.get(creator.attributes.id ?? '')?.role ?? '').toLowerCase();
    return !role || AUTHOR_ROLES.has(role);
  }).map(textOf).filter(Boolean);
  const identifiers = dc('identifier');
  const isbns = [...new Set(identifiers.flatMap((identifier) => {
    const value = textOf(identifier);
    const scheme = (identifier.attributes.scheme ?? '').toLowerCase();
    const candidate = /^urn:isbn:/i.test(value) ? value.slice(9) : scheme === 'isbn' || /^[\d\s-]{10,17}X?$/i.test(value) ? value : undefined;
    const isbn = candidate ? cleanIsbn(candidate) : undefined;
    return isbn ? [isbn] : [];
  }))];
  const uniqueId = identifiers.find((identifier) => identifier.attributes.id && identifier.attributes.id === opf.children[0]?.attributes['unique-identifier']) ?? identifiers[0];
  const language = textOf(dc('language')[0] ?? { name: '', attributes: {}, children: [], text: '' });
  const publisher = textOf(dc('publisher')[0] ?? { name: '', attributes: {}, children: [], text: '' });
  const date = textOf(dc('date')[0] ?? { name: '', attributes: {}, children: [], text: '' }).slice(0, 10);
  const description = plain(textOf(dc('description')[0] ?? { name: '', attributes: {}, children: [], text: '' }));
  const subjects = dc('subject').map(textOf).filter(Boolean).slice(0, 50);
  const manifest = findAll(opf, 'item');
  let cover: UploadedCover | undefined, warning: string | undefined;
  const href = coverPath(metadata, manifest);
  if (href) {
    try { cover = await coverFrom(archive, resolve(packagePath, href), prepare); }
    catch { warning = `The cover in ${name} could not be read, so it was left out.`; }
  }
  const key = isbns[0] ? `epub:isbn:${isbns[0]}` : uniqueId && textOf(uniqueId) ? `epub:id:${textOf(uniqueId)}` : `epub:title:${titleKey(title)}|${creators.join(';')}`;
  return {
    warning,
    book: {
      key, title, authors: creators, isbns, format: 'digital', ...(cover ? { cover } : {}),
      metadata: {
        ...(language ? { language: language.slice(0, 500) } : {}), ...(publisher ? { publisher: publisher.slice(0, 500) } : {}),
        ...(/^\d{4}/.test(date) ? { publishedDate: date } : {}), ...(description ? { description: description.slice(0, 20_000) } : {}),
        ...(subjects.length ? { subjects } : {}),
      },
    },
  };
}
