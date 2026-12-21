/**
 * Port of autocue_app.py cue plan building, Camelot key naming,
 * existing cue counting, and track cue preview extraction.
 */

import {
  BeatData,
  EngineLibrary,
  PerformanceRow,
  TrackRow,
  decodeBeatData,
  decodeLoops,
  decodeQuickCues,
  encodeBeatData,
  encodeLoops,
  encodeQuickCues,
} from './engineLib';
import * as autocue from './autocue';
import * as energy from './energy';
import { AppSettings } from './settingsStore';
import { styleCues } from './styleLearner';
import { analyzeFluidBeatgridFromEnvelope, inspectBeatgrid } from './djayPro';
import { resolveGenreCueProfile } from './genreCueProfiles';
import { loadMemoryCuesMap } from './memoryCuesStore';

export const MODES = [
  'arrangement',
  'djay_tracksense',
  'structure',
  'mik',
  'rekordbox',
  'serato',
  'djay',
  'engine',
  'phrases',
  'thirds',
  'intro_outro',
] as const;

export const MODE_LABELS = [
  'DJ Arrangement (named mix points)',
  'djay Pro 6 (TrackSense + Fluid Grid)',
  'Song Structure (intro/drop/groove...)',
  'Mixed In Key 11',
  'rekordbox',
  'Serato DJ',
  'djay Pro',
  'Engine DJ',
  'phrases',
  'thirds',
  'intro_outro',
] as const;

// Camelot wheel 0..23
export const KEY_NAMES: string[] = Array.from({ length: 24 }, (_, idx) => {
  const num = Math.floor(idx / 2) + 1;
  const letter = idx % 2 === 0 ? 'A' : 'B';
  return `${num}${letter}`;
});

export function keyName(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '';
  const v = Math.trunc(Number(value));
  if (v >= 0 && v < KEY_NAMES.length) return KEY_NAMES[v];
  return '';
}

export type CamelotMatchKind = 'exact' | 'harmonic' | 'relative';

export function camelotRelation(
  keyA: number | null | undefined,
  keyB: number | null | undefined
): CamelotMatchKind | null {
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

export function trackEnergyRating(bands?: energy.BandCurves | null): number | null {
  if (!bands || !bands.full.length) return null;
  const n = bands.full.length;
  const arrayMax = (arr: number[]): number => {
    let m = 0;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] > m) m = arr[i];
    }
    return m;
  };
  const peak = arrayMax(bands.full);
  if (peak <= 0) return null;
  const normFull = bands.full.map((v) => v / peak);
  const lowPeak = bands.low.length ? arrayMax(bands.low) : 0;
  const highPeak = bands.high.length ? arrayMax(bands.high) : 0;
  const normLow = lowPeak > 0 ? bands.low.map((v) => v / lowPeak) : [];
  const normHigh = highPeak > 0 ? bands.high.map((v) => v / highPeak) : [];

  let sum = 0;
  let lowSum = 0;
  let highSum = 0;
  for (let i = 0; i < n; i++) {
    sum += normFull[i];
    if (normLow.length) lowSum += normLow[i];
    if (normHigh.length) highSum += normHigh[i];
  }
  const avgFull = sum / n;
  const avgLow = normLow.length ? lowSum / normLow.length : avgFull;
  const avgHigh = normHigh.length ? highSum / normHigh.length : avgFull;
  const score = avgFull * 0.45 + avgLow * 0.35 + avgHigh * 0.2;
  return Math.max(1, Math.min(10, Math.round(score * 14)));
}

export function fmtTime(ms: number): string {
  if (!ms || ms < 0) return '0:00';
  const s = Math.floor(ms / 1000);
  if (s >= 3600) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export function existingCueCount(pd: PerformanceRow | null | undefined): number {
  if (!pd || !pd.quickCues) return 0;
  try {
    const { cues } = decodeQuickCues(pd.quickCues);
    return cues.filter((c) => c.pos !== undefined && c.pos !== null && c.pos >= 0).length;
  } catch {
    return 0;
  }
}

export type CuePreviewTuple = [string, number, [number, number, number, number], number];

export function trackCuePreview(
  lib: EngineLibrary | null,
  track: TrackRow | null
): { cues: CuePreviewTuple[]; length: number; bars: (number | null)[] } {
  if (!lib || !track) return { cues: [], length: 0.0, bars: [] };
  const pd = lib.performanceData(track.id);
  let sr = track.sample_rate || 44100.0;
  let length = 0.0;
  let beat = null;
  if (pd && pd.beatData) {
    try {
      beat = decodeBeatData(pd.beatData);
      if (beat.sample_rate) sr = beat.sample_rate;
    } catch {
      beat = null;
    }
  }
  if (beat && beat.length) {
    length = beat.length / sr;
  }
  if (!length && track.length) {
    length = track.length > 1e5 ? track.length / 1e7 : track.length;
  }
  if (!pd || !pd.quickCues) return { cues: [], length, bars: [] };

  try {
    const { cues } = decodeQuickCues(pd.quickCues);
    const bt = beat ? autocue.beatTimes(beat) : [];
    const stepB = bt.length > 1 ? bt[1][0] - bt[0][0] : 0;

    const rawList: { tuple: CuePreviewTuple; bar: number | null }[] = [];
    for (const c of cues) {
      if (c.pos === undefined || c.pos === null || c.pos < 0) continue;
      const rgba: [number, number, number, number] =
        c.colour && c.colour.length === 4
          ? [c.colour[0], c.colour[1], c.colour[2], c.colour[3]]
          : [0xff, 0xea, 0xc5, 0x32];
      const barNum =
        beat && stepB ? autocue.barNumberForPos(beat, c.pos) : null;
      rawList.push({
        tuple: [c.label || '', c.pos / sr, rgba, 0],
        bar: barNum,
      });
    }
    rawList.sort((a, b) => a.tuple[1] - b.tuple[1]);
    if (!length && rawList.length) {
      length = rawList[rawList.length - 1].tuple[1];
    }
    return {
      cues: rawList.map((r) => r.tuple),
      length,
      bars: rawList.map((r) => r.bar),
    };
  } catch {
    return { cues: [], length, bars: [] };
  }
}

export interface LoopPreviewItem {
  label: string;
  startSec: number;
  endSec: number;
  active: boolean;
  colorHex: string;
}

export function trackLoopPreview(
  lib: EngineLibrary | null,
  track: TrackRow | null
): LoopPreviewItem[] {
  if (!lib || !track) return [];
  const pd = lib.performanceData(track.id);
  if (!pd || !pd.loops) return [];
  let sr = track.sample_rate || 44100.0;
  if (pd.beatData) {
    try {
      const b = decodeBeatData(pd.beatData);
      if (b.sample_rate > 0) sr = b.sample_rate;
    } catch {
      // ignore
    }
  }
  const slots = decodeLoops(pd.loops, pd.activeOnLoadLoops ?? 0);
  const out: LoopPreviewItem[] = [];
  for (let i = 0; i < slots.length; i++) {
    const l = slots[i];
    if (!l.isStartSet || !l.isEndSet || l.startPos < 0 || l.endPos <= l.startPos) continue;
    out.push({
      label: l.label || `Loop ${i + 1}`,
      startSec: l.startPos / sr,
      endSec: l.endPos / sr,
      active: l.isActiveOnLoad,
      colorHex: autocue.argbHex(l.colour),
    });
  }
  return out;
}

export interface PreviewPlanItem {
  bars: (number | null)[];
  title: string;
  artist: string;
  length: number;
  cover: number;
  audio: string;
  cues: CuePreviewTuple[];
  loops?: LoopPreviewItem[];
  beat?: BeatData | null;
  bands?: energy.BandCurves | null;
}

export interface PlanReportRow {
  trackId: number;
  title: string;
  status: string;
  cueCount: number;
  existingCount: number;
}

export interface AudioSourceMap {
  getAudioForTrack: (track: TrackRow) => {
    buffer?: AudioBuffer;
    blob?: Blob;
  } | null;
  resolveAudioForTrack?: (track: TrackRow) => Promise<{
    buffer?: AudioBuffer;
    blob?: Blob;
  } | null>;
}

export async function buildPlan(
  lib: EngineLibrary,
  tracks: TrackRow[],
  mode: string,
  phraseBars: number,
  overwrite: boolean,
  cfg: AppSettings,
  audioSources: AudioSourceMap,
  progress?: (done: number, total: number, detail: string) => void,
  shouldStop?: () => boolean
): Promise<{
  updates: Map<number, Uint8Array>;
  beatUpdates: Map<number, { beatData: Uint8Array; bpm?: number }>;
  loopUpdates: Map<number, { loops: Uint8Array; activeOnLoadMask: number }>;
  report: PlanReportRow[];
  previews: Map<number, PreviewPlanItem>;
}> {
  const updates = new Map<number, Uint8Array>();
  const beatUpdates = new Map<number, { beatData: Uint8Array; bpm?: number }>();
  const loopUpdates = new Map<number, { loops: Uint8Array; activeOnLoadMask: number }>();
  const report: PlanReportRow[] = [];
  const previews = new Map<number, PreviewPlanItem>();
  const total = tracks.length;

  const mikOpts: autocue.GenOpts = {
    ...(cfg.mik || {}),
    preset: mode,
    cue_prefix: cfg.cue_prefix,
    cue_labels: cfg.cue_labels,
    cue_colours: cfg.cue_colours,
  };

  const cueTarget = cfg.cue_target || 'hot_cues';
  const existingMemMap = cueTarget === 'memory_cues' ? loadMemoryCuesMap(lib.dbPath) : {};

  for (let idx = 0; idx < tracks.length; idx++) {
    if (shouldStop && shouldStop()) break;
    const t = tracks[idx];
    const tid = t.id;
    const title = t.title || '';
    if (progress) progress(idx, total, title);

    const pd = lib.performanceData(tid);
    if (!pd || !pd.beatData) {
      report.push({ trackId: tid, title, status: 'no beat grid', cueCount: 0, existingCount: 0 });
      continue;
    }

    const existingN =
      cueTarget === 'memory_cues'
        ? (existingMemMap[String(tid)] || []).length
        : existingCueCount(pd);
    if (existingN && !overwrite) {
      report.push({
        trackId: tid,
        title,
        status:
          cueTarget === 'memory_cues'
            ? `skipped - has ${existingN} memory cue(s)`
            : `skipped - has ${existingN} cue(s)`,
        cueCount: 0,
        existingCount: existingN,
      });
      continue;
    }

    const beat = decodeBeatData(pd.beatData);
    const sr = beat.sample_rate || t.sample_rate || 44100.0;
    const lengthS = (beat.length || 0) / sr;

    let samples: [number, number][] | null = null;
    let bands: energy.BandCurves | undefined;
    const cacheKey = `track_${tid}_${t.path}`;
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
        if (curve) {
          samples = curve.map(([sec, lvl]) => [sec * sr, lvl]);
          bands = energy.bandsForTrack(cacheKey);
        }
      } catch {
        samples = null;
      }
    }

    let cover = 0.0;
    let audioNote = '';
    if (samples && samples.length) {
      const heardS = samples[samples.length - 1][0] / sr + energy.HOP_SECONDS;
      cover = lengthS ? Math.min(1.0, heardS / lengthS) : 0.0;
      audioNote = `audio ${Math.round(cover * 100)}% (${fmtTime(heardS * 1000)})`;
    } else if (!cfg.read_audio) {
      audioNote = 'beat grid only (audio reading off)';
    } else if (!src) {
      audioNote = 'beat grid only (audio file not attached)';
    } else {
      audioNote = 'beat grid only (audio could not be read)';
    }

    let activeBeat: BeatData = beat;
    let fluidNote = '';
    const gridProtected = Boolean(cfg.respect_beatgrid_lock !== false && t.isBeatGridLocked);
    if (gridProtected) {
      fluidNote = ' · Grid Locked (kept)';
    } else if (cfg.fluid_beatgrid && bands?.tempoEnv && bands.tempoFps) {
      const existingInfo = inspectBeatgrid(beat);
      const hasValidExisting = beat.grid.length >= 2 && existingInfo.exactAvgBpm > 20;
      if (!existingInfo.isFluid) {
        const res = analyzeFluidBeatgridFromEnvelope(
          bands.tempoFps,
          bands.tempoEnv,
          beat,
          t.bpmAnalyzed || existingInfo.exactAvgBpm || 128,
          bands.tempoLowEnv
        );
        // Never silently overwrite a valid steady Engine DJ beatgrid during cue generation;
        // only update if the track had no grid OR genuine Fluid tempo drift was verified.
        if (res.changed && (!hasValidExisting || res.info.isFluid)) {
          activeBeat = res.beatData;
          beatUpdates.set(tid, {
            beatData: encodeBeatData(res.beatData),
            bpm: res.info.exactAvgBpm || res.info.avgBpm,
          });
          fluidNote = res.info.isFluid
            ? ` · Fluid ${res.info.minBpm.toFixed(1)}–${res.info.maxBpm.toFixed(1)} BPM`
            : ` · Grid locked ${res.info.avgBpm.toFixed(1)} BPM`;
        }
      }
    }

    const useLearnedStyle = Boolean(
      cfg.use_style && cfg.learned_style && cfg.learned_style.pads && cfg.learned_style.pads.length
    );

    const genreProfile =
      !useLearnedStyle && cfg.genre_auto_profiles
        ? resolveGenreCueProfile(t, mode, phraseBars)
        : null;
    const effectiveMode = genreProfile ? genreProfile.mode : mode;
    const effectivePhraseBars = genreProfile ? genreProfile.phraseBars : phraseBars;
    const effectiveMikOpts: autocue.GenOpts =
      genreProfile?.cueLabels && !(cfg.cue_labels && cfg.cue_labels.length > 0)
        ? { ...mikOpts, preset: effectiveMode, cue_labels: genreProfile.cueLabels }
        : { ...mikOpts, preset: effectiveMode };

    const cues = useLearnedStyle
      ? styleCues(activeBeat, cfg.learned_style!, phraseBars, mikOpts.snap === 'beat' ? 'beat' : 'bar')
      : autocue.generateCues(
          activeBeat,
          effectiveMode,
          effectivePhraseBars,
          8,
          0,
          1,
          samples,
          effectiveMikOpts,
          bands
        );

    if (useLearnedStyle) {
      audioNote = `my style (${cfg.learned_style!.tracksUsed} track profile)`;
    } else if (genreProfile && genreProfile.profileId !== 'default') {
      audioNote = `${audioNote} · ${genreProfile.profileLabel}`;
    }

    if (progress) progress(idx + 1, total, title);

    const activeCues = cues.filter(
      (c) => c.pos !== undefined && c.pos !== null && c.pos >= 0 && !Number.isNaN(c.pos)
    );

    if (!activeCues.length) {
      report.push({
        trackId: tid,
        title,
        status: 'beat grid too short',
        cueCount: 0,
        existingCount: existingN,
      });
      continue;
    }

    const { main: oldMain, overridden } = decodeQuickCues(pd.quickCues);
    let mc = autocue.mainCueFrom(
      activeBeat,
      activeCues,
      (mikOpts.main_cue as 'first' | 'start') || 'first'
    );
    if (mc < 0) mc = oldMain;
    const blob = encodeQuickCues(cues, mc, overridden);
    updates.set(tid, blob);

    let generatedLoopItems: LoopPreviewItem[] = [];
    if (cfg.auto_loops !== false) {
      const lengthSamplesForLoops = activeBeat.length || Math.round(lengthS * sr);
      const phraseLoops = autocue.buildPhraseLoops(
        activeCues,
        activeBeat,
        sr,
        lengthSamplesForLoops
      );
      const encodedLoops = encodeLoops(phraseLoops);
      const validLoops = phraseLoops.filter(
        (l) => l.isStartSet && l.isEndSet && l.startPos >= 0 && l.endPos > l.startPos
      );
      if (validLoops.length > 0) {
        loopUpdates.set(tid, {
          loops: encodedLoops.blob,
          activeOnLoadMask: encodedLoops.activeOnLoadMask,
        });
        generatedLoopItems = validLoops.map((l, li) => ({
          label: l.label || `Loop ${li + 1}`,
          startSec: l.startPos / sr,
          endSec: l.endPos / sr,
          active: l.isActiveOnLoad,
          colorHex: autocue.argbHex(l.colour),
        }));
      }
    }

    const bars = activeCues.map((c) => autocue.barNumberForPos(activeBeat, c.pos));

    previews.set(tid, {
      bars,
      title,
      artist: t.artist || '',
      length: lengthS,
      cover,
      audio: `${audioNote}${fluidNote}`,
      cues: activeCues.map((c) => [
        c.label || '',
        c.pos / sr,
        c.colour && c.colour.length === 4
          ? [c.colour[0], c.colour[1], c.colour[2], c.colour[3]]
          : [0xff, 0xea, 0xc5, 0x32],
        c.energy || 0,
      ]),
      loops: generatedLoopItems,
      beat: activeBeat,
      bands: bands || null,
    });

    report.push({
      trackId: tid,
      title,
      status: `queued ${activeCues.length} cues${generatedLoopItems.length ? ` + ${generatedLoopItems.length} loops` : ''} - ${audioNote}${fluidNote}`,
      cueCount: activeCues.length,
      existingCount: existingN,
    });

    // Yield to UI event loop every track so progress bar and Cancel remain responsive
    await new Promise((r) => setTimeout(r, 0));
  }

  return { updates, beatUpdates, loopUpdates, report, previews };
}
