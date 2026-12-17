/**
 * Auto-Beatmatch & Beatgrid Phase-Lock Engine for Dual Deck Transition Audition.
 * Computes tempo playbackRate (with automatic 0.5x / 1x / 2x octave matching)
 * and Engine DJ multi-anchor beatgrid phase alignment.
 */

import { BeatData, EngineLibrary, TrackRow, decodeBeatData } from './engineLib';
import { fluidBeatToSample, fluidSampleToBeat, inspectBeatgrid } from './djayPro';

export interface DeckBeatModel {
  trackId: number;
  bpm: number;
  sampleRate: number;
  hasBeatGrid: boolean;
  isFluidGrid: boolean;
  timeToBeat: (sec: number) => number;
  beatToTime: (beatNum: number) => number;
}

export interface PlaybackRatePlan {
  targetRate: number;
  multiplier: 0.5 | 1 | 2;
  effectiveBpm: number;
  pitchDeltaPct: number;
}

export interface DualDeckSyncTelemetry {
  masterSlot: 'A' | 'B';
  followerSlot: 'A' | 'B';
  masterBpm: number;
  followerNativeBpm: number;
  followerRate: number;
  multiplier: 0.5 | 1 | 2;
  syncedBpm: number;
  pitchDeltaPct: number;
  phaseDeltaMs: number;
  phaseLocked: boolean;
  barBeatA: number; // 1..4
  barBeatB: number; // 1..4
}

/**
 * Builds a beat-position <-> time-seconds model from Engine DJ PerformanceData.beatData,
 * supporting both fluid multi-anchor beatgrids and uniform BPM fallbacks anchored to
 * a known Mix Blueprint downbeat cue point.
 */
export function buildDeckBeatModel(
  lib: EngineLibrary | null,
  track: TrackRow | null,
  overrideBpm?: number,
  anchorSec?: number
): DeckBeatModel | null {
  if (!track) return null;

  let beat: BeatData | null = null;
  if (lib) {
    try {
      const pd = lib.performanceData(track.id);
      if (pd?.beatData) {
        beat = decodeBeatData(pd.beatData);
      }
    } catch {
      beat = null;
    }
  }

  const gridInfo = inspectBeatgrid(beat);
  const hasGrid = Boolean(beat && beat.grid && beat.grid.length >= 2);
  const sampleRate =
    beat && beat.sample_rate > 0
      ? beat.sample_rate
      : track.sample_rate > 0
      ? track.sample_rate
      : 44100;

  const validOverrideBpm =
    overrideBpm && Number.isFinite(overrideBpm) && overrideBpm > 40 && overrideBpm < 260
      ? overrideBpm
      : 0;
  const validTrackBpm =
    track.bpmAnalyzed && track.bpmAnalyzed > 40 && track.bpmAnalyzed < 260
      ? track.bpmAnalyzed
      : 0;

  const bpm =
    hasGrid &&
    gridInfo.avgBpm > 40 &&
    gridInfo.avgBpm < 260 &&
    (!validTrackBpm || Math.abs(gridInfo.avgBpm - validTrackBpm) >= 0.2)
      ? gridInfo.avgBpm
      : validTrackBpm || validOverrideBpm || (gridInfo.avgBpm > 40 ? gridInfo.avgBpm : 128);

  const beatDurSec = 60 / bpm;
  // When a track has no stored Engine DJ beatgrid, anchor beat 0 to the Mix Blueprint cue
  // so Mix-Out / Mix-In land on exact integer beats rather than drifting off 0.000s.
  let gridOriginSec = 0;
  if (!hasGrid && anchorSec !== undefined && Number.isFinite(anchorSec) && anchorSec > 0) {
    const rem = anchorSec % beatDurSec;
    gridOriginSec = rem > beatDurSec * 0.5 ? rem - beatDurSec : rem;
  }

  return {
    trackId: track.id,
    bpm,
    sampleRate,
    hasBeatGrid: hasGrid,
    isFluidGrid: gridInfo.isFluid,
    timeToBeat: (sec: number) => {
      const safeSec = Math.max(0, sec);
      if (hasGrid && beat) {
        return fluidSampleToBeat(beat, safeSec * sampleRate);
      }
      return (safeSec - gridOriginSec) / beatDurSec;
    },
    beatToTime: (beatNum: number) => {
      if (hasGrid && beat) {
        return Math.max(0, fluidBeatToSample(beat, beatNum) / sampleRate);
      }
      return Math.max(0, gridOriginSec + beatNum * beatDurSec);
    },
  };
}

/**
 * Computes HTMLAudioElement playbackRate needed to match followerBpm to master effective BPM.
 * Supports 0.5x / 2x octave matching when tempos differ by >35%.
 */
export function computePlaybackRatePlan(
  masterBpm: number,
  masterRate: number,
  followerBpm: number
): PlaybackRatePlan {
  const safeMasterBpm = masterBpm > 0 ? masterBpm : 128;
  const effMaster = safeMasterBpm * (masterRate > 0 ? masterRate : 1);
  if (!followerBpm || followerBpm <= 0) {
    return {
      targetRate: 1,
      multiplier: 1,
      effectiveBpm: effMaster,
      pitchDeltaPct: 0,
    };
  }

  const directRatio = effMaster / followerBpm;
  let chosenMult: 0.5 | 1 | 2 = 1;
  let bestRate = directRatio;
  let bestDiff = Math.abs(directRatio - 1);

  if (bestDiff > 0.35) {
    for (const mult of [0.5, 2] as const) {
      const candidate = effMaster / (followerBpm * mult);
      const diff = Math.abs(candidate - 1);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestRate = candidate;
        chosenMult = mult;
      }
    }
  }

  const clampedRate = Math.min(2.0, Math.max(0.5, bestRate));
  return {
    targetRate: clampedRate,
    multiplier: chosenMult,
    effectiveBpm: followerBpm * chosenMult * clampedRate,
    pitchDeltaPct: (clampedRate - 1) * 100,
  };
}

/**
 * Wraps any beat difference cleanly into [-0.5, +0.5].
 */
export function wrapHalfBeat(diff: number): number {
  let d = ((diff + 0.5) % 1 + 1) % 1 - 0.5;
  if (Object.is(d, -0)) d = 0;
  return d;
}

/**
 * Proportional phase-lock pitch controller for live beatmatching.
 * - <= 8 ms: locked at exact targetRate
 * - 8..140 ms: smooth proportional pitch bend (pulls drift in ~1s without audible clicks)
 * - > 140 ms: requests an immediate beat-phase snap seek so tracks never sit off-beat
 */
export function computePhaseLockCorrection(
  targetRate: number,
  deltaMs: number
): { mode: 'locked' | 'bend' | 'snap'; rate: number } {
  const abs = Math.abs(deltaMs);
  if (abs <= 8) {
    return { mode: 'locked', rate: targetRate };
  }
  if (abs > 140) {
    return { mode: 'snap', rate: targetRate };
  }
  const trim = Math.max(-0.06, Math.min(0.06, (deltaMs / 1000) * 0.45));
  const rate = Math.min(2.0, Math.max(0.5, targetRate + trim));
  return { mode: 'bend', rate };
}

/**
 * Computes the phase-aligned target timestamp (seconds) on the Follower deck
 * given Master's current timestamp.
 *  - alignMode 'beat': snaps within +/- 0.5 beat (ideal when triggering Hot Cues).
 *  - alignMode 'bar' : snaps within +/- 2 beats onto Master's 4-beat bar phase.
 */
export function computePhaseAlignedTime(
  masterModel: DeckBeatModel,
  masterSec: number,
  followerModel: DeckBeatModel,
  followerSec: number,
  multiplier: 0.5 | 1 | 2 = 1,
  alignMode: 'beat' | 'bar' = 'bar',
  maxDurSec?: number
): number {
  const mBeat = masterModel.timeToBeat(masterSec);
  const fBeat = followerModel.timeToBeat(followerSec);

  const effectiveMode = multiplier === 1 ? alignMode : 'beat';
  let targetBeat = fBeat;

  if (effectiveMode === 'bar') {
    const mBarPhase = ((mBeat % 4) + 4) % 4;
    const fBarIdx = Math.floor(fBeat / 4);
    const candidates = [
      (fBarIdx - 1) * 4 + mBarPhase,
      fBarIdx * 4 + mBarPhase,
      (fBarIdx + 1) * 4 + mBarPhase,
    ];
    let best = candidates[1];
    let bestDist = Infinity;
    for (const cand of candidates) {
      if (cand < 0) continue;
      const dist = Math.abs(cand - fBeat);
      if (dist < bestDist) {
        bestDist = dist;
        best = cand;
      }
    }
    targetBeat = Math.max(0, best);
  } else {
    const scaledMBeat = mBeat / multiplier;
    const mSub = ((scaledMBeat % 1) + 1) % 1;
    const fFloor = Math.floor(fBeat);
    const candidates = [fFloor - 1 + mSub, fFloor + mSub, fFloor + 1 + mSub];
    let best = candidates[1];
    let bestDist = Infinity;
    for (const cand of candidates) {
      if (cand < 0) continue;
      const dist = Math.abs(cand - fBeat);
      if (dist < bestDist) {
        bestDist = dist;
        best = cand;
      }
    }
    targetBeat = Math.max(0, best);
  }

  let nextSec = followerModel.beatToTime(targetBeat);
  if (maxDurSec && maxDurSec > 0.5) {
    nextSec = Math.min(Math.max(0, nextSec), Math.max(0, maxDurSec - 0.1));
  }
  return Math.max(0, nextSec);
}

/**
 * Computes current beat phase offset in milliseconds between Master and Follower
 * (positive = Follower is slightly behind Master -> speed up slightly to lock).
 */
export function computePhaseDeltaMs(
  masterModel: DeckBeatModel,
  masterSec: number,
  followerModel: DeckBeatModel,
  followerSec: number,
  effectiveBpm: number,
  multiplier: 0.5 | 1 | 2 = 1
): number {
  const mBeat = masterModel.timeToBeat(masterSec);
  const fBeat = followerModel.timeToBeat(followerSec) * multiplier;
  const beatDiff = wrapHalfBeat(mBeat - fBeat);
  const beatMs = (60 / Math.max(40, effectiveBpm || 128)) * 1000;
  return Math.round(beatDiff * beatMs);
}

export function currentBarBeat(model: DeckBeatModel | null, sec: number): number {
  if (!model) return 1;
  const b = Math.floor(model.timeToBeat(sec) + 0.002);
  return ((b % 4) + 4) % 4 + 1;
}
