import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {execSync} from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';
import {buildInstallerKitZip} from './scripts/installerZip';

export default defineConfig(() => {
  const rootPkgPath = path.resolve(__dirname, 'package.json');
  const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
  const appVersion = String(rootPkg.version || '3.3.4');
  const buildTimeIso = new Date().toISOString();

  const syncInstallerVersion = () => {
    const instPkgPath = path.resolve(__dirname, 'windows-installer/package.json');
    if (fs.existsSync(instPkgPath)) {
      const instPkg = JSON.parse(fs.readFileSync(instPkgPath, 'utf8'));
      if (instPkg.version !== appVersion) {
        instPkg.version = appVersion;
        fs.writeFileSync(instPkgPath, JSON.stringify(instPkg, null, 2) + '\n');
      }
    }
  };
  syncInstallerVersion();

  return {
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
      __APP_BUILD_TIME__: JSON.stringify(buildTimeIso),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'sql-wasm.wasm',
        ],
        manifest: {
          id: '/',
          name: 'Rollin Cue Generator',
          short_name: 'Rollin Cue',
          description:
            'Automatic hot cues straight into your Denon Engine DJ library database with full audio structure analysis and cue preview.',
          theme_color: '#f4f6fa',
          background_color: '#f4f6fa',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2,wasm}'],
          globIgnores: ['**/installer-kit.zip', '**/updates/**', '**/assets/aistudio/**'],
          navigateFallbackDenylist: [/^\/api\//, /^\/updates\//, /^\/installer-kit\.zip/, /\.(?:zip|exe|msi|json)$/i],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Packages the standalone Windows .exe builder folder + built app into /installer-kit.zip and manual update folders
      {
        name: 'installer-kit-zip',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          if (!fs.existsSync(distDir)) return;

          const zipBuf = buildInstallerKitZip(__dirname, distDir);
          fs.writeFileSync(path.join(distDir, 'installer-kit.zip'), zipBuf);

          const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
          const zipName = `Rollin-Cue-Generator-${appVersion}.zip`;
          const exeName = `Rollin Cue Generator Setup ${appVersion}.exe`;

          for (const relDir of [
            'updates',
            'public/updates',
            'windows-installer/updates',
            'dist/updates',
          ]) {
            const targetDir = path.resolve(__dirname, relDir);
            fs.mkdirSync(targetDir, {recursive: true});

            // Remove stale manual zip archives while preserving any .exe installers
            for (const entry of fs.readdirSync(targetDir)) {
              if (/^Rollin-Cue-Generator-.*\.zip$/i.test(entry) && entry !== zipName) {
                try {
                  fs.unlinkSync(path.join(targetDir, entry));
                } catch {
                  // ignore
                }
              }
            }

            fs.writeFileSync(path.join(targetDir, zipName), zipBuf);

            // Only update update.json to point at the .zip if a Windows .exe installer isn't already present here
            const hasExe = fs.existsSync(path.join(targetDir, exeName));
            const manifestPath = path.join(targetDir, 'update.json');
            const defaultNotes = `Rollin Cue Generator v${appVersion} — Engine DJ m.db reliability overhaul (fixed PerformanceData.loops little-endian binary format, WAL/SHM lock-safe atomic fsync saving with active m.db-wal warnings, two-phase UNIQUE-safe playlist relinking, NULL performance blob normalization, and built-in Check & Repair Database tool) plus full Memory Cues workflow (Hot Cues, Memory Cues, or Both in Cue Generator, Memory Cues workspace with direct Engine DJ m.db sync, Live CDJ Bar Countdown, and Rekordbox XML round-trip).`;
            let resolvedNotes = defaultNotes;
            for (const candidatePath of [
              path.resolve(__dirname, 'updates/update.json'),
              manifestPath,
            ]) {
              if (fs.existsSync(candidatePath)) {
                try {
                  const prev = JSON.parse(fs.readFileSync(candidatePath, 'utf8'));
                  if (
                    prev &&
                    prev.version === appVersion &&
                    typeof prev.notes === 'string' &&
                    prev.notes.trim().length > 0
                  ) {
                    resolvedNotes = prev.notes.trim();
                    break;
                  }
                } catch {
                  // ignore invalid json
                }
              }
            }
            const releasePageUrl = `https://github.com/markclarke2-prog/Rolling-Cue-Gen/releases/tag/v${appVersion}`;

            if (!hasExe) {
              const manifest: Record<string, unknown> = {
                version: appVersion,
                buildTime: buildTimeIso,
                url: zipName,
                sha256,
                size: zipBuf.length,
              };
              if (relDir !== 'windows-installer/updates') {
                manifest.releasePage = releasePageUrl;
              }
              manifest.notes = resolvedNotes;
              fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
            }

            const rootReadme = path.resolve(__dirname, 'updates/README.txt');
            const dstReadme = path.join(targetDir, 'README.txt');
            if (fs.existsSync(rootReadme) && path.resolve(rootReadme) !== path.resolve(dstReadme)) {
              if (!fs.existsSync(dstReadme)) {
                fs.copyFileSync(rootReadme, dstReadme);
              }
            }
          }
        },
        configureServer(server) {
          server.middlewares.use('/installer-kit.zip', (_req, res, next) => {
            try {
              const distDir = path.resolve(__dirname, 'dist');
              const zipPath = path.join(distDir, 'installer-kit.zip');
              if (!fs.existsSync(path.join(distDir, 'index.html'))) {
                execSync('npm run build', {cwd: __dirname, stdio: 'ignore'});
              }
              const zipBuf = fs.existsSync(zipPath)
                ? fs.readFileSync(zipPath)
                : buildInstallerKitZip(__dirname, distDir);
              res.setHeader('Content-Type', 'application/zip');
              res.setHeader(
                'Content-Disposition',
                'attachment; filename="Rollin-Cue-Generator-Installer.zip"'
              );
              res.end(zipBuf);
            } catch (err) {
              next(err);
            }
          });
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      ws: process.env.DISABLE_HMR === 'true' ? false : undefined,
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
