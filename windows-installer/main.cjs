const { app, BrowserWindow, dialog, ipcMain, protocol, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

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

function libraryRootFromDb(dbPath) {
  return path.dirname(path.dirname(path.resolve(dbPath)));
}

function findEngineLibraries() {
  const home = os.homedir();
  const roots = [
    path.join(home, 'Music', 'Engine Library'),
    path.join(home, 'OneDrive', 'Music', 'Engine Library'),
    path.join(home, 'OneDrive', 'Documents', 'Engine Library'),
    path.join(home, 'Documents', 'Engine Library'),
  ];

  if (process.env.USERPROFILE) {
    roots.push(path.join(process.env.USERPROFILE, 'Music', 'Engine Library'));
    roots.push(path.join(process.env.USERPROFILE, 'OneDrive', 'Music', 'Engine Library'));
  }

  if (process.platform === 'win32') {
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      roots.push(`${letter}:\\Music\\Engine Library`);
      roots.push(`${letter}:\\Engine Library`);
    }
  } else if (process.platform === 'darwin') {
    try {
      for (const vol of fs.readdirSync('/Volumes')) {
        roots.push(path.join('/Volumes', vol, 'Engine Library'));
        roots.push(path.join('/Volumes', vol, 'Music', 'Engine Library'));
      }
    } catch {
      // ignore
    }
  } else {
    for (const base of ['/media', '/mnt']) {
      try {
        for (const entry of fs.readdirSync(base)) {
          roots.push(path.join(base, entry, 'Engine Library'));
        }
      } catch {
        // ignore
      }
    }
  }

  const found = [];
  const seen = new Set();

  for (const r of roots) {
    const db = path.join(r, 'Database2', 'm.db');
    try {
      const stat = fs.statSync(db);
      if (!stat.isFile()) continue;
      const abs = path.resolve(db);
      const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({
        dbPath: abs,
        libraryRoot: path.resolve(r),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    } catch {
      // path doesn't exist
    }
  }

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
    return {
      dbPath,
      libraryRoot: libraryRootFromDb(dbPath),
      bytes: new Uint8Array(buf),
    };
  });

  ipcMain.handle('engine:readDb', async (_event, dbPath) => {
    const abs = path.resolve(String(dbPath || ''));
    const buf = await fs.promises.readFile(abs);
    return {
      dbPath: abs,
      libraryRoot: libraryRootFromDb(abs),
      bytes: new Uint8Array(buf),
    };
  });

  ipcMain.handle('engine:writeDb', async (_event, payload) => {
    const { dbPath, bytes, backupFilename, backupBytes } = payload || {};
    if (!dbPath || !bytes) {
      throw new Error('Missing database path or bytes.');
    }
    const abs = path.resolve(String(dbPath));
    const dir = path.dirname(abs);
    let backupPath;

    if (backupFilename && backupBytes) {
      const safeName = path.basename(String(backupFilename));
      backupPath = path.join(dir, safeName);
      await fs.promises.writeFile(backupPath, Buffer.from(backupBytes));
    }

    const tmpPath = path.join(dir, `${path.basename(abs)}.tmp-${Date.now()}`);
    await fs.promises.writeFile(tmpPath, Buffer.from(bytes));
    await fs.promises.rename(tmpPath, abs);

    return { ok: true, backupPath };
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
}

let mainWindow = null;

function createWindow() {
  const iconPath = path.join(__dirname, 'assets', 'icon.ico');
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: 'Rollin Cue Generator',
    backgroundColor: '#12151c',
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

  mainWindow.loadURL('app://rollin-cue/index.html');

  mainWindow.on('closed', () => {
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

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
