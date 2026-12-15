import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

/**
 * Builds the invented Amazon "Request your data" ZIP from the committed folders at test time, so no
 * binary archive lives in the repository (the repository ignores *.zip). The nested ZIP mirrors how
 * Amazon sometimes packs a dataset as its own archive inside the download.
 */
function zip(entries: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8'), compressed = deflateRawSync(data), crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, compressed); centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + compressed.length;
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
function folder(root: string): { name: string; data: Buffer }[] {
  const walk = (dir: string): string[] => readdirSync(dir).sort().flatMap((entry) => statSync(join(dir, entry)).isDirectory() ? walk(join(dir, entry)) : [join(dir, entry)]);
  return walk(root).map((path) => ({ name: relative(root, path).split('\\').join('/'), data: readFileSync(path) }));
}
export function amazonExportZip(): Buffer {
  const fixtures = fileURLToPath(new URL('.', import.meta.url));
  const nested = zip(folder(join(fixtures, 'amazon-export-nested')));
  return zip([...folder(join(fixtures, 'amazon-export')), { name: 'Kindle/Kindle.Devices.ReadingSession.zip', data: nested }]);
}
