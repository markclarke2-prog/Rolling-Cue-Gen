import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const rootPkgPath = path.join(rootDir, 'package.json');
const instPkgPath = path.join(rootDir, 'windows-installer/package.json');
const instReadmePath = path.join(rootDir, 'windows-installer/README.md');
const settingsStorePath = path.join(rootDir, 'src/core/settingsStore.ts');

const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
const current = String(rootPkg.version || '1.7.2');
const arg = (process.argv[2] || 'patch').trim();

function nextVersion(cur, mode) {
  if (/^\d+\.\d+\.\d+$/.test(mode)) return mode;
  const parts = cur.split('.').map((n) => parseInt(n, 10) || 0);
  while (parts.length < 3) parts.push(0);
  if (mode === 'major') return `${parts[0] + 1}.0.0`;
  if (mode === 'minor') return `${parts[0]}.${parts[1] + 1}.0`;
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

const next = nextVersion(current, arg);

rootPkg.version = next;
fs.writeFileSync(rootPkgPath, JSON.stringify(rootPkg, null, 2) + '\n');

if (fs.existsSync(instPkgPath)) {
  const instPkg = JSON.parse(fs.readFileSync(instPkgPath, 'utf8'));
  instPkg.version = next;
  fs.writeFileSync(instPkgPath, JSON.stringify(instPkg, null, 2) + '\n');
}

if (fs.existsSync(instReadmePath)) {
  let readme = fs.readFileSync(instReadmePath, 'utf8');
  readme = readme.replace(
    /Rollin Cue Generator Setup \d+\.\d+\.\d+\.exe/g,
    `Rollin Cue Generator Setup ${next}.exe`
  );
  fs.writeFileSync(instReadmePath, readme);
}

if (fs.existsSync(settingsStorePath)) {
  let storeSrc = fs.readFileSync(settingsStorePath, 'utf8');
  storeSrc = storeSrc.replace(
    /(typeof __APP_VERSION__ !== 'undefined' \? __APP_VERSION__ : ')\d+\.\d+\.\d+(')/,
    `$1${next}$2`
  );
  fs.writeFileSync(settingsStorePath, storeSrc);
}

for (const rel of [
  'updates/update.json',
  'public/updates/update.json',
  'windows-installer/updates/update.json',
]) {
  const p = path.join(rootDir, rel);
  if (fs.existsSync(p)) {
    try {
      const m = JSON.parse(fs.readFileSync(p, 'utf8'));
      m.version = next;
      m.url = `Rollin Cue Generator Setup ${next}.exe`;
      if (rel !== 'windows-installer/updates/update.json') {
        m.releasePage = `https://github.com/markclarke2-prog/Rolling-Cue-Gen/releases/tag/v${next}`;
      }
      if (typeof m.notes === 'string') {
        m.notes = m.notes.replace(/Rollin Cue Generator v\d+\.\d+\.\d+/g, `Rollin Cue Generator v${next}`);
      }
      fs.writeFileSync(p, JSON.stringify(m, null, 2) + '\n');
    } catch {
      // ignore invalid json
    }
  }
}

console.log(`Updated Rollin Cue Generator version: ${current} -> ${next}`);
