/**
 * Playlist Beatgrid & Waveform Auditor:
 * Scans every track in any Engine DJ playlist (non-destructively), checks DB beatData,
 * trackData, overviewWaveFormData, Track metadata, and real decoded audio transients,
 * reports exact discrepancies, and prepares previewable corrections for user authorization.
 */

import * as autocue from './autocue';
import * as energy from './energy';
import {
  analyzeFluidBeatgridFromAudio,
  analyzeFluidBeatgridFromEnvelope,
  FluidBeatgridInfo,
  fluidBeatToSample,
  fluidSampleToBeat,
  inspectBeatgrid,
  phaseLockTargetBpmToAudio,
  rescaleBeatDataOctave,
} from './djayPro';
import {
  BeatData,
  EngineLibrary,
  TrackRow,
  buildBeatData,
  buildTrackData,
  decodeBeatData,
  decodeOverviewWaveformData,
  decodeQuickCues,
  decodeTrackData,
  encodeBeatData,
  encodeOverviewWaveformData,
  encodeQuickCues,
  qUncompress,
} from './engineLib';
import {
  analyzeLoudnessAndSilence,
  detectMusicalKeyFromAudio,
  type DetectedKeyResult,
  type LoudnessAuditMetrics,
} from './audioAnalysis';
import { keyName, type AudioSourceMap, type CuePreviewTuple } from './planRunner';
import { lookupWebBpmsBatch, type WebBpmResult } from './webBpmSearch';

export type AuditIssueKind =
  | 'missing_beatgrid'
  | 'bpm_mismatch'
  | 'half_bpm_error'
  | 'double_bpm_error'
  | 'phase_offset'
  | 'fluid_tempo_drift'
  | 'length_sr_mismatch'
  | 'missing_overview_waveform'
  | 'corrupt_overview_waveform'
  | 'waveform_span_mismatch'
  | 'locked_beatgrid'
  | 'missing_key'
  | 'key_mismatch'
  | 'loudness_quiet'
  | 'loudness_clipping'
  | 'leading_silence'
  | 'trailing_silence';

export interface AuditIssueItem {
  kind: AuditIssueKind;
  severity: 'error' | 'warn' | 'info';
  label: string;
  detail: string;
  fixable: boolean;
}

export interface AuditTrackResult {
  trackId: number;
  playlistOrder: number;
  title: string;
  artist: string;
  hasAudio: boolean;
  checkedWithAudio: boolean;
  isBeatGridLocked: boolean;
  status: 'ok' | 'needs_fix' | 'missing_audio';
  issues: AuditIssueItem[];
  canApplyFix: boolean;

  currentBpm: number;
  proposedBpm: number;
  currentOriginMs: number;
  proposedOriginMs: number;
  phaseDeltaMs: number;
  currentDurationSec: number;
  proposedDurationSec: number;

  beforeBeat: BeatData | null;
  proposedBeat: BeatData | null;
  beforeBands: energy.BandCurves | null;
  proposedBands: energy.BandCurves | null;
  beforeInfo: FluidBeatgridInfo;
  proposedInfo: FluidBeatgridInfo;
  cues: CuePreviewTuple[];
  proposedCues?: CuePreviewTuple[];
  beforeCueBars: (number | null)[];
  proposedCueBars: (number | null)[];
  cueCount: number;

  proposedBeatBlob: Uint8Array | null;
  proposedOverviewBlob: Uint8Array | null;
  proposedTrackDataBlob: Uint8Array | null;
  proposedQuickCuesBlob: Uint8Array | null;
  proposedLengthSec: number | null;
  proposedTrackBpm: number | null;
  currentKey: number | null;
  detectedKey: DetectedKeyResult | null;
  proposedKey: number | null;
  loudness: LoudnessAuditMetrics | null;
  webBpm?: WebBpmResult | null;

  authorize: boolean;
  authorizeSnapCues: boolean;
}

export interface AuditOptions {
  checkBeatgrid: boolean;
  checkWaveform: boolean;
  checkKey?: boolean;
  checkLoudness?: boolean;
  defaultSnapCues: boolean;
  respectBeatgridLock?: boolean;
  /** Focused BPM Restore scan: detects & restores halved (x2), doubled (/2), or wrong BPMs back to original tempo */
  bpmRestoreOnly?: boolean;
  /** Search the web for each track's original published BPM to verify & restore halved/wrong tempos */
  searchWebBpm?: boolean;
  /** Force fresh web BPM search instead of using cached results */
  forceWebBpmRefresh?: boolean;
}

function trackDbLengthSec(track: TrackRow): number {
  if (!track.length || track.length <= 0) return 0;
  return track.length > 1e5 ? track.length / 1e7 : track.length;
}

function cuesToPreviewTuples(
  quickCuesBlob: Uint8Array | null,
  sr: number,
  beat: BeatData | null
): {
  cues: CuePreviewTuple[];
  bars: (number | null)[];
  totalActive: number;
} {
  if (!quickCuesBlob) return { cues: [], bars: [], totalActive: 0 };
  try {
    const { cues } = decodeQuickCues(quickCuesBlob);
    const items: { tuple: CuePreviewTuple; bar: number | null }[] = [];
    for (const c of cues) {
      if (c.pos === undefined || c.pos === null || c.pos < 0) continue;
      const rgba: [number, number, number, number] =
        c.colour && c.colour.length === 4
          ? [c.colour[0], c.colour[1], c.colour[2], c.colour[3]]
          : [0xff, 0xea, 0xc5, 0x32];
      const bar =
        beat && beat.grid.length >= 2 ? autocue.barNumberForPos(beat, c.pos) : null;
      items.push({
        tuple: [c.label || '', c.pos / sr, rgba, 0],
        bar,
      });
    }
    items.sort((a, b) => a.tuple[1] - b.tuple[1]);
    return {
      cues: items.map((x) => x.tuple),
      bars: items.map((x) => x.bar),
      totalActive: items.length,
    };
  } catch {
    return { cues: [], bars: [], totalActive: 0 };
  }
}

function buildRealignedQuickCuesBlob(
  quickCuesBlob: Uint8Array | null,
  oldBeat: BeatData | null,
  newBeat: BeatData | null,
  oldSr: number,
  newSr: number
): Uint8Array | null {
  if (!quickCuesBlob || !newBeat || newBeat.grid.length < 2) return null;
  try {
    const { cues, main, overridden } = decodeQuickCues(quickCuesBlob);
    const active = cues.filter((c) => c.pos !== undefined && c.pos >= 0);
    if (!active.length) return null;

    const oldBpm = oldBeat && oldBeat.grid.length >= 2 ? inspectBeatgrid(oldBeat).exactAvgBpm : 0;
    const newBpm = inspectBeatgrid(newBeat).exactAvgBpm;
    const bpmRatio = oldBpm > 20 && newBpm > 20 ? newBpm / oldBpm : 1;
    // Only map by beat index when BPM is essentially unchanged (pure phase shift);
    // when BPM changes (e.g. 64->128 octave restore or harmonic repair), keep cues at their
    // real audio timestamp and snap to the nearest beat of the corrected grid!
    const useBeatIndexMap =
      Boolean(oldBeat && oldBeat.grid.length >= 2) && Math.abs(bpmRatio - 1) <= 0.04;

    const oldOriginSec =
      oldBeat && oldBeat.grid.length >= 2
        ? fluidBeatToSample(oldBeat, 0) / oldSr
        : 0;
    const newOriginSec = fluidBeatToSample(newBeat, 0) / newSr;
    const phaseShiftSec = useBeatIndexMap ? newOriginSec - oldOriginSec : 0;

    let anyChanged = false;
    const updated = cues.map((c) => {
      if (c.pos === undefined || c.pos === null || c.pos < 0) return c;
      let targetPos = c.pos;
      if (useBeatIndexMap && oldBeat) {
        const beatPos = fluidSampleToBeat(oldBeat, c.pos);
        targetPos = Math.max(0, Math.round(fluidBeatToSample(newBeat, beatPos)));
      } else {
        targetPos = Math.max(0, Math.round((c.pos / oldSr + phaseShiftSec) * newSr));
      }
      const snapped = autocue.snapPosFluid(newBeat, targetPos, 'beat');
      if (Math.abs(snapped - c.pos) >= 4) anyChanged = true;
      return { ...c, pos: snapped };
    });

    if (!anyChanged) return null;
    let nextMain = main;
    if (main >= 0) {
      if (useBeatIndexMap && oldBeat) {
        const mBeat = fluidSampleToBeat(oldBeat, main);
        nextMain = autocue.snapPosFluid(newBeat, fluidBeatToSample(newBeat, mBeat), 'beat');
      } else {
        nextMain = autocue.snapPosFluid(
          newBeat,
          Math.max(0, Math.round((main / oldSr + phaseShiftSec) * newSr)),
          'beat'
        );
      }
    }
    return encodeQuickCues(updated, nextMain, overridden);
  } catch {
    return null;
  }
}

export async function auditPlaylistTracks(
  lib: EngineLibrary,
  tracks: TrackRow[],
  opts: AuditOptions,
  audioSources: AudioSourceMap,
  progress?: (done: number, total: number, detail: string) => void,
  shouldStop?: () => boolean
): Promise<AuditTrackResult[]> {
  const results: AuditTrackResult[] = [];
  const total = tracks.length;
  const webBpmById = new Map<number, WebBpmResult>();
  const webChunkSize = 3;

  for (let idx = 0; idx < tracks.length; idx++) {
    if (shouldStop && shouldStop()) break;
    const t = tracks[idx];

    if (opts.checkBeatgrid && opts.searchWebBpm && !webBpmById.has(t.id)) {
      const chunkTracks = tracks.slice(idx, Math.min(tracks.length, idx + webChunkSize));
      const chunkMap = await lookupWebBpmsBatch(chunkTracks, {
        forceRefresh: opts.forceWebBpmRefresh,
        shouldStop,
        onProgress: (_done, _chunkTotal, detail) => {
          progress?.(idx, total, detail);
        },
      });
      for (const [tid, res] of chunkMap.entries()) {
        webBpmById.set(tid, res);
      }
      if (shouldStop && shouldStop()) break;
    }

    if (progress) progress(idx, total, t.title || t.filename || `Track #${t.id}`);

    const pd = lib.performanceData(t.id);
    const hasBeatBlob = Boolean(pd?.beatData && pd.beatData.length > 0);
    const decodedBeat = hasBeatBlob ? decodeBeatData(pd!.beatData) : null;
    const usableBeat = Boolean(decodedBeat && decodedBeat.grid && decodedBeat.grid.length >= 2);
    const currentBeatInfo = inspectBeatgrid(decodedBeat);
    const decodedTrackData = pd?.trackData ? decodeTrackData(pd.trackData) : null;

    const sr =
      (decodedBeat?.sample_rate && decodedBeat.sample_rate > 0
        ? decodedBeat.sample_rate
        : decodedTrackData?.sample_rate) ||
      t.sample_rate ||
      44100;

    const dbTrackLenSec = trackDbLengthSec(t);
    const tdLenSec =
      decodedTrackData && decodedTrackData.length > 0
        ? decodedTrackData.length / (decodedTrackData.sample_rate || sr)
        : 0;
    const bdLenSec =
      decodedBeat && decodedBeat.length > 0 ? decodedBeat.length / sr : 0;
    const currentDurationSec = bdLenSec || tdLenSec || dbTrackLenSec;

    const currentOriginSec =
      usableBeat && decodedBeat ? fluidBeatToSample(decodedBeat, 0) / sr : 0;
    const currentOriginMs = Math.round(currentOriginSec * 1000);
    const currentBpm =
      currentBeatInfo.exactAvgBpm > 0
        ? currentBeatInfo.exactAvgBpm
        : t.bpmAnalyzed > 0
        ? t.bpmAnalyzed
        : 0;

    // Resolve attached audio & analyze waveform + transients
    const src = audioSources.resolveAudioForTrack
      ? await audioSources.resolveAudioForTrack(t)
      : audioSources.getAudioForTrack(t);
    const hasAudio = Boolean(src);
    let checkedWithAudio = false;
    let audioBuffer: AudioBuffer | undefined = src?.buffer;
    let audioBands: energy.BandCurves | null = null;
    const cacheKey = `track_${t.id}_${t.path}`;

    const needsPcm = Boolean(opts.checkBeatgrid || opts.checkKey || opts.checkLoudness);

    if (src) {
      const existingCached = energy.bandsForTrack(cacheKey);
      if (existingCached && existingCached.tempoEnv && existingCached.wavePeak) {
        audioBands = existingCached;
        checkedWithAudio = true;
        if (needsPcm && !audioBuffer && src.blob) {
          try {
            audioBuffer = await energy.decodeAudioBlob(src.blob);
          } catch {
            // keep bands-only check
          }
        }
      } else {
        try {
          if (!audioBuffer && src.blob) {
            audioBuffer = await energy.decodeAudioBlob(src.blob);
          }
          if (audioBuffer) {
            await energy.curveFromAudioBuffer(cacheKey, audioBuffer);
            audioBands = energy.bandsForTrack(cacheKey) || null;
            checkedWithAudio = Boolean(audioBands);
          }
        } catch {
          checkedWithAudio = false;
        }
      }
    }

    const decodedOverview = pd?.overviewWaveFormData
      ? decodeOverviewWaveformData(pd.overviewWaveFormData)
      : null;
    const dbOverviewBands = decodedOverview
      ? energy.bandsFromOverviewWaveform(
          decodedOverview,
          sr,
          currentDurationSec || audioBuffer?.duration || 0
        )
      : null;

    // Keep actual Engine DJ DB overview waveform for "Before (Current m.db)"
    // so missing/blank/corrupt DB waveforms aren't silently masked by decoded audio.
    const beforeBands = dbOverviewBands;

    const validRate = (r: number | undefined | null) =>
      typeof r === 'number' && Number.isFinite(r) && r >= 8000 && r <= 384000 ? r : 0;
    const trackSr = validRate(t.sample_rate);
    const tdSr = decodedTrackData ? validRate(decodedTrackData.sample_rate) : 0;
    const bdSr = usableBeat && decodedBeat ? validRate(decodedBeat.sample_rate) : 0;
    const audioSr = validRate(audioBuffer?.sampleRate);

    // Web Audio decodeAudioData resamples files to the hardware output mixer rate
    // (often 48kHz on Windows) even when source audio & Engine DJ DB are 44.1kHz.
    // Preserve Engine DJ's canonical source sample rate instead of browser output rate.
    const targetSr = trackSr || tdSr || bdSr || audioSr || 44100;
    const trueDurationSec =
      audioBuffer?.duration || audioBands?.durationSec || currentDurationSec;
    const targetTotalSamples =
      trueDurationSec > 0
        ? Math.round(trueDurationSec * targetSr)
        : decodedBeat?.length || decodedTrackData?.length || 0;

    const issues: AuditIssueItem[] = [];
    let proposedBeat: BeatData | null = decodedBeat;
    let proposedBeatBlob: Uint8Array | null = null;
    let proposedOverviewBlob: Uint8Array | null = null;
    let proposedTrackDataBlob: Uint8Array | null = null;
    let proposedLengthSec: number | null = null;
    let proposedTrackBpm: number | null = null;
    let proposedKey: number | null = null;
    let detectedKey: DetectedKeyResult | null = null;
    let loudness: LoudnessAuditMetrics | null = null;
    let proposedBpm = currentBpm;
    let proposedOriginMs = currentOriginMs;
    let phaseDeltaMs = 0;

    const gridLockProtected = Boolean(
      t.isBeatGridLocked && opts.respectBeatgridLock !== false
    );

    // ---------------- Beatgrid checks ----------------
    if (opts.checkBeatgrid) {
      if (gridLockProtected) {
        issues.push({
          kind: 'locked_beatgrid',
          severity: 'info',
          label: 'Beatgrid Locked (Protected)',
          detail:
            'Engine DJ beatgrid lock is active — unlock track or disable Grid-Lock protection to rewrite timing',
          fixable: false,
        });
      } else {
        if (!usableBeat) {
          issues.push({
            kind: 'missing_beatgrid',
            severity: 'error',
            label: 'Missing / Invalid Beatgrid',
            detail: hasBeatBlob
              ? 'beatData contains fewer than 2 valid markers'
              : 'No beatData grid stored in PerformanceData',
            fixable: checkedWithAudio || (currentBpm > 0 && targetTotalSamples > 0),
          });
        }

        const exactGridBpm = currentBeatInfo.exactAvgBpm || currentBeatInfo.avgBpm;
        if (
          usableBeat &&
          t.bpmAnalyzed > 0 &&
          exactGridBpm > 0 &&
          Math.abs(t.bpmAnalyzed - exactGridBpm) >= 0.05
        ) {
          issues.push({
            kind: 'bpm_mismatch',
            severity: 'warn',
            label: 'DB BPM Disagrees with Grid',
            detail: `Track BPM ${t.bpmAnalyzed.toFixed(2)} vs Beatgrid ${exactGridBpm.toFixed(2)} BPM`,
            fixable: true,
          });
          proposedTrackBpm = exactGridBpm;
        }

        if (checkedWithAudio && (audioBuffer || (audioBands?.tempoEnv && audioBands.tempoFps))) {
          const hintBpm = currentBpm > 20 ? currentBpm : 0;
          const workingBaseBeat: BeatData =
            usableBeat && decodedBeat
              ? {
                  ...decodedBeat,
                  sample_rate: targetSr,
                  length: targetTotalSamples,
                  defaultGrid: decodedBeat.defaultGrid?.map((m) => ({
                    beat: m.beat,
                    pos: Math.round((m.pos / sr) * targetSr * 100) / 100,
                  })),
                  grid: decodedBeat.grid.map((m) => ({
                    beat: m.beat,
                    pos: Math.round((m.pos / sr) * targetSr * 100) / 100,
                  })),
                }
              : {
                  sample_rate: targetSr,
                  length: targetTotalSamples,
                  grid: [],
                };

          // Full-rate 44.1/48kHz zero-lag step-flux analysis integrated with Web Original BPM reference
          const preWebRes = webBpmById.get(t.id) || null;
          const webRefBpm = preWebRes?.found && preWebRes.bpm ? preWebRes.bpm : null;
          const beatRes = audioBuffer
            ? analyzeFluidBeatgridFromAudio(
                audioBuffer,
                workingBaseBeat,
                hintBpm,
                true,
                webRefBpm
              )
            : analyzeFluidBeatgridFromEnvelope(
                audioBands!.tempoFps!,
                audioBands!.tempoEnv!,
                workingBaseBeat,
                hintBpm,
                audioBands!.tempoLowEnv,
                true,
                webRefBpm
              );

          const candInfo = beatRes.info;
          const candBpm = candInfo.exactAvgBpm || candInfo.avgBpm;
          const candOriginSec = fluidBeatToSample(beatRes.beatData, 0) / targetSr;
          const candOriginMs = Math.round(candOriginSec * 1000);
          const reasons = beatRes.reasons;
          const exM = beatRes.existingMetrics;
          const prM = beatRes.proposedMetrics;

          // Signed modulo-beat phase difference between existing DB grid and real audio kicks
          const spbMs = candBpm > 0 ? (60 / candBpm) * 1000 : 468.75;
          const rawOriginDiffMs = candOriginMs - currentOriginMs;
          let modDiff = ((rawOriginDiffMs % spbMs) + spbMs) % spbMs;
          if (modDiff > spbMs / 2) modDiff -= spbMs;
          const measuredPhaseMs = exM ? Math.round(exM.medianPhaseErrorSec * 1000) : Math.round(modDiff);
          const displayPhaseMs = Math.abs(measuredPhaseMs) >= Math.abs(modDiff) ? measuredPhaseMs : Math.round(modDiff);
          const driftMs = exM ? Math.round(exM.driftSec * 1000) : 0;
          const beforeMadMs = exM ? Math.round(exM.madSec * 1000) : 0;
          const afterMadMs = prM ? Math.round(prM.madSec * 1000) : 0;

          if (!usableBeat || beatRes.changed) {
            if (usableBeat && reasons?.octaveHalfError) {
              issues.push({
                kind: 'half_bpm_error',
                severity: 'error',
                label: `Half-BPM (×2): ${currentBpm.toFixed(2)} → ${candBpm.toFixed(2)}`,
                detail: `Stored DB BPM (${currentBpm.toFixed(2)}) is half of the true audio tempo (${candBpm.toFixed(2)} BPM) — real drum hits detected on every midpoint beat; jitter ${beforeMadMs}ms → ${afterMadMs}ms`,
                fixable: true,
              });
            } else if (usableBeat && reasons?.octaveDoubleError) {
              issues.push({
                kind: 'double_bpm_error',
                severity: 'error',
                label: `Double-BPM (÷2): ${currentBpm.toFixed(2)} → ${candBpm.toFixed(2)}`,
                detail: `Stored DB BPM (${currentBpm.toFixed(2)}) is double the true audio tempo (${candBpm.toFixed(2)} BPM) — odd beats have no drum energy; jitter ${beforeMadMs}ms → ${afterMadMs}ms`,
                fixable: true,
              });
            } else if (usableBeat && (reasons?.bpmError || reasons?.driftError)) {
              const driftNote =
                Math.abs(driftMs) >= 18
                  ? ` (${driftMs >= 0 ? '+' : ''}${driftMs}ms end-to-end drift)`
                  : '';
              issues.push({
                kind: 'bpm_mismatch',
                severity: 'error',
                label: `BPM ${currentBpm.toFixed(2)} → ${candBpm.toFixed(2)}`,
                detail: `DB grid ${currentBpm.toFixed(3)} BPM vs audio ${candBpm.toFixed(3)} BPM${driftNote}; beat jitter ${beforeMadMs}ms → ${afterMadMs}ms`,
                fixable: true,
              });
            }
            if (!opts.bpmRestoreOnly) {
              if (usableBeat && reasons?.halfBeatOff) {
                issues.push({
                  kind: 'phase_offset',
                  severity: 'error',
                  label: 'Off-Beat Grid (+0.5 beat)',
                  detail: `Existing DB beatgrid is locked to off-beats instead of real kicks (jitter ${beforeMadMs}ms → ${afterMadMs}ms)`,
                  fixable: true,
                });
              } else if (usableBeat && reasons?.phaseError) {
                const signed = displayPhaseMs;
                issues.push({
                  kind: 'phase_offset',
                  severity: 'error',
                  label: `Beatgrid Off by ${signed >= 0 ? '+' : ''}${signed} ms`,
                  detail: `Kick transient at ${candOriginMs}ms vs DB Beat 1 at ${currentOriginMs}ms (jitter ${beforeMadMs}ms → ${afterMadMs}ms)`,
                  fixable: true,
                });
              } else if (usableBeat && reasons?.downbeatBarError) {
                issues.push({
                  kind: 'phase_offset',
                  severity: 'warn',
                  label: 'Downbeat Bar 1 Shift',
                  detail: `Shifted Bar 1 Beat 1 from ${currentOriginMs}ms to musical phrase downbeat at ${candOriginMs}ms`,
                  fixable: true,
                });
              }
              if (reasons?.fluidDrift) {
                issues.push({
                  kind: 'fluid_tempo_drift',
                  severity: 'warn',
                  label: 'Tempo Drift Detected',
                  detail: `Live tempo ${candInfo.minBpm.toFixed(1)}–${candInfo.maxBpm.toFixed(1)} BPM across ${candInfo.segments.length} segments (jitter ${beforeMadMs}ms → ${afterMadMs}ms)`,
                  fixable: true,
                });
              }
            }

            const shouldApplyInMode =
              !opts.bpmRestoreOnly ||
              !usableBeat ||
              Boolean(
                reasons?.octaveHalfError ||
                  reasons?.octaveDoubleError ||
                  reasons?.bpmError ||
                  reasons?.driftError
              );

            if (shouldApplyInMode) {
              proposedBeat = beatRes.beatData;
              proposedBeatBlob = encodeBeatData(beatRes.beatData);
              proposedBpm = candBpm;
              proposedOriginMs = candOriginMs;
              phaseDeltaMs = reasons?.halfBeatOff
                ? Math.round(spbMs / 2)
                : displayPhaseMs;
              proposedTrackBpm = candBpm;
            }
          } else if (usableBeat && exM) {
            phaseDeltaMs = measuredPhaseMs;
          }

          // Cross-check audio result against Web Original BPM when enabled
          const webRes = webBpmById.get(t.id) || null;
          if (webRes?.found && webRes.bpm) {
            const activeBeatForWeb = proposedBeat || (usableBeat ? decodedBeat : null);
            const activeBpmForWeb = proposedBpm > 20 ? proposedBpm : currentBpm;
            const srcName = webRes.sources[0]?.title ? ` (${webRes.sources[0].title})` : '';

            if (activeBpmForWeb > 20) {
              const ratio = webRes.bpm / activeBpmForWeb;
              if (Math.abs(ratio - 2) <= 0.05 && activeBeatForWeb && activeBeatForWeb.grid.length >= 2) {
                const doubledBeat = rescaleBeatDataOctave(activeBeatForWeb, 2);
                const doubledBpm = inspectBeatgrid(doubledBeat).exactAvgBpm || Math.round(activeBpmForWeb * 2 * 1000) / 1000;
                for (let k = issues.length - 1; k >= 0; k--) {
                  if (issues[k].kind === 'half_bpm_error' || issues[k].kind === 'double_bpm_error') {
                    issues.splice(k, 1);
                  }
                }
                issues.unshift({
                  kind: 'half_bpm_error',
                  severity: 'error',
                  label: `Half-BPM (Web ×2): ${currentBpm.toFixed(2)} → ${doubledBpm.toFixed(2)}`,
                  detail: `Web original BPM is ${webRes.bpm} BPM${srcName} vs ${activeBpmForWeb.toFixed(2)} BPM — restoring ×2 (${doubledBpm.toFixed(2)} BPM) locked to audio kick phase.`,
                  fixable: true,
                });
                proposedBeat = doubledBeat;
                proposedBeatBlob = encodeBeatData(doubledBeat);
                proposedBpm = doubledBpm;
                proposedTrackBpm = doubledBpm;
              } else if (Math.abs(ratio - 0.5) <= 0.05 && activeBeatForWeb && activeBeatForWeb.grid.length >= 2) {
                const halvedBeat = rescaleBeatDataOctave(activeBeatForWeb, 0.5);
                const halvedBpm = inspectBeatgrid(halvedBeat).exactAvgBpm || Math.round(activeBpmForWeb * 0.5 * 1000) / 1000;
                for (let k = issues.length - 1; k >= 0; k--) {
                  if (issues[k].kind === 'half_bpm_error' || issues[k].kind === 'double_bpm_error') {
                    issues.splice(k, 1);
                  }
                }
                issues.unshift({
                  kind: 'double_bpm_error',
                  severity: 'error',
                  label: `Double-BPM (Web ÷2): ${currentBpm.toFixed(2)} → ${halvedBpm.toFixed(2)}`,
                  detail: `Web original BPM is ${webRes.bpm} BPM${srcName} vs ${activeBpmForWeb.toFixed(2)} BPM — restoring ÷2 (${halvedBpm.toFixed(2)} BPM) locked to audio kick phase.`,
                  fixable: true,
                });
                proposedBeat = halvedBeat;
                proposedBeatBlob = encodeBeatData(halvedBeat);
                proposedBpm = halvedBpm;
                proposedTrackBpm = halvedBpm;
              } else if (Math.abs(webRes.bpm - activeBpmForWeb) <= Math.max(1.2, webRes.bpm * 0.015)) {
                const bpmIss = issues.find(
                  (i) =>
                    i.kind === 'half_bpm_error' ||
                    i.kind === 'double_bpm_error' ||
                    i.kind === 'bpm_mismatch'
                );
                if (bpmIss) {
                  bpmIss.detail = `${bpmIss.detail} · Confirmed by web (${webRes.bpm} BPM${srcName})`;
                }
              } else if (Math.abs(webRes.bpm - activeBpmForWeb) >= Math.max(1.5, webRes.bpm * 0.015)) {
                issues.push({
                  kind: 'bpm_mismatch',
                  severity: 'info',
                  label: `Web Original: ${webRes.bpm} BPM`,
                  detail: `Web lists ${webRes.bpm} BPM${srcName} vs audio ${activeBpmForWeb.toFixed(2)} BPM (may be a pitched edit/remix — click Apply Web BPM in inspector to use ${webRes.bpm} BPM).`,
                  fixable: false,
                });
              }
            }
          }
        } else {
          // No local audio attached (DB-only mode): use Web Original BPM when available!
          const webRes = webBpmById.get(t.id) || null;
          const srcName = webRes?.sources?.[0]?.title ? ` (${webRes.sources[0].title})` : '';

          if (webRes?.found && webRes.bpm) {
            if (currentBpm > 20) {
              const ratio = webRes.bpm / currentBpm;
              if (Math.abs(ratio - 2) <= 0.05) {
                const doubledBeat: BeatData =
                  usableBeat && decodedBeat
                    ? rescaleBeatDataOctave(decodedBeat, 2)
                    : decodeBeatData(buildBeatData(targetSr, targetTotalSamples, webRes.bpm, 0));
                const doubledBpm =
                  inspectBeatgrid(doubledBeat).exactAvgBpm || Math.round(currentBpm * 2 * 1000) / 1000;
                issues.push({
                  kind: 'half_bpm_error',
                  severity: 'error',
                  label: `Half-BPM (Web ×2): ${currentBpm.toFixed(2)} → ${doubledBpm.toFixed(2)}`,
                  detail: `Stored DB BPM (${currentBpm.toFixed(2)}) is half of the original published BPM (${webRes.bpm} BPM${srcName}) — sample-locked ×2 restore ready.`,
                  fixable: true,
                });
                proposedBeat = doubledBeat;
                proposedBeatBlob = encodeBeatData(doubledBeat);
                proposedBpm = doubledBpm;
                proposedTrackBpm = doubledBpm;
              } else if (Math.abs(ratio - 0.5) <= 0.05) {
                const halvedBeat: BeatData =
                  usableBeat && decodedBeat
                    ? rescaleBeatDataOctave(decodedBeat, 0.5)
                    : decodeBeatData(buildBeatData(targetSr, targetTotalSamples, webRes.bpm, 0));
                const halvedBpm =
                  inspectBeatgrid(halvedBeat).exactAvgBpm || Math.round(currentBpm * 0.5 * 1000) / 1000;
                issues.push({
                  kind: 'double_bpm_error',
                  severity: 'error',
                  label: `Double-BPM (Web ÷2): ${currentBpm.toFixed(2)} → ${halvedBpm.toFixed(2)}`,
                  detail: `Stored DB BPM (${currentBpm.toFixed(2)}) is double the original published BPM (${webRes.bpm} BPM${srcName}) — sample-locked ÷2 restore ready.`,
                  fixable: true,
                });
                proposedBeat = halvedBeat;
                proposedBeatBlob = encodeBeatData(halvedBeat);
                proposedBpm = halvedBpm;
                proposedTrackBpm = halvedBpm;
              } else if (Math.abs(webRes.bpm - currentBpm) >= 0.75 && targetTotalSamples > 0) {
                const anchorSample =
                  usableBeat && decodedBeat
                    ? Math.max(0, Math.round((fluidBeatToSample(decodedBeat, 0) / sr) * targetSr))
                    : 0;
                const rebuiltBlob = buildBeatData(targetSr, targetTotalSamples, webRes.bpm, anchorSample);
                const rebuiltBeat = decodeBeatData(rebuiltBlob);
                const exactWebBpm = inspectBeatgrid(rebuiltBeat).exactAvgBpm || webRes.bpm;
                issues.push({
                  kind: 'bpm_mismatch',
                  severity: webRes.confidence === 'high' ? 'error' : 'warn',
                  label: `Web BPM: ${currentBpm.toFixed(2)} → ${exactWebBpm.toFixed(2)}`,
                  detail: `Stored DB BPM (${currentBpm.toFixed(2)}) differs from web original BPM (${webRes.bpm} BPM${srcName}) — Beat 1 anchored at ${Math.round((anchorSample / targetSr) * 1000)}ms.`,
                  fixable: true,
                });
                proposedBeat = rebuiltBeat;
                proposedBeatBlob = rebuiltBlob;
                proposedBpm = exactWebBpm;
                proposedTrackBpm = exactWebBpm;
              }
            } else if (targetTotalSamples > 0) {
              const rebuiltBlob = buildBeatData(targetSr, targetTotalSamples, webRes.bpm, 0);
              const rebuiltBeat = decodeBeatData(rebuiltBlob);
              const exactWebBpm = inspectBeatgrid(rebuiltBeat).exactAvgBpm || webRes.bpm;
              issues.push({
                kind: 'bpm_mismatch',
                severity: 'warn',
                label: `Web BPM: — → ${exactWebBpm.toFixed(2)}`,
                detail: `Original BPM (${webRes.bpm} BPM${srcName}) found via web search.`,
                fixable: true,
              });
              proposedBeat = rebuiltBeat;
              proposedBeatBlob = rebuiltBlob;
              proposedBpm = exactWebBpm;
              proposedTrackBpm = exactWebBpm;
            }
          } else if (opts.bpmRestoreOnly && usableBeat && decodedBeat && currentBpm >= 42 && currentBpm < 88) {
            // DB-only half-BPM candidate (<88 BPM without audio or web confirmation): prepare sample-locked x2 restore
            // for user review (left unchecked in Authorize until confirmed or audio is attached)
            const doubledBeat = rescaleBeatDataOctave(decodedBeat, 2);
            const doubledBpm = Math.round(currentBpm * 2 * 1000) / 1000;
            issues.push({
              kind: 'half_bpm_error',
              severity: 'warn',
              label: `Suspected Half-BPM (×2): ${currentBpm.toFixed(2)} → ${doubledBpm.toFixed(2)}`,
              detail: `Stored BPM (${currentBpm.toFixed(2)}) is below 88 BPM (DB-only check without audio or web match). Attach audio to verify kicks automatically, or tick Fix to restore ×2 (${doubledBpm.toFixed(2)} BPM) keeping Beat 1 sample-locked.`,
              fixable: true,
            });
            proposedBeat = doubledBeat;
            proposedBeatBlob = encodeBeatData(doubledBeat);
            proposedBpm = doubledBpm;
            proposedTrackBpm = doubledBpm;
          } else if (!usableBeat && currentBpm > 0 && targetTotalSamples > 0) {
            // Fallback DB-only missing beatgrid repair from BPM + duration
            const fallbackBlob = buildBeatData(targetSr, targetTotalSamples, currentBpm, 0);
            proposedBeatBlob = fallbackBlob;
            proposedBeat = decodeBeatData(fallbackBlob);
            proposedBpm = currentBpm;
          }
        }
      }
    }

    // ---------------- Duration / Sample-Rate Sync & Waveform Checks ----------------
    if (opts.checkWaveform || opts.checkBeatgrid) {
      if (checkedWithAudio && trueDurationSec > 0) {
        const beatLenMismatch =
          usableBeat && decodedBeat && bdLenSec > 0 && Math.abs(bdLenSec - trueDurationSec) >= 0.5;
        const dbLenMismatch =
          dbTrackLenSec > 0 && Math.abs(dbTrackLenSec - trueDurationSec) >= 1.5;
        const tdLenMismatch =
          !decodedTrackData ||
          decodedTrackData.length <= 0 ||
          Math.abs(tdLenSec - trueDurationSec) >= 0.75;
        // Flag only real internal DB sample-rate disagreement (not OS 48kHz mixer resampling)
        const srMismatch = Boolean(
          (usableBeat && bdSr > 0 && Math.abs(bdSr - targetSr) >= 100) ||
            (decodedTrackData && tdSr > 0 && Math.abs(tdSr - targetSr) >= 100)
        );

        if (beatLenMismatch || dbLenMismatch || tdLenMismatch || srMismatch) {
          issues.push({
            kind: 'length_sr_mismatch',
            severity: 'warn',
            label: srMismatch ? 'DB Sample Rate / Length Mismatch' : 'Duration Mismatch',
            detail: `Audio ${trueDurationSec.toFixed(1)}s vs DB ${currentDurationSec.toFixed(1)}s @ ${sr}Hz (target ${targetSr}Hz)`,
            fixable: true,
          });
          proposedTrackDataBlob = buildTrackData(targetSr, targetTotalSamples);
          proposedLengthSec = Math.round(trueDurationSec);

          if (!gridLockProtected && !proposedBeatBlob && usableBeat && decodedBeat) {
            const srRatio = targetSr / (decodedBeat.sample_rate || sr);
            const scaled: BeatData = {
              ...decodedBeat,
              sample_rate: targetSr,
              length: targetTotalSamples,
              defaultGrid: decodedBeat.defaultGrid?.map((m) => ({
                ...m,
                beat: m.beat,
                pos: Math.round(m.pos * srRatio * 100) / 100,
              })),
              grid: decodedBeat.grid.map((m) => ({
                ...m,
                beat: m.beat,
                pos: Math.round(m.pos * srRatio * 100) / 100,
              })),
            };
            proposedBeat = scaled;
            proposedBeatBlob = encodeBeatData(scaled);
          }
        }
      }
    }

    if (opts.checkWaveform) {
      const rawOv = pd?.overviewWaveFormData;
      if (!rawOv || rawOv.length === 0) {
        issues.push({
          kind: 'missing_overview_waveform',
          severity: 'warn',
          label: 'Missing Overview Waveform',
          detail: checkedWithAudio
            ? 'No Engine DJ overviewWaveFormData stored — ready to generate from audio'
            : 'No Engine DJ overviewWaveFormData stored (attach audio folder to generate)',
          fixable: Boolean(checkedWithAudio && audioBands?.waveLow && audioBands?.waveMid && audioBands?.waveHigh),
        });
        if (
          checkedWithAudio &&
          audioBands?.waveLow &&
          audioBands?.waveMid &&
          audioBands?.waveHigh
        ) {
          proposedOverviewBlob = encodeOverviewWaveformData(
            audioBands.waveLow,
            audioBands.waveMid,
            audioBands.waveHigh,
            targetTotalSamples
          );
          if (!proposedTrackDataBlob) {
            proposedTrackDataBlob = buildTrackData(targetSr, targetTotalSamples);
          }
        }
      } else {
        const inflated = qUncompress(rawOv);
        if (!inflated.length) {
          issues.push({
            kind: 'corrupt_overview_waveform',
            severity: 'error',
            label: 'Corrupt Overview Waveform',
            detail: checkedWithAudio
              ? 'Stored overviewWaveFormData failed zlib decompression — ready to rebuild'
              : 'Stored overviewWaveFormData is unreadable (attach audio folder to rebuild)',
            fixable: Boolean(checkedWithAudio && audioBands?.waveLow && audioBands?.waveMid && audioBands?.waveHigh),
          });
          if (
            checkedWithAudio &&
            audioBands?.waveLow &&
            audioBands?.waveMid &&
            audioBands?.waveHigh
          ) {
            proposedOverviewBlob = encodeOverviewWaveformData(
              audioBands.waveLow,
              audioBands.waveMid,
              audioBands.waveHigh,
              targetTotalSamples
            );
          }
        } else if (decodedOverview && checkedWithAudio && trueDurationSec > 0) {
          const ovSr = tdSr || sr || targetSr;
          const ovDur = (decodedOverview.entries * decodedOverview.samplesPerEntry) / ovSr;
          let maxOvAmp = 0;
          for (let i = 0; i < decodedOverview.entries; i++) {
            const p = Math.max(
              decodedOverview.low[i] || 0,
              decodedOverview.mid[i] || 0,
              decodedOverview.high[i] || 0
            );
            if (p > maxOvAmp) maxOvAmp = p;
          }
          const spanOff = Math.abs(ovDur - trueDurationSec) > Math.max(1.5, trueDurationSec * 0.03);
          const flatDead = maxOvAmp < 0.02 && (audioBands?.full.some((v) => v > 0.02) ?? false);
          if (spanOff || flatDead) {
            issues.push({
              kind: 'waveform_span_mismatch',
              severity: 'warn',
              label: flatDead ? 'Flat/Blank Waveform Data' : 'Waveform Span Mismatch',
              detail: flatDead
                ? 'Database overview waveform is blank despite audible audio signal'
                : `Overview spans ${ovDur.toFixed(1)}s vs actual audio ${trueDurationSec.toFixed(1)}s`,
              fixable: Boolean(audioBands?.waveLow && audioBands?.waveMid && audioBands?.waveHigh),
            });
            if (audioBands?.waveLow && audioBands?.waveMid && audioBands?.waveHigh) {
              proposedOverviewBlob = encodeOverviewWaveformData(
                audioBands.waveLow,
                audioBands.waveMid,
                audioBands.waveHigh,
                targetTotalSamples
              );
            }
          }
        }
      }
    }

    // ---------------- Audio Musical Key Detection (Camelot Repair) ----------------
    if (opts.checkKey) {
      if (audioBuffer) {
        detectedKey = detectMusicalKeyFromAudio(audioBuffer);
      }
      const hasDbKey = t.key !== null && t.key !== undefined && t.key >= 0 && t.key < 24;
      if (!hasDbKey) {
        if (detectedKey) {
          proposedKey = detectedKey.keyIndex;
          issues.push({
            kind: 'missing_key',
            severity: 'warn',
            label: `Key Missing → ${detectedKey.camelot}`,
            detail: `Detected ${detectedKey.camelot} (${detectedKey.musicalName}) from audio (${Math.round(detectedKey.confidence * 100)}% confidence)`,
            fixable: true,
          });
        } else {
          issues.push({
            kind: 'missing_key',
            severity: 'info',
            label: 'Key Missing (DB)',
            detail: 'No Camelot/musical key saved in Engine DJ m.db (attach audio file to auto-detect)',
            fixable: false,
          });
        }
      } else if (detectedKey && detectedKey.keyIndex !== t.key && detectedKey.confidence >= 0.56) {
        const dbCamelot = keyName(t.key) || `#${t.key}`;
        proposedKey = detectedKey.keyIndex;
        issues.push({
          kind: 'key_mismatch',
          severity: 'warn',
          label: `Key ${dbCamelot} → ${detectedKey.camelot}`,
          detail: `Audio harmonic profile detected ${detectedKey.camelot} (${detectedKey.musicalName}, ${Math.round(detectedKey.confidence * 100)}% conf) vs DB ${dbCamelot}`,
          fixable: true,
        });
      }
    }

    // ---------------- Loudness (LUFS), Clipping & Dead-Silence Audit ----------------
    if (opts.checkLoudness && audioBuffer) {
      loudness = analyzeLoudnessAndSilence(audioBuffer);
      if (loudness.isQuiet) {
        issues.push({
          kind: 'loudness_quiet',
          severity: 'warn',
          label: `Quiet (${loudness.integratedLufs.toFixed(1)} LUFS)`,
          detail: `Integrated loudness ${loudness.integratedLufs.toFixed(1)} LUFS (Peak ${loudness.peakDbfs.toFixed(1)} dBFS) — may sound noticeably quieter than club tracks on decks`,
          fixable: false,
        });
      }
      if (loudness.isClipping) {
        issues.push({
          kind: 'loudness_clipping',
          severity: 'error',
          label: `Clipping (${loudness.peakDbfs.toFixed(1)} dBFS)`,
          detail: `${loudness.clippedSamples.toLocaleString()} clipped sample(s), max run ${loudness.maxConsecutiveClips}, loudness ${loudness.integratedLufs.toFixed(1)} LUFS`,
          fixable: false,
        });
      }
      if (loudness.hasLongLeadingSilence) {
        issues.push({
          kind: 'leading_silence',
          severity: 'warn',
          label: `Intro Silence ${loudness.leadingSilenceSec.toFixed(1)}s`,
          detail: `${loudness.leadingSilenceSec.toFixed(1)} seconds of dead air (<-55 dBFS) at start of audio before first transient`,
          fixable: false,
        });
      }
      if (loudness.hasLongTrailingSilence) {
        issues.push({
          kind: 'trailing_silence',
          severity: 'info',
          label: `Outro Silence ${loudness.trailingSilenceSec.toFixed(1)}s`,
          detail: `${loudness.trailingSilenceSec.toFixed(1)} seconds of silence at end of audio file`,
          fixable: false,
        });
      }
    }

    // Build proposed cue re-alignment blob if beatgrid changes and track has existing cues
    const { cues, bars: beforeCueBars, totalActive: cueCount } = cuesToPreviewTuples(
      pd?.quickCues || null,
      sr,
      decodedBeat
    );
    const effectiveProposedBeat = proposedBeat || decodedBeat;
    const proposedQuickCuesBlob =
      proposedBeatBlob && cueCount > 0
        ? buildRealignedQuickCuesBlob(
            pd?.quickCues || null,
            decodedBeat,
            effectiveProposedBeat,
            sr,
            targetSr
          )
        : null;
    const proposedCueInfo =
      proposedQuickCuesBlob && effectiveProposedBeat
        ? cuesToPreviewTuples(proposedQuickCuesBlob, targetSr, effectiveProposedBeat)
        : null;
    const proposedCueBars = proposedCueInfo ? proposedCueInfo.bars : beforeCueBars;

    const canApplyFix = Boolean(
      proposedBeatBlob ||
        proposedOverviewBlob ||
        proposedTrackDataBlob ||
        proposedTrackBpm ||
        proposedLengthSec ||
        proposedKey !== null
    );

    const fixableIssues = issues.filter((it) => it.fixable);
    const warnOrErrIssues = issues.filter((it) => it.severity === 'error' || it.severity === 'warn');
    const webBpmResult = webBpmById.get(t.id) || null;
    const isUnconfirmedDbOnlyWarn =
      !checkedWithAudio &&
      issues.length > 0 &&
      issues.every((i) => i.severity === 'warn' && i.kind === 'half_bpm_error');

    const status: AuditTrackResult['status'] =
      fixableIssues.length > 0 || warnOrErrIssues.length > 0
        ? 'needs_fix'
        : !checkedWithAudio && !webBpmResult?.found
        ? 'missing_audio'
        : 'ok';

    results.push({
      trackId: t.id,
      playlistOrder: idx + 1,
      title: t.title || t.filename || `Track #${t.id}`,
      artist: t.artist || '',
      hasAudio,
      checkedWithAudio,
      isBeatGridLocked: Boolean(t.isBeatGridLocked),
      status,
      issues,
      canApplyFix,
      currentBpm,
      proposedBpm,
      currentOriginMs,
      proposedOriginMs,
      phaseDeltaMs,
      currentDurationSec,
      proposedDurationSec: trueDurationSec,
      beforeBeat: decodedBeat,
      proposedBeat: effectiveProposedBeat,
      beforeBands,
      proposedBands: audioBands || beforeBands,
      beforeInfo: currentBeatInfo,
      proposedInfo: inspectBeatgrid(effectiveProposedBeat),
      cues,
      proposedCues: proposedCueInfo ? proposedCueInfo.cues : cues,
      beforeCueBars,
      proposedCueBars,
      cueCount,
      proposedBeatBlob,
      proposedOverviewBlob,
      proposedTrackDataBlob,
      proposedQuickCuesBlob,
      proposedLengthSec,
      proposedTrackBpm,
      currentKey: t.key ?? null,
      detectedKey,
      proposedKey,
      loudness,
      webBpm: webBpmResult,
      authorize:
        canApplyFix &&
        !isUnconfirmedDbOnlyWarn &&
        !(
          !checkedWithAudio &&
          webBpmResult?.found &&
          webBpmResult.confidence === 'low' &&
          issues.every((i) => i.kind === 'bpm_mismatch')
        ),
      authorizeSnapCues: opts.defaultSnapCues && Boolean(proposedQuickCuesBlob),
    });

    if (idx % 3 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  if (progress) progress(total, total, 'Scan complete');
  return results;
}

export function applyAuthorizedAuditFixes(
  lib: EngineLibrary,
  results: AuditTrackResult[]
): {
  updatedTracks: number;
  beatGridsFixed: number;
  waveformsFixed: number;
  lengthsSynced: number;
  cuesRealigned: number;
  keysFixed: number;
  backup: string | null;
} {
  const authorized = results.filter((r) => r.authorize && r.canApplyFix);
  if (!authorized.length) {
    return {
      updatedTracks: 0,
      beatGridsFixed: 0,
      waveformsFixed: 0,
      lengthsSynced: 0,
      cuesRealigned: 0,
      keysFixed: 0,
      backup: null,
    };
  }

  const backup = lib.backup(`Beatgrid, Waveform & Key Audit (${authorized.length} tracks)`);
  const payloadMap = new Map<
    number,
    {
      beatData?: Uint8Array | null;
      overviewWaveFormData?: Uint8Array | null;
      trackData?: Uint8Array | null;
      quickCues?: Uint8Array | null;
      bpm?: number | null;
      lengthSec?: number | null;
      key?: number | null;
    }
  >();

  for (const r of authorized) {
    payloadMap.set(r.trackId, {
      beatData: r.proposedBeatBlob,
      overviewWaveFormData: r.proposedOverviewBlob,
      trackData: r.proposedTrackDataBlob,
      quickCues: r.authorizeSnapCues ? r.proposedQuickCuesBlob : null,
      bpm: r.proposedTrackBpm,
      lengthSec: r.proposedLengthSec,
      key: r.proposedKey,
    });
  }

  const res = lib.applyBeatgridWaveformFixes(payloadMap);
  return { ...res, backup };
}

export async function applyAuthorizedAuditFixesAsync(
  lib: EngineLibrary,
  results: AuditTrackResult[],
  progress?: (done: number, total: number, detail: string) => void
): Promise<{
  updatedTracks: number;
  beatGridsFixed: number;
  waveformsFixed: number;
  lengthsSynced: number;
  cuesRealigned: number;
  keysFixed: number;
  backup: string | null;
}> {
  const authorized = results.filter((r) => r.authorize && r.canApplyFix);
  if (!authorized.length) {
    return {
      updatedTracks: 0,
      beatGridsFixed: 0,
      waveformsFixed: 0,
      lengthsSynced: 0,
      cuesRealigned: 0,
      keysFixed: 0,
      backup: null,
    };
  }

  const totalSteps = authorized.length + 2;
  progress?.(0, totalSteps, 'Creating safety backup of Engine DJ m.db...');
  await new Promise((r) => setTimeout(r, 12));

  const backup = lib.backup(`Beatgrid, Waveform & Key Audit (${authorized.length} tracks)`);
  let updatedTracks = 0;
  let beatGridsFixed = 0;
  let waveformsFixed = 0;
  let lengthsSynced = 0;
  let cuesRealigned = 0;
  let keysFixed = 0;

  const chunkSize = authorized.length <= 12 ? 1 : 3;
  for (let i = 0; i < authorized.length; i += chunkSize) {
    const chunk = authorized.slice(i, i + chunkSize);
    const payloadMap = new Map<
      number,
      {
        beatData?: Uint8Array | null;
        overviewWaveFormData?: Uint8Array | null;
        trackData?: Uint8Array | null;
        quickCues?: Uint8Array | null;
        bpm?: number | null;
        lengthSec?: number | null;
        key?: number | null;
      }
    >();

    for (const r of chunk) {
      payloadMap.set(r.trackId, {
        beatData: r.proposedBeatBlob,
        overviewWaveFormData: r.proposedOverviewBlob,
        trackData: r.proposedTrackDataBlob,
        quickCues: r.authorizeSnapCues ? r.proposedQuickCuesBlob : null,
        bpm: r.proposedTrackBpm,
        lengthSec: r.proposedLengthSec,
        key: r.proposedKey,
      });
    }

    const res = lib.applyBeatgridWaveformFixes(payloadMap);
    updatedTracks += res.updatedTracks;
    beatGridsFixed += res.beatGridsFixed;
    waveformsFixed += res.waveformsFixed;
    lengthsSynced += res.lengthsSynced;
    cuesRealigned += res.cuesRealigned;
    keysFixed += res.keysFixed;

    const doneCount = Math.min(authorized.length, i + chunk.length);
    const lastTrack = chunk[chunk.length - 1];
    progress?.(
      doneCount + 1,
      totalSteps,
      `Fixing ${doneCount}/${authorized.length}: ${lastTrack.title || 'Track'}`
    );
    await new Promise((r) => setTimeout(r, 10));
  }

  progress?.(authorized.length + 1, totalSteps, 'Saving updated Engine DJ m.db to disk...');
  return {
    updatedTracks,
    beatGridsFixed,
    waveformsFixed,
    lengthsSynced,
    cuesRealigned,
    keysFixed,
    backup,
  };
}

/**
 * Builds or updates an AuditTrackResult with an exact sample-locked ×2 or ÷2 BPM octave
 * restoration (keeping Beat 1 at the identical audio sample while doubling/halving BPM).
 */
export function buildOctaveBpmOverrideResult(
  lib: EngineLibrary,
  track: TrackRow,
  factor: 2 | 0.5,
  existing?: AuditTrackResult | null,
  playlistOrder = 1,
  options?: {
    respectBeatgridLock?: boolean;
    hasAudio?: boolean;
    defaultSnapCues?: boolean;
  }
): AuditTrackResult | null {
  if (track.isBeatGridLocked && options?.respectBeatgridLock !== false) {
    return null;
  }

  const pd = lib.performanceData(track.id);
  const decodedBeat =
    existing?.beforeBeat ||
    (pd?.beatData && pd.beatData.length > 0 ? decodeBeatData(pd.beatData) : null);
  const decodedTrackData = pd?.trackData ? decodeTrackData(pd.trackData) : null;

  const sr =
    (decodedBeat?.sample_rate && decodedBeat.sample_rate > 0
      ? decodedBeat.sample_rate
      : decodedTrackData?.sample_rate) ||
    track.sample_rate ||
    44100;

  const baseBeat = existing?.proposedBeat || decodedBeat;
  const usableBeat = Boolean(baseBeat && baseBeat.grid && baseBeat.grid.length >= 2);
  const baseInfo = inspectBeatgrid(baseBeat);
  const currentBeatInfo = existing?.beforeInfo || inspectBeatgrid(decodedBeat);
  const currentBpm =
    existing?.currentBpm ||
    (currentBeatInfo.exactAvgBpm > 0
      ? currentBeatInfo.exactAvgBpm
      : track.bpmAnalyzed > 0
      ? track.bpmAnalyzed
      : 0);

  const activeBpm = baseInfo.exactAvgBpm > 0 ? baseInfo.exactAvgBpm : currentBpm;
  if (activeBpm <= 20) return null;

  const nextBpm = Math.round(activeBpm * factor * 1000) / 1000;
  if (nextBpm < 40 || nextBpm > 250) return null;

  const dbTrackLenSec = trackDbLengthSec(track);
  const bdLenSec = baseBeat && baseBeat.length > 0 ? baseBeat.length / sr : 0;
  const tdLenSec =
    decodedTrackData && decodedTrackData.length > 0
      ? decodedTrackData.length / (decodedTrackData.sample_rate || sr)
      : 0;
  const durationSec = existing?.proposedDurationSec || bdLenSec || tdLenSec || dbTrackLenSec || 0;
  const totalSamples =
    baseBeat && baseBeat.length > 0 ? baseBeat.length : Math.round(durationSec * sr);

  const nextBeat: BeatData =
    usableBeat && baseBeat
      ? rescaleBeatDataOctave(baseBeat, factor)
      : decodeBeatData(buildBeatData(sr, totalSamples, nextBpm, 0));
  const nextInfo = inspectBeatgrid(nextBeat);
  const nextBpmExact = nextInfo.exactAvgBpm || nextBpm;
  const nextBeatBlob = encodeBeatData(nextBeat);

  const currentOriginMs =
    existing?.currentOriginMs ??
    (decodedBeat && decodedBeat.grid && decodedBeat.grid.length >= 2
      ? Math.round((fluidBeatToSample(decodedBeat, 0) / sr) * 1000)
      : 0);
  const nextOriginMs = Math.round((fluidBeatToSample(nextBeat, 0) / sr) * 1000);

  const isRevertToCurrent = currentBpm > 0 && Math.abs(nextBpmExact - currentBpm) < 0.05;
  const filteredIssues = (existing?.issues || []).filter(
    (iss) =>
      iss.kind !== 'half_bpm_error' &&
      iss.kind !== 'double_bpm_error' &&
      iss.kind !== 'bpm_mismatch'
  );

  if (!isRevertToCurrent) {
    filteredIssues.unshift({
      kind: factor === 2 ? 'half_bpm_error' : 'double_bpm_error',
      severity: 'error',
      label:
        factor === 2
          ? `Restore BPM (×2): ${currentBpm.toFixed(2)} → ${nextBpmExact.toFixed(2)}`
          : `Adjust BPM (÷2): ${currentBpm.toFixed(2)} → ${nextBpmExact.toFixed(2)}`,
      detail: `Sample-locked octave restore (${factor === 2 ? '×2' : '÷2'}) from ${currentBpm.toFixed(2)} to ${nextBpmExact.toFixed(2)} BPM while keeping Beat 1 at ${nextOriginMs}ms.`,
      fixable: true,
    });
  }

  const decodedOverview =
    !existing && pd?.overviewWaveFormData
      ? decodeOverviewWaveformData(pd.overviewWaveFormData)
      : null;
  const dbOverviewBands =
    existing?.beforeBands ||
    (decodedOverview ? energy.bandsFromOverviewWaveform(decodedOverview, sr, durationSec) : null);

  const cueInfo = existing
    ? { cues: existing.cues, bars: existing.beforeCueBars, totalActive: existing.cueCount }
    : cuesToPreviewTuples(pd?.quickCues || null, sr, decodedBeat);

  const effectiveProposedBeat = isRevertToCurrent ? decodedBeat : nextBeat;
  const proposedQuickCuesBlob =
    !isRevertToCurrent && cueInfo.totalActive > 0
      ? buildRealignedQuickCuesBlob(
          pd?.quickCues || null,
          decodedBeat,
          effectiveProposedBeat,
          sr,
          sr
        )
      : null;
  const proposedCueInfo =
    proposedQuickCuesBlob && effectiveProposedBeat
      ? cuesToPreviewTuples(proposedQuickCuesBlob, sr, effectiveProposedBeat)
      : effectiveProposedBeat && cueInfo.totalActive > 0
      ? cuesToPreviewTuples(pd?.quickCues || null, sr, effectiveProposedBeat)
      : null;

  const canApply =
    !isRevertToCurrent ||
    Boolean(
      existing?.proposedOverviewBlob ||
        existing?.proposedTrackDataBlob ||
        existing?.proposedLengthSec ||
        (existing && existing.proposedKey !== null)
    );

  return {
    trackId: track.id,
    playlistOrder: existing?.playlistOrder ?? playlistOrder,
    title: existing?.title || track.title || track.filename || `Track #${track.id}`,
    artist: existing?.artist || track.artist || '',
    hasAudio: existing?.hasAudio ?? Boolean(options?.hasAudio),
    checkedWithAudio: existing?.checkedWithAudio ?? false,
    isBeatGridLocked: Boolean(track.isBeatGridLocked),
    status: filteredIssues.length > 0 ? 'needs_fix' : 'ok',
    issues: filteredIssues,
    canApplyFix: canApply,
    currentBpm,
    proposedBpm: isRevertToCurrent ? currentBpm : nextBpmExact,
    currentOriginMs,
    proposedOriginMs: nextOriginMs,
    phaseDeltaMs: existing?.phaseDeltaMs ?? 0,
    currentDurationSec: existing?.currentDurationSec || durationSec,
    proposedDurationSec: durationSec,
    beforeBeat: decodedBeat,
    proposedBeat: effectiveProposedBeat,
    beforeBands: dbOverviewBands,
    proposedBands: existing?.proposedBands || dbOverviewBands,
    beforeInfo: currentBeatInfo,
    proposedInfo: isRevertToCurrent ? currentBeatInfo : nextInfo,
    cues: cueInfo.cues,
    proposedCues: proposedCueInfo ? proposedCueInfo.cues : cueInfo.cues,
    beforeCueBars: cueInfo.bars,
    proposedCueBars: proposedCueInfo ? proposedCueInfo.bars : cueInfo.bars,
    cueCount: cueInfo.totalActive,
    proposedBeatBlob: isRevertToCurrent ? null : nextBeatBlob,
    proposedOverviewBlob: existing?.proposedOverviewBlob ?? null,
    proposedTrackDataBlob: existing?.proposedTrackDataBlob ?? null,
    proposedQuickCuesBlob,
    proposedLengthSec: existing?.proposedLengthSec ?? null,
    proposedTrackBpm: isRevertToCurrent ? null : nextBpmExact,
    currentKey: existing?.currentKey ?? (track.key ?? null),
    detectedKey: existing?.detectedKey ?? null,
    proposedKey: existing?.proposedKey ?? null,
    loudness: existing?.loudness ?? null,
    webBpm: existing?.webBpm ?? null,
    authorize: canApply,
    authorizeSnapCues:
      Boolean(proposedQuickCuesBlob) &&
      (existing?.authorizeSnapCues ?? Boolean(options?.defaultSnapCues)),
  };
}

/**
 * Builds or updates an AuditTrackResult from a Web Original BPM lookup result.
 * Uses exact sample-locked ×2 / ÷2 rescaling when the web BPM is an octave multiple of
 * the current BPM, or rebuilds the grid anchored to Beat 1 when it's a different tempo.
 */
export function buildWebBpmOverrideResult(
  lib: EngineLibrary,
  track: TrackRow,
  webRes: WebBpmResult,
  existing?: AuditTrackResult | null,
  playlistOrder = 1,
  options?: {
    respectBeatgridLock?: boolean;
    hasAudio?: boolean;
    defaultSnapCues?: boolean;
    forceApply?: boolean;
    audioBuffer?: AudioBuffer;
  }
): AuditTrackResult {
  const locked = Boolean(track.isBeatGridLocked && options?.respectBeatgridLock !== false);
  const pd = lib.performanceData(track.id);
  const decodedBeat =
    existing?.beforeBeat ||
    (pd?.beatData && pd.beatData.length > 0 ? decodeBeatData(pd.beatData) : null);
  const decodedTrackData = pd?.trackData ? decodeTrackData(pd.trackData) : null;

  const sr =
    (decodedBeat?.sample_rate && decodedBeat.sample_rate > 0
      ? decodedBeat.sample_rate
      : decodedTrackData?.sample_rate) ||
    track.sample_rate ||
    44100;

  const baseBeat = existing?.proposedBeat || decodedBeat;
  const usableBeat = Boolean(baseBeat && baseBeat.grid && baseBeat.grid.length >= 2);
  const currentBeatInfo = existing?.beforeInfo || inspectBeatgrid(decodedBeat);
  const currentBpm =
    existing?.currentBpm ||
    (currentBeatInfo.exactAvgBpm > 0
      ? currentBeatInfo.exactAvgBpm
      : track.bpmAnalyzed > 0
      ? track.bpmAnalyzed
      : 0);

  const dbTrackLenSec = trackDbLengthSec(track);
  const bdLenSec = baseBeat && baseBeat.length > 0 ? baseBeat.length / sr : 0;
  const tdLenSec =
    decodedTrackData && decodedTrackData.length > 0
      ? decodedTrackData.length / (decodedTrackData.sample_rate || sr)
      : 0;
  const durationSec = existing?.proposedDurationSec || bdLenSec || tdLenSec || dbTrackLenSec || 0;
  const totalSamples =
    baseBeat && baseBeat.length > 0 ? baseBeat.length : Math.round(durationSec * sr);

  const currentOriginSample =
    decodedBeat && decodedBeat.grid && decodedBeat.grid.length >= 2
      ? Math.max(0, Math.round(fluidBeatToSample(decodedBeat, 0)))
      : 0;
  const currentOriginMs = existing?.currentOriginMs ?? Math.round((currentOriginSample / sr) * 1000);

  const decodedOverview =
    !existing && pd?.overviewWaveFormData
      ? decodeOverviewWaveformData(pd.overviewWaveFormData)
      : null;
  const dbOverviewBands =
    existing?.beforeBands ||
    (decodedOverview ? energy.bandsFromOverviewWaveform(decodedOverview, sr, durationSec) : null);
  const cueInfo = existing
    ? { cues: existing.cues, bars: existing.beforeCueBars, totalActive: existing.cueCount }
    : cuesToPreviewTuples(pd?.quickCues || null, sr, decodedBeat);

  const baseIssues = (existing?.issues || []).filter(
    (iss) =>
      iss.kind !== 'half_bpm_error' &&
      iss.kind !== 'double_bpm_error' &&
      iss.kind !== 'bpm_mismatch'
  );

  if (!webRes.found || !webRes.bpm) {
    return {
      trackId: track.id,
      playlistOrder: existing?.playlistOrder ?? playlistOrder,
      title: existing?.title || track.title || track.filename || `Track #${track.id}`,
      artist: existing?.artist || track.artist || '',
      hasAudio: existing?.hasAudio ?? Boolean(options?.hasAudio),
      checkedWithAudio: existing?.checkedWithAudio ?? false,
      isBeatGridLocked: Boolean(track.isBeatGridLocked),
      status: existing?.status ?? (options?.hasAudio ? 'ok' : 'missing_audio'),
      issues: existing?.issues ?? [],
      canApplyFix: existing?.canApplyFix ?? false,
      currentBpm,
      proposedBpm: existing?.proposedBpm ?? currentBpm,
      currentOriginMs,
      proposedOriginMs: existing?.proposedOriginMs ?? currentOriginMs,
      phaseDeltaMs: existing?.phaseDeltaMs ?? 0,
      currentDurationSec: existing?.currentDurationSec || durationSec,
      proposedDurationSec: durationSec,
      beforeBeat: decodedBeat,
      proposedBeat: existing?.proposedBeat ?? decodedBeat,
      beforeBands: dbOverviewBands,
      proposedBands: existing?.proposedBands || dbOverviewBands,
      beforeInfo: currentBeatInfo,
      proposedInfo: existing?.proposedInfo ?? currentBeatInfo,
      cues: cueInfo.cues,
      proposedCues: existing?.proposedCues ?? cueInfo.cues,
      beforeCueBars: cueInfo.bars,
      proposedCueBars: existing?.proposedCueBars ?? cueInfo.bars,
      cueCount: cueInfo.totalActive,
      proposedBeatBlob: existing?.proposedBeatBlob ?? null,
      proposedOverviewBlob: existing?.proposedOverviewBlob ?? null,
      proposedTrackDataBlob: existing?.proposedTrackDataBlob ?? null,
      proposedQuickCuesBlob: existing?.proposedQuickCuesBlob ?? null,
      proposedLengthSec: existing?.proposedLengthSec ?? null,
      proposedTrackBpm: existing?.proposedTrackBpm ?? null,
      currentKey: existing?.currentKey ?? (track.key ?? null),
      detectedKey: existing?.detectedKey ?? null,
      proposedKey: existing?.proposedKey ?? null,
      loudness: existing?.loudness ?? null,
      webBpm: webRes,
      authorize: existing?.authorize ?? false,
      authorizeSnapCues: existing?.authorizeSnapCues ?? false,
    };
  }

  const targetBpm = webRes.bpm;
  const srcName = webRes.sources[0]?.title ? ` (${webRes.sources[0].title})` : '';
  const ratio = currentBpm > 20 ? targetBpm / currentBpm : 0;
  const isHalf = currentBpm > 20 && Math.abs(ratio - 2) <= 0.05;
  const isDouble = currentBpm > 20 && Math.abs(ratio - 0.5) <= 0.05;
  const isAlreadyMatching =
    !options?.forceApply && currentBpm > 20 && Math.abs(targetBpm - currentBpm) < 0.75;

  if (locked || isAlreadyMatching || totalSamples <= 0) {
    if (locked && !isAlreadyMatching) {
      if (!baseIssues.some((i) => i.kind === 'locked_beatgrid')) {
        baseIssues.unshift({
          kind: 'locked_beatgrid',
          severity: 'info',
          label: `Locked (Web: ${targetBpm} BPM)`,
          detail: `Web lists ${targetBpm} BPM${srcName} vs locked DB ${currentBpm.toFixed(2)} BPM — unlock beatgrid first to apply.`,
          fixable: false,
        });
      }
    }
    return {
      trackId: track.id,
      playlistOrder: existing?.playlistOrder ?? playlistOrder,
      title: existing?.title || track.title || track.filename || `Track #${track.id}`,
      artist: existing?.artist || track.artist || '',
      hasAudio: existing?.hasAudio ?? Boolean(options?.hasAudio),
      checkedWithAudio: existing?.checkedWithAudio ?? false,
      isBeatGridLocked: Boolean(track.isBeatGridLocked),
      status: baseIssues.some((i) => i.severity === 'error' || i.severity === 'warn') ? 'needs_fix' : 'ok',
      issues: baseIssues,
      canApplyFix: Boolean(
        existing?.proposedOverviewBlob ||
          existing?.proposedTrackDataBlob ||
          existing?.proposedLengthSec ||
          (existing && existing.proposedKey !== null)
      ),
      currentBpm,
      proposedBpm: currentBpm,
      currentOriginMs,
      proposedOriginMs: currentOriginMs,
      phaseDeltaMs: existing?.phaseDeltaMs ?? 0,
      currentDurationSec: existing?.currentDurationSec || durationSec,
      proposedDurationSec: durationSec,
      beforeBeat: decodedBeat,
      proposedBeat: decodedBeat,
      beforeBands: dbOverviewBands,
      proposedBands: existing?.proposedBands || dbOverviewBands,
      beforeInfo: currentBeatInfo,
      proposedInfo: currentBeatInfo,
      cues: cueInfo.cues,
      proposedCues: cueInfo.cues,
      beforeCueBars: cueInfo.bars,
      proposedCueBars: cueInfo.bars,
      cueCount: cueInfo.totalActive,
      proposedBeatBlob: null,
      proposedOverviewBlob: existing?.proposedOverviewBlob ?? null,
      proposedTrackDataBlob: existing?.proposedTrackDataBlob ?? null,
      proposedQuickCuesBlob: null,
      proposedLengthSec: existing?.proposedLengthSec ?? null,
      proposedTrackBpm: null,
      currentKey: existing?.currentKey ?? (track.key ?? null),
      detectedKey: existing?.detectedKey ?? null,
      proposedKey: existing?.proposedKey ?? null,
      loudness: existing?.loudness ?? null,
      webBpm: webRes,
      authorize: false,
      authorizeSnapCues: false,
    };
  }

  let nextBeat: BeatData;
  let nextBeatBlob: Uint8Array;
  let phaseLockedToAudio = false;
  if (isHalf && usableBeat && baseBeat) {
    nextBeat = rescaleBeatDataOctave(baseBeat, 2);
    nextBeatBlob = encodeBeatData(nextBeat);
  } else if (isDouble && usableBeat && baseBeat) {
    nextBeat = rescaleBeatDataOctave(baseBeat, 0.5);
    nextBeatBlob = encodeBeatData(nextBeat);
  } else if (options?.audioBuffer) {
    const workingBase: BeatData =
      usableBeat && baseBeat
        ? { ...baseBeat, sample_rate: sr, length: totalSamples }
        : { sample_rate: sr, length: totalSamples, grid: [] };
    nextBeat = phaseLockTargetBpmToAudio(options.audioBuffer, workingBase, targetBpm);
    nextBeatBlob = encodeBeatData(nextBeat);
    phaseLockedToAudio = true;
  } else {
    nextBeatBlob = buildBeatData(sr, totalSamples, targetBpm, currentOriginSample);
    nextBeat = decodeBeatData(nextBeatBlob);
  }

  const nextInfo = inspectBeatgrid(nextBeat);
  const nextBpmExact = nextInfo.exactAvgBpm || targetBpm;
  const nextOriginMs = Math.round((fluidBeatToSample(nextBeat, 0) / sr) * 1000);

  baseIssues.unshift({
    kind: isHalf ? 'half_bpm_error' : isDouble ? 'double_bpm_error' : 'bpm_mismatch',
    severity: isHalf || isDouble || webRes.confidence === 'high' ? 'error' : 'warn',
    label: isHalf
      ? `Half-BPM (Web ×2): ${currentBpm.toFixed(2)} → ${nextBpmExact.toFixed(2)}`
      : isDouble
      ? `Double-BPM (Web ÷2): ${currentBpm.toFixed(2)} → ${nextBpmExact.toFixed(2)}`
      : `Web BPM: ${currentBpm > 0 ? currentBpm.toFixed(2) : '—'} → ${nextBpmExact.toFixed(2)}`,
    detail: isHalf
      ? `Web original BPM is ${targetBpm} BPM${srcName} (DB was halved at ${currentBpm.toFixed(2)}) — sample-locked ×2 restore ready.`
      : isDouble
      ? `Web original BPM is ${targetBpm} BPM${srcName} (DB was doubled at ${currentBpm.toFixed(2)}) — sample-locked ÷2 restore ready.`
      : phaseLockedToAudio
      ? `Original published BPM found on web: ${targetBpm} BPM${srcName} — Beat 1 phase-locked to audio kick at ${nextOriginMs}ms.`
      : `Original published BPM found on web: ${targetBpm} BPM${srcName} (Beat 1 anchored at ${nextOriginMs}ms).`,
    fixable: true,
  });

  const proposedQuickCuesBlob =
    cueInfo.totalActive > 0
      ? buildRealignedQuickCuesBlob(pd?.quickCues || null, decodedBeat, nextBeat, sr, sr)
      : null;
  const proposedCueInfo =
    proposedQuickCuesBlob
      ? cuesToPreviewTuples(proposedQuickCuesBlob, sr, nextBeat)
      : cueInfo.totalActive > 0
      ? cuesToPreviewTuples(pd?.quickCues || null, sr, nextBeat)
      : null;

  return {
    trackId: track.id,
    playlistOrder: existing?.playlistOrder ?? playlistOrder,
    title: existing?.title || track.title || track.filename || `Track #${track.id}`,
    artist: existing?.artist || track.artist || '',
    hasAudio: existing?.hasAudio ?? Boolean(options?.hasAudio),
    checkedWithAudio: existing?.checkedWithAudio ?? false,
    isBeatGridLocked: Boolean(track.isBeatGridLocked),
    status: 'needs_fix',
    issues: baseIssues,
    canApplyFix: true,
    currentBpm,
    proposedBpm: nextBpmExact,
    currentOriginMs,
    proposedOriginMs: nextOriginMs,
    phaseDeltaMs: existing?.phaseDeltaMs ?? 0,
    currentDurationSec: existing?.currentDurationSec || durationSec,
    proposedDurationSec: durationSec,
    beforeBeat: decodedBeat,
    proposedBeat: nextBeat,
    beforeBands: dbOverviewBands,
    proposedBands: existing?.proposedBands || dbOverviewBands,
    beforeInfo: currentBeatInfo,
    proposedInfo: nextInfo,
    cues: cueInfo.cues,
    proposedCues: proposedCueInfo ? proposedCueInfo.cues : cueInfo.cues,
    beforeCueBars: cueInfo.bars,
    proposedCueBars: proposedCueInfo ? proposedCueInfo.bars : cueInfo.bars,
    cueCount: cueInfo.totalActive,
    proposedBeatBlob: nextBeatBlob,
    proposedOverviewBlob: existing?.proposedOverviewBlob ?? null,
    proposedTrackDataBlob: existing?.proposedTrackDataBlob ?? null,
    proposedQuickCuesBlob,
    proposedLengthSec: existing?.proposedLengthSec ?? null,
    proposedTrackBpm: nextBpmExact,
    currentKey: existing?.currentKey ?? (track.key ?? null),
    detectedKey: existing?.detectedKey ?? null,
    proposedKey: existing?.proposedKey ?? null,
    loudness: existing?.loudness ?? null,
    webBpm: webRes,
    authorize: isHalf || isDouble || webRes.confidence !== 'low' || Boolean(options?.forceApply),
    authorizeSnapCues:
      Boolean(proposedQuickCuesBlob) &&
      (existing?.authorizeSnapCues ?? Boolean(options?.defaultSnapCues)),
  };
}



