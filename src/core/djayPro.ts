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

  for (let i = 0; i < markers.length - 1; i++) {
    const m0 = markers[i];
    const m1 = markers[i + 1];
    const db = m1.beat - m0.beat;
    const dp = m1.pos - m0.pos;
    if (db <= 0 || dp <= 0) continue;
    const step = dp / db;
    const bpm = Math.round(((sr * 60) / step) * 100) / 100;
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
      minBpm: 0,
      maxBpm: 0,
      driftPct: 0,
      segments: [],
      markers,
    };
  }

  let totalBeats = 0;
  let weightedBpm = 0;
  let minBpm = segments[0].bpm;
  let maxBpm = segments[0].bpm;
  for (const s of segments) {
    const span = Math.max(1, s.endBeat - s.startBeat);
    weightedBpm += s.bpm * span;
    totalBeats += span;
    if (s.bpm < minBpm) minBpm = s.bpm;
    if (s.bpm > maxBpm) maxBpm = s.bpm;
  }
  const avgBpm = Math.round((weightedBpm / Math.max(1, totalBeats)) * 100) / 100;
  const driftPct =
    avgBpm > 0 ? Math.round(((maxBpm - minBpm) / avgBpm) * 1000) / 10 : 0;
  const isFluid = segments.length > 1 && maxBpm - minBpm >= 0.35;

  return {
    isFluid,
    anchorCount: markers.length,
    avgBpm,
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
  for (let f = 1; f < n; f++) {
    const fullDiff = Math.max(0, energyEnv[f] - energyEnv[f - 1] * 0.88);
    if (lowEnv && f < lowEnv.length) {
      const lowDiff = Math.max(0, lowEnv[f] - lowEnv[f - 1] * 0.85);
      raw[f] = lowDiff * 2.5 + fullDiff * 0.5;
    } else {
      raw[f] = fullDiff;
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
    const idx = Math.round(t * fps);
    if (idx < 0) continue;
    if (idx >= n) break;
    const prev = idx > 0 ? onset[idx - 1] * 0.45 : 0;
    const next = idx + 1 < n ? onset[idx + 1] * 0.45 : 0;
    sum += onset[idx] + prev + next;
    taps++;
  }
  return taps >= 4 ? sum / taps : 0;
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
 * Tracks tempo drift & absolute downbeat phase across a 100 Hz envelope and builds
 * piecewise Fluid Beatgrid (or phase-locked steady Beatgrid) markers compatible with
 * Engine DJ multi-anchor beatData.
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
  const baseBpm = Math.max(
    55,
    Math.min(200, Number(nominalBpm) || existingInfo.avgBpm || 128)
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
      const phaseSteps = Math.max(10, Math.round(spb * fps));
      for (let p = 0; p < phaseSteps; p += 2) {
        const phaseSec = (p / phaseSteps) * spb;
        const score = scoreBpmPhase(onset, fps, testBpm, phaseSec, startSec, endSec);
        if (score > bestScore) {
          bestScore = score;
          bestBpm = testBpm;
          bestPhaseSec = phaseSec;
        }
      }
    }

    // Fine 0.05 BPM refinement
    for (let testBpm = Math.max(loBpm, bestBpm - 0.55); testBpm <= Math.min(hiBpm, bestBpm + 0.55); testBpm += 0.05) {
      const spb = 60 / testBpm;
      const phaseSteps = Math.max(16, Math.round(spb * fps));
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

  // Weight & smooth local BPM while suppressing quiet breakdown noise windows
  const maxConf = Math.max(1e-6, ...estimates.map((e) => e.confidence));
  const confident = estimates.map((e) => e.confidence >= maxConf * 0.22);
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

  // Check if BPM stays steady across confident windows
  const activeConfBpms = smoothed.filter((_, i) => confident[i]).map((e) => e.bpm);
  const spreadBpm =
    activeConfBpms.length > 1
      ? Math.max(...activeConfBpms) - Math.min(...activeConfBpms)
      : 0;

  const firstBpm = activeConfBpms.length ? smoothed[0].bpm : baseBpm;
  const firstSpbSec = 60 / firstBpm;
  const firstPeriodSamples = firstSpbSec * targetSr;

  // Compute circular consensus beat phase over confident windows sharing firstBpm
  const earlyPhases = smoothed
    .filter((e, i) => confident[i] && Math.abs(e.bpm - firstBpm) < 0.75)
    .slice(0, 5)
    .map((e) => e.phaseOffsetSec);
  const beatPhaseSec = earlyPhases.length
    ? circularMeanPhase(earlyPhases, firstSpbSec)
    : smoothed[0].phaseOffsetSec;

  // Determine Bar 1 Beat 1 downbeat origin from actual audio transients (or preserve close existing grid origin)
  let detectedOriginSec = detectFirstDownbeatSec(
    fps,
    energyEnv,
    onset,
    firstBpm,
    beatPhaseSec,
    lowEnv
  );
  if (baseBeat.grid && baseBeat.grid.length >= 2) {
    const baseBeat0Sec = fluidBeatToSample(baseBeat, 0) / targetSr;
    if (Number.isFinite(baseBeat0Sec) && baseBeat0Sec >= 0) {
      const kNearest = Math.round((baseBeat0Sec - beatPhaseSec) / firstSpbSec);
      const snappedToExisting = beatPhaseSec + kNearest * firstSpbSec;
      const phaseDiffSec = Math.abs(snappedToExisting - baseBeat0Sec);
      // Only preserve base downbeat beat index when an existing grid beat sits within +/- 30ms of audio kick
      if (phaseDiffSec <= 0.03 && snappedToExisting >= 0) {
        detectedOriginSec = snappedToExisting;
      }
    }
  }
  const originPos = Math.round(detectedOriginSec * targetSr * 100) / 100;

  // Steady-tempo track: avoid false-positive Fluid splits, emit clean phase-locked grid if off by >18ms or >0.25 BPM
  if (spreadBpm < 0.7) {
    const sortedConf = [...activeConfBpms].sort((a, b) => a - b);
    const steadyBpm = sortedConf.length
      ? Math.round(sortedConf[Math.floor(sortedConf.length / 2)] * 100) / 100
      : Math.round(firstBpm * 100) / 100;
    const steadySpb = (targetSr * 60) / steadyBpm;
    const steadyBeats = Math.max(4, Math.ceil((totalSamples - originPos) / steadySpb));
    const steadyGrid: BeatData = {
      sample_rate: targetSr,
      length: totalSamples,
      defaultGrid: baseBeat.defaultGrid,
      grid: [
        { pos: Math.round((originPos - 4 * steadySpb) * 100) / 100, beat: -4 },
        { pos: Math.round((originPos + steadyBeats * steadySpb) * 100) / 100, beat: steadyBeats },
      ],
    };
    const origOriginPos =
      baseBeat.grid && baseBeat.grid.length >= 2 ? fluidBeatToSample(baseBeat, 0) : 0;
    const originDeltaSec = Math.abs(originPos - origOriginPos) / targetSr;
    const bpmDelta = Math.abs(steadyBpm - (existingInfo.avgBpm || baseBpm));
    const changed = !existingInfo.avgBpm || originDeltaSec >= 0.018 || bpmDelta >= 0.25;
    return {
      beatData: changed ? steadyGrid : baseBeat,
      info: inspectBeatgrid(changed ? steadyGrid : baseBeat),
      changed,
    };
  }

  // Elastic multi-anchor Fluid Beatgrid with bar-locked, phase-snapped segment transitions
  const markers: BeatMarker[] = [];
  markers.push({
    pos: Math.round((originPos - 4 * firstPeriodSamples) * 100) / 100,
    beat: -4,
  });

  let curBeat = 0;
  let curPos = originPos;
  let activeBpm = smoothed[0].bpm;
  markers.push({ pos: curPos, beat: curBeat });

  for (let i = 1; i < smoothed.length; i++) {
    if (!confident[i]) continue;
    const est = smoothed[i];
    if (Math.abs(est.bpm - activeBpm) >= 0.65) {
      const segTargetSec = Math.max(curPos / targetSr + 4, est.centerSec - stepSec * 0.5);
      const spbSamples = (targetSr * 60) / activeBpm;
      const rawBeats = (segTargetSec * targetSr - curPos) / spbSamples;
      const beatsDelta = Math.max(4, Math.round(rawBeats / 4) * 4);
      const nominalPos = curPos + beatsDelta * spbSamples;

      // Re-anchor transition boundary onto nearest detected beat peak in est window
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
  const remainingBeats = Math.max(4, Math.ceil((totalSamples - curPos) / tailSpb));
  markers.push({
    pos: Math.round((curPos + remainingBeats * tailSpb) * 100) / 100,
    beat: curBeat + remainingBeats,
  });

  const fluidBeat: BeatData = {
    sample_rate: targetSr,
    length: totalSamples,
    defaultGrid: baseBeat.defaultGrid,
    grid: markers,
  };
  const info = inspectBeatgrid(fluidBeat);
  const changed = info.isFluid || markers.length > 3;

  return {
    beatData: changed ? fluidBeat : baseBeat,
    info: changed ? info : existingInfo,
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
