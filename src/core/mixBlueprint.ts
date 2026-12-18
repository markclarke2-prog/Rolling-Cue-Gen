import {
  BeatData,
  CUE_COUNT,
  DecodedOverviewWaveform,
  EngineLibrary,
  LOOP_COUNT,
  LoopSlot,
  QuickCueSlot,
  decodeBeatData,
  decodeLoops,
  decodeOverviewWaveformData,
  decodeQuickCues,
  encodeLoops,
  encodeQuickCues,
} from './engineLib';
import { fluidBeatToSample, fluidSampleToBeat, inspectBeatgrid } from './djayPro';
import * as energy from './energy';
import { camelotRelation, fmtTime, keyName } from './planRunner';
import {
  AnalyzedTrackMixItem,
  OrderedMixEntry,
  TransitionAudit,
} from './playlistCreator';

export type TransitionStyle =
  | 'phrase_blend'
  | 'bass_swap'
  | 'echo_out'
  | 'drop_swap'
  | 'breakdown_bridge';

export type OverlapBars = 4 | 8 | 16 | 32;
export type ClashRisk = 'low' | 'medium' | 'high';
export type MixCuePadMode = 'free_slots' | 'pads_7_8';

export interface TransitionOverride {
  mixOutBarDelta?: number;
  mixInBarDelta?: number;
  overlapBars?: OverlapBars;
  style?: TransitionStyle;
}

export interface WaveformSliceBand {
  low: number;
  mid: number;
  high: number;
}

export interface MixPointDetail {
  sec: number;
  bar: number;
  beat: number;
  sample: number;
  label: string;
  reason: string;
  existingCueMatch?: string;
}

export interface KeyShiftSuggestion {
  semitones: -1 | 1;
  fromCamelot: string;
  targetCamelot: string;
  resultingRelation: 'Exact Key' | 'Harmonic ±1' | 'Relative A/B';
  naturalPitchTip?: string;
  label: string;
}

export interface RecommendedOutroLoop {
  deck: 'A';
  bars: 4 | 8;
  startBar: number;
  startSec: number;
  startSample: number;
  endSample: number;
  label: string;
  reason: string;
}

export interface EqAutomationFrame {
  xfade: number; // 0 = full outgoing deck, 1 = full incoming deck
  outLowDb: number;
  outMidDb: number;
  outHighDb: number;
  outFilter: number; // -100 (LP) .. 0 .. +100 (HP)
  inLowDb: number;
  inMidDb: number;
  inHighDb: number;
  inFilter: number;
}

export interface TransitionBlueprint {
  key: string;
  index: number;
  from: AnalyzedTrackMixItem;
  to: AnalyzedTrackMixItem;
  audit: TransitionAudit;
  mixOut: MixPointDetail;
  mixIn: MixPointDetail;
  overlapBars: OverlapBars;
  overlapSec: number;
  bassSwapAtBar: number;
  bassSwapSecFromA: number;
  style: TransitionStyle;
  styleLabel: string;
  bpmPitchPct: number | null;
  bpmMatchMode: 'direct' | 'half_time' | 'double_time' | 'none';
  camelotRelation: string;
  keyShiftSuggestion?: KeyShiftSuggestion;
  recommendedLoop?: RecommendedOutroLoop;
  vocalClashRisk: ClashRisk;
  bassClashRisk: ClashRisk;
  peakClashRelBar: number | null;
  clashBins: number[];
  warnings: string[];
  coachingTip: string;
  fromWindowSec: [number, number];
  toWindowSec: [number, number];
  fromWave: WaveformSliceBand[];
  toWave: WaveformSliceBand[];
  hasRealWaveform: boolean;
}

export interface MixBlueprintPlan {
  playlistName: string;
  entries: OrderedMixEntry[];
  transitions: TransitionBlueprint[];
  totalDurationSec: number;
  effectiveMixDurationSec: number;
  avgScore: number;
  clashCount: number;
  solverUsed?: 'exact_dp' | 'or_opt_2opt' | 'audit';
}

export const TRANSITION_STYLE_META: Record<
  TransitionStyle,
  { label: string; shortLabel: string; description: string }
> = {
  phrase_blend: {
    label: 'Long Phrase Blend',
    shortLabel: 'Phrase Blend',
    description: 'Smooth volume + gradual EQ blend across full 16 or 32-bar phrases.',
  },
  bass_swap: {
    label: 'Midpoint Bass-Swap',
    shortLabel: 'Bass-Swap',
    description: 'Bring Track B in with lows cut, then swap bass cleanly on the midpoint downbeat.',
  },
  echo_out: {
    label: 'Echo-Out / HPF Sweep',
    shortLabel: 'Echo-Out',
    description: 'Engage 1/2 or 3/4 beat echo + high-pass filter on Track A to clear BPM/key tension.',
  },
  drop_swap: {
    label: 'Quick Drop-Swap',
    shortLabel: 'Drop-Swap',
    description: 'Tight 4 or 8-bar build into Track B drop; cut Track A right on the impact downbeat.',
  },
  breakdown_bridge: {
    label: 'Breakdown Bridge',
    shortLabel: 'Breakdown',
    description: 'Carve Track A mids and layer Track B intro over Track A outro to avoid vocal clash.',
  },
};

export const MIX_IN_COLOUR: [number, number, number, number] = [0xff, 0x06, 0xb6, 0xd4]; // Cyan
export const MIX_OUT_COLOUR: [number, number, number, number] = [0xff, 0xf5, 0x9e, 0x0b]; // Amber
export const OUTRO_LOOP_COLOUR: [number, number, number, number] = [0xff, 0x10, 0xb9, 0x81]; // Emerald

const WAVE_BINS = 120;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  const u = clamp(t, 0, 1);
  return a + (b - a) * u;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function fmtSec(sec: number): string {
  return fmtTime(Math.max(0, sec) * 1000);
}

function barSecForBpm(bpm: number): number {
  const safe = bpm > 40 && bpm < 260 ? bpm : 124;
  return (60 / safe) * 4;
}

/**
 * Deterministic club EQ, Sweep Filter, and Equal-Power Crossfader automation curve
 * shared between the Mix Blueprint waveform overlay and live Dual Deck transition preview.
 */
export function evaluateTransitionAutomation(
  style: TransitionStyle,
  progressRaw: number,
  swapFracRaw = 0.5
): EqAutomationFrame {
  const p = clamp(progressRaw, 0, 1);
  const swap = clamp(swapFracRaw, 0.2, 0.92);

  if (style === 'bass_swap') {
    const swapBlend = smoothstep(Math.max(0, swap - 0.05), Math.min(1, swap + 0.05), p);
    const outLowDb = lerp(0, -24, swapBlend);
    const inLowDb = lerp(-24, 0, swapBlend);
    const outMidDb = lerp(0, -4, smoothstep(swap, 1, p));
    const inMidDb = lerp(-3, 0, smoothstep(0, swap, p));
    const outHighDb = lerp(0, -6, smoothstep(swap + 0.1, 1, p));
    const inHighDb = lerp(-4, 0, smoothstep(0, swap * 0.8, p));
    const xfade = smoothstep(0, 1, p);
    return {
      xfade,
      outLowDb,
      outMidDb,
      outHighDb,
      outFilter: 0,
      inLowDb,
      inMidDb,
      inHighDb,
      inFilter: 0,
    };
  }

  if (style === 'echo_out') {
    const sweepRamp = smoothstep(0.08, Math.min(0.95, swap + 0.1), p);
    const outFilter = lerp(0, 72, sweepRamp);
    const outLowDb = lerp(0, -26, smoothstep(0.05, swap * 0.75, p));
    const outMidDb = lerp(0, -10, smoothstep(0.25, 0.92, p));
    const inLowDb = lerp(-12, 0, smoothstep(swap * 0.55, Math.min(1, swap + 0.08), p));
    const xfade = smoothstep(Math.max(0, swap - 0.22), Math.min(1, swap + 0.16), p);
    return {
      xfade,
      outLowDb,
      outMidDb,
      outHighDb: lerp(0, -6, sweepRamp),
      outFilter,
      inLowDb,
      inMidDb: 0,
      inHighDb: 0,
      inFilter: 0,
    };
  }

  if (style === 'drop_swap') {
    const cutPoint = Math.min(0.96, Math.max(0.75, swap));
    const cutSnap = smoothstep(cutPoint - 0.04, Math.min(1, cutPoint + 0.03), p);
    const outLowDb = lerp(0, -30, cutSnap);
    const inLowDb = lerp(-26, 0, cutSnap);
    const outFilter = lerp(0, 38, smoothstep(0.25, cutPoint, p));
    const xfade = p < cutPoint - 0.04 ? lerp(0, 0.42, p / Math.max(0.1, cutPoint)) : lerp(0.42, 1, cutSnap);
    return {
      xfade,
      outLowDb,
      outMidDb: lerp(0, -14, cutSnap),
      outHighDb: lerp(0, -12, cutSnap),
      outFilter,
      inLowDb,
      inMidDb: lerp(-2, 0, smoothstep(0, 0.45, p)),
      inHighDb: lerp(-2, 0, smoothstep(0, 0.35, p)),
      inFilter: 0,
    };
  }

  if (style === 'breakdown_bridge') {
    const swapBlend = smoothstep(Math.max(0, swap - 0.08), Math.min(1, swap + 0.08), p);
    const midPocket = Math.sin(p * Math.PI); // Deepest vocal carve in middle of overlap
    const outMidDb = -9.5 * midPocket - 4 * smoothstep(swap, 1, p);
    const inMidDb = lerp(-4, 0, smoothstep(0.15, swap, p));
    const outLowDb = lerp(0, -22, swapBlend);
    const inLowDb = lerp(-20, 0, swapBlend);
    const xfade = smoothstep(0, 1, p);
    return {
      xfade,
      outLowDb,
      outMidDb,
      outHighDb: lerp(0, -5, smoothstep(0.5, 1, p)),
      outFilter: 0,
      inLowDb,
      inMidDb,
      inHighDb: lerp(-3, 0, smoothstep(0, 0.45, p)),
      inFilter: 0,
    };
  }

  // Default: phrase_blend
  const lowTrade = smoothstep(Math.max(0, swap - 0.14), Math.min(1, swap + 0.14), p);
  return {
    xfade: smoothstep(0, 1, p),
    outLowDb: lerp(0, -18, lowTrade),
    outMidDb: lerp(0, -3, smoothstep(0.45, 1, p)),
    outHighDb: lerp(0, -4, smoothstep(0.55, 1, p)),
    outFilter: 0,
    inLowDb: lerp(-18, 0, lowTrade),
    inMidDb: lerp(-2.5, 0, smoothstep(0, 0.55, p)),
    inHighDb: lerp(-3.5, 0, smoothstep(0, 0.45, p)),
    inFilter: 0,
  };
}

/**
 * Checks if shifting incoming Track B by ±1 semitone (±7 on the Camelot wheel) turns
 * a key jump/clash into an Exact, Harmonic ±1, or Relative A/B harmonic match.
 * Also detects when disabling Master Tempo on ~±5.9% BPM pitch shifts achieves it naturally.
 */
export function computeKeyShiftSuggestion(
  keyA: number | null | undefined,
  keyB: number | null | undefined,
  bpmPitchPct: number | null
): KeyShiftSuggestion | undefined {
  if (
    keyA === null ||
    keyA === undefined ||
    keyB === null ||
    keyB === undefined ||
    Number.isNaN(Number(keyA)) ||
    Number.isNaN(Number(keyB))
  ) {
    return undefined;
  }
  const a = Math.trunc(Number(keyA));
  const b = Math.trunc(Number(keyB));
  if (a < 0 || a >= 24 || b < 0 || b >= 24) return undefined;

  // Already smoothly compatible? No key shift needed.
  const currentRel = camelotRelation(a, b);
  if (currentRel === 'exact' || currentRel === 'harmonic') return undefined;

  // On Camelot wheel: +1 semitone = +7 hours mod 12; -1 semitone = +5 hours mod 12 (same A/B letter)
  const shiftKeyId = (k: number, semis: -1 | 1): number => {
    const num0 = Math.floor(k / 2); // 0..11
    const letter = k % 2; // 0=A, 1=B
    const deltaHours = semis === 1 ? 7 : 5;
    const nextNum0 = (num0 + deltaHours) % 12;
    return nextNum0 * 2 + letter;
  };

  let best: (KeyShiftSuggestion & { rank: number }) | null = null;
  for (const semis of [1, -1] as const) {
    const shiftedB = shiftKeyId(b, semis);
    const rel = camelotRelation(a, shiftedB);
    if (!rel) continue;
    const rank = rel === 'exact' ? 3 : rel === 'harmonic' ? 2 : 1;
    const resultingRelation: KeyShiftSuggestion['resultingRelation'] =
      rel === 'exact' ? 'Exact Key' : rel === 'harmonic' ? 'Harmonic ±1' : 'Relative A/B';
    const targetCamelot = keyName(shiftedB);
    const fromCamelot = keyName(b);

    let naturalPitchTip: string | undefined;
    if (bpmPitchPct !== null) {
      // +1 semitone ≈ +5.95% tempo without Master Tempo; -1 semitone ≈ -5.61%
      if (semis === 1 && bpmPitchPct >= 4.2 && bpmPitchPct <= 7.8) {
        naturalPitchTip = 'Master Tempo OFF shifts pitch +1 st naturally at this BPM';
      } else if (semis === -1 && bpmPitchPct <= -4.0 && bpmPitchPct >= -7.5) {
        naturalPitchTip = 'Master Tempo OFF shifts pitch -1 st naturally at this BPM';
      }
    }

    const sign = semis > 0 ? '+1' : '-1';
    const candidate = {
      semitones: semis,
      fromCamelot,
      targetCamelot,
      resultingRelation,
      naturalPitchTip,
      label: `Key Shift B ${sign} st (${fromCamelot} → ${targetCamelot} ${resultingRelation})`,
      rank,
    };
    if (!best || candidate.rank > best.rank) {
      best = candidate;
    }
  }

  if (!best) return undefined;
  return {
    semitones: best.semitones,
    fromCamelot: best.fromCamelot,
    targetCamelot: best.targetCamelot,
    resultingRelation: best.resultingRelation,
    naturalPitchTip: best.naturalPitchTip,
    label: best.label,
  };
}

interface TrackGridHelper {
  beat: BeatData | null;
  sr: number;
  bpm: number;
  barSec: number;
  durSec: number;
  totalBars: number;
  overview: DecodedOverviewWaveform | null;
  bands: energy.BandCurves | undefined;
  existingCues: QuickCueSlot[];
  barToSec: (bar1: number) => number;
  secToNearestBar: (sec: number, snapStep?: number) => number;
  sampleAtBar: (bar1: number) => number;
  sampleBandsAtSec: (sec: number) => WaveformSliceBand;
  hasRealWaveform: boolean;
}

function buildTrackGridHelper(
  lib: EngineLibrary,
  item: AnalyzedTrackMixItem
): TrackGridHelper {
  const pd = lib.performanceData(item.track.id);
  const beat = pd?.beatData ? decodeBeatData(pd.beatData) : null;
  const gridInfo = inspectBeatgrid(beat);
  const sr = beat?.sample_rate || item.track.sample_rate || 44100;
  const hasUsableGrid = Boolean(beat && beat.grid && beat.grid.length >= 2);
  const gridBpm = gridInfo.exactAvgBpm || gridInfo.avgBpm;
  const bpm =
    hasUsableGrid && gridBpm > 40 && gridBpm < 260
      ? gridBpm
      : item.bpm > 0
      ? item.bpm
      : item.track.bpmAnalyzed || 124;
  const barSec = barSecForBpm(bpm);
  const durSec = Math.max(10, item.durationSec || item.track.length || 240);
  const overview = pd?.overviewWaveFormData
    ? decodeOverviewWaveformData(pd.overviewWaveFormData)
    : null;
  const cacheKey = `track_${item.track.id}_${item.track.path}`;
  const bands = energy.bandsForTrack(cacheKey);
  const existingCues = pd?.quickCues ? decodeQuickCues(pd.quickCues).cues : [];

  const totalBars =
    hasUsableGrid && beat
      ? Math.max(8, Math.round(fluidSampleToBeat(beat, durSec * sr) / 4))
      : Math.max(8, Math.round(durSec / barSec));

  const sampleAtBar = (bar1: number): number => {
    const clampedBar = clamp(Math.round(bar1), 1, Math.max(1, totalBars));
    const beatIdx = (clampedBar - 1) * 4;
    if (hasUsableGrid && beat) {
      const s = fluidBeatToSample(beat, beatIdx);
      if (Number.isFinite(s) && s >= 0) {
        return clamp(Math.round(s), 0, Math.round(durSec * sr));
      }
    }
    return clamp(Math.round((clampedBar - 1) * barSec * sr), 0, Math.round(durSec * sr));
  };

  const barToSec = (bar1: number): number => {
    return clamp(sampleAtBar(bar1) / sr, 0, durSec);
  };

  const secToNearestBar = (sec: number, snapStep = 4): number => {
    const safeSec = clamp(sec, 0, durSec);
    let rawBar = safeSec / barSec + 1;
    if (hasUsableGrid && beat) {
      rawBar = fluidSampleToBeat(beat, safeSec * sr) / 4 + 1;
    }
    const step = Math.max(1, snapStep);
    const snapped = Math.round((rawBar - 1) / step) * step + 1;
    return clamp(snapped, 1, Math.max(1, totalBars - 1));
  };

  let bandMaxLow = 0.001;
  let bandMaxMid = 0.001;
  let bandMaxHigh = 0.001;
  const bandLen = bands ? bands.low.length : 0;
  if (bands && bandLen > 0) {
    for (let i = 0; i < bandLen; i++) {
      const lv = bands.low[i] || 0;
      const mv = bands.mid ? bands.mid[i] || 0 : (bands.full[i] || 0) * 0.7;
      const hv = bands.high[i] || 0;
      if (lv > bandMaxLow) bandMaxLow = lv;
      if (mv > bandMaxMid) bandMaxMid = mv;
      if (hv > bandMaxHigh) bandMaxHigh = hv;
    }
  }

  const hasRealWaveform = Boolean(
    (bands && bandLen > 8) || (overview && overview.entries > 8)
  );

  const sampleBandsAtSec = (sec: number): WaveformSliceBand => {
    if (sec < 0 || sec > durSec) {
      return { low: 0, mid: 0, high: 0 };
    }
    if (bands && bandLen > 2) {
      const ratio = clamp(sec / durSec, 0, 1);
      const idx = clamp(Math.floor(ratio * (bandLen - 1)), 0, bandLen - 1);
      const mv = bands.mid ? bands.mid[idx] || 0 : (bands.full[idx] || 0) * 0.7;
      return {
        low: clamp((bands.low[idx] || 0) / bandMaxLow, 0, 1),
        mid: clamp(mv / bandMaxMid, 0, 1),
        high: clamp((bands.high[idx] || 0) / bandMaxHigh, 0, 1),
      };
    }
    if (overview && overview.entries > 2) {
      const samplePos = sec * sr;
      const totalOvSamples = overview.entries * overview.samplesPerEntry;
      const idx =
        totalOvSamples > 0
          ? clamp(Math.floor((samplePos / totalOvSamples) * overview.entries), 0, overview.entries - 1)
          : clamp(Math.floor((sec / durSec) * overview.entries), 0, overview.entries - 1);
      return {
        low: clamp(overview.low[idx] || 0, 0, 1),
        mid: clamp(overview.mid[idx] || 0, 0, 1),
        high: clamp(overview.high[idx] || 0, 0, 1),
      };
    }
    const pos = clamp(sec / durSec, 0, 1);
    const introFade = clamp(pos / 0.14, 0.2, 1);
    const outroFade = clamp((1 - pos) / 0.16, 0.18, 1);
    const env = Math.min(introFade, outroFade) * (0.45 + (item.energyRating / 10) * 0.5);
    const pulse = 0.86 + 0.14 * Math.sin((sec * Math.PI * 2) / Math.max(0.5, barSec / 4));
    return {
      low: clamp(env * pulse * 0.92, 0.05, 1),
      mid: clamp(env * (pos > 0.16 && pos < 0.82 ? 0.78 : 0.34), 0.04, 1),
      high: clamp(env * 0.6, 0.04, 1),
    };
  };

  return {
    beat,
    sr,
    bpm,
    barSec,
    durSec,
    totalBars,
    overview,
    bands,
    existingCues,
    barToSec,
    secToNearestBar,
    sampleAtBar,
    sampleBandsAtSec,
    hasRealWaveform,
  };
}

function measureWindowBandAvg(
  helper: TrackGridHelper,
  startSec: number,
  endSec: number,
  steps = 16
): WaveformSliceBand {
  const s0 = clamp(startSec, 0, helper.durSec);
  const s1 = clamp(Math.max(s0 + 0.25, endSec), 0, helper.durSec);
  let low = 0;
  let mid = 0;
  let high = 0;
  for (let i = 0; i < steps; i++) {
    const t = s0 + ((s1 - s0) * (i + 0.5)) / steps;
    const b = helper.sampleBandsAtSec(t);
    low += b.low;
    mid += b.mid;
    high += b.high;
  }
  return { low: low / steps, mid: mid / steps, high: high / steps };
}

/**
 * Synchronized bin-by-bin clash measurement across the exact aligned bar overlap window.
 * Eliminates false vocal clash alerts when Track A vocals occur early and Track B vocals occur late.
 */
function measureAlignedClash(
  fromH: TrackGridHelper,
  mixOutSec: number,
  toH: TrackGridHelper,
  mixInSec: number,
  overlapBars: number,
  slices = 32
): {
  vocalScore: number;
  bassScore: number;
  peakClashRelBar: number | null;
  peakMidVal: number;
} {
  const spanA = Math.max(0.5, overlapBars * fromH.barSec);
  const spanB = Math.max(0.5, overlapBars * toH.barSec);
  const midProducts: number[] = new Array(slices);
  const lowProducts: number[] = new Array(slices);
  let sumMid = 0;
  let sumLow = 0;
  let peakMid = 0;
  let peakIdx = -1;

  for (let i = 0; i < slices; i++) {
    const frac = (i + 0.5) / slices;
    const tA = mixOutSec + frac * spanA;
    const tB = mixInSec + frac * spanB;
    const a = fromH.sampleBandsAtSec(tA);
    const b = toH.sampleBandsAtSec(tB);
    const m = Math.sqrt(a.mid * b.mid);
    const l = Math.sqrt(a.low * b.low);
    midProducts[i] = m;
    lowProducts[i] = l;
    sumMid += m;
    sumLow += l;
    if (m > peakMid) {
      peakMid = m;
      peakIdx = i;
    }
  }

  const sortedMid = [...midProducts].sort((a, b) => b - a);
  const sortedLow = [...lowProducts].sort((a, b) => b - a);
  const qCount = Math.max(1, Math.floor(slices * 0.25));
  let topMid = 0;
  let topLow = 0;
  for (let i = 0; i < qCount; i++) {
    topMid += sortedMid[i];
    topLow += sortedLow[i];
  }
  topMid /= qCount;
  topLow /= qCount;

  // Weight sustained peak overlap + whole-window simultaneous average
  const vocalScore = topMid * 0.55 + (sumMid / slices) * 0.45;
  const bassScore = topLow * 0.5 + (sumLow / slices) * 0.5;
  const peakClashRelBar =
    peakIdx >= 0 && peakMid >= 0.36
      ? Math.max(1, Math.round(((peakIdx + 0.5) / slices) * overlapBars))
      : null;

  return { vocalScore, bassScore, peakClashRelBar, peakMidVal: peakMid };
}

function sampleWaveformWindow(
  helper: TrackGridHelper,
  startSec: number,
  endSec: number,
  bins = WAVE_BINS
): WaveformSliceBand[] {
  const span = Math.max(0.5, endSec - startSec);
  const out: WaveformSliceBand[] = new Array(bins);
  for (let i = 0; i < bins; i++) {
    const t0 = startSec + (span * i) / bins;
    const t1 = startSec + (span * (i + 1)) / bins;
    const midT = (t0 + t1) * 0.5;
    if (midT < 0 || midT > helper.durSec) {
      out[i] = { low: 0, mid: 0, high: 0 };
      continue;
    }
    const b0 = helper.sampleBandsAtSec(t0);
    const bm = helper.sampleBandsAtSec(midT);
    const b1 = helper.sampleBandsAtSec(t1);
    out[i] = {
      low: Math.max(b0.low, bm.low, b1.low),
      mid: Math.max(b0.mid, bm.mid, b1.mid),
      high: Math.max(b0.high, bm.high, b1.high),
    };
  }
  return out;
}

function findMatchingExistingCue(
  helper: TrackGridHelper,
  targetSec: number,
  preferredKeywords: string[]
): string | undefined {
  const toleranceSec = helper.barSec * 2.5;
  let bestLabel: string | undefined;
  let bestDist = Infinity;
  for (let i = 0; i < helper.existingCues.length; i++) {
    const c = helper.existingCues[i];
    if (!c || c.pos < 0 || Number.isNaN(c.pos)) continue;
    const cueSec = c.pos / helper.sr;
    const dist = Math.abs(cueSec - targetSec);
    if (dist <= toleranceSec) {
      const lbl = (c.label || `Pad ${i + 1}`).trim();
      const lower = lbl.toLowerCase();
      const bonus = preferredKeywords.some((k) => lower.includes(k)) ? -toleranceSec * 0.5 : 0;
      if (dist + bonus < bestDist) {
        bestDist = dist + bonus;
        bestLabel = `Pad ${i + 1}: ${lbl}`;
      }
    }
  }
  return bestLabel;
}

function computeBpmPitchMatch(
  fromBpm: number,
  toBpm: number
): { pct: number | null; mode: 'direct' | 'half_time' | 'double_time' | 'none' } {
  if (!(fromBpm > 0 && toBpm > 0)) {
    return { pct: null, mode: 'none' };
  }
  const direct = ((fromBpm - toBpm) / toBpm) * 100;
  const half = ((fromBpm - toBpm * 0.5) / (toBpm * 0.5)) * 100;
  const dbl = ((fromBpm - toBpm * 2) / (toBpm * 2)) * 100;

  const absDirect = Math.abs(direct);
  const absHalf = Math.abs(half);
  const absDbl = Math.abs(dbl);

  if (absDirect <= absHalf && absDirect <= absDbl) {
    return { pct: Math.round(direct * 10) / 10, mode: 'direct' };
  }
  if (absHalf <= absDbl && absHalf <= 10) {
    return { pct: Math.round(half * 10) / 10, mode: 'half_time' };
  }
  if (absDbl <= 10) {
    return { pct: Math.round(dbl * 10) / 10, mode: 'double_time' };
  }
  return { pct: Math.round(direct * 10) / 10, mode: 'direct' };
}

/**
 * Joint Pairwise (Mix-Out, Mix-In) Optimizer:
 * Evaluates candidate 8-bar phrase anchors on Track A and Track B TOGETHER using
 * bin-by-bin synchronized vocal/bass overlap + individual outro/intro phrasing scores.
 */
function pickOptimalTransitionPair(
  fromH: TrackGridHelper,
  baseOutSec: number,
  toH: TrackGridHelper,
  baseInSec: number,
  overlapBars: OverlapBars
): {
  outBar: number;
  outLabel: string;
  outReason: string;
  inBar: number;
  inLabel: string;
  inReason: string;
} {
  const maxOutBar = Math.max(9, fromH.totalBars - overlapBars - 2);
  const minOutBar = Math.min(maxOutBar, Math.max(9, Math.round(fromH.totalBars * 0.52)));
  const baseOutBar = clamp(fromH.secToNearestBar(baseOutSec, 8), minOutBar, maxOutBar);

  const maxInBar = Math.min(Math.max(1, toH.totalBars - overlapBars - 4), 49);
  const baseInBar = clamp(toH.secToNearestBar(baseInSec, 8), 1, Math.max(1, maxInBar));

  if (!fromH.hasRealWaveform && !toH.hasRealWaveform) {
    return {
      outBar: baseOutBar,
      outLabel: 'Outro Phrase',
      outReason: `Phrase-locked at Bar ${baseOutBar} (${overlapBars}-bar outro runway before track end)`,
      inBar: baseInBar,
      inLabel: baseInBar <= 1 ? 'Beat 1 Intro' : 'Intro Phrase',
      inReason:
        baseInBar <= 1
          ? `Bar 1 · Beat-1 phrase start (${overlapBars}-bar intro build)`
          : `Bar ${baseInBar} · Phrase-aligned rhythmic intro`,
    };
  }

  // Build candidate Mix-Out bars on Track A
  const outBodyAvg = measureWindowBandAvg(fromH, fromH.durSec * 0.28, fromH.durSec * 0.68, 16);
  const outCandidates: { bar: number; baseScore: number; midDropPct: number; sec: number }[] = [];
  const startOut = Math.max(minOutBar, Math.floor((minOutBar - 1) / 8) * 8 + 1);
  for (let b = startOut; b <= maxOutBar; b += 8) {
    const s0 = fromH.barToSec(b);
    const s1 = Math.min(fromH.durSec, s0 + overlapBars * fromH.barSec);
    if (s1 - s0 < Math.min(4, overlapBars) * fromH.barSec * 0.75) continue;
    const avg = measureWindowBandAvg(fromH, s0, s1, 12);
    const midDrop = Math.max(0, outBodyAvg.mid - avg.mid) / Math.max(0.15, outBodyAvg.mid);
    const hasPulse = avg.low > 0.14 ? 0.25 : 0;
    const prox = 1 - Math.min(1, Math.abs(b - baseOutBar) / 32);
    const late = (b - minOutBar) / Math.max(1, maxOutBar - minOutBar);
    const baseScore = midDrop * 2.1 + hasPulse + prox * 0.75 + late * 0.55 - avg.mid * 0.55;
    outCandidates.push({ bar: b, baseScore, midDropPct: Math.round(midDrop * 100), sec: s0 });
  }
  if (outCandidates.length === 0) {
    outCandidates.push({
      bar: baseOutBar,
      baseScore: 0,
      midDropPct: 0,
      sec: fromH.barToSec(baseOutBar),
    });
  }

  // Build candidate Mix-In bars on Track B
  const inCandidates: { bar: number; baseScore: number; lowLevel: number; sec: number }[] = [];
  for (let b = 1; b <= Math.min(33, Math.max(1, maxInBar)); b += 8) {
    const s0 = toH.barToSec(b);
    const s1 = Math.min(toH.durSec, s0 + overlapBars * toH.barSec);
    const avg = measureWindowBandAvg(toH, s0, s1, 12);
    // Look 4 bars past overlap to reward landing cleanly on Track B's drop/energy lift
    const postAvg = measureWindowBandAvg(
      toH,
      s1,
      Math.min(toH.durSec, s1 + 4 * toH.barSec),
      8
    );
    const energyLiftBonus = Math.max(0, postAvg.low + postAvg.mid - (avg.low + avg.mid)) * 0.45;
    const earlyBonus = b === 1 ? 0.55 : b === 9 ? 0.45 : b === 17 ? 0.25 : 0.05;
    const rhythmBonus = avg.low > 0.16 && avg.low < 0.85 ? 0.5 : avg.high > 0.12 ? 0.28 : -0.2;
    const cleanVocalBonus = (1 - avg.mid) * 0.9;
    const prox = 1 - Math.min(1, Math.abs(b - baseInBar) / 24);
    const baseScore = earlyBonus + rhythmBonus + cleanVocalBonus + energyLiftBonus + prox * 0.65;
    inCandidates.push({ bar: b, baseScore, lowLevel: avg.low, sec: s0 });
  }
  if (inCandidates.length === 0) {
    inCandidates.push({
      bar: baseInBar,
      baseScore: 0,
      lowLevel: 0.25,
      sec: toH.barToSec(baseInBar),
    });
  }

  // Jointly score every (outCandidate, inCandidate) pair using synchronized bin-by-bin clash!
  let bestOut = outCandidates[0];
  let bestIn = inCandidates[0];
  let bestJointScore = -Infinity;
  let bestVocalScore = 0;

  for (const oc of outCandidates) {
    for (const ic of inCandidates) {
      const clash = measureAlignedClash(fromH, oc.sec, toH, ic.sec, overlapBars, 16);
      const vocalPenalty = clash.vocalScore * 2.6 + (clash.vocalScore >= 0.42 ? 1.1 : 0);
      const bassPenalty = clash.bassScore * 0.7;
      const jointScore = oc.baseScore + ic.baseScore - vocalPenalty - bassPenalty;
      if (jointScore > bestJointScore) {
        bestJointScore = jointScore;
        bestOut = oc;
        bestIn = ic;
        bestVocalScore = clash.vocalScore;
      }
    }
  }

  const outLabel = bestOut.midDropPct >= 22 ? 'Clean Outro' : 'Outro Phrase';
  const outReason =
    bestOut.midDropPct >= 18
      ? `Bar ${bestOut.bar} · Joint-aligned outro (vocals drop ~${bestOut.midDropPct}%) for clean ${overlapBars}b handoff`
      : `Bar ${bestOut.bar} · Joint phrase-locked outro (${overlapBars}-bar blend runway${bestVocalScore < 0.24 ? ', vocal-clear' : ''})`;

  const inLabel = bestIn.bar === 1 ? 'Beat 1 Intro' : 'Rhythmic Intro';
  const inReason =
    bestIn.bar === 1
      ? `Bar 1 · Clean intro downbeat${bestIn.lowLevel > 0.2 ? ' with steady kick pulse' : ' (ambient lead-in)'}`
      : `Bar ${bestIn.bar} · Skips ambient lead-in & minimizes simultaneous vocal overlap`;

  return {
    outBar: bestOut.bar,
    outLabel,
    outReason,
    inBar: bestIn.bar,
    inLabel,
    inReason,
  };
}

function classifyClashRisk(overlapScore: number): ClashRisk {
  if (overlapScore >= 0.44) return 'high';
  if (overlapScore >= 0.26) return 'medium';
  return 'low';
}

export function buildMixBlueprint(
  lib: EngineLibrary,
  playlistName: string,
  entries: OrderedMixEntry[],
  overrides: Record<string, TransitionOverride> = {},
  solverUsed?: 'exact_dp' | 'or_opt_2opt' | 'audit'
): MixBlueprintPlan {
  const helpers = new Map<number, TrackGridHelper>();
  for (const e of entries) {
    helpers.set(e.item.track.id, buildTrackGridHelper(lib, e.item));
  }

  const transitions: TransitionBlueprint[] = [];
  let totalOverlapSec = 0;
  let scoreSum = 0;
  let clashCount = 0;

  for (let i = 0; i < entries.length - 1; i++) {
    const fromEntry = entries[i];
    const toEntry = entries[i + 1];
    const from = fromEntry.item;
    const to = toEntry.item;
    const fromH = helpers.get(from.track.id)!;
    const toH = helpers.get(to.track.id)!;
    const key = `${from.track.id}->${to.track.id}`;
    const ov = overrides[key] || {};

    const rawKeyRel = camelotRelation(from.track.key, to.track.key);
    const keyRel = rawKeyRel ? String(rawKeyRel) : fromEntry.transitionToNext?.keyRelation || 'Key Jump';
    const audit: TransitionAudit = fromEntry.transitionToNext || {
      score: 75,
      cost: 25,
      keyRelation: keyRel,
      bpmDeltaPct:
        from.bpm > 0 && to.bpm > 0
          ? Math.round((Math.abs(to.bpm - from.bpm) / from.bpm) * 1000) / 10
          : null,
      bpmMultiplier: 1,
      energyDelta: to.energyRating - from.energyRating,
      warnings: [],
      summary: 'Standard phrase mix',
    };

    const pitch = computeBpmPitchMatch(from.bpm, to.bpm);
    const absPitchPct = pitch.pct !== null ? Math.abs(pitch.pct) : 0;
    const keyShiftSuggestion = computeKeyShiftSuggestion(
      from.track.key,
      to.track.key,
      pitch.pct
    );

    const isKeyClash =
      audit.score < 55 ||
      !rawKeyRel ||
      keyRel.toLowerCase().includes('clash') ||
      keyRel.toLowerCase().includes('jump');
    const isBigBpmJump = absPitchPct > 5.5;
    const energyJump = to.energyRating - from.energyRating;

    // 1. Default overlap length (4 / 8 / 16 / 32 bars, including short-outro 4-bar cuts)
    let defaultOverlap: OverlapBars = 16;
    if (fromH.totalBars < 48 || toH.totalBars < 40) {
      defaultOverlap = 4;
    } else if (isBigBpmJump || isKeyClash) {
      defaultOverlap = absPitchPct > 9 ? 4 : 8;
    } else if (
      audit.score >= 84 &&
      absPitchPct <= 2.5 &&
      fromH.totalBars >= 72 &&
      toH.totalBars >= 64
    ) {
      defaultOverlap = 16;
    } else if (energyJump >= 3) {
      defaultOverlap = 8;
    }
    const overlapBars: OverlapBars = ov.overlapBars || defaultOverlap;

    // 2. Jointly solve Mix-Out (Track A) & Mix-In (Track B) with optional manual bar nudging
    const joint = pickOptimalTransitionPair(
      fromH,
      from.mixOutSec,
      toH,
      to.mixInSec,
      overlapBars
    );

    const mixOutBar = clamp(
      joint.outBar + (ov.mixOutBarDelta || 0),
      1,
      Math.max(1, fromH.totalBars - 2)
    );
    const mixInBar = clamp(
      joint.inBar + (ov.mixInBarDelta || 0),
      1,
      Math.max(1, toH.totalBars - 2)
    );

    const mixOutSec = fromH.barToSec(mixOutBar);
    const mixOutSample = fromH.sampleAtBar(mixOutBar);
    const mixInSec = toH.barToSec(mixInBar);
    const mixInSample = toH.sampleAtBar(mixInBar);

    const remainingRunwaySec = Math.max(0, fromH.durSec - mixOutSec);
    const idealOverlapSec = overlapBars * fromH.barSec;
    const overlapSec = Math.min(idealOverlapSec, Math.max(fromH.barSec * 2, remainingRunwaySec));

    // 3. Detect Short-Outro & generate Smart Saved Auto-Loop recommendation
    let recommendedLoop: RecommendedOutroLoop | undefined;
    if (remainingRunwaySec < idealOverlapSec * 0.92 && fromH.totalBars >= 12) {
      const loopBars: 4 | 8 =
        remainingRunwaySec >= 8 * fromH.barSec && overlapBars >= 16 ? 8 : 4;
      const loopStartBar = clamp(
        mixOutBar,
        1,
        Math.max(1, fromH.totalBars - loopBars)
      );
      const loopStartSec = fromH.barToSec(loopStartBar);
      const loopStartSample = fromH.sampleAtBar(loopStartBar);
      const loopEndSample = fromH.sampleAtBar(loopStartBar + loopBars);
      if (loopEndSample > loopStartSample) {
        recommendedLoop = {
          deck: 'A',
          bars: loopBars,
          startBar: loopStartBar,
          startSec: loopStartSec,
          startSample: loopStartSample,
          endSample: loopEndSample,
          label: `Outro Loop (${loopBars}b)`,
          reason: `Short outro (${Math.round(remainingRunwaySec)}s left) — engage ${loopBars}-bar loop at Bar ${loopStartBar} (${fmtSec(loopStartSec)}) to extend smoothly over Track B's intro.`,
        };
      }
    }

    // 4. Synchronized bin-by-bin vocal (mid) & bass (low) clash detection
    const alignedClash = measureAlignedClash(fromH, mixOutSec, toH, mixInSec, overlapBars, 32);
    const vocalClashRisk = classifyClashRisk(alignedClash.vocalScore);
    const bassClashRisk = classifyClashRisk(alignedClash.bassScore);

    // 5. Recommend Transition Style (unless overridden)
    let autoStyle: TransitionStyle = 'phrase_blend';
    if (isBigBpmJump || (isKeyClash && !keyShiftSuggestion)) {
      autoStyle = 'echo_out';
    } else if (overlapBars <= 4 || (energyJump >= 3 && overlapBars <= 8)) {
      autoStyle = 'drop_swap';
    } else if (vocalClashRisk === 'high') {
      autoStyle = 'breakdown_bridge';
    } else if (bassClashRisk === 'high' || bassClashRisk === 'medium') {
      autoStyle = 'bass_swap';
    } else {
      autoStyle = 'phrase_blend';
    }
    const style: TransitionStyle = ov.style || autoStyle;
    const styleLabel = TRANSITION_STYLE_META[style].label;

    const bassSwapAtBar =
      style === 'echo_out'
        ? Math.max(2, Math.round(overlapBars * 0.75))
        : style === 'drop_swap'
          ? overlapBars
          : Math.max(2, Math.round(overlapBars / 2));
    const bassSwapSecFromA = clamp(
      mixOutSec + bassSwapAtBar * fromH.barSec,
      mixOutSec,
      fromH.durSec
    );

    // 6. Warnings & actionable DJ coaching tip
    const warnings: string[] = [];
    if (vocalClashRisk === 'high') {
      const atBarTxt = alignedClash.peakClashRelBar
        ? ` (peaks around Bar +${alignedClash.peakClashRelBar})`
        : '';
      warnings.push(
        `Simultaneous vocal/mid clash${atBarTxt} — carve Track A mids (-6 dB) or click Auto-Fix`
      );
    }
    if (bassClashRisk === 'high' && style !== 'echo_out') {
      warnings.push('Heavy dual-bass overlap — bring Track B in with LOW EQ cut until Bass-Swap');
    }
    if (isBigBpmJump && pitch.pct !== null) {
      warnings.push(
        `Large BPM shift (${pitch.pct > 0 ? '+' : ''}${pitch.pct}%) — use Echo-Out, tempo ramp, or insert a Bridge Track`
      );
    }
    if (isKeyClash) {
      if (keyShiftSuggestion) {
        warnings.push(
          `Key tension (${from.camelotKey} → ${to.camelotKey}) — fixable via ${keyShiftSuggestion.label}${
            keyShiftSuggestion.naturalPitchTip ? ` (${keyShiftSuggestion.naturalPitchTip})` : ''
          }`
        );
      } else {
        warnings.push(
          `Key tension (${from.camelotKey} → ${to.camelotKey}) — keep overlap short (4–8b) or insert a Bridge Track`
        );
      }
    }
    if (recommendedLoop) {
      warnings.push(recommendedLoop.reason);
    }
    if (audit.warnings.includes('Same artist back-to-back')) {
      warnings.push('Same artist played back-to-back');
    }
    if (warnings.length > 0) clashCount++;

    const keyShiftNote = keyShiftSuggestion
      ? ` Optional: ${keyShiftSuggestion.label}.`
      : '';
    const loopNote = recommendedLoop
      ? ` Engage ${recommendedLoop.bars}b Outro Loop at Bar ${recommendedLoop.startBar} to hold the groove.`
      : '';

    let coachingTip = '';
    if (style === 'bass_swap') {
      coachingTip = `Start Deck B at Bar ${mixInBar} (${fmtSec(mixInSec)}) with LOW EQ cut as Deck A hits Bar ${mixOutBar} (${fmtSec(mixOutSec)}). Swap bass cleanly at Bar +${bassSwapAtBar} (${fmtSec(bassSwapSecFromA)}), then fade Deck A out over the final ${Math.max(1, overlapBars - bassSwapAtBar)} bars.${keyShiftNote}${loopNote}`;
    } else if (style === 'echo_out') {
      coachingTip = `Cue Deck B at Bar ${mixInBar} (${fmtSec(mixInSec)}). On Deck A Bar ${mixOutBar} (${fmtSec(mixOutSec)}), engage 1/2-beat Echo + High-Pass sweep and drop Deck B cleanly on the downbeat after ${bassSwapAtBar} bars.${keyShiftNote}${loopNote}`;
    } else if (style === 'drop_swap') {
      coachingTip = `Align Deck B's ${overlapBars}-bar build from Bar ${mixInBar} (${fmtSec(mixInSec)}) over Deck A Bar ${mixOutBar} (${fmtSec(mixOutSec)}). Keep Deck B lows cut, then hard-cut Deck A right on Bar +${overlapBars} for maximum impact.${keyShiftNote}${loopNote}`;
    } else if (style === 'breakdown_bridge') {
      coachingTip = `Carve Deck A mid/vocal EQ (-6 dB) at Bar ${mixOutBar} (${fmtSec(mixOutSec)}) and tease Deck B's intro from Bar ${mixInBar} (${fmtSec(mixInSec)}) so vocals stay separated across the ${overlapBars}-bar bridge.${keyShiftNote}${loopNote}`;
    } else {
      coachingTip = `Blend smoothly across ${overlapBars} bars from Deck A Bar ${mixOutBar} (${fmtSec(mixOutSec)}) into Deck B Bar ${mixInBar} (${fmtSec(mixInSec)}). Gently trade lows at Bar +${bassSwapAtBar} (${fmtSec(bassSwapSecFromA)}).${keyShiftNote}${loopNote}`;
    }

    // 7. Aligned 3-band waveform strips (4-bar lead-in + overlap + 4-bar tail) + per-bin clash heatmap
    const padBeforeA = 4 * fromH.barSec;
    const padAfterA = 4 * fromH.barSec;
    const fromWinStart = mixOutSec - padBeforeA;
    const fromWinEnd = mixOutSec + overlapBars * fromH.barSec + padAfterA;

    const padBeforeB = 4 * toH.barSec;
    const padAfterB = 4 * toH.barSec;
    const toWinStart = mixInSec - padBeforeB;
    const toWinEnd = mixInSec + overlapBars * toH.barSec + padAfterB;

    const fromWave = sampleWaveformWindow(fromH, fromWinStart, fromWinEnd, WAVE_BINS);
    const toWave = sampleWaveformWindow(toH, toWinStart, toWinEnd, WAVE_BINS);

    const totalWindowBars = overlapBars + 8;
    const startFrac = 4 / totalWindowBars;
    const endFrac = (4 + overlapBars) / totalWindowBars;
    const clashBins: number[] = new Array(WAVE_BINS).fill(0);
    for (let bi = 0; bi < WAVE_BINS; bi++) {
      const f = (bi + 0.5) / WAVE_BINS;
      if (f >= startFrac && f <= endFrac) {
        clashBins[bi] = Math.sqrt(fromWave[bi].mid * toWave[bi].mid);
      }
    }

    const existingOutMatch = findMatchingExistingCue(fromH, mixOutSec, [
      'outro',
      'mix out',
      'exit',
      'fade',
    ]);
    const existingInMatch = findMatchingExistingCue(toH, mixInSec, [
      'intro',
      'mix in',
      'start',
      'in',
    ]);

    transitions.push({
      key,
      index: i,
      from,
      to,
      audit,
      mixOut: {
        sec: mixOutSec,
        bar: mixOutBar,
        beat: (mixOutBar - 1) * 4,
        sample: mixOutSample,
        label: ov.mixOutBarDelta ? 'Custom Mix-Out' : joint.outLabel,
        reason: ov.mixOutBarDelta
          ? `Adjusted ${ov.mixOutBarDelta > 0 ? '+' : ''}${ov.mixOutBarDelta} bars to Bar ${mixOutBar} (${fmtSec(mixOutSec)})`
          : joint.outReason,
        existingCueMatch: existingOutMatch,
      },
      mixIn: {
        sec: mixInSec,
        bar: mixInBar,
        beat: (mixInBar - 1) * 4,
        sample: mixInSample,
        label: ov.mixInBarDelta ? 'Custom Mix-In' : joint.inLabel,
        reason: ov.mixInBarDelta
          ? `Adjusted ${ov.mixInBarDelta > 0 ? '+' : ''}${ov.mixInBarDelta} bars to Bar ${mixInBar} (${fmtSec(mixInSec)})`
          : joint.inReason,
        existingCueMatch: existingInMatch,
      },
      overlapBars,
      overlapSec,
      bassSwapAtBar,
      bassSwapSecFromA,
      style,
      styleLabel,
      bpmPitchPct: pitch.pct,
      bpmMatchMode: pitch.mode,
      camelotRelation: keyRel,
      keyShiftSuggestion,
      recommendedLoop,
      vocalClashRisk,
      bassClashRisk,
      peakClashRelBar: alignedClash.peakClashRelBar,
      clashBins,
      warnings,
      coachingTip,
      fromWindowSec: [fromWinStart, fromWinEnd],
      toWindowSec: [toWinStart, toWinEnd],
      fromWave,
      toWave,
      hasRealWaveform: fromH.hasRealWaveform || toH.hasRealWaveform,
    });

    totalOverlapSec += overlapSec;
    scoreSum += audit.score;
  }

  const totalDurationSec = entries.reduce((acc, e) => acc + (e.item.durationSec || 0), 0);
  const effectiveMixDurationSec = Math.max(0, totalDurationSec - totalOverlapSec);
  const avgScore = transitions.length > 0 ? Math.round(scoreSum / transitions.length) : 100;

  return {
    playlistName,
    entries,
    transitions,
    totalDurationSec,
    effectiveMixDurationSec,
    avgScore,
    clashCount,
    solverUsed,
  };
}

/**
 * Real Joint Auto-Fix Optimizer: searches across overlap lengths (4/8/16b), bar nudges,
 * and transition styles to find the lowest-clash override for a given transition.
 */
export function findBestAutoFixOverride(
  lib: EngineLibrary,
  transition: TransitionBlueprint,
  currentOverride: TransitionOverride = {}
): TransitionOverride {
  const fromH = buildTrackGridHelper(lib, transition.from);
  const toH = buildTrackGridHelper(lib, transition.to);
  const absPitchPct =
    transition.bpmPitchPct !== null ? Math.abs(transition.bpmPitchPct) : 0;
  const isKeyTension =
    !transition.keyShiftSuggestion &&
    (transition.camelotRelation.toLowerCase().includes('clash') ||
      transition.camelotRelation.toLowerCase().includes('jump'));

  const candidateOverlaps: OverlapBars[] =
    absPitchPct > 6 || isKeyTension ? [4, 8] : [4, 8, 16];
  const outDeltas = [-8, 0, 8];
  const inDeltas = [0, 8, 16];

  let bestPatch: TransitionOverride = {
    overlapBars: absPitchPct > 6 ? 8 : 8,
    style: absPitchPct > 5.5 ? 'echo_out' : 'breakdown_bridge',
  };
  let bestPenalty = Infinity;

  const baseOutDelta = currentOverride.mixOutBarDelta || 0;
  const baseInDelta = currentOverride.mixInBarDelta || 0;

  for (const ovBars of candidateOverlaps) {
    const joint = pickOptimalTransitionPair(
      fromH,
      transition.from.mixOutSec,
      toH,
      transition.to.mixInSec,
      ovBars
    );
    for (const dOut of outDeltas) {
      const candOutBar = clamp(joint.outBar + baseOutDelta + dOut, 1, Math.max(1, fromH.totalBars - 2));
      const candOutSec = fromH.barToSec(candOutBar);
      const runway = fromH.durSec - candOutSec;
      const runwayPenalty = runway < ovBars * fromH.barSec * 0.9 ? 1.8 : 0;

      for (const dIn of inDeltas) {
        const candInBar = clamp(joint.inBar + baseInDelta + dIn, 1, Math.max(1, toH.totalBars - 2));
        const candInSec = toH.barToSec(candInBar);
        const clash = measureAlignedClash(fromH, candOutSec, toH, candInSec, ovBars, 20);
        const nudgeCost = (Math.abs(dOut) + Math.abs(dIn)) * 0.015;
        const shortCutBias = ovBars === 4 && absPitchPct <= 5 && !isKeyTension ? 0.12 : 0;
        const penalty =
          clash.vocalScore * 3.0 +
          clash.bassScore * 0.8 +
          runwayPenalty +
          nudgeCost +
          shortCutBias;

        if (penalty < bestPenalty) {
          bestPenalty = penalty;
          let style: TransitionStyle = 'bass_swap';
          if (absPitchPct > 5.5 || isKeyTension) {
            style = ovBars === 4 ? 'drop_swap' : 'echo_out';
          } else if (clash.vocalScore >= 0.32) {
            style = 'breakdown_bridge';
          } else if (ovBars <= 4) {
            style = 'drop_swap';
          } else if (clash.bassScore >= 0.26) {
            style = 'bass_swap';
          } else {
            style = 'phrase_blend';
          }
          bestPatch = {
            overlapBars: ovBars,
            mixOutBarDelta: baseOutDelta + dOut,
            mixInBarDelta: baseInDelta + dIn,
            style,
          };
        }
      }
    }
  }

  return bestPatch;
}

export interface MixCueWriteBuildResult {
  updates: Map<number, Uint8Array>;
  loopUpdates: Map<number, { loops: Uint8Array; activeOnLoadMask: number }>;
  tracksUpdated: number;
  cuesPlaced: number;
  loopsPlaced: number;
  skippedFullTracks: number;
}

/**
 * Encodes `Mix In` (cyan) and `Mix Out` (amber) hot cues onto Engine DJ performance pads,
 * plus any Smart `Outro Loop` saved loops for short-outro tracks, without destroying existing cues/loops.
 */
export function buildMixCueUpdates(
  lib: EngineLibrary,
  plan: MixBlueprintPlan,
  padMode: MixCuePadMode = 'free_slots'
): MixCueWriteBuildResult {
  const perTrackPoints = new Map<
    number,
    {
      mixInSample?: number;
      mixInLabel?: string;
      mixOutSample?: number;
      mixOutLabel?: string;
      outroLoop?: RecommendedOutroLoop;
    }
  >();

  for (const tr of plan.transitions) {
    const outEntry = perTrackPoints.get(tr.from.track.id) || {};
    outEntry.mixOutSample = tr.mixOut.sample;
    outEntry.mixOutLabel = `Mix Out (${tr.overlapBars}b)`;
    if (tr.recommendedLoop) {
      outEntry.outroLoop = tr.recommendedLoop;
    }
    perTrackPoints.set(tr.from.track.id, outEntry);

    const inEntry = perTrackPoints.get(tr.to.track.id) || {};
    inEntry.mixInSample = tr.mixIn.sample;
    inEntry.mixInLabel = `Mix In (${tr.overlapBars}b)`;
    perTrackPoints.set(tr.to.track.id, inEntry);
  }

  const updates = new Map<number, Uint8Array>();
  const loopUpdates = new Map<number, { loops: Uint8Array; activeOnLoadMask: number }>();
  let tracksUpdated = 0;
  let cuesPlaced = 0;
  let loopsPlaced = 0;
  let skippedFullTracks = 0;

  const isEmptySlot = (c: QuickCueSlot | undefined): boolean =>
    !c || c.pos === undefined || c.pos === null || c.pos < 0 || Number.isNaN(c.pos);

  for (const [trackId, pts] of perTrackPoints.entries()) {
    const pd = lib.performanceData(trackId);
    if (!pd) continue;
    const decoded = decodeQuickCues(pd.quickCues);
    const cues: QuickCueSlot[] = Array.from({ length: CUE_COUNT }, (_, idx) => {
      const existing = decoded.cues[idx];
      if (!existing) {
        return { label: '', pos: -1.0, colour: new Uint8Array([0, 0, 0, 0]) };
      }
      return {
        label: existing.label,
        pos: existing.pos,
        colour: new Uint8Array(existing.colour),
      };
    });

    let changed = false;
    let trackSkipped = false;

    const placeCue = (
      kind: 'in' | 'out',
      sample: number,
      label: string,
      colour: [number, number, number, number]
    ) => {
      const targetPad = kind === 'in' ? 6 : 7;
      if (padMode === 'pads_7_8') {
        cues[targetPad] = { label, pos: sample, colour: new Uint8Array(colour) };
        changed = true;
        cuesPlaced++;
        return;
      }

      const matchPrefix = kind === 'in' ? 'mix in' : 'mix out';
      let slotIdx = cues.findIndex(
        (c) => !isEmptySlot(c) && (c.label || '').trim().toLowerCase().startsWith(matchPrefix)
      );
      if (slotIdx < 0) {
        if (isEmptySlot(cues[targetPad])) {
          slotIdx = targetPad;
        } else {
          slotIdx = cues.findIndex((c) => isEmptySlot(c));
        }
      }
      if (slotIdx >= 0) {
        cues[slotIdx] = { label, pos: sample, colour: new Uint8Array(colour) };
        changed = true;
        cuesPlaced++;
      } else {
        trackSkipped = true;
      }
    };

    if (pts.mixInSample !== undefined) {
      placeCue('in', pts.mixInSample, pts.mixInLabel || 'Mix In', MIX_IN_COLOUR);
    }
    if (pts.mixOutSample !== undefined) {
      placeCue('out', pts.mixOutSample, pts.mixOutLabel || 'Mix Out', MIX_OUT_COLOUR);
    }

    if (trackSkipped) skippedFullTracks++;
    if (changed) {
      updates.set(trackId, encodeQuickCues(cues, decoded.main, decoded.overridden));
      tracksUpdated++;
    }

    // Write recommended Smart Outro Loop into Engine DJ saved loop slots if present
    if (pts.outroLoop) {
      const existingLoops = decodeLoops(pd.loops, pd.activeOnLoadLoops ?? 0);
      const slots: LoopSlot[] = Array.from({ length: LOOP_COUNT }, (_, idx) => {
        const cur = existingLoops[idx];
        return cur
          ? { ...cur, colour: new Uint8Array(cur.colour) }
          : {
              label: '',
              startPos: -1,
              endPos: -1,
              isStartSet: false,
              isEndSet: false,
              isActiveOnLoad: false,
              colour: new Uint8Array([0, 0, 0, 0]),
            };
      });

      let loopIdx = slots.findIndex(
        (s) => s.isStartSet && (s.label || '').trim().toLowerCase().startsWith('outro loop')
      );
      if (loopIdx < 0) {
        loopIdx = slots.findIndex((s) => !s.isStartSet || s.startPos < 0);
      }
      if (loopIdx >= 0) {
        slots[loopIdx] = {
          label: pts.outroLoop.label,
          startPos: pts.outroLoop.startSample,
          endPos: pts.outroLoop.endSample,
          isStartSet: true,
          isEndSet: true,
          isActiveOnLoad: false,
          colour: new Uint8Array(OUTRO_LOOP_COLOUR),
        };
        const enc = encodeLoops(slots);
        loopUpdates.set(trackId, {
          loops: enc.blob,
          activeOnLoadMask: enc.activeOnLoadMask,
        });
        loopsPlaced++;
      }
    }
  }

  return { updates, loopUpdates, tracksUpdated, cuesPlaced, loopsPlaced, skippedFullTracks };
}

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Generates a clean, self-contained printable HTML Gig Mix Sheet with exact Mix-In / Mix-Out
 * timestamps, bar numbers, BPM pitch %, Key Shift tips, Smart Loops, and coaching notes.
 */
export function exportPrintableMixSheetHtml(plan: MixBlueprintPlan): string {
  const title = plan.playlistName.trim() || 'Mix Blueprint';
  const rowsHtml = plan.entries
    .map((entry, idx) => {
      const incoming = idx > 0 ? plan.transitions[idx - 1] : null;
      const outgoing = idx < plan.transitions.length ? plan.transitions[idx] : null;
      const mixInCell = incoming
        ? `<strong>${fmtSec(incoming.mixIn.sec)}</strong><div class="sub">Bar ${incoming.mixIn.bar} · ${escapeHtml(incoming.mixIn.label)}</div>`
        : `<span class="muted">Opener (0:00)</span>`;
      const mixOutCell = outgoing
        ? `<strong>${fmtSec(outgoing.mixOut.sec)}</strong><div class="sub">Bar ${outgoing.mixOut.bar} · ${escapeHtml(outgoing.mixOut.label)}</div>${
            outgoing.recommendedLoop
              ? `<div class="badge-loop">Loop: ${escapeHtml(outgoing.recommendedLoop.label)} @ B${outgoing.recommendedLoop.startBar}</div>`
              : ''
          }`
        : `<span class="muted">Closer (End)</span>`;
      const transitionCell = outgoing
        ? `<div><strong>${escapeHtml(outgoing.styleLabel)}</strong> · ${outgoing.overlapBars}b</div>
           <div class="sub">Swap @ +${outgoing.bassSwapAtBar}b (${fmtSec(outgoing.bassSwapSecFromA)})${outgoing.bpmPitchPct !== null ? ` · Pitch ${outgoing.bpmPitchPct > 0 ? '+' : ''}${outgoing.bpmPitchPct}%` : ''} · ${escapeHtml(outgoing.camelotRelation)}</div>
           ${outgoing.keyShiftSuggestion ? `<div class="badge-ks">${escapeHtml(outgoing.keyShiftSuggestion.label)}</div>` : ''}
           <div class="tip">${escapeHtml(outgoing.coachingTip)}</div>`
        : `<span class="muted">Final track of set</span>`;

      return `<tr>
        <td class="num">${String(idx + 1).padStart(2, '0')}</td>
        <td>
          <div class="title">${escapeHtml(entry.item.track.title || entry.item.track.filename || `Track ${entry.item.track.id}`)}</div>
          <div class="sub">${escapeHtml(entry.item.track.artist || 'Unknown Artist')}</div>
        </td>
        <td class="center"><span class="key">${escapeHtml(entry.item.camelotKey || '-')}</span></td>
        <td class="center"><strong>${entry.item.bpm.toFixed(1)}</strong><div class="sub">E${entry.item.energyRating}/10</div></td>
        <td>${mixInCell}</td>
        <td>${mixOutCell}</td>
        <td>${transitionCell}</td>
      </tr>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)} — Mix Blueprint</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; background: #ffffff; margin: 24px; font-size: 12px; }
  h1 { margin: 0 0 4px; font-size: 20px; }
  .meta { color: #475569; margin-bottom: 16px; display: flex; gap: 18px; flex-wrap: wrap; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; background: #f1f5f9; border-bottom: 2px solid #cbd5e1; padding: 8px 6px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #334155; }
  td { border-bottom: 1px solid #e2e8f0; padding: 8px 6px; vertical-align: top; }
  .num { font-weight: 700; color: #64748b; width: 28px; }
  .center { text-align: center; white-space: nowrap; }
  .title { font-weight: 600; font-size: 13px; color: #0f172a; }
  .sub { font-size: 11px; color: #64748b; margin-top: 2px; }
  .tip { font-size: 11px; color: #334155; margin-top: 4px; line-height: 1.35; }
  .key { display: inline-block; padding: 2px 7px; border-radius: 999px; background: #e0f2fe; color: #0369a1; font-weight: 700; font-size: 11px; }
  .badge-ks { display: inline-block; margin-top: 3px; padding: 1px 6px; border-radius: 4px; background: #ede9fe; color: #5b21b6; font-weight: 600; font-size: 10.5px; }
  .badge-loop { display: inline-block; margin-top: 3px; padding: 1px 6px; border-radius: 4px; background: #d1fae5; color: #065f46; font-weight: 600; font-size: 10.5px; }
  .muted { color: #94a3b8; font-style: italic; }
  @media print { body { margin: 10px; } tr { page-break-inside: avoid; } }
</style>
</head>
<body>
  <h1>${escapeHtml(title)} — DJ Mix Blueprint</h1>
  <div class="meta">
    <span><strong>Tracks:</strong> ${plan.entries.length}</span>
    <span><strong>Estimated Live Mix Time:</strong> ${fmtSec(plan.effectiveMixDurationSec)}</span>
    <span><strong>Flow Score:</strong> ${plan.avgScore}/100</span>
    <span><strong>Transition Alerts:</strong> ${plan.clashCount}</span>
  </div>
  <table>
    <thead>
      <tr>
        <th>#</th>
        <th>Track / Artist</th>
        <th class="center">Key</th>
        <th class="center">BPM / E</th>
        <th>Mix-In Point</th>
        <th>Mix-Out Point</th>
        <th>Transition &amp; Coaching Notes</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
</body>
</html>`;
}
