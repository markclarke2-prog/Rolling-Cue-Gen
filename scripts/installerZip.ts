import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d = new Date()): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  const date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  return { time, date };
}

export interface ZipInputEntry {
  name: string;
  data: Buffer;
}

export function createZipBuffer(entries: ZipInputEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  const { time, date } = dosDateTime();

  // Build explicit directory entries so Windows Explorer and all unzip tools list folders cleanly
  const dirSet = new Set<string>();
  const normalizedFiles: { cleanName: string; data: Buffer }[] = [];
  for (const entry of entries) {
    const cleanName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanName || cleanName.endsWith('/')) continue;
    normalizedFiles.push({ cleanName, data: entry.data });
    const parts = cleanName.split('/');
    for (let i = 1; i < parts.length; i++) {
      dirSet.add(parts.slice(0, i).join('/') + '/');
    }
  }

  const orderedItems: { cleanName: string; data: Buffer; isDir: boolean }[] = [
    ...Array.from(dirSet)
      .sort((a, b) => a.localeCompare(b))
      .map((dirName) => ({ cleanName: dirName, data: Buffer.alloc(0), isDir: true })),
    ...normalizedFiles.map((f) => ({ cleanName: f.cleanName, data: f.data, isDir: false })),
  ];

  for (const item of orderedItems) {
    const nameBuf = Buffer.from(item.cleanName, 'utf8');
    const uncompressed = item.data;
    const method = item.isDir ? 0 : 8;
    const compressed = item.isDir ? uncompressed : zlib.deflateRawSync(uncompressed, { level: 6 });
    const crc = item.isDir ? 0 : crc32(uncompressed);
    const extAttr = item.isDir ? 0x10 : 0x20; // MS-DOS directory vs archive bit

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed (PKZIP 2.0)
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(compressed.length >>> 0, 18);
    local.writeUInt32LE(uncompressed.length >>> 0, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by (MS-DOS)
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8); // UTF-8
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(compressed.length >>> 0, 20);
    central.writeUInt32LE(uncompressed.length >>> 0, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(extAttr, 38);
    central.writeUInt32LE(offset >>> 0, 42);
    nameBuf.copy(central, 46);

    centralParts.push(central);
    offset += local.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(orderedItems.length, 8);
  eocd.writeUInt16LE(orderedItems.length, 10);
  eocd.writeUInt32LE(centralDir.length >>> 0, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function collectFiles(
  dir: string,
  zipPrefix: string,
  skipDirNames: Set<string>,
  skipRelPrefixes: string[],
  out: ZipInputEntry[]
) {
  if (!fs.existsSync(dir)) return;
  const items = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const item of items) {
    if (item.isDirectory()) {
      if (skipDirNames.has(item.name)) continue;
      const nextRel = `${zipPrefix}/${item.name}`;
      if (skipRelPrefixes.some((p) => nextRel.endsWith(p))) continue;
      collectFiles(
        path.join(dir, item.name),
        nextRel,
        skipDirNames,
        skipRelPrefixes,
        out
      );
    } else if (item.isFile()) {
      if (item.name === 'installer-kit.zip') continue;
      out.push({
        name: `${zipPrefix}/${item.name}`,
        data: fs.readFileSync(path.join(dir, item.name)),
      });
    }
  }
}

export function buildInstallerKitZip(rootDir: string, distDir: string): Buffer {
  const entries: ZipInputEntry[] = [];
  const topFolder = 'Rollin Cue Generator Installer';

  const installerDir = path.join(rootDir, 'windows-installer');
  collectFiles(
    installerDir,
    topFolder,
    new Set(['node_modules', 'output', 'app-dist', 'updates']),
    [],
    entries
  );

  collectFiles(
    distDir,
    `${topFolder}/app-dist`,
    new Set(),
    ['/app-dist/assets/aistudio', '/app-dist/updates'],
    entries
  );

  return createZipBuffer(entries);
}
