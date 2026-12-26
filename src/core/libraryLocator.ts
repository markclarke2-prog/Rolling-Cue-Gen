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
  hasActiveWal?: boolean;
  walSize?: number;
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
      hasActiveWal?: boolean;
      walSize?: number;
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
  pickFolder?: (defaultPath?: string) => Promise<string | null>;
  readDb: (dbPath: string) => Promise<DesktopDbReadResult>;
  writeDb: (
    dbPath: string,
    bytes: Uint8Array,
    backupFilename?: string,
    backupBytes?: Uint8Array
  ) => Promise<{ ok: boolean; backupPath?: string; error?: string }>;
  readTrackAudio: (
    libraryRoot: string,
    trackPath: string
  ) => Promise<DesktopTrackAudioResult | null>;
  deleteDiskPaths?: (
    paths: string[],
    libraryRoot?: string | null,
    dbPath?: string | null,
    permanently?: boolean
  ) => Promise<{ trashed: string[]; missing: string[]; errors: string[] }>;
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
  openUpdateFolder?: (
    folderPath?: string
  ) => Promise<{ folderPath: string; opened: boolean } | null>;
  openExternalUrl?: (url: string) => Promise<{ ok: boolean; error?: string }>;
  fetchOnlineText?: (
    url: string,
    accept?: string
  ) => Promise<{
    ok: boolean;
    status: number;
    text: string;
    error?: string;
  }>;
  downloadUpdateToFolder?: (
    downloadUrl: string,
    folderPath?: string,
    expectedSha256?: string,
    fallbackUrls?: string[]
  ) => Promise<{
    ok: boolean;
    filePath?: string;
    folderPath?: string;
    filename?: string;
    sha256Match?: boolean;
    usedUrl?: string;
    usedFallback?: boolean;
    size?: number;
    error?: string;
  }>;
  onUpdateDownloadProgress?: (
    cb: (payload: {
      filename: string;
      receivedBytes: number;
      totalBytes: number;
      percent: number;
    }) => void
  ) => () => void;
  isFullScreen?: () => Promise<boolean>;
  setFullScreen?: (flag: boolean) => Promise<boolean>;
  toggleFullScreen?: () => Promise<boolean>;
  onFullScreenChange?: (cb: (isFullScreen: boolean) => void) => () => void;
  readBandsCache?: (key: string) => Promise<unknown | null>;
  writeBandsCache?: (key: string, data: unknown) => Promise<boolean>;
  startWatchFolder?: (folderPath: string) => Promise<{ watching: boolean; folderPath: string; error?: string }>;
  stopWatchFolder?: () => Promise<{ watching: boolean }>;
  readWatchedFiles?: (
    paths: string[]
  ) => Promise<{ path: string; filename: string; mimeType: string; bytes: Uint8Array }[]>;
  onWatchFilesDetected?: (
    cb: (payload: { folderPath: string; files: { path: string; filename: string }[] }) => void
  ) => () => void;
  lookupWebBpm?: (
    tracks: Array<{
      id: number;
      title?: string;
      artist?: string;
      remixer?: string;
      album?: string;
      filename?: string;
      currentBpm?: number;
    }>
  ) => Promise<{
    results?: Array<{
      trackId: number;
      found: boolean;
      bpm: number | null;
      confidence: 'high' | 'medium' | 'low';
      matchedArtist?: string;
      matchedTitle?: string;
      genre?: string;
      note?: string;
      sources: Array<{ title: string; url: string }>;
      cached?: boolean;
      error?: string;
    }>;
    error?: string;
  }>;
}

declare global {
  interface Window {
    electronAPI?: ElectronEngineAPI;
  }
}

export function isDesktopApp(): boolean {
  return Boolean(typeof window !== 'undefined' && window.electronAPI?.isDesktop);
}

export async function getDesktopFullScreen(): Promise<boolean> {
  if (!window.electronAPI?.isFullScreen) return false;
  return window.electronAPI.isFullScreen();
}

export async function setDesktopFullScreen(flag: boolean): Promise<boolean> {
  if (!window.electronAPI?.setFullScreen) return false;
  return window.electronAPI.setFullScreen(flag);
}

export async function toggleDesktopFullScreen(): Promise<boolean> {
  if (!window.electronAPI?.toggleFullScreen) return false;
  return window.electronAPI.toggleFullScreen();
}

export function subscribeDesktopFullScreen(
  cb: (isFullScreen: boolean) => void
): () => void {
  if (!window.electronAPI?.onFullScreenChange) return () => {};
  return window.electronAPI.onFullScreenChange(cb);
}

export async function readDesktopBandsCache(key: string): Promise<unknown | null> {
  if (!window.electronAPI?.readBandsCache) return null;
  return window.electronAPI.readBandsCache(key);
}

export async function writeDesktopBandsCache(key: string, data: unknown): Promise<boolean> {
  if (!window.electronAPI?.writeBandsCache) return false;
  return window.electronAPI.writeBandsCache(key, data);
}

export async function startDesktopWatchFolder(
  folderPath: string
): Promise<{ watching: boolean; folderPath: string; error?: string }> {
  if (!window.electronAPI?.startWatchFolder) {
    return { watching: false, folderPath };
  }
  return window.electronAPI.startWatchFolder(folderPath);
}

export async function stopDesktopWatchFolder(): Promise<void> {
  if (!window.electronAPI?.stopWatchFolder) return;
  await window.electronAPI.stopWatchFolder();
}

export async function readDesktopWatchedFiles(
  paths: string[]
): Promise<{ path: string; filename: string; mimeType: string; bytes: Uint8Array }[]> {
  if (!window.electronAPI?.readWatchedFiles || !paths.length) return [];
  return window.electronAPI.readWatchedFiles(paths);
}

export function subscribeDesktopWatchFiles(
  cb: (payload: { folderPath: string; files: { path: string; filename: string }[] }) => void
): () => void {
  if (!window.electronAPI?.onWatchFilesDetected) return () => {};
  return window.electronAPI.onWatchFilesDetected(cb);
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

export async function pickDesktopFolder(
  defaultPath?: string
): Promise<string | null> {
  if (!window.electronAPI?.pickFolder) return null;
  return window.electronAPI.pickFolder(defaultPath);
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

export async function deleteDesktopDiskPaths(
  paths: string[],
  libraryRoot?: string | null,
  dbPath?: string | null,
  permanently = false
): Promise<{ trashed: string[]; missing: string[]; errors: string[] }> {
  if (!window.electronAPI?.deleteDiskPaths) {
    return {
      trashed: [],
      missing: paths,
      errors: ['Disk deletion requires Desktop mode or folder write permission.'],
    };
  }
  return window.electronAPI.deleteDiskPaths(paths, libraryRoot, dbPath, permanently);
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
  const candidates: (BrowserDirectoryScanResult['candidates'][0] & { size: number })[] = [];
  const seen = new Set<string>();

  const pushCandidate = async (
    displayPath: string,
    dbHandle: FileHandleWithPerm,
    dbDirHandle: DirHandleWithPerm | null,
    libraryDirHandle: DirHandleWithPerm | null
  ) => {
    const key = displayPath.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    let size = 0;
    try {
      const f = await dbHandle.getFile();
      size = f.size;
    } catch {
      size = 0;
    }
    candidates.push({ displayPath, dbHandle, dbDirHandle, libraryDirHandle, size });
  };

  // 1. Direct m.db (if user selected Database2/ or Engine Library/)
  const directMdb = await getFileInDir(rootDir, 'm.db');
  if (directMdb) {
    await pushCandidate(`${rootDir.name}/m.db`, directMdb, rootDir, rootDir);
  }

  // 2. Database2/m.db (if user selected Engine Library/)
  const db2 = await getSubDir(rootDir, 'Database2');
  if (db2) {
    const f = await getFileInDir(db2, 'm.db');
    if (f) {
      await pushCandidate(`${rootDir.name}/Database2/m.db`, f, db2, rootDir);
    }
  }

  // 3. Common Engine DJ layouts inside Music / Home / Drive root / OneDrive
  const commonPaths: string[][] = [
    ['Engine Library', 'Database2'],
    ['Music', 'Engine Library', 'Database2'],
    ['Documents', 'Engine Library', 'Database2'],
    ['Desktop', 'Engine Library', 'Database2'],
    ['Downloads', 'Engine Library', 'Database2'],
    ['OneDrive', 'Music', 'Engine Library', 'Database2'],
    ['OneDrive', 'Documents', 'Engine Library', 'Database2'],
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
        await pushCandidate(
          `${rootDir.name}/${segs.join('/')}/m.db`,
          f,
          cur,
          libDir || rootDir
        );
      }
    }
  }

  // 4. Walk nested folders up to depth 4 so custom locations (e.g. OneDrive - Personal, D:\DJ) are also discovered
  const walk = async (
    dir: DirHandleWithPerm,
    prefix: string,
    depth: number
  ) => {
    if (depth > 4 || !dir.entries || candidates.length >= 16) return;
    try {
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind !== 'directory') continue;
        const lower = name.toLowerCase();
        if (SKIP_DIRS.has(lower) || lower.startsWith('.')) continue;
        const sub = handle as DirHandleWithPerm;
        const nextPrefix = `${prefix}/${name}`;
        if (lower === 'database2') {
          const f = await getFileInDir(sub, 'm.db');
          if (f) {
            await pushCandidate(`${nextPrefix}/m.db`, f, sub, dir);
          }
        } else {
          if (lower === 'engine library') {
            const legacyMdb = await getFileInDir(sub, 'm.db');
            if (legacyMdb) {
              await pushCandidate(`${nextPrefix}/m.db`, legacyMdb, sub, sub);
            }
          }
          await walk(sub, nextPrefix, depth + 1);
        }
      }
    } catch {
      // ignore unreadable subdirs
    }
  };

  await walk(rootDir, rootDir.name, 0);

  // Rank populated Database2/m.db files above tiny/empty stubs
  candidates.sort((a, b) => {
    const aPop = a.size >= 16384 ? 1 : 0;
    const bPop = b.size >= 16384 ? 1 : 0;
    if (aPop !== bPop) return bPop - aPop;
    const aDb2 = a.displayPath.toLowerCase().includes('database2/m.db') ? 1 : 0;
    const bDb2 = b.displayPath.toLowerCase().includes('database2/m.db') ? 1 : 0;
    if (aDb2 !== bDb2) return bDb2 - aDb2;
    return b.size - a.size;
  });

  return {
    candidates: candidates.map(({ displayPath, dbHandle, dbDirHandle, libraryDirHandle }) => ({
      displayPath,
      dbHandle,
      dbDirHandle,
      libraryDirHandle,
    })),
    rootDir,
  };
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
      const aPop = a.size >= 16384 ? 1 : 0;
      const bPop = b.size >= 16384 ? 1 : 0;
      if (aPop !== bPop) return bPop - aPop;
      const aInDb2 = a.webkitRelativePath.toLowerCase().includes('database2/m.db') ? 0 : 1;
      const bInDb2 = b.webkitRelativePath.toLowerCase().includes('database2/m.db') ? 0 : 1;
      if (aInDb2 !== bInDb2) return aInDb2 - bInDb2;
      return b.size - a.size || a.webkitRelativePath.length - b.webkitRelativePath.length;
    });

  const dbFile = dbCandidates[0] || null;
  const displayPath = dbFile ? dbFile.webkitRelativePath || dbFile.name : '';
  const audioFiles = arr.filter((f) =>
    AUDIO_EXTS.some((ext) => f.name.toLowerCase().endsWith(ext))
  );
  return { dbFile, displayPath, audioFiles };
}

export async function deleteBrowserTrackFiles(
  rootDir: DirHandleWithPerm | null,
  trackPaths: string[]
): Promise<{ removed: string[]; missing: string[]; errors: string[] }> {
  const removed: string[] = [];
  const missing: string[] = [];
  const errors: string[] = [];
  if (!rootDir || !trackPaths.length) {
    return { removed, missing: trackPaths, errors };
  }

  try {
    if (rootDir.queryPermission) {
      const p = await rootDir.queryPermission({ mode: 'readwrite' });
      if (p !== 'granted' && rootDir.requestPermission) {
        const nextP = await rootDir.requestPermission({ mode: 'readwrite' });
        if (nextP !== 'granted') {
          return {
            removed,
            missing: trackPaths,
            errors: ['Browser folder write permission was denied.'],
          };
        }
      }
    }
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
    return { removed, missing: trackPaths, errors };
  }

  // Build lookup of relative path segments from the indexed root
  const dirCache = new Map<string, DirHandleWithPerm>();
  const walkDirs = async (dir: DirHandleWithPerm, prefix: string, depth: number) => {
    dirCache.set(prefix.toLowerCase(), dir);
    if (depth > 5 || !dir.entries) return;
    try {
      for await (const [name, h] of dir.entries()) {
        if (h.kind !== 'directory') continue;
        const low = name.toLowerCase();
        if (SKIP_DIRS.has(low) || low === 'database2') continue;
        const next = prefix ? `${prefix}/${name}` : name;
        await walkDirs(h as DirHandleWithPerm, next, depth + 1);
      }
    } catch {
      // ignore unreadable subdirs
    }
  };
  await walkDirs(rootDir, '', 0);

  for (const raw of trackPaths) {
    const clean = String(raw || '')
      .replace(/\\/g, '/')
      .replace(/^(\.\.\/)+/, '')
      .replace(/^\/+/, '');
    const parts = clean.split('/').filter(Boolean);
    const filename = parts.pop();
    if (!filename) {
      missing.push(raw);
      continue;
    }

    let deletedHere = false;
    // Try exact relative dir match first, then suffix match inside dirCache
    const dirRel = parts.join('/').toLowerCase();
    const candidates: DirHandleWithPerm[] = [];
    if (dirCache.has(dirRel)) {
      candidates.push(dirCache.get(dirRel)!);
    }
    for (const [key, dh] of dirCache.entries()) {
      if (key && dirRel && (dirRel.endsWith(`/${key}`) || key.endsWith(`/${dirRel}`))) {
        if (!candidates.includes(dh)) candidates.push(dh);
      }
    }
    if (!candidates.length && dirCache.has('')) {
      candidates.push(dirCache.get('')!);
    }

    for (const dh of candidates) {
      try {
        await dh.getFileHandle(filename);
        await (dh as DirHandleWithPerm & { removeEntry: (n: string) => Promise<void> }).removeEntry(
          filename
        );
        removed.push(raw);
        deletedHere = true;
        break;
      } catch {
        // try next candidate
      }
    }

    if (!deletedHere) {
      missing.push(raw);
    }
  }

  return { removed, missing, errors };
}

