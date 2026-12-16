import {
  BeatData,
  CUE_COUNT,
  DecodedOverviewWaveform,
  EngineLibrary,
  QuickCueSlot,
  decodeBeatData,
  decodeOverviewWaveformData,
  decodeQuickCues,
  encodeQuickCues,
} from './engineLib';
import { fluidBeatToSample, inspectBeatgrid } from './djayPro';
import * as energy from './energy';
import { camelotRelation, fmtTime } from './planRunner';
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

export type OverlapBars = 8 | 16 | 32;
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
  vocalClashRisk: ClashRisk;
  bassClashRisk: ClashRisk;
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
    description: 'Tight 8-bar build into Track B drop; cut Track A right on the impact downbeat.',
  },
  breakdown_bridge: {
    label: 'Breakdown Bridge',
    shortLabel: 'Breakdown',
    description: 'Layer Track B intro over Track A stripped-back outro/breakdown to avoid vocal clash.',
  },
};

export const MIX_IN_COLOUR: [number, number, number, number] = [0xff, 0x06, 0xb6, 0xd4]; // Cyan
export const MIX_OUT_COLOUR: [number, number, number, number] = [0xff, 0xf5, 0x9e, 0x0b]; // Amber

const WAVE_BINS = 120;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function fmtSec(sec: number): string {
  return fmtTime(Math.max(0, sec) * 1000);
}

function barSecForBpm(bpm: number): number {
  const safe = bpm > 40 && bpm < 260 ? bpm : 124;
  return (60 / safe) * 4;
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
  const bpm = item.bpm > 0 ? item.bpm : gridInfo.avgBpm || item.track.bpmAnalyzed || 124;
  const barSec = barSecForBpm(bpm);
  const durSec = Math.max(10, item.durationSec || item.track.length || 240);
  const overview = pd?.overviewWaveFormData
    ? decodeOverviewWaveformData(pd.overviewWaveFormData)
    : null;
  const cacheKey = `track_${item.track.id}_${item.track.path}`;
  const bands = energy.bandsForTrack(cacheKey);
  const existingCues = pd?.quickCues ? decodeQuickCues(pd.quickCues).cues : [];

  const totalBars = Math.max(8, Math.round(durSec / barSec));
  const hasUsableGrid = Boolean(beat && beat.grid && beat.grid.length >= 2);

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
    // Estimate bar from grid origin when available
    let rawBar = safeSec / barSec + 1;
    if (hasUsableGrid && beat) {
      const originSec = fluidBeatToSample(beat, 0) / sr;
      rawBar = (safeSec - originSec) / barSec + 1;
    }
    const step = Math.max(1, snapStep);
    const snapped = Math.round((rawBar - 1) / step) * step + 1;
    return clamp(snapped, 1, Math.max(1, totalBars - 1));
  };

  // Pre-calculate peak normalization for BandCurves if present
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
    // Clean deterministic structural envelope fallback when neither audio nor overview waveform exists
    const pos = clamp(sec / durSec, 0, 1);
    const introFade = clamp(pos / 0.14, 0.2, 1);
    const outroFade = clamp((1 - pos) / 0.16, 0.18, 1);
    const env = Math.min(introFade, outroFade) * (0.45 + (item.energyRating / 10) * 0.5);
    const pulse = 0.86 + 0.14 * Math.sin(sec * Math.PI * 2 / Math.max(0.5, barSec / 4));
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
  steps = 24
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

function pickOptimalMixOutBar(
  helper: TrackGridHelper,
  baseSec: number,
  overlapBars: OverlapBars
): { bar: number; label: string; reason: string } {
  const maxBar = Math.max(9, helper.totalBars - overlapBars - 2);
  const minBar = Math.min(maxBar, Math.max(9, Math.round(helper.totalBars * 0.52)));
  const baseBar = clamp(helper.secToNearestBar(baseSec, 8), minBar, maxBar);

  if (!helper.hasRealWaveform) {
    return {
      bar: baseBar,
      label: 'Outro Phrase',
      reason: `Phrase-locked at Bar ${baseBar} (${overlapBars}-bar outro runway before track end)`,
    };
  }

  // Evaluate 8-bar phrase candidates near baseBar & throughout the last 42% of the track
  const bodyAvg = measureWindowBandAvg(
    helper,
    helper.durSec * 0.28,
    helper.durSec * 0.68,
    24
  );
  let bestBar = baseBar;
  let bestScore = -Infinity;
  let bestMidDropPct = 0;

  const startCand = Math.max(minBar, Math.floor((minBar - 1) / 8) * 8 + 1);
  for (let b = startCand; b <= maxBar; b += 8) {
    const startS = helper.barToSec(b);
    const endS = Math.min(helper.durSec, startS + overlapBars * helper.barSec);
    if (endS - startS < Math.min(8, overlapBars) * helper.barSec * 0.75) continue;

    const avg = measureWindowBandAvg(helper, startS, endS, 16);
    // Prefer phrases where vocals/mids drop off while a steady kick/rhythm remains
    const midDrop = Math.max(0, bodyAvg.mid - avg.mid) / Math.max(0.15, bodyAvg.mid);
    const hasPulse = avg.low > 0.14 ? 0.25 : 0;
    const proximityBonus = 1 - Math.min(1, Math.abs(b - baseBar) / 32);
    const lateBonus = (b - minBar) / Math.max(1, maxBar - minBar);
    const score = midDrop * 2.2 + hasPulse + proximityBonus * 0.85 + lateBonus * 0.6 - avg.mid * 0.65;
    if (score > bestScore) {
      bestScore = score;
      bestBar = b;
      bestMidDropPct = Math.round(midDrop * 100);
    }
  }

  const label = bestMidDropPct >= 22 ? 'Clean Outro' : 'Outro Phrase';
  const reason =
    bestMidDropPct >= 18
      ? `Bar ${bestBar} · Mid/vocal energy drops ~${bestMidDropPct}% with clean ${overlapBars}-bar runway`
      : `Bar ${bestBar} · Phrase-aligned outro with ${overlapBars}-bar blend runway`;
  return { bar: bestBar, label, reason };
}

function pickOptimalMixInBar(
  helper: TrackGridHelper,
  baseSec: number,
  overlapBars: OverlapBars
): { bar: number; label: string; reason: string } {
  const maxBar = Math.min(Math.max(1, helper.totalBars - overlapBars - 4), 49);
  const baseBar = clamp(helper.secToNearestBar(baseSec, 8), 1, Math.max(1, maxBar));

  if (!helper.hasRealWaveform) {
    return {
      bar: baseBar,
      label: baseBar <= 1 ? 'Beat 1 Intro' : 'Intro Phrase',
      reason:
        baseBar <= 1
          ? `Bar 1 · Beat-1 phrase start (${overlapBars}-bar intro build)`
          : `Bar ${baseBar} · Phrase-aligned rhythmic intro`,
    };
  }

  let bestBar = baseBar;
  let bestScore = -Infinity;
  let bestLowLevel = 0;

  for (let b = 1; b <= Math.max(1, maxBar); b += 8) {
    if (b > 33) break;
    const startS = helper.barToSec(b);
    const endS = Math.min(helper.durSec, startS + overlapBars * helper.barSec);
    const avg = measureWindowBandAvg(helper, startS, endS, 16);
    // Ideal Mix-In: rhythmic pulse present (low/high), lower vocal/mid clutter, early in track
    const earlyBonus = b === 1 ? 0.55 : b === 9 ? 0.45 : b === 17 ? 0.25 : 0.05;
    const rhythmBonus = avg.low > 0.16 && avg.low < 0.85 ? 0.55 : avg.high > 0.12 ? 0.3 : -0.25;
    const cleanVocalBonus = (1 - avg.mid) * 1.1;
    const proximityBonus = 1 - Math.min(1, Math.abs(b - baseBar) / 24);
    const score = earlyBonus + rhythmBonus + cleanVocalBonus + proximityBonus * 0.7;
    if (score > bestScore) {
      bestScore = score;
      bestBar = b;
      bestLowLevel = avg.low;
    }
  }

  const label = bestBar === 1 ? 'Beat 1 Intro' : 'Rhythmic Intro';
  const reason =
    bestBar === 1
      ? `Bar 1 · Clean intro downbeat${bestLowLevel > 0.2 ? ' with steady kick pulse' : ' (ambient lead-in)'}`
      : `Bar ${bestBar} · Skips ambient lead-in straight to rhythmic phrase`;
  return { bar: bestBar, label, reason };
}

function classifyClashRisk(overlapProduct: number): ClashRisk {
  if (overlapProduct >= 0.42) return 'high';
  if (overlapProduct >= 0.24) return 'medium';
  return 'low';
}

export function buildMixBlueprint(
  lib: EngineLibrary,
  playlistName: string,
  entries: OrderedMixEntry[],
  overrides: Record<string, TransitionOverride> = {}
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
    const keyRel = rawKeyRel ? String(rawKeyRel) : 'Key Jump';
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
    const isKeyClash =
      audit.score < 55 ||
      !rawKeyRel ||
      keyRel.toLowerCase().includes('clash') ||
      keyRel.toLowerCase().includes('jump');
    const isBigBpmJump = absPitchPct > 5.5;
    const energyJump = to.energyRating - from.energyRating;

    // 1. Default overlap length (bars)
    let defaultOverlap: OverlapBars = 16;
    if (isBigBpmJump || isKeyClash) {
      defaultOverlap = 8;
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

    // 2. Compute Mix-Out (Track A) & Mix-In (Track B) with optional bar nudging
    const autoOut = pickOptimalMixOutBar(fromH, from.mixOutSec, overlapBars);
    const autoIn = pickOptimalMixInBar(toH, to.mixInSec, overlapBars);

    const mixOutBar = clamp(
      autoOut.bar + (ov.mixOutBarDelta || 0),
      1,
      Math.max(1, fromH.totalBars - 2)
    );
    const mixInBar = clamp(
      autoIn.bar + (ov.mixInBarDelta || 0),
      1,
      Math.max(1, toH.totalBars - 2)
    );

    const mixOutSec = fromH.barToSec(mixOutBar);
    const mixOutSample = fromH.sampleAtBar(mixOutBar);
    const mixInSec = toH.barToSec(mixInBar);
    const mixInSample = toH.sampleAtBar(mixInBar);

    const overlapSec = Math.min(
      overlapBars * fromH.barSec,
      Math.max(fromH.barSec * 2, fromH.durSec - mixOutSec)
    );

    // 3. Measure simultaneous mid (vocal) and low (bass) energy across the overlap window
    const fromAvg = measureWindowBandAvg(fromH, mixOutSec, mixOutSec + overlapSec, 20);
    const toAvg = measureWindowBandAvg(toH, mixInSec, mixInSec + overlapSec, 20);
    const vocalOverlapScore = Math.sqrt(fromAvg.mid * toAvg.mid);
    const bassOverlapScore = Math.sqrt(fromAvg.low * toAvg.low);

    const vocalClashRisk = classifyClashRisk(vocalOverlapScore);
    const bassClashRisk = classifyClashRisk(bassOverlapScore);

    // 4. Recommend Transition Style (unless overridden)
    let autoStyle: TransitionStyle = 'phrase_blend';
    if (isBigBpmJump || isKeyClash) {
      autoStyle = 'echo_out';
    } else if (energyJump >= 3 && overlapBars <= 8) {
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
        ? Math.max(4, Math.round(overlapBars * 0.75))
        : style === 'drop_swap'
          ? overlapBars
          : Math.max(4, Math.round(overlapBars / 2));
    const bassSwapSecFromA = clamp(
      mixOutSec + bassSwapAtBar * fromH.barSec,
      mixOutSec,
      fromH.durSec
    );

    // 5. Warnings & actionable DJ coaching tip
    const warnings: string[] = [];
    if (vocalClashRisk === 'high') {
      warnings.push('Vocal / mid-band clash risk — dip Track A mids (-4 dB) or nudge Mix-Out later');
    }
    if (bassClashRisk === 'high' && style !== 'echo_out') {
      warnings.push('Heavy dual-bass overlap — bring Track B in with LOW EQ cut until Bass-Swap');
    }
    if (isBigBpmJump && pitch.pct !== null) {
      warnings.push(
        `Large BPM shift (${pitch.pct > 0 ? '+' : ''}${pitch.pct}%) — use Echo-Out or temp-ramp during breakdown`
      );
    }
    if (isKeyClash) {
      warnings.push(
        `Key tension (${from.camelotKey} → ${to.camelotKey}) — keep overlap short (8b) or mix percussion-only`
      );
    }
    if (fromH.durSec - mixOutSec < overlapBars * fromH.barSec * 0.85) {
      warnings.push('Track A ends shortly after Mix-Out — shorten overlap or nudge Mix-Out earlier');
    }
    if (warnings.length > 0) clashCount++;

    let coachingTip = '';
    if (style === 'bass_swap') {
      coachingTip = `Start Deck B at Bar ${mixInBar} (${fmtSec(mixInSec)}) with LOW EQ cut as Deck A hits Bar ${mixOutBar} (${fmtSec(mixOutSec)}). Swap bass cleanly at Bar +${bassSwapAtBar} (${fmtSec(bassSwapSecFromA)}), then fade Deck A out over the final ${overlapBars - bassSwapAtBar} bars.`;
    } else if (style === 'echo_out') {
      coachingTip = `Cue Deck B at Bar ${mixInBar} (${fmtSec(mixInSec)}). On Deck A Bar ${mixOutBar} (${fmtSec(mixOutSec)}), engage 1/2-beat Echo + High-Pass sweep and drop Deck B cleanly on the downbeat after ${bassSwapAtBar} bars.`;
    } else if (style === 'drop_swap') {
      coachingTip = `Align Deck B's ${overlapBars}-bar build from Bar ${mixInBar} (${fmtSec(mixInSec)}) over Deck A Bar ${mixOutBar} (${fmtSec(mixOutSec)}). Keep Deck B lows cut, then hard-cut Deck A right on Bar +${overlapBars} for maximum impact.`;
    } else if (style === 'breakdown_bridge') {
      coachingTip = `Carve Deck A mid/vocal EQ (-6 dB) at Bar ${mixOutBar} (${fmtSec(mixOutSec)}) and tease Deck B's intro from Bar ${mixInBar} (${fmtSec(mixInSec)}) so vocals stay separated across the ${overlapBars}-bar bridge.`;
    } else {
      coachingTip = `Blend smoothly across ${overlapBars} bars from Deck A Bar ${mixOutBar} (${fmtSec(mixOutSec)}) into Deck B Bar ${mixInBar} (${fmtSec(mixInSec)}). Gently trade lows at Bar +${bassSwapAtBar} (${fmtSec(bassSwapSecFromA)}).`;
    }

    // 6. Aligned 3-band waveform strips (4-bar lead-in + overlap + 4-bar tail)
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
        label: ov.mixOutBarDelta ? 'Custom Mix-Out' : autoOut.label,
        reason: ov.mixOutBarDelta
          ? `Adjusted ${ov.mixOutBarDelta > 0 ? '+' : ''}${ov.mixOutBarDelta} bars to Bar ${mixOutBar} (${fmtSec(mixOutSec)})`
          : autoOut.reason,
        existingCueMatch: existingOutMatch,
      },
      mixIn: {
        sec: mixInSec,
        bar: mixInBar,
        beat: (mixInBar - 1) * 4,
        sample: mixInSample,
        label: ov.mixInBarDelta ? 'Custom Mix-In' : autoIn.label,
        reason: ov.mixInBarDelta
          ? `Adjusted ${ov.mixInBarDelta > 0 ? '+' : ''}${ov.mixInBarDelta} bars to Bar ${mixInBar} (${fmtSec(mixInSec)})`
          : autoIn.reason,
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
      vocalClashRisk,
      bassClashRisk,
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
  };
}

export interface MixCueWriteBuildResult {
  updates: Map<number, Uint8Array>;
  tracksUpdated: number;
  cuesPlaced: number;
  skippedFullTracks: number;
}

/**
 * Encodes `Mix In` (cyan) and `Mix Out` (amber) hot cues onto Engine DJ performance pads
 * without destroying existing cues (in `free_slots` mode) or consistently onto Pads 7 & 8.
 */
export function buildMixCueUpdates(
  lib: EngineLibrary,
  plan: MixBlueprintPlan,
  padMode: MixCuePadMode = 'free_slots'
): MixCueWriteBuildResult {
  const perTrackPoints = new Map<
    number,
    { mixInSample?: number; mixInLabel?: string; mixOutSample?: number; mixOutLabel?: string }
  >();

  for (const tr of plan.transitions) {
    const outEntry = perTrackPoints.get(tr.from.track.id) || {};
    outEntry.mixOutSample = tr.mixOut.sample;
    outEntry.mixOutLabel = `Mix Out (${tr.overlapBars}b)`;
    perTrackPoints.set(tr.from.track.id, outEntry);

    const inEntry = perTrackPoints.get(tr.to.track.id) || {};
    inEntry.mixInSample = tr.mixIn.sample;
    inEntry.mixInLabel = `Mix In (${tr.overlapBars}b)`;
    perTrackPoints.set(tr.to.track.id, inEntry);
  }

  const updates = new Map<number, Uint8Array>();
  let tracksUpdated = 0;
  let cuesPlaced = 0;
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
      const targetPad = kind === 'in' ? 6 : 7; // Pad 7 = Mix In, Pad 8 = Mix Out
      if (padMode === 'pads_7_8') {
        cues[targetPad] = { label, pos: sample, colour: new Uint8Array(colour) };
        changed = true;
        cuesPlaced++;
        return;
      }

      // First reuse an existing Mix In / Mix Out cue slot if we already wrote one before
      const matchPrefix = kind === 'in' ? 'mix in' : 'mix out';
      let slotIdx = cues.findIndex(
        (c) => !isEmptySlot(c) && (c.label || '').trim().toLowerCase().startsWith(matchPrefix)
      );
      if (slotIdx < 0) {
        // Otherwise pick the first free pad (preferring later pads 6/7 if free so Pads 1-4 stay clean)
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
  }

  return { updates, tracksUpdated, cuesPlaced, skippedFullTracks };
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
 * timestamps, bar numbers, BPM pitch %, Camelot keys, overlap bars, and coaching notes.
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
        ? `<strong>${fmtSec(outgoing.mixOut.sec)}</strong><div class="sub">Bar ${outgoing.mixOut.bar} · ${escapeHtml(outgoing.mixOut.label)}</div>`
        : `<span class="muted">Closer (End)</span>`;
      const transitionCell = outgoing
        ? `<div><strong>${escapeHtml(outgoing.styleLabel)}</strong> · ${outgoing.overlapBars}b</div>
           <div class="sub">Swap @ +${outgoing.bassSwapAtBar}b (${fmtSec(outgoing.bassSwapSecFromA)})${outgoing.bpmPitchPct !== null ? ` · Pitch ${outgoing.bpmPitchPct > 0 ? '+' : ''}${outgoing.bpmPitchPct}%` : ''} · ${escapeHtml(outgoing.camelotRelation)}</div>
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
