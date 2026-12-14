/**
 * Serato DJ Binary .crate Importer
 * - Parses standard Serato DJ Pro/Lite .crate binary files (big-endian TLV frames: vrsn, otrk -> ptrk UTF-16BE)
 * - Matches crate track entries against existing tracks in Engine DJ m.db by path suffix or filename
 * - Stages a new Engine DJ playlist in session only (never auto-writes m.db or modifies local files)
 */

import { EngineLibrary, TrackRow } from './engineLib';

export interface SeratoCratePreview {
  crateName: string;
  versionString: string;
  totalEntries: number;
  matchedTrackIds: number[];
  unmatchedPaths: string[];
}

export interface SeratoCrateImportResult extends SeratoCratePreview {
  playlistId: number;
  addedCount: number;
  backup: string | null;
}

function decodeUtf16BE(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = (bytes[i] << 8) | bytes[i + 1];
    if (code !== 0) out += String.fromCharCode(code);
  }
  return out;
}

function readTag4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

function normalizePathTail(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\/+/, '').trim().toLowerCase();
}

function extractBaseName(raw: string): string {
  const norm = raw.replace(/\\/g, '/').trim();
  const idx = norm.lastIndexOf('/');
  return (idx >= 0 ? norm.slice(idx + 1) : norm).toLowerCase();
}

export function parseSeratoCrateBinary(buffer: ArrayBuffer): {
  versionString: string;
  trackPaths: string[];
} {
  const bytes = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  let offset = 0;
  let versionString = '';
  const trackPaths: string[] = [];

  while (offset + 8 <= bytes.length) {
    const tag = readTag4(bytes, offset);
    const len = dv.getUint32(offset + 4, false);
    offset += 8;
    if (len > bytes.length - offset) break;
    const payload = bytes.subarray(offset, offset + len);
    offset += len;

    if (tag === 'vrsn') {
      versionString = decodeUtf16BE(payload).trim();
    } else if (tag === 'otrk') {
      let inner = 0;
      const innerDv = new DataView(
        payload.buffer,
        payload.byteOffset,
        payload.byteLength
      );
      while (inner + 8 <= payload.length) {
        const subTag = readTag4(payload, inner);
        const subLen = innerDv.getUint32(inner + 4, false);
        inner += 8;
        if (subLen > payload.length - inner) break;
        const subPayload = payload.subarray(inner, inner + subLen);
        inner += subLen;
        if (subTag === 'ptrk') {
          const path = decodeUtf16BE(subPayload).trim();
          if (path) trackPaths.push(path);
        }
      }
    }
  }

  if (!versionString && trackPaths.length === 0) {
    throw new Error(
      'Invalid or empty Serato .crate file (expected Serato binary TLV header).'
    );
  }

  return { versionString, trackPaths };
}

function buildCrateMatcher(libTracks: TrackRow[]) {
  const byTail = new Map<string, TrackRow>();
  const byFile = new Map<string, TrackRow>();
  for (const t of libTracks) {
    const p = normalizePathTail(t.full_path || t.path || '');
    if (p) byTail.set(p, t);
    const fn = (t.filename || extractBaseName(t.path || '')).toLowerCase();
    if (fn && !byFile.has(fn)) byFile.set(fn, t);
  }

  return (cratePath: string): TrackRow | null => {
    const tail = normalizePathTail(cratePath);
    if (tail && byTail.has(tail)) return byTail.get(tail)!;
    // Serato strips drive letter ("Users/dj/Music/foo.mp3"); check suffix match
    if (tail) {
      for (const [k, row] of byTail.entries()) {
        if (k.endsWith(tail) || tail.endsWith(k)) return row;
      }
    }
    const fn = extractBaseName(cratePath);
    if (fn && byFile.has(fn)) return byFile.get(fn)!;
    return null;
  };
}

export function deriveCratePlaylistName(fileName: string): string {
  const clean = fileName.replace(/\.crate$/i, '').trim();
  // Serato subcrates use "%%" separator (e.g. "House%%Peak Hour.crate")
  const parts = clean.split('%%').map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 ? parts.join(' / ') : 'Serato Crate';
}

export function previewSeratoCrateImport(
  lib: EngineLibrary,
  fileName: string,
  buffer: ArrayBuffer
): SeratoCratePreview {
  const { versionString, trackPaths } = parseSeratoCrateBinary(buffer);
  const match = buildCrateMatcher(lib.tracks());
  const matchedTrackIds: number[] = [];
  const seenIds = new Set<number>();
  const unmatchedPaths: string[] = [];

  for (const p of trackPaths) {
    const row = match(p);
    if (row) {
      if (!seenIds.has(row.id)) {
        seenIds.add(row.id);
        matchedTrackIds.push(row.id);
      }
    } else {
      unmatchedPaths.push(p);
    }
  }

  return {
    crateName: deriveCratePlaylistName(fileName),
    versionString,
    totalEntries: trackPaths.length,
    matchedTrackIds,
    unmatchedPaths,
  };
}

export function importSeratoCrateIntoLibrary(
  lib: EngineLibrary,
  fileName: string,
  buffer: ArrayBuffer,
  playlistNameOverride?: string
): SeratoCrateImportResult {
  const preview = previewSeratoCrateImport(lib, fileName, buffer);
  const title = (playlistNameOverride || preview.crateName).trim() || 'Serato Crate';
  const backup = lib.backup('serato-crate-import');
  const created = lib.createPlaylist(title, null);
  const { added } = lib.addTracksToPlaylist(created.id, preview.matchedTrackIds, true);
  return {
    ...preview,
    crateName: title,
    playlistId: created.id,
    addedCount: added,
    backup,
  };
}
