const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const installerDir = __dirname;
const rootDir = path.resolve(installerDir, '..');
const rootPkgPath = path.join(rootDir, 'package.json');
const rootSrcDir = path.join(rootDir, 'src');
const rootNodeModules = path.join(rootDir, 'node_modules');
const srcDist = path.join(rootDir, 'dist');
const destDist = path.join(installerDir, 'app-dist');

let hasParentSource = false;
if (fs.existsSync(rootPkgPath) && fs.existsSync(rootSrcDir)) {
  try {
    const pkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
    if (pkg && pkg.scripts && pkg.scripts.build && pkg.name !== 'rollin-cue-generator-desktop') {
      hasParentSource = true;
    }
  } catch {
    hasParentSource = false;
  }
}

if (hasParentSource) {
  try {
    const parentPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
    const instPkgPath = path.join(installerDir, 'package.json');
    const instPkg = JSON.parse(fs.readFileSync(instPkgPath, 'utf8'));
    if (parentPkg.version && instPkg.version !== parentPkg.version) {
      instPkg.version = parentPkg.version;
      fs.writeFileSync(instPkgPath, JSON.stringify(instPkg, null, 2) + '\n');
      console.log(`[prepare-dist] Synced installer version to ${parentPkg.version}`);
    }
  } catch {
    // ignore version sync failures
  }

  if (!fs.existsSync(rootNodeModules)) {
    console.log('[prepare-dist] Installing web app dependencies in parent folder...');
    execSync('npm install', { cwd: rootDir, stdio: 'inherit' });
  }

  console.log('[prepare-dist] Building Rollin Cue Generator production bundle...');
  execSync('npm run build', { cwd: rootDir, stdio: 'inherit' });

  if (!fs.existsSync(srcDist)) {
    throw new Error(`Expected build output at ${srcDist}, but folder was not found.`);
  }

  console.log('[prepare-dist] Copying dist/ into app-dist/...');
  fs.rmSync(destDist, { recursive: true, force: true });
  fs.cpSync(srcDist, destDist, { recursive: true });
  console.log('[prepare-dist] Ready.');
} else if (fs.existsSync(path.join(destDist, 'index.html'))) {
  console.log('[prepare-dist] Standalone installer mode: using bundled app-dist/.');
} else {
  throw new Error(
    'Neither parent source (../src) nor bundled app-dist/index.html was found.'
  );
}
