@echo off
setlocal
cd /d "%~dp0"

echo =====================================================
echo   Rollin Cue Generator - Windows .exe Installer Builder
echo =====================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed or not in PATH.
  echo Download and install the LTS version from: https://nodejs.org/
  echo Then run this script again.
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo [ERROR] npm is not available. Please reinstall Node.js from https://nodejs.org/
  pause
  exit /b 1
)

echo [1/3] Installing installer build tools (Electron ^& electron-builder)...
call npm install
if errorlevel 1 (
  echo.
  echo [ERROR] Failed to install packages in windows-installer.
  pause
  exit /b 1
)

echo.
echo [2/3] Building Rollin Cue Generator Setup .exe...
call npm run build:exe
if errorlevel 1 (
  echo.
  echo [ERROR] Build failed. Check the messages above.
  pause
  exit /b 1
)

echo.
echo [3/3] Done! Your installer is in:
echo       %~dp0output\
echo.
if exist "%~dp0output" (
  start "" "%~dp0output"
)
pause
