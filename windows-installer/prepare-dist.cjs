const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const installerDir = __dirname;
const rootDir = path.resolve(installerDir, '..');
const rootNodeModules = path.join(rootDir, 'node_modules');
const srcDist = path.join(rootDir, 'dist');
const destDist = path.join(installerDir, 'app-dist');

if (!fs.existsSync(rootNodeModules)) {
  console.log('[prepare-dist] Installing web app dependencies in root...');
  execSync('npm install', { cwd: rootDir, stdio: 'inherit' });
}

console.log('[prepare-dist] Building Rollin Cue Generator production bundle...');
execSync('npm run build', { cwd: rootDir, stdio: 'inherit' });

if (!fs.existsSync(srcDist)) {
  throw new Error(`Expected build output at ${srcDist}, but folder was not found.`);
}

console.log('[prepare-dist] Copying dist/ into windows-installer/app-dist/...');
fs.rmSync(destDist, { recursive: true, force: true });
fs.cpSync(srcDist, destDist, { recursive: true });
console.log('[prepare-dist] Ready.');
