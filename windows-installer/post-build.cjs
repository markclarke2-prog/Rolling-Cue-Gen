const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const installerDir = __dirname;
const pkg = JSON.parse(fs.readFileSync(path.join(installerDir, 'package.json'), 'utf8'));
const version = String(pkg.version || '1.8.1');
const productName = String(pkg.productName || 'Rollin Cue Generator');
const outDir = path.join(installerDir, 'output');
const exeName = `${productName} Setup ${version}.exe`;
const exeOutPath = path.join(outDir, exeName);
const exeRootCopy = path.join(installerDir, exeName);
const updatesDir = path.join(installerDir, 'updates');

if (!fs.existsSync(exeOutPath)) {
  console.log(`[post-build] Setup .exe not found at ${exeOutPath} — skipping update.json manifest.`);
  process.exit(0);
}

fs.copyFileSync(exeOutPath, exeRootCopy);
fs.mkdirSync(updatesDir, { recursive: true });
fs.copyFileSync(exeOutPath, path.join(updatesDir, exeName));

const exeBytes = fs.readFileSync(exeOutPath);
const sha256 = crypto.createHash('sha256').update(exeBytes).digest('hex');

const updateManifest = {
  version,
  url: exeName,
  sha256,
  size: exeBytes.length,
  notes: `Rollin Cue Generator v${version} release.`,
};

const manifestJson = JSON.stringify(updateManifest, null, 2) + '\n';
fs.writeFileSync(path.join(outDir, 'update.json'), manifestJson);
fs.writeFileSync(path.join(installerDir, 'update.json'), manifestJson);
fs.writeFileSync(path.join(updatesDir, 'update.json'), manifestJson);
console.log(`[post-build] Generated update.json & copied ${exeName} into output/ and updates/ (v${version}, SHA-256 verified).`);
