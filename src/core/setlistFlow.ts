/**
 * Setlist Energy & Harmonic Flow Planner:
 * - Estimates track energy (1..10) from cached audio bands, Engine DJ overview waveform, or BPM/rating fallback
 * - Evaluates adjacent transitions (BPM delta %, Camelot compatibility, energy cliffs)
 * - Auto-orders a tracklist into Warm-Up -> Peak -> Cool-Down, Ramp-Up, or Harmonic Chain flow
 * - Suggests harmonic/BPM "Bridge Tracks" from the rest of the library to smooth harsh transitions
 */

import * as energy from './energy';
import {
  EngineLibrary,
  TrackRow,
  decodeOverviewWaveformData,
} from './engineLib';
import {
  CamelotMatchKind,
  camelotRelation,
  keyName,
  trackEnergyRating,
} from './planRunner';

export type FlowOrderStyle = 'warm_peak_cool' | 'ramp_up' | 'harmonic_chain';
export type TransitionSeverity = 'smooth' | 'caution' | 'clash';

export interface FlowTrackNode {
  index: number;
  track: TrackRow;
  bpm: number;
  keyIndex: number | null;
  keyLabel: string;
  energy: number; // 1..10
  energySource: 'audio' | 'overview' | 'estimated';
}

export interface FlowTransition {
  fromIdx: number;
  toIdx: number;
  bpmDeltaPct: number; // signed % change from A -> B (adjusted for half/double time)
  rawBpmDiff: number;
  halfDoubleMatch: boolean;
  keyRelation: CamelotMatchKind | 'unknown' | 'clash';
  energyDelta: number; // B - A
  severity: TransitionSeverity;
  issues: string[];
  score: number; // 0..100
}

export interface SetlistFlowReport {
  nodes: FlowTrackNode[];
  transitions: FlowTransition[];
  overallScore: number; // 0..100
  smoothCount: number;
  cautionCount: number;
  clashCount: number;
  totalDurationSec: number;
  avgBpm: number;
  minBpm: number;
  maxBpm: number;
  avgEnergy: number;
}

export interface BridgeTrackSuggestion {
  track: TrackRow;
  bpm: number;
  keyLabel: string;
  energy: number;
  score: number; // 0..100
  relFromA: CamelotMatchKind | 'unknown' | 'clash';
  relToB: CamelotMatchKind | 'unknown' | 'clash';
  bpmPctFromA: number;
  bpmPctToB: number;
  reason: string;
}

export function effectiveBpmDeltaPct(
  bpmA: number,
  bpmB: number
): { pct: number; halfDouble: boolean } {
  if (!bpmA || !bpmB || bpmA <= 0 || bpmB <= 0) {
    return { pct: 0, halfDouble: false };
  }
  const direct = ((bpmB - bpmA) / bpmA) * 100;
  const doubleB = ((bpmB * 2 - bpmA) / bpmA) * 100;
  const halfB = ((bpmB * 0.5 - bpmA) / bpmA) * 100;

  let best = direct;
  let halfDouble = false;
  if (Math.abs(doubleB) + 1.5 < Math.abs(best) && Math.abs(doubleB) <= 8) {
    best = doubleB;
    halfDouble = true;
  }
  if (Math.abs(halfB) + 1.5 < Math.abs(best) && Math.abs(halfB) <= 8) {
    best = halfB;
    halfDouble = true;
  }
  return { pct: best, halfDouble };
}

export function estimateTrackEnergy(
  lib: EngineLibrary | null,
  track: TrackRow
): { energy: number; source: 'audio' | 'overview' | 'estimated' } {
  const key = track.full_path || track.path || `track:${track.id}`;
  const cached = energy.bandsForTrack(key);
  if (cached) {
    const r = trackEnergyRating(cached);
    if (r !== null) {
      return { energy: r, source: 'audio' };
    }
  }

  if (lib) {
    try {
      const pd = lib.performanceData(track.id);
      if (pd?.overviewWaveFormData) {
        const decoded = decodeOverviewWaveformData(pd.overviewWaveFormData);
        const bands = energy.bandsFromOverviewWaveform(
          decoded,
          track.sample_rate || 44100,
          track.length || 0
        );
        const r = trackEnergyRating(bands);
        if (r !== null) {
          return { energy: r, source: 'overview' };
        }
      }
    } catch {
      // fall back to heuristic
    }
  }

  const bpm = Number(track.bpmAnalyzed || 0);
  const genre = String(track.genre || '').toLowerCase();
  let est = 5.5;
  if (bpm > 0) {
    if (bpm >= 160) est = 8.5;
    else if (bpm >= 140) est = 8.0;
    else if (bpm >= 126) est = 7.2;
    else if (bpm >= 118) est = 6.2;
    else if (bpm >= 100) est = 5.0;
    else est = 4.2;
  }
  if (/ambient|chill|lounge|downtempo|acoustic|ballad/.test(genre)) est -= 2.2;
  else if (/deep house|melodic|soul|r&b|lo-?fi/.test(genre)) est -= 0.8;
  else if (/hard|techno|psy|dubstep|drum\s*&?\s*bass|dnb|jungle|trance|rave/.test(genre)) est += 1.0;

  if ((track.rating || 0) >= 5) est += 0.4;
  return {
    energy: Math.max(1, Math.min(10, Math.round(est))),
    source: 'estimated',
  };
}

export function evaluateTransition(
  nodeA: FlowTrackNode,
  nodeB: FlowTrackNode
): FlowTransition {
  const { pct, halfDouble } = effectiveBpmDeltaPct(nodeA.bpm, nodeB.bpm);
  const absPct = Math.abs(pct);
  const rawBpmDiff = nodeB.bpm - nodeA.bpm;
  const energyDelta = nodeB.energy - nodeA.energy;

  let keyRelation: FlowTransition['keyRelation'] = 'unknown';
  if (nodeA.keyLabel && nodeB.keyLabel) {
    const rel = camelotRelation(nodeA.keyIndex, nodeB.keyIndex);
    keyRelation = rel ?? 'clash';
  }

  const issues: string[] = [];
  let score = 100;

  if (nodeA.bpm > 0 && nodeB.bpm > 0) {
    if (absPct > 8.5) {
      issues.push(`Large tempo jump (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`);
      score -= 42;
    } else if (absPct > 6.0) {
      issues.push(`Tempo jump (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`);
      score -= 22;
    } else if (absPct > 3.5) {
      score -= 8;
    }
    if (halfDouble) {
      issues.push('Half/Double-time bridge');
      score -= 4;
    }
  } else {
    score -= 5;
  }

  if (keyRelation === 'clash') {
    issues.push(`Key clash (${nodeA.keyLabel} → ${nodeB.keyLabel})`);
    score -= 34;
  } else if (keyRelation === 'unknown') {
    score -= 6;
  }

  if (Math.abs(energyDelta) >= 4) {
    issues.push(
      energyDelta > 0
        ? `Steep energy spike (+${energyDelta})`
        : `Abrupt energy drop (${energyDelta})`
    );
    score -= 20;
  } else if (Math.abs(energyDelta) === 3) {
    score -= 7;
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  let severity: TransitionSeverity = 'smooth';
  if (
    score < 58 ||
    (keyRelation === 'clash' && absPct > 6) ||
    absPct > 8.5
  ) {
    severity = 'clash';
  } else if (
    score < 80 ||
    keyRelation === 'clash' ||
    absPct > 6 ||
    Math.abs(energyDelta) >= 4
  ) {
    severity = 'caution';
  }

  return {
    fromIdx: nodeA.index,
    toIdx: nodeB.index,
    bpmDeltaPct: pct,
    rawBpmDiff,
    halfDoubleMatch: halfDouble,
    keyRelation,
    energyDelta,
    severity,
    issues,
    score,
  };
}

export function analyzeSetlistFlow(
  lib: EngineLibrary | null,
  tracks: TrackRow[]
): SetlistFlowReport {
  const nodes: FlowTrackNode[] = tracks.map((track, idx) => {
    const est = estimateTrackEnergy(lib, track);
    return {
      index: idx,
      track,
      bpm: Number(track.bpmAnalyzed || 0),
      keyIndex: track.key ?? null,
      keyLabel: keyName(track.key),
      energy: est.energy,
      energySource: est.source,
    };
  });

  const transitions: FlowTransition[] = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    transitions.push(evaluateTransition(nodes[i], nodes[i + 1]));
  }

  const smoothCount = transitions.filter((t) => t.severity === 'smooth').length;
  const cautionCount = transitions.filter((t) => t.severity === 'caution').length;
  const clashCount = transitions.filter((t) => t.severity === 'clash').length;

  const overallScore =
    transitions.length > 0
      ? Math.round(
          transitions.reduce((acc, t) => acc + t.score, 0) / transitions.length
        )
      : nodes.length > 0
        ? 100
        : 0;

  const validBpms = nodes.map((n) => n.bpm).filter((b) => b > 0);
  const avgBpm =
    validBpms.length > 0
      ? validBpms.reduce((a, b) => a + b, 0) / validBpms.length
      : 0;
  const minBpm = validBpms.length > 0 ? Math.min(...validBpms) : 0;
  const maxBpm = validBpms.length > 0 ? Math.max(...validBpms) : 0;
  const avgEnergy =
    nodes.length > 0
      ? nodes.reduce((a, n) => a + n.energy, 0) / nodes.length
      : 0;
  const totalDurationSec = tracks.reduce(
    (sum, t) => sum + Math.max(0, Number(t.length || 0)),
    0
  );

  return {
    nodes,
    transitions,
    overallScore,
    smoothCount,
    cautionCount,
    clashCount,
    totalDurationSec,
    avgBpm,
    minBpm,
    maxBpm,
    avgEnergy,
  };
}

export function autoOrderSetlistFlow(
  lib: EngineLibrary | null,
  tracks: TrackRow[],
  style: FlowOrderStyle
): TrackRow[] {
  if (tracks.length <= 2) return [...tracks];

  const baseNodes: FlowTrackNode[] = tracks.map((track, idx) => {
    const est = estimateTrackEnergy(lib, track);
    return {
      index: idx,
      track,
      bpm: Number(track.bpmAnalyzed || 0),
      keyIndex: track.key ?? null,
      keyLabel: keyName(track.key),
      energy: est.energy,
      energySource: est.source,
    };
  });

  const n = baseNodes.length;
  const targetEnergyAt = (stepIdx: number): number => {
    const p = n <= 1 ? 0.5 : stepIdx / (n - 1);
    if (style === 'ramp_up') {
      return 3.5 + p * 5.8;
    }
    if (style === 'warm_peak_cool') {
      const peakPos = 0.68;
      if (p <= peakPos) {
        return 3.8 + (p / peakPos) * 5.5;
      }
      return 9.3 - ((p - peakPos) / (1 - peakPos)) * 4.5;
    }
    return 5.5 + Math.sin(p * Math.PI) * 2.5;
  };

  const remaining = [...baseNodes];
  const sortedByStart = [...remaining].sort((a, b) => {
    if (style === 'harmonic_chain') {
      const deg = (node: FlowTrackNode) =>
        remaining.filter(
          (other) =>
            other !== node &&
            camelotRelation(node.keyIndex, other.keyIndex) !== null
        ).length;
      const diff = deg(b) - deg(a);
      if (diff !== 0) return diff;
    }
    const eDiff =
      Math.abs(a.energy - targetEnergyAt(0)) -
      Math.abs(b.energy - targetEnergyAt(0));
    if (Math.abs(eDiff) > 0.4) return eDiff;
    return (a.bpm || 999) - (b.bpm || 999);
  });

  const first = sortedByStart[0];
  const ordered: FlowTrackNode[] = [first];
  const firstIdx = remaining.indexOf(first);
  if (firstIdx >= 0) remaining.splice(firstIdx, 1);

  while (remaining.length > 0) {
    const prev = ordered[ordered.length - 1];
    const stepIdx = ordered.length;
    const targetE = targetEnergyAt(stepIdx);

    let bestCandidateIdx = 0;
    let bestObjective = -Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      const tr = evaluateTransition(prev, cand);
      const energyError = Math.abs(cand.energy - targetE);

      let obj = tr.score;
      if (style === 'harmonic_chain') {
        if (tr.keyRelation === 'exact') obj += 26;
        else if (tr.keyRelation === 'harmonic' || tr.keyRelation === 'relative') obj += 22;
        else if (tr.keyRelation === 'clash') obj -= 28;
        obj -= energyError * 4;
      } else if (style === 'ramp_up') {
        if (cand.bpm >= prev.bpm - 2 && cand.bpm <= prev.bpm + 7) obj += 10;
        obj -= energyError * 9.5;
      } else {
        obj -= energyError * 11;
      }

      if (obj > bestObjective) {
        bestObjective = obj;
        bestCandidateIdx = i;
      }
    }

    const chosen = remaining.splice(bestCandidateIdx, 1)[0];
    ordered.push(chosen);
  }

  return ordered.map((node) => node.track);
}

export function suggestBridgeTracks(
  lib: EngineLibrary | null,
  libraryTracks: TrackRow[],
  trackA: TrackRow,
  trackB: TrackRow,
  excludeIds: Set<number>,
  limit = 6
): BridgeTrackSuggestion[] {
  const bpmA = Number(trackA.bpmAnalyzed || 0);
  const bpmB = Number(trackB.bpmAnalyzed || 0);
  const midBpm = bpmA > 0 && bpmB > 0 ? (bpmA + bpmB) / 2 : bpmA || bpmB;
  const energyA = estimateTrackEnergy(lib, trackA).energy;
  const energyB = estimateTrackEnergy(lib, trackB).energy;
  const midEnergy = (energyA + energyB) / 2;

  const candidates: BridgeTrackSuggestion[] = [];

  for (const cand of libraryTracks) {
    if (excludeIds.has(cand.id) || cand.id === trackA.id || cand.id === trackB.id) {
      continue;
    }
    const candBpm = Number(cand.bpmAnalyzed || 0);
    const pctA = effectiveBpmDeltaPct(bpmA, candBpm).pct;
    const pctB = effectiveBpmDeltaPct(candBpm, bpmB).pct;
    const maxPct = Math.max(Math.abs(pctA), Math.abs(pctB));

    if (bpmA > 0 && bpmB > 0 && candBpm > 0 && maxPct > 11) {
      continue;
    }

    const keyA = keyName(trackA.key);
    const keyB = keyName(trackB.key);
    const candKey = keyName(cand.key);

    const relFromA: BridgeTrackSuggestion['relFromA'] =
      !keyA || !candKey ? 'unknown' : camelotRelation(trackA.key, cand.key) ?? 'clash';
    const relToB: BridgeTrackSuggestion['relToB'] =
      !candKey || !keyB ? 'unknown' : camelotRelation(cand.key, trackB.key) ?? 'clash';

    let score = 50;

    if (relFromA === 'exact' || relFromA === 'harmonic' || relFromA === 'relative') {
      score += 22;
    } else if (relFromA === 'clash') {
      score -= 16;
    }
    if (relToB === 'exact' || relToB === 'harmonic' || relToB === 'relative') {
      score += 22;
    } else if (relToB === 'clash') {
      score -= 16;
    }

    if (bpmA > 0 && bpmB > 0 && candBpm > 0) {
      if (maxPct <= 3.5) score += 16;
      else if (maxPct <= 6.0) score += 9;
      else score -= (maxPct - 6) * 3;

      const distMid = Math.abs(candBpm - midBpm);
      if (distMid <= Math.max(2, Math.abs(bpmB - bpmA) * 0.35)) {
        score += 6;
      }
    }

    const estEnergy =
      score >= 42 ? estimateTrackEnergy(lib, cand).energy : 5;
    const energyDist = Math.abs(estEnergy - midEnergy);
    score -= energyDist * 2.5;

    score = Math.max(0, Math.min(100, Math.round(score)));
    if (score < 40) continue;

    const reasons: string[] = [];
    if (
      (relFromA === 'exact' || relFromA === 'harmonic' || relFromA === 'relative') &&
      (relToB === 'exact' || relToB === 'harmonic' || relToB === 'relative')
    ) {
      reasons.push(`Harmonic bridge (${keyA || '?'} → ${candKey} → ${keyB || '?'})`);
    } else if (relFromA !== 'clash' && relFromA !== 'unknown') {
      reasons.push(`Matches ${keyA} (${candKey})`);
    } else if (relToB !== 'clash' && relToB !== 'unknown') {
      reasons.push(`Leads into ${keyB} (${candKey})`);
    }
    if (candBpm > 0 && bpmA > 0 && bpmB > 0) {
      reasons.push(`${candBpm.toFixed(1)} BPM step`);
    }

    candidates.push({
      track: cand,
      bpm: candBpm,
      keyLabel: candKey,
      energy: estEnergy,
      score,
      relFromA,
      relToB,
      bpmPctFromA: pctA,
      bpmPctToB: pctB,
      reason: reasons.join(' · ') || 'Smooth midpoint candidate',
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, limit);
}

export function buildFlowM3U8(tracks: TrackRow[], title: string): string {
  const lines = ['#EXTM3U', `#PLAYLIST:${title}`];
  for (const t of tracks) {
    const dur = Math.round(Number(t.length || 0));
    const artist = t.artist || 'Unknown Artist';
    const name = t.title || t.filename || `Track ${t.id}`;
    lines.push(`#EXTINF:${dur},${artist} - ${name}`);
    lines.push(t.full_path || t.path || t.filename || '');
  }
  return lines.join('\n') + '\n';
}
