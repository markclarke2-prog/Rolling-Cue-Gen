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
  echo [ERROR] Failed to install packages.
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

for /f "delims=" %%V in ('node -p "require('./package.json').version"') do set "APP_VER=%%V"
if "%APP_VER%"=="" set "APP_VER=1.8.4"

set "EXE_SRC=%~dp0output\Rollin Cue Generator Setup %APP_VER%.exe"
if exist "%EXE_SRC%" (
  copy /Y "%EXE_SRC%" "%~dp0Rollin Cue Generator Setup %APP_VER%.exe" >nul
)

echo.
echo [3/3] Done! Your Windows .exe installer (v%APP_VER%) is ready:
echo       %~dp0Rollin Cue Generator Setup %APP_VER%.exe
echo       %~dp0output\Rollin Cue Generator Setup %APP_VER%.exe
echo       %~dp0update.json (ready for "Update from a USB stick / folder...")
echo.
if exist "%~dp0output" (
  start "" "%~dp0output"
)
pause
