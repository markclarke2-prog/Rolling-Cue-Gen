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

export interface BeatMarker {
  pos: number;
  beat: number;
}

export interface BeatData {
  sample_rate: number;
  length: number;
  grid: BeatMarker[];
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
}

export interface BackupEntry {
  filename: string;
  timestamp: string;
  bytes: Uint8Array;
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

// ---------------------------------------------------------------- beatData

export function decodeBeatData(blob: Uint8Array | null | undefined): BeatData {
  const d = qUncompress(blob);
  if (!d || d.length < 25) {
    return { sample_rate: 44100.0, length: 0.0, grid: [] };
  }
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const sr = dv.getFloat64(0, false);
  const length = dv.getFloat64(8, false);
  let o = 17;
  const n = Number(dv.getBigUint64(o, false));
  o += 8;
  const grid: BeatMarker[] = [];
  for (let i = 0; i < n && o + 24 <= d.length; i++) {
    const pos = dv.getFloat64(o, true); // little-endian
    const beat = Number(dv.getBigInt64(o + 8, true)); // little-endian
    o += 24;
    grid.push({ pos, beat });
  }
  return { sample_rate: sr, length, grid };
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

export function buildBeatData(
  sampleRate: number,
  lengthSamples: number,
  bpm: number
): Uint8Array {
  const safeBpm = Number(bpm) || 128.0;
  const spb = (sampleRate * 60.0) / safeBpm;
  const nBeats = Math.floor(lengthSamples / spb) || 1;
  const firstPos = -4.0 * spb;
  const lastPos = nBeats * spb;

  const makeMarker = (pos: number, beat: number, until: number): Uint8Array => {
    const m = new Uint8Array(24);
    const mdv = new DataView(m.buffer);
    mdv.setFloat64(0, pos, true);
    mdv.setBigInt64(8, BigInt(beat), true);
    mdv.setUint32(16, until, true);
    mdv.setUint32(20, 0, true);
    return m;
  };

  const makeGrid = (): Uint8Array => {
    const g = new Uint8Array(8 + 24 + 24);
    new DataView(g.buffer).setBigUint64(0, BigInt(2), false);
    g.set(makeMarker(firstPos, -4, nBeats + 4), 8);
    g.set(makeMarker(lastPos, nBeats, 0), 32);
    return g;
  };

  const d = new Uint8Array(138);
  const dv = new DataView(d.buffer);
  dv.setFloat64(0, sampleRate, false);
  dv.setFloat64(8, lengthSamples, false);
  d[16] = 1;
  const g1 = makeGrid();
  const g2 = makeGrid();
  d.set(g1, 17);
  d.set(g2, 17 + 56);
  return qCompress(d);
}

/**
 * Encodes an Engine DJ beatData blob supporting arbitrary multi-anchor Fluid Beatgrid markers.
 */
export function encodeBeatData(beat: BeatData): Uint8Array {
  const sr = Number(beat.sample_rate) || 44100.0;
  const lengthSamples = Math.max(0, Number(beat.length) || 0);
  const markers = (beat.grid || [])
    .filter((m) => Number.isFinite(m.pos) && Number.isFinite(m.beat))
    .slice()
    .sort((a, b) => a.beat - b.beat || a.pos - b.pos);

  if (markers.length < 2) {
    return buildBeatData(sr, lengthSamples, 128.0);
  }

  const gridLen = 8 + markers.length * 24;
  const encodeGrid = (): Uint8Array => {
    const g = new Uint8Array(gridLen);
    const gdv = new DataView(g.buffer);
    gdv.setBigUint64(0, BigInt(markers.length), false);
    for (let i = 0; i < markers.length; i++) {
      const m = markers[i];
      const next = i + 1 < markers.length ? markers[i + 1] : null;
      const until = next ? Math.max(0, Math.round(next.beat - m.beat)) : 0;
      const off = 8 + i * 24;
      gdv.setFloat64(off, m.pos, true);
      gdv.setBigInt64(off + 8, BigInt(Math.round(m.beat)), true);
      gdv.setUint32(off + 16, until, true);
      gdv.setUint32(off + 20, 0, true);
    }
    return g;
  };

  // Both edited + default beat grids stored in Engine DJ PerformanceData format
  const d = new Uint8Array(17 + gridLen * 2 + 9);
  const dv = new DataView(d.buffer);
  dv.setFloat64(0, sr, false);
  dv.setFloat64(8, lengthSamples, false);
  d[16] = 1;
  const g1 = encodeGrid();
  const g2 = encodeGrid();
  d.set(g1, 17);
  d.set(g2, 17 + gridLen);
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

  private databaseUuid(): string {
    try {
      const cols = this.tableColumns('Information');
      const uuidCol = cols.get('uuid');
      if (!uuidCol) return '';
      const row = this.queryOne(`SELECT ${uuidCol} AS uuid FROM Information LIMIT 1`);
      return row?.uuid ? String(row.uuid) : '';
    } catch {
      return '';
    }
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
    for (const group of byParent.values()) {
      group.sort((a, b) => {
        const aLast = a.next === 0 || a.next === null ? 1 : 0;
        const bLast = b.next === 0 || b.next === null ? 1 : 0;
        if (aLast !== bLast) return aLast - bLast;
        return (a.next || 0) - (b.next || 0);
      });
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
    const r = this.queryOne(
      `SELECT trackData, beatData, quickCues FROM PerformanceData WHERE trackId=?`,
      [trackId]
    );
    if (!r) return null;
    return {
      trackData: r.trackData instanceof Uint8Array ? r.trackData : null,
      beatData: r.beatData instanceof Uint8Array ? r.beatData : null,
      quickCues: r.quickCues instanceof Uint8Array ? r.quickCues : null,
    };
  }

  backup(): string {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const baseName = this.dbPath.split(/[\\/]/).pop() || 'm.db';
    const filename = `${baseName}.bak-${stamp}`;
    const bytes = this.db.export();
    this.backups.unshift({
      filename,
      timestamp: now.toLocaleTimeString(),
      bytes,
    });
    if (this.backups.length > 10) {
      this.backups.length = 10;
    }
    return filename;
  }

  exportBytes(): Uint8Array {
    return this.db.export();
  }

  async saveToDisk(backupFilename?: string | null): Promise<{
    saved: boolean;
    mode: 'desktop' | 'browser-handle' | 'memory';
    backupPath?: string;
    error?: string;
  }> {
    const bytes = this.exportBytes();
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
          }
        }
        const writable = await fh.createWritable();
        await writable.write(new Blob([new Uint8Array(bytes)]));
        await writable.close();
        this.dirty = false;
        return { saved: true, mode: 'browser-handle' };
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
        for (let i = 0; i < left.length; i++) {
          const nxt = i + 1 < left.length ? left[i + 1].id : 0;
          if (left[i].nextEntityId !== nxt) {
            this.db.run(`UPDATE PlaylistEntity SET nextEntityId=? WHERE id=?`, [
              nxt,
              left[i].id,
            ]);
          }
        }
        for (const eid of gone) {
          this.db.run(`DELETE FROM PlaylistEntity WHERE id=?`, [eid]);
        }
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

    // 1. Gather all affected playlists BEFORE removing entities so nextEntityId chains relink cleanly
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

    for (const lid of affectedListIds) {
      try {
        const chain = this.playlistEntityChain(lid);
        const survivors = chain.filter((e) => !doomedSet.has(e.trackId));
        for (let i = 0; i < survivors.length; i++) {
          const nxt = i + 1 < survivors.length ? survivors[i + 1].id : 0;
          if (survivors[i].nextEntityId !== nxt) {
            this.db.run(`UPDATE PlaylistEntity SET nextEntityId=? WHERE id=?`, [
              nxt,
              survivors[i].id,
            ]);
          }
        }
      } catch {
        // Ignore if list chain repair encounters non-standard schema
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

  deleteTracks(trackIds: number[]): { deleted: number; backup: string | null } {
    const ids = Array.from(
      new Set(
        trackIds
          .map((i) => Math.trunc(i))
          .filter((i) => Number.isFinite(i) && i > 0)
      )
    );
    if (!ids.length) return { deleted: 0, backup: null };
    const bak = this.backup();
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

    const relink: [number, number][] = [];
    for (const lid of doomed) {
      const row = rows.find((r) => r.id === lid);
      if (!row) continue;
      const siblings = kids.get(row.parentListId) || [];
      const order = new Map(siblings.map((r) => [r.id, r]));
      const prev = siblings.find((r) => r.nextListId === lid);
      let nxt = row.nextListId;
      while (doomed.has(nxt)) {
        nxt = order.has(nxt) ? order.get(nxt)!.nextListId : 0;
      }
      if (prev) {
        relink.push([prev.id, nxt]);
      }
    }

    const bak = this.backup();
    this.db.run('BEGIN');
    try {
      for (const lid of doomed) {
        this.db.run(`DELETE FROM PlaylistEntity WHERE listId=?`, [lid]);
        this.db.run(`DELETE FROM Playlist WHERE id=?`, [lid]);
      }
      for (const [pid, nxt] of relink) {
        if (!doomed.has(pid)) {
          this.db.run(`UPDATE Playlist SET nextListId=? WHERE id=?`, [nxt, pid]);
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
    const total = updates.size;
    let done = 0;
    this.db.run('BEGIN');
    try {
      for (const [trackId, blob] of updates.entries()) {
        if (shouldStop && shouldStop()) break;
        this.db.run(`UPDATE PerformanceData SET quickCues=? WHERE trackId=?`, [
          blob,
          trackId,
        ]);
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
    let done = 0;
    this.db.run('BEGIN');
    try {
      for (const [trackId, payload] of updates.entries()) {
        this.db.run(`UPDATE PerformanceData SET beatData=? WHERE trackId=?`, [
          payload.beatData,
          trackId,
        ]);
        if (payload.bpm && payload.bpm > 30 && payload.bpm < 300) {
          const rounded = Math.round(payload.bpm * 100) / 100;
          this.db.run(`UPDATE Track SET bpmAnalyzed=?, bpm=? WHERE id=?`, [
            rounded,
            Math.round(rounded),
            trackId,
          ]);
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

  /**
   * Dexicon-grade Read/Write Engine DJ Track Metadata Update.
   * Dynamically writes only columns supported by this m.db schema.
   */
  updateTracksMetadata(
    updates: Map<number, Partial<TrackRow>>
  ): { updated: number; backup: string | null } {
    if (updates.size === 0) return { updated: 0, backup: null };
    const tCols = this.tableColumns('Track');
    const bak = this.backup();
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
    offsetSec: number
  ): { updated: number; backup: string | null } {
    if (!trackIds.length || !Number.isFinite(offsetSec) || offsetSec === 0) {
      return { updated: 0, backup: null };
    }
    const bak = this.backup();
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
              sample_rate: beat.sample_rate,
              length: beat.length,
              grid: beat.grid.map((m) => ({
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
   * Create a synced Engine DJ playlist or folder playlist cleanly linked via nextListId.
   */
  createPlaylist(
    title: string,
    parentListId: number | null = null
  ): { id: number; backup: string } {
    const cleanTitle = (title || 'Untitled Playlist').trim() || 'Untitled Playlist';
    const pCols = this.tableColumns('Playlist');
    const bak = this.backup();
    const nowSec = Math.floor(Date.now() / 1000);

    this.db.run('BEGIN');
    try {
      const siblings = this.queryAll(
        parentListId === null
          ? `SELECT id, nextListId FROM Playlist WHERE parentListId IS NULL OR parentListId=0 ORDER BY id`
          : `SELECT id, nextListId FROM Playlist WHERE parentListId=? ORDER BY id`,
        parentListId === null ? [] : [parentListId]
      );
      const tailSibling =
        siblings.find((s) => Number(s.nextListId ?? 0) === 0) ||
        siblings[siblings.length - 1] ||
        null;

      const cols: string[] = ['title', 'parentListId', 'nextListId'];
      const vals: (string | number | null)[] = [
        cleanTitle,
        parentListId !== null ? parentListId : null,
        0,
      ];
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
        vals.push(nowSec);
      }

      this.db.run(
        `INSERT INTO Playlist (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
        vals
      );
      const idRow = this.queryOne(`SELECT last_insert_rowid() AS id`);
      const newId = Number(idRow?.id ?? 0);

      if (tailSibling && newId > 0) {
        this.db.run(`UPDATE Playlist SET nextListId=? WHERE id=?`, [
          newId,
          Number(tailSibling.id),
        ]);
      }

      this.db.run('COMMIT');
      this.dirty = true;
      return { id: newId, backup: bak };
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
    const pCols = this.tableColumns('Playlist');
    const bak = this.backup();
    const sets = ['title=?'];
    const params: (string | number)[] = [clean];
    if (pCols.has('lastedittime')) {
      sets.push(`${pCols.get('lastedittime')}=?`);
      params.push(Math.floor(Date.now() / 1000));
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
      if (skipExisting && existingSet.has(tid)) {
        skipped++;
        continue;
      }
      existingSet.add(tid);
      toAdd.push(tid);
    }
    if (!toAdd.length) return { added: 0, skipped, backup: null };

    const peCols = this.tableColumns('PlaylistEntity');
    const uuid = this.databaseUuid();
    const bak = this.backup();

    this.db.run('BEGIN');
    try {
      let prevEntityId = existing.length ? existing[existing.length - 1].id : 0;

      for (const tid of toAdd) {
        const cols: string[] = ['listId', 'trackId', 'nextEntityId'];
        const vals: (string | number)[] = [listId, tid, 0];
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
        if (prevEntityId > 0 && newEid > 0) {
          this.db.run(`UPDATE PlaylistEntity SET nextEntityId=? WHERE id=?`, [
            newEid,
            prevEntityId,
          ]);
        }
        prevEntityId = newEid;
      }

      const pCols = this.tableColumns('Playlist');
      if (pCols.has('isexplicitlyexported')) {
        this.db.run(
          `UPDATE Playlist SET ${pCols.get('isexplicitlyexported')}=1 WHERE id=?`,
          [listId]
        );
      }

      this.db.run('COMMIT');
      this.dirty = true;
      return { added: toAdd.length, skipped, backup: bak };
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
      for (let i = 0; i < survivors.length; i++) {
        const nxt = i + 1 < survivors.length ? survivors[i + 1].id : 0;
        if (survivors[i].nextEntityId !== nxt) {
          this.db.run(`UPDATE PlaylistEntity SET nextEntityId=? WHERE id=?`, [
            nxt,
            survivors[i].id,
          ]);
        }
      }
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
      for (let i = 0; i < nextOrder.length; i++) {
        const nxt = i + 1 < nextOrder.length ? nextOrder[i + 1].id : 0;
        this.db.run(`UPDATE PlaylistEntity SET nextEntityId=? WHERE id=?`, [
          nxt,
          nextOrder[i].id,
        ]);
      }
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
   * Scan entire Engine DJ library for duplicate tracks by normalized (artist + title) or filename.
   */
  findLibraryDuplicates(): {
    key: string;
    reason: 'title-artist' | 'filename';
    tracks: TrackRow[];
  }[] {
    const all = this.tracks();
    const byNormTa = new Map<string, TrackRow[]>();
    const byFilename = new Map<string, TrackRow[]>();

    const clean = (s: string) =>
      s
        .toLowerCase()
        .replace(/[\(\)\[\]]/g, ' ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

    for (const t of all) {
      const nt = clean(t.title || '');
      const na = clean(t.artist || '');
      if (nt) {
        const taKey = `${na}::${nt}`;
        const arr = byNormTa.get(taKey) || [];
        arr.push(t);
        byNormTa.set(taKey, arr);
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
      reason: 'title-artist' | 'filename';
      tracks: TrackRow[];
    }[] = [];
    const seenTrackSets = new Set<string>();

    for (const [key, tracks] of byNormTa.entries()) {
      if (tracks.length > 1) {
        const sig = tracks.map((x) => x.id).sort((a, b) => a - b).join(',');
        seenTrackSets.add(sig);
        groups.push({ key, reason: 'title-artist', tracks });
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
