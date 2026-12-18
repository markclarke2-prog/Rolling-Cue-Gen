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

export interface MixOrderResult {
  entries: OrderedMixEntry[];
  avgTransitionScore: number;
  totalSec: number;
  bpmMin: number;
  bpmMax: number;
  solverUsed?: 'exact_dp' | 'or_opt_2opt' | 'audit';
}

export interface BridgeTrackSuggestion {
  track: TrackRow;
  bpm: number;
  camelotKey: string;
  energyRating: number;
  scoreFromA: number;
  scoreToB: number;
  combinedScore: number;
  directScore: number;
  improvementPts: number;
  keyPath: string;
  summary: string;
}

export interface PlaylistAnalysisResult {
  items: AnalyzedTrackMixItem[];
  updates: Map<number, Uint8Array>;
  beatUpdates: Map<number, { beatData: Uint8Array; bpm?: number }>;
  previews: Map<number, PreviewPlanItem>;
}

function normalizePrimaryArtist(raw?: string): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'unknown' || s === 'unknown artist' || s === 'various artists') return '';
  return s.split(/\s*(?:,|&|feat\.?|ft\.?|vs\.?|x\s+|\/)\s*/i)[0].trim();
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

  // 4. Artist spacing & genre continuity (avoids stacking same-artist tracks back-to-back)
  const avoidSameArtist =
    typeof mixOpts === 'object' &&
    mixOpts !== null &&
    'avoidBackToBackArtist' in mixOpts
      ? Boolean((mixOpts as { avoidBackToBackArtist?: boolean }).avoidBackToBackArtist)
      : true;
  if (avoidSameArtist) {
    const artA = normalizePrimaryArtist(from.track.artist);
    const artB = normalizePrimaryArtist(to.track.artist);
    if (artA && artB && artA === artB) {
      cost += 22;
      totalScore = Math.max(5, totalScore - 6);
      warnings.push('Same artist back-to-back');
    }
  }
  const genA = String(from.track.genre || '').trim().toLowerCase();
  const genB = String(to.track.genre || '').trim().toLowerCase();
  if (genA && genB && genA === genB) {
    cost = Math.max(0, cost - 1.5);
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
  mixOpts: (Partial<PlaylistCreatorSettings> & { avoidBackToBackArtist?: boolean }) | MixCurveStyle = 'warm_peak_cool',
  solverUsed: 'exact_dp' | 'or_opt_2opt' | 'audit' = 'audit'
): MixOrderResult {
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
    solverUsed,
  };
}

/**
 * Solves optimal DJ mixing sequence across `items`:
 * - Exact Held-Karp Bitmask Dynamic Programming for <= 15 tracks (globally optimal!)
 * - Multi-start Nearest Neighbor + Or-Opt (asymmetric block relocation) + 2-Opt for 16+ tracks
 * Supports optional pinned Opener and pinned Closer tracks.
 */
export function buildOptimalMixOrder(
  items: AnalyzedTrackMixItem[],
  mixOpts: (Partial<PlaylistCreatorSettings> & { avoidBackToBackArtist?: boolean }) | MixCurveStyle = 'warm_peak_cool',
  pinnedOpenerId?: number | null,
  pinnedCloserId?: number | null
): MixOrderResult {
  const opts: PlaylistCreatorSettings & { avoidBackToBackArtist?: boolean } =
    typeof mixOpts === 'string'
      ? { ...DEFAULT_PLAYLIST_CREATOR_SETTINGS, curve: mixOpts }
      : { ...DEFAULT_PLAYLIST_CREATOR_SETTINGS, ...mixOpts };

  const n = items.length;
  if (n <= 1) {
    return auditMixOrder([...items], opts, 'exact_dp');
  }

  const openerIdx =
    pinnedOpenerId != null ? items.findIndex((it) => it.track.id === pinnedOpenerId) : -1;
  const rawCloserIdx =
    pinnedCloserId != null ? items.findIndex((it) => it.track.id === pinnedCloserId) : -1;
  const closerIdx = rawCloserIdx >= 0 && rawCloserIdx !== openerIdx ? rawCloserIdx : -1;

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

  // Precompute position-independent base transition cost + position-dependent energy arc penalty
  const basePairCost = new Float64Array(n * n);
  const baseOptsNoArc = { ...opts, curve: 'harmonic_flow' as MixCurveStyle };
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      basePairCost[i * n + j] = scoreMixTransition(items[i], items[j], 0.5, baseOptsNoArc).cost;
    }
  }

  const arcPenaltyAtPos = new Float64Array(n * n);
  if (opts.curve !== 'harmonic_flow') {
    const denom = Math.max(1, n - 1);
    for (let pos = 1; pos < n; pos++) {
      const desiredNorm = targetCurveEnergy(pos / denom, opts.curve);
      for (let j = 0; j < n; j++) {
        const toNorm = (items[j].energyRating - 1) / 9;
        arcPenaltyAtPos[pos * n + j] = Math.abs(toNorm - desiredNorm) * 16;
      }
    }
  }

  // 1. Exact Held-Karp Bitmask DP for n <= 15 (guaranteed global optimum!)
  if (n <= 15) {
    const fullMask = (1 << n) - 1;
    const states = (1 << n) * n;
    const dp = new Float64Array(states);
    dp.fill(Infinity);
    const parent = new Int8Array(states);
    parent.fill(-1);

    // Popcount helper via lookup table
    const popcount = new Uint8Array(1 << n);
    for (let m = 1; m <= fullMask; m++) {
      popcount[m] = popcount[m >> 1] + (m & 1);
    }

    // Seed position 0 (opener)
    for (let i = 0; i < n; i++) {
      if (openerIdx >= 0 && i !== openerIdx) continue;
      if (closerIdx >= 0 && i === closerIdx) continue;
      const mask = 1 << i;
      dp[mask * n + i] = openerIdx >= 0 ? 0 : openerPenalty(items[i]);
    }

    // Group masks by popcount so transitions only visit reachable states in order
    const masksByLen: number[][] = Array.from({ length: n + 1 }, () => []);
    for (let m = 1; m <= fullMask; m++) {
      if (openerIdx >= 0 && !(m & (1 << openerIdx))) continue;
      const len = popcount[m];
      if (closerIdx >= 0 && len < n && (m & (1 << closerIdx))) continue;
      masksByLen[len].push(m);
    }

    for (let len = 1; len < n; len++) {
      const nextPos = len; // 0-indexed position being filled
      const mustEndWithCloser = closerIdx >= 0 && nextPos === n - 1;
      const layer = masksByLen[len];
      for (let li = 0; li < layer.length; li++) {
        const mask = layer[li];
        const maskOff = mask * n;
        for (let u = 0; u < n; u++) {
          const curCost = dp[maskOff + u];
          if (!Number.isFinite(curCost)) continue;
          const pairOff = u * n;
          if (mustEndWithCloser) {
            const v = closerIdx;
            if (mask & (1 << v)) continue;
            const nextMask = mask | (1 << v);
            const cand = curCost + basePairCost[pairOff + v] + arcPenaltyAtPos[nextPos * n + v];
            const dst = nextMask * n + v;
            if (cand < dp[dst]) {
              dp[dst] = cand;
              parent[dst] = u;
            }
          } else {
            for (let v = 0; v < n; v++) {
              if (mask & (1 << v)) continue;
              if (closerIdx >= 0 && v === closerIdx) continue;
              const nextMask = mask | (1 << v);
              const cand = curCost + basePairCost[pairOff + v] + arcPenaltyAtPos[nextPos * n + v];
              const dst = nextMask * n + v;
              if (cand < dp[dst]) {
                dp[dst] = cand;
                parent[dst] = u;
              }
            }
          }
        }
      }
    }

    let bestLast = -1;
    let bestTotal = Infinity;
    const fullOff = fullMask * n;
    for (let u = 0; u < n; u++) {
      if (closerIdx >= 0 && u !== closerIdx) continue;
      const c = dp[fullOff + u];
      if (c < bestTotal) {
        bestTotal = c;
        bestLast = u;
      }
    }

    if (bestLast >= 0) {
      const orderIdx: number[] = new Array(n);
      let curMask = fullMask;
      let curNode = bestLast;
      for (let pos = n - 1; pos >= 0; pos--) {
        orderIdx[pos] = curNode;
        const prev = parent[curMask * n + curNode];
        curMask ^= 1 << curNode;
        curNode = prev;
      }
      const bestOrder = orderIdx.map((idx) => items[idx]);
      return auditMixOrder(bestOrder, opts, 'exact_dp');
    }
  }

  // 2. Scalable Multi-Start Nearest Neighbor + Or-Opt + 2-Opt for 16+ tracks
  const evaluateOrderIdxCost = (ord: number[]): number => {
    let cost = openerIdx >= 0 ? 0 : openerPenalty(items[ord[0]]);
    for (let i = 0; i < n - 1; i++) {
      const u = ord[i];
      const v = ord[i + 1];
      cost += basePairCost[u * n + v] + arcPenaltyAtPos[(i + 1) * n + v];
    }
    return cost;
  };

  const refineOrOptAndTwoOpt = (initial: number[]): number[] => {
    const best = [...initial];
    let bestCost = evaluateOrderIdxCost(best);
    if (n < 4) return best;

    const minMovable = openerIdx >= 0 ? 1 : 0;
    const maxMovable = closerIdx >= 0 ? n - 2 : n - 1;

    let improved = true;
    let passes = 0;
    while (improved && passes < 10) {
      improved = false;
      passes++;

      // Or-Opt: relocate 1-, 2-, and 3-track blocks WITHOUT reversing (preserves asymmetric +2 boosts & ramps)
      for (const segLen of [1, 2, 3]) {
        for (let i = minMovable; i + segLen - 1 <= maxMovable; i++) {
          const seg = best.slice(i, i + segLen);
          const rest = [...best.slice(0, i), ...best.slice(i + segLen)];
          const maxInsert = closerIdx >= 0 ? rest.length - 1 : rest.length;
          for (let ins = minMovable; ins <= maxInsert; ins++) {
            if (ins === i) continue;
            const candidate = [...rest.slice(0, ins), ...seg, ...rest.slice(ins)];
            const candCost = evaluateOrderIdxCost(candidate);
            if (candCost + 1e-4 < bestCost) {
              bestCost = candCost;
              for (let m = 0; m < n; m++) best[m] = candidate[m];
              improved = true;
              break;
            }
          }
          if (improved) break;
        }
        if (improved) break;
      }

      if (improved) continue;

      // 2-Opt fallback for symmetric edge uncrossing
      for (let i = minMovable; i < maxMovable; i++) {
        for (let k = i + 1; k <= maxMovable; k++) {
          const candidate = [
            ...best.slice(0, i),
            ...best.slice(i, k + 1).reverse(),
            ...best.slice(k + 1),
          ];
          const candCost = evaluateOrderIdxCost(candidate);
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

  const candidateStarts: number[] =
    openerIdx >= 0
      ? [openerIdx]
      : Array.from({ length: n }, (_, i) => i)
          .filter((i) => i !== closerIdx)
          .slice(0, Math.min(n, 28));

  let globalBestIdx: number[] = Array.from({ length: n }, (_, i) => i);
  let globalBestCost = Infinity;

  for (const startIdx of candidateStarts) {
    const remaining: number[] = [];
    for (let i = 0; i < n; i++) {
      if (i !== startIdx && i !== closerIdx) remaining.push(i);
    }
    const chain: number[] = [startIdx];

    while (remaining.length > 0) {
      const prev = chain[chain.length - 1];
      const nextPos = chain.length;
      let bestPos = 0;
      let bestStepCost = Infinity;

      for (let j = 0; j < remaining.length; j++) {
        const candIdx = remaining[j];
        const c = basePairCost[prev * n + candIdx] + arcPenaltyAtPos[nextPos * n + candIdx];
        if (c < bestStepCost) {
          bestStepCost = c;
          bestPos = j;
        }
      }
      chain.push(remaining.splice(bestPos, 1)[0]);
    }

    if (closerIdx >= 0) {
      chain.push(closerIdx);
    }

    const refined = refineOrOptAndTwoOpt(chain);
    const cost = evaluateOrderIdxCost(refined);
    if (cost < globalBestCost) {
      globalBestCost = cost;
      globalBestIdx = refined;
    }
  }

  return auditMixOrder(
    globalBestIdx.map((idx) => items[idx]),
    opts,
    'or_opt_2opt'
  );
}

/**
 * Scans the full loaded Engine DJ library for single "Bridge Tracks" that smoothly connect
 * two clashing tracks `from` -> `bridge` -> `to` harmonically and tempo-wise.
 */
export function findBridgeTrackCandidates(
  from: AnalyzedTrackMixItem,
  to: AnalyzedTrackMixItem,
  allLibraryTracks: TrackRow[],
  excludedTrackIds: Set<number>,
  mixOpts: Partial<PlaylistCreatorSettings> | MixCurveStyle = 'warm_peak_cool',
  limit = 6
): BridgeTrackSuggestion[] {
  const directAudit = scoreMixTransition(from, to, 0.5, mixOpts);
  const directScore = directAudit.score;
  const results: BridgeTrackSuggestion[] = [];

  for (const tr of allLibraryTracks) {
    if (excludedTrackIds.has(tr.id)) continue;
    const bpm = Number(tr.bpmAnalyzed || 0);
    if (!(bpm > 40 && bpm < 250)) continue;

    const durSec = tr.length > 1e5 ? tr.length / 1e7 : tr.length || 240;
    const estEnergy = clamp(Math.round((bpm - 95) / 5), 3, 9);
    const candItem: AnalyzedTrackMixItem = {
      track: tr,
      bpm,
      camelotKey: keyName(tr.key),
      energyRating: estEnergy,
      grooveStyle: 'Library Bridge',
      phraseBars: 8,
      mixInSec: 0,
      mixOutSec: durSec * 0.8,
      durationSec: durSec,
      cueCount: 0,
      cuesWillWrite: 0,
      audioAnalyzed: false,
      hasFluidGrid: false,
      mixTip: '',
    };

    const aToBridge = scoreMixTransition(from, candItem, 0.5, mixOpts);
    if (aToBridge.score < 58) continue;
    const bridgeToB = scoreMixTransition(candItem, to, 0.5, mixOpts);
    if (bridgeToB.score < 58) continue;

    const minLeg = Math.min(aToBridge.score, bridgeToB.score);
    const combinedScore = Math.round((aToBridge.score + bridgeToB.score) * 0.5);
    const improvementPts = combinedScore - directScore;
    if (minLeg < Math.min(62, directScore)) continue;

    const keyPath = `${from.camelotKey || '-'} → ${candItem.camelotKey || '-'} → ${to.camelotKey || '-'}`;
    results.push({
      track: tr,
      bpm,
      camelotKey: candItem.camelotKey,
      energyRating: estEnergy,
      scoreFromA: aToBridge.score,
      scoreToB: bridgeToB.score,
      combinedScore,
      directScore,
      improvementPts,
      keyPath,
      summary: `${aToBridge.keyRelation} (${aToBridge.score}) → ${bridgeToB.keyRelation} (${bridgeToB.score})`,
    });
  }

  results.sort((a, b) => {
    const minA = Math.min(a.scoreFromA, a.scoreToB);
    const minB = Math.min(b.scoreFromA, b.scoreToB);
    if (b.combinedScore !== a.combinedScore) return b.combinedScore - a.combinedScore;
    return minB - minA;
  });

  return results.slice(0, limit);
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
      const hasValidExisting = activeBeat.grid.length >= 2 && existingInfo.exactAvgBpm > 20;
      if (!existingInfo.isFluid) {
        const res = analyzeFluidBeatgridFromEnvelope(
          bands.tempoFps,
          bands.tempoEnv,
          activeBeat,
          t.bpmAnalyzed || existingInfo.exactAvgBpm || 128,
          bands.tempoLowEnv
        );
        // Preserve Engine DJ's exact beatgrid unless missing or genuine Fluid drift is confirmed
        if (res.changed && (!hasValidExisting || res.info.isFluid)) {
          activeBeat = res.beatData;
          beatUpdates.set(t.id, {
            beatData: encodeBeatData(res.beatData),
            bpm: res.info.exactAvgBpm || res.info.avgBpm,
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
