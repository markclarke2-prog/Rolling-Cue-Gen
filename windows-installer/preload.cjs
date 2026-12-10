const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isDesktop: true,
  findLibraries: () => ipcRenderer.invoke('engine:findLibraries'),
  browseDb: (defaultPath) => ipcRenderer.invoke('engine:browseDb', defaultPath),
  browseFolder: (defaultPath) => ipcRenderer.invoke('engine:browseFolder', defaultPath),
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
});
