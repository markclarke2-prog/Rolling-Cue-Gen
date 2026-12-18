/**
 * Persistent BandCurves storage across reloads using IndexedDB (browser/PWA)
 * and disk JSON cache inside Electron userData (desktop app).
 */

import type { BandCurves } from './energy';
import {
  isDesktopApp,
  readDesktopBandsCache,
  writeDesktopBandsCache,
} from './libraryLocator';

const DB_NAME = 'rollin-cue-audio-cache';
const STORE_NAME = 'bands';
const DB_VERSION = 1;
const MAX_IDB_ENTRIES = 350;

export interface SerializedBandCurves {
  version: 2;
  key: string;
  updatedAt: number;
  hop: number;
  durationSec?: number;
  full: number[];
  low: number[];
  mid?: number[];
  high: number[];
  first: number;
  last: number;
  tempoFps?: number;
  tempoEnv?: number[];
  tempoLowEnv?: number[];
  waveFps?: number;
  wavePeak?: number[];
  waveLow?: number[];
  waveMid?: number[];
  waveHigh?: number[];
}

function roundArr(arr: ArrayLike<number> | undefined, digits = 4): number[] | undefined {
  if (!arr || !arr.length) return undefined;
  const factor = Math.pow(10, digits);
  const out = new Array<number>(arr.length);
  for (let i = 0; i < arr.length; i++) {
    const v = Number(arr[i] || 0);
    out[i] = Math.round(v * factor) / factor;
  }
  return out;
}

export function serializeBandCurves(key: string, bands: BandCurves): SerializedBandCurves {
  return {
    version: 2,
    key,
    updatedAt: Date.now(),
    hop: bands.hop,
    durationSec: bands.durationSec,
    full: roundArr(bands.full, 5) || [],
    low: roundArr(bands.low, 5) || [],
    mid: roundArr(bands.mid, 5),
    high: roundArr(bands.high, 5) || [],
    first: bands.first,
    last: bands.last,
    tempoFps: bands.tempoFps,
    tempoEnv: roundArr(bands.tempoEnv, 4),
    tempoLowEnv: roundArr(bands.tempoLowEnv, 4),
    waveFps: bands.waveFps,
    wavePeak: roundArr(bands.wavePeak, 4),
    waveLow: roundArr(bands.waveLow, 4),
    waveMid: roundArr(bands.waveMid, 4),
    waveHigh: roundArr(bands.waveHigh, 4),
  };
}

export function deserializeBandCurves(raw: unknown): BandCurves | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<SerializedBandCurves>;
  if (r.version !== 2 || !Array.isArray(r.full) || !r.full.length || typeof r.hop !== 'number') {
    return null;
  }
  return {
    hop: r.hop,
    durationSec: r.durationSec,
    full: r.full.map(Number),
    low: Array.isArray(r.low) ? r.low.map(Number) : [],
    mid: Array.isArray(r.mid) ? r.mid.map(Number) : undefined,
    high: Array.isArray(r.high) ? r.high.map(Number) : [],
    first: typeof r.first === 'number' ? r.first : 0,
    last: typeof r.last === 'number' ? r.last : 0,
    tempoFps: r.tempoFps,
    tempoEnv: Array.isArray(r.tempoEnv) ? new Float32Array(r.tempoEnv) : undefined,
    tempoLowEnv: Array.isArray(r.tempoLowEnv) ? new Float32Array(r.tempoLowEnv) : undefined,
    waveFps: r.waveFps,
    wavePeak: Array.isArray(r.wavePeak) ? new Float32Array(r.wavePeak) : undefined,
    waveLow: Array.isArray(r.waveLow) ? new Float32Array(r.waveLow) : undefined,
    waveMid: Array.isArray(r.waveMid) ? new Float32Array(r.waveMid) : undefined,
    waveHigh: Array.isArray(r.waveHigh) ? new Float32Array(r.waveHigh) : undefined,
  };
}

function openAudioCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function readPersistentBands(key: string): Promise<BandCurves | null> {
  if (!key) return null;
  if (isDesktopApp()) {
    try {
      const raw = await readDesktopBandsCache(key);
      const parsed = deserializeBandCurves(raw);
      if (parsed) return parsed;
    } catch {
      // fall through to IndexedDB
    }
  }
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await openAudioCacheDb();
    const record = await new Promise<unknown>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
    db.close();
    return deserializeBandCurves(record);
  } catch {
    return null;
  }
}

export async function writePersistentBands(key: string, bands: BandCurves): Promise<void> {
  if (!key || !bands.full.length) return;
  const serialized = serializeBandCurves(key, bands);
  if (isDesktopApp()) {
    await writeDesktopBandsCache(key, serialized).catch(() => {});
  }
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openAudioCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(serialized);
      // Trim oldest entries when store grows large
      const countReq = store.count();
      countReq.onsuccess = () => {
        if (countReq.result > MAX_IDB_ENTRIES) {
          const idx = store.index('updatedAt');
          let toDelete = countReq.result - MAX_IDB_ENTRIES;
          idx.openCursor().onsuccess = (ev) => {
            const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
            if (cursor && toDelete > 0) {
              store.delete(cursor.primaryKey);
              toDelete--;
              cursor.continue();
            }
          };
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // ignore storage quota errors
  }
}

export async function clearPersistentBands(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openAudioCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // ignore
  }
}
