/**
 * Port of autocue_app.py cue plan building, Camelot key naming,
 * existing cue counting, and track cue preview extraction.
 */

import {
  EngineLibrary,
  PerformanceRow,
  TrackRow,
  decodeBeatData,
  decodeQuickCues,
  encodeQuickCues,
} from './engineLib';
import * as autocue from './autocue';
import * as energy from './energy';
import { AppSettings } from './settingsStore';

export const MODES = [
  'arrangement',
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
): { cues: CuePreviewTuple[]; length: number } {
  if (!lib || !track) return { cues: [], length: 0.0 };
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
  if (!pd || !pd.quickCues) return { cues: [], length };

  try {
    const { cues } = decodeQuickCues(pd.quickCues);
    const out: CuePreviewTuple[] = [];
    for (const c of cues) {
      if (c.pos === undefined || c.pos === null || c.pos < 0) continue;
      const rgba: [number, number, number, number] =
        c.colour && c.colour.length === 4
          ? [c.colour[0], c.colour[1], c.colour[2], c.colour[3]]
          : [0xff, 0xea, 0xc5, 0x32];
      out.push([c.label || '', c.pos / sr, rgba, 0]);
    }
    out.sort((a, b) => a[1] - b[1]);
    if (!length && out.length) {
      length = out[out.length - 1][1];
    }
    return { cues: out, length };
  } catch {
    return { cues: [], length };
  }
}

export interface PreviewPlanItem {
  bars: (number | null)[];
  title: string;
  artist: string;
  length: number;
  cover: number;
  audio: string;
  cues: CuePreviewTuple[];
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
  report: PlanReportRow[];
  previews: Map<number, PreviewPlanItem>;
}> {
  const updates = new Map<number, Uint8Array>();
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

    const existingN = existingCueCount(pd);
    if (existingN && !overwrite) {
      report.push({
        trackId: tid,
        title,
        status: `skipped - has ${existingN} cue(s)`,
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

    const cues = autocue.generateCues(
      beat,
      mode,
      phraseBars,
      8,
      0,
      1,
      samples,
      mikOpts,
      bands
    );

    if (progress) progress(idx + 1, total, title);

    if (!cues.length) {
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
    let mc = autocue.mainCueFrom(beat, cues, (mikOpts.main_cue as 'first' | 'start') || 'first');
    if (mc < 0) mc = oldMain;
    const blob = encodeQuickCues(cues, mc, overridden);
    updates.set(tid, blob);

    const bt = autocue.beatTimes(beat);
    const stepB = bt.length > 1 ? bt[1][0] - bt[0][0] : 0;
    const org = stepB ? autocue.gridOrigin(beat) : 0;
    const bars = cues.map((c) =>
      stepB ? Math.round((c.pos - org) / (stepB * 4)) : null
    );

    previews.set(tid, {
      bars,
      title,
      artist: t.artist || '',
      length: lengthS,
      cover,
      audio: audioNote,
      cues: cues.map((c) => [
        c.label || '',
        c.pos / sr,
        c.colour && c.colour.length === 4
          ? [c.colour[0], c.colour[1], c.colour[2], c.colour[3]]
          : [0xff, 0xea, 0xc5, 0x32],
        c.energy || 0,
      ]),
    });

    report.push({
      trackId: tid,
      title,
      status: `queued ${cues.length} cues - ${audioNote}`,
      cueCount: cues.length,
      existingCount: existingN,
    });

    // Yield to UI event loop every track so progress bar and Cancel remain responsive
    await new Promise((r) => setTimeout(r, 0));
  }

  return { updates, report, previews };
}
