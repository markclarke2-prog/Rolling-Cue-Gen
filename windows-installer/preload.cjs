const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isDesktop: true,
  findLibraries: () => ipcRenderer.invoke('engine:findLibraries'),
  browseDb: (defaultPath) => ipcRenderer.invoke('engine:browseDb', defaultPath),
  browseFolder: (defaultPath) => ipcRenderer.invoke('engine:browseFolder', defaultPath),
  pickFolder: (defaultPath) => ipcRenderer.invoke('engine:pickFolder', defaultPath),
  readDb: (dbPath) => ipcRenderer.invoke('engine:readDb', dbPath),
  writeDb: (dbPath, bytes, backupFilename, backupBytes) =>
    ipcRenderer.invoke('engine:writeDb', {
      dbPath,
      bytes,
      backupFilename,
      backupBytes,
    }),
  readTrackAudio: (libraryRoot, trackPath) =>
    ipcRenderer.invoke('engine:readTrackAudio', { libraryRoot, trackPath }),
  deleteDiskPaths: (paths, libraryRoot, dbPath, permanently) =>
    ipcRenderer.invoke('engine:deleteDiskPaths', {
      paths,
      libraryRoot,
      dbPath,
      permanently,
    }),
  browseUpdateFolder: (defaultPath) =>
    ipcRenderer.invoke('updater:browseFolder', defaultPath),
  browseUpdateFile: (defaultPath) =>
    ipcRenderer.invoke('updater:browseFile', defaultPath),
  ensureDefaultUpdateFolder: () =>
    ipcRenderer.invoke('updater:ensureDefaultFolder'),
  createUpdateFolder: (targetPath) =>
    ipcRenderer.invoke('updater:createFolder', targetPath),
  findUpdateInFolder: (folderPath) =>
    ipcRenderer.invoke('updater:findInFolder', folderPath),
  runUpdateInstaller: (installerPath) =>
    ipcRenderer.invoke('updater:runInstaller', installerPath),
  openUpdateFolder: (folderPath) =>
    ipcRenderer.invoke('updater:openFolder', folderPath),
  openExternalUrl: (url) =>
    ipcRenderer.invoke('updater:openExternal', url),
  fetchOnlineText: (url, accept) =>
    ipcRenderer.invoke('updater:fetchText', { url, accept }),
  downloadUpdateToFolder: (downloadUrl, folderPath, expectedSha256, fallbackUrls) =>
    ipcRenderer.invoke('updater:downloadToFolder', {
      downloadUrl,
      folderPath,
      expectedSha256,
      fallbackUrls: Array.isArray(fallbackUrls) ? fallbackUrls : [],
    }),
  onUpdateDownloadProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('updater:downloadProgress', handler);
    return () => ipcRenderer.removeListener('updater:downloadProgress', handler);
  },
  isFullScreen: () => ipcRenderer.invoke('window:isFullScreen'),
  setFullScreen: (flag) => ipcRenderer.invoke('window:setFullScreen', Boolean(flag)),
  toggleFullScreen: () => ipcRenderer.invoke('window:toggleFullScreen'),
  onFullScreenChange: (callback) => {
    const handler = (_event, state) => callback(Boolean(state));
    ipcRenderer.on('window:fullscreenChanged', handler);
    return () => ipcRenderer.removeListener('window:fullscreenChanged', handler);
  },
  readBandsCache: (key) => ipcRenderer.invoke('cache:readBands', key),
  writeBandsCache: (key, data) => ipcRenderer.invoke('cache:writeBands', { key, data }),
  startWatchFolder: (folderPath) => ipcRenderer.invoke('library:startWatch', folderPath),
  stopWatchFolder: () => ipcRenderer.invoke('library:stopWatch'),
  readWatchedFiles: (paths) => ipcRenderer.invoke('library:readWatchedFiles', paths),
  onWatchFilesDetected: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('library:newFilesDetected', handler);
    return () => ipcRenderer.removeListener('library:newFilesDetected', handler);
  },
  lookupWebBpm: (tracks) => ipcRenderer.invoke('bpm:lookupWeb', { tracks }),
});
