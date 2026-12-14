/**
 * Faithful TypeScript audio band & high-resolution waveform analyzer using Web Audio API:
 * - Reuses a single shared AudioContext across decodes (no per-track context leaks)
 * - Offloads heavy 8 kHz 3-band filtering, RMS curves, 100 Hz onset envelopes, and
 *   60 Hz waveform frame calculations to a background Web Worker
 * - Hydrates and persists BandCurves in LRU memory (200 tracks) + IndexedDB / Electron disk cache
 */

import type { DecodedOverviewWaveform } from './engineLib';
import {
  clearPersistentBands,
  readPersistentBands,
  writePersistentBands,
} from './audioCache';
import {
  computeBandsSync,
  type EnergyWorkerRequest,
  type EnergyWorkerResponse,
} from './energyWorker';

export const HOP_SECONDS = 0.25;
export const SAMPLE_RATE = 8000;
export const SILENCE = 0.001; // -60 dBFS in normalized [-1, 1] float PCM

export interface BandCurves {
  hop: number;
  durationSec?: number;
  full: number[];
  low: number[];
  mid?: number[];
  high: number[];
  first: number;
  last: number;
  tempoFps?: number;
  tempoEnv?: Float32Array;
  tempoLowEnv?: Float32Array;
  waveFps?: number;
  wavePeak?: Float32Array;
  waveLow?: Float32Array;
  waveMid?: Float32Array;
  waveHigh?: Float32Array;
}

const MAX_MEMORY_CACHE = 200;
const bandCache = new Map<string, BandCurves>();

function cacheSet(key: string, bands: BandCurves): void {
  if (bandCache.has(key)) {
    bandCache.delete(key);
  } else if (bandCache.size >= MAX_MEMORY_CACHE) {
    const oldestKey = bandCache.keys().next().value;
    if (oldestKey !== undefined) bandCache.delete(oldestKey);
  }
  bandCache.set(key, bands);
}

function cacheGet(key: string): BandCurves | undefined {
  const existing = bandCache.get(key);
  if (!existing) return undefined;
  // Promote to MRU tail
  bandCache.delete(key);
  bandCache.set(key, existing);
  return existing;
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext {
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
    return sharedAudioCtx;
  }
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  sharedAudioCtx = new Ctx();
  return sharedAudioCtx;
}

let dspWorker: Worker | null = null;
let dspWorkerUnavailable = false;
let workerJobSeq = 1;
const pendingWorkerJobs = new Map<
  number,
  {
    resolve: (res: EnergyWorkerResponse) => void;
    reject: (err: Error) => void;
  }
>();

function getDspWorker(): Worker | null {
  if (dspWorkerUnavailable || typeof Worker === 'undefined') return null;
  if (dspWorker) return dspWorker;
  try {
    dspWorker = new Worker(new URL('./energyWorker.ts', import.meta.url), {
      type: 'module',
    });
    dspWorker.onmessage = (ev: MessageEvent<EnergyWorkerResponse>) => {
      const msg = ev.data;
      if (!msg || typeof msg.id !== 'number') return;
      const pending = pendingWorkerJobs.get(msg.id);
      if (!pending) return;
      pendingWorkerJobs.delete(msg.id);
      pending.resolve(msg);
    };
    dspWorker.onerror = () => {
      dspWorkerUnavailable = true;
      for (const [, p] of pendingWorkerJobs) {
        p.reject(new Error('DSP worker error'));
      }
      pendingWorkerJobs.clear();
      try {
        dspWorker?.terminate();
      } catch {
        // ignore
      }
      dspWorker = null;
    };
    return dspWorker;
  } catch {
    dspWorkerUnavailable = true;
    return null;
  }
}

async function runWorkerDsp(
  req: Omit<EnergyWorkerRequest, 'id'>,
  transferables: ArrayBuffer[]
): Promise<EnergyWorkerResponse> {
  const worker = getDspWorker();
  if (!worker) {
    return computeBandsSync({ ...req, id: 0 }).response;
  }
  const id = workerJobSeq++;
  try {
    return await new Promise<EnergyWorkerResponse>((resolve, reject) => {
      pendingWorkerJobs.set(id, { resolve, reject });
      worker.postMessage({ ...req, id } satisfies EnergyWorkerRequest, transferables);
    });
  } catch {
    return computeBandsSync({ ...req, id: 0 }).response;
  }
}

function peakFramesFromAudioBuffer(audioBuffer: AudioBuffer, fps: number): Float32Array {
  const sr = audioBuffer.sampleRate || 44100;
  const totalFrames = Math.max(1, Math.ceil(audioBuffer.duration * fps));
  const out = new Float32Array(totalFrames);
  const chCount = audioBuffer.numberOfChannels;
  const len = audioBuffer.length;
  const chData: Float32Array[] = [];
  for (let c = 0; c < chCount; c++) {
    chData.push(audioBuffer.getChannelData(c));
  }
  for (let f = 0; f < totalFrames; f++) {
    const start = Math.floor((f / fps) * sr);
    const end = Math.min(len, Math.max(start + 1, Math.floor(((f + 1) / fps) * sr)));
    let peak = 0;
    for (let c = 0; c < chCount; c++) {
      const data = chData[c];
      for (let i = start; i < end; i++) {
        const a = Math.abs(data[i]);
        if (a > peak) peak = a;
      }
    }
    out[f] = peak;
  }
  return out;
}

function downmixMono(buffer: AudioBuffer): Float32Array {
  const len = buffer.length;
  const ch = buffer.numberOfChannels;
  const mono = new Float32Array(len);
  for (let c = 0; c < ch; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < len; i++) {
      mono[i] += data[i] / ch;
    }
  }
  return mono;
}

/**
 * Resample an arbitrary AudioBuffer to SAMPLE_RATE (8 kHz) mono for fast 3-band analysis.
 */
async function resampleTo8kMono(audioBuffer: AudioBuffer): Promise<Float32Array> {
  if (audioBuffer.sampleRate === SAMPLE_RATE && audioBuffer.numberOfChannels === 1) {
    return new Float32Array(audioBuffer.getChannelData(0));
  }
  if (typeof OfflineAudioContext !== 'undefined') {
    const targetLen = Math.max(1, Math.round(audioBuffer.duration * SAMPLE_RATE));
    const offline = new OfflineAudioContext(1, targetLen, SAMPLE_RATE);
    const src = offline.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return new Float32Array(rendered.getChannelData(0));
  }
  const rawMono = downmixMono(audioBuffer);
  const ratio = audioBuffer.sampleRate / SAMPLE_RATE;
  const outLen = Math.max(1, Math.floor(rawMono.length / ratio));
  const resampled = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    resampled[i] = rawMono[Math.min(rawMono.length - 1, Math.floor(i * ratio))];
  }
  return resampled;
}

export async function readBandsFromAudioBuffer(
  audioBuffer: AudioBuffer,
  hop = HOP_SECONDS
): Promise<BandCurves | null> {
  const mono = await resampleTo8kMono(audioBuffer);
  const wavePeak = peakFramesFromAudioBuffer(audioBuffer, 60);

  // Copy/slice backing buffers cleanly for transferable posting to the Web Worker
  const monoTransfer = mono.slice().buffer;
  const peakTransfer = wavePeak.slice().buffer;

  const res = await runWorkerDsp(
    {
      mono: monoTransfer,
      wavePeak: peakTransfer,
      durationSec: audioBuffer.duration,
      sampleRate: SAMPLE_RATE,
      hop,
      silenceThreshold: SILENCE,
    },
    [monoTransfer, peakTransfer]
  );

  if (!res.ok || !res.full || !res.low || !res.high) {
    return null;
  }

  return {
    hop,
    durationSec: audioBuffer.duration,
    full: res.full,
    low: res.low,
    mid: res.mid,
    high: res.high,
    first: res.first ?? 0,
    last: res.last ?? audioBuffer.duration,
    tempoFps: res.tempoFps,
    tempoEnv: res.tempoEnv ? new Float32Array(res.tempoEnv) : undefined,
    tempoLowEnv: res.tempoLowEnv ? new Float32Array(res.tempoLowEnv) : undefined,
    waveFps: res.waveFps,
    wavePeak: res.wavePeak ? new Float32Array(res.wavePeak) : wavePeak,
    waveLow: res.waveLow ? new Float32Array(res.waveLow) : undefined,
    waveMid: res.waveMid ? new Float32Array(res.waveMid) : undefined,
    waveHigh: res.waveHigh ? new Float32Array(res.waveHigh) : undefined,
  };
}

/**
 * Converts Engine DJ PerformanceData.overviewWaveFormData into normalized BandCurves
 * when the underlying audio file has not been decoded locally yet.
 */
export function bandsFromOverviewWaveform(
  ov: DecodedOverviewWaveform | null | undefined,
  sampleRate: number,
  durationSec: number
): BandCurves | null {
  if (!ov || !ov.entries || ov.entries < 8) return null;
  const sr = sampleRate > 0 ? sampleRate : 44100;
  const entrySec = ov.samplesPerEntry / sr;
  const totalSec = durationSec > 0 ? durationSec : ov.entries * entrySec;
  if (entrySec <= 0 || totalSec <= 0) return null;

  const waveFps = 1 / entrySec;
  const wavePeak = new Float32Array(ov.entries);
  const waveLow = new Float32Array(ov.entries);
  const waveMid = new Float32Array(ov.entries);
  const waveHigh = new Float32Array(ov.entries);
  for (let i = 0; i < ov.entries; i++) {
    const l = ov.low[i] || 0;
    const m = ov.mid[i] || 0;
    const h = ov.high[i] || 0;
    waveLow[i] = l;
    waveMid[i] = m;
    waveHigh[i] = h;
    wavePeak[i] = Math.min(1, Math.max(l, m, h, (l * 0.45 + m * 0.35 + h * 0.2) * 1.15));
  }

  // Resample to 0.25s HOP_SECONDS for TrackSense/Structure compatibility
  const hop = HOP_SECONDS;
  const count = Math.max(1, Math.floor(totalSec / hop));
  const full: number[] = new Array(count).fill(0);
  const low: number[] = new Array(count).fill(0);
  const mid: number[] = new Array(count).fill(0);
  const high: number[] = new Array(count).fill(0);
  for (let w = 0; w < count; w++) {
    const i0 = Math.max(0, Math.floor((w * hop) / entrySec));
    const i1 = Math.min(ov.entries, Math.max(i0 + 1, Math.floor(((w + 1) * hop) / entrySec)));
    let sf = 0;
    let sl = 0;
    let sm = 0;
    let sh = 0;
    for (let i = i0; i < i1; i++) {
      sf += wavePeak[i];
      sl += waveLow[i];
      sm += waveMid[i];
      sh += waveHigh[i];
    }
    const len = Math.max(1, i1 - i0);
    full[w] = sf / len;
    low[w] = sl / len;
    mid[w] = sm / len;
    high[w] = sh / len;
  }

  return {
    hop,
    durationSec: totalSec,
    full,
    low,
    mid,
    high,
    first: 0,
    last: totalSec,
    waveFps,
    wavePeak,
    waveLow,
    waveMid,
    waveHigh,
  };
}

export async function decodeAudioBlob(blob: Blob): Promise<AudioBuffer> {
  const ctx = getAudioContext();
  const buf = await blob.arrayBuffer();
  return await ctx.decodeAudioData(buf);
}

export async function hydrateBandCache(key: string): Promise<BandCurves | null> {
  const mem = cacheGet(key);
  if (mem) return mem;
  const stored = await readPersistentBands(key);
  if (stored) {
    cacheSet(key, stored);
    return stored;
  }
  return null;
}

function toCurve(bands: BandCurves, hop: number): [number, number][] {
  let maxVal = 0;
  for (let i = 0; i < bands.full.length; i++) {
    if (bands.full[i] > maxVal) maxVal = bands.full[i];
  }
  const peak = maxVal || 1;
  return bands.full.map((v, i) => [i * hop, Math.min(1.0, v / peak)]);
}

export async function readBandsFromBlob(
  key: string,
  blob: Blob,
  hop = HOP_SECONDS
): Promise<[number, number][] | null> {
  const existing = await hydrateBandCache(key);
  if (existing) {
    return toCurve(existing, hop);
  }
  const audioBuffer = await decodeAudioBlob(blob);
  const bands = await readBandsFromAudioBuffer(audioBuffer, hop);
  if (!bands) return null;
  cacheSet(key, bands);
  void writePersistentBands(key, bands);
  return toCurve(bands, hop);
}

export async function curveFromAudioBuffer(
  key: string,
  audioBuffer: AudioBuffer,
  hop = HOP_SECONDS
): Promise<[number, number][] | null> {
  const existing = await hydrateBandCache(key);
  if (existing && existing.wavePeak && existing.tempoEnv) {
    return toCurve(existing, hop);
  }
  const bands = await readBandsFromAudioBuffer(audioBuffer, hop);
  if (!bands) return null;
  cacheSet(key, bands);
  void writePersistentBands(key, bands);
  return toCurve(bands, hop);
}

export function bandsForTrack(key: string): BandCurves | undefined {
  return cacheGet(key);
}

export function clearBandCache(): void {
  bandCache.clear();
  void clearPersistentBands();
}

export { downmixMono };
