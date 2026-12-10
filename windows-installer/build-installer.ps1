$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host "  Rollin Cue Generator - Windows .exe Installer Builder" -ForegroundColor Cyan
Write-Host "=====================================================" -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js is required. Install the LTS release from https://nodejs.org/ and re-run."
}

Write-Host "`n[1/2] Installing Electron & electron-builder..." -ForegroundColor Yellow
npm install

Write-Host "`n[2/2] Building Windows NSIS .exe installer..." -ForegroundColor Yellow
npm run build:exe

$outDir = Join-Path $PSScriptRoot "output"
Write-Host "`nSuccess! Installer created in: $outDir" -ForegroundColor Green
if (Test-Path $outDir) {
  Invoke-Item $outDir
}
