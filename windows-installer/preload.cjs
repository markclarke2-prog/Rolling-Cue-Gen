const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isDesktop: true,
  findLibraries: () => ipcRenderer.invoke('engine:findLibraries'),
  browseDb: (defaultPath) => ipcRenderer.invoke('engine:browseDb', defaultPath),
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
});
