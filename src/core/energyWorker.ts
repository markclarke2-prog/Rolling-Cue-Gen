/**
 * Off-main-thread Web Worker DSP analyzer for 8 kHz 3-band filtering,
 * 250ms RMS structural energy curves, 100 Hz onset envelopes, and 60 Hz overview frames.
 */

export interface EnergyWorkerRequest {
  id: number;
  mono: ArrayBuffer;
  wavePeak?: ArrayBuffer;
  durationSec: number;
  sampleRate: number;
  hop: number;
  silenceThreshold: number;
}

export interface EnergyWorkerResponse {
  id: number;
  ok: boolean;
  error?: string;
  durationSec: number;
  hop: number;
  full?: number[];
  low?: number[];
  mid?: number[];
  high?: number[];
  first?: number;
  last?: number;
  tempoFps?: number;
  tempoEnv?: ArrayBuffer;
  tempoLowEnv?: ArrayBuffer;
  waveFps?: number;
  wavePeak?: ArrayBuffer;
  waveLow?: ArrayBuffer;
  waveMid?: ArrayBuffer;
  waveHigh?: ArrayBuffer;
}

function applyBiquad(
  input: Float32Array,
  sampleRate: number,
  type: 'lowpass' | 'highpass',
  freq: number,
  q = Math.SQRT1_2
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(input.length);
  const w0 = (2 * Math.PI * freq) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  if (type === 'lowpass') {
    b0 = (1 - cosW0) / 2;
    b1 = 1 - cosW0;
    b2 = (1 - cosW0) / 2;
  } else {
    b0 = (1 + cosW0) / 2;
    b1 = -(1 + cosW0);
    b2 = (1 + cosW0) / 2;
  }
  const a0 = 1 + alpha;
  const a1 = (-2 * cosW0) / a0;
  const a2 = (1 - alpha) / a0;
  b0 /= a0;
  b1 /= a0;
  b2 /= a0;

  // Direct Form II Transposed for numerical stability
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[i] = y;
  }
  return out;
}

/**
 * Zero-phase 4th-order Butterworth filter (forward + backward pass = 0.0 ms group delay)
 * so kick drum transients and low/mid/high waveform peaks align exactly with audio samples
 * and Engine DJ beatgrid markers.
 */
function applyZeroPhaseBiquad(
  input: Float32Array,
  sampleRate: number,
  type: 'lowpass' | 'highpass',
  freq: number,
  q = Math.SQRT1_2
): Float32Array<ArrayBuffer> {
  const n = input.length;
  const fwd = applyBiquad(input, sampleRate, type, freq, q);
  const rev = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    rev[i] = fwd[n - 1 - i];
  }
  const bwd = applyBiquad(rev, sampleRate, type, freq, q);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = bwd[n - 1 - i];
  }
  return out;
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

function rmsFrames(
  pcm: Float32Array,
  sr: number,
  fps: number,
  durationSec?: number
): Float32Array<ArrayBuffer> {
  const len = pcm.length;
  const dur = durationSec && durationSec > 0 ? durationSec : len / Math.max(1, sr);
  const count = Math.max(1, Math.floor(dur * fps));
  const out = new Float32Array(count);
  for (let f = 0; f < count; f++) {
    // Exact fractional sample boundaries (prevents cumulative floor(sr/fps) timing drift)
    const start = Math.floor((f / fps) * sr);
    const end = Math.min(len, Math.max(start + 1, Math.floor(((f + 1) / fps) * sr)));
    if (start >= len) break;
    let sq = 0;
    for (let i = start; i < end; i++) {
      const v = pcm[i];
      sq += v * v;
    }
    out[f] = Math.sqrt(sq / Math.max(1, end - start));
  }
  return out;
}

function peakFramesMono(pcm: Float32Array, sr: number, durationSec: number, fps: number): Float32Array<ArrayBuffer> {
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));
  const out = new Float32Array(totalFrames);
  const len = pcm.length;
  for (let f = 0; f < totalFrames; f++) {
    const start = Math.floor((f / fps) * sr);
    const end = Math.min(len, Math.max(start + 1, Math.floor(((f + 1) / fps) * sr)));
    let peak = 0;
    for (let i = start; i < end; i++) {
      const a = Math.abs(pcm[i]);
      if (a > peak) peak = a;
    }
    out[f] = peak;
  }
  return out;
}

function soundEdges(
  pcm: Float32Array,
  n: number,
  count: number,
  silenceThreshold: number
): [number, number] {
  const isLoud = (w: number) => {
    const start = w * n;
    const end = Math.min(pcm.length, (w + 1) * n);
    if (end <= start) return false;
    let peak = 0;
    for (let i = start; i < end; i++) {
      const a = Math.abs(pcm[i]);
      if (a > peak) peak = a;
    }
    return peak >= silenceThreshold;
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

export function computeBandsSync(req: EnergyWorkerRequest): {
  response: EnergyWorkerResponse;
  transferables: ArrayBuffer[];
} {
  const mono = new Float32Array(req.mono);
  const sr = req.sampleRate;
  const hop = req.hop;
  const n = Math.floor(sr * hop);
  if (n < 2 || mono.length < 4) {
    return {
      response: {
        id: req.id,
        ok: false,
        error: 'Audio too short for band analysis',
        durationSec: req.durationSec,
        hop,
      },
      transferables: [],
    };
  }

  const full = rmsWindows(mono, n);
  let maxFull = 0;
  for (let i = 0; i < full.length; i++) {
    if (full[i] > maxFull) maxFull = full[i];
  }
  if (!full.length || maxFull <= 0) {
    return {
      response: {
        id: req.id,
        ok: false,
        error: 'Silent audio buffer',
        durationSec: req.durationSec,
        hop,
      },
      transferables: [],
    };
  }

  const lowPcm = applyZeroPhaseBiquad(mono, sr, 'lowpass', 150);
  const midHp = applyZeroPhaseBiquad(mono, sr, 'highpass', 150);
  const midPcm = applyZeroPhaseBiquad(midHp, sr, 'lowpass', 3000);
  const highPcm = applyZeroPhaseBiquad(mono, sr, 'highpass', 3000);

  const low = rmsWindows(lowPcm, n);
  const mid = rmsWindows(midPcm, n);
  const high = rmsWindows(highPcm, n);
  const [w0, w1] = soundEdges(mono, n, full.length, req.silenceThreshold);

  const tempoFps = 200;
  const tempoEnv = rmsFrames(mono, sr, tempoFps, req.durationSec);
  const tempoLowEnv = rmsFrames(lowPcm, sr, tempoFps, req.durationSec);

  const waveFps = 60;
  const wavePeak = req.wavePeak
    ? new Float32Array(req.wavePeak)
    : peakFramesMono(mono, sr, req.durationSec, waveFps);
  const waveLow = rmsFrames(lowPcm, sr, waveFps, req.durationSec);
  const waveMid = rmsFrames(midPcm, sr, waveFps, req.durationSec);
  const waveHigh = rmsFrames(highPcm, sr, waveFps, req.durationSec);

  const transferables: ArrayBuffer[] = [
    tempoEnv.buffer,
    tempoLowEnv.buffer,
    wavePeak.buffer,
    waveLow.buffer,
    waveMid.buffer,
    waveHigh.buffer,
  ];

  return {
    response: {
      id: req.id,
      ok: true,
      durationSec: req.durationSec,
      hop,
      full,
      low,
      mid,
      high,
      first: w0 * hop,
      last: (w1 + 1) * hop,
      tempoFps,
      tempoEnv: tempoEnv.buffer,
      tempoLowEnv: tempoLowEnv.buffer,
      waveFps,
      wavePeak: wavePeak.buffer,
      waveLow: waveLow.buffer,
      waveMid: waveMid.buffer,
      waveHigh: waveHigh.buffer,
    },
    transferables,
  };
}

if (typeof self !== 'undefined' && typeof (self as unknown as { document?: unknown }).document === 'undefined') {
  self.onmessage = (ev: MessageEvent<EnergyWorkerRequest>) => {
    try {
      const { response, transferables } = computeBandsSync(ev.data);
      (self as unknown as { postMessage: (m: unknown, t: Transferable[]) => void }).postMessage(
        response,
        transferables
      );
    } catch (err) {
      (self as unknown as { postMessage: (m: unknown) => void }).postMessage({
        id: ev.data?.id ?? 0,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        durationSec: ev.data?.durationSec ?? 0,
        hop: ev.data?.hop ?? 0.25,
      } satisfies EnergyWorkerResponse);
    }
  };
}
