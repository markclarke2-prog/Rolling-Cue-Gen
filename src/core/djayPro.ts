/**
 * Algoriddim djay Pro 6-inspired DSP intelligence & workflows:
 *  - Fluid Beatgrid: multi-anchor elastic beatgrid tracking & segment BPM analysis
 *  - TrackSense: acoustic groove/energy/instrument profiling & smart preset adaptation
 *  - Song Structure: continuous labeled structural timeline spans (Intro -> Outro)
 *  - Phrase Sync: bar-level phase & phrase-aligned Mix-In / Mix-Out deck matching
 */

import type { BeatData, BeatMarker, TrackRow } from './engineLib';
import type { BandCurves } from './energy';
import { analyseStructure } from './structure';

const DJ_KEY_NAMES: string[] = Array.from({ length: 24 }, (_, idx) => {
  const num = Math.floor(idx / 2) + 1;
  const letter = idx % 2 === 0 ? 'A' : 'B';
  return `${num}${letter}`;
});

function djKeyName(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '';
  const v = Math.trunc(Number(value));
  return v >= 0 && v < DJ_KEY_NAMES.length ? DJ_KEY_NAMES[v] : '';
}

function djCamelotRelation(
  keyA: number | null | undefined,
  keyB: number | null | undefined
): 'exact' | 'harmonic' | 'relative' | null {
  if (
    keyA === null ||
    keyA === undefined ||
    keyB === null ||
    keyB === undefined ||
    Number.isNaN(Number(keyA)) ||
    Number.isNaN(Number(keyB))
  ) {
    return null;
  }
  const a = Math.trunc(Number(keyA));
  const b = Math.trunc(Number(keyB));
  if (a < 0 || a >= 24 || b < 0 || b >= 24) return null;
  if (a === b) return 'exact';
  const numA = Math.floor(a / 2) + 1;
  const letA = a % 2;
  const numB = Math.floor(b / 2) + 1;
  const letB = b % 2;
  if (numA === numB && letA !== letB) return 'relative';
  if (letA === letB) {
    const diff = (numA - numB + 12) % 12;
    if (diff === 1 || diff === 11) return 'harmonic';
  }
  return null;
}

export const BEATS_PER_BAR = 4;

// --------------------------------------------------------------------------- Fluid Beatgrid

export interface FluidSegment {
  startBeat: number;
  endBeat: number;
  startSec: number;
  endSec: number;
  bpm: number;
}

export interface FluidBeatgridInfo {
  isFluid: boolean;
  anchorCount: number;
  avgBpm: number;
  /** Full unrounded floating-point BPM derived directly from Engine DJ markers. */
  exactAvgBpm: number;
  minBpm: number;
  maxBpm: number;
  driftPct: number;
  segments: FluidSegment[];
  markers: BeatMarker[];
}

export function inspectBeatgrid(beat: BeatData | null | undefined): FluidBeatgridInfo {
  if (!beat || !beat.grid || beat.grid.length < 2) {
    return {
      isFluid: false,
      anchorCount: 0,
      avgBpm: 0,
      exactAvgBpm: 0,
      minBpm: 0,
      maxBpm: 0,
      driftPct: 0,
      segments: [],
      markers: [],
    };
  }
  const sr = beat.sample_rate || 44100;
  const markers = [...beat.grid].sort((a, b) => a.beat - b.beat || a.pos - b.pos);
  const segments: FluidSegment[] = [];
  let totalBeats = 0;
  let totalSamplesSpan = 0;

  for (let i = 0; i < markers.length - 1; i++) {
    const m0 = markers[i];
    const m1 = markers[i + 1];
    const db = m1.beat - m0.beat;
    const dp = m1.pos - m0.pos;
    if (db <= 0 || dp <= 0) continue;
    const step = dp / db;
    const exactSegBpm = (sr * 60) / step;
    const bpm = Math.round(exactSegBpm * 100) / 100;
    totalBeats += db;
    totalSamplesSpan += dp;
    segments.push({
      startBeat: m0.beat,
      endBeat: m1.beat,
      startSec: Math.max(0, m0.pos / sr),
      endSec: Math.max(0, m1.pos / sr),
      bpm,
    });
  }

  if (!segments.length) {
    return {
      isFluid: false,
      anchorCount: markers.length,
      avgBpm: 0,
      exactAvgBpm: 0,
      minBpm: 0,
      maxBpm: 0,
      driftPct: 0,
      segments: [],
      markers,
    };
  }

  let minBpm = segments[0].bpm;
  let maxBpm = segments[0].bpm;
  for (const s of segments) {
    if (s.bpm < minBpm) minBpm = s.bpm;
    if (s.bpm > maxBpm) maxBpm = s.bpm;
  }
  // Exact total-span BPM matches Engine DJ's own formula: sr * 60 * totalBeats / totalSamplesSpan
  const exactAvgBpm =
    totalSamplesSpan > 0 && totalBeats > 0 ? (sr * 60 * totalBeats) / totalSamplesSpan : segments[0].bpm;
  const avgBpm = Math.round(exactAvgBpm * 100) / 100;
  const driftPct =
    exactAvgBpm > 0 ? Math.round(((maxBpm - minBpm) / exactAvgBpm) * 1000) / 10 : 0;
  const isFluid = segments.length > 1 && maxBpm - minBpm >= 0.35;

  return {
    isFluid,
    anchorCount: markers.length,
    avgBpm,
    exactAvgBpm,
    minBpm,
    maxBpm,
    driftPct,
    segments,
    markers,
  };
}

/**
 * Computes piecewise sample positions for every beat 0..N respecting ALL anchors in BeatData.grid.
 */
export function fluidBeatTimes(beat: BeatData): [number, number][] {
  const markers = [...(beat.grid || [])].sort((a, b) => a.beat - b.beat || a.pos - b.pos);
  if (markers.length < 2) return [];

  const segSteps: number[] = [];
  for (let i = 0; i < markers.length - 1; i++) {
    const db = markers[i + 1].beat - markers[i].beat;
    const dp = markers[i + 1].pos - markers[i].pos;
    if (db > 0 && dp > 0) {
      segSteps.push(dp / db);
    } else {
      segSteps.push(0);
    }
  }
  const firstValidStep = segSteps.find((s) => s > 0) || 0;
  if (firstValidStep <= 0) return [];
  const lastValidStep = [...segSteps].reverse().find((s) => s > 0) || firstValidStep;

  const sampleAtBeat = (b: number): number => {
    if (b <= markers[0].beat) {
      return markers[0].pos + (b - markers[0].beat) * firstValidStep;
    }
    for (let i = 0; i < markers.length - 1; i++) {
      const m0 = markers[i];
      const m1 = markers[i + 1];
      if (b <= m1.beat && segSteps[i] > 0) {
        return m0.pos + (b - m0.beat) * segSteps[i];
      }
    }
    const last = markers[markers.length - 1];
    return last.pos + (b - last.beat) * lastValidStep;
  };

  const out: [number, number][] = [];
  const endPos = beat.length || markers[markers.length - 1].pos;
  let b = 0;
  let pos = sampleAtBeat(b);
  while (pos < endPos && out.length < 200000) {
    out.push([pos, b]);
    b += 1;
    pos = sampleAtBeat(b);
  }
  return out;
}

export function fluidSampleToBeat(beat: BeatData, pos: number): number {
  const markers = [...(beat.grid || [])].sort((a, b) => a.beat - b.beat || a.pos - b.pos);
  if (markers.length < 2) return 0;

  const segSteps: number[] = [];
  for (let i = 0; i < markers.length - 1; i++) {
    const db = markers[i + 1].beat - markers[i].beat;
    const dp = markers[i + 1].pos - markers[i].pos;
    segSteps.push(db > 0 && dp > 0 ? dp / db : 0);
  }
  const firstStep = segSteps.find((s) => s > 0) || 1;
  const lastStep = [...segSteps].reverse().find((s) => s > 0) || firstStep;

  if (pos <= markers[0].pos) {
    return markers[0].beat + (pos - markers[0].pos) / firstStep;
  }
  for (let i = 0; i < markers.length - 1; i++) {
    const m0 = markers[i];
    const m1 = markers[i + 1];
    if (pos <= m1.pos && segSteps[i] > 0) {
      return m0.beat + (pos - m0.pos) / segSteps[i];
    }
  }
  const last = markers[markers.length - 1];
  return last.beat + (pos - last.pos) / lastStep;
}

export function fluidBeatToSample(beat: BeatData, beatNum: number): number {
  const markers = [...(beat.grid || [])].sort((a, b) => a.beat - b.beat || a.pos - b.pos);
  if (markers.length < 2) return 0;

  const segSteps: number[] = [];
  for (let i = 0; i < markers.length - 1; i++) {
    const db = markers[i + 1].beat - markers[i].beat;
    const dp = markers[i + 1].pos - markers[i].pos;
    segSteps.push(db > 0 && dp > 0 ? dp / db : 0);
  }
  const firstStep = segSteps.find((s) => s > 0) || 1;
  const lastStep = [...segSteps].reverse().find((s) => s > 0) || firstStep;

  if (beatNum <= markers[0].beat) {
    return markers[0].pos + (beatNum - markers[0].beat) * firstStep;
  }
  for (let i = 0; i < markers.length - 1; i++) {
    const m0 = markers[i];
    const m1 = markers[i + 1];
    if (beatNum <= m1.beat && segSteps[i] > 0) {
      return m0.pos + (beatNum - m0.beat) * segSteps[i];
    }
  }
  const last = markers[markers.length - 1];
  return last.pos + (beatNum - last.beat) * lastStep;
}

export interface OnsetCurveSet {
  fps: number;
  durationSec: number;
  /** Razor-sharp 0ms-lag leading-edge transient attack curve (full + high + low step-flux). */
  attackOnset: Float32Array;
  /** Low-frequency kick/bass attack curve (suppresses off-beat hi-hats & thin claps). */
  kickOnset: Float32Array;
  /** Low+mid drum body onset (20-1500Hz: kicks, snares, claps, toms — rejects pure >2kHz hi-hats). */
  bodyOnset: Float32Array;
  /** Raw full-band RMS envelope at `fps`. */
  energyEnv: Float32Array;
  /** Low-band RMS envelope at `fps`. */
  lowEnv: Float32Array;
}

/**
 * Computes zero-lag log-compressed rising-edge step-flux curves directly from full-rate
 * AudioBuffer PCM (44.1/48kHz -> 200Hz frames = 5ms resolution, sub-ms via parabolic peaks).
 * Uses single-pole causal 160Hz (kick) & 1500Hz (drum body vs hi-hat) crossovers with 0ms pre-ringing.
 */
export function extractFullRateOnsetCurves(audioBuffer: AudioBuffer): OnsetCurveSet {
  const fps = 200;
  const sr = audioBuffer.sampleRate || 44100;
  const len = audioBuffer.length;
  const durationSec = audioBuffer.duration > 0 ? audioBuffer.duration : len / Math.max(1, sr);
  const frameCount = Math.max(1, Math.floor(durationSec * fps));
  const chCount = Math.max(1, audioBuffer.numberOfChannels);
  const channels: Float32Array[] = [];
  for (let c = 0; c < chCount; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }

  const fullEnv = new Float32Array(frameCount);
  const lowEnv = new Float32Array(frameCount);
  const bodyEnv = new Float32Array(frameCount);
  const highEnv = new Float32Array(frameCount);

  // Single-pole causal crossovers: 160Hz (kick/sub), 1500Hz (kick+snare body vs >1.5kHz hi-hats)
  const alphaLow = 1 - Math.exp((-2 * Math.PI * 160) / sr);
  const alphaBody = 1 - Math.exp((-2 * Math.PI * 1500) / sr);
  let lpState = 0;
  let bodyLpState = 0;
  const invCh = 1 / chCount;

  let curSample = 0;
  for (let f = 0; f < frameCount; f++) {
    const start = Math.floor((f / fps) * sr);
    const end = Math.min(len, Math.max(start + 1, Math.floor(((f + 1) / fps) * sr)));
    if (start >= len) break;
    // Advance filter state cleanly if any rounding gap occurred
    while (curSample < start && curSample < len) {
      let x = 0;
      for (let c = 0; c < chCount; c++) x += channels[c][curSample];
      x *= invCh;
      lpState += alphaLow * (x - lpState);
      bodyLpState += alphaBody * (x - bodyLpState);
      curSample++;
    }
    let sqFull = 0;
    let sqLow = 0;
    let sqBody = 0;
    let sqHigh = 0;
    for (let i = start; i < end; i++) {
      let x = 0;
      for (let c = 0; c < chCount; c++) x += channels[c][i];
      x *= invCh;
      lpState += alphaLow * (x - lpState);
      bodyLpState += alphaBody * (x - bodyLpState);
      const hi = x - bodyLpState;
      sqFull += x * x;
      sqLow += lpState * lpState;
      sqBody += bodyLpState * bodyLpState;
      sqHigh += hi * hi;
    }
    curSample = end;
    const invN = 1 / Math.max(1, end - start);
    fullEnv[f] = Math.sqrt(sqFull * invN);
    lowEnv[f] = Math.sqrt(sqLow * invN);
    bodyEnv[f] = Math.sqrt(sqBody * invN);
    highEnv[f] = Math.sqrt(sqHigh * invN);
  }

  return buildStepOnsetFromEnvelopes(fps, durationSec, fullEnv, lowEnv, highEnv, bodyEnv);
}

function buildStepOnsetFromEnvelopes(
  fps: number,
  durationSec: number,
  energyEnv: Float32Array,
  lowEnv?: Float32Array,
  highEnv?: Float32Array,
  bodyEnv?: Float32Array
): OnsetCurveSet {
  const n = energyEnv.length;
  const safeLow = lowEnv && lowEnv.length >= n ? lowEnv : energyEnv;
  const safeBody = bodyEnv && bodyEnv.length >= n ? bodyEnv : safeLow;

  // Normalize envelopes by 92nd-percentile amplitude so log compression works identically
  // on both loud club masters (-6 LUFS) and quiet vinyl rips (-18 LUFS).
  const stride = Math.max(1, Math.floor(n / 4000));
  const fullSamples: number[] = [];
  const lowSamples: number[] = [];
  const bodySamples: number[] = [];
  for (let i = 0; i < n; i += stride) {
    if (energyEnv[i] > 1e-6) fullSamples.push(energyEnv[i]);
    if (safeLow[i] > 1e-6) lowSamples.push(safeLow[i]);
    if (safeBody[i] > 1e-6) bodySamples.push(safeBody[i]);
  }
  fullSamples.sort((a, b) => a - b);
  lowSamples.sort((a, b) => a - b);
  bodySamples.sort((a, b) => a - b);
  const fullScale = Math.max(1e-4, fullSamples[Math.floor(fullSamples.length * 0.92)] || 0.25);
  const lowScale = Math.max(1e-4, lowSamples[Math.floor(lowSamples.length * 0.92)] || fullScale);
  const bodyScale = Math.max(1e-4, bodySamples[Math.floor(bodySamples.length * 0.92)] || fullScale);

  // Single-frame forward window [f, f+1) eliminates pre-frame lookahead bias (sub-ms transient peak)
  const postFullFrames = 1;
  const preFullFrames = Math.max(2, Math.round(fps * 0.015)); // [t-15ms, t)
  const postLowFrames = Math.max(1, Math.round(fps * 0.01)); // [t, t+10ms)
  const preLowFrames = Math.max(2, Math.round(fps * 0.02)); // [t-20ms, t)

  const preFull = new Float64Array(n + 1);
  const preLow = new Float64Array(n + 1);
  const preBody = new Float64Array(n + 1);
  const preHigh = highEnv && highEnv.length >= n ? new Float64Array(n + 1) : null;
  // Noise-floor clamp + balanced gamma prevents quiet intro/breakdown hi-hats from
  // logarithmically outweighing full-volume drop kicks in loud mastered tracks.
  const gamma = 14.0;
  const floorVal = 0.025;

  for (let i = 0; i < n; i++) {
    preFull[i + 1] = preFull[i] + energyEnv[i] / fullScale;
    preLow[i + 1] = preLow[i] + safeLow[i] / lowScale;
    preBody[i + 1] = preBody[i] + safeBody[i] / bodyScale;
    if (preHigh && highEnv) {
      preHigh[i + 1] = preHigh[i] + highEnv[i] / fullScale;
    }
  }

  const rawAttack = new Float32Array(n);
  const rawKick = new Float32Array(n);
  const rawBody = new Float32Array(n);

  for (let f = 1; f < n; f++) {
    const fPostEnd = Math.min(n, f + postFullFrames);
    const fPreStart = Math.max(0, f - preFullFrames);
    const postF = (preFull[fPostEnd] - preFull[f]) / Math.max(1, fPostEnd - f);
    const preF = (preFull[f] - preFull[fPreStart]) / Math.max(1, f - fPreStart);
    const fullStep = Math.max(
      0,
      Math.log(1 + gamma * Math.max(floorVal, postF)) - Math.log(1 + gamma * Math.max(floorVal, preF))
    );

    const lPostEnd = Math.min(n, f + postLowFrames);
    const lPreStart = Math.max(0, f - preLowFrames);
    const postL = (preLow[lPostEnd] - preLow[f]) / Math.max(1, lPostEnd - f);
    const preL = (preLow[f] - preLow[lPreStart]) / Math.max(1, f - lPreStart);
    const lowStep = Math.max(
      0,
      Math.log(1 + gamma * Math.max(floorVal, postL)) - Math.log(1 + gamma * Math.max(floorVal, preL))
    );

    const postB = (preBody[fPostEnd] - preBody[f]) / Math.max(1, fPostEnd - f);
    const preB = (preBody[f] - preBody[fPreStart]) / Math.max(1, f - fPreStart);
    const bodyStep = Math.max(
      0,
      Math.log(1 + gamma * Math.max(floorVal, postB)) - Math.log(1 + gamma * Math.max(floorVal, preB))
    );

    let highStep = 0;
    if (preHigh) {
      const postH = (preHigh[fPostEnd] - preHigh[f]) / Math.max(1, fPostEnd - f);
      const preH = (preHigh[f] - preHigh[fPreStart]) / Math.max(1, f - fPreStart);
      highStep = Math.max(
        0,
        Math.log(1 + gamma * Math.max(floorVal, postH)) - Math.log(1 + gamma * Math.max(floorVal, preH))
      );
    }

    // Leading-edge attack onset peaks at exact transient start t0 (+/-1ms):
    // full-band + high-click give razor-sharp attack timing, lowStep confirms body energy.
    rawAttack[f] = preHigh
      ? fullStep * 0.55 + highStep * 0.22 + lowStep * 0.23
      : fullStep * 0.65 + lowStep * 0.35;
    // Kick onset requires genuine low-frequency rise gated by full-band punch so off-beat
    // hi-hats and thin snares don't masquerade as kicks.
    rawKick[f] = lowStep * (0.35 + 0.65 * (fullStep / (fullStep + 0.25)));
    // Drum body onset (20-1500Hz): captures kicks AND snares/claps strongly while rejecting pure hi-hats!
    rawBody[f] = bodyStep * 0.72 + lowStep * 0.28;
  }

  // Adaptive local mean subtraction (+/- 120ms) isolates sharp beat impulses cleanly
  const halfWin = Math.max(2, Math.round(fps * 0.12));
  const subtractLocal = (src: Float32Array, factor: number): Float32Array => {
    const p = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) p[i + 1] = p[i] + src[i];
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - halfWin);
      const hi = Math.min(n, i + halfWin + 1);
      const mean = (p[hi] - p[lo]) / Math.max(1, hi - lo);
      out[i] = Math.max(0, src[i] - mean * factor);
    }
    return out;
  };

  return {
    fps,
    durationSec: durationSec > 0 ? durationSec : n / Math.max(1, fps),
    attackOnset: subtractLocal(rawAttack, 0.55),
    kickOnset: subtractLocal(rawKick, 0.5),
    bodyOnset: subtractLocal(rawBody, 0.5),
    energyEnv,
    lowEnv: safeLow,
  };
}

function buildOnsetCurve(
  fps: number,
  energyEnv: Float32Array,
  lowEnv?: Float32Array
): Float32Array {
  return buildStepOnsetFromEnvelopes(
    fps,
    energyEnv.length / Math.max(1, fps),
    energyEnv,
    lowEnv
  ).attackOnset;
}

function sampleOnsetAtSec(onset: Float32Array, fps: number, tSec: number): number {
  const fExact = tSec * fps;
  const idx = Math.round(fExact);
  const n = onset.length;
  if (idx < 0 || idx >= n) return 0;
  // Tight ~7.5ms symmetric triangular kernel for sharp beat selectivity
  const rad = Math.max(1, Math.round(fps * 0.0075));
  let acc = 0;
  let wSum = 0;
  for (let d = -rad; d <= rad; d++) {
    const j = idx + d;
    if (j < 0 || j >= n) continue;
    const dist = Math.abs(j - fExact);
    const w = Math.max(0, 1 - dist / (rad + 0.5));
    acc += onset[j] * w;
    wSum += w;
  }
  return wSum > 0 ? acc / wSum : onset[idx];
}

function scoreBpmPhase(
  onset: Float32Array,
  fps: number,
  bpm: number,
  phaseSec: number,
  startSec: number,
  endSec: number
): number {
  const spb = 60 / bpm;
  const n = onset.length;
  const kStart = Math.ceil((startSec - phaseSec) / spb);
  let sum = 0;
  let taps = 0;
  for (let k = kStart; ; k++) {
    const t = phaseSec + k * spb;
    if (t >= endSec) break;
    if (t < 0) continue;
    if (t * fps >= n) break;
    sum += sampleOnsetAtSec(onset, fps, t);
    taps++;
  }
  return taps >= 4 ? sum / taps : 0;
}

function medianOf(arr: number[]): number {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) * 0.5;
}

function quantileOf(arr: number[], q: number): number {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(s.length - 1, Math.floor(s.length * q)));
  return s[idx];
}

/**
 * Finds the exact sub-frame parabolic onset peak near targetSec within +/- radiusSec.
 * Returns null if no significant onset peak exists in the window.
 */
function findPeakNearSec(
  attack: Float32Array,
  kick: Float32Array,
  fps: number,
  targetSec: number,
  radiusSec: number,
  minPeakVal: number
): { sec: number; val: number; kickVal: number } | null {
  const n = attack.length;
  const centerIdx = Math.round(targetSec * fps);
  const rad = Math.max(1, Math.round(radiusSec * fps));
  const lo = Math.max(1, centerIdx - rad);
  const hi = Math.min(n - 2, centerIdx + rad);
  if (lo > hi) return null;

  let bestIdx = -1;
  let bestScore = 0;
  for (let j = lo; j <= hi; j++) {
    const a = attack[j];
    if (a < minPeakVal) continue;
    // Slight preference for peaks closer to center + backed by kick energy
    const distNorm = Math.abs(j - targetSec * fps) / Math.max(1, rad);
    const sc = (a + kick[j] * 0.45) * (1 - 0.12 * distNorm);
    if (sc > bestScore) {
      bestScore = sc;
      bestIdx = j;
    }
  }
  if (bestIdx < 0) return null;

  // Parabolic sub-frame interpolation on attackOnset for ~0.5ms resolution
  const y0 = attack[bestIdx - 1];
  const y1 = attack[bestIdx];
  const y2 = attack[bestIdx + 1];
  let frac = 0;
  const denom = y0 - 2 * y1 + y2;
  if (Math.abs(denom) > 1e-9 && y1 >= y0 && y1 >= y2) {
    frac = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom));
  }
  return {
    sec: (bestIdx + frac) / fps,
    val: y1,
    kickVal: kick[bestIdx] || 0,
  };
}

interface PeakTrackMeasurement {
  matchedCount: number;
  activeBeats: number;
  beatCoverage: number;
  hitRate: number;
  medianErrSec: number;
  madSec: number;
  earlyErrSec: number;
  lateErrSec: number;
  driftSec: number;
  meanAttackScore: number;
  meanKickScore: number;
  meanBodyScore: number;
  halfBeatAttackScore: number;
  halfBeatKickScore: number;
  halfBeatBodyScore: number;
  midpointHitRate: number;
  midpointBodyHitRate: number;
  midpointAttackRatio: number;
  midpointKickRatio: number;
  midpointBodyRatio: number;
  /** Fraction of major kick+body onset peaks in the track that land on this grid's beats (0..1) */
  kickRecall: number;
  isHalfBeatOff: boolean;
  peaks: { beatIdx: number; gridSec: number; peakSec: number; errSec: number; weight: number }[];
}

function measureBeatTimesAgainstOnsets(
  curves: OnsetCurveSet,
  beatSecs: { beatIdx: number; sec: number }[],
  searchRadiusSec = 0.065
): PeakTrackMeasurement {
  const { attackOnset, kickOnset, bodyOnset, fps, durationSec } = curves;
  const n = attackOnset.length;

  // Compute robust 92nd-percentile peak thresholds (ignores silence & ambient pads)
  const nonZero: number[] = [];
  const nonZeroBody: number[] = [];
  const stride = Math.max(1, Math.floor(n / 6000));
  for (let i = 0; i < n; i += stride) {
    if (attackOnset[i] > 1e-4) nonZero.push(attackOnset[i]);
    if (bodyOnset[i] > 1e-4) nonZeroBody.push(bodyOnset[i]);
  }
  const p92 = quantileOf(nonZero, 0.92);
  const p92Body = quantileOf(nonZeroBody, 0.92);
  const minPeak = Math.max(1e-4, p92 * 0.16);
  const minBodyPeak = Math.max(1e-4, p92Body * 0.22);

  const peaks: PeakTrackMeasurement['peaks'] = [];
  let activeBeats = 0;
  let tightHits = 0;
  let attackSum = 0;
  let kickSum = 0;
  let bodySum = 0;
  let halfAttackSum = 0;
  let halfKickSum = 0;
  let halfBodySum = 0;
  let midpointHits = 0;
  let midpointBodyHits = 0;
  let midpointChecks = 0;
  let thirdKickSum = 0;
  let thirdChecks = 0;
  let taps = 0;

  for (let i = 0; i < beatSecs.length; i++) {
    const { beatIdx, sec } = beatSecs[i];
    if (sec < 0 || sec >= durationSec) continue;
    const aVal = sampleOnsetAtSec(attackOnset, fps, sec);
    const kVal = sampleOnsetAtSec(kickOnset, fps, sec);
    const bVal = sampleOnsetAtSec(bodyOnset, fps, sec);
    attackSum += aVal;
    kickSum += kVal;
    bodySum += bVal;
    taps++;

    const pk = findPeakNearSec(attackOnset, kickOnset, fps, sec, searchRadiusSec, minPeak);
    if (pk) {
      activeBeats++;
      const err = pk.sec - sec;
      if (Math.abs(err) <= 0.015) tightHits++;
      peaks.push({
        beatIdx,
        gridSec: sec,
        peakSec: pk.sec,
        errSec: err,
        weight: pk.val + pk.kickVal * 0.65,
      });
    }

    // Sample midpoint (0.5 beat) & thirds (1/3, 2/3 beat) for off-beat, half-BPM, and 2/3 sub-harmonic detection
    if (i + 1 < beatSecs.length) {
      const nextSec = beatSecs[i + 1].sec;
      const midSec = (sec + nextSec) * 0.5;
      if (midSec > 0 && midSec < durationSec) {
        halfAttackSum += sampleOnsetAtSec(attackOnset, fps, midSec);
        halfKickSum += sampleOnsetAtSec(kickOnset, fps, midSec);
        halfBodySum += sampleOnsetAtSec(bodyOnset, fps, midSec);
        // Only check midpoint hit rate inside active musical regions (when current or next beat is active)
        if (pk || aVal >= minPeak * 0.6) {
          midpointChecks++;
          const midPk = findPeakNearSec(attackOnset, kickOnset, fps, midSec, 0.022, minPeak);
          if (midPk && Math.abs(midPk.sec - midSec) <= 0.02) {
            midpointHits++;
          }
          // Body-band midpoint check rejects pure >2kHz closed hi-hats (prevents 90->180 & 68->136 false doubling!)
          const midBodyPk = findPeakNearSec(bodyOnset, kickOnset, fps, midSec, 0.022, minBodyPeak);
          if (midBodyPk && Math.abs(midBodyPk.sec - midSec) <= 0.02) {
            midpointBodyHits++;
          }
        }
      }
      // Sample 1/3 and 2/3 inter-beat kick energy (catches 2/3 sub-harmonics like 63.33 BPM on 95 BPM Reggaeton!)
      const tThird1 = sec + (nextSec - sec) / 3;
      const tThird2 = sec + (2 * (nextSec - sec)) / 3;
      if (tThird2 < durationSec) {
        thirdKickSum +=
          sampleOnsetAtSec(kickOnset, fps, tThird1) + sampleOnsetAtSec(kickOnset, fps, tThird2);
        thirdChecks += 2;
      }
    }
  }

  const allErrs = peaks.map((p) => p.errSec);
  const medErr = medianOf(allErrs);
  const absErrs = allErrs.map((e) => Math.abs(e));
  const mad = medianOf(absErrs);
  const third = Math.max(1, Math.floor(peaks.length / 3));
  const earlyErr = medianOf(peaks.slice(0, third).map((p) => p.errSec));
  const lateErr = medianOf(peaks.slice(-third).map((p) => p.errSec));

  const meanAttackScore = taps > 0 ? attackSum / taps : 0;
  const meanKickScore = taps > 0 ? kickSum / taps : 0;
  const meanBodyScore = taps > 0 ? bodySum / taps : 0;
  const halfBeatAttackScore = taps > 1 ? halfAttackSum / (taps - 1) : 0;
  const halfBeatKickScore = taps > 1 ? halfKickSum / (taps - 1) : 0;
  const halfBeatBodyScore = taps > 1 ? halfBodySum / (taps - 1) : 0;
  const meanThirdKick = thirdChecks > 0 ? thirdKickSum / thirdChecks : 0;

  const midpointHitRate = midpointChecks > 0 ? midpointHits / midpointChecks : 0;
  const midpointBodyHitRate = midpointChecks > 0 ? midpointBodyHits / midpointChecks : 0;
  const midpointAttackRatio =
    meanAttackScore > 1e-6 ? halfBeatAttackScore / meanAttackScore : 0;
  const midpointKickRatio =
    meanKickScore > 1e-6 ? halfBeatKickScore / meanKickScore : 0;
  const midpointBodyRatio =
    meanBodyScore > 1e-6 ? halfBeatBodyScore / meanBodyScore : 0;

  // Kick recall compares on-beat kick strength against skipped off-beat (1/2, 1/3, 2/3) kick strength.
  // True tempo captures kicks ON beats (recall ~0.85-1.0); 2/3 sub-harmonics miss 2 out of 3 kicks (recall ~0.40)!
  const totalSampledKick = meanKickScore + halfBeatKickScore * 0.55 + meanThirdKick * 1.15;
  const kickRecall = totalSampledKick > 1e-6 ? Math.min(1, meanKickScore / totalSampledKick) : 0.5;

  // Require BOTH kick AND attack/body evidence before declaring a grid off-beat (+0.5 beat),
  // so booming sidechained off-beat sub-bass doesn't steal Beat 1 from punchy kicks.
  const isHalfBeatOff =
    taps >= 16 &&
    halfBeatKickScore > Math.max(1e-4, meanKickScore * 1.28) &&
    halfBeatBodyScore > Math.max(1e-4, meanBodyScore * 1.12) &&
    halfBeatAttackScore >= meanAttackScore * 0.78 &&
    halfBeatKickScore > p92 * 0.1;

  return {
    matchedCount: peaks.length,
    activeBeats,
    beatCoverage: taps > 0 ? activeBeats / taps : 0,
    hitRate: activeBeats > 0 ? tightHits / activeBeats : 0,
    medianErrSec: medErr,
    madSec: mad,
    earlyErrSec: earlyErr,
    lateErrSec: lateErr,
    driftSec: lateErr - earlyErr,
    meanAttackScore,
    meanKickScore,
    meanBodyScore,
    halfBeatAttackScore,
    halfBeatKickScore,
    halfBeatBodyScore,
    midpointHitRate,
    midpointBodyHitRate,
    midpointAttackRatio,
    midpointKickRatio,
    midpointBodyRatio,
    kickRecall,
    isHalfBeatOff,
    peaks,
  };
}

export interface BeatgridAlignmentMetrics {
  score: number;
  medianPhaseErrorSec: number;
  earlyPhaseErrorSec: number;
  latePhaseErrorSec: number;
  driftSec: number;
  madSec: number;
  hitRate: number;
  beatCoverage?: number;
  midpointHitRate?: number;
  midpointBodyHitRate?: number;
  midpointBodyRatio?: number;
  midpointKickRatio?: number;
  kickRecall?: number;
  isHalfBeatOff: boolean;
  taps: number;
}

/**
 * Measures how tightly an existing Engine DJ BeatData aligns against decoded audio transients.
 */
export function evaluateBeatgridAlignment(
  fps: number,
  energyEnv: Float32Array,
  beat: BeatData,
  lowEnv?: Float32Array
): BeatgridAlignmentMetrics {
  const curves = buildStepOnsetFromEnvelopes(
    fps,
    energyEnv.length / Math.max(1, fps),
    energyEnv,
    lowEnv
  );
  return evaluateBeatgridOnCurves(curves, beat);
}

export function evaluateBeatgridOnCurves(
  curves: OnsetCurveSet,
  beat: BeatData
): BeatgridAlignmentMetrics {
  if (!beat.grid || beat.grid.length < 2 || curves.attackOnset.length < curves.fps * 4) {
    return {
      score: 0,
      medianPhaseErrorSec: 0,
      earlyPhaseErrorSec: 0,
      latePhaseErrorSec: 0,
      driftSec: 0,
      madSec: 0,
      hitRate: 0,
      isHalfBeatOff: false,
      taps: 0,
    };
  }
  const sr = beat.sample_rate || 44100;
  const bt = fluidBeatTimes({
    ...beat,
    length: Math.max(beat.length || 0, Math.round(curves.durationSec * sr)),
  });
  if (bt.length < 8) {
    return {
      score: 0,
      medianPhaseErrorSec: 0,
      earlyPhaseErrorSec: 0,
      latePhaseErrorSec: 0,
      driftSec: 0,
      madSec: 0,
      hitRate: 0,
      isHalfBeatOff: false,
      taps: 0,
    };
  }
  const beatSecs = bt.map(([pos, bIdx]) => ({ beatIdx: bIdx, sec: pos / sr }));
  const m = measureBeatTimesAgainstOnsets(curves, beatSecs, 0.075);
  return {
    score: m.meanAttackScore * 0.45 + m.meanKickScore * 0.35 + m.meanBodyScore * 0.2,
    medianPhaseErrorSec: m.medianErrSec,
    earlyPhaseErrorSec: m.earlyErrSec,
    latePhaseErrorSec: m.lateErrSec,
    driftSec: m.driftSec,
    madSec: m.madSec,
    hitRate: m.hitRate,
    beatCoverage: m.beatCoverage,
    midpointHitRate: m.midpointHitRate,
    midpointBodyHitRate: m.midpointBodyHitRate,
    midpointBodyRatio: m.midpointBodyRatio,
    midpointKickRatio: m.midpointKickRatio,
    kickRecall: m.kickRecall,
    isHalfBeatOff: m.isHalfBeatOff,
    taps: beatSecs.length,
  };
}

/**
 * Multi-harmonic unbiased autocorrelation tempo discovery across 56..196 BPM.
 * Separates true BPM from 1/2, 2/3, 3/4, 4/3 sub-harmonics using body+kick onset curves.
 */
function discoverCandidateBpms(
  curves: OnsetCurveSet,
  nominalBpmHint?: number | null,
  webReferenceBpm?: number | null
): number[] {
  const { attackOnset, kickOnset, bodyOnset, fps } = curves;
  const n = attackOnset.length;
  // Downsample/bin onset to 100Hz for fast full-track autocorrelation
  const binStep = Math.max(1, Math.round(fps / 100));
  const acFps = fps / binStep;
  const acLen = Math.floor(n / binStep);
  const sig = new Float32Array(acLen);
  let sum = 0;
  for (let i = 0; i < acLen; i++) {
    let peak = 0;
    const base = i * binStep;
    for (let k = 0; k < binStep && base + k < n; k++) {
      // Weight drum body + kick heavily so pure 8th/16th hi-hats don't hijack autocorrelation
      const v =
        bodyOnset[base + k] * 0.45 +
        kickOnset[base + k] * 0.35 +
        attackOnset[base + k] * 0.2;
      if (v > peak) peak = v;
    }
    sig[i] = peak;
    sum += peak;
  }

  // Cap active analysis slice to 210s centered on the track's energetic region for speed
  const maxFrames = Math.round(acFps * 210);
  let sliceStart = 0;
  let sliceEnd = acLen;
  if (acLen > maxFrames) {
    sliceStart = Math.floor((acLen - maxFrames) * 0.35);
    sliceEnd = sliceStart + maxFrames;
  }
  const sliceLen = sliceEnd - sliceStart;
  const mean = sum / Math.max(1, acLen);

  // Max lag needed for 4*T at 56 BPM (~4.29s)
  const maxLag = Math.min(sliceLen - 10, Math.ceil(((4 * 60) / 56) * acFps) + 2);
  const ac = new Float64Array(maxLag + 1);
  // Stride by 2 if track > 90s -> ~4M ops (<6ms) with virtually identical correlation
  const stride = sliceLen > acFps * 90 ? 2 : 1;

  let energy0 = 0;
  let count0 = 0;
  for (let i = sliceStart; i < sliceEnd; i += stride) {
    const v = sig[i] - mean * 0.5;
    if (v > 0) energy0 += v * v;
    count0++;
  }
  const meanEnergy0 = Math.max(1e-9, energy0 / Math.max(1, count0));

  for (let lag = 1; lag <= maxLag; lag++) {
    let acc = 0;
    let cnt = 0;
    const limit = sliceEnd - lag;
    for (let i = sliceStart; i < limit; i += stride) {
      const a = sig[i];
      cnt++;
      if (a <= 1e-5) continue;
      acc += a * sig[i + lag];
    }
    // Unbiased lag normalization prevents short lags (high BPM) from artificially outscoring longer lags
    ac[lag] = cnt > 0 ? acc / (cnt * meanEnergy0) : 0;
  }

  const sampleAc = (lagFloat: number): number => {
    if (lagFloat < 1 || lagFloat >= maxLag) return 0;
    const i0 = Math.floor(lagFloat);
    const frac = lagFloat - i0;
    return ac[i0] * (1 - frac) + ac[i0 + 1] * frac;
  };

  // Evaluate multi-harmonic comb score across 56..196 BPM
  // Including 3*tLag strongly suppresses 2/3, 3/4, and 4/3 polyrhythmic sub-harmonics!
  const bpmGrid: { bpm: number; score: number }[] = [];
  for (let bpm = 56; bpm <= 196; bpm += 0.25) {
    const tLag = (60 / bpm) * acFps;
    const comb =
      sampleAc(tLag) +
      0.72 * sampleAc(2 * tLag) +
      0.52 * sampleAc(3 * tLag) +
      0.45 * sampleAc(4 * tLag) +
      0.2 * sampleAc(0.5 * tLag);
    // Gentle Gaussian DJ-range preference centered around 124 BPM
    const logDist = Math.log2(bpm / 124);
    const prior = 1 + 0.08 * Math.exp(-0.5 * (logDist / 0.55) * (logDist / 0.55));
    bpmGrid.push({ bpm, score: comb * prior });
  }

  // Pick top distinct local peaks
  const peaks: { bpm: number; score: number }[] = [];
  for (let i = 1; i < bpmGrid.length - 1; i++) {
    if (bpmGrid[i].score >= bpmGrid[i - 1].score && bpmGrid[i].score >= bpmGrid[i + 1].score) {
      peaks.push(bpmGrid[i]);
    }
  }
  peaks.sort((a, b) => b.score - a.score);

  const candidates: number[] = [];
  const addCandidate = (b: number) => {
    if (!Number.isFinite(b) || b < 54 || b > 205) return;
    if (candidates.some((c) => Math.abs(c - b) < 1.1)) return;
    candidates.push(b);
  };

  if (webReferenceBpm && webReferenceBpm >= 45 && webReferenceBpm <= 220) {
    addCandidate(webReferenceBpm);
    if (webReferenceBpm * 2 <= 200) addCandidate(webReferenceBpm * 2);
    if (webReferenceBpm * 0.5 >= 58) addCandidate(webReferenceBpm * 0.5);
  }

  if (nominalBpmHint && nominalBpmHint >= 45 && nominalBpmHint <= 220) {
    addCandidate(nominalBpmHint);
    if (nominalBpmHint * 2 <= 200) addCandidate(nominalBpmHint * 2);
    if (nominalBpmHint * 0.5 >= 58) addCandidate(nominalBpmHint * 0.5);
  }

  for (const pk of peaks) {
    addCandidate(pk.bpm);
    if (candidates.length >= 7) break;
  }
  // Always include octave + 3/2 harmonic pair of the strongest peaks so pairwise disambiguation
  // can directly test B vs 2*B (half-BPM) and B vs 1.5*B (2/3 Reggaeton/syncopated sub-harmonics!)
  for (const pk of peaks.slice(0, 2)) {
    if (pk.bpm * 2 <= 200) addCandidate(pk.bpm * 2);
    if (pk.bpm * 0.5 >= 58) addCandidate(pk.bpm * 0.5);
    if (pk.bpm * 1.5 <= 190) addCandidate(pk.bpm * 1.5);
  }

  return candidates.length > 0 ? candidates : [webReferenceBpm || nominalBpmHint || 128];
}

interface FittedSteadyCandidate {
  bpm: number;
  phaseSec: number;
  quality: number;
  measurement: PeakTrackMeasurement;
}

/**
 * Finds the most energetic core window of up to `maxWinSec` seconds for coherent Stage 1
 * coarse BPM/phase search (prevents phase smearing on 6-10 minute extended club mixes).
 */
function findEnergeticCoreWindow(curves: OnsetCurveSet, maxWinSec = 75): { startSec: number; endSec: number } {
  const { bodyOnset, fps, durationSec } = curves;
  if (durationSec <= maxWinSec + 5) {
    return { startSec: 0, endSec: durationSec };
  }
  const n = bodyOnset.length;
  const winFrames = Math.min(n, Math.round(maxWinSec * fps));
  const stepFrames = Math.max(1, Math.round(fps * 5));
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + bodyOnset[i];

  let bestStart = 0;
  let bestSum = -1;
  for (let s = 0; s + winFrames <= n; s += stepFrames) {
    const sm = pre[s + winFrames] - pre[s];
    if (sm > bestSum) {
      bestSum = sm;
      bestStart = s;
    }
  }
  return {
    startSec: bestStart / fps,
    endSec: Math.min(durationSec, (bestStart + winFrames) / fps),
  };
}

/**
 * Fits an exact BPM (to +/-0.0005 BPM) and phase (to +/-1ms) around a seed BPM using:
 * 1) Focused energetic-core coarse BPM+phase sweep (zero phase-smear even on 8-minute mixes)
 * 2) Anti-offbeat kick+body guard (rejects sidechained bass & off-beat claps)
 * 3) Multi-pass beat-by-beat transient peak tracking + Tukey biweight robust linear regression
 * 4) Exact DAW integer/0.5-BPM tempo verification
 */
function fitExactSteadyCandidate(
  curves: OnsetCurveSet,
  seedBpm: number
): FittedSteadyCandidate {
  const { attackOnset, kickOnset, bodyOnset, fps, durationSec } = curves;
  const combinedOnset = new Float32Array(attackOnset.length);
  for (let i = 0; i < attackOnset.length; i++) {
    combinedOnset[i] = attackOnset[i] * 0.45 + bodyOnset[i] * 0.3 + kickOnset[i] * 0.25;
  }

  // Stage 1: Coarse BPM refinement (+/- 0.75 BPM at 0.05 BPM steps) on energetic core window
  const core = findEnergeticCoreWindow(curves, 75);
  let bestBpm = seedBpm;
  let bestPhase = 0;
  let bestScore = -1;

  const lo = Math.max(52, seedBpm - 0.75);
  const hi = Math.min(208, seedBpm + 0.75);
  for (let bpm = lo; bpm <= hi; bpm += 0.05) {
    const spb = 60 / bpm;
    const steps = Math.max(32, Math.min(140, Math.round(spb * 120)));
    for (let p = 0; p < steps; p++) {
      const ph = (p / steps) * spb;
      const sc = scoreBpmPhase(combinedOnset, fps, bpm, ph, core.startSec, core.endSec);
      if (sc > bestScore) {
        bestScore = sc;
        bestBpm = bpm;
        bestPhase = ph;
      }
    }
  }

  // Stage 1b: For long tracks (>90s), do a quick fine BPM zoom (+/-0.06 BPM at 0.006 steps)
  // over the full track so beat positions at both ends are already within <10ms before Stage 2.
  if (durationSec > 90) {
    const fineLo = Math.max(52, bestBpm - 0.06);
    const fineHi = Math.min(208, bestBpm + 0.06);
    let bestFineBpm = bestBpm;
    let bestFinePhase = bestPhase;
    let bestFineScore = -1;
    const anchorT = (core.startSec + core.endSec) * 0.5;
    const anchorBeatK = Math.round((anchorT - bestPhase) / (60 / bestBpm));
    const anchorBeatSec = bestPhase + anchorBeatK * (60 / bestBpm);

    for (let bpm = fineLo; bpm <= fineHi; bpm += 0.006) {
      const spb = 60 / bpm;
      const ph = ((anchorBeatSec % spb) + spb) % spb;
      const sc = scoreBpmPhase(combinedOnset, fps, bpm, ph, 0, durationSec);
      if (sc > bestFineScore) {
        bestFineScore = sc;
        bestFineBpm = bpm;
        bestFinePhase = ph;
      }
    }
    bestBpm = bestFineBpm;
    bestPhase = bestFinePhase;
  }

  // Anti-offbeat guard: explicitly compare bestPhase vs bestPhase + 0.5 * spb on kick + body + attack
  // so we never lock onto off-beat hi-hats OR booming sidechained off-beat sub-bass!
  {
    const spb = 60 / bestBpm;
    const halfPhase = (bestPhase + spb * 0.5) % spb;
    const kMain = scoreBpmPhase(kickOnset, fps, bestBpm, bestPhase, 0, durationSec);
    const kHalf = scoreBpmPhase(kickOnset, fps, bestBpm, halfPhase, 0, durationSec);
    const bMain = scoreBpmPhase(bodyOnset, fps, bestBpm, bestPhase, 0, durationSec);
    const bHalf = scoreBpmPhase(bodyOnset, fps, bestBpm, halfPhase, 0, durationSec);
    const aMain = scoreBpmPhase(attackOnset, fps, bestBpm, bestPhase, 0, durationSec);
    const aHalf = scoreBpmPhase(attackOnset, fps, bestBpm, halfPhase, 0, durationSec);
    if (kHalf > kMain * 1.25 && bHalf > bMain * 1.1 && aHalf >= aMain * 0.78) {
      bestPhase = halfPhase;
    }
  }

  // Stage 2: 3-pass beat-by-beat peak tracking + Tukey biweight IRLS linear regression
  // t_peak(k) = origin + k * spb -> sub-0.0005 BPM slope & +/-1ms intercept accuracy!
  let spb = 60 / bestBpm;
  let origin = bestPhase;
  const radii = [0.045, 0.028, 0.018];

  for (const radius of radii) {
    const beatSecs: { beatIdx: number; sec: number }[] = [];
    for (let k = 0; ; k++) {
      const t = origin + k * spb;
      if (t >= durationSec) break;
      beatSecs.push({ beatIdx: k, sec: t });
    }
    const meas = measureBeatTimesAgainstOnsets(curves, beatSecs, radius);
    if (meas.peaks.length < 8) break;

    // 4 iterations of Tukey biweight IRLS
    let curOrigin = origin;
    let curSpb = spb;
    for (let iter = 0; iter < 4; iter++) {
      const resids = meas.peaks.map((p) => p.peakSec - (curOrigin + p.beatIdx * curSpb));
      const medR = medianOf(resids);
      const absDevs = resids.map((r) => Math.abs(r - medR));
      const scale = Math.max(0.004, 1.4826 * medianOf(absDevs));
      const cutoff = Math.max(0.012, 4.685 * scale);

      let wSum = 0;
      let wkSum = 0;
      let wtSum = 0;
      const weights = new Float64Array(meas.peaks.length);
      for (let i = 0; i < meas.peaks.length; i++) {
        const u = (resids[i] - medR) / cutoff;
        if (Math.abs(u) >= 1) {
          weights[i] = 0;
          continue;
        }
        const tukey = (1 - u * u) * (1 - u * u);
        const w = tukey * Math.max(0.1, meas.peaks[i].weight);
        weights[i] = w;
        wSum += w;
        wkSum += w * meas.peaks[i].beatIdx;
        wtSum += w * meas.peaks[i].peakSec;
      }
      if (wSum <= 1e-9) break;
      const kBar = wkSum / wSum;
      const tBar = wtSum / wSum;

      let num = 0;
      let den = 0;
      for (let i = 0; i < meas.peaks.length; i++) {
        const w = weights[i];
        if (w <= 0) continue;
        const dk = meas.peaks[i].beatIdx - kBar;
        const dt = meas.peaks[i].peakSec - tBar;
        num += w * dk * dt;
        den += w * dk * dk;
      }
      if (den <= 1e-6) break;
      const nextSpb = num / den;
      const nextBpm = 60 / nextSpb;
      // Guard against runaway slope on noisy/sparse tracks
      if (
        !Number.isFinite(nextBpm) ||
        nextBpm < 52 ||
        nextBpm > 210 ||
        Math.abs(nextBpm - seedBpm) > Math.max(1.8, seedBpm * 0.025)
      ) {
        break;
      }
      curSpb = nextSpb;
      curOrigin = tBar - curSpb * kBar;
    }

    spb = curSpb;
    origin = ((curOrigin % spb) + spb) % spb;
  }

  let finalBpm = 60 / spb;
  let finalPhase = ((origin % spb) + spb) % spb;

  const buildBeatList = (b: number, ph: number) => {
    const s = 60 / b;
    const out: { beatIdx: number; sec: number }[] = [];
    for (let k = 0; ; k++) {
      const t = ph + k * s;
      if (t >= durationSec) break;
      out.push({ beatIdx: k, sec: t });
    }
    return out;
  };

  let finalMeas = measureBeatTimesAgainstOnsets(curves, buildBeatList(finalBpm, finalPhase), 0.035);

  // Exact DAW integer/0.5-BPM snap when within +/-0.012 BPM AND drift/MAD remain razor-tight
  const snappedHalf = Math.round(finalBpm * 2) / 2;
  if (Math.abs(snappedHalf - finalBpm) <= 0.012) {
    const snapSpb = 60 / snappedHalf;
    // Re-center median phase for the exact DAW tempo
    const rawList = buildBeatList(snappedHalf, finalPhase % snapSpb);
    const m0 = measureBeatTimesAgainstOnsets(curves, rawList, 0.035);
    const adjPhase = (((finalPhase % snapSpb) + m0.medianErrSec) % snapSpb + snapSpb) % snapSpb;
    const mSnap = measureBeatTimesAgainstOnsets(curves, buildBeatList(snappedHalf, adjPhase), 0.035);
    if (
      Math.abs(mSnap.driftSec) <= 0.006 &&
      mSnap.madSec <= finalMeas.madSec + 0.0012 &&
      mSnap.hitRate >= finalMeas.hitRate - 0.015
    ) {
      finalBpm = snappedHalf;
      finalPhase = adjPhase;
      finalMeas = mSnap;
    }
  }

  // Check if half-beat still beats on-beat kicks after regression
  if (finalMeas.isHalfBeatOff) {
    const s = 60 / finalBpm;
    const shiftedPh = (finalPhase + s * 0.5) % s;
    const shiftedMeas = measureBeatTimesAgainstOnsets(curves, buildBeatList(finalBpm, shiftedPh), 0.035);
    if (
      shiftedMeas.meanKickScore > finalMeas.meanKickScore * 1.2 &&
      shiftedMeas.meanBodyScore > finalMeas.meanBodyScore * 1.08
    ) {
      finalPhase = shiftedPh;
      finalMeas = shiftedMeas;
    }
  }

  // Penalize half-tempo candidates ONLY when genuine drum-body (kick/snare, 20-1500Hz) hits sit
  // on midpoints — NOT pure >2kHz 8th-note hi-hats on 68-95 BPM Hip-Hop/R&B/Reggaeton!
  let halfTempoPenalty = 1.0;
  if (
    finalBpm < 100 &&
    finalMeas.midpointBodyHitRate >= 0.45 &&
    (finalMeas.midpointBodyRatio >= 0.34 || finalMeas.midpointKickRatio >= 0.28)
  ) {
    const missedEnergy = Math.min(
      0.55,
      finalMeas.midpointBodyHitRate *
        Math.max(finalMeas.midpointBodyRatio, finalMeas.midpointKickRatio) *
        0.55
    );
    halfTempoPenalty = Math.max(0.45, 1.0 - missedEnergy);
  }

  // Factor beatCoverage AND kickRecall so:
  // - empty-odd-beat double-BPM candidates (e.g. 144 on 72) lose via beatCoverage
  // - 2/3 & 3/4 sub-harmonic candidates (e.g. 63.33 on 95 BPM Reggaeton) lose decisively via kickRecall!
  const coverageFactor = 0.5 + 0.5 * Math.min(1, finalMeas.beatCoverage * 1.25);
  const recallFactor = 0.5 + 0.5 * Math.min(1, finalMeas.kickRecall * 1.18);

  const quality =
    (finalMeas.meanAttackScore * 0.3 + finalMeas.meanKickScore * 0.45 + finalMeas.meanBodyScore * 0.25) *
    (0.35 + 0.65 * finalMeas.hitRate) *
    coverageFactor *
    recallFactor *
    halfTempoPenalty;

  return {
    bpm: Math.round(finalBpm * 1000) / 1000,
    phaseSec: finalPhase,
    quality,
    measurement: finalMeas,
  };
}

/**
 * Selects Bar 1 Beat 1 (the true musical downbeat among r = 0, 1, 2, 3) using:
 * 1) Kick/bass downbeat onset strength across bars
 * 2) 4-bar / 8-bar phrase entry novelty (new elements & drops enter on Bar 1 Beat 1)
 * Preserves an existing Engine DJ downbeat when it already sits cleanly on an audible bar start.
 */
function selectExactDownbeatOriginSec(
  curves: OnsetCurveSet,
  bpm: number,
  beatPhaseSec: number,
  existingBeat?: BeatData | null
): { originSec: number; existingBarMismatch: boolean } {
  const { attackOnset, kickOnset, energyEnv, lowEnv, fps, durationSec } = curves;
  const spb = 60 / bpm;
  const n = energyEnv.length;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    if (energyEnv[i] > peak) peak = energyEnv[i];
  }
  if (peak <= 0) return { originSec: beatPhaseSec, existingBarMismatch: false };

  // Locate first real audible audio onset (ignoring leading digital silence)
  const thresh = Math.max(1e-5, peak * 0.07);
  let firstAudioFrame = 0;
  for (let i = 0; i < n; i++) {
    if (energyEnv[i] >= thresh) {
      firstAudioFrame = i;
      break;
    }
  }
  const firstAudioSec = firstAudioFrame / fps;

  const k0 = Math.max(0, Math.round((firstAudioSec - 0.02 - beatPhaseSec) / spb));
  const candidates = [0, 1, 2, 3].map((r) => beatPhaseSec + (k0 + r) * spb);

  // Prefix sum of full & low energy for fast 4-bar phrase boundary novelty
  const preE = new Float64Array(n + 1);
  const preL = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    preE[i + 1] = preE[i] + energyEnv[i];
    preL[i + 1] = preL[i] + lowEnv[i];
  }
  const meanRange = (pre: Float64Array, t0: number, t1: number): number => {
    const i0 = Math.max(0, Math.min(n, Math.round(t0 * fps)));
    const i1 = Math.max(i0 + 1, Math.min(n, Math.round(t1 * fps)));
    return (pre[i1] - pre[i0]) / Math.max(1, i1 - i0);
  };

  const scores = [0, 0, 0, 0];
  for (let r = 0; r < 4; r++) {
    const origin = candidates[r];
    if (origin >= durationSec) continue;
    let barAccent = 0;
    let barNovelty = 0;
    let barsChecked = 0;
    const barDur = 4 * spb;
    const maxBars = Math.min(64, Math.floor((durationSec - origin) / barDur));
    for (let bar = 0; bar < maxBars; bar++) {
      const tBar = origin + bar * barDur;
      const aVal = sampleOnsetAtSec(attackOnset, fps, tBar);
      const kVal = sampleOnsetAtSec(kickOnset, fps, tBar);
      barAccent += aVal * 0.45 + kVal * 0.55;

      // Measure structural entry jump on 4-bar / 8-bar boundaries
      if (bar >= 1) {
        const beforeE = meanRange(preE, tBar - barDur, tBar);
        const afterE = meanRange(preE, tBar, tBar + barDur);
        const beforeL = meanRange(preL, tBar - barDur, tBar);
        const afterL = meanRange(preL, tBar, tBar + barDur);
        const jump = Math.abs(afterE - beforeE) + Math.abs(afterL - beforeL) * 1.4;
        barNovelty += jump * (bar % 4 === 0 ? 1.35 : 1.0);
      }
      barsChecked++;
    }
    scores[r] = barsChecked > 0 ? (barAccent / barsChecked) + (barNovelty / barsChecked) * 1.8 : 0;
  }

  let bestR = 0;
  for (let r = 1; r < 4; r++) {
    if (scores[r] > scores[bestR]) bestR = r;
  }
  const bestOrigin = Math.max(0, candidates[bestR]);

  // If the database already has a valid beatgrid, preserve its Beat 1 bar index ONLY when
  // it is already audible (not sitting in intro silence) and musically reasonable.
  if (existingBeat && existingBeat.grid && existingBeat.grid.length >= 2) {
    const sr = existingBeat.sample_rate || 44100;
    const baseBeat0Sec = fluidBeatToSample(existingBeat, 0) / sr;
    if (Number.isFinite(baseBeat0Sec) && baseBeat0Sec >= firstAudioSec - 2 * spb) {
      const kNearest = Math.round((baseBeat0Sec - beatPhaseSec) / spb);
      const snappedExisting = beatPhaseSec + kNearest * spb;
      if (snappedExisting >= -0.05) {
        const rExisting = (((kNearest - k0) % 4) + 4) % 4;
        const bestScore = Math.max(1e-6, scores[bestR]);
        // Keep Engine DJ's Beat 1 bar alignment unless it is clearly beaten by another bar beat
        if (scores[rExisting] >= bestScore * 0.72) {
          return { originSec: Math.max(0, snappedExisting), existingBarMismatch: false };
        }
        return { originSec: bestOrigin, existingBarMismatch: true };
      }
    }
  }

  return { originSec: bestOrigin, existingBarMismatch: false };
}

/**
 * Adaptive phase-locked Fluid Beatgrid tracker for genuine live-drummer / vinyl tempo drift.
 * Immediately returns null for steady electronic tracks (MAD < 8ms & hitRate > 0.85 & drift < 18ms)
 * so quantized tracks always stay clean 2-marker constant-BPM Engine DJ grids.
 */
function tryFitFluidBeatgridFromPeaks(
  curves: OnsetCurveSet,
  steady: FittedSteadyCandidate,
  originSec: number,
  targetSr: number,
  totalSamples: number,
  rawFooter?: Uint8Array
): { beatData: BeatData; info: FluidBeatgridInfo; madSec: number; hitRate: number } | null {
  // Fast exit: steady quantized tracks never need Fluid tempo anchors
  if (
    steady.measurement.madSec < 0.008 &&
    steady.measurement.hitRate > 0.85 &&
    Math.abs(steady.measurement.driftSec) < 0.018
  ) {
    return null;
  }

  const { attackOnset, kickOnset, fps, durationSec } = curves;
  const seedSpb = 60 / steady.bpm;
  if (durationSec < 24 || seedSpb <= 0.25) return null;

  // Threshold for genuine beat transients
  const n = attackOnset.length;
  const nonZero: number[] = [];
  const stride = Math.max(1, Math.floor(n / 6000));
  for (let i = 0; i < n; i += stride) {
    if (attackOnset[i] > 1e-4) nonZero.push(attackOnset[i]);
  }
  const p92 = quantileOf(nonZero, 0.92);
  const minPeak = Math.max(1e-4, p92 * 0.16);

  // Pick the tightest locked 8-beat seed window near the middle of the track
  const totalBeatsEst = Math.floor((durationSec - originSec) / seedSpb);
  if (totalBeatsEst < 48) return null;

  // Local BPM + phase search in a 20s anchor window near the middle of the track
  const midSec = Math.max(10, Math.min(durationSec - 15, durationSec * 0.45));
  const winStart = Math.max(0, midSec - 10);
  const winEnd = Math.min(durationSec, midSec + 10);
  let anchorBpm = steady.bpm;
  let anchorPhase = originSec;
  let bestAnchorScore = -1;

  for (let dBpm = -4.0; dBpm <= 4.0; dBpm += 0.25) {
    const b = steady.bpm + dBpm;
    if (b < 58 || b > 200) continue;
    const s = 60 / b;
    const steps = 40;
    for (let p = 0; p < steps; p++) {
      const ph = (p / steps) * s;
      const sc =
        scoreBpmPhase(attackOnset, fps, b, ph, winStart, winEnd) * 0.55 +
        scoreBpmPhase(kickOnset, fps, b, ph, winStart, winEnd) * 0.45;
      if (sc > bestAnchorScore) {
        bestAnchorScore = sc;
        anchorBpm = b;
        anchorPhase = ph;
      }
    }
  }
  const anchorSpb = 60 / anchorBpm;
  const seedBeatSec = anchorPhase + Math.round((midSec - anchorPhase) / anchorSpb) * anchorSpb;
  const seedPk = findPeakNearSec(attackOnset, kickOnset, fps, seedBeatSec, 0.04, minPeak);
  const startTime = seedPk ? seedPk.sec : seedBeatSec;

  // Adaptive phase-locked tracker walking forward & backward from startTime
  const minSpb = seedSpb * 0.88;
  const maxSpb = seedSpb * 1.12;
  const trackDirection = (dir: 1 | -1): { relBeat: number; sec: number; matched: boolean }[] => {
    const pts: { relBeat: number; sec: number; matched: boolean }[] = [];
    let curSec = startTime;
    let curSpb = anchorSpb;
    let consecutiveMisses = 0;
    let relBeat = 0;

    while (true) {
      relBeat += dir;
      const predSec = curSec + dir * curSpb;
      if (predSec < 0 || predSec >= durationSec) break;
      const rad = Math.min(0.055, curSpb * (consecutiveMisses > 2 ? 0.16 : 0.12));
      const pk = findPeakNearSec(attackOnset, kickOnset, fps, predSec, rad, minPeak);
      if (pk) {
        const err = pk.sec - predSec;
        const measuredSpb = dir * (pk.sec - curSec);
        // Smooth PLL update: lock tightly to real kick while filtering single-beat jitter
        curSec = predSec + err * 0.72;
        if (measuredSpb >= minSpb && measuredSpb <= maxSpb) {
          curSpb = curSpb * 0.84 + measuredSpb * 0.16;
        }
        consecutiveMisses = 0;
        pts.push({ relBeat, sec: pk.sec, matched: true });
      } else {
        curSec = predSec;
        consecutiveMisses++;
        pts.push({ relBeat, sec: predSec, matched: false });
      }
    }
    return pts;
  };

  const bwd = trackDirection(-1).reverse();
  const fwd = trackDirection(1);
  const allPts = [...bwd, { relBeat: 0, sec: startTime, matched: true }, ...fwd];
  if (allPts.length < 48) return null;

  // Re-index beats so Beat 0 aligns closest to steady originSec
  let closestIdx = 0;
  let closestDist = Infinity;
  for (let i = 0; i < allPts.length; i++) {
    const d = Math.abs(allPts[i].sec - originSec);
    if (d < closestDist) {
      closestDist = d;
      closestIdx = i;
    }
  }
  const beatOffset = allPts[closestIdx].relBeat;
  const indexed = allPts
    .map((p) => ({ beat: p.relBeat - beatOffset, sec: p.sec, matched: p.matched }))
    .filter((p) => p.beat >= 0);
  if (indexed.length < 40) return null;

  // Group matched tracked beats into 16-beat (4-bar) blocks and fit clean piecewise anchors
  const blockSize = 16;
  const maxBeat = indexed[indexed.length - 1].beat;
  const blockAnchors: { beat: number; sec: number; localSpb: number }[] = [];

  for (let b0 = 0; b0 <= maxBeat - 8; b0 += blockSize) {
    const pts = indexed.filter((p) => p.matched && p.beat >= b0 && p.beat < b0 + blockSize);
    if (pts.length < 6) continue;
    const kBar = pts.reduce((a, p) => a + p.beat, 0) / pts.length;
    const tBar = pts.reduce((a, p) => a + p.sec, 0) / pts.length;
    let num = 0;
    let den = 0;
    for (const p of pts) {
      num += (p.beat - kBar) * (p.sec - tBar);
      den += (p.beat - kBar) * (p.beat - kBar);
    }
    const localSpb = den > 1 ? Math.max(minSpb, Math.min(maxSpb, num / den)) : seedSpb;
    const secAtB0 = tBar + (b0 - kBar) * localSpb;
    if (secAtB0 >= 0 && secAtB0 < durationSec) {
      blockAnchors.push({ beat: b0, sec: secAtB0, localSpb });
    }
  }
  if (blockAnchors.length < 4) return null;

  // Check if local BPM actually varies across the track (>= 0.8 BPM spread)
  const bpms = blockAnchors.map((a) => 60 / a.localSpb);
  const bpmSpread = Math.max(...bpms) - Math.min(...bpms);
  if (bpmSpread < 0.8) return null;

  // Build sparse Engine DJ anchors (only insert new anchor when linear extrapolation drifts >= 12ms)
  const firstBlk = blockAnchors[0];
  const originAt0Sec = firstBlk.sec - firstBlk.beat * firstBlk.localSpb;
  const originPos = Math.round(Math.max(0, originAt0Sec) * targetSr * 100) / 100;
  const firstSpbSamples = firstBlk.localSpb * targetSr;
  const preBars = originPos > 4 * firstSpbSamples ? Math.ceil(originPos / (4 * firstSpbSamples)) : 1;
  const markers: BeatMarker[] = [
    {
      pos: Math.round((originPos - 4 * preBars * firstSpbSamples) * 100) / 100,
      beat: -4 * preBars,
    },
    { pos: originPos, beat: 0 },
  ];

  let lastAnchorBeat = 0;
  let lastAnchorSec = originPos / targetSr;
  let lastLocalSpb = firstBlk.localSpb;

  for (let i = 1; i < blockAnchors.length; i++) {
    const blk = blockAnchors[i];
    if (blk.beat < lastAnchorBeat + 16) continue;
    const predictedSec = lastAnchorSec + (blk.beat - lastAnchorBeat) * lastLocalSpb;
    if (Math.abs(blk.sec - predictedSec) >= 0.012) {
      const segSpb = (blk.sec - lastAnchorSec) / (blk.beat - lastAnchorBeat);
      const segBpm = 60 / segSpb;
      if (segBpm >= 55 && segBpm <= 205) {
        markers.push({
          pos: Math.round(blk.sec * targetSr * 100) / 100,
          beat: blk.beat,
        });
        lastAnchorBeat = blk.beat;
        lastAnchorSec = blk.sec;
        lastLocalSpb = blk.localSpb;
      }
    }
  }

  if (markers.length < 3) return null;
  const tailSpbSamples = lastLocalSpb * targetSr;
  const lastPos = markers[markers.length - 1].pos;
  const remBeats = Math.max(4, Math.floor((totalSamples - lastPos) / tailSpbSamples) + 1);
  markers.push({
    pos: Math.round((lastPos + remBeats * tailSpbSamples) * 100) / 100,
    beat: lastAnchorBeat + remBeats,
  });

  const fluidBeat: BeatData = {
    sample_rate: targetSr,
    length: totalSamples,
    rawFooter,
    isBeatGridSet: true,
    grid: markers,
  };
  const info = inspectBeatgrid(fluidBeat);
  if (!info.isFluid) return null;
  const evalFluid = evaluateBeatgridOnCurves(curves, fluidBeat);
  // Accept Fluid grid ONLY when it dramatically tightens MAD (>=30%) and improves hit rate
  if (
    evalFluid.madSec <= steady.measurement.madSec * 0.7 &&
    evalFluid.hitRate >= steady.measurement.hitRate + 0.08 &&
    evalFluid.madSec <= 0.015
  ) {
    return { beatData: fluidBeat, info, madSec: evalFluid.madSec, hitRate: evalFluid.hitRate };
  }
  return null;
}

export interface ExactBeatgridAnalysis {
  beatData: BeatData;
  info: FluidBeatgridInfo;
  changed: boolean;
  /** Exact diagnostic measurements of the existing DB beatgrid against real audio peaks */
  existingMetrics: BeatgridAlignmentMetrics;
  /** Exact diagnostic measurements of the proposed beatgrid against real audio peaks */
  proposedMetrics: BeatgridAlignmentMetrics;
  /** Specific human-readable reason(s) why the existing DB beatgrid needed correction */
  reasons: {
    missing: boolean;
    bpmError: boolean;
    octaveHalfError: boolean;
    octaveDoubleError: boolean;
    driftError: boolean;
    phaseError: boolean;
    halfBeatOff: boolean;
    downbeatBarError: boolean;
    fluidDrift: boolean;
  };
}

/**
 * Core high-accuracy beatgrid analyzer & existing-database verifier.
 * Evaluates the existing DB beatgrid beat-by-beat against zero-lag step-flux onset peaks,
 * discovers the true full-track BPM via multi-harmonic autocorrelation + robust Tukey IRLS
 * peak regression, and returns exact corrections whenever the existing DB grid is out of time.
 */
export function analyzeBeatgridExactOnCurves(
  curves: OnsetCurveSet,
  baseBeat: BeatData,
  nominalBpm: number,
  options?: {
    /** Strict audit mode (Beatgrid & Waveform Audit): fixes 12ms+ phase / 0.04+ BPM / 18ms+ drift */
    strictAudit?: boolean;
    /** Optional published original BPM from web search to disambiguate octaves/polyrhythms while locking phase to real audio */
    webReferenceBpm?: number | null;
    /** Confidence of the web reference BPM */
    webConfidence?: 'high' | 'medium' | 'low';
  }
): ExactBeatgridAnalysis {
  const strict = Boolean(options?.strictAudit);
  const webRefBpm =
    options?.webReferenceBpm && options.webReferenceBpm >= 45 && options.webReferenceBpm <= 220
      ? options.webReferenceBpm
      : null;
  const targetSr = baseBeat.sample_rate || 44100;
  const totalSamples = baseBeat.length || Math.round(curves.durationSec * targetSr);
  const existingInfo = inspectBeatgrid(baseBeat);
  const hasExistingGrid = Boolean(
    baseBeat.grid && baseBeat.grid.length >= 2 && existingInfo.exactAvgBpm > 20
  );
  const existingMetrics = hasExistingGrid
    ? evaluateBeatgridOnCurves(curves, baseBeat)
    : {
        score: 0,
        medianPhaseErrorSec: 0,
        earlyPhaseErrorSec: 0,
        latePhaseErrorSec: 0,
        driftSec: 0,
        madSec: 0,
        hitRate: 0,
        isHalfBeatOff: false,
        taps: 0,
      };

  const emptyReasons = {
    missing: !hasExistingGrid,
    bpmError: false,
    octaveHalfError: false,
    octaveDoubleError: false,
    driftError: false,
    phaseError: false,
    halfBeatOff: false,
    downbeatBarError: false,
    fluidDrift: false,
  };

  if (curves.attackOnset.length < curves.fps * 4) {
    return {
      beatData: baseBeat,
      info: existingInfo,
      changed: false,
      existingMetrics,
      proposedMetrics: existingMetrics,
      reasons: emptyReasons,
    };
  }

  // 1. Discover all plausible full-track candidate BPMs (Web ref + DB BPM + octaves + top autocorr peaks)
  const hint =
    Number(nominalBpm) >= 45 && Number(nominalBpm) <= 220
      ? Number(nominalBpm)
      : existingInfo.exactAvgBpm >= 45 && existingInfo.exactAvgBpm <= 220
      ? existingInfo.exactAvgBpm
      : null;

  const candidateSeeds = discoverCandidateBpms(curves, hint, webRefBpm);
  const fitted: FittedSteadyCandidate[] = [];
  for (const seed of candidateSeeds) {
    const f = fitExactSteadyCandidate(curves, seed);
    // Deduplicate candidates that converged to the same BPM
    if (!fitted.some((prev) => Math.abs(prev.bpm - f.bpm) < 0.05)) {
      fitted.push(f);
    }
  }
  // Ensure the 2x octave and 1.5x harmonic of the top candidate are always fitted when in DJ range
  // so we can directly verify whether the top candidate is a half-tempo or 2/3 sub-harmonic grid.
  fitted.sort((a, b) => b.quality - a.quality);
  if (fitted.length > 0 && fitted[0].bpm < 98 && fitted[0].bpm * 2 <= 196) {
    const dblTarget = fitted[0].bpm * 2;
    if (!fitted.some((c) => Math.abs(c.bpm - dblTarget) < 1.2)) {
      fitted.push(fitExactSteadyCandidate(curves, dblTarget));
    }
  }
  if (fitted.length > 0 && fitted[0].bpm < 115 && fitted[0].bpm * 1.5 <= 185) {
    const threeHalves = fitted[0].bpm * 1.5;
    if (!fitted.some((c) => Math.abs(c.bpm - threeHalves) < 1.2)) {
      fitted.push(fitExactSteadyCandidate(curves, threeHalves));
    }
  }
  fitted.sort((a, b) => b.quality - a.quality);
  let winner = fitted[0];

  // Pairwise octave (2x / 0.5x) & harmonic (3/2) disambiguation using DRUM BODY (20-1500Hz) & KICK evidence!
  // - Prevents halving tracks where Beats 1 & 3 are louder than Beats 2 & 4
  // - Detects tracks whose DB BPM was previously halved (64->128, 70->140, 87->174, 66->132)
  // - NEVER falsely doubles 68-95 BPM Hip-Hop/R&B/Reggaeton whose 8th-note midpoints are pure hi-hats!
  // - Rejects 2/3 sub-harmonics (e.g. 63.33 BPM on 95 BPM Reggaeton) via kickRecall!
  if (fitted.length > 1) {
    for (let i = 1; i < fitted.length; i++) {
      const alt = fitted[i];
      const ratio = alt.bpm / Math.max(1, winner.bpm);
      const isDouble = Math.abs(ratio - 2) < 0.035;
      const isHalf = Math.abs(ratio - 0.5) < 0.025;
      const isThreeHalves = Math.abs(ratio - 1.5) < 0.035;
      if (!isDouble && !isHalf && !isThreeHalves) continue;

      if (isThreeHalves && alt.bpm <= 185) {
        const wM = winner.measurement;
        const aM = alt.measurement;
        // True tempo (e.g. 95 BPM Reggaeton) captures far more kicks than its 2/3 sub-harmonic (63.33 BPM)
        if (
          aM.kickRecall > wM.kickRecall + 0.14 &&
          aM.hitRate >= 0.55 &&
          aM.meanKickScore >= wM.meanKickScore * 0.72
        ) {
          winner = alt;
          break;
        }
      }

      if (isDouble && alt.bpm <= 195) {
        const wM = winner.measurement;
        const aM = alt.measurement;
        // Require consistent drum-body (kick or snare, 20-1500Hz) hits across BOTH odd beats
        // (beats 2 & 4 of every bar, midpointBodyHitRate >= 0.72) — NOT pure hi-hats AND NOT
        // half-bar syncopations like Reggaeton dembow snares on 1.5 & 3.5 (midpointBodyHitRate ~0.50)!
        const hasRealOddBodyBeats =
          wM.midpointBodyHitRate >= 0.72 &&
          (wM.midpointBodyRatio >= 0.42 || wM.midpointKickRatio >= 0.34) &&
          aM.hitRate >= 0.55 &&
          aM.beatCoverage >= wM.beatCoverage * 0.62;
        const inDjZone =
          winner.bpm < 92 &&
          alt.bpm >= 92 &&
          alt.bpm <= 185 &&
          wM.midpointBodyHitRate >= 0.58 &&
          (wM.midpointBodyRatio >= 0.32 || wM.midpointKickRatio >= 0.25) &&
          aM.hitRate >= 0.56 &&
          aM.beatCoverage >= wM.beatCoverage * 0.58;
        if (hasRealOddBodyBeats || inDjZone) {
          winner = alt;
          break;
        }
      }

      // Respect existing DB octave when both octaves are musically valid, EXCEPT never let a
      // halved DB BPM (<95) override a clearly proven 2x tempo that has real drum-body beats on 2 & 4!
      if (
        hint &&
        Math.abs(alt.bpm - hint) / hint < 0.035 &&
        alt.bpm >= 62 &&
        alt.bpm <= 195
      ) {
        if (
          isDouble &&
          alt.measurement.hitRate >= 0.5 &&
          alt.measurement.beatCoverage >= winner.measurement.beatCoverage * 0.55 &&
          (winner.measurement.midpointBodyHitRate >= 0.3 || winner.measurement.midpointBodyRatio >= 0.25)
        ) {
          // Existing DB is the faster octave (e.g. 128 BPM) and fits real audio beats -> NEVER halve it!
          winner = alt;
          break;
        }
        if (
          isHalf &&
          alt.bpm >= 64 &&
          alt.measurement.midpointBodyHitRate < 0.3 &&
          alt.measurement.midpointBodyRatio < 0.26 &&
          alt.measurement.midpointKickRatio < 0.2 &&
          alt.measurement.hitRate >= 0.55
        ) {
          // Existing DB is genuinely a slow track (midpoints only have hi-hats, no kicks/snares) -> preserve slow octave!
          winner = alt;
          break;
        }
      }
    }
  }

  // Web Reference BPM audio-verified disambiguation:
  // When a verified Web Original BPM is provided AND its audio-fitted candidate tightly aligns
  // to real audio beats, use it to resolve octave (×2/÷2) or polyrhythmic (3/2, 2/3, 4/3, 3/4) ties
  // while keeping sub-millisecond phase locked to the actual audio kicks!
  if (webRefBpm) {
    const webCand = fitted.find(
      (c) => Math.abs(c.bpm - webRefBpm) <= Math.max(1.25, webRefBpm * 0.022)
    );
    if (webCand && webCand !== winner) {
      const rWeb = webCand.bpm / Math.max(1, winner.bpm);
      const isHarmonicRelation =
        Math.abs(rWeb - 2) < 0.05 ||
        Math.abs(rWeb - 0.5) < 0.04 ||
        Math.abs(rWeb - 1.5) < 0.05 ||
        Math.abs(rWeb - 2 / 3) < 0.04 ||
        Math.abs(rWeb - 4 / 3) < 0.05 ||
        Math.abs(rWeb - 0.75) < 0.04;
      const webFitsAudio =
        webCand.measurement.hitRate >= 0.55 &&
        webCand.measurement.madSec <= 0.015 &&
        webCand.measurement.beatCoverage >= 0.42;
      if (
        webFitsAudio &&
        (isHarmonicRelation || webCand.quality >= winner.quality * 0.86)
      ) {
        winner = webCand;
      }
    }
  }

  // HARD SAFEGUARD: Never silently halve an existing valid Engine DJ BPM (existing / 2)
  // unless the existing tempo literally has ZERO regular drum-body energy on its odd beats!
  if (hasExistingGrid && existingInfo.exactAvgBpm >= 85 && existingInfo.exactAvgBpm <= 195) {
    const winRatio = winner.bpm / existingInfo.exactAvgBpm;
    if (Math.abs(winRatio - 0.5) < 0.04) {
      const existingOctaveCand =
        fitted.find((c) => Math.abs(c.bpm - existingInfo.exactAvgBpm) / existingInfo.exactAvgBpm < 0.04) ||
        fitExactSteadyCandidate(curves, existingInfo.exactAvgBpm);
      const wM = winner.measurement;
      const eM = existingOctaveCand.measurement;
      const existingHasRealBeats =
        eM.hitRate >= 0.45 &&
        (wM.midpointBodyHitRate >= 0.28 || wM.midpointBodyRatio >= 0.24 || wM.midpointKickRatio >= 0.18);
      if (existingHasRealBeats) {
        winner = existingOctaveCand;
      }
    }
  }

  // 2. Select exact Bar 1 Beat 1 downbeat origin
  const { originSec: steadyOriginSec, existingBarMismatch } = selectExactDownbeatOriginSec(
    curves,
    winner.bpm,
    winner.phaseSec,
    hasExistingGrid ? baseBeat : null
  );

  // 3. Build razor-sharp Engine DJ 2-marker constant-BPM grid (written to BOTH default & adjusted
  // when repairing so Engine DJ desktop & hardware always load the exact fixed grid)
  const spbSamples = (targetSr * 60) / winner.bpm;
  const originPos = Math.round(steadyOriginSec * targetSr * 100) / 100;
  const preRollBars = originPos > 4 * spbSamples ? Math.ceil(originPos / (4 * spbSamples)) : 1;
  const firstBeat = -4 * preRollBars;
  const lastBeat = Math.max(4, Math.floor((totalSamples - originPos) / spbSamples) + 1);
  const steadyBeat: BeatData = {
    sample_rate: targetSr,
    length: totalSamples,
    // Leave defaultGrid undefined on repaired beatData so encodeBeatData syncs both grids cleanly
    rawFooter: baseBeat.rawFooter,
    isBeatGridSet: true,
    grid: [
      { pos: Math.round((originPos + firstBeat * spbSamples) * 100) / 100, beat: firstBeat },
      { pos: Math.round((originPos + lastBeat * spbSamples) * 100) / 100, beat: lastBeat },
    ],
  };
  let proposedBeat = steadyBeat;
  let proposedInfo = inspectBeatgrid(steadyBeat);
  let proposedMetrics = evaluateBeatgridOnCurves(curves, steadyBeat);
  let isNewFluid = false;

  // 4. Check for genuine live-drummer / vinyl variable-tempo Fluid Beatgrid
  const fluidFit = tryFitFluidBeatgridFromPeaks(
    curves,
    winner,
    steadyOriginSec,
    targetSr,
    totalSamples,
    baseBeat.rawFooter
  );
  if (fluidFit) {
    proposedBeat = fluidFit.beatData;
    proposedInfo = fluidFit.info;
    proposedMetrics = evaluateBeatgridOnCurves(curves, fluidFit.beatData);
    isNewFluid = !existingInfo.isFluid;
  }

  if (!hasExistingGrid) {
    return {
      beatData: proposedBeat,
      info: proposedInfo,
      changed: true,
      existingMetrics,
      proposedMetrics,
      reasons: {
        ...emptyReasons,
        missing: true,
        fluidDrift: isNewFluid,
      },
    };
  }

  // 5. Compare existing DB beatgrid directly against our exact regressed grid
  const bpmDelta = Math.abs(proposedInfo.exactAvgBpm - existingInfo.exactAvgBpm);
  const absExistingPhaseMs = Math.abs(existingMetrics.medianPhaseErrorSec) * 1000;
  const absExistingDriftMs = Math.abs(existingMetrics.driftSec) * 1000;
  const existingMadMs = existingMetrics.madSec * 1000;
  const proposedMadMs = proposedMetrics.madSec * 1000;

  // Thresholds:
  // - strictAudit (Beatgrid & Waveform Audit): fixes every real timing error (>=0.04 BPM, >=18ms drift, >=12ms phase, half-beat offbeat)
  // - automatic background mode (Cue Gen / Playlist Creator): conservative so already-close Engine DJ grids stay untouched
  const bpmThresh = strict ? 0.04 : 0.15;
  const driftThreshMs = strict ? 18 : 35;
  const phaseThreshMs = strict ? 12 : 28;

  const clearlyImprovesAccuracy =
    proposedMetrics.hitRate >= existingMetrics.hitRate + 0.04 ||
    proposedMadMs <= existingMadMs * 0.78 ||
    existingMadMs - proposedMadMs >= 6 ||
    proposedMetrics.score > existingMetrics.score * 1.06;

  // Guard against silent / beatless / purely ambient audio overwriting an existing valid Engine DJ grid
  const hasAudioBeatEvidence =
    proposedMetrics.hitRate >= 0.25 && proposedMetrics.score > 0.005;

  const bpmRatio =
    existingInfo.exactAvgBpm > 0 ? proposedInfo.exactAvgBpm / existingInfo.exactAvgBpm : 1;
  const octaveHalfError =
    hasAudioBeatEvidence &&
    Math.abs(bpmRatio - 2.0) < 0.05 &&
    proposedMetrics.hitRate >= 0.5 &&
    ((existingMetrics.midpointBodyHitRate ?? existingMetrics.midpointHitRate ?? 0) >= 0.32 ||
      Boolean(webRefBpm && Math.abs(webRefBpm - proposedInfo.exactAvgBpm) <= Math.max(1.5, webRefBpm * 0.025)));
  const octaveDoubleError =
    hasAudioBeatEvidence &&
    Math.abs(bpmRatio - 0.5) < 0.035 &&
    proposedMetrics.hitRate >= 0.55 &&
    (proposedMetrics.midpointBodyHitRate ?? proposedMetrics.midpointHitRate ?? 0) < 0.22 &&
    ((existingMetrics.beatCoverage ?? 1) < (proposedMetrics.beatCoverage ?? 1) * 0.68 ||
      Boolean(webRefBpm && Math.abs(webRefBpm - proposedInfo.exactAvgBpm) <= Math.max(1.5, webRefBpm * 0.025)));

  const bpmError =
    hasAudioBeatEvidence &&
    (octaveHalfError ||
      octaveDoubleError ||
      (bpmDelta >= bpmThresh &&
        Math.abs(bpmRatio - 0.5) >= 0.04 &&
        (clearlyImprovesAccuracy || bpmDelta >= 0.35)));
  const driftError =
    hasAudioBeatEvidence &&
    absExistingDriftMs >= driftThreshMs &&
    Math.abs(proposedMetrics.driftSec) * 1000 <= absExistingDriftMs * 0.65 &&
    clearlyImprovesAccuracy;
  const phaseError =
    hasAudioBeatEvidence && absExistingPhaseMs >= phaseThreshMs && clearlyImprovesAccuracy;
  const halfBeatOff =
    hasAudioBeatEvidence && existingMetrics.isHalfBeatOff && !proposedMetrics.isHalfBeatOff;
  const downbeatBarError =
    hasAudioBeatEvidence &&
    strict &&
    existingBarMismatch &&
    proposedMetrics.hitRate >= existingMetrics.hitRate - 0.02 &&
    proposedMadMs <= existingMadMs + 2;

  const changed = Boolean(
    bpmError ||
      octaveHalfError ||
      octaveDoubleError ||
      driftError ||
      phaseError ||
      halfBeatOff ||
      downbeatBarError ||
      (hasAudioBeatEvidence && isNewFluid)
  );

  return {
    beatData: changed ? proposedBeat : baseBeat,
    info: changed ? proposedInfo : existingInfo,
    changed,
    existingMetrics,
    proposedMetrics: changed ? proposedMetrics : existingMetrics,
    reasons: {
      missing: false,
      bpmError,
      octaveHalfError,
      octaveDoubleError,
      driftError,
      phaseError,
      halfBeatOff,
      downbeatBarError,
      fluidDrift: isNewFluid,
    },
  };
}

/**
 * Exact sample-preserving octave rescaler for Engine DJ BeatData (factor = 2 doubles BPM,
 * factor = 0.5 halves BPM) while keeping Beat 0 and every anchor locked to its exact audio sample.
 * Leaves `defaultGrid` undefined so `encodeBeatData` syncs BOTH Engine DJ grids cleanly.
 */
export function rescaleBeatDataOctave(beat: BeatData, factor: 2 | 0.5): BeatData {
  const sr = beat.sample_rate > 0 ? beat.sample_rate : 44100;
  const totalSamples = Math.max(0, beat.length || 0);
  if (!beat.grid || beat.grid.length < 2) {
    return { ...beat };
  }

  const info = inspectBeatgrid(beat);
  const baseBpm = info.exactAvgBpm || info.avgBpm || 128;
  const targetBpm = Math.max(40, Math.min(250, Math.round(baseBpm * factor * 1000) / 1000));
  const beat0Pos = fluidBeatToSample(beat, 0);

  // Constant-BPM 2-marker grid: rebuild cleanly around exact Beat 0 sample position
  if (!info.isFluid || beat.grid.length === 2) {
    const spbSamples = (sr * 60) / targetBpm;
    const preRollBars = beat0Pos > 4 * spbSamples ? Math.ceil(beat0Pos / (4 * spbSamples)) : 1;
    const firstBeat = -4 * preRollBars;
    const lastBeat = Math.max(4, Math.floor((totalSamples - beat0Pos) / spbSamples) + 1);
    return {
      sample_rate: sr,
      length: totalSamples,
      rawFooter: beat.rawFooter,
      isBeatGridSet: true,
      grid: [
        { pos: Math.round((beat0Pos + firstBeat * spbSamples) * 100) / 100, beat: firstBeat },
        { pos: Math.round((beat0Pos + lastBeat * spbSamples) * 100) / 100, beat: lastBeat },
      ],
    };
  }

  // Multi-anchor Fluid Beatgrid: preserve exact sample alignment when doubling or halving beats
  const scaled: BeatMarker[] = [];
  for (const m of beat.grid) {
    if (factor === 2) {
      const intBeat = Math.round(m.beat * 2);
      if (scaled.length > 0 && intBeat <= scaled[scaled.length - 1].beat) continue;
      scaled.push({ pos: Math.round(m.pos * 100) / 100, beat: intBeat });
    } else {
      // Halving: target beat k must sit at the exact sample of original beat 2*k
      const intBeat = Math.ceil(m.beat * 0.5);
      if (scaled.length > 0 && intBeat <= scaled[scaled.length - 1].beat) continue;
      const exactPos =
        m.beat % 2 === 0 ? m.pos : fluidBeatToSample(beat, intBeat * 2);
      if (!Number.isFinite(exactPos)) continue;
      scaled.push({ pos: Math.round(exactPos * 100) / 100, beat: intBeat });
    }
  }
  if (scaled.length < 2) {
    const spbSamples = (sr * 60) / targetBpm;
    const preRollBars = beat0Pos > 4 * spbSamples ? Math.ceil(beat0Pos / (4 * spbSamples)) : 1;
    const firstBeat = -4 * preRollBars;
    const lastBeat = Math.max(4, Math.floor((totalSamples - beat0Pos) / spbSamples) + 1);
    return {
      sample_rate: sr,
      length: totalSamples,
      rawFooter: beat.rawFooter,
      isBeatGridSet: true,
      grid: [
        { pos: Math.round((beat0Pos + firstBeat * spbSamples) * 100) / 100, beat: firstBeat },
        { pos: Math.round((beat0Pos + lastBeat * spbSamples) * 100) / 100, beat: lastBeat },
      ],
    };
  }
  return {
    sample_rate: sr,
    length: totalSamples,
    rawFooter: beat.rawFooter,
    isBeatGridSet: true,
    grid: scaled,
  };
}

/**
 * Estimates BPM (60..185 BPM) and Beat-0 downbeat sample position directly from an AudioBuffer
 * using full-rate zero-lag step-flux onset + multi-harmonic autocorrelation + Tukey peak regression.
 */
export function estimateBpmAndDownbeatFromAudio(
  audioBuffer: AudioBuffer,
  nominalBpmHint?: number | null
): { bpm: number; originSamples: number } {
  const srcSr = audioBuffer.sampleRate || 44100;
  if (audioBuffer.duration < 4) {
    return {
      bpm: nominalBpmHint && nominalBpmHint > 20 ? nominalBpmHint : 128,
      originSamples: 0,
    };
  }
  const curves = extractFullRateOnsetCurves(audioBuffer);
  const emptyBeat: BeatData = {
    sample_rate: srcSr,
    length: audioBuffer.length,
    grid: [],
  };
  const res = analyzeBeatgridExactOnCurves(curves, emptyBeat, nominalBpmHint || 0, {
    strictAudit: true,
  });
  const originSamples =
    res.beatData.grid.length >= 2 ? fluidBeatToSample(res.beatData, 0) : 0;
  return {
    bpm: res.info.exactAvgBpm || res.info.avgBpm || (nominalBpmHint || 128),
    originSamples: Math.max(0, Math.round(originSamples * 100) / 100),
  };
}

/**
 * Envelope-based beatgrid analyzer (used when AudioBuffer is not decoded in memory).
 */
export function analyzeFluidBeatgridFromEnvelope(
  fps: number,
  energyEnv: Float32Array,
  baseBeat: BeatData,
  nominalBpm: number,
  lowEnv?: Float32Array,
  strictAudit = false,
  webReferenceBpm?: number | null
): {
  beatData: BeatData;
  info: FluidBeatgridInfo;
  changed: boolean;
  existingMetrics?: BeatgridAlignmentMetrics;
  proposedMetrics?: BeatgridAlignmentMetrics;
  reasons?: ExactBeatgridAnalysis['reasons'];
} {
  const curves = buildStepOnsetFromEnvelopes(
    fps,
    energyEnv.length / Math.max(1, fps),
    energyEnv,
    lowEnv
  );
  const res = analyzeBeatgridExactOnCurves(curves, baseBeat, nominalBpm, {
    strictAudit,
    webReferenceBpm,
  });
  return res;
}

/**
 * Full-rate AudioBuffer beatgrid analyzer (highest precision: 44.1/48kHz -> 200Hz step-flux).
 */
export function analyzeFluidBeatgridFromAudio(
  audioBuffer: AudioBuffer,
  baseBeat: BeatData,
  nominalBpm: number,
  strictAudit = false,
  webReferenceBpm?: number | null
): ExactBeatgridAnalysis {
  const curves = extractFullRateOnsetCurves(audioBuffer);
  return analyzeBeatgridExactOnCurves(curves, baseBeat, nominalBpm, {
    strictAudit,
    webReferenceBpm,
  });
}

/**
 * Locks a known target BPM (e.g. Web Original BPM) directly to the actual audio kick transients,
 * returning an Engine DJ BeatData whose Beat 1 sits on the exact real downbeat sample.
 */
export function phaseLockTargetBpmToAudio(
  audioBuffer: AudioBuffer,
  baseBeat: BeatData,
  targetBpm: number
): BeatData {
  const targetSr = baseBeat.sample_rate > 0 ? baseBeat.sample_rate : audioBuffer.sampleRate || 44100;
  const durationSec = audioBuffer.duration > 0 ? audioBuffer.duration : audioBuffer.length / (audioBuffer.sampleRate || 44100);
  const totalSamples = baseBeat.length > 0 ? baseBeat.length : Math.round(durationSec * targetSr);
  const curves = extractFullRateOnsetCurves(audioBuffer);
  const { attackOnset, kickOnset, bodyOnset, fps } = curves;
  const spb = 60 / Math.max(40, Math.min(250, targetBpm));
  const combined = new Float32Array(attackOnset.length);
  for (let i = 0; i < attackOnset.length; i++) {
    combined[i] = attackOnset[i] * 0.45 + bodyOnset[i] * 0.3 + kickOnset[i] * 0.25;
  }
  const steps = Math.max(48, Math.min(200, Math.round(spb * 200)));
  let bestPhase = 0;
  let bestScore = -1;
  for (let p = 0; p < steps; p++) {
    const ph = (p / steps) * spb;
    const sc = scoreBpmPhase(combined, fps, targetBpm, ph, 0, durationSec);
    if (sc > bestScore) {
      bestScore = sc;
      bestPhase = ph;
    }
  }
  // Sub-millisecond phase zoom (±8ms in 0.5ms steps)
  let finePhase = bestPhase;
  let fineScore = bestScore;
  const fineRadius = Math.min(0.008, spb / Math.max(16, steps));
  for (let d = -fineRadius; d <= fineRadius + 1e-6; d += 0.0005) {
    const ph = ((bestPhase + d) % spb + spb) % spb;
    const sc = scoreBpmPhase(combined, fps, targetBpm, ph, 0, durationSec);
    if (sc > fineScore) {
      fineScore = sc;
      finePhase = ph;
    }
  }
  const { originSec } = selectExactDownbeatOriginSec(
    curves,
    targetBpm,
    finePhase,
    baseBeat.grid && baseBeat.grid.length >= 2 ? baseBeat : null
  );
  const spbSamples = (targetSr * 60) / targetBpm;
  const originPos = Math.round(originSec * targetSr * 100) / 100;
  const preRollBars = originPos > 4 * spbSamples ? Math.ceil(originPos / (4 * spbSamples)) : 1;
  const firstBeat = -4 * preRollBars;
  const lastBeat = Math.max(4, Math.floor((totalSamples - originPos) / spbSamples) + 1);
  return {
    sample_rate: targetSr,
    length: totalSamples,
    rawFooter: baseBeat.rawFooter,
    isBeatGridSet: true,
    grid: [
      { pos: Math.round((originPos + firstBeat * spbSamples) * 100) / 100, beat: firstBeat },
      { pos: Math.round((originPos + lastBeat * spbSamples) * 100) / 100, beat: lastBeat },
    ],
  };
}

// --------------------------------------------------------------------------- Song Structure

export type SongSectionKind =
  | 'intro'
  | 'verse'
  | 'build'
  | 'drop'
  | 'breakdown'
  | 'rebuild'
  | 'chorus'
  | 'outro';

export interface SongSectionSpan {
  label: string;
  kind: SongSectionKind;
  startSec: number;
  endSec: number;
  startBar: number;
  endBar: number;
  energy: number;
  color: string;
}

const SECTION_HEX: Record<SongSectionKind, string> = {
  intro: '#0284c7',
  verse: '#0d9488',
  build: '#d97706',
  drop: '#dc2626',
  breakdown: '#ea580c',
  rebuild: '#f59e0b',
  chorus: '#16a34a',
  outro: '#7c3aed',
};

function kindFromLabel(label: string): SongSectionKind {
  const low = label.toLowerCase();
  if (low.includes('intro')) return 'intro';
  if (low.includes('rebuild')) return 'rebuild';
  if (low.includes('build')) return 'build';
  if (low.includes('drop')) return 'drop';
  if (low.includes('break')) return 'breakdown';
  if (low.includes('outro') || low.includes('fade') || low.includes('mix-out')) return 'outro';
  if (low.includes('chorus') || low.includes('groove') || low.includes('hook')) return 'chorus';
  return 'verse';
}

/**
 * Computes a gapless, bar-locked Song Structure segmentation across the entire track,
 * matching djay Pro 6's colored waveform section ribbon.
 */
export function detectSongStructureSpans(
  beat: BeatData | null | undefined,
  bands: BandCurves | null | undefined,
  totalSec: number
): {
  spans: SongSectionSpan[];
  phraseBars: number;
  phrasePhaseBar: number;
} {
  if (!beat || !beat.grid || beat.grid.length < 2 || totalSec <= 0) {
    return { spans: [], phraseBars: 8, phrasePhaseBar: 0 };
  }
  const beats = fluidBeatTimes(beat);
  if (beats.length < 16) {
    return { spans: [], phraseBars: 8, phrasePhaseBar: 0 };
  }
  const sr = beat.sample_rate || 44100;
  const avgStep = beats.length > 1 ? (beats[beats.length - 1][0] - beats[0][0]) / (beats.length - 1) : (sr * 60) / 128;
  const barSamples = avgStep * BEATS_PER_BAR;
  const nBars = Math.max(8, Math.floor(beats.length / BEATS_PER_BAR));
  const origin = beats[0][0];

  const barToSec = (barIdx: number): number => {
    const bIdx = Math.max(0, Math.min(beats.length - 1, Math.round(barIdx * BEATS_PER_BAR)));
    return Math.min(totalSec, Math.max(0, beats[bIdx][0] / sr));
  };

  if (bands && bands.full.length > 8) {
    const barBoundariesSec: number[] = [];
    for (let b = 0; b <= nBars; b++) {
      barBoundariesSec.push(barToSec(b));
    }
    const s = analyseStructure(bands, sr, origin, barSamples, nBars, barBoundariesSec);
    const points: { bar: number; label: string; kind: SongSectionKind }[] = [];
    const pushPoint = (bar: number | null, label: string, kind: SongSectionKind) => {
      if (bar === null || bar === undefined || bar < 0 || bar >= nBars - 2) return;
      points.push({ bar, label, kind });
    };

    points.push({ bar: 0, label: 'Intro', kind: 'intro' });
    if (s.intro !== null && s.intro >= 4 && s.intro < (s.build ?? nBars)) {
      pushPoint(s.intro, 'Groove', 'verse');
    }
    pushPoint(s.build, 'Build', 'build');
    pushPoint(s.drop, 'Drop 1', 'drop');
    pushPoint(s.breakdown, 'Breakdown', 'breakdown');
    pushPoint(s.rebuild, 'Rebuild', 'rebuild');
    pushPoint(s.last_drop, 'Drop 2', 'drop');
    pushPoint(s.outro, 'Outro', 'outro');

    points.sort((a, b) => a.bar - b.bar);

    // Deduplicate points closer than 4 bars
    const merged: typeof points = [];
    for (const p of points) {
      if (!merged.length) {
        merged.push(p);
        continue;
      }
      const prev = merged[merged.length - 1];
      if (p.bar - prev.bar < 4) {
        if (p.kind === 'drop' || p.kind === 'outro') {
          merged[merged.length - 1] = { ...p, bar: prev.bar };
        }
        continue;
      }
      merged.push(p);
    }

    const spans: SongSectionSpan[] = [];
    for (let i = 0; i < merged.length; i++) {
      const cur = merged[i];
      const nextBar = i + 1 < merged.length ? merged[i + 1].bar : nBars;
      const startSec = i === 0 ? 0 : barToSec(cur.bar);
      const endSec = i === merged.length - 1 ? totalSec : barToSec(nextBar);
      const segFull = s.full.slice(cur.bar, nextBar);
      const avgE = segFull.length
        ? Math.max(1, Math.min(10, Math.round((segFull.reduce((a, b) => a + b, 0) / segFull.length) * 10)))
        : 5;
      spans.push({
        label: cur.label,
        kind: cur.kind,
        startSec,
        endSec: Math.max(startSec + 0.5, endSec),
        startBar: cur.bar + 1,
        endBar: nextBar,
        energy: avgE,
        color: SECTION_HEX[cur.kind],
      });
    }

    return {
      spans,
      phraseBars: nBars >= 80 ? 8 : 4,
      phrasePhaseBar: s.phase || 0,
    };
  }

  // Fallback without decoded audio
  const estBoundaries: [number, string, SongSectionKind][] = [
    [0, 'Intro', 'intro'],
    [Math.round(nBars * 0.14), 'Build', 'build'],
    [Math.round(nBars * 0.25), 'Drop 1', 'drop'],
    [Math.round(nBars * 0.48), 'Breakdown', 'breakdown'],
    [Math.round(nBars * 0.64), 'Drop 2', 'drop'],
    [Math.round(nBars * 0.85), 'Outro', 'outro'],
  ];
  const spans: SongSectionSpan[] = [];
  for (let i = 0; i < estBoundaries.length; i++) {
    const [b, label, kind] = estBoundaries[i];
    const nextB = i + 1 < estBoundaries.length ? estBoundaries[i + 1][0] : nBars;
    if (nextB <= b) continue;
    const startSec = i === 0 ? 0 : barToSec(b);
    const endSec = i === estBoundaries.length - 1 ? totalSec : barToSec(nextB);
    spans.push({
      label,
      kind,
      startSec,
      endSec,
      startBar: b + 1,
      endBar: nextB,
      energy: kind === 'drop' ? 9 : kind === 'breakdown' ? 4 : 6,
      color: SECTION_HEX[kind],
    });
  }
  return { spans, phraseBars: nBars >= 80 ? 8 : 4, phrasePhaseBar: 0 };
}

export function buildStructureFromCues(
  cues: [string, number, [number, number, number, number], number][],
  totalSec: number,
  bpm?: number
): SongSectionSpan[] {
  if (!cues.length || totalSec <= 0) return [];
  const barSec = bpm && bpm > 30 ? (60 / bpm) * 4 : 1.9;
  const sorted = [...cues].sort((a, b) => a[1] - b[1]);
  const spans: SongSectionSpan[] = [];

  if (sorted[0][1] > barSec * 2) {
    spans.push({
      label: 'Intro',
      kind: 'intro',
      startSec: 0,
      endSec: sorted[0][1],
      startBar: 1,
      endBar: Math.max(2, Math.round(sorted[0][1] / barSec)),
      energy: 4,
      color: SECTION_HEX.intro,
    });
  }

  for (let i = 0; i < sorted.length; i++) {
    const [label, sec] = sorted[i];
    const nextSec = i + 1 < sorted.length ? sorted[i + 1][1] : totalSec;
    if (nextSec - sec < 1) continue;
    const kind = kindFromLabel(label);
    spans.push({
      label: label || `Section ${i + 1}`,
      kind,
      startSec: i === 0 && !spans.length ? 0 : sec,
      endSec: i === sorted.length - 1 ? totalSec : nextSec,
      startBar: Math.max(1, Math.round(sec / barSec) + 1),
      endBar: Math.max(2, Math.round(nextSec / barSec)),
      energy: kind === 'drop' ? 9 : kind === 'breakdown' ? 4 : 6,
      color: SECTION_HEX[kind],
    });
  }

  return spans;
}

// --------------------------------------------------------------------------- TrackSense

export interface TrackSenseProfile {
  grooveStyle: string;
  energyRating: number;
  bassWeight: number; // 0..100
  vocalPresence: number; // 0..100
  highBrightness: number; // 0..100
  dynamicRange: number; // 0..100
  phraseLengthBars: 4 | 8 | 16;
  mixInBar: number;
  mixOutBar: number;
  dropBar: number | null;
  breakdownBar: number | null;
  mixTip: string;
  isFluidTempo: boolean;
  bpmRangeLabel: string;
}

export function analyzeTrackSense(
  track: TrackRow | null,
  beat: BeatData | null | undefined,
  bands: BandCurves | null | undefined
): TrackSenseProfile | null {
  if (!track) return null;
  const gridInfo = inspectBeatgrid(beat);
  const bpm = gridInfo.avgBpm || track.bpmAnalyzed || 128;
  const bpmRangeLabel = gridInfo.isFluid
    ? `${gridInfo.minBpm.toFixed(1)}–${gridInfo.maxBpm.toFixed(1)} BPM (Fluid)`
    : `${bpm.toFixed(1)} BPM`;

  const totalSec =
    beat && beat.length && beat.sample_rate
      ? beat.length / beat.sample_rate
      : track.length > 1e5
      ? track.length / 1e7
      : track.length || 0;

  const { spans, phraseBars } = detectSongStructureSpans(beat, bands, totalSec);
  const dropSpan = spans.find((s) => s.kind === 'drop');
  const brkSpan = spans.find((s) => s.kind === 'breakdown');
  const outroSpan = spans.find((s) => s.kind === 'outro');

  if (!bands || !bands.full.length) {
    return {
      grooveStyle: gridInfo.isFluid
        ? 'Live / Fluid Tempo'
        : bpm >= 134
        ? 'High-Tempo / Peak'
        : bpm <= 116
        ? 'Downtempo / Deep'
        : 'Club / Four-on-the-Floor',
      energyRating: Math.min(10, Math.max(4, Math.round((bpm - 95) / 5))),
      bassWeight: 62,
      vocalPresence: 48,
      highBrightness: 54,
      dynamicRange: 55,
      phraseLengthBars: phraseBars === 4 ? 4 : 8,
      mixInBar: 1,
      mixOutBar: outroSpan ? outroSpan.startBar : Math.max(17, Math.round((totalSec * 0.78) / ((60 / bpm) * 4))),
      dropBar: dropSpan ? dropSpan.startBar : null,
      breakdownBar: brkSpan ? brkSpan.startBar : null,
      mixTip: gridInfo.isFluid
        ? 'Fluid beatgrid active — mix on 8-bar intro/outro anchors'
        : 'Lock 8-bar intro onto incoming breakdown or outro',
      isFluidTempo: gridInfo.isFluid,
      bpmRangeLabel,
    };
  }

  const n = bands.full.length;
  const fullMean = bands.full.reduce((a, b) => a + b, 0) / n;
  const fullPeak = Math.max(1e-6, ...bands.full);
  const lowMean = bands.low.length ? bands.low.reduce((a, b) => a + b, 0) / bands.low.length : fullMean * 0.5;
  const highMean = bands.high.length ? bands.high.reduce((a, b) => a + b, 0) / bands.high.length : fullMean * 0.3;

  // Spectral balance ratios
  const bassRatio = Math.min(1, lowMean / Math.max(1e-5, fullMean));
  const highRatio = Math.min(1, highMean / Math.max(1e-5, fullMean));
  const midRatio = Math.max(0.1, Math.min(1, 1 - (bassRatio * 0.55 + highRatio * 0.45)));

  const bassWeight = Math.round(Math.min(99, Math.max(15, bassRatio * 115)));
  const highBrightness = Math.round(Math.min(99, Math.max(15, highRatio * 170)));
  const vocalPresence = Math.round(Math.min(99, Math.max(18, midRatio * 105)));

  // Contrast / dynamic swing between loud and quiet quartiles
  const sorted = [...bands.full].sort((a, b) => a - b);
  const q25 = sorted[Math.floor(n * 0.25)] || 0;
  const q85 = sorted[Math.floor(n * 0.85)] || fullPeak;
  const dynamicRange = Math.round(
    Math.min(98, Math.max(15, ((q85 - q25) / Math.max(1e-5, fullPeak)) * 115))
  );

  const energyRating = Math.max(
    1,
    Math.min(10, Math.round((fullMean / fullPeak) * 9.5 + (bassWeight > 65 ? 1.5 : 0)))
  );

  let grooveStyle = 'Club / Tech Groove';
  let mixTip = 'Standard 8-bar bass-swap blend at Drop 1 / Outro';
  let recPhrase: 4 | 8 | 16 = 8;

  if (gridInfo.isFluid) {
    grooveStyle = 'Elastic / Live Tempo';
    mixTip = 'Fluid Beatgrid active — align outro anchor to incoming intro downbeat';
    recPhrase = 8;
  } else if (energyRating >= 8 && bassWeight >= 68) {
    grooveStyle = 'Peak-Time / Heavy Bass';
    mixTip = '16-bar EQ blend out during Outro kick to keep floor momentum';
    recPhrase = 16;
  } else if (vocalPresence >= 62 && dynamicRange >= 45) {
    grooveStyle = 'Vocal / Melodic Anthem';
    mixTip = 'Cue out after Chorus / Drop 2 to prevent vocal clashes on blend';
    recPhrase = 8;
  } else if (dynamicRange >= 58 && bassWeight >= 52) {
    grooveStyle = 'Progressive / Long Build';
    mixTip = 'Long 16-bar phrase layer over atmospheric breakdown or extended intro';
    recPhrase = 16;
  } else if (energyRating <= 5) {
    grooveStyle = 'Warm-Up / Deep Groover';
    mixTip = 'Smooth 8-bar filter sweep into Mix-In groove';
    recPhrase = 8;
  }

  return {
    grooveStyle,
    energyRating,
    bassWeight,
    vocalPresence,
    highBrightness,
    dynamicRange,
    phraseLengthBars: recPhrase,
    mixInBar: spans[0]?.startBar || 1,
    mixOutBar: outroSpan ? outroSpan.startBar : Math.max(9, Math.round((totalSec * 0.8) / ((60 / bpm) * 4))),
    dropBar: dropSpan ? dropSpan.startBar : null,
    breakdownBar: brkSpan ? brkSpan.startBar : null,
    mixTip,
    isFluidTempo: gridInfo.isFluid,
    bpmRangeLabel,
  };
}

// --------------------------------------------------------------------------- Phrase Sync

export interface PhraseSyncMatch {
  deckATitle: string;
  deckBTitle: string;
  deckABpm: number;
  deckBBpm: number;
  pitchAdjustPct: number; // % adjustment needed on Deck B to match Deck A
  camelotA: string;
  camelotB: string;
  harmonicMatch: 'exact' | 'harmonic' | 'relative' | 'clash' | 'unknown';
  phraseBars: number;
  deckAMixOutBar: number;
  deckBMixInBar: number;
  deckBDropBar: number | null;
  alignmentSummary: string;
}

export function computePhraseSync(
  deckA: TrackRow,
  beatA: BeatData | null | undefined,
  bandsA: BandCurves | null | undefined,
  deckB: TrackRow,
  beatB: BeatData | null | undefined,
  bandsB: BandCurves | null | undefined,
  preferredPhraseBars = 8
): PhraseSyncMatch {
  const bpmA = deckA.bpmAnalyzed || 128;
  const bpmB = deckB.bpmAnalyzed || 128;
  const pitchAdjustPct = bpmB > 0 ? Math.round(((bpmA - bpmB) / bpmB) * 1000) / 10 : 0;

  const tsA = analyzeTrackSense(deckA, beatA, bandsA);
  const tsB = analyzeTrackSense(deckB, beatB, bandsB);

  const phrase = Math.max(4, preferredPhraseBars === 16 || tsA?.phraseLengthBars === 16 ? 16 : 8);
  const rawOutBar = tsA?.mixOutBar || 65;
  const deckAMixOutBar = Math.max(1, Math.round((rawOutBar - 1) / phrase) * phrase + 1);

  const rawInBar = tsB?.mixInBar || 1;
  const deckBMixInBar = Math.max(1, Math.round((rawInBar - 1) / phrase) * phrase + 1);
  const deckBDropBar = tsB?.dropBar ?? null;

  const camelotA = djKeyName(deckA.key);
  const camelotB = djKeyName(deckB.key);
  const rel = djCamelotRelation(deckA.key, deckB.key);
  const harmonicMatch: PhraseSyncMatch['harmonicMatch'] =
    !camelotA || !camelotB ? 'unknown' : rel ? rel : 'clash';

  const barsUntilDropB =
    deckBDropBar && deckBDropBar > deckBMixInBar ? deckBDropBar - deckBMixInBar : phrase * 2;
  const alignedBars = Math.max(phrase, Math.round(barsUntilDropB / phrase) * phrase);

  const alignmentSummary =
    `Start Deck B Bar ${deckBMixInBar} on Deck A Bar ${deckAMixOutBar} ` +
    `(${alignedBars}-bar phrase lock · ${pitchAdjustPct >= 0 ? '+' : ''}${pitchAdjustPct.toFixed(1)}% pitch)`;

  return {
    deckATitle: deckA.title || 'Deck A',
    deckBTitle: deckB.title || 'Deck B',
    deckABpm: Math.round(bpmA * 10) / 10,
    deckBBpm: Math.round(bpmB * 10) / 10,
    pitchAdjustPct,
    camelotA,
    camelotB,
    harmonicMatch,
    phraseBars: phrase,
    deckAMixOutBar,
    deckBMixInBar,
    deckBDropBar,
    alignmentSummary,
  };
}
