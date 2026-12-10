/**
 * Cross-platform Engine DJ database auto-locator:
 * 1. Desktop (Electron): scans Windows/OneDrive/Documents & drive letters D:..Z:
 *    for Engine Library/Database2/m.db and provides direct disk read/write + audio lookup.
 * 2. Browser / PWA: uses File System Access API + IndexedDB handle persistence so
 *    selecting Music or Engine Library auto-locates Database2/m.db, indexes audio,
 *    and reconnects automatically on future launches.
 */

export interface FoundDesktopLibrary {
  dbPath: string;
  libraryRoot: string;
  size: number;
  mtimeMs: number;
}

export interface DesktopDbReadResult {
  dbPath: string;
  libraryRoot: string;
  bytes: Uint8Array;
}

export interface DesktopTrackAudioResult {
  bytes: Uint8Array;
  mimeType: string;
  fullPath: string;
}

export type DesktopFolderBrowseResult =
  | {
      kind: 'library';
      folderPath: string;
      dbPath: string;
      libraryRoot: string;
      bytes: Uint8Array;
    }
  | {
      kind: 'folder';
      folderPath: string;
    };

export interface ElectronEngineAPI {
  isDesktop: boolean;
  findLibraries: () => Promise<FoundDesktopLibrary[]>;
  browseDb: (defaultPath?: string) => Promise<DesktopDbReadResult | null>;
  browseFolder?: (defaultPath?: string) => Promise<DesktopFolderBrowseResult | null>;
  readDb: (dbPath: string) => Promise<DesktopDbReadResult>;
  writeDb: (
    dbPath: string,
    bytes: Uint8Array,
    backupFilename?: string,
    backupBytes?: Uint8Array
  ) => Promise<{ ok: boolean; backupPath?: string }>;
  readTrackAudio: (
    libraryRoot: string,
    trackPath: string
  ) => Promise<DesktopTrackAudioResult | null>;
  browseUpdateFolder?: (defaultPath?: string) => Promise<string | null>;
  browseUpdateFile?: (defaultPath?: string) => Promise<{
    localPath: string;
    folderPath: string;
    rawJson: string;
    installerPath: string;
    installerName: string;
    installerSha256: string;
    extractedVersion?: string;
    standaloneFile?: boolean;
  } | null>;
  ensureDefaultUpdateFolder?: () => Promise<{ folderPath: string; created: boolean }>;
  createUpdateFolder?: (targetPath?: string) => Promise<{ folderPath: string; created: boolean } | null>;
  findUpdateInFolder?: (folderPath?: string) => Promise<{
    checkedFolder: string;
    candidates: {
      localPath: string;
      folderPath: string;
      rawJson: string;
      installerPath: string;
      installerName: string;
      installerSha256: string;
      extractedVersion?: string;
      standaloneFile?: boolean;
    }[];
  }>;
  runUpdateInstaller?: (
    installerPath: string
  ) => Promise<{ ok: boolean; launched: boolean; error?: string }>;
}

declare global {
  interface Window {
    electronAPI?: ElectronEngineAPI;
  }
}

export function isDesktopApp(): boolean {
  return Boolean(typeof window !== 'undefined' && window.electronAPI?.isDesktop);
}

export async function findDesktopLibraries(): Promise<FoundDesktopLibrary[]> {
  if (!window.electronAPI) return [];
  return window.electronAPI.findLibraries();
}

export async function browseDesktopDb(
  defaultPath?: string
): Promise<DesktopDbReadResult | null> {
  if (!window.electronAPI) return null;
  return window.electronAPI.browseDb(defaultPath);
}

export async function browseDesktopFolder(
  defaultPath?: string
): Promise<DesktopFolderBrowseResult | null> {
  if (!window.electronAPI?.browseFolder) return null;
  return window.electronAPI.browseFolder(defaultPath);
}

export async function readDesktopDb(
  dbPath: string
): Promise<DesktopDbReadResult | null> {
  if (!window.electronAPI) return null;
  return window.electronAPI.readDb(dbPath);
}

export async function writeDesktopDb(
  dbPath: string,
  bytes: Uint8Array,
  backupFilename?: string,
  backupBytes?: Uint8Array
): Promise<{ ok: boolean; backupPath?: string }> {
  if (!window.electronAPI) {
    return { ok: false };
  }
  return window.electronAPI.writeDb(dbPath, bytes, backupFilename, backupBytes);
}

export async function readDesktopTrackAudio(
  libraryRoot: string,
  trackPath: string
): Promise<DesktopTrackAudioResult | null> {
  if (!window.electronAPI) return null;
  return window.electronAPI.readTrackAudio(libraryRoot, trackPath);
}

// ---------------------------------------------------------------- Browser File System Access & IndexedDB

export interface FileHandleWithPerm extends FileSystemFileHandle {
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
}

export interface DirHandleWithPerm extends FileSystemDirectoryHandle {
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
}

export interface BrowserLocatedLibrary {
  displayPath: string;
  dbHandle: FileHandleWithPerm;
  dbDirHandle: DirHandleWithPerm | null;
  libraryDirHandle: DirHandleWithPerm | null;
  audioByRelPath: Map<string, FileHandleWithPerm>;
  audioByName: Map<string, FileHandleWithPerm>;
}

interface SavedHandleRecord {
  id: string;
  displayPath: string;
  dbHandle: FileHandleWithPerm;
  dbDirHandle: DirHandleWithPerm | null;
  libraryDirHandle: DirHandleWithPerm | null;
}

const IDB_NAME = 'rollin-cue-locator';
const IDB_STORE = 'handles';
const IDB_KEY = 'last-library';
const IDB_UPDATE_KEY = 'update-folder';

const AUDIO_EXTS = ['.mp3', '.flac', '.wav', '.m4a', '.aac', '.aiff', '.aif', '.ogg', '.opus'];

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.cache',
  'windows',
  'program files',
  'program files (x86)',
  '$recycle.bin',
  'system volume information',
  'appdata',
]);

function openLocatorIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveLocatedHandles(record: {
  displayPath: string;
  dbHandle: FileSystemFileHandle;
  dbDirHandle?: FileSystemDirectoryHandle | null;
  libraryDirHandle?: FileSystemDirectoryHandle | null;
}): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openLocatorIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({
        id: IDB_KEY,
        displayPath: record.displayPath,
        dbHandle: record.dbHandle,
        dbDirHandle: record.dbDirHandle || null,
        libraryDirHandle: record.libraryDirHandle || null,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore storage quota / private browsing errors
  }
}

export async function loadSavedHandles(): Promise<SavedHandleRecord | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await openLocatorIdb();
    const res = await new Promise<SavedHandleRecord | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve((req.result as SavedHandleRecord) || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return res;
  } catch {
    return null;
  }
}

export async function clearSavedHandles(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openLocatorIdb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function saveUpdateFolderHandle(
  displayPath: string,
  dirHandle: FileSystemDirectoryHandle
): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openLocatorIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({
        id: IDB_UPDATE_KEY,
        displayPath,
        dirHandle,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function loadUpdateFolderHandle(): Promise<{
  displayPath: string;
  dirHandle: DirHandleWithPerm;
} | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await openLocatorIdb();
    const res = await new Promise<{
      id: string;
      displayPath: string;
      dirHandle: DirHandleWithPerm;
    } | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_UPDATE_KEY);
      req.onsuccess = () =>
        resolve(
          (req.result as {
            id: string;
            displayPath: string;
            dirHandle: DirHandleWithPerm;
          }) || null
        );
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!res || !res.dirHandle) return null;
    return { displayPath: res.displayPath, dirHandle: res.dirHandle };
  } catch {
    return null;
  }
}

export async function clearUpdateFolderHandle(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openLocatorIdb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_UPDATE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // ignore
  }
}

async function getSubDir(
  parent: DirHandleWithPerm,
  name: string
): Promise<DirHandleWithPerm | null> {
  try {
    return (await parent.getDirectoryHandle(name)) as DirHandleWithPerm;
  } catch {
    return null;
  }
}

async function getFileInDir(
  dir: DirHandleWithPerm,
  name: string
): Promise<FileHandleWithPerm | null> {
  try {
    return (await dir.getFileHandle(name)) as FileHandleWithPerm;
  } catch {
    return null;
  }
}

export async function indexAudioHandles(
  rootDir: DirHandleWithPerm | null,
  maxFiles = 8000,
  maxDepth = 5
): Promise<{
  audioByRelPath: Map<string, FileHandleWithPerm>;
  audioByName: Map<string, FileHandleWithPerm>;
}> {
  const audioByRelPath = new Map<string, FileHandleWithPerm>();
  const audioByName = new Map<string, FileHandleWithPerm>();
  if (!rootDir || !rootDir.entries) {
    return { audioByRelPath, audioByName };
  }

  let count = 0;
  const walk = async (dir: DirHandleWithPerm, prefix: string, depth: number) => {
    if (depth > maxDepth || count >= maxFiles || !dir.entries) return;
    try {
      for await (const [name, handle] of dir.entries()) {
        if (count >= maxFiles) break;
        const lower = name.toLowerCase();
        if (handle.kind === 'directory') {
          if (SKIP_DIRS.has(lower) || lower === 'database2') continue;
          await walk(handle as DirHandleWithPerm, prefix ? `${prefix}/${name}` : name, depth + 1);
        } else if (handle.kind === 'file') {
          if (AUDIO_EXTS.some((ext) => lower.endsWith(ext))) {
            const rel = (prefix ? `${prefix}/${name}` : name).toLowerCase();
            const fh = handle as FileHandleWithPerm;
            audioByRelPath.set(rel, fh);
            if (!audioByName.has(lower)) {
              audioByName.set(lower, fh);
            }
            count++;
          }
        }
      }
    } catch {
      // Permission or unreadable folder
    }
  };

  await walk(rootDir, '', 0);
  return { audioByRelPath, audioByName };
}

export async function tryAutoReconnectBrowserDb(): Promise<
  | { status: 'none' }
  | { status: 'needs-permission'; displayPath: string; record: SavedHandleRecord }
  | { status: 'ready'; bytes: Uint8Array; located: BrowserLocatedLibrary }
> {
  const saved = await loadSavedHandles();
  if (!saved || !saved.dbHandle) return { status: 'none' };

  try {
    const dbPerm = saved.dbHandle.queryPermission
      ? await saved.dbHandle.queryPermission({ mode: 'readwrite' })
      : 'granted';
    if (dbPerm !== 'granted') {
      const readPerm = saved.dbHandle.queryPermission
        ? await saved.dbHandle.queryPermission({ mode: 'read' })
        : 'granted';
      if (readPerm !== 'granted') {
        return {
          status: 'needs-permission',
          displayPath: saved.displayPath,
          record: saved,
        };
      }
    }

    const file = await saved.dbHandle.getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { audioByRelPath, audioByName } = await indexAudioHandles(saved.libraryDirHandle);
    return {
      status: 'ready',
      bytes,
      located: {
        displayPath: saved.displayPath,
        dbHandle: saved.dbHandle,
        dbDirHandle: saved.dbDirHandle,
        libraryDirHandle: saved.libraryDirHandle,
        audioByRelPath,
        audioByName,
      },
    };
  } catch {
    return { status: 'none' };
  }
}

export async function grantAndLoadSavedLibrary(record: SavedHandleRecord): Promise<{
  bytes: Uint8Array;
  located: BrowserLocatedLibrary;
}> {
  if (record.dbHandle.requestPermission) {
    const p = await record.dbHandle.requestPermission({ mode: 'readwrite' });
    if (p !== 'granted') {
      const pRead = await record.dbHandle.requestPermission({ mode: 'read' });
      if (pRead !== 'granted') {
        throw new Error('Permission to access the Engine DJ database was denied.');
      }
    }
  }
  if (record.libraryDirHandle?.requestPermission) {
    await record.libraryDirHandle.requestPermission({ mode: 'readwrite' }).catch(() => {});
  }
  const file = await record.dbHandle.getFile();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { audioByRelPath, audioByName } = await indexAudioHandles(record.libraryDirHandle);
  return {
    bytes,
    located: {
      displayPath: record.displayPath,
      dbHandle: record.dbHandle,
      dbDirHandle: record.dbDirHandle,
      libraryDirHandle: record.libraryDirHandle,
      audioByRelPath,
      audioByName,
    },
  };
}

export interface BrowserDirectoryScanResult {
  candidates: {
    displayPath: string;
    dbHandle: FileHandleWithPerm;
    dbDirHandle: DirHandleWithPerm | null;
    libraryDirHandle: DirHandleWithPerm | null;
  }[];
  rootDir: DirHandleWithPerm;
}

export async function scanDirectoryForEngineDbs(
  rootDir: DirHandleWithPerm
): Promise<BrowserDirectoryScanResult> {
  const candidates: BrowserDirectoryScanResult['candidates'] = [];
  const seen = new Set<string>();

  const pushCandidate = (
    displayPath: string,
    dbHandle: FileHandleWithPerm,
    dbDirHandle: DirHandleWithPerm | null,
    libraryDirHandle: DirHandleWithPerm | null
  ) => {
    const key = displayPath.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ displayPath, dbHandle, dbDirHandle, libraryDirHandle });
  };

  // 1. Direct m.db (if user selected Database2/)
  const directMdb = await getFileInDir(rootDir, 'm.db');
  if (directMdb) {
    pushCandidate(`${rootDir.name}/m.db`, directMdb, rootDir, rootDir);
  }

  // 2. Database2/m.db (if user selected Engine Library/)
  const db2 = await getSubDir(rootDir, 'Database2');
  if (db2) {
    const f = await getFileInDir(db2, 'm.db');
    if (f) {
      pushCandidate(`${rootDir.name}/Database2/m.db`, f, db2, rootDir);
    }
  }

  // 3. Common relative layouts inside Music / Home / Drive root
  const commonPaths: string[][] = [
    ['Engine Library', 'Database2'],
    ['Music', 'Engine Library', 'Database2'],
    ['OneDrive', 'Music', 'Engine Library', 'Database2'],
    ['Documents', 'Engine Library', 'Database2'],
  ];

  for (const segs of commonPaths) {
    let cur: DirHandleWithPerm | null = rootDir;
    let libDir: DirHandleWithPerm | null = rootDir;
    for (let i = 0; i < segs.length; i++) {
      if (!cur) break;
      const next = await getSubDir(cur, segs[i]);
      if (segs[i].toLowerCase() === 'engine library') {
        libDir = next;
      }
      cur = next;
    }
    if (cur) {
      const f = await getFileInDir(cur, 'm.db');
      if (f) {
        pushCandidate(
          `${rootDir.name}/${segs.join('/')}/m.db`,
          f,
          cur,
          libDir || rootDir
        );
      }
    }
  }

  // 4. Fallback recursive walk up to depth 4
  const walk = async (
    dir: DirHandleWithPerm,
    parentDir: DirHandleWithPerm | null,
    prefix: string,
    depth: number
  ) => {
    if (depth > 4 || !dir.entries) return;
    try {
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind !== 'directory') continue;
        const lower = name.toLowerCase();
        if (SKIP_DIRS.has(lower)) continue;
        const sub = handle as DirHandleWithPerm;
        const nextPrefix = `${prefix}/${name}`;
        if (lower === 'database2') {
          const f = await getFileInDir(sub, 'm.db');
          if (f) {
            pushCandidate(`${nextPrefix}/m.db`, f, sub, dir);
          }
        } else {
          await walk(sub, dir, nextPrefix, depth + 1);
        }
      }
    } catch {
      // ignore unreadable subdirs
    }
    void parentDir;
  };

  if (candidates.length === 0) {
    await walk(rootDir, null, rootDir.name, 0);
  }

  return { candidates, rootDir };
}

export function locateFromFileList(files: FileList): {
  dbFile: File | null;
  displayPath: string;
  audioFiles: File[];
} {
  const arr = Array.from(files);
  const dbCandidates = arr
    .filter((f) => f.name.toLowerCase() === 'm.db')
    .sort((a, b) => {
      const aInDb2 = a.webkitRelativePath.toLowerCase().includes('database2/m.db') ? 0 : 1;
      const bInDb2 = b.webkitRelativePath.toLowerCase().includes('database2/m.db') ? 0 : 1;
      if (aInDb2 !== bInDb2) return aInDb2 - bInDb2;
      return a.webkitRelativePath.length - b.webkitRelativePath.length;
    });

  const dbFile = dbCandidates[0] || null;
  const displayPath = dbFile ? dbFile.webkitRelativePath || dbFile.name : '';
  const audioFiles = arr.filter((f) =>
    AUDIO_EXTS.some((ext) => f.name.toLowerCase().endsWith(ext))
  );
  return { dbFile, displayPath, audioFiles };
}
