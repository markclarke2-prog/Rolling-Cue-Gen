# Rollin Cue Generator — Windows `.exe` Installer Builder

This folder contains the Electron + NSIS configuration needed to package **Rollin Cue Generator** into a standalone Windows setup program (`Rollin Cue Generator Setup 1.7.1.exe`) with folder selection, Start Menu & Desktop shortcuts, and a standard Windows uninstaller.

## Requirements (on your Windows PC)
- **Windows 10 / 11 (64-bit)**
- **Node.js LTS** installed from https://nodejs.org/

## Build the `.exe` Installer (1 Click)
1. Download/extract this entire project folder to your Windows PC.
2. Open the `windows-installer` folder.
3. Double-click **`build-installer.bat`** (or run `.\build-installer.ps1` in PowerShell).

When finished, the installer file will appear inside:
```
windows-installer\output\Rollin Cue Generator Setup 1.7.1.exe
```

## Optional Commands (inside `windows-installer`)
- `npm run start` — Launch the desktop Electron version immediately without building an installer.
- `npm run build:exe` — Build the NSIS Windows setup `.exe` (`Rollin Cue Generator Setup 1.7.1.exe`).
- `npm run build:portable` — Build a single-file portable `.exe` that runs without installation.
