/**
 * Engine DJ 5.x library reader/writer for quickCues, beatData, trackData,
 * Track, Playlist, PlaylistEntity, and PreparelistEntity.
 * Faithful TypeScript port of engine_lib.py using sql.js + pako.
 */

import initSqlJs, { Database, SqlJsStatic } from 'sql.js';
import * as pako from 'pako';
import { writeDesktopDb } from './libraryLocator';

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

// ---------------------------------------------------------------- database

export class EngineLibrary {
  public db: Database;
  public dbPath: string;
  public backups: BackupEntry[] = [];
  public fileHandle: FileSystemFileHandle | null = null;
  public dbDirHandle: FileSystemDirectoryHandle | null = null;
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

  tracks(): TrackRow[] {
    const rows = this.queryAll(`
      SELECT t.id, t.title, t.artist, t.album, t.genre, t.bpmAnalyzed, t.length, t.path,
             t.key AS key, p.quickCues AS quickCues
      FROM Track t
      LEFT JOIN PerformanceData p ON p.trackId = t.id
      ORDER BY t.id
    `);
    return rows.map((r) => {
      const qc = r.quickCues instanceof Uint8Array ? r.quickCues : null;
      return {
        id: Number(r.id),
        title: String(r.title ?? ''),
        artist: String(r.artist ?? ''),
        album: r.album ? String(r.album) : '',
        genre: r.genre ? String(r.genre) : '',
        bpmAnalyzed: Number(r.bpmAnalyzed ?? 0),
        length: Number(r.length ?? 0),
        path: String(r.path ?? ''),
        key: r.key !== null && r.key !== undefined ? Number(r.key) : null,
        quickCues: qc,
        full_path: String(r.path ?? ''),
        sample_rate: 44100.0,
      };
    });
  }

  playlists(): PlaylistRow[] {
    const rows = this.queryAll(`
      SELECT id, title, parentListId, nextListId
      FROM Playlist
    `);
    const countRows = this.queryAll(`
      SELECT listId, COUNT(*) AS cnt FROM PlaylistEntity GROUP BY listId
    `);
    const counts = new Map<number, number>();
    for (const c of countRows) {
      counts.set(Number(c.listId), Number(c.cnt));
    }

    const items: PlaylistRow[] = rows.map((r) => ({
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
        if (this.dbDirHandle && bakEntry) {
          try {
            const bakHandle = await this.dbDirHandle.getFileHandle(bakEntry.filename, {
              create: true,
            });
            const bakWritable = await bakHandle.createWritable();
            await bakWritable.write(new Blob([new Uint8Array(bakEntry.bytes)]));
            await bakWritable.close();
          } catch {
            // Backup inside Database2 is optional if write permission was only for m.db
          }
        }
        const writable = await this.fileHandle.createWritable();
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

  deleteTracks(trackIds: number[]): { deleted: number; backup: string | null } {
    const ids = trackIds.map((i) => Math.trunc(i));
    if (!ids.length) return { deleted: 0, backup: null };
    const bak = this.backup();
    this.db.run('BEGIN');
    try {
      for (let start = 0; start < ids.length; start += 500) {
        const chunk = ids.slice(start, start + 500);
        const q = chunk.map(() => '?').join(',');
        try {
          this.db.run(`DELETE FROM PlaylistEntity WHERE trackId IN (${q})`, chunk);
        } catch {
          // table may not exist in minimal DBs
        }
        try {
          this.db.run(`DELETE FROM PreparelistEntity WHERE trackId IN (${q})`, chunk);
        } catch {
          // optional table
        }
        this.db.run(`DELETE FROM PerformanceData WHERE trackId IN (${q})`, chunk);
        this.db.run(`DELETE FROM Track WHERE id IN (${q})`, chunk);
      }
      this.db.run('COMMIT');
      this.dirty = true;
      return { deleted: ids.length, backup: bak };
    } catch (e) {
      this.db.run('ROLLBACK');
      throw e;
    }
  }

  deletePlaylists(listIds: number[]): { deleted: number; backup: string | null } {
    const wanted = listIds.map((i) => Math.trunc(i));
    if (!wanted.length) return { deleted: 0, backup: null };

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
      this.db.run('COMMIT');
      this.dirty = true;
      return { deleted: doomed.size, backup: bak };
    } catch (e) {
      this.db.run('ROLLBACK');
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
}
