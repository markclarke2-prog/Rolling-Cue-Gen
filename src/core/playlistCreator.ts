/**
 * Playlist Creator Engine:
 * Analyses selected tracks using active AppSettings (BPM, Camelot Key, Audio Energy,
 * Fluid Beatgrid, TrackSense Song Structure, and Hot Cues) and solves an optimal
 * DJ mixing order using harmonic compatibility, tempo tolerance (including 0.5x/2x),
 * and set-arc energy progression with 2-opt tour optimization.
 */

import * as autocue from './autocue';
import * as energy from './energy';
import {
  BeatData,
  EngineLibrary,
  TrackRow,
  decodeBeatData,
  decodeQuickCues,
  encodeBeatData,
  encodeQuickCues,
} from './engineLib';
import {
  analyzeFluidBeatgridFromEnvelope,
  analyzeTrackSense,
  detectSongStructureSpans,
  fluidBeatToSample,
  inspectBeatgrid,
} from './djayPro';
import {
  AudioSourceMap,
  PreviewPlanItem,
  camelotRelation,
  existingCueCount,
  fmtTime,
  keyName,
  trackEnergyRating,
} from './planRunner';
import {
  AppSettings,
  DEFAULT_PLAYLIST_CREATOR_SETTINGS,
  PlaylistCreatorSettings,
} from './settingsStore';
import { styleCues } from './styleLearner';

export type MixCurveStyle = PlaylistCreatorSettings['curve'];
export type HarmonicRuleStyle = PlaylistCreatorSettings['harmonicRule'];

export const MIX_CURVE_OPTIONS: {
  id: MixCurveStyle;
  label: string;
  description: string;
}[] = [
  {
    id: 'warm_peak_cool',
    label: 'Warm-Up → Peak → Cool-Down',
    description: 'Classic DJ set arc building to a ~72% peak then landing smoothly.',
  },
  {
    id: 'ramp_up',
    label: 'Energy Ramp (Warm-Up → Peak)',
    description: 'Steadily lifts BPM & energy from opener to final peak track.',
  },
  {
    id: 'harmonic_flow',
    label: 'Smooth Harmonic Flow',
    description: 'Minimizes BPM shifts & Camelot key jumps above all else.',
  },
  {
    id: 'peak_first',
    label: 'Peak Opener → Dynamic Waves',
    description: 'Starts with high-impact energy and cycles tension cleanly.',
  },
];

export const HARMONIC_RULE_OPTIONS: {
  id: HarmonicRuleStyle;
  label: string;
  description: string;
}[] = [
  {
    id: 'strict',
    label: 'Strict Compatible (Exact / ±1 / A↔B)',
    description: 'Rekordbox Traffic-Light strict harmonic compatibility.',
  },
  {
    id: 'energy_boost',
    label: 'Compatible + Energy Boost (+2 / +7)',
    description: 'Mixed In Key style harmonic locks plus +2/+7 energy lifts.',
  },
  {
    id: 'flexible',
    label: 'Flexible (Mood Shifts Allowed)',
    description: 'Prioritizes BPM & energy flow when keys span wider circles.',
  },
];

export interface AnalyzedTrackMixItem {
  track: TrackRow;
  bpm: number;
  camelotKey: string;
  energyRating: number; // 1..10
  grooveStyle: string;
  phraseBars: number;
  mixInSec: number;
  mixOutSec: number;
  durationSec: number;
  cueCount: number;
  cuesWillWrite: number;
  audioAnalyzed: boolean;
  hasFluidGrid: boolean;
  mixTip: string;
}

export interface TransitionAudit {
  score: number; // 0..100
  cost: number; // lower = better
  keyRelation: string;
  bpmDeltaPct: number | null;
  bpmMultiplier: 0.5 | 1 | 2;
  energyDelta: number;
  warnings: string[];
  summary: string;
}

export interface OrderedMixEntry {
  item: AnalyzedTrackMixItem;
  position: number;
  transitionToNext: TransitionAudit | null;
}

export interface PlaylistAnalysisResult {
  items: AnalyzedTrackMixItem[];
  updates: Map<number, Uint8Array>;
  beatUpdates: Map<number, { beatData: Uint8Array; bpm?: number }>;
  previews: Map<number, PreviewPlanItem>;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function trackDurationSec(track: TrackRow, beat?: BeatData | null): number {
  if (beat && beat.length > 0 && beat.sample_rate > 0) {
    return beat.length / beat.sample_rate;
  }
  if (track.length > 1e5) return track.length / 1e7;
  return track.length || 240;
}

/**
 * Computes Camelot wheel transition quality & cost between two tracks.
 */
function scoreCamelotTransition(
  keyA: number | null | undefined,
  keyB: number | null | undefined,
  harmonicRule: HarmonicRuleStyle = 'energy_boost'
): { label: string; scorePts: number; penalty: number; clash: boolean } {
  const rel = camelotRelation(keyA, keyB);
  if (rel === 'exact') return { label: 'Exact Key', scorePts: 42, penalty: 0, clash: false };
  if (rel === 'harmonic') return { label: 'Harmonic ±1', scorePts: 36, penalty: 5, clash: false };
  if (rel === 'relative') return { label: 'Relative A/B', scorePts: 28, penalty: 12, clash: false };

  if (
    keyA === null ||
    keyA === undefined ||
    keyB === null ||
    keyB === undefined ||
    Number.isNaN(Number(keyA)) ||
    Number.isNaN(Number(keyB))
  ) {
    return { label: 'Unkeyed', scorePts: 14, penalty: 20, clash: false };
  }

  const a = Math.trunc(Number(keyA));
  const b = Math.trunc(Number(keyB));
  if (a < 0 || a >= 24 || b < 0 || b >= 24) {
    return { label: 'Unkeyed', scorePts: 14, penalty: 20, clash: false };
  }

  const numA = Math.floor(a / 2) + 1;
  const letA = a % 2;
  const numB = Math.floor(b / 2) + 1;
  const letB = b % 2;

  const forward = (numB - numA + 12) % 12;
  const circleDist = Math.min(forward, 12 - forward);

  if (letA === letB && forward === 2) {
    return harmonicRule === 'strict'
      ? { label: 'Energy +2 (Strict skip)', scorePts: 14, penalty: 38, clash: true }
      : { label: 'Energy +2', scorePts: 26, penalty: 14, clash: false };
  }
  if (letA === letB && forward === 7) {
    return harmonicRule === 'strict'
      ? { label: 'Energy +7 (Strict skip)', scorePts: 10, penalty: 44, clash: true }
      : { label: 'Energy +7', scorePts: 22, penalty: 18, clash: false };
  }
  if (letA !== letB && circleDist === 3) {
    return harmonicRule === 'flexible'
      ? { label: 'Mood Shift', scorePts: 18, penalty: 20, clash: false }
      : { label: 'Mood Shift', scorePts: 14, penalty: 28, clash: harmonicRule === 'strict' };
  }

  const strictMult = harmonicRule === 'strict' ? 1.8 : harmonicRule === 'flexible' ? 0.65 : 1.1;
  return {
    label: circleDist >= 4 ? 'Key Clash' : 'Key Jump',
    scorePts: harmonicRule === 'flexible' ? 8 : 2,
    penalty: Math.round((32 + circleDist * 5) * strictMult),
    clash: true,
  };
}

/**
 * Computes normalized target energy curve [0..1] for set position t in [0..1].
 */
function targetCurveEnergy(t: number, curve: MixCurveStyle): number {
  switch (curve) {
    case 'warm_peak_cool':
      if (t <= 0.72) {
        return 0.25 + (t / 0.72) * 0.7;
      }
      return 0.95 - ((t - 0.72) / 0.28) * 0.5;
    case 'ramp_up':
      return 0.2 + t * 0.8;
    case 'peak_first':
      return 0.85 - Math.sin(t * Math.PI) * 0.35;
    case 'harmonic_flow':
    default:
      return 0.55;
  }
}

/**
 * Evaluates transition compatibility & optimization cost from `from` -> `to`.
 */
export function scoreMixTransition(
  from: AnalyzedTrackMixItem,
  to: AnalyzedTrackMixItem,
  stepRatio = 0.5,
  mixOpts: Partial<PlaylistCreatorSettings> | MixCurveStyle = 'warm_peak_cool'
): TransitionAudit {
  const opts: PlaylistCreatorSettings =
    typeof mixOpts === 'string'
      ? { ...DEFAULT_PLAYLIST_CREATOR_SETTINGS, curve: mixOpts }
      : { ...DEFAULT_PLAYLIST_CREATOR_SETTINGS, ...mixOpts };

  let totalScore = 0;
  let cost = 0;
  const parts: string[] = [];
  const warnings: string[] = [];

  // 1. Harmonic Camelot fit (up to 42 pts)
  const keyEval = scoreCamelotTransition(from.track.key, to.track.key, opts.harmonicRule);
  totalScore += keyEval.scorePts;
  cost += keyEval.penalty;
  parts.push(keyEval.label);
  if (keyEval.clash) warnings.push(keyEval.label);

  // 2. BPM compatibility within configured Max BPM Jump % (up to 38 pts)
  let bestPct: number | null = null;
  let bestMult: 0.5 | 1 | 2 = 1;
  if (from.bpm > 0 && to.bpm > 0) {
    const mults: (0.5 | 1 | 2)[] = opts.allowHalfDoubleTime ? [1, 0.5, 2] : [1];
    for (const m of mults) {
      const pct = ((to.bpm * m - from.bpm) / from.bpm) * 100;
      const effectiveCost = Math.abs(pct) + (m === 1 ? 0 : 2.2);
      const prevCost =
        bestPct === null ? Infinity : Math.abs(bestPct) + (bestMult === 1 ? 0 : 2.2);
      if (effectiveCost < prevCost) {
        bestPct = pct;
        bestMult = m;
      }
    }

    const absPct = Math.abs(bestPct ?? 0);
    const maxBpmPct = clamp(opts.maxBpmJumpPct || 5, 1.5, 20);
    if (absPct <= Math.min(2.0, maxBpmPct * 0.5)) {
      totalScore += 38;
      cost += absPct * 1.5;
    } else if (absPct <= maxBpmPct) {
      totalScore += 28;
      cost += 4 + absPct * 2.5;
    } else if (absPct <= maxBpmPct * 1.6) {
      totalScore += 14;
      cost += 22 + (absPct - maxBpmPct) * 6;
      warnings.push(`>${maxBpmPct}% BPM jump`);
    } else {
      totalScore += Math.max(0, 6 - (absPct - maxBpmPct * 1.6));
      cost += 55 + (absPct - maxBpmPct) * 8;
      warnings.push(`Large BPM jump (${absPct.toFixed(1)}%)`);
    }

    const sign = (bestPct ?? 0) >= 0 ? '+' : '';
    const multTag = bestMult !== 1 ? ` ${bestMult}x` : '';
    parts.push(`${sign}${(bestPct ?? 0).toFixed(1)}% BPM${multTag}`);
  } else {
    totalScore += 18;
    cost += 12;
  }

  // 3. Energy smoothness & arc adherence within Max Energy Step (up to 20 pts)
  const energyDelta = to.energyRating - from.energyRating;
  const absEnergyJump = Math.abs(energyDelta);
  const maxStep = clamp(opts.maxEnergyStep || 2, 1, 9);
  if (absEnergyJump <= 1) {
    totalScore += 16;
  } else if (absEnergyJump <= maxStep) {
    totalScore += 12;
    cost += 3;
  } else {
    totalScore += Math.max(2, 10 - absEnergyJump * 2);
    cost += 14 + (absEnergyJump - maxStep) * 10;
    warnings.push(`Energy Δ${energyDelta >= 0 ? '+' : ''}${energyDelta}`);
  }

  if (opts.curve !== 'harmonic_flow') {
    const desiredNorm = targetCurveEnergy(clamp(stepRatio, 0, 1), opts.curve);
    const toNorm = (to.energyRating - 1) / 9;
    const arcErr = Math.abs(toNorm - desiredNorm);
    totalScore += Math.round((1 - Math.min(1, arcErr)) * 4);
    cost += arcErr * 16;
  } else {
    totalScore += 4;
  }

  parts.push(`Out ${fmtTime(from.mixOutSec * 1000)} → In ${fmtTime(to.mixInSec * 1000)}`);

  return {
    score: clamp(Math.round(totalScore), 5, 100),
    cost,
    keyRelation: keyEval.label,
    bpmDeltaPct: bestPct,
    bpmMultiplier: bestMult,
    energyDelta,
    warnings,
    summary: parts.join(' · '),
  };
}

/**
 * Evaluates transition metrics along an already-ordered array of analyzed items.
 */
export function auditMixOrder(
  orderedItems: AnalyzedTrackMixItem[],
  mixOpts: Partial<PlaylistCreatorSettings> | MixCurveStyle = 'warm_peak_cool'
): {
  entries: OrderedMixEntry[];
  avgTransitionScore: number;
  totalSec: number;
  bpmMin: number;
  bpmMax: number;
} {
  const n = orderedItems.length;
  let scoreSum = 0;
  let transCount = 0;
  let totalSec = 0;
  let bpmMin = Infinity;
  let bpmMax = 0;

  const entries: OrderedMixEntry[] = orderedItems.map((item, idx) => {
    totalSec += item.durationSec || 0;
    if (item.bpm > 0) {
      if (item.bpm < bpmMin) bpmMin = item.bpm;
      if (item.bpm > bpmMax) bpmMax = item.bpm;
    }
    const next = idx + 1 < n ? orderedItems[idx + 1] : null;
    const stepRatio = n > 1 ? (idx + 1) / (n - 1) : 0.5;
    const transitionToNext = next ? scoreMixTransition(item, next, stepRatio, mixOpts) : null;
    if (transitionToNext) {
      scoreSum += transitionToNext.score;
      transCount++;
    }
    return {
      item,
      position: idx + 1,
      transitionToNext,
    };
  });

  return {
    entries,
    avgTransitionScore: transCount > 0 ? Math.round(scoreSum / transCount) : 100,
    totalSec,
    bpmMin: bpmMin === Infinity ? 0 : bpmMin,
    bpmMax,
  };
}

/**
 * Solves optimal DJ mixing sequence across `items` using multi-start Nearest Neighbor
 * guided by PlaylistCreatorSettings + 2-opt segment reversal refinement.
 */
export function buildOptimalMixOrder(
  items: AnalyzedTrackMixItem[],
  mixOpts: Partial<PlaylistCreatorSettings> | MixCurveStyle = 'warm_peak_cool',
  pinnedOpenerId?: number | null
): {
  entries: OrderedMixEntry[];
  avgTransitionScore: number;
  totalSec: number;
  bpmMin: number;
  bpmMax: number;
} {
  const opts: PlaylistCreatorSettings =
    typeof mixOpts === 'string'
      ? { ...DEFAULT_PLAYLIST_CREATOR_SETTINGS, curve: mixOpts }
      : { ...DEFAULT_PLAYLIST_CREATOR_SETTINGS, ...mixOpts };

  if (items.length <= 1) {
    return auditMixOrder([...items], opts);
  }

  const minE = Math.min(...items.map((x) => x.energyRating));
  const maxE = Math.max(...items.map((x) => x.energyRating));
  const eSpan = Math.max(1, maxE - minE);

  const openerPenalty = (item: AnalyzedTrackMixItem): number => {
    const normE = (item.energyRating - minE) / eSpan;
    if (opts.curve === 'warm_peak_cool' || opts.curve === 'ramp_up') {
      return normE * 18 + (item.bpm || 124) * 0.05;
    }
    if (opts.curve === 'peak_first') {
      return (1 - normE) * 18;
    }
    return 0;
  };

  const evaluateTourCost = (order: AnalyzedTrackMixItem[]): number => {
    let cost = pinnedOpenerId ? 0 : openerPenalty(order[0]);
    const denom = Math.max(1, order.length - 1);
    for (let i = 0; i < order.length - 1; i++) {
      cost += scoreMixTransition(order[i], order[i + 1], (i + 1) / denom, opts).cost;
    }
    return cost;
  };

  const refineTwoOpt = (initial: AnalyzedTrackMixItem[]): AnalyzedTrackMixItem[] => {
    const best = [...initial];
    let bestCost = evaluateTourCost(best);
    const n = best.length;
    if (n < 4) return best;

    let improved = true;
    let passes = 0;
    while (improved && passes < 8) {
      improved = false;
      passes++;
      const startAt = pinnedOpenerId ? 1 : 0;
      for (let i = startAt; i < n - 2; i++) {
        for (let k = i + 1; k < n - 1; k++) {
          const candidate = [
            ...best.slice(0, i),
            ...best.slice(i, k + 1).reverse(),
            ...best.slice(k + 1),
          ];
          const candCost = evaluateTourCost(candidate);
          if (candCost + 1e-4 < bestCost) {
            bestCost = candCost;
            for (let m = 0; m < n; m++) best[m] = candidate[m];
            improved = true;
          }
        }
      }
    }
    return best;
  };

  const candidateStarts =
    pinnedOpenerId && items.some((it) => it.track.id === pinnedOpenerId)
      ? [items.find((it) => it.track.id === pinnedOpenerId)!]
      : items.slice(0, Math.min(items.length, 32));

  let globalBest: AnalyzedTrackMixItem[] = [...items];
  let globalBestCost = Infinity;

  for (const startItem of candidateStarts) {
    const remaining = items.filter((it) => it.track.id !== startItem.track.id);
    const chain: AnalyzedTrackMixItem[] = [startItem];

    while (remaining.length > 0) {
      const prev = chain[chain.length - 1];
      const stepRatio = chain.length / Math.max(1, items.length - 1);
      let bestIdx = 0;
      let bestStepCost = Infinity;

      for (let j = 0; j < remaining.length; j++) {
        const c = scoreMixTransition(prev, remaining[j], stepRatio, opts).cost;
        if (c < bestStepCost) {
          bestStepCost = c;
          bestIdx = j;
        }
      }
      chain.push(remaining.splice(bestIdx, 1)[0]);
    }

    const refined = refineTwoOpt(chain);
    const cost = evaluateTourCost(refined);
    if (cost < globalBestCost) {
      globalBestCost = cost;
      globalBest = refined;
    }
  }

  return auditMixOrder(globalBest, opts);
}

/**
 * Analyses every selected track using active `AppSettings` (audio curve, Fluid Beatgrid,
 * TrackSense structure, and hot cue generation) to build mix-ready track profiles.
 */
export async function analyzeTracksForMixPlaylist(
  lib: EngineLibrary,
  tracks: TrackRow[],
  cfg: AppSettings,
  audioSources: AudioSourceMap,
  progress?: (done: number, total: number, detail: string) => void,
  shouldStop?: () => boolean
): Promise<PlaylistAnalysisResult> {
  const items: AnalyzedTrackMixItem[] = [];
  const updates = new Map<number, Uint8Array>();
  const beatUpdates = new Map<number, { beatData: Uint8Array; bpm?: number }>();
  const previews = new Map<number, PreviewPlanItem>();

  const mode = cfg.mode || 'arrangement';
  const phraseBars = Math.max(1, Number(cfg.phrase_bars || 8));
  const overwrite = Boolean(cfg.overwrite);
  const mikOpts: autocue.GenOpts = {
    ...(cfg.mik || {}),
    preset: mode,
    cue_prefix: cfg.cue_prefix,
    cue_labels: cfg.cue_labels,
    cue_colours: cfg.cue_colours,
  };

  const total = tracks.length;
  for (let idx = 0; idx < total; idx++) {
    if (shouldStop && shouldStop()) break;
    const t = tracks[idx];
    const title = t.title || t.filename || `Track ${t.id}`;
    if (progress) progress(idx, total, title);

    const pd = lib.performanceData(t.id);
    const beat = pd?.beatData ? decodeBeatData(pd.beatData) : null;
    const sr = (beat?.sample_rate || t.sample_rate || 44100.0);
    const durSec = trackDurationSec(t, beat);

    // 1. Decode audio energy/bands when read_audio is enabled
    let samples: [number, number][] | null = null;
    let bands: energy.BandCurves | undefined;
    const cacheKey = `track_${t.id}_${t.path}`;
    const src = cfg.read_audio
      ? audioSources.resolveAudioForTrack
        ? await audioSources.resolveAudioForTrack(t)
        : audioSources.getAudioForTrack(t)
      : null;

    if (cfg.read_audio && src) {
      try {
        let curve: [number, number][] | null = null;
        if (src.buffer) {
          curve = await energy.curveFromAudioBuffer(cacheKey, src.buffer);
        } else if (src.blob) {
          curve = await energy.readBandsFromBlob(cacheKey, src.blob);
        }
        if (curve && curve.length) {
          samples = curve.map(([sec, lvl]) => [sec * sr, lvl]);
          bands = energy.bandsForTrack(cacheKey);
        }
      } catch {
        samples = null;
      }
    }

    // 2. Fluid Beatgrid analysis if enabled in settings (respecting Engine DJ Beatgrid Lock)
    let activeBeat: BeatData | null = beat;
    const gridLocked = Boolean(cfg.respect_beatgrid_lock !== false && t.isBeatGridLocked);
    if (!gridLocked && activeBeat && cfg.fluid_beatgrid && bands?.tempoEnv && bands.tempoFps) {
      const existingInfo = inspectBeatgrid(activeBeat);
      if (!existingInfo.isFluid) {
        const res = analyzeFluidBeatgridFromEnvelope(
          bands.tempoFps,
          bands.tempoEnv,
          activeBeat,
          t.bpmAnalyzed || existingInfo.avgBpm || 128,
          bands.tempoLowEnv
        );
        if (res.changed) {
          activeBeat = res.beatData;
          beatUpdates.set(t.id, {
            beatData: encodeBeatData(res.beatData),
            bpm: res.info.avgBpm,
          });
        }
      }
    }

    const existingN = existingCueCount(pd);
    let cueCount = existingN;
    let cuesWillWrite = 0;

    // 3. Cue generation respecting overwrite & settings mode
    if (activeBeat && (overwrite || existingN === 0)) {
      const useLearnedStyle = Boolean(
        cfg.use_style && cfg.learned_style?.pads && cfg.learned_style.pads.length
      );
      const cues = useLearnedStyle
        ? styleCues(
            activeBeat,
            cfg.learned_style!,
            phraseBars,
            mikOpts.snap === 'beat' ? 'beat' : 'bar'
          )
        : autocue.generateCues(
            activeBeat,
            mode,
            phraseBars,
            8,
            0,
            1,
            samples,
            mikOpts,
            bands
          );
      const activeCues = cues.filter(
        (c) => c.pos !== undefined && c.pos !== null && c.pos >= 0 && !Number.isNaN(c.pos)
      );
      if (activeCues.length > 0 && pd) {
        const { main: oldMain, overridden } = decodeQuickCues(pd.quickCues);
        let mc = autocue.mainCueFrom(
          activeBeat,
          activeCues,
          (mikOpts.main_cue as 'first' | 'start') || 'first'
        );
        if (mc < 0) mc = oldMain;
        updates.set(t.id, encodeQuickCues(cues, mc, overridden));
        cuesWillWrite = activeCues.length;
        cueCount = activeCues.length;
        previews.set(t.id, {
          bars: activeCues.map((c) => autocue.barNumberForPos(activeBeat!, c.pos)),
          title,
          artist: t.artist || '',
          length: durSec,
          cover: samples?.length ? 1 : 0,
          audio: samples?.length ? 'Audio analysed' : 'Beat grid',
          cues: activeCues.map((c) => [
            c.label || '',
            c.pos / sr,
            c.colour && c.colour.length === 4
              ? [c.colour[0], c.colour[1], c.colour[2], c.colour[3]]
              : [0xff, 0xea, 0xc5, 0x32],
            c.energy || 0,
          ]),
        });
      }
    }

    // 4. TrackSense & Mix-In / Mix-Out extraction
    const sense = analyzeTrackSense(t, activeBeat, bands);
    const gridInfo = inspectBeatgrid(activeBeat);
    const effectiveBpm =
      (gridInfo.avgBpm > 0 ? gridInfo.avgBpm : t.bpmAnalyzed) || 124;
    const barSec = (60 / Math.max(40, effectiveBpm)) * 4;

    const structure = detectSongStructureSpans(activeBeat, bands, durSec);
    const audioEnergy = trackEnergyRating(bands);
    const resolvedEnergy =
      audioEnergy ?? sense?.energyRating ?? clamp(Math.round((effectiveBpm - 95) / 5), 3, 9);

    const rawMixInSec = sense
      ? activeBeat && activeBeat.grid.length >= 2
        ? fluidBeatToSample(activeBeat, Math.max(0, (sense.mixInBar - 1) * 4)) / sr
        : (sense.mixInBar - 1) * barSec
      : structure.spans[0]?.startSec ?? 0;
    const rawMixOutSec = sense
      ? activeBeat && activeBeat.grid.length >= 2
        ? fluidBeatToSample(activeBeat, Math.max(0, (sense.mixOutBar - 1) * 4)) / sr
        : (sense.mixOutBar - 1) * barSec
      : durSec * 0.8;

    const mixInSec = clamp(rawMixInSec, 0, Math.max(0, durSec - barSec * 2));
    const maxMixOut = Math.max(0, durSec - barSec * 4);
    const minMixOut = Math.min(durSec * 0.55, maxMixOut);
    const mixOutSec = sense
      ? clamp(rawMixOutSec, minMixOut, maxMixOut)
      : clamp(rawMixOutSec, 0, Math.max(0, durSec));

    items.push({
      track: t,
      bpm: effectiveBpm,
      camelotKey: keyName(t.key),
      energyRating: clamp(resolvedEnergy, 1, 10),
      grooveStyle: sense?.grooveStyle || 'Club Flow',
      phraseBars: sense?.phraseLengthBars || phraseBars,
      mixInSec,
      mixOutSec,
      durationSec: durSec,
      cueCount,
      cuesWillWrite,
      audioAnalyzed: Boolean(samples && samples.length > 0),
      hasFluidGrid: gridInfo.isFluid,
      mixTip: sense?.mixTip || 'Mix on 8-bar intro/outro anchors',
    });

    if (progress) progress(idx + 1, total, title);
    await new Promise((r) => setTimeout(r, 0));
  }

  return { items, updates, beatUpdates, previews };
}
