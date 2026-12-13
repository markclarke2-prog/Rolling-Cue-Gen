/**
 * Faithful TypeScript port of library_import.py:
 * Probes audio metadata (ID3v2 / FLAC / WAV / AIFF / M4A / OGG + Web Audio duration)
 * and inserts Track + PerformanceData rows into Engine DJ's SQLite m.db.
 */

import {
  EngineLibrary,
  buildBeatData,
  buildTrackData,
  emptyCues,
  encodeQuickCues,
} from './engineLib';
import { estimateBpmAndDownbeatFromAudio } from './djayPro';
import { decodeAudioBlob } from './energy';

export const SUPPORTED_EXTS = [
  '.mp3',
  '.flac',
  '.wav',
  '.m4a',
  '.aac',
  '.ogg',
  '.aiff',
  '.aif',
];

export interface ProbedAudio {
  sample_rate: number;
  length: number;
  bpm: number | null;
  originSamples?: number;
  title: string | null;
  artist: string | null;
  album: string | null;
  genre: string | null;
  bitrate: number;
  channels: number;
}

function parseBpm(raw: string | null): number | null {
  if (!raw) return null;
  const f = parseFloat(raw.trim().replace(',', '.'));
  if (Number.isNaN(f) || f < 20 || f > 400) return null;
  return f;
}

function decodeTextFrame(bytes: Uint8Array): string | null {
  if (!bytes.length) return null;
  const enc = bytes[0];
  const body = bytes.subarray(1);
  let text = '';
  try {
    if (enc === 0) {
      text = new TextDecoder('iso-8859-1').decode(body);
    } else if (enc === 1) {
      text = new TextDecoder('utf-16').decode(body);
    } else if (enc === 2) {
      text = new TextDecoder('utf-16be').decode(body);
    } else {
      text = new TextDecoder('utf-8').decode(body);
    }
  } catch {
    text = new TextDecoder('utf-8').decode(body);
  }
  const clean = text.replace(/\0+$/, '').trim();
  return clean || null;
}

function readId3v2(bytes: Uint8Array): Partial<ProbedAudio> {
  const out: Partial<ProbedAudio> = {};
  if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) {
    return out;
  }
  const version = bytes[3];
  const tagSize =
    ((bytes[6] & 0x7f) << 21) |
    ((bytes[7] & 0x7f) << 14) |
    ((bytes[8] & 0x7f) << 7) |
    (bytes[9] & 0x7f);
  const limit = Math.min(bytes.length, 10 + tagSize);
  let pos = 10;
  if (bytes[5] & 0x40 && pos + 4 <= limit) {
    // skip extended header
    const extSize =
      version === 4
        ? ((bytes[pos] & 0x7f) << 21) |
          ((bytes[pos + 1] & 0x7f) << 14) |
          ((bytes[pos + 2] & 0x7f) << 7) |
          (bytes[pos + 3] & 0x7f)
        : (bytes[pos] << 24) |
          (bytes[pos + 1] << 16) |
          (bytes[pos + 2] << 8) |
          bytes[pos + 3];
    pos += Math.max(4, extSize);
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (pos + 10 <= limit) {
    const id = String.fromCharCode(
      bytes[pos],
      bytes[pos + 1],
      bytes[pos + 2],
      bytes[pos + 3]
    );
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const size =
      version === 4
        ? ((bytes[pos + 4] & 0x7f) << 21) |
          ((bytes[pos + 5] & 0x7f) << 14) |
          ((bytes[pos + 6] & 0x7f) << 7) |
          (bytes[pos + 7] & 0x7f)
        : dv.getUint32(pos + 4, false);
    pos += 10;
    if (size <= 0 || pos + size > limit) break;
    const frame = bytes.subarray(pos, pos + size);
    if (id === 'TIT2') out.title = decodeTextFrame(frame);
    else if (id === 'TPE1') out.artist = decodeTextFrame(frame);
    else if (id === 'TALB') out.album = decodeTextFrame(frame);
    else if (id === 'TCON') out.genre = decodeTextFrame(frame);
    else if (id === 'TBPM') out.bpm = parseBpm(decodeTextFrame(frame));
    pos += size;
  }
  return out;
}

export async function probeAudioFile(file: File): Promise<ProbedAudio> {
  const info: ProbedAudio = {
    sample_rate: 44100,
    length: 0,
    bpm: null,
    title: null,
    artist: null,
    album: null,
    genre: null,
    bitrate: 0,
    channels: 2,
  };

  try {
    const headSlice = new Uint8Array(await file.slice(0, Math.min(file.size, 512 * 1024)).arrayBuffer());
    const id3 = readId3v2(headSlice);
    Object.assign(info, id3);
  } catch {
    // ignore tag parse failures
  }

  // Try parsing filename "Artist - Title.ext" if tags missing
  const baseName = file.name.replace(/\.[^.]+$/, '');
  if (!info.title && baseName.includes(' - ')) {
    const parts = baseName.split(' - ');
    if (!info.artist) info.artist = parts[0].trim();
    info.title = parts.slice(1).join(' - ').trim();
  }
  if (!info.title) {
    info.title = baseName;
  }

  try {
    const audioBuf = await decodeAudioBlob(file);
    info.sample_rate = audioBuf.sampleRate || 44100;
    info.length = audioBuf.duration || 0;
    info.channels = audioBuf.numberOfChannels || 2;
    if (info.length > 0) {
      info.bitrate = Math.round((file.size * 8) / info.length / 1000);
      const gridEst = estimateBpmAndDownbeatFromAudio(audioBuf, info.bpm);
      if (!info.bpm && gridEst.bpm > 0) {
        info.bpm = gridEst.bpm;
      }
      info.originSamples = gridEst.originSamples;
    }
  } catch {
    // Fallback if browser cannot decode format
  }

  return info;
}

function normPath(p: string): string {
  return (p || '').replace(/\\/g, '/').toLowerCase();
}

export interface ImportResult {
  path: string;
  status: string;
  trackId: number | null;
  file?: File;
}

export async function addFilesToLibrary(
  lib: EngineLibrary,
  files: File[],
  defaultBpm = 128,
  progress?: (done: number, total: number, name: string) => void,
  shouldStop?: () => boolean
): Promise<{ results: ImportResult[]; backup: string | null }> {
  const results: ImportResult[] = [];
  const existing = new Map<string, number>();

  const stmt = lib.db.prepare('SELECT id, path FROM Track');
  while (stmt.step()) {
    const r = stmt.getAsObject();
    existing.set(normPath(String(r.path ?? '')), Number(r.id));
  }
  stmt.free();

  const toAdd: File[] = [];
  for (const f of files) {
    const rel = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
    if (existing.has(normPath(rel))) {
      results.push({
        path: rel,
        status: 'already in library',
        trackId: existing.get(normPath(rel)) ?? null,
      });
    } else {
      toAdd.push(f);
    }
  }

  if (!toAdd.length) {
    return { results, backup: null };
  }

  const backup = lib.backup();
  const colsRes = lib.db.exec('PRAGMA table_info(Track)');
  const trackCols = new Set<string>(
    colsRes.length ? colsRes[0].values.map((v) => String(v[1])) : []
  );
  const pdColsRes = lib.db.exec('PRAGMA table_info(PerformanceData)');
  const pdCols = new Set<string>(
    pdColsRes.length ? pdColsRes[0].values.map((v) => String(v[1])) : []
  );

  const total = toAdd.length;
  for (let i = 0; i < toAdd.length; i++) {
    if (shouldStop && shouldStop()) break;
    const f = toAdd[i];
    const rel = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
    if (progress) progress(i, total, f.name);

    try {
      const info = await probeAudioFile(f);
      const sampleRate = Math.trunc(info.sample_rate || 44100);
      const seconds = Number(info.length || 0);
      if (seconds <= 0) {
        throw new Error("could not read the file's length");
      }
      const lengthSamples = Math.round(seconds * sampleRate);
      const bpm = info.bpm || defaultBpm || 128.0;
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      const now = Math.floor(Date.now() / 1000);

      lib.db.run('BEGIN');
      try {
        const row: Record<string, string | number | Uint8Array | null> = {
          playOrder: null,
          length: Math.round(seconds),
          bpm: Math.round(bpm),
          year: null,
          path: rel,
          filename: f.name,
          bitrate: info.bitrate || 0,
          bpmAnalyzed: bpm,
          albumArtId: 1,
          fileBytes: f.size,
          title: info.title || f.name.replace(/\.[^.]+$/, ''),
          artist: info.artist,
          album: info.album,
          genre: info.genre,
          comment: null,
          label: null,
          composer: null,
          remixer: null,
          key: null,
          rating: 0,
          albumArt: null,
          timeLastPlayed: null,
          isPlayed: 0,
          fileType: ext,
          isAnalyzed: 1,
          dateCreated: now,
          dateAdded: now,
          isAvailable: 1,
          isMetadataOfPackedTrackChanged: 0,
          isPerfomanceDataOfPackedTrackChanged: 0,
          playedIndicator: 0,
          isMetadataImported: 0,
          pdbImportKey: null,
          streamingSource: 0,
          uri: null,
          isBeatGridLocked: 0,
          originDatabaseUuid: null,
          originTrackId: null,
          streamingFlags: 0,
          explicitLyrics: 0,
          lastEditTime: now,
          albumArtSourceHash: null,
        };
        const keys = Object.keys(row).filter((k) => trackCols.has(k));
        lib.db.run(
          `INSERT INTO Track (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
          keys.map((k) => row[k])
        );
        const idRes = lib.db.exec('SELECT last_insert_rowid()');
        const tid = Number(idRes[0].values[0][0]);

        const pd: Record<string, string | number | Uint8Array | null> = {
          trackId: tid,
          trackData: buildTrackData(sampleRate, lengthSamples),
          overviewWaveFormData: null,
          beatData: buildBeatData(sampleRate, lengthSamples, bpm, info.originSamples || 0),
          quickCues: encodeQuickCues(emptyCues(), -1.0, 0),
          loops: new Uint8Array(0),
          thirdPartySourceId: null,
          activeOnLoadLoops: 0,
        };
        const pdKeys = Object.keys(pd).filter((k) => pdCols.has(k));
        lib.db.run(
          `INSERT OR REPLACE INTO PerformanceData (${pdKeys.join(',')}) VALUES (${pdKeys.map(() => '?').join(',')})`,
          pdKeys.map((k) => pd[k])
        );
        lib.db.run('COMMIT');
        lib.dirty = true;
        results.push({ path: rel, status: 'added', trackId: tid, file: f });
      } catch (e) {
        lib.db.run('ROLLBACK');
        throw e;
      }
    } catch (e) {
      results.push({
        path: rel,
        status: `failed: ${e instanceof Error ? e.message : String(e)}`,
        trackId: null,
      });
    }

    if (progress) progress(i + 1, total, f.name);
  }

  return { results, backup };
}
