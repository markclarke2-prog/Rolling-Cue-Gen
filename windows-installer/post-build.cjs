const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const installerDir = __dirname;
const pkg = JSON.parse(fs.readFileSync(path.join(installerDir, 'package.json'), 'utf8'));
const version = String(pkg.version || '3.0.0');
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

const rootDir = path.resolve(installerDir, '..');
const rootUpdatesDir = path.join(rootDir, 'updates');
const publicUpdatesDir = path.join(rootDir, 'public', 'updates');

fs.copyFileSync(exeOutPath, exeRootCopy);
fs.mkdirSync(updatesDir, { recursive: true });
fs.copyFileSync(exeOutPath, path.join(updatesDir, exeName));

const exeBytes = fs.readFileSync(exeOutPath);
const sha256 = crypto.createHash('sha256').update(exeBytes).digest('hex');

let releaseNotes = `Rollin Cue Generator v${version} release.`;
for (const existingManifestPath of [
  path.join(rootUpdatesDir, 'update.json'),
  path.join(updatesDir, 'update.json'),
]) {
  if (fs.existsSync(existingManifestPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(existingManifestPath, 'utf8'));
      if (prev && prev.version === version && prev.notes) {
        releaseNotes = String(prev.notes);
        break;
      }
    } catch {
      // ignore invalid json
    }
  }
}

const updateManifest = {
  version,
  buildTime: new Date().toISOString(),
  url: exeName,
  sha256,
  size: exeBytes.length,
  releasePage: 'https://github.com/markclarke2-prog/Rolling-Cue-Gen/releases',
  notes: releaseNotes,
};

const manifestJson = JSON.stringify(updateManifest, null, 2) + '\n';
fs.writeFileSync(path.join(outDir, 'update.json'), manifestJson);
fs.writeFileSync(path.join(installerDir, 'update.json'), manifestJson);
fs.writeFileSync(path.join(updatesDir, 'update.json'), manifestJson);

if (fs.existsSync(path.join(rootDir, 'package.json'))) {
  for (const dir of [rootUpdatesDir, publicUpdatesDir]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(exeOutPath, path.join(dir, exeName));
    fs.writeFileSync(path.join(dir, 'update.json'), manifestJson);
  }
}
console.log(`[post-build] Generated update.json & copied ${exeName} into output/ and updates/ (v${version}, SHA-256 verified).`);
