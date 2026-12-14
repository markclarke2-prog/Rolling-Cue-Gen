/**
 * pathRelocator.ts
 *
 * Engine DJ DB-only broken-path relocator.
 * Scans tracks in m.db against a user-selected local music folder (read-only) or
 * performs batch root-prefix path rewrites (e.g. "D:/OldMusic/" -> "E:/Music/").
 *
 * SAFETY GUARANTEE: Never touches, moves, renames, or deletes any file or folder on disk.
 * All changes are staged strictly inside the in-memory Engine DJ m.db session after backup.
 */

import { EngineLibrary, TrackRow } from './engineLib';

export interface PathRelinkCandidate {
  trackId: number;
  title: string;
  artist: string;
  oldPath: string;
  newPath: string;
  newFilename: string;
  matchKind: 'exact_filename' | 'stem_match' | 'prefix_rewrite';
}

export interface FolderRelinkScanResult {
  matchedRelinks: PathRelinkCandidate[];
  alreadyAlignedCount: number;
  missingFromFolder: TrackRow[];
  scannedFilesCount: number;
}

function normSlashes(p: string): string {
  return String(p || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/');
}

function baseNameOf(p: string): string {
  const clean = normSlashes(p);
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function normalizeStem(name: string): string {
  return name
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const AUDIO_EXT_RE = /\.(mp3|wav|flac|aiff|aif|m4a|aac|ogg|opus|alac|wma)$/i;

/**
 * Matches Engine DJ tracks against a user-picked local music folder (read-only FileList / File[]).
 * If `targetRootPrefix` is supplied (e.g. "../Music" or "E:/Music"), prepends it to the folder-relative path.
 */
export function scanBrokenPathsAgainstFiles(
  tracks: TrackRow[],
  files: File[],
  targetRootPrefix = ''
): FolderRelinkScanResult {
  const audioFiles = files.filter((f) => AUDIO_EXT_RE.test(f.name));
  const prefixClean = normSlashes(targetRootPrefix).replace(/\/+$/, '');

  const byFilename = new Map<string, { relPath: string; name: string }[]>();
  const byStem = new Map<string, { relPath: string; name: string }[]>();

  for (const f of audioFiles) {
    const rawRel = normSlashes(
      (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name
    );
    const fullTarget = prefixClean ? `${prefixClean}/${rawRel}` : rawRel;
    const lowerName = f.name.toLowerCase();
    const list1 = byFilename.get(lowerName) || [];
    list1.push({ relPath: fullTarget, name: f.name });
    byFilename.set(lowerName, list1);

    const stem = normalizeStem(f.name);
    if (stem.length >= 4) {
      const list2 = byStem.get(stem) || [];
      list2.push({ relPath: fullTarget, name: f.name });
      byStem.set(stem, list2);
    }
  }

  const matchedRelinks: PathRelinkCandidate[] = [];
  const missingFromFolder: TrackRow[] = [];
  let alreadyAlignedCount = 0;

  for (const t of tracks) {
    const curPath = normSlashes(t.path || '');
    const curName = (t.filename || baseNameOf(curPath)).trim();
    const curLower = curName.toLowerCase();

    const exactHits = curLower ? byFilename.get(curLower) : undefined;
    if (exactHits && exactHits.length > 0) {
      // Pick the hit whose path shares the longest suffix with curPath (if multiple)
      let best = exactHits[0];
      if (exactHits.length > 1 && curPath) {
        const curLowerPath = curPath.toLowerCase();
        for (const cand of exactHits) {
          if (curLowerPath.endsWith(cand.relPath.toLowerCase())) {
            best = cand;
            break;
          }
        }
      }
      if (curPath.toLowerCase() === best.relPath.toLowerCase()) {
        alreadyAlignedCount += 1;
      } else {
        matchedRelinks.push({
          trackId: t.id,
          title: t.title || curName || `Track #${t.id}`,
          artist: t.artist || '',
          oldPath: t.path || '',
          newPath: best.relPath,
          newFilename: best.name,
          matchKind: 'exact_filename',
        });
      }
      continue;
    }

    const stem = normalizeStem(curName || `${t.artist || ''} ${t.title || ''}`);
    const stemHits = stem.length >= 4 ? byStem.get(stem) : undefined;
    if (stemHits && stemHits.length === 1) {
      const best = stemHits[0];
      if (curPath.toLowerCase() === best.relPath.toLowerCase()) {
        alreadyAlignedCount += 1;
      } else {
        matchedRelinks.push({
          trackId: t.id,
          title: t.title || curName || `Track #${t.id}`,
          artist: t.artist || '',
          oldPath: t.path || '',
          newPath: best.relPath,
          newFilename: best.name,
          matchKind: 'stem_match',
        });
      }
      continue;
    }

    missingFromFolder.push(t);
  }

  return {
    matchedRelinks,
    alreadyAlignedCount,
    missingFromFolder,
    scannedFilesCount: audioFiles.length,
  };
}

/**
 * Previews a batch case-insensitive root prefix rewrite on Engine DJ m.db Track.path entries.
 * Example: findPrefix = "D:/OldMusic/", replacePrefix = "E:/DJMusic/"
 */
export function previewPrefixRelink(
  tracks: TrackRow[],
  findPrefix: string,
  replacePrefix: string
): PathRelinkCandidate[] {
  const findNorm = normSlashes(findPrefix);
  if (!findNorm) return [];
  const replaceNorm = normSlashes(replacePrefix);
  const findLower = findNorm.toLowerCase();

  const out: PathRelinkCandidate[] = [];
  for (const t of tracks) {
    const rawPath = t.path || '';
    const norm = normSlashes(rawPath);
    if (!norm) continue;
    if (norm.toLowerCase().startsWith(findLower)) {
      const rest = norm.slice(findNorm.length);
      const nextPath = normSlashes(`${replaceNorm}${rest}`);
      if (nextPath && nextPath !== rawPath) {
        out.push({
          trackId: t.id,
          title: t.title || t.filename || `Track #${t.id}`,
          artist: t.artist || '',
          oldPath: rawPath,
          newPath: nextPath,
          newFilename: baseNameOf(nextPath) || t.filename || '',
          matchKind: 'prefix_rewrite',
        });
      }
    }
  }
  return out;
}

/**
 * Applies selected path relinks into the in-memory Engine DJ m.db session ONLY.
 * Takes an automatic session backup first and never touches local files on disk.
 */
export function applyPathRelinksToSession(
  lib: EngineLibrary,
  candidates: PathRelinkCandidate[]
): { updated: number; backup: string | null } {
  if (!candidates.length) return { updated: 0, backup: null };
  const backup = lib.backup(`Relink ${candidates.length} track path(s)`);
  const patches = new Map<number, Partial<TrackRow>>();
  for (const c of candidates) {
    patches.set(c.trackId, {
      path: c.newPath,
      filename: c.newFilename || baseNameOf(c.newPath),
    });
  }
  const res = lib.updateTracksMetadata(patches, { skipBackup: true });
  return { updated: res.updated, backup };
}
