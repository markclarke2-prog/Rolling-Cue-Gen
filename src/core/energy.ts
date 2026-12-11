/**
 * Faithful TypeScript port of energy.py using Web Audio API:
 * Decodes audio start-to-finish into 3 frequency bands:
 *   - full mix
 *   - low (< 150 Hz cascaded 2x lowpass, matching ffmpeg lowpass=f=150,lowpass=f=150)
 *   - high (> 3000 Hz highpass, matching ffmpeg highpass=f=3000)
 * Computes 250ms RMS windows and -60 dBFS silence edges.
 */

export const HOP_SECONDS = 0.25;
export const SAMPLE_RATE = 8000;
export const SILENCE = 0.001; // -60 dBFS in normalized [-1, 1] float PCM

export interface BandCurves {
  hop: number;
  full: number[];
  low: number[];
  high: number[];
  first: number;
  last: number;
  tempoFps?: number;
  tempoEnv?: Float32Array;
}

const bandCache = new Map<string, BandCurves>();

function getAudioContext(): AudioContext {
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  return new Ctx();
}

function rmsWindows(pcm: Float32Array, n: number): number[] {
  const rms: number[] = [];
  for (let i = 0; i < pcm.length; i += n) {
    const end = Math.min(pcm.length, i + n);
    const len = end - i;
    if (len < Math.floor(n / 4)) break;
    let sq = 0;
    for (let j = i; j < end; j++) {
      const v = pcm[j];
      sq += v * v;
    }
    rms.push(Math.sqrt(sq / len));
  }
  return rms;
}

function soundEdges(pcm: Float32Array, n: number, count: number): [number, number] {
  const isLoud = (w: number) => {
    const start = w * n;
    const end = Math.min(pcm.length, (w + 1) * n);
    if (end <= start) return false;
    let peak = 0;
    for (let i = start; i < end; i++) {
      const a = Math.abs(pcm[i]);
      if (a > peak) peak = a;
    }
    return peak >= SILENCE;
  };
  let first = 0;
  for (let w = 0; w < count; w++) {
    if (isLoud(w)) {
      first = w;
      break;
    }
  }
  let last = count - 1;
  for (let w = count - 1; w >= first; w--) {
    if (isLoud(w)) {
      last = w;
      break;
    }
  }
  return [first, last];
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

async function filterBand(
  mono: Float32Array,
  sampleRate: number,
  type: 'low' | 'high'
): Promise<Float32Array> {
  const len = mono.length;
  const offline = new OfflineAudioContext(1, len, sampleRate);
  const srcBuffer = offline.createBuffer(1, len, sampleRate);
  srcBuffer.copyToChannel(new Float32Array(mono), 0);

  const src = offline.createBufferSource();
  src.buffer = srcBuffer;

  if (type === 'low') {
    const f1 = offline.createBiquadFilter();
    f1.type = 'lowpass';
    f1.frequency.value = 150;
    const f2 = offline.createBiquadFilter();
    f2.type = 'lowpass';
    f2.frequency.value = 150;
    src.connect(f1);
    f1.connect(f2);
    f2.connect(offline.destination);
  } else {
    const f1 = offline.createBiquadFilter();
    f1.type = 'highpass';
    f1.frequency.value = 3000;
    src.connect(f1);
    f1.connect(offline.destination);
  }

  src.start(0);
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0);
}

/**
 * Resample an arbitrary AudioBuffer to SAMPLE_RATE (8 kHz) mono for fast 3-band analysis.
 */
async function resampleTo8kMono(audioBuffer: AudioBuffer): Promise<Float32Array> {
  if (audioBuffer.sampleRate === SAMPLE_RATE && audioBuffer.numberOfChannels === 1) {
    return audioBuffer.getChannelData(0);
  }
  const targetLen = Math.max(1, Math.round(audioBuffer.duration * SAMPLE_RATE));
  const offline = new OfflineAudioContext(1, targetLen, SAMPLE_RATE);
  const src = offline.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0);
}

export async function readBandsFromAudioBuffer(
  audioBuffer: AudioBuffer,
  hop = HOP_SECONDS
): Promise<BandCurves | null> {
  const mono = await resampleTo8kMono(audioBuffer);
  const n = Math.floor(SAMPLE_RATE * hop);
  if (n < 2) return null;

  const full = rmsWindows(mono, n);
  if (!full.length || Math.max(...full) <= 0) return null;

  const [lowPcm, highPcm] = await Promise.all([
    filterBand(mono, SAMPLE_RATE, 'low'),
    filterBand(mono, SAMPLE_RATE, 'high'),
  ]);
  const low = rmsWindows(lowPcm, n);
  const high = rmsWindows(highPcm, n);
  const [w0, w1] = soundEdges(mono, n, full.length);

  // Fast 100 Hz (10 ms) onset RMS envelope for Fluid Beatgrid drift detection without re-decoding
  const tempoFps = 100;
  const tempoStep = Math.max(1, Math.floor(SAMPLE_RATE / tempoFps));
  const tempoLen = Math.floor(mono.length / tempoStep);
  const tempoEnv = new Float32Array(tempoLen);
  for (let f = 0; f < tempoLen; f++) {
    const start = f * tempoStep;
    const end = Math.min(mono.length, start + tempoStep);
    let sq = 0;
    for (let i = start; i < end; i++) sq += mono[i] * mono[i];
    tempoEnv[f] = Math.sqrt(sq / Math.max(1, end - start));
  }

  return {
    hop,
    full,
    low,
    high,
    first: w0 * hop,
    last: (w1 + 1) * hop,
    tempoFps,
    tempoEnv,
  };
}

export async function decodeAudioBlob(blob: Blob): Promise<AudioBuffer> {
  const ctx = getAudioContext();
  try {
    const buf = await blob.arrayBuffer();
    return await ctx.decodeAudioData(buf);
  } finally {
    await ctx.close().catch(() => {});
  }
}

export async function readBandsFromBlob(
  key: string,
  blob: Blob,
  hop = HOP_SECONDS
): Promise<[number, number][] | null> {
  const cached = bandCache.get(key);
  if (cached) {
    const peak = Math.max(...cached.full);
    return cached.full.map((v, i) => [i * hop, Math.min(1.0, v / peak)]);
  }
  const audioBuffer = await decodeAudioBlob(blob);
  const bands = await readBandsFromAudioBuffer(audioBuffer, hop);
  if (!bands) return null;
  if (bandCache.size >= 32) {
    const firstKey = bandCache.keys().next().value;
    if (firstKey !== undefined) bandCache.delete(firstKey);
  }
  bandCache.set(key, bands);
  const peak = Math.max(...bands.full);
  return bands.full.map((v, i) => [i * hop, Math.min(1.0, v / peak)]);
}

export async function curveFromAudioBuffer(
  key: string,
  audioBuffer: AudioBuffer,
  hop = HOP_SECONDS
): Promise<[number, number][] | null> {
  const bands = await readBandsFromAudioBuffer(audioBuffer, hop);
  if (!bands) return null;
  if (bandCache.size >= 32) {
    const firstKey = bandCache.keys().next().value;
    if (firstKey !== undefined) bandCache.delete(firstKey);
  }
  bandCache.set(key, bands);
  const peak = Math.max(...bands.full);
  return bands.full.map((v, i) => [i * hop, Math.min(1.0, v / peak)]);
}

export function bandsForTrack(key: string): BandCurves | undefined {
  return bandCache.get(key);
}

export function clearBandCache(): void {
  bandCache.clear();
}

export { downmixMono };
