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

export type AuditIssueKind =
  | 'missing_beatgrid'
  | 'bpm_mismatch'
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

    const oldOriginSec =
      oldBeat && oldBeat.grid.length >= 2
        ? fluidBeatToSample(oldBeat, 0) / oldSr
        : 0;
    const newOriginSec = fluidBeatToSample(newBeat, 0) / newSr;
    const phaseShiftSec = newOriginSec - oldOriginSec;

    let anyChanged = false;
    const updated = cues.map((c) => {
      if (c.pos === undefined || c.pos === null || c.pos < 0) return c;
      let targetPos = c.pos;
      if (oldBeat && oldBeat.grid.length >= 2) {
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
      if (oldBeat && oldBeat.grid.length >= 2) {
        const mBeat = fluidSampleToBeat(oldBeat, main);
        nextMain = autocue.snapPosFluid(newBeat, fluidBeatToSample(newBeat, mBeat), 'beat');
      } else {
        nextMain = Math.max(0, Math.round((main / oldSr + phaseShiftSec) * newSr));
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

  for (let idx = 0; idx < tracks.length; idx++) {
    if (shouldStop && shouldStop()) break;
    const t = tracks[idx];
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

          // Full-rate 44.1/48kHz zero-lag step-flux analysis (exact transient timing + multi-harmonic BPM + Tukey IRLS regression)
          const beatRes = audioBuffer
            ? analyzeFluidBeatgridFromAudio(audioBuffer, workingBaseBeat, hintBpm, true)
            : analyzeFluidBeatgridFromEnvelope(
                audioBands!.tempoFps!,
                audioBands!.tempoEnv!,
                workingBaseBeat,
                hintBpm,
                audioBands!.tempoLowEnv,
                true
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
            if (usableBeat && (reasons?.bpmError || reasons?.driftError)) {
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

            proposedBeat = beatRes.beatData;
            proposedBeatBlob = encodeBeatData(beatRes.beatData);
            proposedBpm = candBpm;
            proposedOriginMs = candOriginMs;
            phaseDeltaMs = reasons?.halfBeatOff
              ? Math.round(spbMs / 2)
              : displayPhaseMs;
            proposedTrackBpm = candBpm;
          } else if (usableBeat && exM) {
            phaseDeltaMs = measuredPhaseMs;
          }
        } else if (!usableBeat && currentBpm > 0 && targetTotalSamples > 0) {
          // Fallback DB-only missing beatgrid repair from BPM + duration
          const fallbackBlob = buildBeatData(targetSr, targetTotalSamples, currentBpm, 0);
          proposedBeatBlob = fallbackBlob;
          proposedBeat = decodeBeatData(fallbackBlob);
          proposedBpm = currentBpm;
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
    const status: AuditTrackResult['status'] =
      fixableIssues.length > 0 || warnOrErrIssues.length > 0
        ? 'needs_fix'
        : !checkedWithAudio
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
      authorize: canApplyFix,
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

