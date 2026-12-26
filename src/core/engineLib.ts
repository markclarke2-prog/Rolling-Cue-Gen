/**
 * Engine DJ 5.x library reader/writer for quickCues, beatData, trackData,
 * Track, Playlist, PlaylistEntity, and PreparelistEntity.
 * Faithful TypeScript port of engine_lib.py using sql.js + pako.
 */

import initSqlJs, { Database, SqlJsStatic } from 'sql.js';
import * as pako from 'pako';
import {
  DirHandleWithPerm,
  FileHandleWithPerm,
  writeDesktopDb,
} from './libraryLocator';

export const CUE_COUNT = 8;
export const LOOP_COUNT = 8;

// Standard Engine DJ hot-cue colours (RGBA), pad 1..8 (stored A, R, G, B).
export const DEFAULT_COLOURS: [number, number, number, number][] = [
  [0xff, 0xea, 0xc5, 0x32],
  [0xff, 0xea, 0x8f, 0x32],
  [0xff, 0xb8, 0x55, 0xbf],
  [0xff, 0xba, 0x2a, 0x41],
  [0xff, 0x86, 0xc6, 0x4b],
  [0xff, 0x20, 0xc6, 0x7c],
  [0xff, 0x00, 0xa8, 0xb1],
  [0xff, 0x15, 0x8e, 0xe2],
];

export interface QuickCueSlot {
  label: string;
  pos: number; // samples, -1 = empty
  colour: Uint8Array; // 4 bytes: A, R, G, B
  energy?: number;
  section?: string;
  group?: string;
}

export interface LoopSlot {
  label: string;
  startPos: number; // samples, -1 = unset
  endPos: number; // samples, -1 = unset
  isStartSet: boolean;
  isEndSet: boolean;
  isActiveOnLoad: boolean;
  colour: Uint8Array; // 4 bytes: A, R, G, B
}

export interface BeatMarker {
  pos: number;
  beat: number;
  /** Engine DJ uint32 beats-until-next-marker (0 on final marker). */
  numberOfBeats?: number;
  /** Engine DJ uint32 reserved/telemetry field preserved on round-trip. */
  unknown?: number;
}

export interface BeatData {
  sample_rate: number;
  length: number;
  grid: BeatMarker[];
  /** Engine DJ's auto-analyzed default grid when an adjusted grid is also present. */
  defaultGrid?: BeatMarker[];
  /** Engine DJ byte 16 validity flag (1 = beat grid set). */
  isBeatGridSet?: boolean;
  /** Raw trailing bytes after adjustedBeatGrid (9 zero bytes in Engine DJ 2.x–4.x). */
  rawFooter?: Uint8Array;
}

export interface TrackRow {
  id: number;
  title: string;
  artist: string;
  album?: string;
  genre?: string;
  comment?: string;
  label?: string;
  composer?: string;
  remixer?: string;
  year?: number | null;
  rating?: number; // 0..5 normalized stars
  playOrder?: number | null;
  bitrate?: number;
  fileBytes?: number;
  dateAdded?: number | null;
  isBeatGridLocked?: boolean;
  isAnalyzed?: boolean;
  filename?: string;
  bpmAnalyzed: number;
  length: number;
  path: string;
  key: number | null;
  quickCues: Uint8Array | null;
  full_path: string;
  sample_rate: number;
  cue_count?: number;
  status?: string;
}

export interface PlaylistRow {
  id: number;
  title: string;
  parent: number | null;
  next: number | null;
  count: number;
  depth: number;
}

export interface PerformanceRow {
  trackData: Uint8Array | null;
  beatData: Uint8Array | null;
  quickCues: Uint8Array | null;
  overviewWaveFormData?: Uint8Array | null;
  loops?: Uint8Array | null;
  activeOnLoadLoops?: number;
}

export interface DecodedOverviewWaveform {
  entries: number;
  samplesPerEntry: number;
  low: number[];
  mid: number[];
  high: number[];
}

export interface BackupEntry {
  filename: string;
  timestamp: string;
  bytes: Uint8Array;
  reason?: string;
  trackCount?: number;
  playlistCount?: number;
}

let sqlPromise: Promise<SqlJsStatic> | null = null;

export function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    sqlPromise = initSqlJs({
      locateFile: () => '/sql-wasm.wasm',
    });
  }
  return sqlPromise;
}

// ---------------------------------------------------------------- blob codec

export function qUncompress(blob: Uint8Array | null | undefined): Uint8Array {
  if (!blob || blob.length <= 4) {
    return new Uint8Array(0);
  }
  try {
    return pako.inflate(blob.subarray(4));
  } catch {
    return new Uint8Array(0);
  }
}

function normalizeFsPath(p: string): string {
  let s = String(p || '').trim().replace(/\\/g, '/');
  const isUnc = s.startsWith('//');
  s = s.replace(/\/+/g, '/');
  if (isUnc && !s.startsWith('//')) s = '/' + s;
  if (s.length > 3 || (s.length > 1 && !/^[a-zA-Z]:\/$/.test(s))) {
    s = s.replace(/\/+$/, '');
  }
  return s;
}

function parentFsDir(p: string): string {
  const norm = normalizeFsPath(p);
  const idx = norm.lastIndexOf('/');
  if (idx <= 0) return norm.startsWith('/') ? '/' : '';
  if (idx === 2 && /^[a-zA-Z]:/.test(norm)) return norm.slice(0, 3);
  return norm.slice(0, idx);
}

function joinAndResolveFsPath(baseDir: string, relOrAbs: string): string {
  const raw = normalizeFsPath(relOrAbs);
  if (!raw) return '';
  if (/^[a-zA-Z]:\//.test(raw) || raw.startsWith('/')) {
    // Already absolute — still collapse dot segments cleanly
    const prefix = /^[a-zA-Z]:\//.test(raw) ? raw.slice(0, 2) : '';
    const rest = prefix ? raw.slice(2) : raw;
    const stack: string[] = [];
    for (const seg of rest.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (stack.length > 0) stack.pop();
      } else {
        stack.push(seg);
      }
    }
    return prefix ? `${prefix}/${stack.join('/')}` : `/${stack.join('/')}`;
  }

  const base = normalizeFsPath(baseDir);
  if (!base) return raw;
  const prefix = /^[a-zA-Z]:\//.test(base) ? base.slice(0, 2) : '';
  const isRootSlash = !prefix && base.startsWith('/');
  const baseRest = prefix ? base.slice(2) : base;
  const stack = baseRest.split('/').filter(Boolean);
  for (const seg of raw.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(seg);
    }
  }
  if (prefix) return `${prefix}/${stack.join('/')}`;
  if (isRootSlash) return `/${stack.join('/')}`;
  return stack.join('/');
}

export function qCompress(data: Uint8Array): Uint8Array {
  const compressed = pako.deflate(data, { level: 9 });
  const out = new Uint8Array(4 + compressed.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false); // big-endian uncompressed length
  out.set(compressed, 4);
  return out;
}

// ---------------------------------------------------------------- quickCues

export function emptyCues(): QuickCueSlot[] {
  return Array.from({ length: CUE_COUNT }, () => ({
    label: '',
    pos: -1.0,
    colour: new Uint8Array([0, 0, 0, 0]),
  }));
}

export function decodeQuickCues(blob: Uint8Array | null | undefined): {
  cues: QuickCueSlot[];
  main: number;
  overridden: number;
} {
  const d = qUncompress(blob);
  if (!d || d.length < 8) {
    return { cues: emptyCues(), main: -1.0, overridden: 0 };
  }
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const decoder = new TextDecoder('utf-8');
  let o = 8; // skip uint64 BE cue count
  const cues: QuickCueSlot[] = [];
  for (let i = 0; i < CUE_COUNT; i++) {
    if (o >= d.length) {
      cues.push({ label: '', pos: -1.0, colour: new Uint8Array([0, 0, 0, 0]) });
      continue;
    }
    const len = d[o];
    o += 1;
    const label = decoder.decode(d.subarray(o, o + len));
    o += len;
    const pos = dv.getFloat64(o, false);
    o += 8;
    const colour = new Uint8Array(d.subarray(o, o + 4));
    o += 4;
    cues.push({ label, pos, colour });
  }
  const main = o + 8 <= d.length ? dv.getFloat64(o, false) : -1.0;
  o += 8;
  const overridden = o < d.length ? d[o] : 0;
  return { cues, main, overridden };
}

export function encodeQuickCues(
  cues: QuickCueSlot[],
  mainCue: number,
  overridden = 0
): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];

  const header = new Uint8Array(8);
  new DataView(header.buffer).setBigUint64(0, BigInt(CUE_COUNT), false);
  chunks.push(header);

  for (let i = 0; i < CUE_COUNT; i++) {
    const c = i < cues.length ? cues[i] : null;
    if (!c || c.pos === undefined || c.pos === null || c.pos < 0 || Number.isNaN(c.pos)) {
      const empty = new Uint8Array(13);
      empty[0] = 0;
      new DataView(empty.buffer).setFloat64(1, -1.0, false);
      chunks.push(empty);
      continue;
    }
    const labelBytes = encoder.encode(c.label || `Cue ${i + 1}`).subarray(0, 255);
    const colour =
      c.colour && c.colour.length === 4 ? c.colour : new Uint8Array(DEFAULT_COLOURS[i]);
    const slot = new Uint8Array(1 + labelBytes.length + 8 + 4);
    slot[0] = labelBytes.length;
    slot.set(labelBytes, 1);
    new DataView(slot.buffer).setFloat64(1 + labelBytes.length, Number(c.pos), false);
    slot.set(colour, 1 + labelBytes.length + 8);
    chunks.push(slot);
  }

  const main = mainCue !== undefined && mainCue !== null ? Number(mainCue) : -1.0;
  const trailer = new Uint8Array(17);
  const tdv = new DataView(trailer.buffer);
  tdv.setFloat64(0, main, false);
  trailer[8] = overridden & 0xff;
  tdv.setFloat64(9, main, false);
  chunks.push(trailer);

  const totalLen = chunks.reduce((acc, a) => acc + a.length, 0);
  const combined = new Uint8Array(totalLen);
  let offset = 0;
  for (const ch of chunks) {
    combined.set(ch, offset);
    offset += ch.length;
  }
  return qCompress(combined);
}

// ---------------------------------------------------------------- loops

export function emptyLoops(): LoopSlot[] {
  return Array.from({ length: LOOP_COUNT }, (_, i) => ({
    label: '',
    startPos: -1.0,
    endPos: -1.0,
    isStartSet: false,
    isEndSet: false,
    isActiveOnLoad: false,
    colour: new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]),
  }));
}

/**
 * Returns true if a PerformanceData.loops blob was written in our pre-v3.3.11
 * big-endian format (header 00 00 00 00 00 00 00 08 instead of Engine DJ's
 * little-endian 08 00 00 00 00 00 00 00). Used to auto-heal existing tracks.
 */
export function isLegacyBigEndianLoopsBlob(blob: Uint8Array | null | undefined): boolean {
  if (!blob || blob.length < 8) return false;
  const d = qUncompress(blob);
  const raw = d && d.length >= 8 ? d : blob;
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const countLe = Number(dv.getBigUint64(0, true));
  const countBe = Number(dv.getBigUint64(0, false));
  return !(countLe >= 1 && countLe <= 64) && countBe >= 1 && countBe <= 64;
}

export function decodeLoops(
  blob: Uint8Array | null | undefined,
  activeOnLoadMask = 0
): LoopSlot[] {
  if (!blob || blob.length < 8) return emptyLoops();
  // Engine DJ v2/v3/v4 stores loops uncompressed with a uint64 LE count header,
  // and per-slot layout: [1B labelLen][label][8B float64 LE startPos][8B float64 LE endPos][1B isStartSet][1B isEndSet][4B ARGB colour].
  // Older or legacy blobs may be qCompressed or big-endian flag-first; detect and decode both cleanly.
  let d = qUncompress(blob);
  if (!d || d.length < 8) {
    d = blob;
  }
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const decoder = new TextDecoder('utf-8');
  const countLe = Number(dv.getBigUint64(0, true));
  const countBe = Number(dv.getBigUint64(0, false));
  const isEngineLittleEndian = countLe >= 1 && countLe <= 64;
  const isLegacyBigEndian = !isEngineLittleEndian && countBe >= 1 && countBe <= 64;
  if (!isEngineLittleEndian && !isLegacyBigEndian) {
    return emptyLoops();
  }
  const slotCount = Math.min(LOOP_COUNT, isEngineLittleEndian ? countLe : countBe);

  let o = 8;
  const loops: LoopSlot[] = [];
  for (let i = 0; i < slotCount; i++) {
    if (o >= d.length) {
      loops.push({
        label: '',
        startPos: -1.0,
        endPos: -1.0,
        isStartSet: false,
        isEndSet: false,
        isActiveOnLoad: Boolean((activeOnLoadMask >> i) & 1),
        colour: new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]),
      });
      continue;
    }
    const len = d[o];
    o += 1;
    if (o + len + 22 > d.length) {
      loops.push({
        label: '',
        startPos: -1.0,
        endPos: -1.0,
        isStartSet: false,
        isEndSet: false,
        isActiveOnLoad: Boolean((activeOnLoadMask >> i) & 1),
        colour: new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]),
      });
      break;
    }
    const label = decoder.decode(d.subarray(o, o + len));
    o += len;

    let startPos = -1.0;
    let endPos = -1.0;
    let isStartSet = false;
    let isEndSet = false;

    if (isEngineLittleEndian) {
      // True Engine DJ (libdjinterop v2/v3/v4) layout: startPos(LE), endPos(LE), isStartSet, isEndSet, colour(ARGB)
      startPos = dv.getFloat64(o, true);
      endPos = dv.getFloat64(o + 8, true);
      o += 16;
      isStartSet = d[o] !== 0;
      isEndSet = d[o + 1] !== 0;
      o += 2;
    } else {
      // Legacy big-endian flag-first layout (for seamless migration / auto-repair)
      isStartSet = d[o] !== 0;
      isEndSet = d[o + 1] !== 0;
      o += 2;
      startPos = dv.getFloat64(o, false);
      endPos = dv.getFloat64(o + 8, false);
      o += 16;
    }

    const colour = new Uint8Array(d.subarray(o, o + 4));
    o += 4;
    loops.push({
      label,
      startPos: Number.isFinite(startPos) ? startPos : -1.0,
      endPos: Number.isFinite(endPos) ? endPos : -1.0,
      isStartSet: isStartSet && Number.isFinite(startPos) && startPos >= 0,
      isEndSet: isEndSet && Number.isFinite(endPos) && endPos >= 0,
      isActiveOnLoad: Boolean((activeOnLoadMask >> i) & 1),
      colour,
    });
  }
  while (loops.length < LOOP_COUNT) {
    const i = loops.length;
    loops.push({
      label: '',
      startPos: -1.0,
      endPos: -1.0,
      isStartSet: false,
      isEndSet: false,
      isActiveOnLoad: Boolean((activeOnLoadMask >> i) & 1),
      colour: new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]),
    });
  }
  return loops;
}

export function encodeLoops(loops: LoopSlot[]): {
  blob: Uint8Array;
  activeOnLoadMask: number;
} {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];

  // Engine DJ (libdjinterop v2/v3/v4) stores loop count as uint64 LITTLE-ENDIAN (8 slots)
  const header = new Uint8Array(8);
  new DataView(header.buffer).setBigUint64(0, BigInt(LOOP_COUNT), true);
  chunks.push(header);

  let activeOnLoadMask = 0;
  for (let i = 0; i < LOOP_COUNT; i++) {
    const l = i < loops.length ? loops[i] : null;
    const valid =
      l &&
      l.isStartSet &&
      l.isEndSet &&
      Number.isFinite(l.startPos) &&
      Number.isFinite(l.endPos) &&
      l.startPos >= 0 &&
      l.endPos > l.startPos;

    if (!valid) {
      // Unset slot: [1B labelLen=0][8B LE -1.0][8B LE -1.0][1B isStartSet=0][1B isEndSet=0][4B ARGB 0,0,0,0]
      const empty = new Uint8Array(23);
      empty[0] = 0;
      const dv = new DataView(empty.buffer);
      dv.setFloat64(1, -1.0, true);
      dv.setFloat64(9, -1.0, true);
      empty[17] = 0;
      empty[18] = 0;
      chunks.push(empty);
      continue;
    }

    if (l.isActiveOnLoad) {
      activeOnLoadMask |= 1 << i;
    }
    const labelBytes = encoder.encode(l.label || `Loop ${i + 1}`).subarray(0, 255);
    const colour =
      l.colour && l.colour.length === 4
        ? l.colour
        : new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]);
    const slot = new Uint8Array(1 + labelBytes.length + 16 + 2 + 4);
    slot[0] = labelBytes.length;
    slot.set(labelBytes, 1);
    const numOff = 1 + labelBytes.length;
    const dv = new DataView(slot.buffer);
    dv.setFloat64(numOff, Number(l.startPos), true);
    dv.setFloat64(numOff + 8, Number(l.endPos), true);
    slot[numOff + 16] = 1; // isStartSet
    slot[numOff + 17] = 1; // isEndSet
    slot.set(colour, numOff + 18);
    chunks.push(slot);
  }

  const totalLen = chunks.reduce((acc, a) => acc + a.length, 0);
  const combined = new Uint8Array(totalLen);
  let offset = 0;
  for (const ch of chunks) {
    combined.set(ch, offset);
    offset += ch.length;
  }
  return {
    blob: combined,
    activeOnLoadMask,
  };
}

// ---------------------------------------------------------------- beatData

function readBeatGridSection(
  d: Uint8Array,
  dv: DataView,
  offset: number
): { grid: BeatMarker[]; nextOffset: number } {
  if (offset + 8 > d.length) return { grid: [], nextOffset: d.length };
  const rawCount = Number(dv.getBigUint64(offset, false));
  const o0 = offset + 8;
  if (!Number.isFinite(rawCount) || rawCount < 0 || rawCount > 200000) {
    return { grid: [], nextOffset: o0 };
  }
  const n = Math.min(rawCount, Math.floor((d.length - o0) / 24));
  const rawGrid: BeatMarker[] = [];
  let o = o0;
  for (let i = 0; i < n && o + 24 <= d.length; i++) {
    const pos = dv.getFloat64(o, true); // little-endian
    const beat = Number(dv.getBigInt64(o + 8, true)); // little-endian
    const numberOfBeats = dv.getUint32(o + 16, true); // little-endian
    const unknown = dv.getUint32(o + 20, true); // little-endian
    o += 24;
    if (Number.isFinite(pos) && Number.isFinite(beat)) {
      rawGrid.push({ pos, beat, numberOfBeats, unknown });
    }
  }
  rawGrid.sort((a, b) => a.beat - b.beat || a.pos - b.pos);
  // Deduplicate identical beat indices while keeping strictly increasing beat & sample positions
  const grid: BeatMarker[] = [];
  for (const m of rawGrid) {
    if (grid.length > 0 && grid[grid.length - 1].beat === m.beat) {
      grid[grid.length - 1] = m;
    } else if (grid.length === 0 || m.pos > grid[grid.length - 1].pos) {
      grid.push(m);
    }
  }
  return { grid, nextOffset: o0 + n * 24 };
}

function isUsableGrid(grid: BeatMarker[]): boolean {
  if (grid.length < 2) return false;
  for (let i = 0; i < grid.length - 1; i++) {
    if (grid[i + 1].beat > grid[i].beat && grid[i + 1].pos > grid[i].pos) {
      return true;
    }
  }
  return false;
}

export function decodeBeatData(blob: Uint8Array | null | undefined): BeatData {
  const d = qUncompress(blob);
  if (!d || d.length < 25) {
    return { sample_rate: 44100.0, length: 0.0, grid: [], isBeatGridSet: false };
  }
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const rawSr = dv.getFloat64(0, false);
  const sr = Number.isFinite(rawSr) && rawSr > 0 ? rawSr : 44100.0;
  const rawLen = dv.getFloat64(8, false);
  const length = Number.isFinite(rawLen) && rawLen >= 0 ? rawLen : 0.0;
  const isBeatGridSet = d[16] !== 0;

  // Engine DJ stores two consecutive grids: [defaultBeatGrid][adjustedBeatGrid][footer].
  // Always prefer adjustedBeatGrid when valid so manual/Engine edits stay exact.
  const def = readBeatGridSection(d, dv, 17);
  let adjGrid: BeatMarker[] = [];
  let endOffset = def.nextOffset;
  if (def.nextOffset + 8 <= d.length) {
    const adj = readBeatGridSection(d, dv, def.nextOffset);
    endOffset = adj.nextOffset;
    if (isUsableGrid(adj.grid)) {
      adjGrid = adj.grid;
    }
  }

  const rawFooter = endOffset < d.length ? d.slice(endOffset) : undefined;
  const activeGrid = isUsableGrid(adjGrid)
    ? adjGrid
    : isBeatGridSet || isUsableGrid(def.grid)
    ? def.grid
    : [];

  return {
    sample_rate: sr,
    length,
    grid: activeGrid,
    defaultGrid: isUsableGrid(def.grid) ? def.grid : undefined,
    isBeatGridSet: isBeatGridSet || isUsableGrid(activeGrid),
    rawFooter,
  };
}

export function decodeOverviewWaveformData(
  blob: Uint8Array | null | undefined
): DecodedOverviewWaveform | null {
  const d = qUncompress(blob);
  if (!d || d.length < 19) return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  // Check standard 16-byte header (2 x 64-bit BE numbers) followed by 3-byte [low, mid, high] entries
  if ((d.length - 16) % 3 === 0) {
    const expectedEntries = (d.length - 16) / 3;
    const h0u = Number(dv.getBigUint64(0, false));
    const h1u = Number(dv.getBigUint64(8, false));
    const h0f = dv.getFloat64(0, false);
    const h1f = dv.getFloat64(8, false);
    let samplesPerEntry = 0;
    if (h1u === expectedEntries) {
      if (h0u > 0 && h0u <= 1_000_000) samplesPerEntry = h0u;
      else if (Number.isFinite(h0f) && h0f > 0 && h0f <= 1_000_000) samplesPerEntry = h0f;
    } else if (h0u === expectedEntries) {
      if (h1u > 0 && h1u <= 1_000_000) samplesPerEntry = h1u;
      else if (Number.isFinite(h1f) && h1f > 0 && h1f <= 1_000_000) samplesPerEntry = h1f;
    }
    if (samplesPerEntry > 0 && expectedEntries > 0) {
      const low: number[] = new Array(expectedEntries);
      const mid: number[] = new Array(expectedEntries);
      const high: number[] = new Array(expectedEntries);
      for (let i = 0; i < expectedEntries; i++) {
        const off = 16 + i * 3;
        low[i] = d[off] / 255;
        mid[i] = d[off + 1] / 255;
        high[i] = d[off + 2] / 255;
      }
      return { entries: expectedEntries, samplesPerEntry, low, mid, high };
    }
  }
  return null;
}

export function encodeOverviewWaveformData(
  lowArr: ArrayLike<number>,
  midArr: ArrayLike<number>,
  highArr: ArrayLike<number>,
  totalSamples: number,
  targetEntries = 1024
): Uint8Array {
  const srcLen = Math.min(lowArr.length, midArr.length, highArr.length);
  const entries = Math.max(64, Math.min(2048, targetEntries));
  const samplesPerEntry = Math.max(1, Math.round(Math.max(entries, totalSamples) / entries));

  let maxVal = 1e-6;
  for (let i = 0; i < srcLen; i++) {
    const v = Math.max(lowArr[i] || 0, midArr[i] || 0, highArr[i] || 0);
    if (v > maxVal) maxVal = v;
  }

  const raw = new Uint8Array(16 + entries * 3);
  const dv = new DataView(raw.buffer);
  dv.setBigUint64(0, BigInt(samplesPerEntry), false);
  dv.setBigUint64(8, BigInt(entries), false);

  if (srcLen > 0) {
    for (let i = 0; i < entries; i++) {
      const i0 = Math.floor((i / entries) * srcLen);
      const i1 = Math.max(i0 + 1, Math.floor(((i + 1) / entries) * srcLen));
      let pl = 0;
      let pm = 0;
      let ph = 0;
      for (let j = i0; j < i1 && j < srcLen; j++) {
        if ((lowArr[j] || 0) > pl) pl = lowArr[j] || 0;
        if ((midArr[j] || 0) > pm) pm = midArr[j] || 0;
        if ((highArr[j] || 0) > ph) ph = highArr[j] || 0;
      }
      const off = 16 + i * 3;
      raw[off] = Math.min(255, Math.max(0, Math.round((pl / maxVal) * 255)));
      raw[off + 1] = Math.min(255, Math.max(0, Math.round((pm / maxVal) * 255)));
      raw[off + 2] = Math.min(255, Math.max(0, Math.round((ph / maxVal) * 255)));
    }
  }

  return qCompress(raw);
}

export function decodeTrackData(blob: Uint8Array | null | undefined): {
  sample_rate: number;
  length: number;
} {
  const d = qUncompress(blob);
  if (!d || d.length < 16) {
    return { sample_rate: 44100.0, length: 0 };
  }
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  return {
    sample_rate: dv.getFloat64(0, false),
    length: Number(dv.getBigUint64(8, false)),
  };
}

export function buildTrackData(sampleRate: number, lengthSamples: number): Uint8Array {
  const d = new Uint8Array(68);
  const dv = new DataView(d.buffer);
  dv.setFloat64(0, sampleRate, false);
  dv.setBigUint64(8, BigInt(Math.round(lengthSamples)), false);
  d[16] = 0xff;
  d[17] = 0xff;
  d[18] = 0xff;
  d[19] = 0xff;
  return qCompress(d);
}

function normalizeEngineBeatMarkers(
  list: BeatMarker[] | undefined,
  lengthSamples: number
): BeatMarker[] {
  const sorted = (list || [])
    .filter((m) => Number.isFinite(m.pos) && Number.isFinite(m.beat))
    .map((m) => ({
      pos: m.pos,
      beat: Math.round(m.beat),
      unknown: m.unknown ?? 0,
    }))
    .sort((a, b) => a.beat - b.beat || a.pos - b.pos);

  // Enforce strictly increasing beat indices and strictly increasing sample positions
  const cleaned: BeatMarker[] = [];
  for (const m of sorted) {
    if (cleaned.length > 0 && cleaned[cleaned.length - 1].beat === m.beat) {
      cleaned[cleaned.length - 1] = m;
    } else if (cleaned.length === 0 || m.pos > cleaned[cleaned.length - 1].pos) {
      cleaned.push(m);
    }
  }
  if (cleaned.length < 2) return cleaned;

  // Engine DJ invariant #1: first marker sits at or before sample 0 (standardly beat -4)
  // while keeping beat % 4 invariant so Bar 1 Beat 1 (beat 0) never shifts.
  const firstSpb =
    (cleaned[1].pos - cleaned[0].pos) / (cleaned[1].beat - cleaned[0].beat);
  if (firstSpb > 0) {
    if (cleaned[0].pos > 0) {
      const barsBack = Math.max(1, Math.ceil(cleaned[0].pos / (4 * firstSpb)));
      const beatsBack = barsBack * 4;
      cleaned[0] = {
        ...cleaned[0],
        beat: cleaned[0].beat - beatsBack,
        pos: cleaned[0].pos - beatsBack * firstSpb,
      };
    } else if (cleaned[0].beat === 0 && cleaned[0].pos === 0) {
      cleaned[0] = {
        ...cleaned[0],
        beat: -4,
        pos: -4 * firstSpb,
      };
    }
  }

  // Engine DJ invariant #2 (per libdjinterop): final marker extends past the last beat
  // of the track (beat N + 1, pos >= lengthSamples) with numberOfBeats = 0.
  const lastIdx = cleaned.length - 1;
  const lastSpb =
    (cleaned[lastIdx].pos - cleaned[lastIdx - 1].pos) /
    (cleaned[lastIdx].beat - cleaned[lastIdx - 1].beat);
  if (lengthSamples > 0 && lastSpb > 0 && cleaned[lastIdx].pos < lengthSamples) {
    const extraBeats = Math.ceil((lengthSamples - cleaned[lastIdx].pos) / lastSpb);
    if (extraBeats > 0) {
      cleaned[lastIdx] = {
        ...cleaned[lastIdx],
        beat: cleaned[lastIdx].beat + extraBeats,
        pos: cleaned[lastIdx].pos + extraBeats * lastSpb,
      };
    }
  }

  return cleaned;
}

export function buildBeatData(
  sampleRate: number,
  lengthSamples: number,
  bpm: number,
  originSamples = 0.0
): Uint8Array {
  const safeSr = Number(sampleRate) > 0 ? Number(sampleRate) : 44100.0;
  const safeBpm = Number(bpm) > 20 ? Number(bpm) : 128.0;
  const spb = (safeSr * 60.0) / safeBpm;
  const origin = Number.isFinite(originSamples) ? originSamples : 0.0;
  // Engine DJ places the first anchor at beat -4 (or -4*k if origin > 4 beats) so firstPos <= 0
  // while keeping Beat 1 (beat 0) at exact `origin`.
  const preRollBars = origin > 4.0 * spb ? Math.ceil(origin / (4.0 * spb)) : 1;
  const firstBeat = -4 * preRollBars;
  const firstPos = origin + firstBeat * spb;
  // Engine DJ's final marker always sits at beat N + 1 (at or past lengthSamples)
  const nBeats =
    lengthSamples > origin
      ? Math.max(1, Math.floor((lengthSamples - origin) / spb) + 1)
      : 1;
  const lastPos = origin + nBeats * spb;

  const makeMarker = (pos: number, beat: number, until: number): Uint8Array => {
    const m = new Uint8Array(24);
    const mdv = new DataView(m.buffer);
    mdv.setFloat64(0, pos, true);
    mdv.setBigInt64(8, BigInt(beat), true);
    mdv.setUint32(16, Math.max(0, until), true);
    mdv.setUint32(20, 0, true);
    return m;
  };

  const makeGrid = (): Uint8Array => {
    const g = new Uint8Array(8 + 24 + 24);
    new DataView(g.buffer).setBigUint64(0, BigInt(2), false);
    g.set(makeMarker(firstPos, firstBeat, nBeats - firstBeat), 8);
    g.set(makeMarker(lastPos, nBeats, 0), 32);
    return g;
  };

  const d = new Uint8Array(138);
  const dv = new DataView(d.buffer);
  dv.setFloat64(0, safeSr, false);
  dv.setFloat64(8, lengthSamples, false);
  d[16] = 1;
  const g1 = makeGrid();
  const g2 = makeGrid();
  d.set(g1, 17);
  d.set(g2, 17 + 56);
  return qCompress(d);
}

/**
 * Encodes an Engine DJ beatData blob supporting arbitrary multi-anchor Fluid Beatgrid markers,
 * matching Engine DJ's exact pre-roll, terminal marker, numberOfBeats, and footer conventions.
 */
export function encodeBeatData(beat: BeatData): Uint8Array {
  const sr = Number(beat.sample_rate) > 0 ? Number(beat.sample_rate) : 44100.0;
  const lengthSamples = Math.max(0, Number(beat.length) || 0);

  const markers = normalizeEngineBeatMarkers(beat.grid, lengthSamples);
  if (markers.length < 2) {
    return buildBeatData(sr, lengthSamples, 128.0);
  }

  const defMarkers = normalizeEngineBeatMarkers(beat.defaultGrid, lengthSamples);
  const g1Markers = isUsableGrid(defMarkers) ? defMarkers : markers;

  const encodeGrid = (gridList: BeatMarker[]): Uint8Array => {
    const g = new Uint8Array(8 + gridList.length * 24);
    const gdv = new DataView(g.buffer);
    gdv.setBigUint64(0, BigInt(gridList.length), false);
    for (let i = 0; i < gridList.length; i++) {
      const m = gridList[i];
      const next = i + 1 < gridList.length ? gridList[i + 1] : null;
      const until = next ? Math.max(1, Math.round(next.beat - m.beat)) : 0;
      const off = 8 + i * 24;
      gdv.setFloat64(off, m.pos, true);
      gdv.setBigInt64(off + 8, BigInt(Math.round(m.beat)), true);
      gdv.setUint32(off + 16, until, true);
      gdv.setUint32(off + 20, m.unknown ?? 0, true);
    }
    return g;
  };

  // [header 17] + [defaultBeatGrid] + [adjustedBeatGrid] + [Engine DJ footer (default 9 zero bytes)]
  const g1 = encodeGrid(g1Markers);
  const g2 = encodeGrid(markers);
  const footer =
    beat.rawFooter && beat.rawFooter.length > 0 ? beat.rawFooter : new Uint8Array(9);
  const d = new Uint8Array(17 + g1.length + g2.length + footer.length);
  const dv = new DataView(d.buffer);
  dv.setFloat64(0, sr, false);
  dv.setFloat64(8, lengthSamples, false);
  d[16] = 1;
  d.set(g1, 17);
  d.set(g2, 17 + g1.length);
  d.set(footer, 17 + g1.length + g2.length);
  return qCompress(d);
}

// ---------------------------------------------------------------- database

export class EngineLibrary {
  public db: Database;
  public dbPath: string;
  public backups: BackupEntry[] = [];
  public fileHandle: FileSystemFileHandle | null = null;
  public dbDirHandle: FileSystemDirectoryHandle | null = null;
  public libraryDirHandle: FileSystemDirectoryHandle | null = null;
  public desktopDbPath: string | null = null;
  public libraryRoot: string | null = null;
  public isDemo = false;
  public dirty = false;

  constructor(db: Database, dbPath = 'm.db', fileHandle: FileSystemFileHandle | null = null) {
    this.db = db;
    this.dbPath = dbPath;
    this.fileHandle = fileHandle;
  }

  static async fromBytes(
    bytes: Uint8Array,
    dbPath = 'm.db',
    fileHandle: FileSystemFileHandle | null = null
  ): Promise<EngineLibrary> {
    const SQL = await getSqlJs();
    const db = new SQL.Database(bytes);
    return new EngineLibrary(db, dbPath, fileHandle);
  }

  private queryAll(sql: string, params: unknown[] = []): Record<string, unknown>[] {
    const stmt = this.db.prepare(sql);
    if (params.length) {
      stmt.bind(params as (string | number | Uint8Array | null)[]);
    }
    const out: Record<string, unknown>[] = [];
    while (stmt.step()) {
      out.push(stmt.getAsObject());
    }
    stmt.free();
    return out;
  }

  private queryOne(sql: string, params: unknown[] = []): Record<string, unknown> | null {
    const rows = this.queryAll(sql, params);
    return rows.length ? rows[0] : null;
  }

  private tableColumns(tableName: string): Map<string, string> {
    const map = new Map<string, string>();
    try {
      const colRows = this.queryAll(`PRAGMA table_info(${tableName})`);
      for (const c of colRows) {
        const raw = String(c.name || '');
        if (raw) map.set(raw.toLowerCase(), raw);
      }
    } catch {
      // ignore
    }
    return map;
  }

  private databaseUuid(sampleTrackIds?: number[]): string {
    try {
      const cols = this.tableColumns('Information');
      const uuidCol = cols.get('uuid');
      if (uuidCol) {
        const row = this.queryOne(`SELECT ${uuidCol} AS uuid FROM Information LIMIT 1`);
        if (row?.uuid && String(row.uuid).trim()) return String(row.uuid).trim();
      }
    } catch {
      // ignore
    }
    try {
      const peCols = this.tableColumns('PlaylistEntity');
      const peUuidCol = peCols.get('databaseuuid');
      if (peUuidCol) {
        const row = this.queryOne(
          `SELECT ${peUuidCol} AS uuid FROM PlaylistEntity WHERE ${peUuidCol} IS NOT NULL AND ${peUuidCol} != '' LIMIT 1`
        );
        if (row?.uuid && String(row.uuid).trim()) return String(row.uuid).trim();
      }
    } catch {
      // ignore
    }
    if (sampleTrackIds && sampleTrackIds.length > 0) {
      try {
        const tCols = this.tableColumns('Track');
        const origCol = tCols.get('origindatabaseuuid');
        if (origCol) {
          const row = this.queryOne(
            `SELECT ${origCol} AS uuid FROM Track WHERE id=? AND ${origCol} IS NOT NULL AND ${origCol} != '' LIMIT 1`,
            [Math.trunc(sampleTrackIds[0])]
          );
          if (row?.uuid && String(row.uuid).trim()) return String(row.uuid).trim();
        }
      } catch {
        // ignore
      }
    }
    return '';
  }

  private playlistTableMeta(): {
    cols: Map<string, string>;
    meta: Map<string, { type: string; notnull: boolean; dflt: unknown }>;
  } {
    const colInfo = this.queryAll(`PRAGMA table_info(Playlist)`);
    const cols = new Map<string, string>();
    const meta = new Map<string, { type: string; notnull: boolean; dflt: unknown }>();
    for (const c of colInfo) {
      const name = String(c.name || '');
      if (!name) continue;
      cols.set(name.toLowerCase(), name);
      meta.set(name.toLowerCase(), {
        type: String(c.type || '').toUpperCase(),
        notnull: Number(c.notnull ?? 0) === 1,
        dflt: c.dflt_value,
      });
    }
    return { cols, meta };
  }

  private playlistEditTimeValue(
    meta: Map<string, { type: string; notnull: boolean; dflt: unknown }>
  ): string | number {
    const editMeta = meta.get('lastedittime');
    const isText =
      !editMeta ||
      editMeta.type.includes('TEXT') ||
      editMeta.type.includes('CHAR') ||
      editMeta.type.includes('DATE') ||
      editMeta.type === '';
    if (isText) {
      return new Date().toISOString().replace('T', ' ').slice(0, 19);
    }
    return Math.floor(Date.now() / 1000);
  }

  private touchPlaylistMeta(listId: number): void {
    const { cols, meta } = this.playlistTableMeta();
    const sets: string[] = [];
    const params: (string | number)[] = [];
    if (cols.has('ispersisted')) {
      sets.push(`${cols.get('ispersisted')}=1`);
    }
    if (cols.has('isexplicitlyexported')) {
      sets.push(`${cols.get('isexplicitlyexported')}=1`);
    }
    if (cols.has('lastedittime')) {
      sets.push(`${cols.get('lastedittime')}=?`);
      params.push(this.playlistEditTimeValue(meta));
    }
    if (sets.length === 0) return;
    params.push(listId);
    this.db.run(`UPDATE Playlist SET ${sets.join(', ')} WHERE id=?`, params);
  }

  private resolveRootParentListId(
    meta: Map<string, { type: string; notnull: boolean; dflt: unknown }>
  ): number | null {
    const parentMeta = meta.get('parentlistid');
    let zeroCount = 0;
    try {
      const zeroRow = this.queryOne(`SELECT COUNT(*) AS cnt FROM Playlist WHERE parentListId=0`);
      zeroCount = Number(zeroRow?.cnt ?? 0);
    } catch {
      zeroCount = 0;
    }
    const usesZero =
      Boolean(parentMeta?.notnull) ||
      String(parentMeta?.dflt ?? '') === '0' ||
      zeroCount > 0;
    return usesZero ? 0 : null;
  }

  private insertPlaylistRowInTx(
    title: string,
    parentListId: number | null
  ): { id: number; title: string } {
    const baseTitle = (title || 'Untitled Playlist').trim() || 'Untitled Playlist';
    const { cols: pCols, meta: pMeta } = this.playlistTableMeta();
    const targetParentVal: number | null =
      parentListId !== null ? Math.trunc(parentListId) : this.resolveRootParentListId(pMeta);

    const siblings = this.queryAll(
      targetParentVal === null
        ? `SELECT id, title, nextListId FROM Playlist WHERE parentListId IS NULL ORDER BY id`
        : `SELECT id, title, nextListId FROM Playlist WHERE parentListId=? ORDER BY id`,
      targetParentVal === null ? [] : [targetParentVal]
    );

    // Prevent UNIQUE(title, parentListId) failure by disambiguating duplicate sibling titles
    const existingLowerTitles = new Set(
      siblings.map((s) => String(s.title ?? '').trim().toLowerCase())
    );
    let finalTitle = baseTitle;
    if (existingLowerTitles.has(finalTitle.toLowerCase())) {
      let suffix = 2;
      while (existingLowerTitles.has(`${baseTitle} (${suffix})`.toLowerCase())) {
        suffix += 1;
      }
      finalTitle = `${baseTitle} (${suffix})`;
    }

    // Detect tail sentinel (0 in Engine DJ 2.x-5.x; -1 in rare legacy DBs)
    const hasZeroTail = siblings.some((s) => Number(s.nextListId ?? 0) === 0);
    const hasNegOneTail = siblings.some((s) => Number(s.nextListId ?? 0) === -1);
    const tailSentinel = !hasZeroTail && hasNegOneTail ? -1 : 0;
    const tailSiblings = siblings.filter((s) => Number(s.nextListId ?? 0) === tailSentinel);

    const maxIdRow = this.queryOne(`SELECT COALESCE(MAX(id), 0) AS mx FROM Playlist`);
    const maxNextRow = this.queryOne(`SELECT COALESCE(MAX(nextListId), 0) AS mx FROM Playlist`);
    let tempNext =
      Math.max(1000000, Number(maxIdRow?.mx ?? 0), Number(maxNextRow?.mx ?? 0)) + 1000;

    // Move existing tail sibling(s) off tailSentinel BEFORE inserting so
    // CONSTRAINT C_NEXT_LIST_ID_UNIQUE_FOR_PARENT UNIQUE(parentListId, nextListId) never fires!
    for (const ts of tailSiblings) {
      tempNext += 1;
      this.db.run(`UPDATE Playlist SET nextListId=? WHERE id=?`, [tempNext, Number(ts.id)]);
    }

    const cols: string[] = ['title', 'parentListId', 'nextListId'];
    const vals: (string | number | null)[] = [finalTitle, targetParentVal, tailSentinel];
    if (pCols.has('ispersisted')) {
      cols.push(pCols.get('ispersisted')!);
      vals.push(1);
    }
    if (pCols.has('isexplicitlyexported')) {
      cols.push(pCols.get('isexplicitlyexported')!);
      vals.push(1);
    }
    if (pCols.has('lastedittime')) {
      cols.push(pCols.get('lastedittime')!);
      vals.push(this.playlistEditTimeValue(pMeta));
    }

    this.db.run(
      `INSERT INTO Playlist (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
      vals
    );
    const idRow = this.queryOne(`SELECT last_insert_rowid() AS id`);
    const newId = Number(idRow?.id ?? 0);
    if (!(newId > 0)) {
      throw new Error('SQLite did not return a valid id when creating Engine DJ playlist.');
    }

    if (tailSiblings.length > 0) {
      // Link the primary tail sibling cleanly to the newly created playlist
      const primaryTail = tailSiblings[tailSiblings.length - 1];
      this.db.run(`UPDATE Playlist SET nextListId=? WHERE id=?`, [newId, Number(primaryTail.id)]);
      // If corrupted DB somehow had extra 0-tail rows, chain them in sequence before primaryTail
      for (let i = 0; i < tailSiblings.length - 1; i++) {
        this.db.run(`UPDATE Playlist SET nextListId=? WHERE id=?`, [
          Number(tailSiblings[i + 1].id),
          Number(tailSiblings[i].id),
        ]);
      }
    }

    return { id: newId, title: finalTitle };
  }

  private insertPlaylistEntitiesInTx(
    listId: number,
    trackIds: number[],
    appendAfterEntityId = 0
  ): number {
    if (!trackIds.length) return 0;
    const peCols = this.tableColumns('PlaylistEntity');
    const uuid = this.databaseUuid(trackIds);

    // Detect tail sentinel used by PlaylistEntity in this DB (standard Engine DJ = 0)
    const existingEntities = this.queryAll(
      `SELECT id, nextEntityId FROM PlaylistEntity WHERE listId=?`,
      [listId]
    );
    const hasZeroTail = existingEntities.some((r) => Number(r.nextEntityId ?? 0) === 0);
    const hasNegOneTail = existingEntities.some((r) => Number(r.nextEntityId ?? 0) === -1);
    const tailSentinel = !hasZeroTail && hasNegOneTail ? -1 : 0;

    if (appendAfterEntityId > 0) {
      const maxIdRow = this.queryOne(`SELECT COALESCE(MAX(id), 0) AS mx FROM PlaylistEntity`);
      const maxNextRow = this.queryOne(
        `SELECT COALESCE(MAX(nextEntityId), 0) AS mx FROM PlaylistEntity`
      );
      const tempNext =
        Math.max(1000000, Number(maxIdRow?.mx ?? 0), Number(maxNextRow?.mx ?? 0)) + 1000;
      this.db.run(`UPDATE PlaylistEntity SET nextEntityId=? WHERE id=?`, [
        tempNext,
        appendAfterEntityId,
      ]);
    }

    // Insert in REVERSE order (last track -> first track) so every (listId, nextEntityId)
    // is unique at every step and every nextEntityId already points to an existing row!
    let nextPtr = tailSentinel;
    let firstInsertedId = 0;
    for (let i = trackIds.length - 1; i >= 0; i--) {
      const tid = trackIds[i];
      const cols: string[] = ['listId', 'trackId', 'nextEntityId'];
      const vals: (string | number)[] = [listId, tid, nextPtr];
      if (peCols.has('databaseuuid')) {
        cols.push(peCols.get('databaseuuid')!);
        vals.push(uuid);
      }
      if (peCols.has('membershipreference')) {
        cols.push(peCols.get('membershipreference')!);
        vals.push(0);
      }
      this.db.run(
        `INSERT INTO PlaylistEntity (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
        vals
      );
      const inserted = this.queryOne(`SELECT last_insert_rowid() AS id`);
      const newEid = Number(inserted?.id ?? 0);
      if (!(newEid > 0)) {
        throw new Error(`SQLite failed to insert PlaylistEntity row for track ${tid}.`);
      }
      nextPtr = newEid;
      firstInsertedId = newEid;
    }

    if (appendAfterEntityId > 0 && firstInsertedId > 0) {
      this.db.run(`UPDATE PlaylistEntity SET nextEntityId=? WHERE id=?`, [
        firstInsertedId,
        appendAfterEntityId,
      ]);
    }

    return trackIds.length;
  }

  tracks(): TrackRow[] {
    const tCols = this.tableColumns('Track');
    const optionalCols = [
      ['album', 'album'],
      ['genre', 'genre'],
      ['comment', 'comment'],
      ['label', 'label'],
      ['composer', 'composer'],
      ['remixer', 'remixer'],
      ['year', 'year'],
      ['rating', 'rating'],
      ['playorder', 'playOrder'],
      ['bitrate', 'bitrate'],
      ['filebytes', 'fileBytes'],
      ['dateadded', 'dateAdded'],
      ['isbeatgridlocked', 'isBeatGridLocked'],
      ['isanalyzed', 'isAnalyzed'],
      ['filename', 'filename'],
    ] as const;

    const selectParts = [
      't.id',
      't.title',
      't.artist',
      't.bpmAnalyzed',
      't.length',
      't.path',
      't.key AS key',
      'p.quickCues AS quickCues',
    ];
    for (const [low, alias] of optionalCols) {
      const real = tCols.get(low);
      if (real) selectParts.push(`t.${real} AS ${alias}`);
    }

    const rows = this.queryAll(`
      SELECT ${selectParts.join(', ')}
      FROM Track t
      LEFT JOIN PerformanceData p ON p.trackId = t.id
      ORDER BY t.id
    `);
    return rows.map((r) => {
      const qc = r.quickCues instanceof Uint8Array ? r.quickCues : null;
      const rawRating = r.rating !== null && r.rating !== undefined ? Number(r.rating) : 0;
      const normalizedRating =
        rawRating > 5 ? Math.min(5, Math.max(0, Math.round(rawRating / 20))) : Math.min(5, Math.max(0, Math.round(rawRating)));
      const pathStr = String(r.path ?? '');
      const fallbackFilename = pathStr.split(/[\\/]/).pop() || '';
      return {
        id: Number(r.id),
        title: String(r.title ?? ''),
        artist: String(r.artist ?? ''),
        album: r.album ? String(r.album) : '',
        genre: r.genre ? String(r.genre) : '',
        comment: r.comment ? String(r.comment) : '',
        label: r.label ? String(r.label) : '',
        composer: r.composer ? String(r.composer) : '',
        remixer: r.remixer ? String(r.remixer) : '',
        year: r.year !== null && r.year !== undefined && Number(r.year) > 0 ? Number(r.year) : null,
        rating: normalizedRating,
        playOrder:
          r.playOrder !== null && r.playOrder !== undefined && Number(r.playOrder) > 0
            ? Number(r.playOrder)
            : null,
        bitrate: r.bitrate ? Number(r.bitrate) : 0,
        fileBytes: r.fileBytes ? Number(r.fileBytes) : 0,
        dateAdded: r.dateAdded ? Number(r.dateAdded) : null,
        isBeatGridLocked: Boolean(Number(r.isBeatGridLocked ?? 0)),
        isAnalyzed: Boolean(Number(r.isAnalyzed ?? 0)),
        filename: r.filename ? String(r.filename) : fallbackFilename,
        bpmAnalyzed: Number(r.bpmAnalyzed ?? 0),
        length: Number(r.length ?? 0),
        path: pathStr,
        key: r.key !== null && r.key !== undefined ? Number(r.key) : null,
        quickCues: qc,
        full_path: pathStr,
        sample_rate: 44100.0,
      };
    });
  }

  playlists(): PlaylistRow[] {
    const colRows = this.queryAll(`PRAGMA table_info(Playlist)`);
    const cols = new Set(colRows.map((c) => String(c.name || '').toLowerCase()));
    const hasPersisted = cols.has('ispersisted');
    const hasExported = cols.has('isexplicitlyexported');

    const selectCols = [
      'id',
      'title',
      'parentListId',
      'nextListId',
      ...(hasPersisted ? ['isPersisted'] : []),
      ...(hasExported ? ['isExplicitlyExported'] : []),
    ].join(', ');

    const rows = this.queryAll(`SELECT ${selectCols} FROM Playlist`);
    const countRows = this.queryAll(`
      SELECT listId, COUNT(*) AS cnt FROM PlaylistEntity GROUP BY listId
    `);
    const counts = new Map<number, number>();
    for (const c of countRows) {
      counts.set(Number(c.listId), Number(c.cnt));
    }

    const persistedRows = rows.filter((r) => {
      if (hasPersisted && r.isPersisted !== null && r.isPersisted !== undefined) {
        return Number(r.isPersisted) !== 0;
      }
      return true;
    });

    const anyExplicitExported =
      hasExported && persistedRows.some((r) => Number(r.isExplicitlyExported ?? 0) !== 0);

    const parentById = new Map<number, number | null>();
    for (const r of persistedRows) {
      const id = Number(r.id);
      const pid = r.parentListId ? Number(r.parentListId) : null;
      parentById.set(id, pid);
    }

    const keepIds = new Set<number>();
    for (const r of persistedRows) {
      const id = Number(r.id);
      const cnt = counts.get(id) ?? 0;
      const exported = Number(r.isExplicitlyExported ?? 0) !== 0;
      if (!anyExplicitExported || exported || cnt > 0) {
        let cur: number | null = id;
        while (cur !== null && parentById.has(cur) && !keepIds.has(cur)) {
          keepIds.add(cur);
          cur = parentById.get(cur) ?? null;
        }
      }
    }

    const items: PlaylistRow[] = persistedRows
      .filter((r) => keepIds.has(Number(r.id)))
      .map((r) => ({
        id: Number(r.id),
        title: String(r.title || 'Untitled'),
        parent: r.parentListId ? Number(r.parentListId) : null,
        next: r.nextListId !== null && r.nextListId !== undefined ? Number(r.nextListId) : null,
        count: counts.get(Number(r.id)) ?? 0,
        depth: 0,
      }));

    const byParent = new Map<number | null, PlaylistRow[]>();
    for (const it of items) {
      const list = byParent.get(it.parent) || [];
      list.push(it);
      byParent.set(it.parent, list);
    }
    for (const [parentKey, group] of byParent.entries()) {
      if (group.length <= 1) continue;
      const byId = new Map(group.map((g) => [g.id, g]));
      const pointedTo = new Set(group.map((g) => g.next).filter((n): n is number => n !== null && n > 0));
      const head = group.find((g) => !pointedTo.has(g.id)) || group[0];
      const chain: PlaylistRow[] = [];
      const chainSeen = new Set<number>();
      let cur: number | null = head.id;
      while (cur !== null && cur !== 0 && byId.has(cur) && !chainSeen.has(cur)) {
        chainSeen.add(cur);
        const node: PlaylistRow = byId.get(cur)!;
        chain.push(node);
        cur = node.next ?? null;
      }
      for (const g of group) {
        if (!chainSeen.has(g.id)) chain.push(g);
      }
      byParent.set(parentKey, chain);
    }

    const ordered: PlaylistRow[] = [];
    const seen = new Set<number>();
    const walk = (parent: number | null, depth: number) => {
      for (const it of byParent.get(parent) || []) {
        if (seen.has(it.id)) continue;
        seen.add(it.id);
        it.depth = depth;
        ordered.push(it);
        walk(it.id, depth + 1);
      }
    };
    walk(null, 0);
    for (const it of items) {
      if (!seen.has(it.id)) {
        it.depth = 0;
        ordered.push(it);
      }
    }
    return ordered;
  }

  playlistTracks(listId: number): number[] {
    const rows = this.queryAll(
      `SELECT id, trackId, nextEntityId FROM PlaylistEntity WHERE listId=? ORDER BY id`,
      [listId]
    );
    const ids = rows.map((r) => Number(r.trackId));
    const byId = new Map<number, { id: number; trackId: number; nextEntityId: number }>();
    const targets = new Set<number>();
    for (const r of rows) {
      const row = {
        id: Number(r.id),
        trackId: Number(r.trackId),
        nextEntityId: Number(r.nextEntityId ?? 0),
      };
      byId.set(row.id, row);
      targets.add(row.nextEntityId);
    }
    const startRow = rows.find((r) => !targets.has(Number(r.id)));
    if (startRow) {
      const chain: number[] = [];
      const seen = new Set<number>();
      let cur = Number(startRow.id);
      while (byId.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        const entry = byId.get(cur)!;
        chain.push(entry.trackId);
        cur = entry.nextEntityId;
      }
      if (chain.length === rows.length) {
        return chain;
      }
    }
    return ids;
  }

  performanceData(trackId: number): PerformanceRow | null {
    const pdCols = this.tableColumns('PerformanceData');
    const hasOverview = pdCols.has('overviewwaveformdata');
    const hasLoops = pdCols.has('loops');
    const hasActiveLoops = pdCols.has('activeonloadloops');
    const cols = ['trackData', 'beatData', 'quickCues'];
    if (hasOverview) cols.push('overviewWaveFormData');
    if (hasLoops) cols.push('loops');
    if (hasActiveLoops) cols.push('activeOnLoadLoops');

    const r = this.queryOne(
      `SELECT ${cols.join(', ')} FROM PerformanceData WHERE trackId=?`,
      [trackId]
    );
    if (!r) return null;
    return {
      trackData: r.trackData instanceof Uint8Array ? r.trackData : null,
      beatData: r.beatData instanceof Uint8Array ? r.beatData : null,
      quickCues: r.quickCues instanceof Uint8Array ? r.quickCues : null,
      overviewWaveFormData:
        hasOverview && r.overviewWaveFormData instanceof Uint8Array
          ? r.overviewWaveFormData
          : null,
      loops: hasLoops && r.loops instanceof Uint8Array ? r.loops : null,
      activeOnLoadLoops:
        hasActiveLoops && r.activeOnLoadLoops !== null && r.activeOnLoadLoops !== undefined
          ? Number(r.activeOnLoadLoops)
          : 0,
    };
  }

  backup(reason?: string): string {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const baseName = this.dbPath.split(/[\\/]/).pop() || 'm.db';
    const filename = `${baseName}.bak-${stamp}`;
    const bytes = this.db.export();
    let trackCount: number | undefined;
    let playlistCount: number | undefined;
    try {
      const tr = this.queryOne(`SELECT COUNT(*) AS c FROM Track`);
      const pl = this.queryOne(`SELECT COUNT(*) AS c FROM Playlist`);
      trackCount = Number(tr?.c ?? 0);
      playlistCount = Number(pl?.c ?? 0);
    } catch {
      // minimal schema
    }
    this.backups.unshift({
      filename,
      timestamp: now.toLocaleTimeString(),
      bytes,
      reason: reason || 'Database edit snapshot',
      trackCount,
      playlistCount,
    });
    if (this.backups.length > 20) {
      this.backups.length = 20;
    }
    return filename;
  }

  async restoreBackupBytes(bytes: Uint8Array): Promise<void> {
    const SQL = await getSqlJs();
    const restoredDb = new SQL.Database(bytes);
    try {
      this.db.close();
    } catch {
      // ignore
    }
    this.db = restoredDb;
    this.dirty = true;
  }

  /**
   * Two-phase relinking of PlaylistEntity.nextEntityId inside an active transaction.
   * Prevents SQLite UNIQUE(listId, nextEntityId) constraint failures and broken chains.
   */
  private relinkPlaylistEntitiesInTx(listId: number, orderedEntityIds: number[]): void {
    if (!orderedEntityIds.length) return;
    const existing = this.queryAll(
      `SELECT id, nextEntityId FROM PlaylistEntity WHERE listId=?`,
      [listId]
    );
    const hasZeroTail = existing.some((r) => Number(r.nextEntityId ?? 0) === 0);
    const hasNegOneTail = existing.some((r) => Number(r.nextEntityId ?? 0) === -1);
    const tailSentinel = !hasZeroTail && hasNegOneTail ? -1 : 0;

    const maxIdRow = this.queryOne(`SELECT COALESCE(MAX(id), 0) AS mx FROM PlaylistEntity`);
    const maxNextRow = this.queryOne(
      `SELECT COALESCE(MAX(nextEntityId), 0) AS mx FROM PlaylistEntity`
    );
    let tempBase =
      Math.max(1000000, Number(maxIdRow?.mx ?? 0), Number(maxNextRow?.mx ?? 0)) + 2000;

    // Phase 1: park every entity in this playlist on a unique temporary nextEntityId
    for (let i = 0; i < orderedEntityIds.length; i++) {
      tempBase += 1;
      this.db.run(`UPDATE PlaylistEntity SET nextEntityId=? WHERE id=?`, [
        tempBase,
        orderedEntityIds[i],
      ]);
    }
    // Phase 2: link exact final chain ending with tailSentinel
    for (let i = 0; i < orderedEntityIds.length; i++) {
      const nxt = i + 1 < orderedEntityIds.length ? orderedEntityIds[i + 1] : tailSentinel;
      this.db.run(`UPDATE PlaylistEntity SET nextEntityId=? WHERE id=?`, [
        nxt,
        orderedEntityIds[i],
      ]);
    }
  }

  /**
   * Two-phase relinking of Playlist.nextListId for all siblings under a parentListId.
   * Prevents SQLite UNIQUE(parentListId, nextListId) constraint failures and broken chains.
   */
  private relinkPlaylistSiblingsInTx(
    parentListId: number | null,
    orderedListIds: number[]
  ): void {
    if (!orderedListIds.length) return;
    const siblings = this.queryAll(
      parentListId === null
        ? `SELECT id, nextListId FROM Playlist WHERE parentListId IS NULL`
        : `SELECT id, nextListId FROM Playlist WHERE parentListId=?`,
      parentListId === null ? [] : [parentListId]
    );
    const hasZeroTail = siblings.some((r) => Number(r.nextListId ?? 0) === 0);
    const hasNegOneTail = siblings.some((r) => Number(r.nextListId ?? 0) === -1);
    const tailSentinel = !hasZeroTail && hasNegOneTail ? -1 : 0;

    const maxIdRow = this.queryOne(`SELECT COALESCE(MAX(id), 0) AS mx FROM Playlist`);
    const maxNextRow = this.queryOne(`SELECT COALESCE(MAX(nextListId), 0) AS mx FROM Playlist`);
    let tempBase =
      Math.max(1000000, Number(maxIdRow?.mx ?? 0), Number(maxNextRow?.mx ?? 0)) + 2000;

    for (let i = 0; i < orderedListIds.length; i++) {
      tempBase += 1;
      this.db.run(`UPDATE Playlist SET nextListId=? WHERE id=?`, [
        tempBase,
        orderedListIds[i],
      ]);
    }
    for (let i = 0; i < orderedListIds.length; i++) {
      const nxt = i + 1 < orderedListIds.length ? orderedListIds[i + 1] : tailSentinel;
      this.db.run(`UPDATE Playlist SET nextListId=? WHERE id=?`, [nxt, orderedListIds[i]]);
    }
  }

  private estimateTrackSamples(trackId: number): number {
    try {
      const row = this.queryOne(`SELECT length FROM Track WHERE id=?`, [trackId]);
      const sec = Number(row?.length ?? 0);
      if (Number.isFinite(sec) && sec > 0) return Math.round(sec * 44100);
    } catch {
      // ignore
    }
    return 0;
  }

  private markTrackPerformanceChanged(trackId: number, nowSec: number): void {
    try {
      const tCols = this.tableColumns('Track');
      const sets: string[] = [];
      const params: (number | null)[] = [];
      const editCol = tCols.get('lastedittime');
      if (editCol) {
        sets.push(`${editCol}=?`);
        params.push(nowSec);
      }
      const perfCol = tCols.get('isperfomancedataofpackedtrackchanged');
      if (perfCol) {
        sets.push(`${perfCol}=1`);
      }
      if (sets.length > 0) {
        params.push(trackId);
        this.db.run(`UPDATE Track SET ${sets.join(', ')} WHERE id=?`, params);
      }
    } catch {
      // ignore optional columns
    }
  }

  /**
   * Run comprehensive SQLite + Engine DJ logical & binary integrity diagnostics.
   */
  diagnoseDatabase(): {
    ok: boolean;
    sqliteIntegrity: string[];
    brokenPlaylistChains: number;
    brokenEntityChains: number;
    orphanedEntities: number;
    orphanedPerformanceRows: number;
    zeroByteBlobs: number;
    legacyBigEndianLoops: number;
    issues: string[];
  } {
    const issues: string[] = [];
    const sqliteIntegrity: string[] = [];
    try {
      const rows = this.queryAll(`PRAGMA integrity_check`);
      for (const r of rows) {
        const msg = String(Object.values(r)[0] ?? '');
        if (msg) sqliteIntegrity.push(msg);
      }
      if (!(sqliteIntegrity.length === 1 && sqliteIntegrity[0].toLowerCase() === 'ok')) {
        issues.push(`SQLite integrity_check reported: ${sqliteIntegrity.slice(0, 5).join('; ')}`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      sqliteIntegrity.push(msg);
      issues.push(`SQLite integrity_check failed: ${msg}`);
    }

    // Check orphaned PlaylistEntity rows (missing Track or missing Playlist)
    let orphanedEntities = 0;
    try {
      const r = this.queryOne(`
        SELECT COUNT(*) AS c FROM PlaylistEntity pe
        WHERE pe.trackId NOT IN (SELECT id FROM Track)
           OR pe.listId NOT IN (SELECT id FROM Playlist)
      `);
      orphanedEntities = Number(r?.c ?? 0);
      if (orphanedEntities > 0) {
        issues.push(`${orphanedEntities} orphaned PlaylistEntity row(s) referencing missing tracks or playlists.`);
      }
    } catch {
      // minimal schema
    }

    // Check orphaned PerformanceData rows
    let orphanedPerformanceRows = 0;
    try {
      const r = this.queryOne(`
        SELECT COUNT(*) AS c FROM PerformanceData pd
        WHERE pd.trackId NOT IN (SELECT id FROM Track)
      `);
      orphanedPerformanceRows = Number(r?.c ?? 0);
      if (orphanedPerformanceRows > 0) {
        issues.push(`${orphanedPerformanceRows} orphaned PerformanceData row(s) referencing deleted tracks.`);
      }
    } catch {
      // minimal schema
    }

    // Check Playlist sibling linked lists for broken/dangling/duplicate nextListId pointers
    let brokenPlaylistChains = 0;
    try {
      const allPl = this.queryAll(`SELECT id, parentListId, nextListId FROM Playlist`).map((r) => ({
        id: Number(r.id),
        parentListId: r.parentListId === null || r.parentListId === undefined ? null : Number(r.parentListId),
        nextListId: r.nextListId === null || r.nextListId === undefined ? 0 : Number(r.nextListId),
      }));
      const byParent = new Map<string, typeof allPl>();
      for (const p of allPl) {
        const key = p.parentListId === null ? 'null' : String(p.parentListId);
        const list = byParent.get(key) || [];
        list.push(p);
        byParent.set(key, list);
      }
      for (const group of byParent.values()) {
        const idSet = new Set(group.map((g) => g.id));
        const nextCounts = new Map<number, number>();
        let tails = 0;
        let broken = false;
        for (const g of group) {
          nextCounts.set(g.nextListId, (nextCounts.get(g.nextListId) || 0) + 1);
          if (g.nextListId === 0 || g.nextListId === -1) {
            tails += 1;
          } else if (!idSet.has(g.nextListId)) {
            broken = true;
          }
        }
        if (tails !== 1) broken = true;
        for (const cnt of nextCounts.values()) {
          if (cnt > 1) broken = true;
        }
        if (!broken && group.length > 1) {
          const targets = new Set(group.map((g) => g.nextListId));
          const heads = group.filter((g) => !targets.has(g.id));
          if (heads.length !== 1) broken = true;
        }
        if (broken) brokenPlaylistChains += 1;
      }
      if (brokenPlaylistChains > 0) {
        issues.push(`${brokenPlaylistChains} Playlist folder group(s) have broken nextListId links.`);
      }
    } catch {
      // ignore
    }

    // Check PlaylistEntity linked lists per playlist
    let brokenEntityChains = 0;
    try {
      const allPe = this.queryAll(`SELECT id, listId, nextEntityId FROM PlaylistEntity`).map((r) => ({
        id: Number(r.id),
        listId: Number(r.listId),
        nextEntityId: r.nextEntityId === null || r.nextEntityId === undefined ? 0 : Number(r.nextEntityId),
      }));
      const byList = new Map<number, typeof allPe>();
      for (const pe of allPe) {
        const list = byList.get(pe.listId) || [];
        list.push(pe);
        byList.set(pe.listId, list);
      }
      for (const group of byList.values()) {
        const idSet = new Set(group.map((g) => g.id));
        const nextCounts = new Map<number, number>();
        let tails = 0;
        let broken = false;
        for (const g of group) {
          nextCounts.set(g.nextEntityId, (nextCounts.get(g.nextEntityId) || 0) + 1);
          if (g.nextEntityId === 0 || g.nextEntityId === -1) {
            tails += 1;
          } else if (!idSet.has(g.nextEntityId)) {
            broken = true;
          }
        }
        if (tails !== 1) broken = true;
        for (const cnt of nextCounts.values()) {
          if (cnt > 1) broken = true;
        }
        if (!broken && group.length > 1) {
          const targets = new Set(group.map((g) => g.nextEntityId));
          const heads = group.filter((g) => !targets.has(g.id));
          if (heads.length !== 1) broken = true;
        }
        if (broken) brokenEntityChains += 1;
      }
      if (brokenEntityChains > 0) {
        issues.push(`${brokenEntityChains} playlist(s) have broken track order links (PlaylistEntity.nextEntityId).`);
      }
    } catch {
      // ignore
    }

    // Check PerformanceData blobs (0-byte blobs and legacy big-endian loops blobs)
    let zeroByteBlobs = 0;
    let legacyBigEndianLoops = 0;
    try {
      const pdCols = this.tableColumns('PerformanceData');
      const cols = ['trackId'];
      if (pdCols.has('beatdata')) cols.push('beatData');
      if (pdCols.has('loops')) cols.push('loops');
      if (pdCols.has('quickcues')) cols.push('quickCues');
      if (pdCols.has('overviewwaveformdata')) cols.push('overviewWaveFormData');
      const rows = this.queryAll(`SELECT ${cols.join(', ')} FROM PerformanceData`);
      for (const r of rows) {
        for (const k of ['beatData', 'loops', 'quickCues', 'overviewWaveFormData']) {
          const v = r[k];
          if (v instanceof Uint8Array && v.length === 0) {
            zeroByteBlobs += 1;
          }
        }
        if (r.loops instanceof Uint8Array && r.loops.length >= 8 && isLegacyBigEndianLoopsBlob(r.loops)) {
          legacyBigEndianLoops += 1;
        }
      }
      if (zeroByteBlobs > 0) {
        issues.push(`${zeroByteBlobs} empty 0-byte PerformanceData blob(s) (should be NULL for Engine DJ).`);
      }
      if (legacyBigEndianLoops > 0) {
        issues.push(`${legacyBigEndianLoops} track(s) have legacy big-endian loops blobs incompatible with Engine DJ's little-endian loop reader.`);
      }
    } catch {
      // ignore
    }

    return {
      ok: issues.length === 0,
      sqliteIntegrity,
      brokenPlaylistChains,
      brokenEntityChains,
      orphanedEntities,
      orphanedPerformanceRows,
      zeroByteBlobs,
      legacyBigEndianLoops,
      issues,
    };
  }

  /**
   * Repairs Engine DJ logical & binary issues (broken Playlist/PlaylistEntity chains,
   * orphaned rows, 0-byte blobs, and legacy big-endian loops blobs) in one atomic transaction.
   */
  repairDatabase(): {
    repaired: boolean;
    backup: string | null;
    summary: string[];
    after: ReturnType<EngineLibrary['diagnoseDatabase']>;
  } {
    const before = this.diagnoseDatabase();
    const summary: string[] = [];
    const bak = this.backup('Pre-repair snapshot');

    this.db.run('BEGIN');
    try {
      // 1. Remove orphaned PlaylistEntity rows
      try {
        const r = this.queryOne(`
          SELECT COUNT(*) AS c FROM PlaylistEntity pe
          WHERE pe.trackId NOT IN (SELECT id FROM Track)
             OR pe.listId NOT IN (SELECT id FROM Playlist)
        `);
        const cnt = Number(r?.c ?? 0);
        if (cnt > 0) {
          this.db.run(`
            DELETE FROM PlaylistEntity
            WHERE trackId NOT IN (SELECT id FROM Track)
               OR listId NOT IN (SELECT id FROM Playlist)
          `);
          summary.push(`Removed ${cnt} orphaned PlaylistEntity row(s).`);
        }
      } catch {
        // ignore
      }

      // 2. Remove orphaned PerformanceData rows
      try {
        const r = this.queryOne(`
          SELECT COUNT(*) AS c FROM PerformanceData pd
          WHERE pd.trackId NOT IN (SELECT id FROM Track)
        `);
        const cnt = Number(r?.c ?? 0);
        if (cnt > 0) {
          this.db.run(`DELETE FROM PerformanceData WHERE trackId NOT IN (SELECT id FROM Track)`);
          summary.push(`Removed ${cnt} orphaned PerformanceData row(s).`);
        }
      } catch {
        // ignore
      }

      // 3. Rebuild all Playlist sibling chains cleanly
      try {
        const allPl = this.queryAll(`SELECT id, parentListId, nextListId FROM Playlist ORDER BY id`).map((r) => ({
          id: Number(r.id),
          parentListId: r.parentListId === null || r.parentListId === undefined ? null : Number(r.parentListId),
          nextListId: r.nextListId === null || r.nextListId === undefined ? 0 : Number(r.nextListId),
        }));
        const byParent = new Map<number | null, typeof allPl>();
        for (const p of allPl) {
          const list = byParent.get(p.parentListId) || [];
          list.push(p);
          byParent.set(p.parentListId, list);
        }
        let fixedGroups = 0;
        for (const [parentVal, group] of byParent.entries()) {
          const idSet = new Set(group.map((g) => g.id));
          const byId = new Map(group.map((g) => [g.id, g]));
          const targets = new Set(group.map((g) => g.nextListId).filter((n) => idSet.has(n)));
          const heads = group.filter((g) => !targets.has(g.id));
          const order: number[] = [];
          const seen = new Set<number>();
          for (const h of heads.length ? heads : [group[0]]) {
            let cur = h.id;
            while (byId.has(cur) && !seen.has(cur)) {
              seen.add(cur);
              order.push(cur);
              cur = byId.get(cur)!.nextListId;
            }
          }
          for (const g of group) {
            if (!seen.has(g.id)) {
              seen.add(g.id);
              order.push(g.id);
            }
          }
          let needsFix = false;
          for (let i = 0; i < order.length; i++) {
            const expected = i + 1 < order.length ? order[i + 1] : 0;
            const curNext = byId.get(order[i])!.nextListId;
            if (curNext !== expected && !(i === order.length - 1 && (curNext === 0 || curNext === -1))) {
              needsFix = true;
              break;
            }
          }
          if (needsFix) {
            this.relinkPlaylistSiblingsInTx(parentVal, order);
            fixedGroups += 1;
          }
        }
        if (fixedGroups > 0) {
          summary.push(`Rebuilt nextListId links for ${fixedGroups} playlist group(s).`);
        }
      } catch {
        // ignore
      }

      // 4. Rebuild all PlaylistEntity chains cleanly
      try {
        const listRows = this.queryAll(`SELECT DISTINCT listId FROM PlaylistEntity`);
        let fixedLists = 0;
        for (const lr of listRows) {
          const lid = Number(lr.listId);
          const rows = this.queryAll(
            `SELECT id, nextEntityId FROM PlaylistEntity WHERE listId=? ORDER BY id`,
            [lid]
          ).map((r) => ({
            id: Number(r.id),
            nextEntityId: r.nextEntityId === null || r.nextEntityId === undefined ? 0 : Number(r.nextEntityId),
          }));
          if (!rows.length) continue;
          const idSet = new Set(rows.map((r) => r.id));
          const byId = new Map(rows.map((r) => [r.id, r]));
          const targets = new Set(rows.map((r) => r.nextEntityId).filter((n) => idSet.has(n)));
          const heads = rows.filter((r) => !targets.has(r.id));
          const order: number[] = [];
          const seen = new Set<number>();
          for (const h of heads.length ? heads : [rows[0]]) {
            let cur = h.id;
            while (byId.has(cur) && !seen.has(cur)) {
              seen.add(cur);
              order.push(cur);
              cur = byId.get(cur)!.nextEntityId;
            }
          }
          for (const r of rows) {
            if (!seen.has(r.id)) {
              seen.add(r.id);
              order.push(r.id);
            }
          }
          let needsFix = false;
          for (let i = 0; i < order.length; i++) {
            const expected = i + 1 < order.length ? order[i + 1] : 0;
            const curNext = byId.get(order[i])!.nextEntityId;
            if (curNext !== expected && !(i === order.length - 1 && (curNext === 0 || curNext === -1))) {
              needsFix = true;
              break;
            }
          }
          if (needsFix) {
            this.relinkPlaylistEntitiesInTx(lid, order);
            fixedLists += 1;
          }
        }
        if (fixedLists > 0) {
          summary.push(`Rebuilt track order links (nextEntityId) for ${fixedLists} playlist(s).`);
        }
      } catch {
        // ignore
      }

      // 5. Fix 0-byte PerformanceData blobs & migrate legacy big-endian loops blobs to Engine DJ LE
      try {
        const pdCols = this.tableColumns('PerformanceData');
        const cols = ['trackId'];
        if (pdCols.has('beatdata')) cols.push('beatData');
        if (pdCols.has('loops')) cols.push('loops');
        if (pdCols.has('quickcues')) cols.push('quickCues');
        if (pdCols.has('overviewwaveformdata')) cols.push('overviewWaveFormData');
        if (pdCols.has('activeonloadloops')) cols.push('activeOnLoadLoops');
        const rows = this.queryAll(`SELECT ${cols.join(', ')} FROM PerformanceData`);
        let fixedZero = 0;
        let fixedLoops = 0;
        for (const r of rows) {
          const tid = Number(r.trackId);
          const sets: string[] = [];
          const params: (Uint8Array | number | null)[] = [];
          for (const col of ['beatData', 'quickCues', 'overviewWaveFormData']) {
            const v = r[col];
            if (v instanceof Uint8Array && v.length === 0) {
              sets.push(`${col}=?`);
              params.push(null);
              fixedZero += 1;
            }
          }
          const loopsVal = r.loops;
          if (loopsVal instanceof Uint8Array && loopsVal.length === 0) {
            sets.push(`loops=?`);
            params.push(null);
            fixedZero += 1;
          } else if (loopsVal instanceof Uint8Array && isLegacyBigEndianLoopsBlob(loopsVal)) {
            const mask = Number(r.activeOnLoadLoops ?? 0);
            const decoded = decodeLoops(loopsVal, mask);
            const reencoded = encodeLoops(decoded);
            sets.push(`loops=?`);
            params.push(reencoded.blob);
            if (pdCols.has('activeonloadloops')) {
              sets.push(`activeOnLoadLoops=?`);
              params.push(reencoded.activeOnLoadMask);
            }
            fixedLoops += 1;
          }
          if (sets.length > 0) {
            params.push(tid);
            this.db.run(`UPDATE PerformanceData SET ${sets.join(', ')} WHERE trackId=?`, params);
          }
        }
        if (fixedZero > 0) {
          summary.push(`Normalized ${fixedZero} empty 0-byte PerformanceData blob(s) to NULL.`);
        }
        if (fixedLoops > 0) {
          summary.push(`Converted ${fixedLoops} legacy big-endian loops blob(s) to Engine DJ little-endian format.`);
        }
      } catch {
        // ignore
      }

      this.db.run('COMMIT');
      if (summary.length > 0) {
        this.dirty = true;
      }
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }

    const after = this.diagnoseDatabase();
    return {
      repaired: summary.length > 0 || (before.ok && after.ok),
      backup: summary.length > 0 ? bak : null,
      summary,
      after,
    };
  }

  validateBeforeExport(): { ok: boolean; error?: string } {
    try {
      const checkRows = this.queryAll(`PRAGMA quick_check`);
      const msgs = checkRows.map((r) => String(Object.values(r)[0] ?? ''));
      if (!(msgs.length === 1 && msgs[0].toLowerCase() === 'ok')) {
        return {
          ok: false,
          error: `Database integrity check failed (${msgs.slice(0, 3).join('; ')}). Refusing to overwrite m.db.`,
        };
      }
    } catch (e) {
      return {
        ok: false,
        error: `SQLite validation failed: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
    return { ok: true };
  }

  exportBytes(): Uint8Array {
    const bytes = this.db.export();
    if (bytes.length < 100) {
      throw new Error('Exported SQLite database is unexpectedly small; refusing to write.');
    }
    // Verify 16-byte SQLite header magic ("SQLite format 3\0")
    const magic = 'SQLite format 3\0';
    for (let i = 0; i < magic.length; i++) {
      if (bytes[i] !== magic.charCodeAt(i)) {
        throw new Error('Exported database is missing a valid SQLite header; refusing to write.');
      }
    }
    return bytes;
  }

  async saveToDisk(backupFilename?: string | null): Promise<{
    saved: boolean;
    mode: 'desktop' | 'browser-handle' | 'memory';
    backupPath?: string;
    walWarning?: string;
    error?: string;
  }> {
    const check = this.validateBeforeExport();
    if (!check.ok) {
      return {
        saved: false,
        mode: this.desktopDbPath ? 'desktop' : this.fileHandle ? 'browser-handle' : 'memory',
        error: check.error,
      };
    }

    let bytes: Uint8Array;
    try {
      bytes = this.exportBytes();
    } catch (e) {
      return {
        saved: false,
        mode: this.desktopDbPath ? 'desktop' : this.fileHandle ? 'browser-handle' : 'memory',
        error: e instanceof Error ? e.message : String(e),
      };
    }

    const bakEntry = backupFilename
      ? this.backups.find((b) => b.filename === backupFilename)
      : undefined;

    if (this.desktopDbPath && window.electronAPI) {
      try {
        const res = await writeDesktopDb(
          this.desktopDbPath,
          bytes,
          bakEntry?.filename,
          bakEntry?.bytes
        );
        if (res.ok) {
          this.dirty = false;
          return { saved: true, mode: 'desktop', backupPath: res.backupPath };
        }
        return {
          saved: false,
          mode: 'desktop',
          error: (res as { error?: string }).error || 'Failed to write Engine DJ m.db on disk.',
        };
      } catch (e) {
        return {
          saved: false,
          mode: 'desktop',
          error: e instanceof Error ? e.message : String(e),
        };
      }
    }

    if (this.fileHandle) {
      try {
        const fh = this.fileHandle as FileHandleWithPerm;
        if (fh.queryPermission) {
          const perm = await fh.queryPermission({ mode: 'readwrite' });
          if (perm !== 'granted' && fh.requestPermission) {
            const nextPerm = await fh.requestPermission({ mode: 'readwrite' });
            if (nextPerm !== 'granted') {
              return {
                saved: false,
                mode: 'browser-handle',
                error: 'Write permission to m.db was denied by the browser.',
              };
            }
          }
        }
        let clearedWalSidecars = false;
        if (this.dbDirHandle) {
          const dirHandle = this.dbDirHandle as DirHandleWithPerm & {
            removeEntry?: (name: string) => Promise<void>;
          };
          if (bakEntry) {
            try {
              const bakHandle = await dirHandle.getFileHandle(bakEntry.filename, {
                create: true,
              });
              const bakWritable = await bakHandle.createWritable();
              await bakWritable.write(new Blob([new Uint8Array(bakEntry.bytes)]));
              await bakWritable.close();
            } catch {
              // Backup inside Database2 is optional if write permission was only for m.db
            }
          }
          if (dirHandle.removeEntry) {
            for (const sidecar of ['m.db-wal', 'm.db-shm', 'm.db-journal']) {
              try {
                await dirHandle.removeEntry(sidecar);
              } catch {
                // ignore if absent
              }
            }
            clearedWalSidecars = true;
          }
        }
        const writable = await fh.createWritable();
        await writable.write(new Blob([new Uint8Array(bytes)]));
        await writable.close();
        this.dirty = false;
        return {
          saved: true,
          mode: 'browser-handle',
          walWarning: clearedWalSidecars
            ? undefined
            : 'Saved m.db directly. Make sure Engine DJ is closed and delete any leftover m.db-wal / m.db-shm files in Database2/ (or use "Choose Engine Library folder..." so Rollin Cue Generator clears them automatically).',
        };
      } catch (e) {
        return {
          saved: false,
          mode: 'browser-handle',
          error: e instanceof Error ? e.message : String(e),
        };
      }
    }

    return { saved: false, mode: 'memory' };
  }

  playlistDuplicates(listIds?: number[] | null): Map<number, [number, number][]> {
    const rows = this.queryAll(`
      SELECT listId, trackId, COUNT(*) AS c FROM PlaylistEntity
      GROUP BY listId, trackId HAVING c > 1
    `);
    const allowed = listIds ? new Set(listIds) : null;
    const out = new Map<number, [number, number][]>();
    for (const r of rows) {
      const lid = Number(r.listId);
      if (allowed && !allowed.has(lid)) continue;
      const list = out.get(lid) || [];
      list.push([Number(r.trackId), Number(r.c) - 1]);
      out.set(lid, list);
    }
    return out;
  }

  removePlaylistDuplicates(listIds?: number[] | null): {
    removed: number;
    playlists: number;
    backup: string | null;
  } {
    const dups = this.playlistDuplicates(listIds);
    if (dups.size === 0) {
      return { removed: 0, playlists: 0, backup: null };
    }
    const bak = this.backup();
    let removed = 0;
    this.db.run('BEGIN');
    try {
      for (const lid of dups.keys()) {
        const rows = this.queryAll(
          `SELECT id, trackId, nextEntityId FROM PlaylistEntity WHERE listId=? ORDER BY id`,
          [lid]
        ).map((r) => ({
          id: Number(r.id),
          trackId: Number(r.trackId),
          nextEntityId: Number(r.nextEntityId ?? 0),
        }));
        if (!rows.length) continue;

        const keepRow = new Map<number, (typeof rows)[0]>();
        for (const r of rows) {
          if (!keepRow.has(r.trackId)) {
            keepRow.set(r.trackId, r);
          }
        }
        const gone = new Set(
          rows.filter((r) => r.id !== keepRow.get(r.trackId)!.id).map((r) => r.id)
        );
        if (gone.size === 0) continue;

        const byId = new Map(rows.map((r) => [r.id, r]));
        const order: typeof rows = [];
        const seen = new Set<number>();
        let cur = rows[0].id;
        while (byId.has(cur) && !seen.has(cur)) {
          seen.add(cur);
          const item = byId.get(cur)!;
          order.push(item);
          cur = item.nextEntityId;
        }
        for (const r of rows) {
          if (!seen.has(r.id)) order.push(r);
        }
        const left = order.filter((r) => !gone.has(r.id));
        // Delete duplicates FIRST (allowing any Engine DJ AFTER DELETE triggers to fire),
        // then two-phase relink the exact surviving order cleanly.
        for (const eid of gone) {
          this.db.run(`DELETE FROM PlaylistEntity WHERE id=?`, [eid]);
        }
        this.relinkPlaylistEntitiesInTx(
          lid,
          left.map((r) => r.id)
        );
        removed += gone.size;
      }
      this.db.run('COMMIT');
      this.dirty = true;
      return { removed, playlists: dups.size, backup: bak };
    } catch (e) {
      this.db.run('ROLLBACK');
      throw e;
    }
  }

  private deleteTracksInTx(uniqueIds: number[]): number {
    if (!uniqueIds.length) return 0;
    const doomedSet = new Set(uniqueIds);

    // 1. Capture affected playlists and their surviving entity order BEFORE deletion
    const affectedListIds = new Set<number>();
    for (let start = 0; start < uniqueIds.length; start += 500) {
      const chunk = uniqueIds.slice(start, start + 500);
      const q = chunk.map(() => '?').join(',');
      try {
        const listRows = this.queryAll(
          `SELECT DISTINCT listId FROM PlaylistEntity WHERE trackId IN (${q})`,
          chunk
        );
        for (const r of listRows) {
          const lid = Number(r.listId);
          if (Number.isFinite(lid) && lid > 0) affectedListIds.add(lid);
        }
      } catch {
        // PlaylistEntity table may not exist in minimal DBs
      }
    }

    const survivingOrderByList = new Map<number, number[]>();
    for (const lid of affectedListIds) {
      try {
        const chain = this.playlistEntityChain(lid);
        survivingOrderByList.set(
          lid,
          chain.filter((e) => !doomedSet.has(e.trackId)).map((e) => e.id)
        );
      } catch {
        // Ignore if minimal schema lacks PlaylistEntity
      }
    }

    // 2. Gather potentially orphaned AlbumArt IDs (if Track.albumArtId exists)
    const trackCols = this.tableColumns('Track');
    const albumArtCol = trackCols.get('albumartid');
    const candidateArtIds = new Set<number>();
    if (albumArtCol) {
      for (let start = 0; start < uniqueIds.length; start += 500) {
        const chunk = uniqueIds.slice(start, start + 500);
        const q = chunk.map(() => '?').join(',');
        try {
          const artRows = this.queryAll(
            `SELECT DISTINCT ${albumArtCol} AS artId FROM Track WHERE id IN (${q}) AND ${albumArtCol} IS NOT NULL`,
            chunk
          );
          for (const r of artRows) {
            const aid = Number(r.artId);
            if (Number.isFinite(aid) && aid > 0) candidateArtIds.add(aid);
          }
        } catch {
          // ignore
        }
      }
    }

    // 3. Remove track references across all Engine DJ tables & Track itself
    let removedCount = 0;
    for (let start = 0; start < uniqueIds.length; start += 500) {
      const chunk = uniqueIds.slice(start, start + 500);
      const q = chunk.map(() => '?').join(',');
      try {
        const existing = this.queryOne(`SELECT COUNT(*) AS c FROM Track WHERE id IN (${q})`, chunk);
        removedCount += Number(existing?.c ?? 0);
      } catch {
        removedCount += chunk.length;
      }

      for (const tbl of ['PlaylistEntity', 'PreparelistEntity', 'HistorylistEntity']) {
        try {
          this.db.run(`DELETE FROM ${tbl} WHERE trackId IN (${q})`, chunk);
        } catch {
          // Optional table in minimal/older DBs
        }
      }
      try {
        this.db.run(`DELETE FROM PerformanceData WHERE trackId IN (${q})`, chunk);
      } catch {
        // Optional
      }
      this.db.run(`DELETE FROM Track WHERE id IN (${q})`, chunk);
    }

    // 3b. Two-phase relink every affected playlist AFTER deletion so Engine DJ triggers & UNIQUE constraints stay 100% valid
    for (const [lid, survivorIds] of survivingOrderByList.entries()) {
      if (survivorIds.length > 0) {
        this.relinkPlaylistEntitiesInTx(lid, survivorIds);
      }
    }

    // 4. Clean up orphaned AlbumArt entries no longer used by any Track
    if (albumArtCol && candidateArtIds.size > 0) {
      const artList = Array.from(candidateArtIds);
      for (let start = 0; start < artList.length; start += 500) {
        const chunk = artList.slice(start, start + 500);
        const q = chunk.map(() => '?').join(',');
        try {
          this.db.run(
            `DELETE FROM AlbumArt WHERE id IN (${q}) AND id NOT IN (SELECT DISTINCT ${albumArtCol} FROM Track WHERE ${albumArtCol} IS NOT NULL)`,
            chunk
          );
        } catch {
          // AlbumArt table optional
        }
      }
    }

    return removedCount;
  }

  deleteTracks(
    trackIds: number[],
    opts?: { skipBackup?: boolean }
  ): { deleted: number; backup: string | null } {
    const ids = Array.from(
      new Set(
        trackIds
          .map((i) => Math.trunc(i))
          .filter((i) => Number.isFinite(i) && i > 0)
      )
    );
    if (!ids.length) return { deleted: 0, backup: null };
    const bak = opts?.skipBackup ? null : this.backup();
    this.db.run('BEGIN');
    try {
      const deleted = this.deleteTracksInTx(ids);
      this.db.run('COMMIT');
      this.dirty = true;
      return { deleted, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  playlistTrackIdsRecursive(listIds: number[]): number[] {
    const wanted = listIds.map((i) => Math.trunc(i)).filter((i) => Number.isFinite(i));
    if (!wanted.length) return [];
    const rows = this.queryAll(`SELECT id, parentListId FROM Playlist`).map((r) => ({
      id: Number(r.id),
      parentListId:
        r.parentListId !== null && r.parentListId !== undefined
          ? Number(r.parentListId)
          : null,
    }));
    const kids = new Map<number | null, number[]>();
    for (const r of rows) {
      const arr = kids.get(r.parentListId) || [];
      arr.push(r.id);
      kids.set(r.parentListId, arr);
    }
    const doomed = new Set<number>();
    const stack = [...wanted];
    while (stack.length) {
      const lid = stack.pop()!;
      if (doomed.has(lid)) continue;
      doomed.add(lid);
      for (const k of kids.get(lid) || []) stack.push(k);
    }
    const listArr = Array.from(doomed);
    const trackIds = new Set<number>();
    for (let start = 0; start < listArr.length; start += 500) {
      const chunk = listArr.slice(start, start + 500);
      const q = chunk.map(() => '?').join(',');
      try {
        const res = this.queryAll(
          `SELECT DISTINCT trackId FROM PlaylistEntity WHERE listId IN (${q})`,
          chunk
        );
        for (const r of res) {
          const tid = Number(r.trackId);
          if (Number.isFinite(tid) && tid > 0) trackIds.add(tid);
        }
      } catch {
        // ignore
      }
    }
    return Array.from(trackIds);
  }

  findTracksInFolder(folderPath: string): TrackRow[] {
    const cleanTarget = normalizeFsPath(folderPath).toLowerCase();
    if (!cleanTarget) return [];
    const dbDir = this.dbPath ? parentFsDir(this.dbPath) : '';
    const libRoot = this.libraryRoot ? normalizeFsPath(this.libraryRoot) : '';

    const all = this.tracks();
    return all.filter((t) => {
      const raw = normalizeFsPath(t.path || '');
      if (!raw) return false;
      const candidates = new Set<string>([raw.toLowerCase()]);
      if (libRoot) {
        candidates.add(joinAndResolveFsPath(libRoot, raw).toLowerCase());
      }
      if (dbDir) {
        candidates.add(joinAndResolveFsPath(dbDir, raw).toLowerCase());
      }
      for (const c of candidates) {
        if (c === cleanTarget || c.startsWith(`${cleanTarget}/`)) {
          return true;
        }
      }
      return false;
    });
  }

  deleteTracksByFolderPath(folderPath: string): {
    deleted: number;
    deletedTracks: TrackRow[];
    backup: string | null;
  } {
    const matches = this.findTracksInFolder(folderPath);
    if (!matches.length) {
      return { deleted: 0, deletedTracks: [], backup: null };
    }
    const { deleted, backup } = this.deleteTracks(matches.map((m) => m.id));
    return { deleted, deletedTracks: matches, backup };
  }

  deletePlaylists(
    listIds: number[],
    opts?: { removeTracksFromDb?: boolean }
  ): {
    deleted: number;
    tracksDeleted: number;
    removedTrackIds: number[];
    backup: string | null;
  } {
    const wanted = listIds.map((i) => Math.trunc(i));
    if (!wanted.length) {
      return { deleted: 0, tracksDeleted: 0, removedTrackIds: [], backup: null };
    }

    const rows = this.queryAll(`
      SELECT id, title, parentListId, nextListId FROM Playlist
    `).map((r) => ({
      id: Number(r.id),
      title: String(r.title ?? ''),
      parentListId: r.parentListId !== null && r.parentListId !== undefined ? Number(r.parentListId) : null,
      nextListId: r.nextListId !== null && r.nextListId !== undefined ? Number(r.nextListId) : 0,
    }));

    const kids = new Map<number | null, typeof rows>();
    for (const r of rows) {
      const list = kids.get(r.parentListId) || [];
      list.push(r);
      kids.set(r.parentListId, list);
    }

    const doomed = new Set<number>();
    const stack = [...wanted];
    while (stack.length) {
      const lid = stack.pop()!;
      if (doomed.has(lid)) continue;
      doomed.add(lid);
      for (const k of kids.get(lid) || []) {
        stack.push(k.id);
      }
    }

    const containedTrackIds = opts?.removeTracksFromDb
      ? this.playlistTrackIdsRecursive(Array.from(doomed))
      : [];

    // Identify affected parent groups so surviving sibling chains are cleanly two-phase relinked AFTER deletion
    const affectedParents = new Set<number | null>();
    for (const lid of doomed) {
      const row = rows.find((r) => r.id === lid);
      if (row && (row.parentListId === null || !doomed.has(row.parentListId))) {
        affectedParents.add(row.parentListId);
      }
    }

    const survivingSiblingsByParent = new Map<number | null, number[]>();
    for (const parentVal of affectedParents) {
      const siblings = kids.get(parentVal) || [];
      const byId = new Map(siblings.map((s) => [s.id, s]));
      const nextTargets = new Set(siblings.map((s) => s.nextListId));
      const head = siblings.find((s) => !nextTargets.has(s.id)) || siblings[0];
      const chain: number[] = [];
      const seen = new Set<number>();
      if (head) {
        let cur = head.id;
        while (byId.has(cur) && !seen.has(cur)) {
          seen.add(cur);
          if (!doomed.has(cur)) chain.push(cur);
          cur = byId.get(cur)!.nextListId;
        }
      }
      for (const s of siblings) {
        if (!seen.has(s.id) && !doomed.has(s.id)) chain.push(s.id);
      }
      survivingSiblingsByParent.set(parentVal, chain);
    }

    const bak = this.backup();
    this.db.run('BEGIN');
    try {
      for (const lid of doomed) {
        this.db.run(`DELETE FROM PlaylistEntity WHERE listId=?`, [lid]);
        this.db.run(`DELETE FROM Playlist WHERE id=?`, [lid]);
      }
      for (const [parentVal, survivingIds] of survivingSiblingsByParent.entries()) {
        if (survivingIds.length > 0) {
          this.relinkPlaylistSiblingsInTx(parentVal, survivingIds);
        }
      }
      let tracksDeleted = 0;
      if (opts?.removeTracksFromDb && containedTrackIds.length > 0) {
        tracksDeleted = this.deleteTracksInTx(containedTrackIds);
      }
      this.db.run('COMMIT');
      this.dirty = true;
      return {
        deleted: doomed.size,
        tracksDeleted,
        removedTrackIds: containedTrackIds,
        backup: bak,
      };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  writeQuickCues(
    updates: Map<number, Uint8Array>,
    progress?: (done: number, total: number) => void,
    shouldStop?: () => boolean
  ): number {
    if (updates.size === 0) return 0;
    const pdCols = this.tableColumns('PerformanceData');
    const nowSec = Math.floor(Date.now() / 1000);
    const total = updates.size;
    let done = 0;
    this.db.run('BEGIN');
    try {
      for (const [trackId, blob] of updates.entries()) {
        if (shouldStop && shouldStop()) break;
        const existingPd = this.queryOne(
          `SELECT trackId FROM PerformanceData WHERE trackId=?`,
          [trackId]
        );
        if (!existingPd && pdCols.size > 0) {
          const estSamples = this.estimateTrackSamples(trackId);
          const insertMap: [string, string | number | Uint8Array | null][] = [
            ['trackId', trackId],
          ];
          if (pdCols.has('trackdata')) {
            insertMap.push(['trackData', estSamples > 0 ? buildTrackData(44100, estSamples) : null]);
          }
          if (pdCols.has('beatdata')) {
            insertMap.push(['beatData', null]);
          }
          if (pdCols.has('quickcues')) {
            insertMap.push(['quickCues', blob]);
          }
          if (pdCols.has('overviewwaveformdata')) {
            insertMap.push(['overviewWaveFormData', null]);
          }
          if (pdCols.has('loops')) {
            insertMap.push(['loops', null]);
          }
          if (pdCols.has('activeonloadloops')) {
            insertMap.push(['activeOnLoadLoops', 0]);
          }
          this.db.run(
            `INSERT INTO PerformanceData (${insertMap.map(([k]) => k).join(',')}) VALUES (${insertMap.map(() => '?').join(',')})`,
            insertMap.map(([, v]) => v)
          );
        } else {
          this.db.run(`UPDATE PerformanceData SET quickCues=? WHERE trackId=?`, [
            blob,
            trackId,
          ]);
        }
        this.markTrackPerformanceChanged(trackId, nowSec);
        done += 1;
        if (progress) progress(done, total);
      }
      this.db.run('COMMIT');
      this.dirty = true;
      return done;
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  writeBeatGrids(
    updates: Map<number, { beatData: Uint8Array; bpm?: number }>
  ): number {
    if (updates.size === 0) return 0;
    const pdCols = this.tableColumns('PerformanceData');
    const tCols = this.tableColumns('Track');
    const nowSec = Math.floor(Date.now() / 1000);
    let done = 0;
    this.db.run('BEGIN');
    try {
      for (const [trackId, payload] of updates.entries()) {
        const existingPd = this.queryOne(
          `SELECT trackId FROM PerformanceData WHERE trackId=?`,
          [trackId]
        );
        if (!existingPd && pdCols.size > 0) {
          const estSamples = this.estimateTrackSamples(trackId);
          const insertMap: [string, string | number | Uint8Array | null][] = [
            ['trackId', trackId],
          ];
          if (pdCols.has('trackdata')) {
            insertMap.push(['trackData', estSamples > 0 ? buildTrackData(44100, estSamples) : null]);
          }
          if (pdCols.has('beatdata')) {
            insertMap.push(['beatData', payload.beatData]);
          }
          if (pdCols.has('quickcues')) {
            insertMap.push(['quickCues', encodeQuickCues(emptyCues(), -1.0, 0)]);
          }
          if (pdCols.has('overviewwaveformdata')) {
            insertMap.push(['overviewWaveFormData', null]);
          }
          if (pdCols.has('loops')) {
            insertMap.push(['loops', null]);
          }
          if (pdCols.has('activeonloadloops')) {
            insertMap.push(['activeOnLoadLoops', 0]);
          }
          this.db.run(
            `INSERT INTO PerformanceData (${insertMap.map(([k]) => k).join(',')}) VALUES (${insertMap.map(() => '?').join(',')})`,
            insertMap.map(([, v]) => v)
          );
        } else if (pdCols.has('beatdata')) {
          this.db.run(`UPDATE PerformanceData SET beatData=? WHERE trackId=?`, [
            payload.beatData,
            trackId,
          ]);
        }

        const tSets: string[] = [];
        const tParams: (number | null)[] = [];
        if (payload.bpm && payload.bpm > 30 && payload.bpm < 300) {
          const precise = Math.round(payload.bpm * 1000) / 1000;
          const bpmAnCol = tCols.get('bpmanalyzed');
          const bpmCol = tCols.get('bpm');
          if (bpmAnCol) {
            tSets.push(`${bpmAnCol}=?`);
            tParams.push(precise);
          }
          if (bpmCol) {
            tSets.push(`${bpmCol}=?`);
            tParams.push(Math.round(precise));
          }
        }
        const isAnaCol = tCols.get('isanalyzed');
        if (isAnaCol) {
          tSets.push(`${isAnaCol}=1`);
        }
        const editCol = tCols.get('lastedittime');
        if (editCol) {
          tSets.push(`${editCol}=?`);
          tParams.push(nowSec);
        }
        const perfFlagCol = tCols.get('isperfomancedataofpackedtrackchanged');
        if (perfFlagCol) {
          tSets.push(`${perfFlagCol}=1`);
        }
        if (tSets.length > 0) {
          tParams.push(trackId);
          this.db.run(`UPDATE Track SET ${tSets.join(', ')} WHERE id=?`, tParams);
        }
        done += 1;
      }
      this.db.run('COMMIT');
      this.dirty = true;
      return done;
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  writeLoops(
    updates: Map<number, { loops: Uint8Array; activeOnLoadMask?: number }>
  ): number {
    if (updates.size === 0) return 0;
    const pdCols = this.tableColumns('PerformanceData');
    const loopsCol = pdCols.get('loops');
    if (!loopsCol) return 0;
    const activeCol = pdCols.get('activeonloadloops');
    const nowSec = Math.floor(Date.now() / 1000);
    let done = 0;
    this.db.run('BEGIN');
    try {
      for (const [trackId, payload] of updates.entries()) {
        const safeLoopBlob = payload.loops && payload.loops.length >= 8 ? payload.loops : null;
        const existingPd = this.queryOne(
          `SELECT trackId FROM PerformanceData WHERE trackId=?`,
          [trackId]
        );
        if (!existingPd && pdCols.size > 0) {
          const estSamples = this.estimateTrackSamples(trackId);
          const insertMap: [string, string | number | Uint8Array | null][] = [
            ['trackId', trackId],
          ];
          if (pdCols.has('trackdata')) {
            insertMap.push(['trackData', estSamples > 0 ? buildTrackData(44100, estSamples) : null]);
          }
          if (pdCols.has('beatdata')) {
            insertMap.push(['beatData', null]);
          }
          if (pdCols.has('quickcues')) {
            insertMap.push(['quickCues', encodeQuickCues(emptyCues(), -1.0, 0)]);
          }
          if (pdCols.has('overviewwaveformdata')) {
            insertMap.push(['overviewWaveFormData', null]);
          }
          insertMap.push([loopsCol, safeLoopBlob]);
          if (activeCol) {
            insertMap.push([activeCol, payload.activeOnLoadMask ?? 0]);
          }
          this.db.run(
            `INSERT INTO PerformanceData (${insertMap.map(([k]) => k).join(',')}) VALUES (${insertMap.map(() => '?').join(',')})`,
            insertMap.map(([, v]) => v)
          );
        } else if (activeCol) {
          this.db.run(
            `UPDATE PerformanceData SET ${loopsCol}=?, ${activeCol}=? WHERE trackId=?`,
            [safeLoopBlob, payload.activeOnLoadMask ?? 0, trackId]
          );
        } else {
          this.db.run(
            `UPDATE PerformanceData SET ${loopsCol}=? WHERE trackId=?`,
            [safeLoopBlob, trackId]
          );
        }
        this.markTrackPerformanceChanged(trackId, nowSec);
        done += 1;
      }
      this.db.run('COMMIT');
      if (done > 0) this.dirty = true;
      return done;
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  setTrackBeatGridLocked(
    trackIds: number[],
    locked: boolean
  ): { updated: number; backup: string | null } {
    const cleanIds = Array.from(
      new Set(trackIds.map((id) => Math.trunc(id)).filter((id) => Number.isFinite(id) && id > 0))
    );
    if (!cleanIds.length) return { updated: 0, backup: null };
    const tCols = this.tableColumns('Track');
    const lockCol = tCols.get('isbeatgridlocked');
    if (!lockCol) return { updated: 0, backup: null };

    const editCol = tCols.get('lastedittime');
    const nowSec = Math.floor(Date.now() / 1000);
    const val = locked ? 1 : 0;
    const bak = this.backup();
    let updated = 0;

    this.db.run('BEGIN');
    try {
      for (const tid of cleanIds) {
        if (editCol) {
          this.db.run(`UPDATE Track SET ${lockCol}=?, ${editCol}=? WHERE id=?`, [
            val,
            nowSec,
            tid,
          ]);
        } else {
          this.db.run(`UPDATE Track SET ${lockCol}=? WHERE id=?`, [val, tid]);
        }
        updated += 1;
      }
      this.db.run('COMMIT');
      if (updated > 0) this.dirty = true;
      return { updated, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  applyBeatgridWaveformFixes(
    updates: Map<
      number,
      {
        beatData?: Uint8Array | null;
        overviewWaveFormData?: Uint8Array | null;
        trackData?: Uint8Array | null;
        quickCues?: Uint8Array | null;
        bpm?: number | null;
        lengthSec?: number | null;
        key?: number | null;
      }
    >
  ): {
    updatedTracks: number;
    beatGridsFixed: number;
    waveformsFixed: number;
    lengthsSynced: number;
    cuesRealigned: number;
    keysFixed: number;
  } {
    if (updates.size === 0) {
      return {
        updatedTracks: 0,
        beatGridsFixed: 0,
        waveformsFixed: 0,
        lengthsSynced: 0,
        cuesRealigned: 0,
        keysFixed: 0,
      };
    }

    const pdCols = this.tableColumns('PerformanceData');
    const tCols = this.tableColumns('Track');
    const hasOverviewCol = pdCols.has('overviewwaveformdata');
    const nowSec = Math.floor(Date.now() / 1000);

    let updatedTracks = 0;
    let beatGridsFixed = 0;
    let waveformsFixed = 0;
    let lengthsSynced = 0;
    let cuesRealigned = 0;
    let keysFixed = 0;

    this.db.run('BEGIN');
    try {
      for (const [trackId, payload] of updates.entries()) {
        const existingPd = this.queryOne(
          `SELECT trackId FROM PerformanceData WHERE trackId=?`,
          [trackId]
        );
        if (!existingPd && pdCols.size > 0) {
          const estSamples = this.estimateTrackSamples(trackId);
          const insertMap: [string, string | number | Uint8Array | null][] = [
            ['trackId', trackId],
          ];
          if (pdCols.has('trackdata')) {
            insertMap.push([
              'trackData',
              payload.trackData ?? (estSamples > 0 ? buildTrackData(44100, estSamples) : null),
            ]);
          }
          if (pdCols.has('beatdata')) {
            insertMap.push([
              'beatData',
              payload.beatData ?? (estSamples > 0 ? buildBeatData(44100, estSamples, payload.bpm || 128) : null),
            ]);
          }
          if (pdCols.has('quickcues')) {
            insertMap.push(['quickCues', payload.quickCues ?? encodeQuickCues(emptyCues(), -1.0, 0)]);
          }
          if (hasOverviewCol) {
            insertMap.push(['overviewWaveFormData', payload.overviewWaveFormData ?? null]);
          }
          if (pdCols.has('loops')) {
            insertMap.push(['loops', null]);
          }
          if (pdCols.has('activeonloadloops')) {
            insertMap.push(['activeOnLoadLoops', 0]);
          }
          this.db.run(
            `INSERT INTO PerformanceData (${insertMap.map(([k]) => k).join(',')}) VALUES (${insertMap.map(() => '?').join(',')})`,
            insertMap.map(([, v]) => v)
          );
        }

        const pdSets: string[] = [];
        const pdParams: (Uint8Array | number | null)[] = [];

        if (payload.beatData && pdCols.has('beatdata')) {
          pdSets.push('beatData=?');
          pdParams.push(payload.beatData);
          beatGridsFixed += 1;
        }
        if (payload.overviewWaveFormData && hasOverviewCol) {
          pdSets.push('overviewWaveFormData=?');
          pdParams.push(payload.overviewWaveFormData);
          waveformsFixed += 1;
        }
        if (payload.trackData && pdCols.has('trackdata')) {
          pdSets.push('trackData=?');
          pdParams.push(payload.trackData);
          lengthsSynced += 1;
        }
        if (payload.quickCues && pdCols.has('quickcues')) {
          pdSets.push('quickCues=?');
          pdParams.push(payload.quickCues);
          cuesRealigned += 1;
        }

        if (pdSets.length > 0 && existingPd) {
          pdParams.push(trackId);
          this.db.run(
            `UPDATE PerformanceData SET ${pdSets.join(', ')} WHERE trackId=?`,
            pdParams
          );
        }

        const tSets: string[] = [];
        const tParams: (number | null)[] = [];
        if (payload.bpm && payload.bpm > 30 && payload.bpm < 300) {
          const precise = Math.round(payload.bpm * 1000) / 1000;
          const bpmAnCol = tCols.get('bpmanalyzed');
          const bpmCol = tCols.get('bpm');
          if (bpmAnCol) {
            tSets.push(`${bpmAnCol}=?`);
            tParams.push(precise);
          }
          if (bpmCol) {
            tSets.push(`${bpmCol}=?`);
            tParams.push(Math.round(precise));
          }
        }
        if (payload.lengthSec && payload.lengthSec > 0) {
          const lenCol = tCols.get('length');
          if (lenCol) {
            tSets.push(`${lenCol}=?`);
            tParams.push(Math.round(payload.lengthSec));
          }
        }
        if (payload.key !== undefined && payload.key !== null && payload.key >= 0 && payload.key < 24) {
          const keyCol = tCols.get('key');
          if (keyCol) {
            tSets.push(`${keyCol}=?`);
            tParams.push(Math.trunc(payload.key));
            keysFixed += 1;
          }
        }
        const isAnaCol = tCols.get('isanalyzed');
        if (isAnaCol) {
          tSets.push(`${isAnaCol}=1`);
        }
        const editCol = tCols.get('lastedittime');
        if (editCol) {
          tSets.push(`${editCol}=?`);
          tParams.push(nowSec);
        }
        const perfFlagCol = tCols.get('isperfomancedataofpackedtrackchanged');
        if (perfFlagCol) {
          tSets.push(`${perfFlagCol}=1`);
        }
        if (tSets.length > 0) {
          tParams.push(trackId);
          this.db.run(`UPDATE Track SET ${tSets.join(', ')} WHERE id=?`, tParams);
        }

        if (pdSets.length > 0 || !existingPd || tSets.length > 0) {
          updatedTracks += 1;
        }
      }
      this.db.run('COMMIT');
      if (updatedTracks > 0) this.dirty = true;
      return {
        updatedTracks,
        beatGridsFixed,
        waveformsFixed,
        lengthsSynced,
        cuesRealigned,
        keysFixed,
      };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  /**
   * Dexicon-grade Read/Write Engine DJ Track Metadata Update.
   * Dynamically writes only columns supported by this m.db schema.
   */
  updateTracksMetadata(
    updates: Map<number, Partial<TrackRow>>,
    opts?: { skipBackup?: boolean }
  ): { updated: number; backup: string | null } {
    if (updates.size === 0) return { updated: 0, backup: null };
    const tCols = this.tableColumns('Track');
    const bak = opts?.skipBackup ? null : this.backup();
    const nowSec = Math.floor(Date.now() / 1000);
    let updated = 0;

    this.db.run('BEGIN');
    try {
      for (const [trackId, patch] of updates.entries()) {
        const sets: string[] = [];
        const params: (string | number | Uint8Array | null)[] = [];

        const pushCol = (lowName: string, val: string | number | null) => {
          const real = tCols.get(lowName);
          if (real) {
            sets.push(`${real}=?`);
            params.push(val);
          }
        };

        if (patch.title !== undefined) pushCol('title', patch.title ?? '');
        if (patch.artist !== undefined) pushCol('artist', patch.artist ?? '');
        if (patch.album !== undefined) pushCol('album', patch.album ?? '');
        if (patch.genre !== undefined) pushCol('genre', patch.genre ?? '');
        if (patch.comment !== undefined) pushCol('comment', patch.comment ?? '');
        if (patch.label !== undefined) pushCol('label', patch.label ?? '');
        if (patch.composer !== undefined) pushCol('composer', patch.composer ?? '');
        if (patch.remixer !== undefined) pushCol('remixer', patch.remixer ?? '');
        if (patch.year !== undefined) {
          pushCol('year', patch.year && patch.year > 0 ? Math.trunc(patch.year) : null);
        }
        if (patch.rating !== undefined) {
          const stars = Math.min(5, Math.max(0, Math.round(Number(patch.rating) || 0)));
          pushCol('rating', stars * 20);
        }
        if (patch.bpmAnalyzed !== undefined) {
          const safeBpm = Math.max(0, Math.round(Number(patch.bpmAnalyzed) * 100) / 100);
          pushCol('bpmanalyzed', safeBpm);
          pushCol('bpm', safeBpm > 0 ? Math.round(safeBpm) : 0);
        }
        if (patch.key !== undefined) {
          pushCol('key', patch.key !== null ? Math.trunc(patch.key) : null);
        }
        if (patch.isBeatGridLocked !== undefined) {
          pushCol('isbeatgridlocked', patch.isBeatGridLocked ? 1 : 0);
        }
        if (patch.path !== undefined) {
          pushCol('path', patch.path);
          const fn = patch.filename || patch.path.split(/[\\/]/).pop() || '';
          pushCol('filename', fn);
        } else if (patch.filename !== undefined) {
          pushCol('filename', patch.filename);
        }

        if (sets.length === 0) continue;

        pushCol('lastedittime', nowSec);
        pushCol('ismetadataofpackedtrackchanged', 1);
        params.push(Math.trunc(trackId));

        this.db.run(`UPDATE Track SET ${sets.join(', ')} WHERE id=?`, params);
        updated += 1;
      }

      this.db.run('COMMIT');
      if (updated > 0) this.dirty = true;
      return { updated, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  /**
   * Shift hot cues and beatgrid markers for selected tracks by offsetSec seconds.
   */
  shiftTracksCuesAndGrid(
    trackIds: number[],
    offsetSec: number,
    opts?: { skipBackup?: boolean }
  ): { updated: number; backup: string | null } {
    if (!trackIds.length || !Number.isFinite(offsetSec) || offsetSec === 0) {
      return { updated: 0, backup: null };
    }
    const bak = opts?.skipBackup ? null : this.backup();
    let updated = 0;

    this.db.run('BEGIN');
    try {
      for (const tid of trackIds) {
        const pd = this.performanceData(tid);
        if (!pd) continue;
        let touched = false;

        if (pd.quickCues) {
          const decoded = decodeQuickCues(pd.quickCues);
          const sr = pd.beatData ? decodeBeatData(pd.beatData).sample_rate || 44100 : 44100;
          const deltaSamples = offsetSec * sr;
          const shifted = decoded.cues.map((c) => {
            if (c.pos < 0) return c;
            touched = true;
            return { ...c, pos: Math.max(0, c.pos + deltaSamples) };
          });
          if (touched) {
            const newMain = decoded.main >= 0 ? Math.max(0, decoded.main + deltaSamples) : decoded.main;
            const blob = encodeQuickCues(shifted, newMain, decoded.overridden);
            this.db.run(`UPDATE PerformanceData SET quickCues=? WHERE trackId=?`, [blob, tid]);
          }
        }

        if (pd.beatData) {
          const beat = decodeBeatData(pd.beatData);
          if (beat.grid.length >= 2) {
            const deltaSamples = offsetSec * (beat.sample_rate || 44100);
            const nextBeat: BeatData = {
              ...beat,
              sample_rate: beat.sample_rate,
              length: beat.length,
              grid: beat.grid.map((m) => ({
                ...m,
                beat: m.beat,
                pos: m.pos + deltaSamples,
              })),
            };
            const bBlob = encodeBeatData(nextBeat);
            this.db.run(`UPDATE PerformanceData SET beatData=? WHERE trackId=?`, [bBlob, tid]);
            touched = true;
          }
        }

        if (touched) updated += 1;
      }

      this.db.run('COMMIT');
      if (updated > 0) this.dirty = true;
      return { updated, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  /**
   * Create a synced Engine DJ playlist cleanly linked via nextListId and schema-safe root parentListId.
   */
  createPlaylist(
    title: string,
    parentListId: number | null = null
  ): { id: number; title: string; backup: string } {
    const bak = this.backup();
    this.db.run('BEGIN');
    try {
      const created = this.insertPlaylistRowInTx(title, parentListId);
      this.db.run('COMMIT');
      this.dirty = true;
      return { id: created.id, title: created.title, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  /**
   * Atomically create a new Engine DJ playlist and populate its ordered tracks in a single transaction.
   * Prevents orphaned empty playlists if track insertion fails and satisfies all Engine DJ UNIQUE constraints.
   */
  createPlaylistWithTracks(
    title: string,
    parentListId: number | null,
    orderedTrackIds: number[]
  ): { id: number; title: string; count: number; backup: string } {
    const seen = new Set<number>();
    const cleanIds: number[] = [];
    for (const raw of orderedTrackIds) {
      const tid = Math.trunc(raw);
      if (tid > 0 && !seen.has(tid)) {
        seen.add(tid);
        cleanIds.push(tid);
      }
    }
    const bak = this.backup();
    this.db.run('BEGIN');
    try {
      const created = this.insertPlaylistRowInTx(title, parentListId);
      const count = this.insertPlaylistEntitiesInTx(created.id, cleanIds, 0);
      this.touchPlaylistMeta(created.id);
      this.db.run('COMMIT');
      this.dirty = true;
      return { id: created.id, title: created.title, count, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  renamePlaylist(listId: number, newTitle: string): { updated: boolean; backup: string } {
    const clean = (newTitle || '').trim();
    if (!clean) throw new Error('Playlist name cannot be empty.');
    const { cols: pCols, meta: pMeta } = this.playlistTableMeta();
    const bak = this.backup();
    const sets = ['title=?'];
    const params: (string | number)[] = [clean];
    if (pCols.has('lastedittime')) {
      sets.push(`${pCols.get('lastedittime')}=?`);
      params.push(this.playlistEditTimeValue(pMeta));
    }
    params.push(listId);
    this.db.run(`UPDATE Playlist SET ${sets.join(', ')} WHERE id=?`, params);
    this.dirty = true;
    return { updated: true, backup: bak };
  }

  private playlistEntityChain(listId: number): { id: number; trackId: number; nextEntityId: number }[] {
    const rows = this.queryAll(
      `SELECT id, trackId, nextEntityId FROM PlaylistEntity WHERE listId=? ORDER BY id`,
      [listId]
    ).map((r) => ({
      id: Number(r.id),
      trackId: Number(r.trackId),
      nextEntityId: Number(r.nextEntityId ?? 0),
    }));
    if (rows.length <= 1) return rows;

    const byId = new Map(rows.map((r) => [r.id, r]));
    const targets = new Set(rows.map((r) => r.nextEntityId));
    const head = rows.find((r) => !targets.has(r.id)) || rows[0];
    const chain: typeof rows = [];
    const seen = new Set<number>();
    let cur = head.id;
    while (byId.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      const item = byId.get(cur)!;
      chain.push(item);
      cur = item.nextEntityId;
    }
    for (const r of rows) {
      if (!seen.has(r.id)) chain.push(r);
    }
    return chain;
  }

  addTracksToPlaylist(
    listId: number,
    trackIds: number[],
    skipExisting = true
  ): { added: number; skipped: number; backup: string | null } {
    if (!trackIds.length) return { added: 0, skipped: 0, backup: null };
    const existing = this.playlistEntityChain(listId);
    const existingSet = new Set(existing.map((e) => e.trackId));
    const toAdd: number[] = [];
    let skipped = 0;

    for (const rawId of trackIds) {
      const tid = Math.trunc(rawId);
      if (!(tid > 0)) continue;
      if (skipExisting && existingSet.has(tid)) {
        skipped++;
        continue;
      }
      if (!skipExisting && existingSet.has(tid)) {
        // Engine DJ PlaylistEntity has UNIQUE(listId, databaseUuid, trackId)
        skipped++;
        continue;
      }
      existingSet.add(tid);
      toAdd.push(tid);
    }
    if (!toAdd.length) return { added: 0, skipped, backup: null };

    const bak = this.backup();
    this.db.run('BEGIN');
    try {
      const prevEntityId = existing.length ? existing[existing.length - 1].id : 0;
      const added = this.insertPlaylistEntitiesInTx(listId, toAdd, prevEntityId);
      this.touchPlaylistMeta(listId);
      this.db.run('COMMIT');
      this.dirty = true;
      return { added, skipped, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  removeTracksFromPlaylist(
    listId: number,
    trackIds: number[]
  ): { removed: number; backup: string | null } {
    if (!trackIds.length) return { removed: 0, backup: null };
    const doomedTracks = new Set(trackIds.map((t) => Math.trunc(t)));
    const chain = this.playlistEntityChain(listId);
    const survivors = chain.filter((e) => !doomedTracks.has(e.trackId));
    const removedRows = chain.filter((e) => doomedTracks.has(e.trackId));
    if (!removedRows.length) return { removed: 0, backup: null };

    const bak = this.backup();
    this.db.run('BEGIN');
    try {
      for (const r of removedRows) {
        this.db.run(`DELETE FROM PlaylistEntity WHERE id=?`, [r.id]);
      }
      if (survivors.length > 0) {
        this.relinkPlaylistEntitiesInTx(
          listId,
          survivors.map((s) => s.id)
        );
      }
      this.touchPlaylistMeta(listId);
      this.db.run('COMMIT');
      this.dirty = true;
      return { removed: removedRows.length, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  reorderPlaylistTracks(
    listId: number,
    orderedTrackIds: number[]
  ): { reordered: boolean; backup: string | null } {
    const chain = this.playlistEntityChain(listId);
    if (chain.length <= 1) return { reordered: false, backup: null };

    const buckets = new Map<number, typeof chain>();
    for (const row of chain) {
      const list = buckets.get(row.trackId) || [];
      list.push(row);
      buckets.set(row.trackId, list);
    }

    const nextOrder: typeof chain = [];
    for (const tid of orderedTrackIds) {
      const list = buckets.get(tid);
      if (list && list.length > 0) {
        nextOrder.push(list.shift()!);
      }
    }
    for (const rem of buckets.values()) {
      for (const item of rem) nextOrder.push(item);
    }

    const bak = this.backup();
    this.db.run('BEGIN');
    try {
      this.relinkPlaylistEntitiesInTx(
        listId,
        nextOrder.map((r) => r.id)
      );
      this.touchPlaylistMeta(listId);
      this.db.run('COMMIT');
      this.dirty = true;
      return { reordered: true, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  /**
   * Move a playlist or folder to a new parent folder (or root=null) and/or before a target sibling playlist.
   */
  movePlaylist(
    listId: number,
    newParentId: number | null,
    insertBeforeId: number | null = null
  ): { moved: boolean; backup: string | null } {
    if (newParentId === listId) return { moved: false, backup: null };

    const allPl = this.queryAll(
      `SELECT id, parentListId, nextListId FROM Playlist`
    ).map((r) => ({
      id: Number(r.id),
      parentListId: r.parentListId ? Number(r.parentListId) : null,
      nextListId: r.nextListId !== null && r.nextListId !== undefined ? Number(r.nextListId) : 0,
    }));

    const selfRow = allPl.find((p) => p.id === listId);
    if (!selfRow) return { moved: false, backup: null };

    // Prevent circular folder nesting (newParentId cannot be inside listId's subtree)
    if (newParentId !== null) {
      const parentById = new Map(allPl.map((p) => [p.id, p.parentListId]));
      let cur: number | null = newParentId;
      const visited = new Set<number>();
      while (cur !== null && !visited.has(cur)) {
        if (cur === listId) return { moved: false, backup: null };
        visited.add(cur);
        cur = parentById.get(cur) ?? null;
      }
    }

    const colInfo = this.queryAll(`PRAGMA table_info(Playlist)`);
    let usesZeroRoot = false;
    for (const c of colInfo) {
      if (String(c.name || '').toLowerCase() === 'parentlistid') {
        if (Number(c.notnull ?? 0) === 1 || String(c.dflt_value ?? '') === '0') {
          usesZeroRoot = true;
        }
      }
    }
    if (!usesZeroRoot) {
      const zeroRow = this.queryOne(`SELECT COUNT(*) AS cnt FROM Playlist WHERE parentListId=0`);
      if (Number(zeroRow?.cnt ?? 0) > 0) usesZeroRoot = true;
    }

    const orderedChainIds = (siblings: typeof allPl): number[] => {
      if (siblings.length <= 1) return siblings.map((s) => s.id);
      const byId = new Map(siblings.map((s) => [s.id, s]));
      const nextTargets = new Set(siblings.map((s) => s.nextListId));
      const head = siblings.find((s) => !nextTargets.has(s.id)) || siblings[0];
      const out: number[] = [];
      const seen = new Set<number>();
      let cur = head.id;
      while (byId.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        out.push(cur);
        cur = byId.get(cur)!.nextListId;
      }
      for (const s of siblings) {
        if (!seen.has(s.id)) out.push(s.id);
      }
      return out;
    };

    const bak = this.backup();
    this.db.run('BEGIN');
    try {
      const oldParent = selfRow.parentListId;
      const oldParentDbVal = oldParent !== null ? oldParent : usesZeroRoot ? 0 : null;
      const oldSiblingsWithSelf = allPl.filter((p) => p.parentListId === oldParent);
      const oldChain = orderedChainIds(oldSiblingsWithSelf).filter(
        (id) => id !== listId
      );

      // Park moved listId on a unique temp nextListId before changing parentListId
      // so UNIQUE(parentListId, nextListId) never collides with any sibling in destination parent.
      const maxIdRow = this.queryOne(`SELECT COALESCE(MAX(id), 0) AS mx FROM Playlist`);
      const maxNextRow = this.queryOne(`SELECT COALESCE(MAX(nextListId), 0) AS mx FROM Playlist`);
      const tempSelfNext =
        Math.max(1000000, Number(maxIdRow?.mx ?? 0), Number(maxNextRow?.mx ?? 0)) + 1500;
      this.db.run(`UPDATE Playlist SET nextListId=? WHERE id=?`, [tempSelfNext, listId]);

      if (oldParent !== newParentId && oldChain.length > 0) {
        this.relinkPlaylistSiblingsInTx(oldParentDbVal, oldChain);
      }

      const dbParentVal =
        newParentId !== null ? newParentId : usesZeroRoot ? 0 : null;
      this.db.run(`UPDATE Playlist SET parentListId=? WHERE id=?`, [dbParentVal, listId]);

      const destChain =
        oldParent === newParentId
          ? oldChain.slice()
          : orderedChainIds(
              allPl.filter((p) => p.parentListId === newParentId && p.id !== listId)
            );
      if (insertBeforeId !== null && destChain.includes(insertBeforeId)) {
        const idx = destChain.indexOf(insertBeforeId);
        destChain.splice(idx, 0, listId);
      } else {
        destChain.push(listId);
      }
      this.relinkPlaylistSiblingsInTx(dbParentVal, destChain);

      this.db.run('COMMIT');
      this.dirty = true;
      return { moved: true, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  /**
   * Replace an existing Engine DJ playlist's tracks with an exact ordered sequence.
   */
  replacePlaylistTracks(
    listId: number,
    orderedTrackIds: number[]
  ): { count: number; backup: string } {
    const seen = new Set<number>();
    const cleanIds: number[] = [];
    for (const raw of orderedTrackIds) {
      const tid = Math.trunc(raw);
      if (tid > 0 && !seen.has(tid)) {
        seen.add(tid);
        cleanIds.push(tid);
      }
    }
    const bak = this.backup();

    this.db.run('BEGIN');
    try {
      this.db.run(`DELETE FROM PlaylistEntity WHERE listId=?`, [listId]);
      const count = this.insertPlaylistEntitiesInTx(listId, cleanIds, 0);
      this.touchPlaylistMeta(listId);
      this.db.run('COMMIT');
      this.dirty = true;
      return { count, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  /**
   * Mark Playlist Creator track order directly in Engine DJ Track metadata
   * (zero-padded `[Mix #01 · Label]` prefix in `comment` + 1-based `playOrder`)
   * without disturbing any existing playlist's `PlaylistEntity` linked-list order.
   */
  markTrackMixOrder(
    orderedTrackIds: number[],
    mixLabel?: string
  ): { marked: number; backup: string | null } {
    const cleanIds = orderedTrackIds.map((id) => Math.trunc(id)).filter((id) => id > 0);
    if (!cleanIds.length) return { marked: 0, backup: null };

    const tCols = this.tableColumns('Track');
    const playOrderCol = tCols.get('playorder');
    const commentCol = tCols.get('comment');
    const lastEditCol = tCols.get('lastedittime');
    if (!playOrderCol && !commentCol) {
      return { marked: 0, backup: null };
    }

    const digits = Math.max(2, String(cleanIds.length).length);
    const cleanLabel = (mixLabel || '').replace(/[\[\]]/g, '').trim();
    const stripExistingMixTag = (txt: string) =>
      txt.replace(/^(?:\[Mix #\d+(?:\s*·[^\]]*)?\]\s*)+/i, '').trim();

    const nowSec = Math.floor(Date.now() / 1000);
    const bak = this.backup();
    let marked = 0;

    this.db.run('BEGIN');
    try {
      for (let i = 0; i < cleanIds.length; i++) {
        const trackId = cleanIds[i];
        const pos = i + 1;
        const sets: string[] = [];
        const params: (string | number)[] = [];

        if (playOrderCol) {
          sets.push(`${playOrderCol}=?`);
          params.push(pos);
        }

        if (commentCol) {
          const row = this.queryOne(`SELECT ${commentCol} AS comment FROM Track WHERE id=?`, [
            trackId,
          ]);
          const existing = stripExistingMixTag(String(row?.comment ?? ''));
          const padPos = String(pos).padStart(digits, '0');
          const tag = cleanLabel ? `[Mix #${padPos} · ${cleanLabel}]` : `[Mix #${padPos}]`;
          const nextComment = existing ? `${tag} ${existing}` : tag;
          sets.push(`${commentCol}=?`);
          params.push(nextComment);
        }

        if (lastEditCol && sets.length > 0) {
          sets.push(`${lastEditCol}=?`);
          params.push(nowSec);
        }

        if (sets.length > 0) {
          params.push(trackId);
          this.db.run(`UPDATE Track SET ${sets.join(', ')} WHERE id=?`, params);
          marked += 1;
        }
      }
      this.db.run('COMMIT');
      if (marked > 0) this.dirty = true;
      return { marked, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  /**
   * Remove Playlist Creator `[Mix #...]` tags (and reset `playOrder`) from given tracks.
   */
  clearTrackMixOrderMarks(trackIds: number[]): { cleared: number; backup: string | null } {
    const cleanIds = trackIds.map((id) => Math.trunc(id)).filter((id) => id > 0);
    if (!cleanIds.length) return { cleared: 0, backup: null };

    const tCols = this.tableColumns('Track');
    const playOrderCol = tCols.get('playorder');
    const commentCol = tCols.get('comment');
    const lastEditCol = tCols.get('lastedittime');
    if (!playOrderCol && !commentCol) return { cleared: 0, backup: null };

    const nowSec = Math.floor(Date.now() / 1000);
    const bak = this.backup();
    let cleared = 0;

    this.db.run('BEGIN');
    try {
      for (const trackId of cleanIds) {
        const sets: string[] = [];
        const params: (string | number | null)[] = [];

        if (playOrderCol) {
          sets.push(`${playOrderCol}=?`);
          params.push(0);
        }
        if (commentCol) {
          const row = this.queryOne(`SELECT ${commentCol} AS comment FROM Track WHERE id=?`, [
            trackId,
          ]);
          const orig = String(row?.comment ?? '');
          const cleaned = orig.replace(/^(?:\[Mix #\d+(?:\s*·[^\]]*)?\]\s*)+/i, '').trim();
          if (cleaned !== orig) {
            sets.push(`${commentCol}=?`);
            params.push(cleaned);
          }
        }
        if (sets.length > 0) {
          if (lastEditCol) {
            sets.push(`${lastEditCol}=?`);
            params.push(nowSec);
          }
          params.push(trackId);
          this.db.run(`UPDATE Track SET ${sets.join(', ')} WHERE id=?`, params);
          cleared += 1;
        }
      }
      this.db.run('COMMIT');
      if (cleared > 0) this.dirty = true;
      return { cleared, backup: bak };
    } catch (e) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      throw e;
    }
  }

  /**
   * Scan Engine DJ database (m.db) ONLY for duplicate file entries
   * (identical normalized file paths or duplicate audio filenames).
   * Does not read or touch local disk files/folders.
   */
  findLibraryDuplicates(): {
    key: string;
    reason: 'file-path' | 'filename';
    tracks: TrackRow[];
  }[] {
    const all = this.tracks();
    const byPath = new Map<string, TrackRow[]>();
    const byFilename = new Map<string, TrackRow[]>();

    for (const t of all) {
      const normPath = normalizeFsPath(t.path || '').toLowerCase();
      if (normPath) {
        const arr = byPath.get(normPath) || [];
        arr.push(t);
        byPath.set(normPath, arr);
      }
      const fn = (t.filename || t.path.split(/[\\/]/).pop() || '').toLowerCase().trim();
      if (fn) {
        const arr = byFilename.get(fn) || [];
        arr.push(t);
        byFilename.set(fn, arr);
      }
    }

    const groups: {
      key: string;
      reason: 'file-path' | 'filename';
      tracks: TrackRow[];
    }[] = [];
    const seenTrackSets = new Set<string>();

    for (const [key, tracks] of byPath.entries()) {
      if (tracks.length > 1) {
        const sig = tracks.map((x) => x.id).sort((a, b) => a - b).join(',');
        seenTrackSets.add(sig);
        groups.push({ key, reason: 'file-path', tracks });
      }
    }
    for (const [key, tracks] of byFilename.entries()) {
      if (tracks.length > 1) {
        const sig = tracks.map((x) => x.id).sort((a, b) => a - b).join(',');
        if (!seenTrackSets.has(sig)) {
          groups.push({ key, reason: 'filename', tracks });
        }
      }
    }
    return groups;
  }

  /**
   * Scan Engine DJ database (m.db) ONLY for duplicate folders:
   * 1) Track source folders stored in Track.path (normalized duplicates or folders sharing audio filenames)
   * 2) Duplicate playlist / crate folders in the Engine DJ Playlist table.
   * Never reads or deletes anything on the local filesystem.
   */
  findLibraryDuplicateFolders(): {
    trackFolderGroups: {
      key: string;
      reason: 'normalized-folder' | 'duplicate-folder-content';
      folderName: string;
      folders: {
        folderPath: string;
        trackCount: number;
        trackIds: number[];
        sharedFileCount: number;
      }[];
    }[];
    playlistFolderGroups: {
      key: string;
      title: string;
      reason: 'same-parent-name' | 'duplicate-playlist-folder';
      playlists: PlaylistRow[];
    }[];
  } {
    const all = this.tracks();

    interface FolderBucket {
      displayPath: string;
      normPath: string;
      folderBase: string;
      trackIds: number[];
      fileSet: Set<string>;
    }

    const rawDirMap = new Map<string, FolderBucket>();
    for (const t of all) {
      const cleanPath = normalizeFsPath(t.path || '');
      if (!cleanPath) continue;
      const dir = parentFsDir(cleanPath);
      if (!dir) continue;
      const normDir = dir.toLowerCase();
      const folderBase = normDir.split('/').filter(Boolean).pop() || normDir;
      const fn = (t.filename || cleanPath.split('/').pop() || '').toLowerCase().trim();

      let bucket = rawDirMap.get(dir);
      if (!bucket) {
        bucket = {
          displayPath: dir,
          normPath: normDir,
          folderBase,
          trackIds: [],
          fileSet: new Set<string>(),
        };
        rawDirMap.set(dir, bucket);
      }
      bucket.trackIds.push(t.id);
      if (fn) bucket.fileSet.add(fn);
    }

    const trackFolderGroups: {
      key: string;
      reason: 'normalized-folder' | 'duplicate-folder-content';
      folderName: string;
      folders: {
        folderPath: string;
        trackCount: number;
        trackIds: number[];
        sharedFileCount: number;
      }[];
    }[] = [];

    // 1) Same normalized folder path stored with different casing/separators in m.db
    const byNormPath = new Map<string, FolderBucket[]>();
    for (const b of rawDirMap.values()) {
      const arr = byNormPath.get(b.normPath) || [];
      arr.push(b);
      byNormPath.set(b.normPath, arr);
    }
    for (const [normPath, list] of byNormPath.entries()) {
      if (list.length > 1) {
        trackFolderGroups.push({
          key: `norm:${normPath}`,
          reason: 'normalized-folder',
          folderName: list[0].folderBase,
          folders: list.map((b) => ({
            folderPath: b.displayPath,
            trackCount: b.trackIds.length,
            trackIds: b.trackIds,
            sharedFileCount: b.fileSet.size,
          })),
        });
      }
    }

    // 2) Distinct folder paths in m.db sharing duplicate filenames / mirrored folder names
    const uniqueNormBuckets = Array.from(byNormPath.values()).map((arr) => {
      if (arr.length === 1) return arr[0];
      const mergedIds: number[] = [];
      const mergedFiles = new Set<string>();
      for (const b of arr) {
        mergedIds.push(...b.trackIds);
        for (const f of b.fileSet) mergedFiles.add(f);
      }
      return {
        displayPath: arr[0].displayPath,
        normPath: arr[0].normPath,
        folderBase: arr[0].folderBase,
        trackIds: mergedIds,
        fileSet: mergedFiles,
      };
    });

    // Index folders by filename so comparison stays O(files * small fanout)
    const foldersByFile = new Map<string, number[]>();
    uniqueNormBuckets.forEach((b, idx) => {
      for (const f of b.fileSet) {
        const arr = foldersByFile.get(f) || [];
        arr.push(idx);
        foldersByFile.set(f, arr);
      }
    });

    const pairOverlap = new Map<string, number>();
    for (const idxs of foldersByFile.values()) {
      if (idxs.length < 2 || idxs.length > 40) continue;
      for (let i = 0; i < idxs.length; i++) {
        for (let j = i + 1; j < idxs.length; j++) {
          const a = Math.min(idxs[i], idxs[j]);
          const b = Math.max(idxs[i], idxs[j]);
          const k = `${a}:${b}`;
          pairOverlap.set(k, (pairOverlap.get(k) || 0) + 1);
        }
      }
    }

    // Union folders that share significant duplicate files or matching folder name + overlap
    const parent = uniqueNormBuckets.map((_, i) => i);
    const find = (x: number): number => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    const unite = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    const maxSharedForFolder = new Map<number, number>();
    for (const [k, shared] of pairOverlap.entries()) {
      const [ai, bi] = k.split(':').map(Number);
      const fa = uniqueNormBuckets[ai];
      const fb = uniqueNormBuckets[bi];
      const minFiles = Math.min(fa.fileSet.size, fb.fileSet.size);
      const sameName = fa.folderBase && fa.folderBase === fb.folderBase;
      const isDupFolder =
        (sameName && shared >= 1) ||
        shared >= 2 ||
        (minFiles > 0 && shared / minFiles >= 0.5 && shared >= 1);
      if (isDupFolder) {
        unite(ai, bi);
        maxSharedForFolder.set(ai, Math.max(maxSharedForFolder.get(ai) || 0, shared));
        maxSharedForFolder.set(bi, Math.max(maxSharedForFolder.get(bi) || 0, shared));
      }
    }

    const components = new Map<number, number[]>();
    for (let i = 0; i < uniqueNormBuckets.length; i++) {
      const root = find(i);
      const arr = components.get(root) || [];
      arr.push(i);
      components.set(root, arr);
    }

    for (const idxs of components.values()) {
      if (idxs.length < 2) continue;
      const folders = idxs
        .map((i) => ({
          folderPath: uniqueNormBuckets[i].displayPath,
          trackCount: uniqueNormBuckets[i].trackIds.length,
          trackIds: uniqueNormBuckets[i].trackIds,
          sharedFileCount: maxSharedForFolder.get(i) || 0,
        }))
        .sort((a, b) => b.trackCount - a.trackCount);

      trackFolderGroups.push({
        key: `content:${folders.map((f) => f.folderPath).join('|')}`,
        reason: 'duplicate-folder-content',
        folderName: uniqueNormBuckets[idxs[0]].folderBase,
        folders,
      });
    }

    // 3) Duplicate Playlist / Crate Folders inside Engine DJ Playlist table (m.db)
    const allPlaylists = this.playlists();
    const byParentTitle = new Map<string, PlaylistRow[]>();
    const byGlobalTitle = new Map<string, PlaylistRow[]>();
    for (const p of allPlaylists) {
      const cleanTitle = (p.title || '').trim().toLowerCase();
      if (!cleanTitle) continue;
      const ptKey = `${p.parent ?? 'root'}::${cleanTitle}`;
      const ptArr = byParentTitle.get(ptKey) || [];
      ptArr.push(p);
      byParentTitle.set(ptKey, ptArr);

      const gArr = byGlobalTitle.get(cleanTitle) || [];
      gArr.push(p);
      byGlobalTitle.set(cleanTitle, gArr);
    }

    const playlistFolderGroups: {
      key: string;
      title: string;
      reason: 'same-parent-name' | 'duplicate-playlist-folder';
      playlists: PlaylistRow[];
    }[] = [];
    const seenPlaylistSigs = new Set<string>();

    for (const [key, list] of byParentTitle.entries()) {
      if (list.length > 1) {
        const sig = list.map((x) => x.id).sort((a, b) => a - b).join(',');
        seenPlaylistSigs.add(sig);
        playlistFolderGroups.push({
          key: `pt:${key}`,
          title: list[0].title,
          reason: 'same-parent-name',
          playlists: list,
        });
      }
    }
    for (const [key, list] of byGlobalTitle.entries()) {
      if (list.length > 1) {
        const sig = list.map((x) => x.id).sort((a, b) => a - b).join(',');
        if (!seenPlaylistSigs.has(sig)) {
          playlistFolderGroups.push({
            key: `gl:${key}`,
            title: list[0].title,
            reason: 'duplicate-playlist-folder',
            playlists: list,
          });
        }
      }
    }

    return { trackFolderGroups, playlistFolderGroups };
  }

  /**
   * Relink moved/missing Track paths cleanly.
   */
  relinkTrackPaths(
    replacements: Map<number, string>
  ): { relinked: number; backup: string | null } {
    if (replacements.size === 0) return { relinked: 0, backup: null };
    const patchMap = new Map<number, Partial<TrackRow>>();
    for (const [id, newPath] of replacements.entries()) {
      const fn = newPath.split(/[\\/]/).pop() || '';
      patchMap.set(id, { path: newPath, filename: fn });
    }
    const { updated, backup } = this.updateTracksMetadata(patchMap);
    return { relinked: updated, backup };
  }
}
