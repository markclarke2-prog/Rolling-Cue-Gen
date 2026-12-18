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

function buildOnsetCurve(
  fps: number,
  energyEnv: Float32Array,
  lowEnv?: Float32Array
): Float32Array {
  const n = energyEnv.length;
  const raw = new Float32Array(n);
  // Frame f represents RMS over [f/fps, (f+1)/fps]. A kick transient starting at t causes
  // a sharp upward jump from frame f-1 to frame f, so indexing the flux at f-1 aligns the
  // onset peak directly to the leading transient attack (0ms systematic lag).
  for (let f = 1; f < n; f++) {
    const fullDiff = Math.max(0, energyEnv[f] - energyEnv[f - 1] * 0.88);
    if (lowEnv && f < lowEnv.length) {
      const lowDiff = Math.max(0, lowEnv[f] - lowEnv[f - 1] * 0.85);
      raw[f - 1] = lowDiff * 2.5 + fullDiff * 0.5;
    } else {
      raw[f - 1] = fullDiff;
    }
  }
  // Subtract local running baseline (+/- 150 ms) so punchy kick transients stand out
  const halfWin = Math.max(2, Math.round(fps * 0.15));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + raw[i];
  const onset = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - halfWin);
    const hi = Math.min(n, i + halfWin + 1);
    const localMean = (prefix[hi] - prefix[lo]) / Math.max(1, hi - lo);
    onset[i] = Math.max(0, raw[i] - localMean * 0.65);
  }
  return onset;
}

function sampleOnsetAtSec(onset: Float32Array, fps: number, tSec: number): number {
  const fExact = tSec * fps;
  const idx = Math.round(fExact);
  const n = onset.length;
  if (idx < 0 || idx >= n) return 0;
  // Tight ~10ms symmetric triangular kernel independent of fps (100Hz or 200Hz)
  const rad = Math.max(1, Math.round(fps * 0.01));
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

function scoreBeatDataOnOnset(
  onset: Float32Array,
  fps: number,
  beat: BeatData
): number {
  if (!beat.grid || beat.grid.length < 2) return 0;
  const sr = beat.sample_rate || 44100;
  const durSec = onset.length / Math.max(1, fps);
  const bt = fluidBeatTimes({ ...beat, length: Math.max(beat.length || 0, Math.round(durSec * sr)) });
  if (bt.length < 4) return 0;
  let sum = 0;
  let taps = 0;
  for (let i = 0; i < bt.length; i++) {
    const t = bt[i][0] / sr;
    if (t < 0 || t >= durSec) continue;
    sum += sampleOnsetAtSec(onset, fps, t);
    taps++;
  }
  return taps >= 4 ? sum / taps : 0;
}

export interface BeatgridAlignmentMetrics {
  score: number;
  medianPhaseErrorSec: number;
  earlyPhaseErrorSec: number;
  latePhaseErrorSec: number;
  driftSec: number;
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
  if (!beat.grid || beat.grid.length < 2 || energyEnv.length < fps * 4) {
    return {
      score: 0,
      medianPhaseErrorSec: 0,
      earlyPhaseErrorSec: 0,
      latePhaseErrorSec: 0,
      driftSec: 0,
      taps: 0,
    };
  }
  const onset = buildOnsetCurve(fps, energyEnv, lowEnv);
  const sr = beat.sample_rate || 44100;
  const durSec = onset.length / Math.max(1, fps);
  const bt = fluidBeatTimes({ ...beat, length: Math.max(beat.length || 0, Math.round(durSec * sr)) });
  if (bt.length < 8) {
    return {
      score: 0,
      medianPhaseErrorSec: 0,
      earlyPhaseErrorSec: 0,
      latePhaseErrorSec: 0,
      driftSec: 0,
      taps: 0,
    };
  }

  let scoreSum = 0;
  let taps = 0;
  const searchRadiusFrames = Math.max(2, Math.round(fps * 0.085));
  const errs: { sec: number; err: number }[] = [];

  // Determine strong-beat threshold (ignore quiet breakdowns)
  let maxOnset = 0;
  for (let i = 0; i < onset.length; i++) {
    if (onset[i] > maxOnset) maxOnset = onset[i];
  }
  const minPeak = maxOnset * 0.12;

  for (let i = 0; i < bt.length; i++) {
    const t = bt[i][0] / sr;
    if (t < 0 || t >= durSec) continue;
    scoreSum += sampleOnsetAtSec(onset, fps, t);
    taps++;

    const centerIdx = Math.round(t * fps);
    const lo = Math.max(0, centerIdx - searchRadiusFrames);
    const hi = Math.min(onset.length - 1, centerIdx + searchRadiusFrames);
    let bestIdx = centerIdx;
    let bestVal = 0;
    for (let j = lo; j <= hi; j++) {
      if (onset[j] > bestVal) {
        bestVal = onset[j];
        bestIdx = j;
      }
    }
    if (bestVal >= minPeak) {
      // Parabolic sub-frame peak interpolation for ~1ms precision
      let frac = 0;
      if (bestIdx > 0 && bestIdx + 1 < onset.length) {
        const y0 = onset[bestIdx - 1];
        const y1 = onset[bestIdx];
        const y2 = onset[bestIdx + 1];
        const denom = y0 - 2 * y1 + y2;
        if (Math.abs(denom) > 1e-9) {
          frac = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom));
        }
      }
      const peakSec = (bestIdx + frac) / fps;
      errs.push({ sec: t, err: peakSec - t });
    }
  }

  const medianOf = (arr: number[]): number => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) * 0.5;
  };

  const allErrs = errs.map((e) => e.err);
  const third = Math.max(1, Math.floor(errs.length / 3));
  const earlyErr = medianOf(errs.slice(0, third).map((e) => e.err));
  const lateErr = medianOf(errs.slice(-third).map((e) => e.err));

  return {
    score: taps > 0 ? scoreSum / taps : 0,
    medianPhaseErrorSec: medianOf(allErrs),
    earlyPhaseErrorSec: earlyErr,
    latePhaseErrorSec: lateErr,
    driftSec: lateErr - earlyErr,
    taps,
  };
}

function circularMeanPhase(phases: number[], period: number): number {
  if (!phases.length || period <= 0) return 0;
  let sinSum = 0;
  let cosSum = 0;
  for (const p of phases) {
    const rad = (((p % period) + period) % period) * ((2 * Math.PI) / period);
    sinSum += Math.sin(rad);
    cosSum += Math.cos(rad);
  }
  let ang = Math.atan2(sinSum, cosSum);
  if (ang < 0) ang += 2 * Math.PI;
  return (ang / (2 * Math.PI)) * period;
}

function detectFirstDownbeatSec(
  fps: number,
  energyEnv: Float32Array,
  onset: Float32Array,
  bpm: number,
  beatPhaseSec: number,
  lowEnv?: Float32Array
): number {
  const spb = 60 / bpm;
  const n = energyEnv.length;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    if (energyEnv[i] > peak) peak = energyEnv[i];
  }
  if (peak <= 0) return beatPhaseSec;

  // Locate start of audible percussion/music
  const thresh = Math.max(1e-5, peak * 0.08);
  let firstAudioFrame = 0;
  for (let i = 0; i < n; i++) {
    if (energyEnv[i] >= thresh) {
      firstAudioFrame = i;
      break;
    }
  }
  const firstAudioSec = firstAudioFrame / fps;

  // Find first beat at or immediately after first audio onset (tolerance 35ms)
  const k0 = Math.max(0, Math.round((firstAudioSec - 0.025 - beatPhaseSec) / spb));
  const candidates = [0, 1, 2, 3].map((r) => beatPhaseSec + (k0 + r) * spb);

  // Choose which of the 4 beat positions lands best on Bar 1 Beat 1 (downbeat accent)
  let bestOrigin = candidates[0];
  let bestBarScore = -1;
  for (let r = 0; r < 4; r++) {
    const origin = candidates[r];
    if (origin * fps >= n) continue;
    let accent = 0;
    let barsChecked = 0;
    for (let bar = 0; bar < 24; bar++) {
      const idx = Math.round((origin + bar * 4 * spb) * fps);
      if (idx >= n) break;
      const onVal =
        onset[idx] +
        (idx > 0 ? onset[idx - 1] * 0.45 : 0) +
        (idx + 1 < n ? onset[idx + 1] * 0.45 : 0);
      const lowBoost =
        lowEnv && idx < lowEnv.length ? lowEnv[idx] * 0.35 : energyEnv[idx] * 0.15;
      // Weight early downbeats slightly stronger while avoiding pre-drop silence bias
      accent += (onVal + lowBoost) * (bar < 2 ? 1.15 : 1.0);
      barsChecked++;
    }
    const score = barsChecked > 0 ? accent / barsChecked : 0;
    if (score > bestBarScore) {
      bestBarScore = score;
      bestOrigin = origin;
    }
  }

  return Math.max(0, bestOrigin);
}

/**
 * Estimates BPM (72..172 BPM when hint omitted) and Beat-0 downbeat sample position from an AudioBuffer.
 */
export function estimateBpmAndDownbeatFromAudio(
  audioBuffer: AudioBuffer,
  nominalBpmHint?: number | null
): { bpm: number; originSamples: number } {
  const hopSec = 0.01;
  const fps = 100;
  const srcSr = audioBuffer.sampleRate || 44100;
  const mono = audioBuffer.getChannelData(0);
  const hopSamples = Math.max(1, Math.floor(srcSr * hopSec));
  const frameCount = Math.floor(mono.length / hopSamples);
  if (frameCount < fps * 6) {
    return { bpm: nominalBpmHint && nominalBpmHint > 20 ? nominalBpmHint : 128, originSamples: 0 };
  }
  const energyEnv = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSamples;
    const end = Math.min(mono.length, start + hopSamples);
    let sq = 0;
    for (let i = start; i < end; i++) sq += mono[i] * mono[i];
    energyEnv[f] = Math.sqrt(sq / Math.max(1, end - start));
  }
  const onset = buildOnsetCurve(fps, energyEnv);
  const scanEnd = Math.min(audioBuffer.duration, 75);
  const scanStart = Math.min(scanEnd * 0.1, 8);
  const loBpm =
    nominalBpmHint && nominalBpmHint > 30 ? Math.max(55, nominalBpmHint * 0.88) : 74;
  const hiBpm =
    nominalBpmHint && nominalBpmHint > 30 ? Math.min(200, nominalBpmHint * 1.12) : 168;

  let bestBpm = nominalBpmHint && nominalBpmHint > 30 ? nominalBpmHint : 128;
  let bestPhase = 0;
  let bestScore = -1;

  for (let bpm = loBpm; bpm <= hiBpm; bpm += 0.5) {
    const spb = 60 / bpm;
    const steps = Math.max(10, Math.round(spb * fps));
    // Slight prior toward modern DJ tempo range (105..148) when no hint given
    const octavePrior =
      nominalBpmHint && nominalBpmHint > 30
        ? 1
        : bpm >= 102 && bpm <= 150
        ? 1.06
        : 1.0;
    for (let p = 0; p < steps; p += 2) {
      const phaseSec = (p / steps) * spb;
      const sc = scoreBpmPhase(onset, fps, bpm, phaseSec, scanStart, scanEnd) * octavePrior;
      if (sc > bestScore) {
        bestScore = sc;
        bestBpm = bpm;
        bestPhase = phaseSec;
      }
    }
  }
  // Fine 0.05 BPM + 1-frame phase refinement
  const refineLo = Math.max(loBpm, bestBpm - 0.6);
  const refineHi = Math.min(hiBpm, bestBpm + 0.6);
  for (let bpm = refineLo; bpm <= refineHi; bpm += 0.05) {
    const spb = 60 / bpm;
    const steps = Math.max(16, Math.round(spb * fps));
    for (let p = 0; p < steps; p++) {
      const phaseSec = (p / steps) * spb;
      const sc = scoreBpmPhase(onset, fps, bpm, phaseSec, scanStart, scanEnd);
      if (sc > bestScore) {
        bestScore = sc;
        bestBpm = Math.round(bpm * 100) / 100;
        bestPhase = phaseSec;
      }
    }
  }

  const originSec = detectFirstDownbeatSec(fps, energyEnv, onset, bestBpm, bestPhase);
  return {
    bpm: bestBpm,
    originSamples: Math.round(originSec * srcSr * 100) / 100,
  };
}

/**
 * High-precision full-track global BPM + sub-millisecond phase refinement.
 * Refines down to 0.002 BPM (eliminating the 100ms+ end-of-track drift caused by 0.05 BPM steps)
 * and prefers exact integer/half-integer DAW tempos when equally well-aligned.
 */
function refineGlobalSteadyBpmAndPhase(
  onset: Float32Array,
  fps: number,
  seedBpm: number,
  durationSec: number
): { bpm: number; phaseSec: number; score: number } {
  const lo = Math.max(55, seedBpm - 0.8);
  const hi = Math.min(200, seedBpm + 0.8);
  let bestBpm = seedBpm;
  let bestPhase = 0;
  let bestScore = -1;

  // Stage 1: 0.04 BPM sweep across full track
  for (let bpm = lo; bpm <= hi; bpm += 0.04) {
    const spb = 60 / bpm;
    const steps = Math.max(24, Math.min(120, Math.round(spb * Math.min(fps, 120))));
    for (let p = 0; p < steps; p++) {
      const ph = (p / steps) * spb;
      const sc = scoreBpmPhase(onset, fps, bpm, ph, 0, durationSec);
      if (sc > bestScore) {
        bestScore = sc;
        bestBpm = bpm;
        bestPhase = ph;
      }
    }
  }

  // Stage 2: 0.005 BPM sweep around bestBpm with fine phase grid around bestPhase
  const fineLo = Math.max(55, bestBpm - 0.06);
  const fineHi = Math.min(200, bestBpm + 0.06);
  const centerPhase = bestPhase;
  for (let bpm = fineLo; bpm <= fineHi; bpm += 0.005) {
    const spb = 60 / bpm;
    for (let dp = -0.025; dp <= 0.025; dp += 0.0025) {
      const ph = (((centerPhase + dp) % spb) + spb) % spb;
      const sc = scoreBpmPhase(onset, fps, bpm, ph, 0, durationSec);
      if (sc > bestScore) {
        bestScore = sc;
        bestBpm = bpm;
        bestPhase = ph;
      }
    }
  }

  // Stage 3: 0.0015 BPM micro-polish + 1ms phase polish
  const microLo = Math.max(55, bestBpm - 0.012);
  const microHi = Math.min(200, bestBpm + 0.012);
  const midPhase = bestPhase;
  for (let bpm = microLo; bpm <= microHi; bpm += 0.0015) {
    const spb = 60 / bpm;
    for (let dp = -0.008; dp <= 0.008; dp += 0.001) {
      const ph = (((midPhase + dp) % spb) + spb) % spb;
      const sc = scoreBpmPhase(onset, fps, bpm, ph, 0, durationSec);
      if (sc > bestScore) {
        bestScore = sc;
        bestBpm = bpm;
        bestPhase = ph;
      }
    }
  }

  // Prefer exact 0.5-BPM / integer DAW tempo if within 0.025 BPM and scoring >= 99.3% of peak
  const snappedHalf = Math.round(bestBpm * 2) / 2;
  if (Math.abs(snappedHalf - bestBpm) <= 0.025) {
    const spb = 60 / snappedHalf;
    let snapBestSc = -1;
    let snapBestPh = bestPhase % spb;
    for (let dp = -0.015; dp <= 0.015; dp += 0.001) {
      const ph = (((bestPhase + dp) % spb) + spb) % spb;
      const sc = scoreBpmPhase(onset, fps, snappedHalf, ph, 0, durationSec);
      if (sc > snapBestSc) {
        snapBestSc = sc;
        snapBestPh = ph;
      }
    }
    if (snapBestSc >= bestScore * 0.993) {
      bestBpm = snappedHalf;
      bestPhase = snapBestPh;
      bestScore = snapBestSc;
    }
  }

  return {
    bpm: Math.round(bestBpm * 1000) / 1000,
    phaseSec: bestPhase,
    score: bestScore,
  };
}

/**
 * Tracks tempo drift & absolute downbeat phase across a zero-phase onset envelope and builds
 * piecewise Fluid Beatgrid (or high-precision steady Beatgrid) markers compatible with
 * Engine DJ multi-anchor beatData. Preserves already-accurate Engine DJ beatgrids intact.
 */
export function analyzeFluidBeatgridFromEnvelope(
  fps: number,
  energyEnv: Float32Array,
  baseBeat: BeatData,
  nominalBpm: number,
  lowEnv?: Float32Array
): {
  beatData: BeatData;
  info: FluidBeatgridInfo;
  changed: boolean;
} {
  const targetSr = baseBeat.sample_rate || 44100;
  const totalSamples = baseBeat.length || Math.round((energyEnv.length / fps) * targetSr);
  const duration = totalSamples / targetSr;
  const existingInfo = inspectBeatgrid(baseBeat);
  const hasExistingGrid = Boolean(
    baseBeat.grid && baseBeat.grid.length >= 2 && existingInfo.exactAvgBpm > 20
  );
  const baseBpm = Math.max(
    55,
    Math.min(200, Number(nominalBpm) || existingInfo.exactAvgBpm || 128)
  );
  const frameCount = energyEnv.length;
  if (frameCount < fps * 4) {
    return {
      beatData: baseBeat,
      info: existingInfo,
      changed: false,
    };
  }

  const onset = buildOnsetCurve(fps, energyEnv, lowEnv);

  // Sliding 14-second windows every 8 seconds evaluating BPM around baseBpm (+/- 10%)
  const winSec = 14;
  const stepSec = 8;
  const loBpm = Math.max(55, baseBpm * 0.9);
  const hiBpm = Math.min(200, baseBpm * 1.1);

  interface WindowEstimate {
    centerSec: number;
    bpm: number;
    phaseOffsetSec: number; // phase relative to t = 0 modulo (60/bpm)
    confidence: number;
  }

  const estimates: WindowEstimate[] = [];
  for (let startSec = 0; startSec + 6 < duration; startSec += stepSec) {
    const endSec = Math.min(duration, startSec + winSec);
    if (endSec - startSec < 5) continue;

    let bestBpm = baseBpm;
    let bestScore = -1;
    let bestPhaseSec = 0;

    // Coarse 0.5 BPM scan with absolute t = 0 phase indexing
    for (let testBpm = loBpm; testBpm <= hiBpm; testBpm += 0.5) {
      const spb = 60 / testBpm;
      const phaseSteps = Math.max(10, Math.min(48, Math.round(spb * 50)));
      for (let p = 0; p < phaseSteps; p++) {
        const phaseSec = (p / phaseSteps) * spb;
        const score = scoreBpmPhase(onset, fps, testBpm, phaseSec, startSec, endSec);
        if (score > bestScore) {
          bestScore = score;
          bestBpm = testBpm;
          bestPhaseSec = phaseSec;
        }
      }
    }

    // Fine 0.05 BPM refinement inside window
    for (
      let testBpm = Math.max(loBpm, bestBpm - 0.55);
      testBpm <= Math.min(hiBpm, bestBpm + 0.55);
      testBpm += 0.05
    ) {
      const spb = 60 / testBpm;
      const phaseSteps = Math.max(16, Math.min(80, Math.round(spb * 80)));
      for (let p = 0; p < phaseSteps; p++) {
        const phaseSec = (p / phaseSteps) * spb;
        const score = scoreBpmPhase(onset, fps, testBpm, phaseSec, startSec, endSec);
        if (score > bestScore) {
          bestScore = score;
          bestBpm = Math.round(testBpm * 100) / 100;
          bestPhaseSec = phaseSec;
        }
      }
    }

    estimates.push({
      centerSec: Math.min(duration, (startSec + endSec) * 0.5),
      bpm: bestBpm,
      phaseOffsetSec: bestPhaseSec,
      confidence: bestScore,
    });
  }

  if (!estimates.length) {
    return { beatData: baseBeat, info: existingInfo, changed: false };
  }

  // Weight & smooth local BPM while suppressing quiet breakdown windows
  const maxConf = Math.max(1e-6, ...estimates.map((e) => e.confidence));
  const confident = estimates.map((e) => e.confidence >= maxConf * 0.3);
  const smoothed = estimates.map((e, i) => {
    const vals: number[] = [];
    const weights: number[] = [];
    for (let k = Math.max(0, i - 1); k <= Math.min(estimates.length - 1, i + 1); k++) {
      if (!confident[k] && k !== i) continue;
      const w = k === i ? 2 : 1;
      vals.push(estimates[k].bpm * w);
      weights.push(w);
    }
    const wSum = weights.reduce((a, b) => a + b, 0) || 1;
    return {
      ...e,
      bpm: Math.round((vals.reduce((a, b) => a + b, 0) / wSum) * 100) / 100,
    };
  });

  const activeConfBpms = smoothed.filter((_, i) => confident[i]).map((e) => e.bpm);
  const sortedConf = [...activeConfBpms].sort((a, b) => a - b);
  const medianWindowBpm = sortedConf.length
    ? sortedConf[Math.floor(sortedConf.length / 2)]
    : baseBpm;
  // Use interquartile/trimmed spread so one noisy breakdown window never triggers false fluid splits
  const trimIdx = sortedConf.length >= 6 ? 1 : 0;
  const spreadBpm =
    sortedConf.length > 2 * trimIdx + 1
      ? sortedConf[sortedConf.length - 1 - trimIdx] - sortedConf[trimIdx]
      : 0;

  // Always compute full-track high-precision global steady candidate (0.0015 BPM precision)
  const globalSteady = refineGlobalSteadyBpmAndPhase(
    onset,
    fps,
    medianWindowBpm,
    duration
  );
  const steadySpbSec = 60 / globalSteady.bpm;
  const steadySpbSamples = steadySpbSec * targetSr;

  // Determine Bar 1 Beat 1 downbeat origin while preserving Engine DJ's existing downbeat bar index
  let steadyOriginSec = detectFirstDownbeatSec(
    fps,
    energyEnv,
    onset,
    globalSteady.bpm,
    globalSteady.phaseSec,
    lowEnv
  );
  if (hasExistingGrid) {
    const baseBeat0Sec = fluidBeatToSample(baseBeat, 0) / targetSr;
    if (Number.isFinite(baseBeat0Sec)) {
      // Snap Engine DJ's existing Beat 1 to the nearest beat on the new phase-locked grid
      // (within +/- 0.5 beat) so we NEVER jump Bar 1 onto Beat 2/3/4!
      const kNearest = Math.round((baseBeat0Sec - globalSteady.phaseSec) / steadySpbSec);
      const snappedToExisting = globalSteady.phaseSec + kNearest * steadySpbSec;
      if (snappedToExisting >= -0.05) {
        steadyOriginSec = Math.max(0, snappedToExisting);
      }
    }
  }
  const steadyOriginPos = Math.round(steadyOriginSec * targetSr * 100) / 100;
  const preRollBars =
    steadyOriginPos > 4 * steadySpbSamples
      ? Math.ceil(steadyOriginPos / (4 * steadySpbSamples))
      : 1;
  const firstSteadyBeat = -4 * preRollBars;
  const steadyBeats = Math.max(
    4,
    Math.floor((totalSamples - steadyOriginPos) / steadySpbSamples) + 1
  );
  const steadyGrid: BeatData = {
    sample_rate: targetSr,
    length: totalSamples,
    defaultGrid: baseBeat.defaultGrid,
    rawFooter: baseBeat.rawFooter,
    isBeatGridSet: true,
    grid: [
      {
        pos: Math.round((steadyOriginPos + firstSteadyBeat * steadySpbSamples) * 100) / 100,
        beat: firstSteadyBeat,
      },
      {
        pos: Math.round((steadyOriginPos + steadyBeats * steadySpbSamples) * 100) / 100,
        beat: steadyBeats,
      },
    ],
  };

  // Evaluate existing Engine DJ grid directly on the zero-phase onset curve
  const existingScore = hasExistingGrid ? scoreBeatDataOnOnset(onset, fps, baseBeat) : 0;

  // Check if genuine elastic / live-drummer Fluid tempo drift exists
  if (spreadBpm >= 1.2) {
    const firstBpm = activeConfBpms.length ? activeConfBpms[0] : globalSteady.bpm;
    const firstSpbSec = 60 / firstBpm;
    const firstPeriodSamples = firstSpbSec * targetSr;
    const earlyPhases = smoothed
      .filter((e, i) => confident[i] && Math.abs(e.bpm - firstBpm) < 0.75)
      .slice(0, 5)
      .map((e) => e.phaseOffsetSec);
    const beatPhaseSec = earlyPhases.length
      ? circularMeanPhase(earlyPhases, firstSpbSec)
      : globalSteady.phaseSec;

    let fluidOriginSec = detectFirstDownbeatSec(
      fps,
      energyEnv,
      onset,
      firstBpm,
      beatPhaseSec,
      lowEnv
    );
    if (hasExistingGrid) {
      const baseBeat0Sec = fluidBeatToSample(baseBeat, 0) / targetSr;
      if (Number.isFinite(baseBeat0Sec)) {
        const kNearest = Math.round((baseBeat0Sec - beatPhaseSec) / firstSpbSec);
        const snapped = beatPhaseSec + kNearest * firstSpbSec;
        if (snapped >= -0.05) fluidOriginSec = Math.max(0, snapped);
      }
    }
    const fluidOriginPos = Math.round(fluidOriginSec * targetSr * 100) / 100;
    const fluidPreBars =
      fluidOriginPos > 4 * firstPeriodSamples
        ? Math.ceil(fluidOriginPos / (4 * firstPeriodSamples))
        : 1;

    const markers: BeatMarker[] = [];
    markers.push({
      pos: Math.round((fluidOriginPos - 4 * fluidPreBars * firstPeriodSamples) * 100) / 100,
      beat: -4 * fluidPreBars,
    });

    let curBeat = 0;
    let curPos = fluidOriginPos;
    let activeBpm = firstBpm;
    markers.push({ pos: curPos, beat: curBeat });

    for (let i = 1; i < smoothed.length; i++) {
      if (!confident[i]) continue;
      const est = smoothed[i];
      if (Math.abs(est.bpm - activeBpm) >= 0.9) {
        const segTargetSec = Math.max(curPos / targetSr + 4, est.centerSec - stepSec * 0.5);
        const spbSamples = (targetSr * 60) / activeBpm;
        const rawBeats = (segTargetSec * targetSr - curPos) / spbSamples;
        const beatsDelta = Math.max(4, Math.round(rawBeats / 4) * 4);
        const nominalPos = curPos + beatsDelta * spbSamples;

        const newSpbSec = 60 / est.bpm;
        const nomSec = nominalPos / targetSr;
        const kTrans = Math.round((nomSec - est.phaseOffsetSec) / newSpbSec);
        const phaseMatchedPos = (est.phaseOffsetSec + kTrans * newSpbSec) * targetSr;
        const maxPull = spbSamples * 0.35;
        const nextPos =
          Math.abs(phaseMatchedPos - nominalPos) <= maxPull && phaseMatchedPos > curPos + spbSamples
            ? phaseMatchedPos
            : nominalPos;

        curPos = Math.round(nextPos * 100) / 100;
        curBeat = curBeat + beatsDelta;
        markers.push({ pos: curPos, beat: curBeat });
        activeBpm = est.bpm;
      }
    }

    const tailSpb = (targetSr * 60) / activeBpm;
    const remainingBeats = Math.max(4, Math.floor((totalSamples - curPos) / tailSpb) + 1);
    markers.push({
      pos: Math.round((curPos + remainingBeats * tailSpb) * 100) / 100,
      beat: curBeat + remainingBeats,
    });

    const fluidBeat: BeatData = {
      sample_rate: targetSr,
      length: totalSamples,
      defaultGrid: baseBeat.defaultGrid,
      rawFooter: baseBeat.rawFooter,
      isBeatGridSet: true,
      grid: markers,
    };
    const fluidInfo = inspectBeatgrid(fluidBeat);
    const fluidScore = scoreBeatDataOnOnset(onset, fps, fluidBeat);

    // Only accept multi-anchor Fluid Beatgrid if it genuinely beats both the constant-BPM
    // global grid and any existing Engine DJ grid by >= 12%
    if (
      fluidInfo.isFluid &&
      fluidScore > globalSteady.score * 1.12 &&
      (!hasExistingGrid || fluidScore > existingScore * 1.12)
    ) {
      return {
        beatData: fluidBeat,
        info: fluidInfo,
        changed: true,
      };
    }
  }

  // Steady-tempo decision: preserve Engine DJ's existing beatgrid unless BPM is genuinely off
  // (>= 0.20 BPM) OR phase is off beyond MP3 decoder priming tolerance (>= 32ms) AND the new
  // grid actually improves transient alignment score cleanly.
  if (!hasExistingGrid) {
    return {
      beatData: steadyGrid,
      info: inspectBeatgrid(steadyGrid),
      changed: true,
    };
  }

  const origOriginSec = fluidBeatToSample(baseBeat, 0) / targetSr;
  let modPhaseDiffSec = ((steadyOriginSec - origOriginSec) % steadySpbSec + steadySpbSec) % steadySpbSec;
  if (modPhaseDiffSec > steadySpbSec * 0.5) modPhaseDiffSec -= steadySpbSec;
  const absModPhaseSec = Math.abs(modPhaseDiffSec);
  const bpmDelta = Math.abs(globalSteady.bpm - existingInfo.exactAvgBpm);
  const clearlyImprovesScore =
    existingScore <= 1e-6 || globalSteady.score > existingScore * 1.08;

  const changed =
    (bpmDelta >= 0.2 || absModPhaseSec >= 0.032) && clearlyImprovesScore;

  return {
    beatData: changed ? steadyGrid : baseBeat,
    info: inspectBeatgrid(changed ? steadyGrid : baseBeat),
    changed,
  };
}

export function analyzeFluidBeatgridFromAudio(
  audioBuffer: AudioBuffer,
  baseBeat: BeatData,
  nominalBpm: number
): {
  beatData: BeatData;
  info: FluidBeatgridInfo;
  changed: boolean;
} {
  const hopSec = 0.01;
  const fps = Math.round(1 / hopSec);
  const srcSr = audioBuffer.sampleRate;
  const mono = audioBuffer.getChannelData(0);
  const hopSamples = Math.max(1, Math.floor(srcSr * hopSec));
  const frameCount = Math.floor(mono.length / hopSamples);
  const energyEnv = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSamples;
    const end = Math.min(mono.length, start + hopSamples);
    let sq = 0;
    for (let i = start; i < end; i++) {
      sq += mono[i] * mono[i];
    }
    energyEnv[f] = Math.sqrt(sq / Math.max(1, end - start));
  }
  return analyzeFluidBeatgridFromEnvelope(fps, energyEnv, baseBeat, nominalBpm);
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
