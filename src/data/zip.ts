import { assert } from './validation';

/** Bounded reading: archives can be large, so only the directory and the requested entries are read. */
export const ZIP_LIMITS = { entries: 100_000, entryBytes: 64 * 1024 * 1024, nameLength: 4_096 } as const;

export interface ZipEntry {
  name: string;
  method: number;
  encrypted: boolean;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
}
export interface ZipArchive { blob: Blob; entries: ZipEntry[]; }

const bytes = async (blob: Blob, start: number, end: number) => new Uint8Array(await blob.slice(start, end).arrayBuffer());
const decoder = new TextDecoder('utf-8');
const latin = new TextDecoder('latin1');

/** True when the blob starts like a ZIP archive (EPUB, Amazon export). */
export async function looksLikeZip(blob: Blob): Promise<boolean> {
  const head = await bytes(blob, 0, 4);
  return head.length === 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
}

export async function openZip(blob: Blob): Promise<ZipArchive> {
  const tailStart = Math.max(0, blob.size - (22 + 65_535));
  const tail = await bytes(blob, tailStart, blob.size);
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let offset = tail.length - 22; offset >= 0; offset--) if (view.getUint32(offset, true) === 0x06054b50) { eocd = offset; break; }
  assert(eocd >= 0, 'This file is not a readable ZIP archive.');
  let count = view.getUint16(eocd + 10, true);
  let directorySize = view.getUint32(eocd + 12, true);
  let directoryOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    // ZIP64: very large exports. The locator sits immediately before the classic end record.
    assert(eocd >= 20 && view.getUint32(eocd - 20, true) === 0x07064b50, 'This ZIP archive uses an unsupported layout.');
    const recordOffset = Number(view.getBigUint64(eocd - 12, true));
    const record = await bytes(blob, recordOffset, recordOffset + 56);
    const recordView = new DataView(record.buffer, record.byteOffset, record.byteLength);
    assert(record.length === 56 && recordView.getUint32(0, true) === 0x06064b50, 'This ZIP archive uses an unsupported layout.');
    count = Number(recordView.getBigUint64(32, true));
    directorySize = Number(recordView.getBigUint64(40, true));
    directoryOffset = Number(recordView.getBigUint64(48, true));
  }
  assert(count <= ZIP_LIMITS.entries, 'This archive has too many files to read.');
  assert(directoryOffset + directorySize <= blob.size, 'This ZIP archive is incomplete.');
  const directory = await bytes(blob, directoryOffset, directoryOffset + directorySize);
  const dir = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
  const entries: ZipEntry[] = [];
  for (let offset = 0, index = 0; index < count; index++) {
    assert(offset + 46 <= directory.length && dir.getUint32(offset, true) === 0x02014b50, 'This ZIP archive directory is damaged.');
    const flags = dir.getUint16(offset + 8, true);
    const nameLength = dir.getUint16(offset + 28, true), extraLength = dir.getUint16(offset + 30, true), commentLength = dir.getUint16(offset + 32, true);
    assert(nameLength <= ZIP_LIMITS.nameLength && offset + 46 + nameLength + extraLength + commentLength <= directory.length, 'This ZIP archive directory is damaged.');
    const rawName = directory.subarray(offset + 46, offset + 46 + nameLength);
    let compressedSize = dir.getUint32(offset + 20, true), size = dir.getUint32(offset + 24, true), localHeaderOffset = dir.getUint32(offset + 42, true);
    for (let extra = offset + 46 + nameLength; extra + 4 <= offset + 46 + nameLength + extraLength;) {
      const id = dir.getUint16(extra, true), length = dir.getUint16(extra + 2, true);
      if (id === 0x0001) {
        let field = extra + 4;
        if (size === 0xffffffff) { size = Number(dir.getBigUint64(field, true)); field += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = Number(dir.getBigUint64(field, true)); field += 8; }
        if (localHeaderOffset === 0xffffffff) localHeaderOffset = Number(dir.getBigUint64(field, true));
      }
      extra += 4 + length;
    }
    entries.push({ name: (flags & 0x800 ? decoder : latin).decode(rawName).replace(/\\/g, '/'), method: dir.getUint16(offset + 10, true),
      encrypted: (flags & 1) === 1, compressedSize, size, localHeaderOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return { blob, entries };
}

export function findEntry(archive: ZipArchive, name: string): ZipEntry | undefined {
  const wanted = name.replace(/^\/+/, '');
  return archive.entries.find((entry) => entry.name === wanted) ?? archive.entries.find((entry) => entry.name.toLowerCase() === wanted.toLowerCase());
}

/** Reads one entry, refusing encrypted entries and anything that inflates past the limit. */
export async function readEntry(archive: ZipArchive, entry: ZipEntry, limit: number = ZIP_LIMITS.entryBytes): Promise<Uint8Array> {
  assert(!entry.encrypted, `${entry.name} is encrypted.`);
  assert(entry.size <= limit && entry.compressedSize <= archive.blob.size, `${entry.name} is too large to read.`);
  const header = await bytes(archive.blob, entry.localHeaderOffset, entry.localHeaderOffset + 30);
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  assert(header.length === 30 && view.getUint32(0, true) === 0x04034b50, `${entry.name} could not be read from the archive.`);
  const start = entry.localHeaderOffset + 30 + view.getUint16(26, true) + view.getUint16(28, true);
  const compressed = archive.blob.slice(start, start + entry.compressedSize);
  if (entry.method === 0) return new Uint8Array(await compressed.arrayBuffer());
  assert(entry.method === 8, `${entry.name} uses an unsupported compression method.`);
  const reader = compressed.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) { await reader.cancel(); throw new Error(`${entry.name} is too large to read.`); }
    chunks.push(value);
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
  return output;
}
export const readText = async (archive: ZipArchive, entry: ZipEntry, limit?: number) => decoder.decode(await readEntry(archive, entry, limit));
