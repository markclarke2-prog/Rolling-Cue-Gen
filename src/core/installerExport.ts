import * as pako from 'pako';

export interface ExtractedZipFile {
  path: string;
  bytes: Uint8Array;
}

export function extractZipEntries(zipBytes: Uint8Array): ExtractedZipFile[] {
  const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  // Locate End of Central Directory (PK\x05\x06)
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBytes.length - 65557);
  for (let i = zipBytes.length - 22; i >= minOffset; i--) {
    if (
      zipBytes[i] === 0x50 &&
      zipBytes[i + 1] === 0x4b &&
      zipBytes[i + 2] === 0x05 &&
      zipBytes[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid installer archive (EOCD missing).');
  }

  const totalEntries = dv.getUint16(eocdOffset + 10, true);
  const cdOffset = dv.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  const out: ExtractedZipFile[] = [];

  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    const sig = dv.getUint32(ptr, true);
    if (sig !== 0x02014b50) {
      throw new Error('Corrupt central directory entry.');
    }

    const method = dv.getUint16(ptr + 10, true);
    const compressedSize = dv.getUint32(ptr + 20, true);
    const nameLen = dv.getUint16(ptr + 28, true);
    const extraLen = dv.getUint16(ptr + 30, true);
    const commentLen = dv.getUint16(ptr + 32, true);
    const localHeaderOffset = dv.getUint32(ptr + 42, true);

    const filename = decoder.decode(
      zipBytes.subarray(ptr + 46, ptr + 46 + nameLen)
    );
    ptr += 46 + nameLen + extraLen + commentLen;

    if (filename.endsWith('/')) continue;

    const localSig = dv.getUint32(localHeaderOffset, true);
    if (localSig !== 0x04034b50) {
      throw new Error(`Invalid local header for ${filename}`);
    }
    const localNameLen = dv.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = dv.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = zipBytes.subarray(dataStart, dataStart + compressedSize);

    let fileBytes: Uint8Array;
    if (method === 0) {
      fileBytes = new Uint8Array(rawSlice);
    } else if (method === 8) {
      fileBytes = pako.inflateRaw(rawSlice);
    } else {
      throw new Error(`Unsupported compression method ${method} for ${filename}`);
    }

    out.push({ path: filename, bytes: fileBytes });
  }

  return out;
}

export async function fetchInstallerZipBytes(): Promise<Uint8Array> {
  const res = await fetch(`/installer-kit.zip?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Could not fetch installer package (HTTP ${res.status}).`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length < 64 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error('Downloaded installer package is incomplete or not a valid ZIP archive.');
  }
  return bytes;
}

export async function downloadInstallerZip(): Promise<void> {
  const bytes = await fetchInstallerZipBytes();
  const blob = new Blob([new Uint8Array(bytes)], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Rollin-Cue-Generator-Installer.zip';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export async function placeInstallerFolderOnDesktop(
  onProgress?: (done: number, total: number, currentFile: string) => void
): Promise<{
  targetName: string;
  folderName: string;
  fileCount: number;
}> {
  const winAny = window as unknown as {
    showDirectoryPicker?: (opts?: unknown) => Promise<FileSystemDirectoryHandle>;
  };

  if (!winAny.showDirectoryPicker) {
    throw new Error('UNSUPPORTED_DIRECTORY_PICKER');
  }

  const rootDir = await winAny.showDirectoryPicker({
    id: 'desktop-installer',
    mode: 'readwrite',
    startIn: 'desktop',
  });

  const zipBytes = await fetchInstallerZipBytes();
  const entries = extractZipEntries(zipBytes);
  const dirCache = new Map<string, FileSystemDirectoryHandle>();
  dirCache.set('', rootDir);

  const ensureDir = async (parts: string[]): Promise<FileSystemDirectoryHandle> => {
    let cur = rootDir;
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      const cached = dirCache.get(acc);
      if (cached) {
        cur = cached;
      } else {
        cur = await cur.getDirectoryHandle(part, { create: true });
        dirCache.set(acc, cur);
      }
    }
    return cur;
  };

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const parts = entry.path.split('/').filter(Boolean);
    const filename = parts.pop();
    if (!filename) continue;
    const parentDir = await ensureDir(parts);
    const fileHandle = await parentDir.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(new Blob([new Uint8Array(entry.bytes)]));
    await writable.close();
    if (onProgress) onProgress(i + 1, entries.length, filename);
  }

  return {
    targetName: rootDir.name,
    folderName: 'Rollin Cue Generator Installer',
    fileCount: entries.length,
  };
}
