/**
 * Per-track Rekordbox-style Memory Cues store & conversion helpers.
 *
 * Engine DJ's native m.db PerformanceData supports 1 Main Load Cue (quickCues.main),
 * 8 Hot Cue pads (quickCues.cues[0..7]), and 8 Saved/Active Loops (loops[0..7]),
 * but has no separate native Memory Cues column.
 *
 * This store maintains up to 10 Memory Cues per track (scoped per m.db path in
 * localStorage and included in Rekordbox XML & Dexicon JSON round-trips) so DJs
 * get Pioneer CDJ / Rekordbox-grade Memory Cue markers, live bar countdowns,
 * 1-click Hot Cue <-> Memory Cue conversion, and lossless cross-software export.
 */

import {
  BeatData,
  CUE_COUNT,
  DEFAULT_COLOURS,
  EngineLibrary,
  LOOP_COUNT,
  LoopSlot,
  QuickCueSlot,
  TrackRow,
  decodeLoops,
  decodeQuickCues,
  encodeLoops,
  encodeQuickCues,
} from './engineLib';
import { fluidSampleToBeat } from './djayPro';

export const MAX_MEMORY_CUES = 10;

export interface MemoryCueItem {
  id: string;
  label: string;
  posSec: number;
  /** RGB hex string like "#ef4444" (Rekordbox classic memory cue red by default) */
  colour: string;
  /** Optional loop end (seconds) if this Memory Cue is an Active Memory Loop */
  endSec?: number;
  isActiveLoop?: boolean;
}

export type MemoryCueMap = Record<string, MemoryCueItem[]>;

const STORAGE_PREFIX = 'rcg_memory_cues_v1';

function normalizeDbKey(dbPath?: string | null): string {
  const raw = (dbPath || 'default').trim().toLowerCase();
  return raw.replace(/[^a-z0-9._-]+/g, '_').slice(-120) || 'default';
}

function storageKey(dbPath?: string | null): string {
  return `${STORAGE_PREFIX}:${normalizeDbKey(dbPath)}`;
}

export function makeMemoryCueId(): string {
  return `mc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function argbBytesToHex(bytes?: Uint8Array | null, fallback = '#ef4444'): string {
  if (!bytes || bytes.length < 4) return fallback;
  const r = bytes[1].toString(16).padStart(2, '0');
  const g = bytes[2].toString(16).padStart(2, '0');
  const b = bytes[3].toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

export function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = (hex || '#ef4444').replace('#', '').trim();
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  }
  return [239, 68, 68];
}

export function hexToArgbBytes(hex: string): Uint8Array {
  const [r, g, b] = hexToRgbTuple(hex);
  return new Uint8Array([0xff, r, g, b]);
}

function sanitizeMemoryCues(raw: unknown): MemoryCueItem[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: MemoryCueItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<MemoryCueItem>;
    const posSec = Number(obj.posSec);
    if (!Number.isFinite(posSec) || posSec < 0) continue;
    const endSec =
      obj.endSec !== undefined && Number.isFinite(Number(obj.endSec)) && Number(obj.endSec) > posSec
        ? Number(obj.endSec)
        : undefined;
    cleaned.push({
      id: typeof obj.id === 'string' && obj.id ? obj.id : makeMemoryCueId(),
      label: typeof obj.label === 'string' ? obj.label : '',
      posSec,
      colour: typeof obj.colour === 'string' && /^#[0-9a-f]{6}$/i.test(obj.colour) ? obj.colour : '#ef4444',
      ...(endSec !== undefined ? { endSec } : {}),
      ...(obj.isActiveLoop ? { isActiveLoop: true } : {}),
    });
  }
  cleaned.sort((a, b) => a.posSec - b.posSec);
  return cleaned.slice(0, MAX_MEMORY_CUES);
}

export function loadMemoryCuesMap(dbPath?: string | null): MemoryCueMap {
  try {
    const raw = localStorage.getItem(storageKey(dbPath));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: MemoryCueMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      const list = sanitizeMemoryCues(v);
      if (list.length > 0) out[k] = list;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveMemoryCuesMap(dbPath: string | null | undefined, map: MemoryCueMap): void {
  try {
    localStorage.setItem(storageKey(dbPath), JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function getTrackMemoryCues(dbPath: string | null | undefined, trackId: number): MemoryCueItem[] {
  const map = loadMemoryCuesMap(dbPath);
  return map[String(trackId)] || [];
}

export function setTrackMemoryCues(
  dbPath: string | null | undefined,
  trackId: number,
  cues: MemoryCueItem[]
): MemoryCueMap {
  const map = loadMemoryCuesMap(dbPath);
  const nextList = sanitizeMemoryCues(cues);
  const key = String(trackId);
  if (nextList.length === 0) {
    delete map[key];
  } else {
    map[key] = nextList;
  }
  saveMemoryCuesMap(dbPath, map);
  return map;
}

export function batchUpdateMemoryCues(
  dbPath: string | null | undefined,
  updates: Map<number, MemoryCueItem[]>
): number {
  if (updates.size === 0) return 0;
  const map = loadMemoryCuesMap(dbPath);
  let changed = 0;
  for (const [trackId, cues] of updates.entries()) {
    const nextList = sanitizeMemoryCues(cues);
    const key = String(trackId);
    if (nextList.length === 0) {
      if (map[key]) {
        delete map[key];
        changed += 1;
      }
    } else {
      map[key] = nextList;
      changed += 1;
    }
  }
  saveMemoryCuesMap(dbPath, map);
  return changed;
}

/**
 * Converts active Engine DJ Hot Cue slots into chronological Memory Cues,
 * merging with any existing Memory Cues (de-duplicating within 0.25s).
 */
export function mergeHotCuesIntoMemoryCues(
  hotSlots: QuickCueSlot[],
  sr: number,
  existing: MemoryCueItem[] = []
): { next: MemoryCueItem[]; added: number } {
  const safeSr = sr > 0 ? sr : 44100;
  const merged = existing.map((c) => ({ ...c }));
  let added = 0;
  for (let i = 0; i < hotSlots.length; i++) {
    const slot = hotSlots[i];
    if (!slot || slot.pos < 0 || !Number.isFinite(slot.pos)) continue;
    const posSec = slot.pos / safeSr;
    const dup = merged.some((m) => Math.abs(m.posSec - posSec) < 0.25);
    if (dup) continue;
    if (merged.length >= MAX_MEMORY_CUES) break;
    const fallbackHex = argbBytesToHex(new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]), '#ef4444');
    merged.push({
      id: makeMemoryCueId(),
      label: (slot.label || '').trim() || `Memory ${merged.length + 1}`,
      posSec,
      colour: argbBytesToHex(slot.colour, fallbackHex),
    });
    added += 1;
  }
  merged.sort((a, b) => a.posSec - b.posSec);
  return { next: merged.slice(0, MAX_MEMORY_CUES), added };
}

/**
 * Promotes Memory Cues into any empty Engine DJ Hot Cue slots (Pads 1..8),
 * skipping cues that already match an existing Hot Cue within 0.25s.
 */
export function promoteMemoryCuesToHotSlots(
  memoryCues: MemoryCueItem[],
  existingSlots: QuickCueSlot[],
  sr: number
): { nextSlots: QuickCueSlot[]; promoted: number } {
  const safeSr = sr > 0 ? sr : 44100;
  const nextSlots: QuickCueSlot[] = Array.from({ length: CUE_COUNT }, (_, idx) => {
    const cur = existingSlots[idx];
    if (cur && cur.pos >= 0) {
      return {
        label: cur.label,
        pos: cur.pos,
        colour: new Uint8Array(cur.colour),
      };
    }
    return {
      label: '',
      pos: -1,
      colour: new Uint8Array([0, 0, 0, 0]),
    };
  });

  let promoted = 0;
  const sorted = [...memoryCues].sort((a, b) => a.posSec - b.posSec);
  for (const mc of sorted) {
    const alreadyExists = nextSlots.some(
      (s) => s.pos >= 0 && Math.abs(s.pos / safeSr - mc.posSec) < 0.25
    );
    if (alreadyExists) continue;
    const emptyIdx = nextSlots.findIndex((s) => s.pos < 0);
    if (emptyIdx < 0) break;
    nextSlots[emptyIdx] = {
      label: mc.label || `Cue ${emptyIdx + 1}`,
      pos: Math.max(0, mc.posSec) * safeSr,
      colour: hexToArgbBytes(mc.colour),
    };
    promoted += 1;
  }
  return { nextSlots, promoted };
}

export interface NextCueCountdown {
  label: string;
  targetSec: number;
  remainingSec: number;
  remainingBars: number;
  remainingBeats: number;
  source: 'memory' | 'hot';
  colour: string;
}

/**
 * Pioneer CDJ-3000 / Rekordbox-style live bar countdown to the next upcoming
 * Memory Cue (or next Hot Cue if no Memory Cues lie ahead).
 */
export function computeNextCueCountdown(
  playheadSec: number | null | undefined,
  memoryCues: MemoryCueItem[],
  hotCues: { sec: number; label: string; colour: string }[],
  beat: BeatData | null | undefined,
  fallbackBpm = 128
): NextCueCountdown | null {
  if (playheadSec === null || playheadSec === undefined || !Number.isFinite(playheadSec)) {
    return null;
  }
  const aheadMem = memoryCues
    .filter((m) => m.posSec > playheadSec + 0.08)
    .sort((a, b) => a.posSec - b.posSec)[0];

  const aheadHot = hotCues
    .filter((h) => h.sec > playheadSec + 0.08)
    .sort((a, b) => a.sec - b.sec)[0];

  // Prefer Memory Cue if present (Rekordbox CDJ behavior), else next Hot Cue
  const chosen = aheadMem
    ? {
        label: aheadMem.label || 'Memory Cue',
        targetSec: aheadMem.posSec,
        source: 'memory' as const,
        colour: aheadMem.colour || '#ef4444',
      }
    : aheadHot
    ? {
        label: aheadHot.label || 'Hot Cue',
        targetSec: aheadHot.sec,
        source: 'hot' as const,
        colour: aheadHot.colour || '#0891b2',
      }
    : null;

  if (!chosen) return null;

  const remainingSec = Math.max(0, chosen.targetSec - playheadSec);
  let remainingBeats: number;
  if (beat && beat.grid && beat.grid.length >= 2) {
    const sr = beat.sample_rate > 0 ? beat.sample_rate : 44100;
    const bNow = fluidSampleToBeat(beat, playheadSec * sr);
    const bTarget = fluidSampleToBeat(beat, chosen.targetSec * sr);
    remainingBeats = Math.max(0, bTarget - bNow);
  } else {
    const bpm = fallbackBpm > 40 && fallbackBpm < 260 ? fallbackBpm : 128;
    remainingBeats = (remainingSec * bpm) / 60;
  }
  const remainingBars = remainingBeats / 4;

  return {
    ...chosen,
    remainingSec,
    remainingBars,
    remainingBeats,
  };
}

export type MemoryCueDbSyncMode = 'fill_empty' | 'replace_all' | 'main_cue_only';

export interface MemoryCueDbSyncResult {
  tracksUpdated: number;
  padsWritten: number;
  mainCuesSet: number;
  loopsWritten: number;
  backup: string | null;
}

/**
 * Writes stored Memory Cues directly into Engine DJ's m.db (PerformanceData).
 *
 * Engine DJ natively supports 8 Hot Cue pads (quickCues.cues[0..7]),
 * 1 Main Load Cue (quickCues.main), and 8 Saved/Active Loops (loops[0..7]),
 * with no separate hardware Memory Cue layer. This sync maps Memory Cues into
 * Engine DJ's native schema without altering m.db tables so Denon / Numark
 * hardware loads them reliably while preserving all 10 Memory Cues for XML.
 */
export function syncMemoryCuesToEngineDb(
  lib: EngineLibrary,
  tracks: TrackRow[],
  mode: MemoryCueDbSyncMode = 'fill_empty'
): MemoryCueDbSyncResult {
  const map = loadMemoryCuesMap(lib.dbPath);
  const cueUpdates = new Map<number, Uint8Array>();
  const loopUpdates = new Map<number, { loops: Uint8Array; activeOnLoadMask: number }>();

  let padsWritten = 0;
  let mainCuesSet = 0;
  let loopsWritten = 0;

  for (const t of tracks) {
    const memCues = map[String(t.id)];
    if (!memCues || memCues.length === 0) continue;

    const sr = t.sample_rate > 0 ? t.sample_rate : 44100;
    const pd = lib.performanceData(t.id);
    const decoded = decodeQuickCues(pd?.quickCues);
    const sorted = [...memCues].sort((a, b) => a.posSec - b.posSec);
    const firstMemSample = Math.max(0, sorted[0].posSec) * sr;

    let nextSlots: QuickCueSlot[] = decoded.cues.map((c) => ({
      label: c.label,
      pos: c.pos,
      colour: new Uint8Array(c.colour),
    }));
    let nextMain = decoded.main;
    let nextOverridden = decoded.overridden;
    let changedCue = false;

    if (mode === 'replace_all') {
      nextSlots = Array.from({ length: CUE_COUNT }, (_, idx) => {
        const mc = sorted[idx];
        if (!mc) {
          return { label: '', pos: -1, colour: new Uint8Array([0, 0, 0, 0]) };
        }
        padsWritten += 1;
        return {
          label: mc.label || `Cue ${idx + 1}`,
          pos: Math.max(0, mc.posSec) * sr,
          colour: hexToArgbBytes(mc.colour),
        };
      });
      nextMain = firstMemSample;
      nextOverridden = 1;
      mainCuesSet += 1;
      changedCue = true;
    } else if (mode === 'fill_empty') {
      const res = promoteMemoryCuesToHotSlots(sorted, nextSlots, sr);
      if (res.promoted > 0) {
        nextSlots = res.nextSlots;
        padsWritten += res.promoted;
        changedCue = true;
      }
      if (decoded.main < 0 || Math.abs(decoded.main - firstMemSample) > sr * 0.02) {
        nextMain = firstMemSample;
        nextOverridden = 1;
        mainCuesSet += 1;
        changedCue = true;
      }
    } else if (mode === 'main_cue_only') {
      if (decoded.main < 0 || Math.abs(decoded.main - firstMemSample) > sr * 0.02) {
        nextMain = firstMemSample;
        nextOverridden = 1;
        mainCuesSet += 1;
        changedCue = true;
      }
    }

    if (changedCue) {
      cueUpdates.set(t.id, encodeQuickCues(nextSlots, nextMain, nextOverridden));
    }

    // Also sync any Active Memory Loops (endSec > posSec) into Engine DJ loops + activeOnLoadLoops
    const activeMemLoops = sorted.filter(
      (mc) => mc.endSec !== undefined && mc.endSec > mc.posSec + 0.1
    );
    if (activeMemLoops.length > 0 && mode !== 'main_cue_only') {
      const existingLoops = decodeLoops(pd?.loops, pd?.activeOnLoadLoops ?? 0);
      const nextLoops: LoopSlot[] = existingLoops.slice(0, LOOP_COUNT).map((lp) => ({
        ...lp,
        colour: new Uint8Array(lp.colour),
      }));
      let trackLoopChanged = false;
      for (const ml of activeMemLoops) {
        const endSec = ml.endSec!;
        const matchIdx = nextLoops.findIndex(
          (lp) =>
            lp.isStartSet &&
            lp.isEndSet &&
            Math.abs(lp.startPos / sr - ml.posSec) < 0.15 &&
            Math.abs(lp.endPos / sr - endSec) < 0.15
        );
        if (matchIdx >= 0) {
          if (!nextLoops[matchIdx].isActiveOnLoad) {
            nextLoops[matchIdx] = { ...nextLoops[matchIdx], isActiveOnLoad: true };
            trackLoopChanged = true;
            loopsWritten += 1;
          }
        } else {
          const emptySlot = nextLoops.findIndex((lp) => !lp.isStartSet || !lp.isEndSet);
          if (emptySlot >= 0) {
            nextLoops[emptySlot] = {
              label: ml.label || `Active Loop ${emptySlot + 1}`,
              startPos: Math.max(0, ml.posSec) * sr,
              endPos: Math.max(0, endSec) * sr,
              isStartSet: true,
              isEndSet: true,
              isActiveOnLoad: true,
              colour: hexToArgbBytes(ml.colour),
            };
            trackLoopChanged = true;
            loopsWritten += 1;
          }
        }
      }
      if (trackLoopChanged) {
        const enc = encodeLoops(nextLoops);
        loopUpdates.set(t.id, {
          loops: enc.blob,
          activeOnLoadMask: enc.activeOnLoadMask,
        });
      }
    }
  }

  if (cueUpdates.size === 0 && loopUpdates.size === 0) {
    return {
      tracksUpdated: 0,
      padsWritten: 0,
      mainCuesSet: 0,
      loopsWritten: 0,
      backup: null,
    };
  }

  const backup = lib.backup('Sync Memory Cues to Engine DJ m.db');
  if (cueUpdates.size > 0) lib.writeQuickCues(cueUpdates);
  if (loopUpdates.size > 0) lib.writeLoops(loopUpdates);

  const touchedIds = new Set<number>([...cueUpdates.keys(), ...loopUpdates.keys()]);
  return {
    tracksUpdated: touchedIds.size,
    padsWritten,
    mainCuesSet,
    loopsWritten,
    backup,
  };
}

/**
 * Batch-copies active Engine DJ Hot Cues from m.db into Memory Cues across tracks.
 */
export function mirrorTracksHotCuesToMemoryCues(
  lib: EngineLibrary,
  tracks: TrackRow[]
): { tracksUpdated: number; cuesAdded: number } {
  const existingMap = loadMemoryCuesMap(lib.dbPath);
  const updates = new Map<number, MemoryCueItem[]>();
  let cuesAdded = 0;

  for (const t of tracks) {
    const pd = lib.performanceData(t.id);
    if (!pd?.quickCues) continue;
    const decoded = decodeQuickCues(pd.quickCues);
    const sr = t.sample_rate > 0 ? t.sample_rate : 44100;
    const res = mergeHotCuesIntoMemoryCues(decoded.cues, sr, existingMap[String(t.id)] || []);
    if (res.added > 0) {
      updates.set(t.id, res.next);
      cuesAdded += res.added;
    }
  }

  const tracksUpdated = batchUpdateMemoryCues(lib.dbPath, updates);
  return { tracksUpdated, cuesAdded };
}
