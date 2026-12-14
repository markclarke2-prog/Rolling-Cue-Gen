/**
 * usbSyncDiff.ts
 *
 * Compare the current desktop Engine DJ m.db against a second USB / performance-drive m.db
 * (read-only on the USB file) and optionally generate a downloadable synced USB m.db
 * without ever mutating the original USB drive automatically.
 */

import {
  decodeBeatData,
  decodeLoops,
  decodeQuickCues,
  EngineLibrary,
  TrackRow,
} from './engineLib';
import { inspectBeatgrid } from './djayPro';

export interface UsbTrackDiff {
  desktopTrack: TrackRow;
  usbTrack: TrackRow;
  reason: string;
}

export interface UsbPlaylistDiff {
  title: string;
  desktopCount: number;
  usbCount: number;
  status: 'missing_on_usb' | 'count_mismatch' | 'extra_on_usb';
  desktopPlaylistId: number | null;
}

export interface UsbDiffReport {
  usbFileName: string;
  desktopTrackCount: number;
  usbTrackCount: number;
  matchedTrackCount: number;
  missingTracksOnUsb: TrackRow[];
  extraTracksOnUsb: TrackRow[];
  outdatedCues: UsbTrackDiff[];
  outdatedLoops: UsbTrackDiff[];
  outdatedBeatgrids: UsbTrackDiff[];
  outdatedTags: UsbTrackDiff[];
  playlistDiffs: UsbPlaylistDiff[];
}

export interface UsbSyncOptions {
  syncCues: boolean;
  syncLoops: boolean;
  syncBeatgrids: boolean;
  syncTags: boolean;
}

export interface UsbSyncBuildResult {
  bytes: Uint8Array;
  updatedTracks: number;
  cuesSynced: number;
  loopsSynced: number;
  gridsSynced: number;
  tagsSynced: number;
}

function normKey(s: string | null | undefined): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function filenameKey(t: TrackRow): string {
  const base = (t.filename || t.path.split(/[\\/]/).pop() || '').trim().toLowerCase();
  return base;
}

function buildUsbLookup(usbTracks: TrackRow[]) {
  const byFile = new Map<string, TrackRow>();
  const byArtistTitle = new Map<string, TrackRow>();
  for (const t of usbTracks) {
    const fn = filenameKey(t);
    if (fn && !byFile.has(fn)) byFile.set(fn, t);
    const at = `${normKey(t.artist)}|${normKey(t.title)}`;
    if (at.length > 3 && !byArtistTitle.has(at)) byArtistTitle.set(at, t);
  }
  return { byFile, byArtistTitle };
}

function findMatchingUsbTrack(
  desktopTrack: TrackRow,
  lookup: ReturnType<typeof buildUsbLookup>
): TrackRow | null {
  const fn = filenameKey(desktopTrack);
  if (fn && lookup.byFile.has(fn)) return lookup.byFile.get(fn)!;
  const at = `${normKey(desktopTrack.artist)}|${normKey(desktopTrack.title)}`;
  if (at.length > 3 && lookup.byArtistTitle.has(at)) return lookup.byArtistTitle.get(at)!;
  return null;
}

function cuesDiffer(
  deskLib: EngineLibrary,
  deskId: number,
  usbLib: EngineLibrary,
  usbId: number,
  sr: number
): string | null {
  const dp = deskLib.performanceData(deskId);
  const up = usbLib.performanceData(usbId);
  const dc = decodeQuickCues(dp?.quickCues).cues;
  const uc = decodeQuickCues(up?.quickCues).cues;
  const dSet = dc.filter((c) => c.pos >= 0);
  const uSet = uc.filter((c) => c.pos >= 0);
  if (dSet.length === 0 && uSet.length === 0) return null;
  if (dSet.length !== uSet.length) {
    return `Desktop ${dSet.length} cue(s) vs USB ${uSet.length} cue(s)`;
  }
  const tolSamples = sr * 0.05; // 50ms tolerance
  for (let i = 0; i < dc.length; i++) {
    const a = dc[i];
    const b = uc[i];
    const aSet = a.pos >= 0;
    const bSet = b.pos >= 0;
    if (aSet !== bSet) return `Pad ${i + 1} presence differs`;
    if (aSet && bSet) {
      if (Math.abs(a.pos - b.pos) > tolSamples) {
        return `Pad ${i + 1} timing differs by ${Math.round((Math.abs(a.pos - b.pos) / sr) * 1000)}ms`;
      }
      if ((a.label || '').trim() !== (b.label || '').trim()) {
        return `Pad ${i + 1} label differs ("${a.label}" vs "${b.label}")`;
      }
    }
  }
  return null;
}

function loopsDiffer(
  deskLib: EngineLibrary,
  deskId: number,
  usbLib: EngineLibrary,
  usbId: number,
  sr: number
): string | null {
  const dp = deskLib.performanceData(deskId);
  const up = usbLib.performanceData(usbId);
  const dl = decodeLoops(dp?.loops, dp?.activeOnLoadLoops ?? 0);
  const ul = decodeLoops(up?.loops, up?.activeOnLoadLoops ?? 0);
  const dSet = dl.filter((l) => l.isStartSet && l.isEndSet && l.endPos > l.startPos);
  const uSet = ul.filter((l) => l.isStartSet && l.isEndSet && l.endPos > l.startPos);
  if (dSet.length === 0 && uSet.length === 0) return null;
  if (dSet.length !== uSet.length) {
    return `Desktop ${dSet.length} loop(s) vs USB ${uSet.length} loop(s)`;
  }
  const tol = sr * 0.05;
  for (let i = 0; i < dl.length; i++) {
    const a = dl[i];
    const b = ul[i];
    const aOk = a.isStartSet && a.isEndSet && a.endPos > a.startPos;
    const bOk = b.isStartSet && b.isEndSet && b.endPos > b.startPos;
    if (aOk !== bOk) return `Loop slot ${i + 1} differs`;
    if (
      aOk &&
      bOk &&
      (Math.abs(a.startPos - b.startPos) > tol ||
        Math.abs(a.endPos - b.endPos) > tol ||
        a.isActiveOnLoad !== b.isActiveOnLoad)
    ) {
      return `Loop ${i + 1} span or active flag differs`;
    }
  }
  return null;
}

function beatgridDiffers(
  deskLib: EngineLibrary,
  deskTrack: TrackRow,
  usbLib: EngineLibrary,
  usbTrack: TrackRow
): string | null {
  const dp = deskLib.performanceData(deskTrack.id);
  const up = usbLib.performanceData(usbTrack.id);
  const db = dp?.beatData ? decodeBeatData(dp.beatData) : null;
  const ub = up?.beatData ? decodeBeatData(up.beatData) : null;
  const dInfo = inspectBeatgrid(db);
  const uInfo = inspectBeatgrid(ub);
  const dBpm = dInfo?.avgBpm || deskTrack.bpmAnalyzed || 0;
  const uBpm = uInfo?.avgBpm || usbTrack.bpmAnalyzed || 0;
  if (dBpm > 0 && uBpm > 0 && Math.abs(dBpm - uBpm) >= 0.2) {
    return `BPM differs (${dBpm.toFixed(1)} desktop vs ${uBpm.toFixed(1)} USB)`;
  }
  if (db && db.grid.length >= 2 && ub && ub.grid.length >= 2) {
    const d0 = db.grid[0].pos / (db.sample_rate || 44100);
    const u0 = ub.grid[0].pos / (ub.sample_rate || 44100);
    if (Math.abs(d0 - u0) >= 0.025) {
      return `Beatgrid anchor shifted by ${Math.round(Math.abs(d0 - u0) * 1000)}ms`;
    }
  } else if (db && db.grid.length >= 2 && (!ub || ub.grid.length < 2)) {
    return 'USB track is missing beatgrid data';
  }
  return null;
}

function tagsDiffer(desktopTrack: TrackRow, usbTrack: TrackRow): string | null {
  const diffs: string[] = [];
  if ((desktopTrack.title || '').trim() !== (usbTrack.title || '').trim()) diffs.push('Title');
  if ((desktopTrack.artist || '').trim() !== (usbTrack.artist || '').trim()) diffs.push('Artist');
  if ((desktopTrack.genre || '').trim() !== (usbTrack.genre || '').trim()) diffs.push('Genre');
  if ((desktopTrack.key ?? null) !== (usbTrack.key ?? null)) diffs.push('Key');
  if ((desktopTrack.rating ?? 0) !== (usbTrack.rating ?? 0)) diffs.push('Rating');
  if ((desktopTrack.comment || '').trim() !== (usbTrack.comment || '').trim()) diffs.push('Comment');
  return diffs.length ? `Changed: ${diffs.join(', ')}` : null;
}

/**
 * Compares the currently open desktop Engine DJ library against a second USB m.db (read-only).
 */
export async function compareDesktopAndUsbLibrary(
  desktopLib: EngineLibrary,
  usbBytes: Uint8Array,
  usbFileName: string
): Promise<UsbDiffReport> {
  const usbLib = await EngineLibrary.fromBytes(usbBytes, usbFileName);
  try {
    const desktopTracks = desktopLib.tracks();
    const usbTracks = usbLib.tracks();
    const lookup = buildUsbLookup(usbTracks);

    const matchedUsbIds = new Set<number>();
    const missingTracksOnUsb: TrackRow[] = [];
    const outdatedCues: UsbTrackDiff[] = [];
    const outdatedLoops: UsbTrackDiff[] = [];
    const outdatedBeatgrids: UsbTrackDiff[] = [];
    const outdatedTags: UsbTrackDiff[] = [];

    for (const dt of desktopTracks) {
      const ut = findMatchingUsbTrack(dt, lookup);
      if (!ut) {
        missingTracksOnUsb.push(dt);
        continue;
      }
      matchedUsbIds.add(ut.id);
      const sr = dt.sample_rate || ut.sample_rate || 44100;

      const cueDiff = cuesDiffer(desktopLib, dt.id, usbLib, ut.id, sr);
      if (cueDiff) outdatedCues.push({ desktopTrack: dt, usbTrack: ut, reason: cueDiff });

      const loopDiff = loopsDiffer(desktopLib, dt.id, usbLib, ut.id, sr);
      if (loopDiff) outdatedLoops.push({ desktopTrack: dt, usbTrack: ut, reason: loopDiff });

      const gridDiff = beatgridDiffers(desktopLib, dt, usbLib, ut);
      if (gridDiff) outdatedBeatgrids.push({ desktopTrack: dt, usbTrack: ut, reason: gridDiff });

      const tagDiff = tagsDiffer(dt, ut);
      if (tagDiff) outdatedTags.push({ desktopTrack: dt, usbTrack: ut, reason: tagDiff });
    }

    const extraTracksOnUsb = usbTracks.filter((ut) => !matchedUsbIds.has(ut.id));

    // Compare playlists by normalized title
    const deskPlaylists = desktopLib.playlists();
    const usbPlaylists = usbLib.playlists();
    const usbPlByTitle = new Map<string, { title: string; count: number }>();
    for (const up of usbPlaylists) {
      usbPlByTitle.set(up.title.trim().toLowerCase(), { title: up.title, count: up.count });
    }
    const deskPlKeys = new Set<string>();
    const playlistDiffs: UsbPlaylistDiff[] = [];

    for (const dp of deskPlaylists) {
      const k = dp.title.trim().toLowerCase();
      deskPlKeys.add(k);
      const u = usbPlByTitle.get(k);
      if (!u) {
        playlistDiffs.push({
          title: dp.title,
          desktopCount: dp.count,
          usbCount: 0,
          status: 'missing_on_usb',
          desktopPlaylistId: dp.id,
        });
      } else if (u.count !== dp.count) {
        playlistDiffs.push({
          title: dp.title,
          desktopCount: dp.count,
          usbCount: u.count,
          status: 'count_mismatch',
          desktopPlaylistId: dp.id,
        });
      }
    }
    for (const up of usbPlaylists) {
      const k = up.title.trim().toLowerCase();
      if (!deskPlKeys.has(k)) {
        playlistDiffs.push({
          title: up.title,
          desktopCount: 0,
          usbCount: up.count,
          status: 'extra_on_usb',
          desktopPlaylistId: null,
        });
      }
    }

    return {
      usbFileName,
      desktopTrackCount: desktopTracks.length,
      usbTrackCount: usbTracks.length,
      matchedTrackCount: matchedUsbIds.size,
      missingTracksOnUsb,
      extraTracksOnUsb,
      outdatedCues,
      outdatedLoops,
      outdatedBeatgrids,
      outdatedTags,
      playlistDiffs,
    };
  } finally {
    try {
      usbLib.db.close();
    } catch {
      // ignore
    }
  }
}

/**
 * Builds a fresh synced copy of the USB m.db in memory (for safe user download)
 * applying selected desktop performance data / metadata updates to matching USB tracks.
 */
export async function buildSyncedUsbDbBytes(
  desktopLib: EngineLibrary,
  usbBytes: Uint8Array,
  usbFileName: string,
  options: UsbSyncOptions
): Promise<UsbSyncBuildResult> {
  const usbLib = await EngineLibrary.fromBytes(usbBytes, usbFileName);
  try {
    const desktopTracks = desktopLib.tracks();
    const usbTracks = usbLib.tracks();
    const lookup = buildUsbLookup(usbTracks);

    const cueUpdates = new Map<number, Uint8Array>();
    const loopUpdates = new Map<number, { loops: Uint8Array; activeOnLoadMask?: number }>();
    const beatUpdates = new Map<number, { beatData: Uint8Array; bpm?: number }>();
    const tagUpdates = new Map<number, Partial<TrackRow>>();
    const touchedIds = new Set<number>();

    for (const dt of desktopTracks) {
      const ut = findMatchingUsbTrack(dt, lookup);
      if (!ut) continue;
      const sr = dt.sample_rate || ut.sample_rate || 44100;
      const dp = desktopLib.performanceData(dt.id);

      if (options.syncCues && dp?.quickCues && cuesDiffer(desktopLib, dt.id, usbLib, ut.id, sr)) {
        cueUpdates.set(ut.id, dp.quickCues);
        touchedIds.add(ut.id);
      }

      if (options.syncLoops && dp?.loops && loopsDiffer(desktopLib, dt.id, usbLib, ut.id, sr)) {
        loopUpdates.set(ut.id, {
          loops: dp.loops,
          activeOnLoadMask: dp.activeOnLoadLoops ?? 0,
        });
        touchedIds.add(ut.id);
      }

      if (
        options.syncBeatgrids &&
        dp?.beatData &&
        !ut.isBeatGridLocked &&
        beatgridDiffers(desktopLib, dt, usbLib, ut)
      ) {
        beatUpdates.set(ut.id, {
          beatData: dp.beatData,
          bpm: dt.bpmAnalyzed && dt.bpmAnalyzed > 30 ? dt.bpmAnalyzed : undefined,
        });
        touchedIds.add(ut.id);
      }

      if (options.syncTags && tagsDiffer(dt, ut)) {
        tagUpdates.set(ut.id, {
          title: dt.title,
          artist: dt.artist,
          album: dt.album,
          genre: dt.genre,
          key: dt.key,
          rating: dt.rating,
          comment: dt.comment,
          label: dt.label,
          remixer: dt.remixer,
          year: dt.year,
        });
        touchedIds.add(ut.id);
      }
    }

    const cuesSynced = cueUpdates.size ? usbLib.writeQuickCues(cueUpdates) : 0;
    const loopsSynced = loopUpdates.size ? usbLib.writeLoops(loopUpdates) : 0;
    const gridsSynced = beatUpdates.size ? usbLib.writeBeatGrids(beatUpdates) : 0;
    const tagsSynced = tagUpdates.size
      ? usbLib.updateTracksMetadata(tagUpdates, { skipBackup: true }).updated
      : 0;

    return {
      bytes: usbLib.exportBytes(),
      updatedTracks: touchedIds.size,
      cuesSynced,
      loopsSynced,
      gridsSynced,
      tagsSynced,
    };
  } finally {
    try {
      usbLib.db.close();
    } catch {
      // ignore
    }
  }
}
