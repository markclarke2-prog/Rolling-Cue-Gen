# Rollin Cue Generator — Windows `.exe` Installer Builder

This folder packages **Rollin Cue Generator** into a standalone Windows setup program (`Rollin Cue Generator Setup 3.3.10.exe`) with folder selection, Start Menu & Desktop shortcuts, automatic Engine DJ database detection, and a standard Windows uninstaller.

## Requirements (on your Windows PC)
- **Windows 10 / 11 (64-bit)**
- **Node.js LTS** installed from https://nodejs.org/

## Build the `.exe` Installer (1 Click)
1. Place this folder on your Windows Desktop (or anywhere on your PC).
2. Open the folder and double-click **`build-installer.bat`** (or run `.\build-installer.ps1` in PowerShell).

When finished, **`Rollin Cue Generator Setup 3.3.10.exe`** will appear right inside this folder (and in `output\`). Double-click it to install Rollin Cue Generator onto Windows.

## Optional Commands
- `npm run start` — Launch the desktop Electron version immediately without building an installer.
- `npm run build:exe` — Build the NSIS Windows setup `.exe` (`Rollin Cue Generator Setup 3.3.10.exe`).
- `npm run build:portable` — Build a single-file portable `.exe` that runs without installation.
