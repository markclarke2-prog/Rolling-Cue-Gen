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

$pkg = Get-Content (Join-Path $PSScriptRoot "package.json") | ConvertFrom-Json
$appVer = $pkg.version
$exeOut = Join-Path $PSScriptRoot "output\Rollin Cue Generator Setup $appVer.exe"
if (Test-Path $exeOut) {
  Copy-Item $exeOut (Join-Path $PSScriptRoot "Rollin Cue Generator Setup $appVer.exe") -Force
}

$outDir = Join-Path $PSScriptRoot "output"
Write-Host "`nSuccess! Installer v$appVer created in: $outDir" -ForegroundColor Green
if (Test-Path $outDir) {
  Invoke-Item $outDir
}
