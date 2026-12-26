const { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');

function logDesktopCrash(tag, err) {
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    const line = `[${new Date().toISOString()}] [${tag}] ${
      err instanceof Error ? `${err.message}\n${err.stack || ''}` : String(err)
    }\n`;
    fs.appendFileSync(path.join(dir, 'crash.log'), line, 'utf8');
  } catch {
    // ignore log write failures
  }
}

process.on('uncaughtException', (err) => {
  logDesktopCrash('uncaughtException', err);
});

process.on('unhandledRejection', (reason) => {
  logDesktopCrash('unhandledRejection', reason);
});

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.aif': 'audio/aiff',
  '.aiff': 'audio/aiff',
  '.opus': 'audio/opus',
};

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

function resolveDistDir() {
  const localDist = path.join(__dirname, 'app-dist');
  if (fs.existsSync(localDist)) {
    return localDist;
  }
  return path.resolve(__dirname, '..', 'dist');
}

const { execSync } = require('child_process');

const ENGINE_SKIP_DIRS = new Set([
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'appdata',
  '$recycle.bin',
  'system volume information',
  'recovery',
  'node_modules',
  '.git',
  '.cache',
]);

function libraryRootFromDb(dbPath) {
  const abs = path.resolve(dbPath);
  const parent = path.dirname(abs);
  if (path.basename(parent).toLowerCase() === 'database2') {
    return path.dirname(parent);
  }
  return parent;
}

function resolveWindowsShellFolders() {
  const dirs = [];
  if (process.platform !== 'win32') return dirs;
  try {
    const out = execSync(
      'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders"',
      { encoding: 'utf8', windowsHide: true, timeout: 1500 }
    );
    const keys = ['My Music', 'Personal', 'Desktop', '{374DE290-123F-4565-9164-39C4925E467B}'];
    for (const line of out.split(/\r?\n/)) {
      for (const k of keys) {
        if (line.includes(k)) {
          const m = line.match(/REG_(?:EXPAND_)?SZ\s+(.+)$/i);
          if (m && m[1]) {
            const expanded = m[1]
              .trim()
              .replace(/%([^%]+)%/g, (_full, name) => process.env[name] || _full);
            if (expanded && !expanded.includes('%')) {
              dirs.push(expanded);
            }
          }
        }
      }
    }
  } catch {
    // ignore registry query errors
  }
  return dirs;
}

function findEngineLibraries() {
  const home = os.homedir();
  const baseHomes = new Set([home]);
  if (process.env.USERPROFILE) baseHomes.add(process.env.USERPROFILE);
  if (process.env.OneDrive) baseHomes.add(process.env.OneDrive);
  if (process.env.OneDriveConsumer) baseHomes.add(process.env.OneDriveConsumer);
  if (process.env.OneDriveCommercial) baseHomes.add(process.env.OneDriveCommercial);

  try {
    for (const entry of fs.readdirSync(home)) {
      if (entry.toLowerCase().startsWith('onedrive')) {
        baseHomes.add(path.join(home, entry));
      }
    }
  } catch {
    // ignore
  }

  const candidateRoots = [];
  const addRootAndSub = (dir) => {
    if (!dir) return;
    candidateRoots.push(dir);
    candidateRoots.push(path.join(dir, 'Engine Library'));
  };

  for (const h of baseHomes) {
    addRootAndSub(h);
    addRootAndSub(path.join(h, 'Music'));
    addRootAndSub(path.join(h, 'Documents'));
    addRootAndSub(path.join(h, 'Desktop'));
    addRootAndSub(path.join(h, 'Downloads'));
    addRootAndSub(path.join(h, 'OneDrive', 'Music'));
    addRootAndSub(path.join(h, 'OneDrive', 'Documents'));
  }

  for (const shellDir of resolveWindowsShellFolders()) {
    addRootAndSub(shellDir);
  }

  if (process.platform === 'win32') {
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const drive = `${letter}:\\`;
      try {
        if (!fs.existsSync(drive)) continue;
        candidateRoots.push(path.join(drive, 'Engine Library'));
        candidateRoots.push(path.join(drive, 'Music', 'Engine Library'));
        for (const ent of fs.readdirSync(drive, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          const low = ent.name.toLowerCase();
          if (ENGINE_SKIP_DIRS.has(low) || low.startsWith('.')) continue;
          const sub = path.join(drive, ent.name);
          candidateRoots.push(path.join(sub, 'Engine Library'));
        }
      } catch {
        // inaccessible drive or folder
      }
    }
  } else if (process.platform === 'darwin') {
    try {
      for (const vol of fs.readdirSync('/Volumes')) {
        candidateRoots.push(path.join('/Volumes', vol, 'Engine Library'));
        candidateRoots.push(path.join('/Volumes', vol, 'Music', 'Engine Library'));
      }
    } catch {
      // ignore
    }
  } else {
    for (const base of ['/media', '/mnt']) {
      try {
        for (const entry of fs.readdirSync(base)) {
          candidateRoots.push(path.join(base, entry, 'Engine Library'));
          candidateRoots.push(path.join(base, entry, 'Music', 'Engine Library'));
        }
      } catch {
        // ignore
      }
    }
  }

  const found = [];
  const seen = new Set();

  const tryPushDb = (dbCandidate, libRoot) => {
    try {
      const stat = fs.statSync(dbCandidate);
      if (!stat.isFile() || stat.size < 1024) return false;
      const abs = path.resolve(dbCandidate);
      const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
      if (seen.has(key)) return true;
      seen.add(key);
      found.push({
        dbPath: abs,
        libraryRoot: path.resolve(libRoot),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      });
      return true;
    } catch {
      return false;
    }
  };

  for (const r of candidateRoots) {
    if (!tryPushDb(path.join(r, 'Database2', 'm.db'), r)) {
      if (path.basename(r).toLowerCase() === 'engine library') {
        tryPushDb(path.join(r, 'm.db'), r);
      }
    }
  }

  found.sort((a, b) => {
    const aPop = a.size >= 16384 ? 1 : 0;
    const bPop = b.size >= 16384 ? 1 : 0;
    if (aPop !== bPop) return bPop - aPop;
    const aDb2 = a.dbPath.toLowerCase().includes('database2') ? 1 : 0;
    const bDb2 = b.dbPath.toLowerCase().includes('database2') ? 1 : 0;
    if (aDb2 !== bDb2) return bDb2 - aDb2;
    return (b.mtimeMs || 0) - (a.mtimeMs || 0);
  });

  return found;
}

function registerAppProtocol(distDir) {
  const resolvedRoot = path.resolve(distDir);

  protocol.handle('app', async (request) => {
    try {
      const url = new URL(request.url);
      let relPath = decodeURIComponent(url.pathname || '/');
      if (relPath === '/' || relPath === '') {
        relPath = '/index.html';
      }

      const candidate = path.resolve(resolvedRoot, '.' + relPath);
      const isInside =
        candidate === resolvedRoot ||
        candidate.startsWith(resolvedRoot + path.sep);

      let targetFile = candidate;
      if (
        !isInside ||
        !fs.existsSync(targetFile) ||
        fs.statSync(targetFile).isDirectory()
      ) {
        targetFile = path.join(resolvedRoot, 'index.html');
      }

      const ext = path.extname(targetFile).toLowerCase();
      const mimeType = MIME_TYPES[ext] || 'application/octet-stream';
      const body = await fs.promises.readFile(targetFile);

      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': mimeType,
          'Cache-Control': 'no-cache',
        },
      });
    } catch (err) {
      return new Response(String(err), { status: 500 });
    }
  });
}

function registerEngineIpc() {
  ipcMain.handle('engine:findLibraries', async () => {
    return findEngineLibraries();
  });

  ipcMain.handle('engine:browseDb', async (_event, defaultPath) => {
    const fallbackDir = path.join(os.homedir(), 'Music', 'Engine Library', 'Database2');
    const musicDir = path.join(os.homedir(), 'Music');
    let initialDir = fs.existsSync(fallbackDir)
      ? fallbackDir
      : fs.existsSync(musicDir)
      ? musicDir
      : os.homedir();

    if (typeof defaultPath === 'string' && defaultPath.trim() && !defaultPath.includes('(Demo Library)')) {
      const candidateDir = path.dirname(defaultPath.trim());
      if (fs.existsSync(candidateDir)) {
        initialDir = candidateDir;
      }
    }

    const res = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Select Engine DJ database (m.db)',
      defaultPath: initialDir,
      properties: ['openFile'],
      filters: [
        { name: 'Engine DJ database', extensions: ['db', 'sqlite'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });

    if (res.canceled || !res.filePaths.length) {
      return null;
    }

    const dbPath = path.resolve(res.filePaths[0]);
    const buf = await fs.promises.readFile(dbPath);
    const walInfo = detectActiveWal(dbPath);
    return {
      dbPath,
      libraryRoot: libraryRootFromDb(dbPath),
      bytes: new Uint8Array(buf),
      ...walInfo,
    };
  });

  function detectActiveWal(absDbPath) {
    try {
      const walPath = `${absDbPath}-wal`;
      if (fs.existsSync(walPath)) {
        const st = fs.statSync(walPath);
        if (st.isFile() && st.size > 32) {
          return { hasActiveWal: true, walSize: st.size };
        }
      }
    } catch {
      // ignore stat errors
    }
    return { hasActiveWal: false, walSize: 0 };
  }

  const SQLITE_MAGIC_BUF = Buffer.from('SQLite format 3\0', 'ascii');

  ipcMain.handle('engine:browseFolder', async (_event, defaultPath) => {
    const musicDir = path.join(os.homedir(), 'Music');
    let initialDir = fs.existsSync(musicDir) ? musicDir : os.homedir();
    if (typeof defaultPath === 'string' && defaultPath.trim() && fs.existsSync(defaultPath.trim())) {
      const p = path.resolve(defaultPath.trim());
      initialDir = fs.statSync(p).isDirectory() ? p : path.dirname(p);
    }

    const res = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Select Engine Library or music folder location',
      defaultPath: initialDir,
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths.length) {
      return null;
    }

    const chosenDir = path.resolve(res.filePaths[0]);
    const dbCandidates = [
      path.join(chosenDir, 'm.db'),
      path.join(chosenDir, 'Database2', 'm.db'),
      path.join(chosenDir, 'Engine Library', 'Database2', 'm.db'),
      path.join(chosenDir, 'Engine Library', 'm.db'),
      path.join(chosenDir, 'Music', 'Engine Library', 'Database2', 'm.db'),
    ];
    for (const cand of dbCandidates) {
      try {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          const resolvedCand = path.resolve(cand);
          const buf = await fs.promises.readFile(resolvedCand);
          return {
            kind: 'library',
            folderPath: chosenDir,
            dbPath: resolvedCand,
            libraryRoot: libraryRootFromDb(resolvedCand),
            bytes: new Uint8Array(buf),
            ...detectActiveWal(resolvedCand),
          };
        }
      } catch {
        // try next candidate
      }
    }

    // Fallback recursive scan inside chosenDir up to depth 3
    const queue = [{ dir: chosenDir, depth: 0 }];
    while (queue.length > 0) {
      const { dir, depth } = queue.shift();
      if (depth > 3) continue;
      try {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          const low = ent.name.toLowerCase();
          if (ENGINE_SKIP_DIRS.has(low) || low.startsWith('.')) continue;
          const sub = path.join(dir, ent.name);
          const db2 = path.join(sub, 'm.db');
          if (low === 'database2' && fs.existsSync(db2) && fs.statSync(db2).isFile()) {
            const resolvedDb2 = path.resolve(db2);
            const buf = await fs.promises.readFile(resolvedDb2);
            return {
              kind: 'library',
              folderPath: chosenDir,
              dbPath: resolvedDb2,
              libraryRoot: libraryRootFromDb(resolvedDb2),
              bytes: new Uint8Array(buf),
              ...detectActiveWal(resolvedDb2),
            };
          }
          queue.push({ dir: sub, depth: depth + 1 });
        }
      } catch {
        // ignore unreadable dir
      }
    }

    return {
      kind: 'folder',
      folderPath: chosenDir,
    };
  });

  ipcMain.handle('engine:pickFolder', async (_event, defaultPath) => {
    const musicDir = path.join(os.homedir(), 'Music');
    let initialDir = fs.existsSync(musicDir) ? musicDir : os.homedir();
    if (typeof defaultPath === 'string' && defaultPath.trim() && fs.existsSync(defaultPath.trim())) {
      const p = path.resolve(defaultPath.trim());
      initialDir = fs.statSync(p).isDirectory() ? p : path.dirname(p);
    }

    const res = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Select folder',
      defaultPath: initialDir,
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths.length) {
      return null;
    }
    return path.resolve(res.filePaths[0]);
  });

  ipcMain.handle('engine:readDb', async (_event, dbPath) => {
    const abs = path.resolve(String(dbPath || ''));
    const buf = await fs.promises.readFile(abs);
    return {
      dbPath: abs,
      libraryRoot: libraryRootFromDb(abs),
      bytes: new Uint8Array(buf),
      ...detectActiveWal(abs),
    };
  });

  ipcMain.handle('engine:writeDb', async (_event, payload) => {
    const { dbPath, bytes, backupFilename, backupBytes } = payload || {};
    if (!dbPath || !bytes) {
      throw new Error('Missing database path or bytes.');
    }
    const abs = path.resolve(String(dbPath));
    const dir = path.dirname(abs);
    const dataBuf = Buffer.from(bytes);

    // 1. Refuse to write truncated or non-SQLite payloads to disk
    if (
      dataBuf.length < 4096 ||
      !dataBuf.subarray(0, SQLITE_MAGIC_BUF.length).equals(SQLITE_MAGIC_BUF)
    ) {
      throw new Error(
        `Refused to save "${abs}": exported database failed SQLite header/size validation (${dataBuf.length} bytes).`
      );
    }

    // 2. Clear any SQLite WAL/SHM/journal sidecars BEFORE replacing m.db.
    //    If Engine DJ Desktop is open and locking m.db-wal or m.db-shm, ABORT cleanly
    //    instead of replacing m.db next to a stale WAL (which corrupts SQLite!).
    const retryDelays = [120, 220, 350, 500, 750];
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const sidecar = `${abs}${suffix}`;
      if (!fs.existsSync(sidecar)) continue;
      let removed = false;
      let lastErr = null;
      for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
        try {
          await fs.promises.unlink(sidecar);
          removed = true;
          break;
        } catch (err) {
          lastErr = err;
          const code = err && err.code ? String(err.code) : '';
          if (code === 'ENOENT') {
            removed = true;
            break;
          }
          if (attempt < retryDelays.length && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
            await new Promise((r) => setTimeout(r, retryDelays[attempt]));
            continue;
          }
          break;
        }
      }
      if (!removed) {
        const code = lastErr && lastErr.code ? String(lastErr.code) : 'LOCKED';
        throw new Error(
          `Cannot save "${abs}" because "${path.basename(sidecar)}" is locked (${code}). ` +
            'Close Engine DJ Desktop completely so it finishes writing to the database, then try saving again.'
        );
      }
    }

    let backupPath;
    if (backupFilename && backupBytes) {
      try {
        const safeName = path.basename(String(backupFilename));
        backupPath = path.join(dir, safeName);
        await fs.promises.writeFile(backupPath, Buffer.from(backupBytes));
      } catch {
        // Backup write is best-effort; do not block primary m.db write if backup filename clashes
      }
    }

    // 3. Write temp file and fsync to disk before atomic rename (protects USB/SD drives from torn writes)
    const tmpPath = path.join(dir, `${path.basename(abs)}.tmp-${Date.now()}`);
    let fh = null;
    try {
      fh = await fs.promises.open(tmpPath, 'w');
      await fh.writeFile(dataBuf);
      await fh.sync();
    } finally {
      if (fh) {
        await fh.close().catch(() => {});
      }
    }

    let replaced = false;
    let lastRenameErr = null;
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        await fs.promises.rename(tmpPath, abs);
        replaced = true;
        break;
      } catch (err) {
        lastRenameErr = err;
        const code = err && err.code ? String(err.code) : '';
        if (attempt < retryDelays.length && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
          await new Promise((r) => setTimeout(r, retryDelays[attempt]));
          continue;
        }
        break;
      }
    }

    if (!replaced) {
      const renameCode = lastRenameErr && lastRenameErr.code ? String(lastRenameErr.code) : '';
      // Only allow copy-fallback on EXDEV (cross-device link); NEVER overwrite in place on EBUSY/EPERM/EACCES
      if (renameCode === 'EXDEV') {
        try {
          await fs.promises.writeFile(abs, dataBuf);
          replaced = true;
        } catch (directErr) {
          await fs.promises.unlink(tmpPath).catch(() => {});
          throw directErr || lastRenameErr;
        } finally {
          await fs.promises.unlink(tmpPath).catch(() => {});
        }
      } else {
        await fs.promises.unlink(tmpPath).catch(() => {});
        if (renameCode === 'EBUSY' || renameCode === 'EPERM' || renameCode === 'EACCES') {
          throw new Error(
            `Cannot write to "${abs}" (${renameCode}) because another app is holding a lock on it. ` +
              'Close Engine DJ Desktop completely, then try saving again.'
          );
        }
        throw lastRenameErr || new Error(`Failed to atomically replace "${abs}".`);
      }
    }

    // 4. Final sweep to ensure no stale SQLite WAL/SHM/journal sidecar remains alongside the freshly written m.db
    for (const suffix of ['-wal', '-shm', '-journal']) {
      try {
        await fs.promises.unlink(`${abs}${suffix}`);
      } catch {
        // ignore ENOENT
      }
    }

    return { ok: true, backupPath };
  });

  function isProtectedDiskPath(absTarget, dbPath) {
    const norm = path.resolve(absTarget);
    const parsed = path.parse(norm);
    // Never allow deleting filesystem roots (C:\, /)
    if (norm.toLowerCase() === parsed.root.toLowerCase()) return true;
    const home = path.resolve(os.homedir());
    if (norm.toLowerCase() === home.toLowerCase()) return true;
    if (dbPath) {
      const absDb = path.resolve(String(dbPath));
      const dbDir = path.dirname(absDb);
      if (
        norm.toLowerCase() === absDb.toLowerCase() ||
        norm.toLowerCase() === dbDir.toLowerCase() ||
        absDb.toLowerCase().startsWith(norm.toLowerCase() + path.sep)
      ) {
        return true;
      }
    }
    return false;
  }

  ipcMain.handle('engine:deleteDiskPaths', async (_event, payload) => {
    const { paths, libraryRoot, dbPath, permanently } = payload || {};
    const list = Array.isArray(paths) ? paths : [];
    const trashed = [];
    const missing = [];
    const errors = [];
    const seen = new Set();

    for (const raw of list) {
      if (!raw) continue;
      const cleanRel = String(raw).replace(/[\\/]+/g, path.sep);
      const candidates = [];
      if (path.isAbsolute(cleanRel)) {
        candidates.push(path.resolve(cleanRel));
      } else {
        if (libraryRoot) {
          candidates.push(path.resolve(String(libraryRoot), cleanRel));
          candidates.push(path.resolve(String(libraryRoot), 'Database2', cleanRel));
        }
        if (dbPath) {
          candidates.push(path.resolve(path.dirname(String(dbPath)), cleanRel));
        }
      }

      let foundPath = null;
      for (const cand of candidates) {
        try {
          if (fs.existsSync(cand)) {
            foundPath = cand;
            break;
          }
        } catch {
          // try next
        }
      }

      if (!foundPath) {
        missing.push(String(raw));
        continue;
      }

      const key = foundPath.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      if (isProtectedDiskPath(foundPath, dbPath)) {
        errors.push(`Refused to delete protected folder: ${foundPath}`);
        continue;
      }

      try {
        if (permanently) {
          await fs.promises.rm(foundPath, { recursive: true, force: true });
        } else {
          await shell.trashItem(foundPath);
        }
        trashed.push(foundPath);
      } catch (err) {
        errors.push(`${foundPath}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return { trashed, missing, errors };
  });

  ipcMain.handle('engine:readTrackAudio', async (_event, payload) => {
    const { libraryRoot, trackPath } = payload || {};
    if (!trackPath) return null;

    const cleanRel = String(trackPath).replace(/[\\/]+/g, path.sep);
    const candidates = [];
    if (path.isAbsolute(cleanRel)) {
      candidates.push(cleanRel);
    }
    if (libraryRoot) {
      candidates.push(path.resolve(String(libraryRoot), cleanRel));
      candidates.push(path.resolve(String(libraryRoot), 'Database2', cleanRel));
    }

    for (const candidate of candidates) {
      try {
        const stat = await fs.promises.stat(candidate);
        if (!stat.isFile()) continue;
        const buf = await fs.promises.readFile(candidate);
        const ext = path.extname(candidate).toLowerCase();
        return {
          bytes: new Uint8Array(buf),
          mimeType: MIME_TYPES[ext] || 'audio/mpeg',
          fullPath: candidate,
        };
      } catch {
        // try next candidate
      }
    }
    return null;
  });

  function getDefaultUpdateFolderPath() {
    let docsDir = os.homedir();
    try {
      docsDir = app.getPath('documents') || path.join(os.homedir(), 'Documents');
    } catch {
      docsDir = path.join(os.homedir(), 'Documents');
    }
    return path.join(docsDir, 'Rollin Cue Generator Updates');
  }

  function readAppVersionString() {
    let appVersion = '3.3.4';
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
      if (pkg && pkg.version) appVersion = String(pkg.version);
    } catch {
      // ignore
    }
    return appVersion;
  }

  function extractVersionFromName(filename) {
    const base = String(filename || '').replace(/\.[^.]+$/, '');
    const m = base.match(/(?:^|[^0-9])v?(\d+\.\d+(?:\.\d+){0,2})(?:$|[^0-9])/i);
    return m ? m[1] : '';
  }

  function versionTuple(text) {
    const parts = [];
    for (const piece of String(text || '').trim().replace(/^[vV]/, '').split('.')) {
      const digits = piece.replace(/\D/g, '');
      if (!digits) break;
      parts.push(parseInt(digits, 10));
    }
    return parts.length ? parts : [0];
  }

  function isVersionNewer(candidate, current) {
    if (!candidate) return false;
    const a = versionTuple(candidate);
    const b = versionTuple(current);
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const va = a[i] ?? 0;
      const vb = b[i] ?? 0;
      if (va > vb) return true;
      if (va < vb) return false;
    }
    return false;
  }

  function isUpdatePkgExt(name) {
    const low = String(name || '').toLowerCase();
    if (!low || low.startsWith('._')) return false;
    return low.endsWith('.exe') || low.endsWith('.msi') || low.endsWith('.zip');
  }

  function resolveUpdateFolderInput(requestedPath) {
    const raw = typeof requestedPath === 'string' ? requestedPath.trim() : '';
    if (!raw) return getDefaultUpdateFolderPath();
    if (raw.startsWith('~/') || raw.startsWith('~\\')) {
      return path.resolve(path.join(os.homedir(), raw.slice(2)));
    }
    if (path.isAbsolute(raw)) {
      return path.resolve(raw);
    }
    const low = raw.toLowerCase();
    if (low === 'rollin cue generator updates' || low === 'updates') {
      return getDefaultUpdateFolderPath();
    }
    const underHome = path.resolve(path.join(os.homedir(), raw));
    if (fs.existsSync(underHome)) return underHome;
    try {
      const docsDir = app.getPath('documents') || path.join(os.homedir(), 'Documents');
      const underDocs = path.resolve(path.join(docsDir, raw));
      if (fs.existsSync(underDocs)) return underDocs;
    } catch {
      // ignore
    }
    return getDefaultUpdateFolderPath();
  }

  function sha256OfFile(filePath) {
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(filePath));
    return hash.digest('hex').toLowerCase();
  }

  function installerMatchesManifest(filename, parsed) {
    if (!parsed || !parsed.version) return true;
    if (parsed.url) {
      const tail = path.basename(String(parsed.url).split('?')[0]).toLowerCase();
      if (tail && tail === filename.toLowerCase()) return true;
    }
    const fVer = extractVersionFromName(filename);
    if (!fVer) return true;
    return versionTuple(fVer).join('.') === versionTuple(parsed.version).join('.');
  }

  function ensureUpdateFolderOnDisk(requestedPath) {
    const dir = resolveUpdateFolderInput(requestedPath);
    const existed = fs.existsSync(dir);
    fs.mkdirSync(dir, { recursive: true });

    const appVersion = readAppVersionString();
    const readmePath = path.join(dir, 'README.txt');
    if (!fs.existsSync(readmePath)) {
      fs.writeFileSync(
        readmePath,
        [
          'Rollin Cue Generator — Local / USB Update Folder',
          '================================================',
          '',
          'Place any update package in this folder:',
          `  - Rollin-Cue-Generator-${appVersion}.zip or Rollin Cue Generator Setup ${appVersion}.exe`,
          '  - Optionally include update.json alongside the update file',
          '',
          'When you use "Update > Update from a USB stick / folder...", Rollin Cue Generator',
          'scans this folder automatically and verifies any update file before launching.',
          '',
        ].join('\r\n')
      );
    }

    // Seed bundled update files (e.g. Rollin-Cue-Generator-<ver>.zip & update.json) into user folder
    const seedDirs = [
      path.join(__dirname, 'updates'),
      process.resourcesPath ? path.join(process.resourcesPath, 'updates') : '',
      path.resolve(__dirname, '..', 'updates'),
      path.resolve(__dirname, '..', 'public', 'updates'),
    ].filter(Boolean);

    for (const seedDir of seedDirs) {
      if (!fs.existsSync(seedDir)) continue;
      if (path.resolve(seedDir).toLowerCase() === path.resolve(dir).toLowerCase()) continue;
      let foundPkgOrManifest = false;
      try {
        const entries = fs.readdirSync(seedDir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          const low = entry.name.toLowerCase();
          if (!isUpdatePkgExt(entry.name) && low !== 'update.json') continue;
          foundPkgOrManifest = true;

          const srcFile = path.join(seedDir, entry.name);
          const dstFile = path.join(dir, entry.name);
          const srcStat = fs.statSync(srcFile);
          if (srcStat.size === 0) continue;

          if (low === 'update.json') {
            let shouldWriteJson = !fs.existsSync(dstFile);
            if (!shouldWriteJson) {
              try {
                const srcRaw = fs.readFileSync(srcFile, 'utf8');
                const dstRaw = fs.readFileSync(dstFile, 'utf8');
                const srcVer = JSON.parse(srcRaw)?.version || '';
                const dstVer = JSON.parse(dstRaw)?.version || '';
                if (!dstVer || isVersionNewer(srcVer, dstVer)) {
                  shouldWriteJson = true;
                } else if (srcVer && srcVer === dstVer && srcRaw !== dstRaw) {
                  shouldWriteJson = true;
                }
              } catch {
                shouldWriteJson = true;
              }
            }
            if (shouldWriteJson) {
              fs.copyFileSync(srcFile, dstFile);
            }
          } else {
            // Remove older Rollin-Cue-Generator-*.zip archives when seeding the current version
            if (/^rollin-cue-generator-.*\.zip$/i.test(entry.name)) {
              try {
                for (const existing of fs.readdirSync(dir)) {
                  if (
                    /^rollin-cue-generator-.*\.zip$/i.test(existing) &&
                    existing.toLowerCase() !== low
                  ) {
                    fs.unlinkSync(path.join(dir, existing));
                  }
                }
              } catch {
                // ignore cleanup errors
              }
            }
            const needsCopy =
              !fs.existsSync(dstFile) || fs.statSync(dstFile).size !== srcStat.size;
            if (needsCopy) {
              fs.copyFileSync(srcFile, dstFile);
            }
          }
        }
      } catch {
        // ignore read/copy issues on seed dir
      }
      if (foundPkgOrManifest) break;
    }

    return { folderPath: dir, created: !existed };
  }

  ipcMain.handle('updater:ensureDefaultFolder', async () => {
    return ensureUpdateFolderOnDisk();
  });

  ipcMain.handle('updater:createFolder', async (_event, targetPath) => {
    if (typeof targetPath === 'string' && targetPath.trim() && path.isAbsolute(targetPath.trim())) {
      return ensureUpdateFolderOnDisk(targetPath.trim());
    }
    const defaultDir = getDefaultUpdateFolderPath();
    if (!fs.existsSync(defaultDir)) {
      return ensureUpdateFolderOnDisk(defaultDir);
    }
    const res = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Choose parent folder where "Rollin Cue Generator Updates" will be created',
      defaultPath: path.dirname(defaultDir),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths.length) {
      return null;
    }
    const chosen = path.resolve(res.filePaths[0]);
    const finalDir =
      path.basename(chosen).toLowerCase().includes('update')
        ? chosen
        : path.join(chosen, 'Rollin Cue Generator Updates');
    return ensureUpdateFolderOnDisk(finalDir);
  });

  ipcMain.handle('updater:browseFolder', async (_event, defaultPath) => {
    const defaultUpdates = getDefaultUpdateFolderPath();
    const downloadsDir = path.join(os.homedir(), 'Downloads');
    const desktopDir = path.join(os.homedir(), 'Desktop');
    let initialDir = fs.existsSync(defaultUpdates)
      ? defaultUpdates
      : fs.existsSync(downloadsDir)
      ? downloadsDir
      : fs.existsSync(desktopDir)
      ? desktopDir
      : os.homedir();

    const resolvedDefault = resolveUpdateFolderInput(defaultPath);
    if (resolvedDefault && fs.existsSync(resolvedDefault)) {
      initialDir = resolvedDefault;
    }

    const res = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Select update folder (USB stick or local folder)',
      defaultPath: initialDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths.length) {
      return null;
    }
    return path.resolve(res.filePaths[0]);
  });

  ipcMain.handle('updater:browseFile', async (_event, defaultPath) => {
    const defaultUpdates = getDefaultUpdateFolderPath();
    const downloadsDir = path.join(os.homedir(), 'Downloads');
    let initialDir = fs.existsSync(defaultUpdates)
      ? defaultUpdates
      : fs.existsSync(downloadsDir)
      ? downloadsDir
      : os.homedir();

    const resolvedDefault = resolveUpdateFolderInput(defaultPath);
    if (resolvedDefault && fs.existsSync(resolvedDefault)) {
      initialDir = resolvedDefault;
    }

    const res = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Select update file (.exe installer, .msi, .zip, or update.json)',
      defaultPath: initialDir,
      properties: ['openFile'],
      filters: [
        { name: 'Update files', extensions: ['exe', 'msi', 'zip', 'json'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths.length) {
      return null;
    }

    const chosen = path.resolve(res.filePaths[0]);
    const dir = path.dirname(chosen);
    const low = path.basename(chosen).toLowerCase();

    if (low.endsWith('.json')) {
      const rawJson = fs.readFileSync(chosen, 'utf8');
      let parsed = null;
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        parsed = null;
      }
      let installerPath = '';
      let installerName = '';
      let installerSha256 = '';
      const tryNames = [];
      if (parsed && parsed.url) {
        tryNames.push(path.basename(String(parsed.url).split('?')[0]));
      }
      if (parsed && parsed.version) {
        tryNames.push(`Rollin Cue Generator Setup ${parsed.version}.exe`);
        tryNames.push(`Rollin-Cue-Generator-Setup-${parsed.version}.exe`);
        tryNames.push(`Rollin-Cue-Generator-${parsed.version}.zip`);
        tryNames.push(`AutoCue-EngineDJ-Setup-${parsed.version}.exe`);
      }
      for (const nm of tryNames) {
        const p = path.join(dir, nm);
        if (fs.existsSync(p) && fs.statSync(p).isFile()) {
          installerPath = p;
          installerName = path.basename(p);
          break;
        }
      }
      if (!installerPath) {
        for (const entry of fs.readdirSync(dir)) {
          if (isUpdatePkgExt(entry) && installerMatchesManifest(entry, parsed)) {
            const p = path.join(dir, entry);
            if (fs.statSync(p).isFile()) {
              installerPath = p;
              installerName = entry;
              break;
            }
          }
        }
      }
      if (installerPath) {
        installerSha256 = sha256OfFile(installerPath);
      }
      return {
        localPath: chosen,
        folderPath: dir,
        rawJson,
        installerPath,
        installerName,
        installerSha256,
      };
    }

    return {
      localPath: chosen,
      folderPath: dir,
      rawJson: '',
      installerPath: chosen,
      installerName: path.basename(chosen),
      installerSha256: sha256OfFile(chosen),
      extractedVersion: extractVersionFromName(path.basename(chosen)),
      standaloneFile: true,
    };
  });

  ipcMain.handle('updater:findInFolder', async (_event, folderPath) => {
    const appVersion = readAppVersionString();
    const resolvedTarget =
      typeof folderPath === 'string' && folderPath.trim()
        ? resolveUpdateFolderInput(folderPath)
        : '';

    const searchRoots = [];
    if (resolvedTarget && fs.existsSync(resolvedTarget)) {
      searchRoots.push({ dir: resolvedTarget, targeted: true });
    } else {
      const defDir = getDefaultUpdateFolderPath();
      if (fs.existsSync(defDir)) searchRoots.push({ dir: defDir, targeted: true });
      if (process.platform === 'win32') {
        for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
          const drive = `${letter}:\\`;
          if (fs.existsSync(drive)) searchRoots.push({ dir: drive, targeted: false });
        }
      }
      const downloadsDir = path.join(os.homedir(), 'Downloads');
      const desktopDir = path.join(os.homedir(), 'Desktop');
      if (fs.existsSync(downloadsDir)) searchRoots.push({ dir: downloadsDir, targeted: false });
      if (fs.existsSync(desktopDir)) searchRoots.push({ dir: desktopDir, targeted: false });
    }

    const candidates = [];
    const seenCandidates = new Set();
    const pairedInstallers = new Set();
    const visitedDirs = new Set();

    const inspectDirectory = (dir, allowAnyPkg) => {
      const dirKey = process.platform === 'win32' ? path.resolve(dir).toLowerCase() : path.resolve(dir);
      if (visitedDirs.has(dirKey)) return;
      visitedDirs.add(dirKey);

      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }

      const fileEntries = entries.filter((e) => e.isFile());
      const jsonFiles = fileEntries.filter((e) => e.name.toLowerCase().endsWith('.json'));
      jsonFiles.sort((a, b) => {
        const aIs = a.name.toLowerCase() === 'update.json' ? 0 : 1;
        const bIs = b.name.toLowerCase() === 'update.json' ? 0 : 1;
        return aIs - bIs;
      });

      for (const jf of jsonFiles) {
        const jsonPath = path.join(dir, jf.name);
        try {
          const rawJson = fs.readFileSync(jsonPath, 'utf8');
          let parsed = null;
          try {
            parsed = JSON.parse(rawJson);
          } catch {
            parsed = null;
          }
          if (jf.name.toLowerCase() !== 'update.json') {
            const looksLikeManifest =
              parsed &&
              typeof parsed === 'object' &&
              !Array.isArray(parsed) &&
              typeof parsed.version === 'string' &&
              ('url' in parsed || 'notes' in parsed || 'sha256' in parsed) &&
              !('dependencies' in parsed);
            if (!looksLikeManifest) continue;
          }

          let installerPath = '';
          let installerName = '';
          let installerSha256 = '';

          const tryNames = [];
          if (parsed && parsed.url) {
            tryNames.push(path.basename(String(parsed.url).split('?')[0]));
          }
          if (parsed && parsed.version) {
            tryNames.push(`Rollin Cue Generator Setup ${parsed.version}.exe`);
            tryNames.push(`Rollin-Cue-Generator-Setup-${parsed.version}.exe`);
            tryNames.push(`Rollin-Cue-Generator-${parsed.version}.zip`);
            tryNames.push(`AutoCue-EngineDJ-Setup-${parsed.version}.exe`);
            tryNames.push(`Rollin Cue Generator Setup ${parsed.version}.msi`);
          }
          tryNames.push('AutoCueEngineDJ.exe');

          for (const nm of tryNames) {
            if (!nm) continue;
            const p = path.join(dir, nm);
            if (fs.existsSync(p) && fs.statSync(p).isFile()) {
              installerPath = p;
              installerName = path.basename(p);
              break;
            }
          }

          if (!installerPath) {
            for (const fe of fileEntries) {
              if (
                isUpdatePkgExt(fe.name) &&
                installerMatchesManifest(fe.name, parsed)
              ) {
                installerPath = path.join(dir, fe.name);
                installerName = fe.name;
                break;
              }
            }
          }

          if (installerPath) {
            const pKey =
              process.platform === 'win32' ? installerPath.toLowerCase() : installerPath;
            pairedInstallers.add(pKey);
            installerSha256 = sha256OfFile(installerPath);
          }

          const hasRemoteUrl = Boolean(parsed && parsed.url && /^https?:\/\//i.test(parsed.url));
          const isNewerManifest = Boolean(parsed && parsed.version && isVersionNewer(String(parsed.version), appVersion));
          const isStaleSeed = !installerPath && !isNewerManifest && !hasRemoteUrl;

          if (!isStaleSeed) {
            const key = process.platform === 'win32' ? jsonPath.toLowerCase() : jsonPath;
            if (!seenCandidates.has(key)) {
              seenCandidates.add(key);
              candidates.push({
                localPath: jsonPath,
                folderPath: dir,
                rawJson,
                installerPath,
                installerName,
                installerSha256,
              });
            }
          }
        } catch {
          // skip unreadable json
        }
      }

      // Detect standalone installer/update packages (.exe, .msi, .zip) in this folder
      for (const fe of fileEntries) {
        if (!isUpdatePkgExt(fe.name)) continue;
        const low = fe.name.toLowerCase();
        if (!allowAnyPkg && !low.startsWith('rollin') && !low.startsWith('autocue')) {
          continue;
        }
        const fullPath = path.join(dir, fe.name);
        const pKey = process.platform === 'win32' ? fullPath.toLowerCase() : fullPath;
        if (pairedInstallers.has(pKey) || seenCandidates.has(pKey)) continue;
        seenCandidates.add(pKey);
        try {
          candidates.push({
            localPath: fullPath,
            folderPath: dir,
            rawJson: '',
            installerPath: fullPath,
            installerName: fe.name,
            installerSha256: sha256OfFile(fullPath),
            extractedVersion: extractVersionFromName(fe.name),
            standaloneFile: true,
          });
        } catch {
          // skip unreadable file
        }
      }
    };

    const walkFolder = (dir, depth, maxDepth, targeted) => {
      if (depth > maxDepth) return;
      const baseLow = path.basename(dir).toLowerCase();
      const isNamedUpdateDir =
        targeted ||
        baseLow.includes('rollin') ||
        baseLow.includes('autocue') ||
        baseLow === 'updates';
      inspectDirectory(dir, isNamedUpdateDir);

      for (const sub of [
        'Rollin Cue Generator',
        'Rollin Cue Generator Updates',
        'Rollin Cue Generator Update',
        'autocue',
        'updates',
        'Updates',
      ]) {
        const subDir = path.join(dir, sub);
        if (fs.existsSync(subDir)) {
          inspectDirectory(subDir, true);
        }
      }

      if (depth === maxDepth) return;
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const low = entry.name.toLowerCase();
          if (low === 'node_modules' || low === '.git' || low === '$recycle.bin') continue;
          walkFolder(path.join(dir, entry.name), depth + 1, maxDepth, targeted);
        }
      } catch {
        // ignore unreadable directories
      }
    };

    const maxDepth = resolvedTarget ? 3 : 1;
    for (const root of searchRoots) {
      if (fs.existsSync(root.dir)) {
        walkFolder(root.dir, 0, maxDepth, root.targeted);
      }
    }

    // If the configured folder had no update packages yet, also scan bundled updates/, USB drives, Downloads, and Desktop
    if (candidates.length === 0 && resolvedTarget) {
      const fallbackRoots = [];
      const seedUpdates = path.join(__dirname, 'updates');
      if (fs.existsSync(seedUpdates)) fallbackRoots.push({ dir: seedUpdates, targeted: true });
      const defDir = getDefaultUpdateFolderPath();
      if (fs.existsSync(defDir)) fallbackRoots.push({ dir: defDir, targeted: true });
      if (process.platform === 'win32') {
        for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
          const drive = `${letter}:\\`;
          if (fs.existsSync(drive)) fallbackRoots.push({ dir: drive, targeted: false });
        }
      }
      const downloadsDir = path.join(os.homedir(), 'Downloads');
      const desktopDir = path.join(os.homedir(), 'Desktop');
      if (fs.existsSync(downloadsDir)) fallbackRoots.push({ dir: downloadsDir, targeted: false });
      if (fs.existsSync(desktopDir)) fallbackRoots.push({ dir: desktopDir, targeted: false });

      for (const root of fallbackRoots) {
        if (fs.existsSync(root.dir)) {
          walkFolder(root.dir, 0, 1, root.targeted);
        }
      }
    }

    return {
      checkedFolder: resolvedTarget,
      candidates,
    };
  });

  ipcMain.handle('updater:runInstaller', async (_event, installerPath) => {
    const abs = path.resolve(String(installerPath || ''));
    if (!fs.existsSync(abs)) {
      throw new Error(`Installer not found: ${abs}`);
    }
    const low = abs.toLowerCase();
    if (low.endsWith('.exe') || low.endsWith('.msi')) {
      const exitCleanly = () => {
        setTimeout(() => {
          try {
            stopActiveFolderWatch();
          } catch {
            // ignore
          }
          try {
            app.exit(0);
          } catch {
            try {
              app.quit();
            } catch {
              // ignore
            }
          }
        }, 900);
      };
      const openErr = await shell.openPath(abs);
      if (!openErr) {
        exitCleanly();
        return { ok: true, launched: true };
      }
      if (low.endsWith('.exe')) {
        try {
          const child = spawn(abs, [], {
            cwd: path.dirname(abs),
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
          });
          child.unref();
          exitCleanly();
          return { ok: true, launched: true };
        } catch (err) {
          return {
            ok: false,
            launched: false,
            error: err instanceof Error ? err.message : openErr,
          };
        }
      }
      return { ok: false, launched: false, error: openErr };
    }
    const errStr = await shell.openPath(abs);
    if (!errStr) {
      return { ok: true, launched: true };
    }
    shell.showItemInFolder(abs);
    return { ok: true, launched: false };
  });

  ipcMain.handle('updater:openFolder', async (_event, requestedPath) => {
    let res;
    try {
      res = ensureUpdateFolderOnDisk(requestedPath);
    } catch {
      res = ensureUpdateFolderOnDisk();
    }
    const errStr = await shell.openPath(res.folderPath);
    return {
      folderPath: res.folderPath,
      opened: !errStr,
    };
  });

  ipcMain.handle('updater:openExternal', async (_event, rawUrl) => {
    const clean = String(rawUrl || '').trim();
    if (!/^https?:\/\//i.test(clean)) {
      return { ok: false, error: 'Only http/https links can be opened.' };
    }
    try {
      await shell.openExternal(clean);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  function isOfficialGitHubReleaseAssetUrl(rawUrl) {
    return /^https:\/\/github\.com\/markclarke2-prog\/Rolling-Cue-Gen\/releases\/download\//i.test(
      String(rawUrl || '').trim()
    );
  }

  function nodeRequestWithRedirects(rawUrl, options = {}, maxRedirects = 10) {
    const accept = options.accept || '*/*';
    const timeoutMs = Number(options.timeoutMs || 25000);
    const userAgent = `Rollin-Cue-Generator/${readAppVersionString()}`;

    return new Promise((resolve, reject) => {
      const attempt = (currentUrl, remaining, isRedirected) => {
        let parsed;
        try {
          parsed = new URL(currentUrl);
        } catch {
          reject(new Error(`Invalid URL: ${currentUrl}`));
          return;
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          reject(new Error(`Unsupported protocol: ${parsed.protocol}`));
          return;
        }
        const transport = parsed.protocol === 'https:' ? https : http;
        const headers = isRedirected
          ? { 'User-Agent': userAgent }
          : {
              'User-Agent': userAgent,
              Accept: accept,
              'Cache-Control': 'no-cache',
            };
        const req = transport.get(parsed, { headers }, (res) => {
          const code = Number(res.statusCode || 0);
          const loc = res.headers && res.headers.location;
          if ([301, 302, 303, 307, 308].includes(code) && loc) {
            res.resume();
            if (remaining <= 0) {
              reject(new Error('Too many redirects while contacting update server.'));
              return;
            }
            try {
              const nextUrl = new URL(loc, currentUrl).href;
              attempt(nextUrl, remaining - 1, true);
            } catch (err) {
              reject(err);
            }
            return;
          }
          resolve({ res, finalUrl: currentUrl });
        });
        req.setTimeout(timeoutMs, () => {
          req.destroy(new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s.`));
        });
        req.on('error', (err) => reject(err));
      };
      attempt(rawUrl, maxRedirects, false);
    });
  }

  ipcMain.handle('updater:fetchText', async (_event, payload) => {
    const rawUrl = String(payload?.url || '').trim();
    const accept = String(payload?.accept || 'application/json, text/plain, */*');
    if (!/^https?:\/\//i.test(rawUrl)) {
      return { ok: false, status: 0, text: '', error: 'Only http/https update URLs are supported.' };
    }

    const userAgent = `Rollin-Cue-Generator/${readAppVersionString()}`;

    // 1. Try Electron net.fetch (uses OS proxy/cert store) with a 15s timeout
    if (net && typeof net.fetch === 'function') {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const resp = await net.fetch(rawUrl, {
          redirect: 'follow',
          cache: 'no-store',
          signal: controller.signal,
          headers: {
            'User-Agent': userAgent,
            Accept: accept,
            'Cache-Control': 'no-cache',
          },
        });
        clearTimeout(timer);
        const text = await resp.text();
        if (resp.ok) {
          return { ok: true, status: resp.status, text };
        }
        // If GitHub / server answered a real 4xx/5xx, still allow Node fallback on 5xx/0
        if (resp.status >= 400 && resp.status < 500) {
          return {
            ok: false,
            status: resp.status,
            text,
            error: `Update server answered ${resp.status}.`,
          };
        }
      } catch {
        clearTimeout(timer);
        // Fall through to Node https/http
      }
    }

    // 2. Fallback: direct Node https/http request with redirect following
    try {
      const { res } = await nodeRequestWithRedirects(rawUrl, { accept, timeoutMs: 20000 });
      const status = Number(res.statusCode || 0);
      const chunks = [];
      let total = 0;
      const MAX_BYTES = 4 * 1024 * 1024;
      await new Promise((resolve, reject) => {
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > MAX_BYTES) {
            res.destroy(new Error('Update response exceeded size limit.'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', resolve);
        res.on('error', reject);
      });
      const text = Buffer.concat(chunks).toString('utf8');
      if (status >= 200 && status < 300) {
        return { ok: true, status, text };
      }
      return {
        ok: false,
        status,
        text,
        error: `Update server answered ${status}.`,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        text: '',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle('updater:downloadToFolder', async (_event, payload) => {
    const primaryUrl = String(payload?.downloadUrl || '').trim();
    const expectedSha256 = String(payload?.expectedSha256 || '').trim().toLowerCase();
    const fallbackList = Array.isArray(payload?.fallbackUrls)
      ? payload.fallbackUrls.map((u) => String(u || '').trim()).filter(Boolean)
      : [];
    const candidates = Array.from(new Set([primaryUrl, ...fallbackList].filter(Boolean)));
    if (candidates.length === 0) {
      return { ok: false, error: 'Missing download URL.' };
    }

    let folderPath;
    try {
      folderPath = ensureUpdateFolderOnDisk(payload?.folderPath).folderPath;
    } catch (folderErr) {
      logDesktopCrash('updater:downloadToFolder:folderFallback', folderErr);
      try {
        folderPath = ensureUpdateFolderOnDisk().folderPath;
      } catch {
        folderPath = path.join(os.tmpdir(), 'Rollin Cue Generator Updates');
        fs.mkdirSync(folderPath, { recursive: true });
      }
    }

    let lastError = 'Download failed.';

    const emitProgress = (filename, receivedBytes, expectedTotal, force = false) => {
      const now = Date.now();
      if (!force && now - emitProgress.lastSent < 140) return;
      emitProgress.lastSent = now;
      if (mainWindow && !mainWindow.isDestroyed()) {
        const percent =
          expectedTotal > 0
            ? Math.min(100, Math.round((receivedBytes / expectedTotal) * 100))
            : -1;
        mainWindow.webContents.send('updater:downloadProgress', {
          filename,
          receivedBytes,
          totalBytes: expectedTotal,
          percent,
        });
      }
    };
    emitProgress.lastSent = 0;

    const streamViaNetFetch = async (candidateUrl, safeName, writer, hash, headBytes) => {
      const fetchFn = net && typeof net.fetch === 'function' ? net.fetch.bind(net) : fetch;
      const controller = new AbortController();
      let stallTimer = setTimeout(() => controller.abort(), 35000);
      const bumpStall = () => {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => controller.abort(), 35000);
      };
      let resp;
      try {
        resp = await fetchFn(candidateUrl, {
          redirect: 'follow',
          signal: controller.signal,
          headers: {
            'User-Agent': `Rollin-Cue-Generator/${readAppVersionString()}`,
            Accept: 'application/octet-stream,*/*',
          },
        });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status} at ${candidateUrl}`);
        }
        const expectedTotal = Number(resp.headers?.get?.('content-length') || 0);
        let totalBytes = 0;
        emitProgress(safeName, 0, expectedTotal, true);

        if (resp.body && typeof resp.body.getReader === 'function') {
          const reader = resp.body.getReader();
          while (true) {
            bumpStall();
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.length === 0) continue;
            const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
            totalBytes += chunk.length;
            hash.update(chunk);
            if (headBytes.length < 4) {
              for (let b = 0; b < chunk.length && headBytes.length < 4; b += 1) {
                headBytes.push(chunk[b]);
              }
            }
            if (!writer.write(chunk)) {
              await new Promise((resolve, reject) => {
                writer.once('drain', resolve);
                writer.once('error', reject);
              });
            }
            emitProgress(safeName, totalBytes, expectedTotal);
          }
        } else {
          bumpStall();
          const arrBuf = await resp.arrayBuffer();
          const chunk = Buffer.from(arrBuf);
          totalBytes = chunk.length;
          hash.update(chunk);
          for (let b = 0; b < chunk.length && headBytes.length < 4; b += 1) {
            headBytes.push(chunk[b]);
          }
          writer.write(chunk);
          emitProgress(safeName, totalBytes, expectedTotal || totalBytes, true);
        }
        emitProgress(safeName, totalBytes, expectedTotal || totalBytes, true);
        return totalBytes;
      } finally {
        clearTimeout(stallTimer);
      }
    };

    const streamViaNodeHttps = async (candidateUrl, safeName, writer, hash, headBytes) => {
      const { res } = await nodeRequestWithRedirects(
        candidateUrl,
        { accept: 'application/octet-stream,*/*', timeoutMs: 35000 },
        10
      );
      const status = Number(res.statusCode || 0);
      if (status < 200 || status >= 300) {
        res.resume();
        throw new Error(`HTTP ${status} at ${candidateUrl}`);
      }
      const expectedTotal = Number(res.headers['content-length'] || 0);
      let totalBytes = 0;
      emitProgress(safeName, 0, expectedTotal, true);

      await new Promise((resolve, reject) => {
        let stallTimer = setTimeout(() => {
          res.destroy(new Error('Download stalled for 35s with no data received.'));
        }, 35000);
        const resetStall = () => {
          clearTimeout(stallTimer);
          stallTimer = setTimeout(() => {
            res.destroy(new Error('Download stalled for 35s with no data received.'));
          }, 35000);
        };
        const finish = (err) => {
          clearTimeout(stallTimer);
          if (err) reject(err);
          else resolve();
        };

        res.on('data', (chunk) => {
          resetStall();
          totalBytes += chunk.length;
          hash.update(chunk);
          if (headBytes.length < 4) {
            for (let b = 0; b < chunk.length && headBytes.length < 4; b += 1) {
              headBytes.push(chunk[b]);
            }
          }
          if (!writer.write(chunk)) {
            res.pause();
            writer.once('drain', () => res.resume());
          }
          emitProgress(safeName, totalBytes, expectedTotal);
        });
        res.on('end', () => {
          emitProgress(safeName, totalBytes, expectedTotal || totalBytes, true);
          finish();
        });
        res.on('error', finish);
        writer.once('error', finish);
      });
      return totalBytes;
    };

    const finalizeFile = async (partPath, targetPath) => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          if (fs.existsSync(targetPath)) {
            try {
              fs.unlinkSync(targetPath);
            } catch {
              // file may be locked by Windows Defender or previous installer
            }
          }
          fs.renameSync(partPath, targetPath);
          return targetPath;
        } catch {
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      // Fallback: keep downloaded package under a fresh non-colliding filename
      const ext = path.extname(targetPath);
      const base = targetPath.slice(0, targetPath.length - ext.length);
      const altPath = `${base}-${Date.now()}${ext}`;
      fs.renameSync(partPath, altPath);
      return altPath;
    };

    for (let i = 0; i < candidates.length; i += 1) {
      const candidateUrl = candidates[i];
      const cleanPath = candidateUrl.split('?')[0];
      if (!/\.(exe|msi|zip)$/i.test(cleanPath)) {
        continue;
      }

      const urlObj = new URL(candidateUrl);
      const rawName = decodeURIComponent(
        path.basename(urlObj.pathname) || 'Rollin-Cue-Generator-update.zip'
      );
      const safeName =
        rawName.replace(/[<>:"/\\|?*]+/g, '_') || 'Rollin-Cue-Generator-update.zip';
      const filePath = path.join(folderPath, safeName);
      const partPath = `${filePath}.${Date.now()}.part`;

      const tryTransport = async (useNodeHttps) => {
        if (fs.existsSync(partPath)) {
          try { fs.unlinkSync(partPath); } catch { /* ignore */ }
        }
        const hash = crypto.createHash('sha256');
        const headBytes = [];
        const writer = fs.createWriteStream(partPath);
        try {
          const totalBytes = useNodeHttps
            ? await streamViaNodeHttps(candidateUrl, safeName, writer, hash, headBytes)
            : await streamViaNetFetch(candidateUrl, safeName, writer, hash, headBytes);
          await new Promise((resolve, reject) => {
            writer.end((err) => (err ? reject(err) : resolve()));
          });
          return { totalBytes, headBytes, actualSha: hash.digest('hex').toLowerCase() };
        } catch (streamErr) {
          try { writer.destroy(); } catch { /* ignore */ }
          if (fs.existsSync(partPath)) {
            try { fs.unlinkSync(partPath); } catch { /* ignore */ }
          }
          throw streamErr;
        }
      };

      try {
        // Prefer Node https first for direct GitHub Releases streaming; fall back to Electron net.fetch (OS proxy/VPN)
        let dlResult;
        try {
          dlResult = await tryTransport(true);
        } catch (firstErr) {
          logDesktopCrash('updater:downloadToFolder:nodeHttpsFallback', firstErr);
          dlResult = await tryTransport(false);
        }

        const { totalBytes, headBytes, actualSha } = dlResult;

        if (/\.zip$/i.test(cleanPath) && (totalBytes < 64 || headBytes[0] !== 0x50 || headBytes[1] !== 0x4b)) {
          try { fs.unlinkSync(partPath); } catch { /* ignore */ }
          lastError = 'Downloaded file was not a valid ZIP archive.';
          continue;
        }
        if (/\.exe$/i.test(cleanPath) && (totalBytes < 65536 || headBytes[0] !== 0x4d || headBytes[1] !== 0x5a)) {
          try { fs.unlinkSync(partPath); } catch { /* ignore */ }
          lastError = 'Downloaded file was not a valid Windows .exe installer.';
          continue;
        }
        if (/\.msi$/i.test(cleanPath) && (totalBytes < 4096 || headBytes[0] !== 0xd0 || headBytes[1] !== 0xcf)) {
          try { fs.unlinkSync(partPath); } catch { /* ignore */ }
          lastError = 'Downloaded file was not a valid Windows .msi installer.';
          continue;
        }

        const usedFallback = i > 0;
        let sha256Match;
        if (!usedFallback && expectedSha256) {
          if (actualSha === expectedSha256) {
            sha256Match = true;
          } else if (isOfficialGitHubReleaseAssetUrl(candidateUrl)) {
            sha256Match = false;
          } else {
            try { fs.unlinkSync(partPath); } catch { /* ignore */ }
            lastError = 'Downloaded file checksum did not match update.json.';
            continue;
          }
        }

        const finalFilePath = await finalizeFile(partPath, filePath);
        return {
          ok: true,
          filePath: finalFilePath,
          folderPath,
          filename: path.basename(finalFilePath),
          usedUrl: candidateUrl,
          usedFallback,
          sha256Match,
          size: totalBytes,
        };
      } catch (err) {
        if (fs.existsSync(partPath)) {
          try { fs.unlinkSync(partPath); } catch { /* ignore */ }
        }
        logDesktopCrash('updater:downloadToFolder', err);
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      ok: false,
      folderPath,
      error: lastError,
    };
  });
  ipcMain.handle('window:isFullScreen', () => {
    return Boolean(
      mainWindow &&
        !mainWindow.isDestroyed() &&
        (mainWindow.isMaximized() || mainWindow.isFullScreen())
    );
  });

  ipcMain.handle('window:setFullScreen', (_event, next) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const flag = Boolean(next);
    if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
    if (flag) {
      if (!mainWindow.isMaximized()) mainWindow.maximize();
    } else if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    }
    return mainWindow.isMaximized();
  });

  ipcMain.handle('window:toggleFullScreen', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
    return mainWindow.isMaximized();
  });

  // Persistent desktop BandCurves cache stored inside userData/band-cache
  function resolveBandCacheFile(cacheKey) {
    const dir = path.join(app.getPath('userData'), 'band-cache');
    fs.mkdirSync(dir, { recursive: true });
    const hex = crypto.createHash('sha1').update(String(cacheKey || '')).digest('hex');
    return path.join(dir, `${hex}.json`);
  }

  ipcMain.handle('cache:readBands', async (_event, cacheKey) => {
    try {
      const file = resolveBandCacheFile(cacheKey);
      if (!fs.existsSync(file)) return null;
      const raw = await fs.promises.readFile(file, 'utf8');
      return JSON.parse(raw);
    } catch {
      return null;
    }
  });

  ipcMain.handle('cache:writeBands', async (_event, payload) => {
    try {
      const { key, data } = payload || {};
      if (!key || !data) return false;
      const file = resolveBandCacheFile(key);
      await fs.promises.writeFile(file, JSON.stringify(data), 'utf8');
      return true;
    } catch {
      return false;
    }
  });

  // Smart Folder Watch for auto-detecting newly added audio tracks
  ipcMain.handle('library:startWatch', async (_event, folderPath) => {
    stopActiveFolderWatch();
    const raw = typeof folderPath === 'string' ? folderPath.trim() : '';
    if (!raw) return { watching: false, folderPath: '' };
    const abs = path.resolve(raw);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
      return { watching: false, folderPath: abs, error: 'Folder does not exist.' };
    }
    try {
      startActiveFolderWatch(abs);
      return { watching: true, folderPath: abs };
    } catch (err) {
      return {
        watching: false,
        folderPath: abs,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle('library:stopWatch', async () => {
    stopActiveFolderWatch();
    return { watching: false };
  });

  ipcMain.handle('library:readWatchedFiles', async (_event, filePaths) => {
    const out = [];
    const list = Array.isArray(filePaths) ? filePaths : [];
    const watchRoot = activeWatchDir ? path.resolve(activeWatchDir).toLowerCase() : '';
    for (const rawPath of list.slice(0, 64)) {
      try {
        const abs = path.resolve(String(rawPath || ''));
        const ext = path.extname(abs).toLowerCase();
        if (!WATCH_AUDIO_EXTS.has(ext)) continue;
        if (watchRoot) {
          const absLow = abs.toLowerCase();
          if (absLow !== watchRoot && !absLow.startsWith(`${watchRoot}${path.sep}`)) {
            continue;
          }
        }
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
        const buf = await fs.promises.readFile(abs);
        out.push({
          path: abs,
          filename: path.basename(abs),
          mimeType: MIME_TYPES[ext] || 'application/octet-stream',
          bytes: new Uint8Array(buf),
        });
      } catch {
        // skip unreadable file
      }
    }
    return out;
  });

  // Native Web BPM Lookup (SongBPM + Deezer) for Windows Desktop app
  const desktopBpmCache = new Map();
  const DESKTOP_BPM_TTL_MS = 1000 * 60 * 60 * 12;
  const BPM_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

  const bpmFetch = async (url, init = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const fn = net && typeof net.fetch === 'function' ? net.fetch.bind(net) : globalThis.fetch;
      return await fn(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  const decodeEntities = (s) =>
    String(s || '')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
      .trim();

  const stripDjPrefixes = (s) => {
    let out = String(s || '').trim();
    for (let i = 0; i < 4; i++) {
      const prev = out;
      out = out.replace(/^\s*(?:\[[^\]]{1,24}\]|\(\d{2,3}(?:\.\d+)?\s*(?:bpm)?\)|\(\d{1,2}[ABmd]\))\s*[-–—._)]*\s*/i, '');
      out = out.replace(/^\s*(?:\d{1,3}(?:\.\d+)?\s*(?:bpm)?|\d{1,2}[ABmd])\s*[-–—._)]\s+/i, '');
      if (out === prev) break;
    }
    return out.trim();
  };

  const cleanDjStr = (raw) => {
    if (!raw) return '';
    const s = String(raw)
      .replace(/\.(mp3|wav|flac|aiff|aif|m4a|ogg|aac|alac|opus|wma)$/i, '')
      .replace(/\[(?:320\s*kbps|256\s*kbps|128\s*kbps|flac|wav|mp3|clean|dirty|explicit|intro|outro|extended|radio|master|hq|hd|qh|quick\s*hit|bpm\s*supreme|djcity|club\s*killers|direct\s*music\s*service|dms)[^\]]*\]/gi, ' ')
      .replace(/\((?:intro\s*(?:clean|dirty)?|outro\s*(?:clean|dirty)?|clean|dirty|explicit|qh|quick\s*hit|acapella\s*(?:in|out)|short\s*edit|super\s*short|bpm\s*supreme[^)]*|djcity[^)]*|club\s*killers[^)]*|20\d{2}\s*remaster(?:ed)?|remaster(?:ed)?)\)/gi, ' ')
      .replace(/_/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return stripDjPrefixes(s).replace(/\s+/g, ' ').trim();
  };

  const stripMixTags = (s) =>
    String(s || '')
      .replace(/\((?:original|extended|club|radio|clean|dirty|intro|outro|main|album|single|uk|us)\s*(?:mix|edit|version|radio\s*edit)?\)/gi, ' ')
      .replace(/\s*[-–—]\s*(?:original|extended|club|radio|clean|dirty)\s*(?:mix|edit|version)\s*$/i, ' ')
      .replace(/\((?:feat\.?|ft\.?|featuring|with)\s+[^)]+\)/gi, ' ')
      .replace(/\b(?:feat\.?|ft\.?|featuring)\s+.+$/i, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const isPrefixSeg = (seg) => {
    const t = String(seg || '').trim();
    if (!t) return true;
    if (/^\d{1,3}(?:\.\d+)?\s*(?:bpm)?$/i.test(t)) return true;
    if (/^\d{1,2}[ABmd]$/i.test(t)) return true;
    if (/^[A-G][#b]?\s*(?:min|maj|m)?$/i.test(t) && t.length <= 4) return true;
    return false;
  };

  const tokenizeBpm = (s) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((w) => w.length > 0 && !['feat', 'ft', 'featuring', 'the', 'and', 'a', 'an', 'of', 'with'].includes(w));

  const overlapScore = (target, cand) => {
    const a = tokenizeBpm(target);
    const b = tokenizeBpm(cand);
    if (!a.length || !b.length) return 0;
    const setB = new Set(b);
    let hits = 0;
    for (const w of a) if (setB.has(w)) hits++;
    return (hits / a.length) * 0.75 + (hits / b.length) * 0.25;
  };

  const scoreCand = (qArtist, qTitle, qRemixer, cArtist, cTitle, extraArtists = '') => {
    const nqT = stripMixTags(qTitle);
    const ncT = stripMixTags(cTitle);
    const allCandArt = [cArtist, extraArtists].filter(Boolean).join(' ');
    const titleScore = Math.max(
      overlapScore(qTitle, cTitle),
      nqT ? overlapScore(nqT, cTitle) : 0,
      nqT && ncT ? overlapScore(nqT, ncT) : 0
    );
    let artistScore = 0.7;
    if (qArtist) {
      const parts = qArtist.split(/\s*(?:,|&|\bx\b|\bvs\.?\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\/)\s*/i).map((p) => p.trim()).filter(Boolean);
      artistScore = Math.max(
        overlapScore(qArtist, allCandArt),
        overlapScore(qArtist, `${allCandArt} ${cTitle}`) * 0.92,
        ...parts.map((p) => overlapScore(p, `${allCandArt} ${cTitle}`) * 0.9)
      );
    }
    let score = qArtist ? titleScore * 0.62 + artistScore * 0.38 : titleScore;
    if (qArtist && artistScore < 0.25 && titleScore >= 0.92 && tokenizeBpm(nqT || qTitle).length >= 2) {
      score = Math.max(score, 0.58);
    }
    const wantsRemix = Boolean(qRemixer) || /\b(remix|vip|bootleg|rework|flip)\b/i.test(qTitle);
    const candRemix = /\b(remix|vip|bootleg|rework|flip|sped up|slowed|nightcore|acoustic|karaoke|tribute|cover|instrumental)\b/i.test(cTitle);
    if (wantsRemix && qRemixer) {
      if (cTitle.toLowerCase().includes(qRemixer.toLowerCase())) score += 0.14;
    } else if (!wantsRemix && candRemix) {
      score -= 0.22;
    }
    if (/\b(karaoke|tribute|cover|made famous|piano version|8-bit|lullaby)\b/i.test(`${allCandArt} ${cTitle}`)) {
      score -= 0.45;
    }
    return Math.max(0, Math.min(1, score));
  };

  const normBpmNum = (val) => {
    const n = typeof val === 'number' ? val : Number(String(val || '').replace(/[^\d.]/g, ''));
    if (!Number.isFinite(n) || n < 40 || n > 250) return null;
    return Math.round(n * 100) / 100;
  };

  const parseSongBpmHtml = (html) => {
    const cards = [];
    const anchorRe = /<a\b[^>]*href="(\/@[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = anchorRe.exec(html)) !== null) {
      const href = m[1];
      const body = m[2];
      const bpmM = body.match(/<span[^>]*>\s*BPM\s*<\/span>\s*<span[^>]*>\s*(\d{2,3}(?:\.\d+)?)\s*<\/span>/i);
      if (!bpmM) continue;
      const bpm = normBpmNum(bpmM[1]);
      if (!bpm) continue;
      const pMatches = [...body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((pm) =>
        decodeEntities(pm[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '))
      );
      const artist = pMatches[0] || '';
      const title = pMatches[1] || '';
      if (!title) continue;
      const keyM = body.match(/<span[^>]*>\s*Key\s*<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/i);
      const durM = body.match(/<span[^>]*>\s*Duration\s*<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/i);
      cards.push({
        href,
        artist,
        title,
        bpm,
        key: keyM ? decodeEntities(keyM[1].replace(/<[^>]+>/g, '')) : undefined,
        duration: durM ? decodeEntities(durM[1].replace(/<[^>]+>/g, '')) : undefined,
      });
    }
    return cards;
  };

  const lookupTrackWebDesktop = async (track) => {
    let artist = cleanDjStr(track.artist);
    let title = cleanDjStr(track.title);
    const remixer = cleanDjStr(track.remixer);

    if ((!artist || !title) && track.filename) {
      const cleaned = cleanDjStr(track.filename);
      const segs = cleaned.split(/\s+[-–—]\s+/).map((s) => s.trim()).filter((s) => s && !isPrefixSeg(s));
      if (segs.length >= 2) {
        if (!artist) artist = segs[0];
        if (!title) title = segs.slice(1).join(' - ');
      } else if (segs.length === 1 && !title) {
        title = segs[0];
      } else if (!title) {
        title = cleaned;
      }
    }
    if (!artist && title) {
      const segs = title.split(/\s+[-–—]\s+/).map((s) => s.trim()).filter((s) => s && !isPrefixSeg(s));
      if (segs.length >= 2) {
        artist = segs[0];
        title = segs.slice(1).join(' - ');
      }
    }

    const coreTitle = stripMixTags(title) || title;
    const primaryArtist = (artist.split(/\s*(?:,|&|\bx\b|\bvs\.?\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\/)\s*/i)[0] || '').trim() || artist;
    const display = [artist, title].filter(Boolean).join(' - ');
    if (!display || display.length < 2) {
      return {
        trackId: Number(track.id) || 0,
        found: false,
        bpm: null,
        confidence: 'low',
        sources: [],
        note: 'Missing track title and artist metadata',
      };
    }

    const cacheKey = `${artist.toLowerCase()}||${coreTitle.toLowerCase()}||${remixer.toLowerCase()}`;
    const hit = desktopBpmCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return { trackId: Number(track.id) || 0, ...hit.data, cached: true };
    }

    const queries = [];
    const pushQ = (q) => {
      const c = String(q || '').replace(/\s+/g, ' ').trim();
      if (c && !queries.some((p) => p.toLowerCase() === c.toLowerCase())) queries.push(c);
    };
    pushQ([artist, coreTitle, remixer].filter(Boolean).join(' '));
    if (primaryArtist && primaryArtist !== artist) pushQ([primaryArtist, coreTitle, remixer].filter(Boolean).join(' '));
    if (title !== coreTitle) pushQ([artist, title].filter(Boolean).join(' '));
    if (coreTitle && tokenizeBpm(coreTitle).length >= 2) pushQ(coreTitle);

    let networkErrors = 0;

    // Tier 1: SongBPM live database
    try {
      let bestCard = null;
      let bestScore = 0;
      for (const q of queries.slice(0, 3)) {
        const resp = await bpmFetch('https://songbpm.com/searches', {
          method: 'POST',
          headers: {
            'User-Agent': BPM_UA,
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'text/html,application/xhtml+xml',
          },
          body: `query=${encodeURIComponent(q)}`,
          redirect: 'follow',
        });
        if (!resp.ok) continue;
        const html = await resp.text();
        for (const card of parseSongBpmHtml(html)) {
          const sc = scoreCand(artist, title, remixer, card.artist, card.title);
          if (sc > bestScore) {
            bestScore = sc;
            bestCard = card;
          }
        }
        if (bestScore >= 0.78) break;
      }
      if (bestCard && bestScore >= (artist ? 0.55 : 0.64)) {
        const data = {
          found: true,
          bpm: bestCard.bpm,
          confidence: bestScore >= 0.8 ? 'high' : bestScore >= 0.64 ? 'medium' : 'low',
          matchedArtist: bestCard.artist,
          matchedTitle: bestCard.title,
          note: [
            bestCard.key ? `Key ${bestCard.key}` : null,
            bestCard.duration ? `Duration ${bestCard.duration}` : null,
            'Verified via SongBPM database',
          ].filter(Boolean).join(' · '),
          sources: [{ title: 'SongBPM', url: `https://songbpm.com${bestCard.href}` }],
        };
        desktopBpmCache.set(cacheKey, { expiresAt: Date.now() + DESKTOP_BPM_TTL_MS, data });
        return { trackId: Number(track.id) || 0, ...data, cached: false };
      }
    } catch {
      networkErrors++;
    }

    // Tier 2: Deezer public catalog
    try {
      const seenIds = new Set();
      const candidates = [];
      for (const q of queries.slice(0, 2)) {
        const sr = await bpmFetch(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=8`, {
          headers: { 'User-Agent': BPM_UA, Accept: 'application/json' },
        });
        if (!sr.ok) continue;
        const sd = await sr.json();
        for (const item of sd?.data || []) {
          if (!item?.id || seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          const sc = scoreCand(artist, title, remixer, item.artist?.name || '', item.title || '');
          if (sc >= (artist ? 0.52 : 0.62)) candidates.push({ item, score: sc });
        }
        if (candidates.some((c) => c.score >= 0.82)) break;
      }
      candidates.sort((a, b) => b.score - a.score);
      for (const { item, score } of candidates.slice(0, 5)) {
        const tr = await bpmFetch(`https://api.deezer.com/track/${item.id}`, {
          headers: { 'User-Agent': BPM_UA, Accept: 'application/json' },
        });
        if (!tr.ok) continue;
        const td = await tr.json();
        const bpm = normBpmNum(td?.bpm);
        if (bpm) {
          const data = {
            found: true,
            bpm,
            confidence: score >= 0.8 ? 'high' : 'medium',
            matchedArtist: td?.artist?.name || artist,
            matchedTitle: td?.title || title,
            note: 'Retrieved from Deezer track catalog',
            sources: td?.link
              ? [{ title: 'Deezer', url: td.link }]
              : [{ title: 'Deezer Catalog', url: 'https://www.deezer.com' }],
          };
          desktopBpmCache.set(cacheKey, { expiresAt: Date.now() + DESKTOP_BPM_TTL_MS, data });
          return { trackId: Number(track.id) || 0, ...data, cached: false };
        }
      }
    } catch {
      networkErrors++;
    }

    if (networkErrors >= 2) {
      return {
        trackId: Number(track.id) || 0,
        found: false,
        bpm: null,
        confidence: 'low',
        sources: [],
        error: 'Could not reach SongBPM or Deezer (check internet connection).',
      };
    }

    const miss = {
      found: false,
      bpm: null,
      confidence: 'low',
      sources: [],
      note: 'No verified BPM listing found on the web for this track',
    };
    desktopBpmCache.set(cacheKey, { expiresAt: Date.now() + 1000 * 60 * 15, data: miss });
    return { trackId: Number(track.id) || 0, ...miss, cached: false };
  };

  ipcMain.handle('bpm:lookupWeb', async (_event, payload) => {
    try {
      const list = Array.isArray(payload?.tracks) ? payload.tracks.slice(0, 20) : [];
      if (!list.length) return { results: [] };
      const results = new Array(list.length);
      let nextIdx = 0;
      const runWorker = async () => {
        while (nextIdx < list.length) {
          const idx = nextIdx++;
          results[idx] = await lookupTrackWebDesktop(list[idx] || {});
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, list.length) }, () => runWorker()));
      return { results };
    } catch (err) {
      return {
        results: [],
        error: err instanceof Error ? err.message : 'Desktop web BPM search failed.',
      };
    }
  });
}

const WATCH_AUDIO_EXTS = new Set([
  '.mp3',
  '.flac',
  '.wav',
  '.m4a',
  '.aac',
  '.aiff',
  '.aif',
  '.ogg',
  '.opus',
]);
let activeWatchHandle = null;
let activeWatchDir = '';
let activeWatchDebounce = null;
let activeWatchPendingFiles = new Set();
let activeWatchKnownFiles = new Set();

function scanAudioFilesInWatchDir(dir, depth = 0, out = new Set()) {
  if (depth > 4) return out;
  try {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const low = ent.name.toLowerCase();
      if (low.startsWith('.') || ENGINE_SKIP_DIRS.has(low) || low === 'database2') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        scanAudioFilesInWatchDir(full, depth + 1, out);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (WATCH_AUDIO_EXTS.has(ext)) {
          out.add(path.resolve(full));
        }
      }
    }
  } catch {
    // ignore unreadable directory
  }
  return out;
}

function stopActiveFolderWatch() {
  if (activeWatchDebounce) {
    clearTimeout(activeWatchDebounce);
    activeWatchDebounce = null;
  }
  if (activeWatchHandle) {
    try {
      activeWatchHandle.close();
    } catch {
      // ignore
    }
    activeWatchHandle = null;
  }
  activeWatchDir = '';
  activeWatchPendingFiles.clear();
  activeWatchKnownFiles.clear();
}

function startActiveFolderWatch(folderPath) {
  activeWatchDir = folderPath;
  activeWatchKnownFiles = scanAudioFilesInWatchDir(folderPath);
  const recursive = process.platform === 'win32' || process.platform === 'darwin';
  activeWatchHandle = fs.watch(folderPath, { recursive }, (_eventType, filename) => {
    if (!filename) return;
    const strName = String(filename);
    const ext = path.extname(strName).toLowerCase();
    if (!WATCH_AUDIO_EXTS.has(ext)) return;
    const candidate = path.resolve(folderPath, strName);
    if (!activeWatchKnownFiles.has(candidate)) {
      activeWatchPendingFiles.add(candidate);
    }
    if (activeWatchDebounce) clearTimeout(activeWatchDebounce);
    activeWatchDebounce = setTimeout(() => {
      const batch = [];
      for (const f of activeWatchPendingFiles) {
        try {
          if (fs.existsSync(f) && fs.statSync(f).isFile() && !activeWatchKnownFiles.has(f)) {
            activeWatchKnownFiles.add(f);
            batch.push({
              path: f,
              filename: path.basename(f),
            });
          }
        } catch {
          // ignore transient lock or deletion
        }
      }
      activeWatchPendingFiles.clear();
      if (batch.length > 0 && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('library:newFilesDetected', {
          folderPath: activeWatchDir,
          files: batch,
        });
      }
    }, 650);
  });
}

let mainWindow = null;

function createWindow() {
  const iconPath = path.join(__dirname, 'assets', 'icon.ico');
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    frame: true,
    fullscreen: false,
    title: 'Rollin Cue Generator',
    backgroundColor: '#f4f6fa',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const emitWindowFillState = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(
        'window:fullscreenChanged',
        mainWindow.isMaximized() || mainWindow.isFullScreen()
      );
    }
  };

  mainWindow.on('maximize', emitWindowFillState);
  mainWindow.on('unmaximize', emitWindowFillState);
  mainWindow.on('enter-full-screen', emitWindowFillState);
  mainWindow.on('leave-full-screen', emitWindowFillState);

  let revealed = false;
  const revealMaximized = () => {
    if (revealed || !mainWindow || mainWindow.isDestroyed()) return;
    revealed = true;
    if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
    mainWindow.maximize();
    mainWindow.show();
    emitWindowFillState();
  };

  mainWindow.once('ready-to-show', revealMaximized);
  setTimeout(revealMaximized, 1500);

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    logDesktopCrash('render-process-gone', JSON.stringify(details));
    if (mainWindow && !mainWindow.isDestroyed() && details.reason !== 'clean-exit') {
      mainWindow.loadURL('app://rollin-cue/index.html');
    }
  });

  mainWindow.loadURL('app://rollin-cue/index.html');

  mainWindow.on('closed', () => {
    stopActiveFolderWatch();
    mainWindow = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    registerAppProtocol(resolveDistDir());
    registerEngineIpc();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('will-quit', () => {
    stopActiveFolderWatch();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
