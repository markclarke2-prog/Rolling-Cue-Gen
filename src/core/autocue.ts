/**
 * Faithful TypeScript port of autocue.py:
 * Cue-point generation, grid snapping, energy ranking, section detection,
 * DJ software presets, and Mixed In Key 11 style presets.
 */

import {
  DEFAULT_COLOURS,
  emptyLoops,
  type BeatData,
  type LoopSlot,
  type QuickCueSlot,
} from './engineLib';
import type { BandCurves } from './energy';
import { analyseStructure } from './structure';
import type { MikOptions, TemplateItem } from './settingsStore';
import {
  analyzeTrackSense,
  fluidBeatTimes,
  fluidBeatToSample,
  fluidSampleToBeat,
} from './djayPro';

export const BEATS_PER_BAR = 4;
export const MAX_CUES = 8;

export const DEFAULTS: MikOptions = {
  mode: 'mik',
  phrase_bars: 8,
  max_cues: 8,
  first_cue_on: 'bar',
  start_bar: 1,
  snap: 'bar',
  naming: 'energy',
  colour_by: 'energy',
  min_gap_bars: 4,
  energy_weighted: true,
  main_cue: 'first',
};

export const ENERGY_COLOURS: [number, number, number, number][] = [
  [0xff, 0x1e, 0x88, 0xe5], // 1 blue
  [0xff, 0x00, 0xa8, 0xb1], // 2 teal
  [0xff, 0x20, 0xc6, 0x7c], // 3 green
  [0xff, 0x86, 0xc6, 0x4b], // 4 light green
  [0xff, 0xea, 0xc5, 0x32], // 5 yellow
  [0xff, 0xea, 0x8f, 0x32], // 6 orange
  [0xff, 0xb8, 0x55, 0xbf], // 7 pink
  [0xff, 0xba, 0x2a, 0x41], // 8 red
];

export const ENGINE_COLOURS: [number, number, number, number][] = [
  [0xff, 0xea, 0xc5, 0x32], // 1 yellow
  [0xff, 0xea, 0x8f, 0x32], // 2 orange
  [0xff, 0xb8, 0x55, 0xbf], // 3 pink
  [0xff, 0xba, 0x2a, 0x41], // 4 red
  [0xff, 0x86, 0xc6, 0x4b], // 5 light green
  [0xff, 0x20, 0xc6, 0x7c], // 6 green
  [0xff, 0x00, 0xa8, 0xb1], // 7 teal
  [0xff, 0x15, 0x8e, 0xe2], // 8 blue
];

export const SECTION_COLOURS: Record<string, [number, number, number, number]> = {
  Intro: [0xff, 0x1e, 0x88, 0xe5],
  Build: [0xff, 0xea, 0xc5, 0x32],
  Drop: [0xff, 0xe5, 0x3a, 0x2e],
  Groove: [0xff, 0x2e, 0xc4, 0x4b],
  Breakdown: [0xff, 0xea, 0x8f, 0x32],
  Chorus: [0xff, 0xf2, 0xc4, 0x1e],
  Outro: [0xff, 0xa0, 0x55, 0xbf],
};

export const SECTION_FALLBACK: [number, number, number, number][] = [
  [0xff, 0x6b, 0x7a, 0x8f],
  [0xff, 0xb8, 0x55, 0xbf],
];

export const GROUP_COLOURS: Record<string, [number, number, number, number]> = {
  green: [0xff, 0x2e, 0xc4, 0x4b],
  blue: [0xff, 0x1e, 0x88, 0xe5],
  yellow: [0xff, 0xea, 0xc5, 0x32],
  red: [0xff, 0xe5, 0x3a, 0x2e],
  orange: [0xff, 0xea, 0x8f, 0x32],
  purple: [0xff, 0xa0, 0x55, 0xbf],
};

export function sectionColour(name?: string): [number, number, number, number] {
  const base = name ? name.split(' ')[0] : '';
  if (base in SECTION_COLOURS) return SECTION_COLOURS[base];
  if (name && name.startsWith('Verse')) return SECTION_FALLBACK[0];
  return SECTION_FALLBACK[1];
}

export function hexToRgba(
  value: string,
  def: [number, number, number, number] = [0xff, 0xea, 0xc5, 0x32]
): [number, number, number, number] {
  if (!value) return [...def];
  let v = String(value).trim().replace(/^#/, '');
  if (v.length === 8) v = v.slice(0, 6);
  if (v.length !== 6) return [...def];
  const r = parseInt(v.slice(0, 2), 16);
  const g = parseInt(v.slice(2, 4), 16);
  const b = parseInt(v.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return [...def];
  return [0xff, r, g, b];
}

export function rgbaToHex(rgba: number[] | Uint8Array | null | undefined): string {
  if (!rgba || rgba.length < 3) return '#eac532';
  const arr = rgba.length === 4 ? [rgba[1], rgba[2], rgba[3]] : [rgba[0], rgba[1], rgba[2]];
  return (
    '#' +
    arr
      .map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0'))
      .join('')
  );
}

export function argbHex(c: number[] | Uint8Array | null | undefined): string {
  return rgbaToHex(c);
}

export type GenOpts = Partial<MikOptions> & {
  cue_colours?: string[];
  cue_labels?: string[];
  cue_prefix?: string;
  _section?: string;
  _group?: string;
};

export function colourFor(i: number, o: GenOpts, energy?: number): Uint8Array {
  const custom = o.cue_colours || [];
  if (custom.length > 0 && o.colour_by !== 'group') {
    const rgba = hexToRgba(
      custom[i % custom.length],
      ENGINE_COLOURS[i % ENGINE_COLOURS.length]
    );
    return new Uint8Array(rgba);
  }
  const scheme = o.colour_by || 'cue';
  if (scheme === 'energy') {
    const e = energy ? Math.max(1, Math.min(8, Math.trunc(energy))) : 5;
    return new Uint8Array(ENERGY_COLOURS[e - 1]);
  }
  if (scheme === 'section') {
    return new Uint8Array(sectionColour(o._section));
  }
  if (scheme === 'group') {
    return new Uint8Array(GROUP_COLOURS[o._group || 'blue'] || GROUP_COLOURS.blue);
  }
  return new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]);
}

export function cueLabel(i: number, o: GenOpts, energy?: number): string {
  const labels = o.cue_labels || [];
  if (i < labels.length) {
    const text = String(labels[i]).trim();
    if (text) return text;
  }
  const prefix = (o.cue_prefix || 'Energy').trim() || 'Cue';
  const lastChar = prefix[prefix.length - 1];
  if (!/[a-zA-Z0-9]/.test(lastChar)) {
    return prefix.repeat(i + 1).slice(0, 40);
  }
  const n =
    energy && prefix.toLowerCase().startsWith('energy') ? Math.trunc(energy) : i + 1;
  return `${prefix} ${n}`.slice(0, 40);
}

export const MIK_PRESET: MikOptions = {
  mode: 'mik',
  phrase_bars: 8,
  max_cues: 8,
  first_cue_on: 'bar',
  start_bar: 1,
  snap: 'bar',
  naming: 'energy',
  colour_by: 'energy',
  min_gap_bars: 4,
  energy_weighted: true,
  main_cue: 'first',
};

export interface PresetDef {
  mode?: string;
  label: string;
  opts: Partial<MikOptions>;
  note: string;
}

export const PRESETS: Record<string, PresetDef> = {
  rekordbox: {
    mode: 'rekordbox',
    label: 'rekordbox 7 (CUE Analysis)',
    opts: {
      mode: 'template',
      max_cues: 8,
      snap: 'bar',
      min_gap_bars: 2,
      naming: 'labels',
      colour_by: 'cue',
      main_cue: 'start',
      breakdown_min_bars: 16,
      energy_weighted: true,
      template: [
        { label: 'Intro', anchor: 'start', beats: 0 },
        { label: 'Verse', anchor: 'drop', beats: -32 },
        { label: 'Chorus', anchor: 'drop', beats: 0 },
        { label: 'Break', anchor: 'breakdown', beats: 0 },
        { label: 'Chorus 2', anchor: 'drop2', beats: 0 },
        { label: 'Outro', anchor: 'fade', beats: 0 },
      ],
    },
    note: 'hot cues on phrase boundaries: intro, verse, chorus, outro',
  },
  serato: {
    mode: 'serato',
    label: 'Serato DJ Pro (8-pad layout)',
    opts: {
      mode: 'template',
      max_cues: 8,
      snap: 'bar',
      min_gap_bars: 2,
      naming: 'labels',
      colour_by: 'cue',
      main_cue: 'start',
      breakdown_min_bars: 16,
      energy_weighted: true,
      template: [
        { label: 'Intro 16', anchor: 'drop', beats: -64 },
        { label: 'Intro 8', anchor: 'drop', beats: -32 },
        { label: 'Drop', anchor: 'drop', beats: 0 },
        { label: 'Break', anchor: 'breakdown', beats: 0 },
        { label: 'Drop 2', anchor: 'drop2', beats: 0 },
        { label: 'Mix Out', anchor: 'fade', beats: -32 },
      ],
    },
    note: 'first-beat cue plus phrase cues counted in bars before the drop',
  },
  djay: {
    mode: 'djay',
    label: 'djay Pro (intro / drop / outro)',
    opts: {
      mode: 'template',
      max_cues: 6,
      snap: 'bar',
      min_gap_bars: 2,
      naming: 'labels',
      colour_by: 'cue',
      main_cue: 'start',
      breakdown_min_bars: 16,
      energy_weighted: true,
      template: [
        { label: 'Intro', anchor: 'start', beats: 0 },
        { label: 'Build', anchor: 'drop', beats: -32 },
        { label: 'Drop', anchor: 'drop', beats: 0 },
        { label: 'Drop 2', anchor: 'drop2', beats: 0 },
        { label: 'Outro', anchor: 'fade', beats: 0 },
      ],
    },
    note: 'intro, build, drop, second drop, outro',
  },
  djay_tracksense: {
    mode: 'djay_tracksense',
    label: 'djay Pro 6 (TrackSense + Fluid Grid)',
    opts: {
      mode: 'djay_tracksense',
      max_cues: 8,
      snap: 'bar',
      min_gap_bars: 4,
      naming: 'labels',
      colour_by: 'section',
      main_cue: 'first',
      structure_min_bars: 8,
      structure_max_bars: 64,
      breakdown_min_bars: 16,
      energy_weighted: true,
    },
    note: 'TrackSense adaptive cues mapped across Song Structure & Fluid Beatgrid phrase boundaries',
  },
  engine: {
    mode: 'engine',
    label: 'Engine DJ (8 pads, phrases)',
    opts: {
      mode: 'phrases',
      max_cues: 8,
      snap: 'bar',
      min_gap_bars: 4,
      naming: 'cue',
      colour_by: 'cue',
      main_cue: 'start',
    },
    note: 'one cue per 8-bar phrase, 8 pads',
  },
  structure: {
    mode: 'structure',
    label: 'Song Structure (intro, drop, groove, chorus...)',
    opts: {
      mode: 'structure',
      max_cues: 8,
      snap: 'bar',
      min_gap_bars: 4,
      naming: 'labels',
      colour_by: 'section',
      main_cue: 'first',
      structure_min_bars: 8,
      structure_max_bars: 64,
      breakdown_min_bars: 16,
    },
    note: 'one cue per section (intro, build, drop, groove, breakdown, chorus, outro), named and coloured by section',
  },
  arrangement: {
    mode: 'arrangement',
    label: 'DJ Arrangement (named mix points)',
    opts: {
      mode: 'arrangement',
      max_cues: 8,
      snap: 'bar',
      min_gap_bars: 4,
      naming: 'labels',
      colour_by: 'group',
      main_cue: 'first',
      structure_min_bars: 8,
      structure_max_bars: 64,
      breakdown_min_bars: 16,
    },
    note: 'eight pads through the whole arrangement, named by function and coloured green/blue/yellow/red/orange/purple',
  },
  mik: {
    label: 'Mixed In Key 11',
    opts: { ...MIK_PRESET },
    note: 'phrase starts, Energy 1-8 names and colours',
  },
};

export function presetForMode(mode: string): PresetDef | null {
  return mode in PRESETS ? PRESETS[mode] : null;
}

export function effectiveOpts(mode: string, opts?: GenOpts): GenOpts {
  const o: GenOpts = { ...DEFAULTS };
  const p = presetForMode(mode);
  if (p) {
    Object.assign(o, p.opts);
  } else {
    o.naming = 'cue';
    o.colour_by = 'cue';
  }
  if (opts) {
    for (const [k, v] of Object.entries(opts)) {
      if (v !== undefined && v !== null) {
        (o as Record<string, unknown>)[k] = v;
      }
    }
  }
  if (p) {
    if (opts && opts.template && opts.preset === mode) {
      o.template = opts.template;
    }
    o.mode = p.opts.mode || o.mode;
  } else {
    o.mode = mode;
  }
  return o;
}

// ------------------------------------------------------------------- grid

export function gridOrigin(beat: BeatData): number {
  const markers = [...(beat.grid || [])].sort((a, b) => a.beat - b.beat || a.pos - b.pos);
  if (markers.length < 2) return 0.0;
  const { pos: p0, beat: b0 } = markers[0];
  const { pos: p1, beat: b1 } = markers[1];
  if (b1 === b0) return 0.0;
  const step = (p1 - p0) / (b1 - b0);
  return p0 + (0 - b0) * step;
}

export function beatTimes(beat: BeatData): [number, number][] {
  return fluidBeatTimes(beat);
}

export function snapPosFluid(
  beat: BeatData,
  pos: number,
  unit: 'bar' | 'beat'
): number {
  const beatNum = fluidSampleToBeat(beat, pos);
  const snappedBeat =
    unit === 'beat'
      ? Math.round(beatNum)
      : Math.round(beatNum / BEATS_PER_BAR) * BEATS_PER_BAR;
  return Math.max(0, Math.round(fluidBeatToSample(beat, snappedBeat) * 1000) / 1000);
}

export function barNumberForPos(beat: BeatData, pos: number): number | null {
  if (!beat.grid || beat.grid.length < 2) return null;
  const b = fluidSampleToBeat(beat, pos);
  return Math.max(1, Math.round(b / BEATS_PER_BAR) + 1);
}

export function snapPos(
  pos: number,
  step: number,
  unit: 'bar' | 'beat',
  origin = 0.0,
  beat?: BeatData | null
): number {
  if (beat && beat.grid && beat.grid.length >= 2) {
    return snapPosFluid(beat, pos, unit);
  }
  if (step <= 0) return pos;
  const unitBeats = unit === 'beat' ? 1 : BEATS_PER_BAR;
  let n = Math.round((pos - origin) / step);
  if (unitBeats > 1) {
    n = Math.round(n / unitBeats) * unitBeats;
  }
  return Math.round((origin + n * step) * 1000) / 1000;
}

function energyOf(
  samples: [number, number][],
  step: number,
  cuePos: number
): number {
  if (!samples.length) return 5;
  const window = step * BEATS_PER_BAR * 8;
  let vals = samples
    .filter(([pos]) => pos >= cuePos && pos < cuePos + window)
    .map(([, lvl]) => lvl);
  if (!vals.length) {
    vals = samples
      .filter(([pos]) => pos >= cuePos - window && pos <= cuePos)
      .map(([, lvl]) => lvl);
  }
  if (!vals.length) return 5;
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;

  const hopSamples = samples.length > 1 ? Math.max(1e-6, samples[1][0] - samples[0][0]) : 11025;
  const stride = Math.max(1, Math.floor((step * BEATS_PER_BAR * 8) / hopSamples));
  const trackLevels: number[] = [];
  for (let i = 0; i < samples.length; i += stride) {
    const pos = samples[i][0];
    const seg = samples
      .filter(([p]) => p >= pos && p < pos + window)
      .map(([, lvl]) => lvl);
    if (seg.length) {
      trackLevels.push(seg.reduce((a, b) => a + b, 0) / seg.length);
    }
  }
  if (trackLevels.length < 2) return 5;
  const below = trackLevels.filter((lvl) => lvl < avg).length;
  const frac = below / (trackLevels.length - 1);
  return Math.max(1, Math.min(8, Math.round(1 + frac * 7)));
}

function meanLevel(samples: [number, number][], lo: number, hi: number): number {
  const vals = samples.filter(([pos]) => pos >= lo && pos < hi).map(([, lvl]) => lvl);
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0.0;
}

function mikPositions(
  beats: [number, number][],
  step: number,
  o: GenOpts,
  samples?: [number, number][] | null
): number[] {
  const per = BEATS_PER_BAR * Math.max(1, Math.trunc(o.phrase_bars || 8));
  let first = Math.max(0, (Math.trunc(o.start_bar || 1) - 1) * BEATS_PER_BAR);
  if (o.first_cue_on === 'bar') {
    first = first - (first % BEATS_PER_BAR);
  }
  let candidates: number[] = [];
  for (let i = first; i < beats.length; i += per) {
    candidates.push(i);
  }
  if (!candidates.length) candidates = [0];

  const maxCues = Math.max(1, Math.min(MAX_CUES, Math.trunc(o.max_cues || 8)));
  if (!o.energy_weighted || !samples || !samples.length || candidates.length <= maxCues) {
    return candidates.slice(0, maxCues).map((i) => beats[i][0]);
  }

  const window = step * BEATS_PER_BAR * Math.max(1, Math.trunc(o.phrase_bars || 8));
  const scores = new Map<number, number>();
  for (const idx of candidates) {
    const pos = beats[idx][0];
    const here = meanLevel(samples, pos, pos + window);
    const before = meanLevel(samples, pos - window, pos);
    scores.set(idx, here - before * 0.5);
  }

  const order: number[] = [];
  let lo = 0;
  let hi = candidates.length - 1;
  while (lo <= hi && order.length < candidates.length) {
    order.push(candidates[lo++]);
    if (lo <= hi) order.push(candidates[hi--]);
  }

  const half = Math.max(1, Math.floor(maxCues / 2));
  const split = Math.floor(order.length / 2);
  const firstHalf = split > 0 ? order.slice(0, split) : order;
  const secondHalf = split > 0 ? order.slice(split) : [];

  const topFirst = [...firstHalf]
    .sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0))
    .slice(0, half);
  const topSecond = [...secondHalf]
    .sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0))
    .slice(0, maxCues - half);

  const keep = Array.from(new Set([...topFirst, ...topSecond]))
    .sort((a, b) => a - b)
    .slice(0, maxCues);
  return keep.map((i) => beats[i][0]);
}

export function mainCueFrom(
  beat: BeatData,
  cues?: QuickCueSlot[],
  mode: 'first' | 'start' = 'start'
): number {
  if (mode === 'first' && cues && cues.length) {
    return Math.round(cues[0].pos);
  }
  const beats = beatTimes(beat);
  if (!beats.length) return -1.0;
  return Math.round(beats[0][0]);
}

// --------------------------------------------------------------- anchors

export function findAnchors(
  beat: BeatData,
  samples?: [number, number][] | null,
  breakdownMinBars = 16
): Record<string, number> {
  const beats = beatTimes(beat);
  if (!beats.length) return {};
  const step = beats.length > 1 ? beats[1][0] - beats[0][0] : 0.0;
  if (step <= 0) return {};
  const barPos = (barIdx: number): number => {
    const bi = Math.round(barIdx * BEATS_PER_BAR);
    if (bi >= 0 && bi < beats.length) return beats[bi][0];
    return fluidBeatToSample(beat, bi);
  };
  const out: Record<string, number> = { start: beats[0][0] };
  if (!samples || !samples.length) return out;

  const nBars = Math.floor(beats.length / BEATS_PER_BAR);
  if (nBars < 8) return out;

  const levels: number[] = [];
  for (let b = 0; b < nBars; b++) {
    const lo = barPos(b);
    const hi = barPos(b + 1);
    const vals = samples.filter(([pos]) => pos >= lo && pos < hi).map(([, l]) => l);
    levels.push(vals.length ? vals.reduce((a, x) => a + x, 0) / vals.length : 0.0);
  }

  const smoothed = (i: number, w = 2) => {
    const seg = levels.slice(Math.max(0, i - w), i + w + 1);
    return seg.length ? seg.reduce((a, b) => a + b, 0) / seg.length : 0;
  };

  const drops: number[] = [];
  for (let i = 4; i < nBars - 4; i++) {
    const before = smoothed(i - 3, 2);
    const after = smoothed(i, 2);
    if (after - before > 0.12 && after > 0.35) {
      if (drops.length && i - drops[drops.length - 1] < 16) {
        if (after > smoothed(drops[drops.length - 1], 2)) {
          drops[drops.length - 1] = i;
        }
        continue;
      }
      drops.push(i);
    }
  }
  if (drops.length) {
    out.drop = barPos(drops[0]);
    if (drops.length > 1) out.drop2 = barPos(drops[1]);
  }

  const minBars = Math.max(4, Math.trunc(breakdownMinBars));
  const avg = levels.reduce((a, b) => a + b, 0) / levels.length;
  let quietFrom: number | null = null;
  let best: [number, number] | null = null;
  for (let i = 0; i < levels.length; i++) {
    if (levels[i] < avg * 0.55) {
      if (quietFrom === null) quietFrom = i;
    } else {
      if (quietFrom !== null && i - quietFrom >= minBars) {
        if (!best || i - quietFrom > best[1] - best[0]) best = [quietFrom, i];
      }
      quietFrom = null;
    }
  }
  if (quietFrom !== null && nBars - quietFrom >= minBars) {
    if (!best || nBars - quietFrom > best[1] - best[0]) best = [quietFrom, nBars];
  }
  if (best) out.breakdown = barPos(best[0]);

  const tailSlice = levels.slice(-Math.max(2, Math.floor(nBars / 20)));
  let floor = tailSlice.length ? tailSlice[0] : 0.0;
  for (let i = 1; i < tailSlice.length; i++) {
    if (tailSlice[i] < floor) floor = tailSlice[i];
  }
  let fade: number | null = null;
  for (let i = nBars - 1; i > 0; i--) {
    if (levels[i] > Math.max(0.15, floor + 0.1)) {
      fade = i;
      break;
    }
  }
  if (fade !== null) out.fade = barPos(fade);
  return out;
}

// ------------------------------------------------------------- structure

function levelsPerBar(
  beat: BeatData,
  samples?: [number, number][] | null
): [number[], number] {
  const beats = beatTimes(beat);
  if (beats.length < 2 || !samples || !samples.length) return [[], 0.0];
  const step = beats[1][0] - beats[0][0];
  const bar = step * BEATS_PER_BAR;
  const nBars = Math.floor(beats.length / BEATS_PER_BAR);
  const levels: number[] = [];
  for (let b = 0; b < nBars; b++) {
    const b0 = b * BEATS_PER_BAR;
    const b1 = (b + 1) * BEATS_PER_BAR;
    const lo = b0 < beats.length ? beats[b0][0] : fluidBeatToSample(beat, b0);
    const hi = b1 < beats.length ? beats[b1][0] : fluidBeatToSample(beat, b1);
    const vals = samples.filter(([pos]) => pos >= lo && pos < hi).map(([, l]) => l);
    levels.push(vals.length ? vals.reduce((a, x) => a + x, 0) / vals.length : 0.0);
  }
  return [levels, bar];
}

function median(values: number[]): number {
  if (!values.length) return 0.0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2.0;
}

export interface DetectedSection {
  label: string;
  bar: number;
  pos: number;
  bars: number;
}

function fallbackSections(beat: BeatData): DetectedSection[] {
  const beats = beatTimes(beat);
  if (beats.length < 2) return [];
  const nBars = Math.floor(beats.length / BEATS_PER_BAR);
  if (nBars < 16) return [];
  const phrase = 8;
  const plan: [string, number][] = [
    ['Intro', 0],
    ['Build', 8],
    ['Drop', 16],
    ['Groove', Math.min(nBars - 1, 48)],
    ['Chorus', Math.min(nBars - 1, 96)],
    ['Outro', Math.min(nBars - 1, 128)],
  ];
  const out: DetectedSection[] = [];
  for (const [label, rawBar] of plan) {
    const b = Math.floor(rawBar / phrase) * phrase;
    if (b >= nBars || (out.length && b <= out[out.length - 1].bar)) continue;
    const pos =
      b * BEATS_PER_BAR < beats.length
        ? beats[b * BEATS_PER_BAR][0]
        : fluidBeatToSample(beat, b * BEATS_PER_BAR);
    out.push({ label, bar: b, pos, bars: 0 });
  }
  for (let k = 0; k < out.length; k++) {
    const end = k + 1 < out.length ? out[k + 1].bar : nBars;
    out[k].bars = end - out[k].bar;
  }
  return out;
}

export function detectSections(
  beat: BeatData,
  samples?: [number, number][] | null,
  minBars = 8,
  maxBars = 64
): DetectedSection[] {
  const [levels, bar] = levelsPerBar(beat, samples);
  const n = levels.length;
  if (!bar || n < 4) return [];
  const minB = Math.max(2, Math.trunc(minBars));
  const maxB = Math.max(minB, Math.trunc(maxBars));

  const smooth: number[] = [];
  for (let i = 0; i < n; i++) {
    const seg = levels.slice(Math.max(0, i - 1), Math.min(n, i + 2));
    smooth.push(seg.reduce((a, b) => a + b, 0) / seg.length);
  }
  let loud = smooth[0];
  let quiet = smooth[0];
  for (let i = 1; i < smooth.length; i++) {
    if (smooth[i] > loud) loud = smooth[i];
    if (smooth[i] < quiet) quiet = smooth[i];
  }
  const span = Math.max(1e-6, loud - quiet);
  const norm = smooth.map((v) => (v - quiet) / span);

  const mid = median(norm);
  const lowCut = Math.min(0.45, mid - 0.18);
  const highCut = Math.max(0.55, mid + 0.12);
  const swings: number[] = [];
  for (let i = 0; i < n - 1; i++) swings.push(Math.abs(norm[i + 1] - norm[i]));
  const typical = median(swings);
  const jump = Math.max(0.16, Math.min(0.3, typical * 4.5));

  let drop: number | null = null;
  for (let i = 4; i < n - 2; i++) {
    const bSlice = norm.slice(Math.max(0, i - 4), i);
    const aSlice = norm.slice(i, Math.min(n, i + 4));
    const before = bSlice.reduce((a, b) => a + b, 0) / bSlice.length;
    const after = aSlice.reduce((a, b) => a + b, 0) / aSlice.length;
    if (after - before >= jump && after >= highCut && before <= mid + 0.05) {
      drop = i;
      break;
    }
  }

  let opening: number | null = null;
  for (let i = 0; i < n; i++) {
    if (norm[i] >= Math.max(0.5, mid)) {
      opening = i;
      break;
    }
  }

  if (drop !== null) {
    let j = drop;
    while (
      j > 1 &&
      norm[j - 1] < norm[j] &&
      norm[j - 1] <= mid + 0.05 &&
      drop - j < 16
    ) {
      j -= 1;
    }
    if (j < drop) drop = j;
  }

  const bounds: [number, string][] = [];
  const firstLoud = drop !== null ? drop : opening || 0;
  let introEnd = firstLoud;
  if (introEnd >= minB) {
    bounds.push([0, 'Intro']);
  }

  if (drop !== null) {
    let run = 0;
    let i = drop - 1;
    while (
      i >= 1 &&
      run < 32 &&
      norm[i] < highCut &&
      norm[i] >= norm[Math.max(0, i - 1)] - 0.06
    ) {
      run += 1;
      i -= 1;
    }
    const buildStart = drop - run;
    if (run >= minB && buildStart > introEnd) {
      bounds.push([buildStart, 'Build']);
      introEnd = buildStart;
      if (bounds.length && bounds[0][1] === 'Intro' && buildStart < minB) {
        bounds.shift();
      }
    }
    bounds.push([drop, 'Drop']);
  }

  const start = drop !== null ? drop + 1 : firstLoud;
  const sections: { bar: number; bars: number; quiet: boolean }[] = [];
  let i = start;
  while (i < n) {
    const isQuiet = norm[i] < lowCut;
    let j = i;
    while (j < n && norm[j] < lowCut === isQuiet) j++;
    let len = j - i;
    if (len < minB && sections.length) {
      sections[sections.length - 1].bars += len;
      i = j;
      continue;
    }
    while (len > maxB) {
      sections.push({ bar: i, bars: maxB, quiet: isQuiet });
      i += maxB;
      len -= maxB;
    }
    if (len >= minB) {
      sections.push({ bar: i, bars: len, quiet: isQuiet });
    }
    i = j;
  }

  for (let k = 0; k < sections.length; k++) {
    const s = sections[k];
    const last = k === sections.length - 1;
    let label = 'Chorus';
    if (s.quiet) label = last ? 'Outro' : 'Breakdown';
    else if (last && s.bars < 16) label = 'Outro';
    else if (s.bars >= 24) label = 'Groove';
    bounds.push([s.bar, label]);
  }

  if (bounds.length && bounds[bounds.length - 1][1] !== 'Outro') {
    const tail = n - Math.min(n - bounds[bounds.length - 1][0], Math.max(minB, Math.floor(n / 10)));
    if (n - tail >= minB && tail > bounds[bounds.length - 1][0]) {
      bounds.push([tail, 'Outro']);
    }
  }

  bounds.sort((a, b) => a[0] - b[0]);
  const merged: [number, string][] = [];
  for (const [barI, label] of bounds) {
    if (merged.length && barI - merged[merged.length - 1][0] <= 4) continue;
    merged.push([barI, label]);
  }

  const out: DetectedSection[] = [];
  for (const [barI, label] of merged) {
    if (out.length && out[out.length - 1].label === label) continue;
    out.push({
      label,
      bar: barI,
      pos: fluidBeatToSample(beat, barI * BEATS_PER_BAR),
      bars: 0,
    });
  }
  for (let k = 0; k < out.length; k++) {
    const end = k + 1 < out.length ? out[k + 1].bar : n;
    out[k].bars = Math.max(0, end - out[k].bar);
  }

  const seen: Record<string, number> = {};
  for (const s of out) {
    seen[s.label] = (seen[s.label] || 0) + 1;
    if (seen[s.label] > 1) {
      s.label = `${s.label} ${seen[s.label]}`;
    }
  }
  return out;
}

function structureCues(
  beat: BeatData,
  samples: [number, number][] | null | undefined,
  o: GenOpts,
  step: number,
  origin: number
): QuickCueSlot[] {
  let sections = detectSections(
    beat,
    samples,
    o.structure_min_bars ?? 8,
    o.structure_max_bars ?? 64
  );
  if (!sections.length) {
    sections = fallbackSections(beat);
  }
  if (!sections.length) return [];

  const maxCues = Math.max(1, Math.min(MAX_CUES, Math.trunc(o.max_cues || 8)));
  let cues: QuickCueSlot[] = [];
  for (const s of sections) {
    const energy = energyOf(samples || [], step, s.pos);
    const pad: GenOpts = { ...o, _section: s.label };
    cues.push({
      label: s.label.slice(0, 40),
      pos: snapPos(s.pos, step, o.snap || 'bar', origin, beat),
      colour: colourFor(cues.length, pad, energy),
      energy,
      section: s.label,
    });
  }

  if (cues.length > maxCues) {
    const rank: Record<string, number> = {
      Drop: 0,
      Intro: 1,
      Outro: 2,
      Chorus: 3,
      Build: 4,
      Breakdown: 5,
      Groove: 6,
    };
    const keep = [cues[0]];
    const rest = [...cues.slice(1)].sort((a, b) => {
      const ra = rank[(a.section || '').split(' ')[0]] ?? 9;
      const rb = rank[(b.section || '').split(' ')[0]] ?? 9;
      return ra - rb || a.pos - b.pos;
    });
    keep.push(...rest.slice(0, maxCues - 1));
    cues = keep.sort((a, b) => a.pos - b.pos);
  }

  const out: QuickCueSlot[] = [];
  for (const c of cues) {
    if (out.length && Math.abs(c.pos - out[out.length - 1].pos) < (step * BEATS_PER_BAR) / 2) {
      continue;
    }
    out.push(c);
  }
  return out;
}

// ---------------------------------------------------------- arrangement

const ARRANGEMENT_PADS: [string, string, string][] = [
  ['TRACK START', 'green', 'start'],
  ['DJ FRIENDLY INTRO', 'green', 'intro'],
  ['BUILD-UP START', 'yellow', 'build'],
  ['DROP 1', 'red', 'drop'],
  ['BREAKDOWN START', 'orange', 'breakdown'],
  ['REBUILD SECTION', 'orange', 'rebuild'],
  ['LAST DROP', 'purple', 'drop_last'],
  ['MIX-OUT START', 'purple', 'outro'],
];

function firstSteadyBar(norm: number[], start: number, end: number, mid: number): number {
  for (let i = Math.max(0, start); i < Math.min(norm.length, end); i++) {
    if (norm[i] >= mid - 0.05) return i;
  }
  return start;
}

export function arrangementPoints(
  beat: BeatData,
  samples?: [number, number][] | null,
  minBars = 8,
  maxBars = 64,
  bands?: BandCurves | null
): [string, string, number][] {
  let sections = detectSections(beat, samples, minBars, maxBars);
  if (!sections.length) sections = fallbackSections(beat);
  const beats = beatTimes(beat);
  if (beats.length < 2) return [];
  const step = beats[1][0] - beats[0][0];
  const bar = step * BEATS_PER_BAR;
  const nBars = Math.max(1, Math.floor(beats.length / BEATS_PER_BAR));
  if (nBars < 32) return [];

  const [levels] = levelsPerBar(beat, samples);
  let norm: number[] = [];
  let mid = 0.5;
  if (levels.length) {
    let maxLvl = 0;
    for (let i = 0; i < levels.length; i++) {
      if (levels[i] > maxLvl) maxLvl = levels[i];
    }
    const loud = maxLvl || 1.0;
    norm = levels.map((v) => v / loud);
    mid = median(norm);
  }

  const barsOf = (label: string) =>
    sections.filter((s) => s.label.split(' ')[0] === label);

  const drops = barsOf('Drop');
  const breakdowns = barsOf('Breakdown');
  const chorus = barsOf('Chorus');
  const builds = barsOf('Build');
  const grooves = barsOf('Groove');
  const intros = barsOf('Intro');
  const outros = barsOf('Outro');

  const found: Record<string, number> = {};
  found.start = 0;

  if (intros.length && intros[0].bars >= 8) {
    found.intro = intros[0].bar + Math.min(8, intros[0].bars - 4);
  } else if (norm.length) {
    found.intro = firstSteadyBar(norm, 8, nBars, mid);
  } else {
    found.intro = 8;
  }

  const firstPeak = drops.length ? drops[0].bar : null;
  if (builds.length) {
    found.build = builds[0].bar;
  } else if (firstPeak !== null) {
    found.build = Math.max(found.intro + minBars, firstPeak - 16);
  } else {
    found.build = Math.min(nBars - 1, found.intro + 16);
  }

  if (firstPeak !== null) {
    found.drop = firstPeak;
  } else if (grooves.length) {
    found.drop = grooves[0].bar;
  } else {
    found.drop = Math.min(nBars - 1, found.build + 16);
  }

  const after = breakdowns.filter((b) => b.bar > found.drop).map((b) => b.bar);
  found.breakdown = after.length ? after[0] : Math.min(nBars - 1, found.drop + 32);

  const rebuild = builds.filter((b) => b.bar > found.breakdown).map((b) => b.bar);
  if (rebuild.length) {
    found.rebuild = rebuild[0];
  } else {
    const back = [...drops, ...grooves, ...chorus]
      .filter((b) => b.bar > found.breakdown)
      .map((b) => b.bar);
    found.rebuild = back.length ? back[0] : Math.min(nBars - 1, found.breakdown + 16);
  }

  const peaks = [...drops, ...chorus, ...grooves]
    .filter((b) => b.bar > found.breakdown)
    .map((b) => b.bar);
  if (peaks.length) {
    found.drop_last = peaks[peaks.length - 1];
    if (found.rebuild >= found.drop_last - 8) {
      found.rebuild = Math.max(found.breakdown + 4, found.drop_last - 16);
    }
  } else {
    found.drop_last = found.rebuild;
  }

  const lastPhrase = Math.max(0, Math.floor((nBars - 32) / 8) * 8);
  if (
    outros.length &&
    outros[outros.length - 1].bar >= nBars * 0.55 &&
    outros[outros.length - 1].bar <= nBars - 16
  ) {
    found.outro = outros[outros.length - 1].bar;
  } else {
    found.outro = lastPhrase;
  }

  let phase = 0;
  if (bands && bands.low && bands.low.length) {
    const sr = beat.sample_rate || 44100.0;
    const barBoundariesSec: number[] = [];
    for (let b = 0; b <= nBars; b++) {
      const bi = b * BEATS_PER_BAR;
      const posS = bi < beats.length ? beats[bi][0] : fluidBeatToSample(beat, bi);
      barBoundariesSec.push(Math.max(0, posS / sr));
    }
    const heard = analyseStructure(bands, sr, beats[0][0], bar, nBars, barBoundariesSec);
    phase = heard.phase || 0;
    for (const k of ['intro', 'build', 'drop', 'breakdown', 'rebuild', 'outro'] as const) {
      if (heard[k] !== null) found[k] = heard[k]!;
    }
    if (heard.last_drop !== null) found.drop_last = heard.last_drop;
    if (found.build >= found.drop) {
      found.build = Math.max(found.intro + 4, found.drop - 16);
    }
    if (!(found.drop < found.breakdown && found.breakdown < found.drop_last) && heard.breakdown === null) {
      found.breakdown =
        found.drop + Math.max(16, Math.floor((found.drop_last - found.drop) / 2));
    }
    if (!(found.breakdown < found.rebuild && found.rebuild < found.drop_last)) {
      found.rebuild = Math.max(found.breakdown + 4, found.drop_last - 8);
    }
    if (heard.first_bar >= 4) {
      found.start = heard.first_bar;
    }
  }

  const phrase = nBars >= 80 ? 8 : 4;
  phase = phase % phrase;
  const onLine = (x: number) => {
    const clamped = Math.max(0, Math.min(nBars - 1, x));
    return Math.max(0, phase + Math.round((clamped - phase) / phrase) * phrase);
  };

  let bars = ARRANGEMENT_PADS.map(([, , k]) => onLine(found[k]));
  bars[0] = found.start ? Math.trunc(found.start) : 0;
  let firstLine = phase + phrase;
  while (firstLine < bars[0] + phrase) firstLine += phrase;
  bars[1] = Math.max(firstLine, bars[1]);

  const gaps = new Array(bars.length - 1).fill(phrase);
  const endLimit = phase + Math.floor((nBars - 16 - phase) / phrase) * phrase;
  bars[bars.length - 1] = Math.min(bars[bars.length - 1], Math.max(0, endLimit));
  for (let i = bars.length - 2; i >= 1; i--) {
    bars[i] = Math.min(bars[i], bars[i + 1] - gaps[i]);
  }
  for (let i = 1; i < bars.length; i++) {
    bars[i] = Math.max(bars[i], bars[i - 1] + gaps[i - 1]);
  }
  if (bars[bars.length - 1] > nBars - 1) {
    const span = Math.max(1, nBars - 1);
    bars = bars.map((_, i) => Math.round((i * span) / (bars.length - 1)));
  }

  return ARRANGEMENT_PADS.map(([label, group], idx) => [label, group, bars[idx]]);
}

function arrangementCues(
  beat: BeatData,
  samples: [number, number][] | null | undefined,
  o: GenOpts,
  step: number,
  origin: number,
  bands?: BandCurves | null
): QuickCueSlot[] {
  const points = arrangementPoints(
    beat,
    samples,
    o.structure_min_bars ?? 8,
    o.structure_max_bars ?? 64,
    bands
  );
  if (!points.length) return [];
  const cues: QuickCueSlot[] = [];
  for (const [label, group, bar] of points) {
    const pos = snapPos(origin + bar * step * BEATS_PER_BAR, step, 'bar', origin);
    const energy = energyOf(samples || [], step, pos);
    const pad: GenOpts = {
      ...o,
      colour_by: 'group',
      _group: group,
      _section: group,
    };
    cues.push({
      label,
      pos: snapPosFluid(beat, fluidBeatToSample(beat, bar * BEATS_PER_BAR), 'bar'),
      colour: colourFor(cues.length, pad, energy),
      energy,
      group,
    });
  }
  return cues;
}

function djayTrackSenseCues(
  beat: BeatData,
  samples: [number, number][] | null | undefined,
  o: GenOpts,
  step: number,
  origin: number,
  bands?: BandCurves | null
): QuickCueSlot[] {
  const points = arrangementPoints(
    beat,
    samples,
    o.structure_min_bars ?? 8,
    o.structure_max_bars ?? 64,
    bands
  );
  if (!points.length) {
    return structureCues(beat, samples, o, step, origin);
  }
  const ts = analyzeTrackSense(
    {
      id: 0,
      title: '',
      artist: '',
      bpmAnalyzed: beat.sample_rate && step ? (beat.sample_rate * 60) / step : 128,
      length: Math.round((beat.length || 0) / (beat.sample_rate || 44100)),
      path: '',
      key: null,
      quickCues: null,
      full_path: '',
      sample_rate: beat.sample_rate || 44100,
    },
    beat,
    bands
  );

  const labelByPoint = (idx: number, rawLabel: string): string => {
    switch (idx) {
      case 0:
        return 'Mix In';
      case 1:
        return ts && ts.vocalPresence >= 62 ? 'Vocal / Groove' : 'Phrase 1';
      case 2:
        return 'Build-Up';
      case 3:
        return 'Drop 1';
      case 4:
        return 'Breakdown';
      case 5:
        return 'Rebuild';
      case 6:
        return ts && ts.energyRating >= 8 ? 'Peak Drop 2' : 'Drop 2';
      case 7:
        return 'Mix Out';
      default:
        return rawLabel;
    }
  };

  const sectionForIdx = (idx: number): string =>
    ['Intro', 'Groove', 'Build', 'Drop', 'Breakdown', 'Build', 'Chorus', 'Outro'][idx] ||
    'Groove';

  return points.slice(0, MAX_CUES).map(([, , bar], idx) => {
    const rawPos = fluidBeatToSample(beat, bar * BEATS_PER_BAR);
    const pos = snapPosFluid(beat, rawPos, o.snap === 'beat' ? 'beat' : 'bar');
    const energy = energyOf(samples || [], step, pos);
    const section = sectionForIdx(idx);
    const pad: GenOpts = { ...o, colour_by: 'section', _section: section };
    return {
      label: labelByPoint(idx, section),
      pos,
      colour: colourFor(idx, pad, energy),
      energy,
      section,
    };
  });
}

function templateCues(
  beat: BeatData,
  samples: [number, number][] | null | undefined,
  o: GenOpts
): { label: string; pos: number }[] {
  const anchors = findAnchors(beat, samples, o.breakdown_min_bars ?? 16);
  const beats = beatTimes(beat);
  if (beats.length < 2) return [];
  const step = beats[1][0] - beats[0][0];
  const length = beat.length || beats[beats.length - 1][0];
  const cues: { label: string; pos: number }[] = [];
  for (const item of (o.template || []) as TemplateItem[]) {
    const anchor = item.anchor || 'start';
    if (!(anchor in anchors)) continue;
    const anchorBeat = fluidSampleToBeat(beat, anchors[anchor]);
    let pos = fluidBeatToSample(beat, anchorBeat + Number(item.beats || 0));
    pos = Math.max(0.0, Math.min(pos, Math.max(0.0, length - step)));
    cues.push({ label: item.label || anchor, pos });
  }
  const seen = new Set<number>();
  const unique: { label: string; pos: number }[] = [];
  for (const c of cues) {
    const key = Math.round(c.pos);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(c);
  }
  return unique;
}

export function generateCues(
  beat: BeatData,
  mode = 'phrases',
  phraseBars = 8,
  count = 8,
  startBeat = 0,
  minGapBars = 1,
  samples?: [number, number][] | null,
  opts?: GenOpts,
  bands?: BandCurves | null
): QuickCueSlot[] {
  let effectiveMode = mode || DEFAULTS.mode;
  const o = effectiveOpts(effectiveMode, opts);
  if (presetForMode(effectiveMode)) {
    effectiveMode = o.mode || effectiveMode;
  }

  const beats = beatTimes(beat);
  if (!beats.length) return [];
  const step = beats.length > 1 ? beats[1][0] - beats[0][0] : 0.0;
  if (step <= 0) return [];
  const origin = gridOrigin(beat);

  let positions: number[] = [];
  if (effectiveMode === 'thirds') {
    const total = beats.length;
    const n = Math.max(1, count);
    for (let i = 0; i < n; i++) {
      const idx = Math.min(Math.round((total * (i + 0.5)) / n), total - 1);
      positions.push(beats[idx][0]);
    }
  } else if (effectiveMode === 'intro_outro') {
    const total = beats.length;
    const idxs = [
      0,
      Math.floor(total * 0.1),
      Math.floor(total * 0.25),
      Math.floor(total * 0.5),
      Math.floor(total * 0.65),
      Math.floor(total * 0.8),
      Math.floor(total * 0.92),
    ];
    positions = idxs.slice(0, count).map((i) => beats[Math.min(i, total - 1)][0]);
  } else if (effectiveMode === 'structure') {
    return structureCues(beat, samples, o, step, origin);
  } else if (effectiveMode === 'arrangement') {
    return arrangementCues(beat, samples, o, step, origin, bands);
  } else if (effectiveMode === 'djay_tracksense') {
    return djayTrackSenseCues(beat, samples, o, step, origin, bands);
  } else if (effectiveMode === 'template') {
    const tpl = templateCues(beat, samples, o);
    if (!tpl.length) return [];
    const maxCues = Math.max(1, Math.min(MAX_CUES, Math.trunc(o.max_cues || 8)));
    const out: QuickCueSlot[] = [];
    for (let i = 0; i < Math.min(tpl.length, maxCues); i++) {
      const c = tpl[i];
      const energy = energyOf(samples || [], step, c.pos);
    out.push({
      label: o.cue_labels && o.cue_labels.length ? cueLabel(i, o, energy) : c.label,
      pos: snapPos(c.pos, step, o.snap || 'bar', origin, beat),
      colour: colourFor(i, o, energy),
      energy,
    });
  }
  const gap = (o.min_gap_bars ?? 2) * BEATS_PER_BAR * step;
  const kept: QuickCueSlot[] = [];
  for (const c of out) {
    if (!kept.length || Math.abs(c.pos - kept[kept.length - 1].pos) >= gap - 1e-6) {
      kept.push(c);
    }
  }
  return kept;
  } else if (effectiveMode === 'mik') {
    positions = mikPositions(beats, step, o, samples);
  } else {
    const per = BEATS_PER_BAR * Math.max(1, phraseBars);
    for (let i = startBeat; i < beats.length && positions.length < count; i += per) {
      positions.push(beats[i][0]);
    }
  }

  const unit = effectiveMode === 'mik' ? o.snap || 'bar' : 'beat';
  positions = positions.map((p) => snapPos(p, step, unit, origin, beat));
  const gap =
    (effectiveMode === 'mik' ? o.min_gap_bars ?? 4 : minGapBars) *
    BEATS_PER_BAR *
    step;
  const filtered: number[] = [];
  for (const p of [...positions].sort((a, b) => a - b)) {
    if (!filtered.length || p - filtered[filtered.length - 1] >= gap - 1e-6) {
      filtered.push(p);
    }
  }

  const maxCues = effectiveMode === 'mik' ? Math.trunc(o.max_cues || 8) : count;
  const capped = filtered.slice(0, Math.max(1, Math.min(MAX_CUES, maxCues)));

  return capped.map((pos, i) => {
    const energy = energyOf(samples || [], step, pos);
    return {
      label: cueLabel(i, o, energy),
      pos: Math.round(pos),
      colour: colourFor(i, o, energy),
      energy,
    };
  });
}

/**
 * Generate DJ phrase-aligned Intro (8-bar) & Active Outro (8-bar) saved loops
 * directly on the active BeatData grid.
 */
export function buildPhraseLoops(
  cues: QuickCueSlot[],
  beat: BeatData,
  sr: number,
  lengthSamples: number
): LoopSlot[] {
  const loops = emptyLoops();
  const safeSr = sr > 0 ? sr : beat.sample_rate || 44100;
  const totalLen = lengthSamples > 0 ? lengthSamples : beat.length || 0;
  const bt = beatTimes(beat);
  if (bt.length < 16 || totalLen <= 0) return loops;

  const totalBars = Math.floor(bt.length / BEATS_PER_BAR);
  const loopBars = totalBars >= 40 ? 8 : totalBars >= 16 ? 4 : 0;
  if (loopBars <= 0) return loops;

  const activeCues = cues
    .filter((c) => c.pos !== undefined && c.pos >= 0 && !Number.isNaN(c.pos))
    .slice()
    .sort((a, b) => a.pos - b.pos);

  // Slot 1 (index 0): 8-bar Intro Loop
  const introStartAnchor = activeCues.length ? activeCues[0].pos : bt[0][0];
  const introStartBar = Math.max(0, Math.round(fluidSampleToBeat(beat, introStartAnchor) / BEATS_PER_BAR));
  const introEndBar = Math.min(totalBars - 1, introStartBar + loopBars);
  if (introEndBar > introStartBar) {
    const startPos = Math.max(0, snapPosFluid(beat, fluidBeatToSample(beat, introStartBar * BEATS_PER_BAR), 'bar'));
    const endPos = Math.min(
      totalLen - Math.round(safeSr * 0.05),
      snapPosFluid(beat, fluidBeatToSample(beat, introEndBar * BEATS_PER_BAR), 'bar')
    );
    if (endPos > startPos + safeSr) {
      loops[0] = {
        label: `Intro Loop (${loopBars}b)`,
        startPos: Math.round(startPos),
        endPos: Math.round(endPos),
        isStartSet: true,
        isEndSet: true,
        isActiveOnLoad: false,
        colour: new Uint8Array([0xff, 0x20, 0xc6, 0x7c]),
      };
    }
  }

  // Slot 2 (index 1): 8-bar Outro Active Loop near MIX-OUT or final bars
  const mixOutCue =
    activeCues.find((c) => /mix[\s-]*out|outro/i.test(c.label || '')) ||
    (activeCues.length >= 2 ? activeCues[activeCues.length - 1] : null);
  let outroStartBar = Math.max(introEndBar + 4, totalBars - loopBars - 2);
  if (mixOutCue) {
    const candBar = Math.round(fluidSampleToBeat(beat, mixOutCue.pos) / BEATS_PER_BAR);
    if (candBar >= introEndBar + 4 && candBar + loopBars <= totalBars) {
      outroStartBar = candBar;
    }
  }
  const outroEndBar = Math.min(totalBars, outroStartBar + loopBars);
  if (outroEndBar - outroStartBar >= 4) {
    const startPos = Math.max(0, snapPosFluid(beat, fluidBeatToSample(beat, outroStartBar * BEATS_PER_BAR), 'bar'));
    const endPos = Math.min(
      totalLen - Math.round(safeSr * 0.02),
      snapPosFluid(beat, fluidBeatToSample(beat, outroEndBar * BEATS_PER_BAR), 'bar')
    );
    if (endPos > startPos + safeSr && startPos >= (loops[0].endPos > 0 ? loops[0].endPos : 0)) {
      loops[1] = {
        label: `Outro Active (${outroEndBar - outroStartBar}b)`,
        startPos: Math.round(startPos),
        endPos: Math.round(endPos),
        isStartSet: true,
        isEndSet: true,
        isActiveOnLoad: true,
        colour: new Uint8Array([0xff, 0x15, 0x8e, 0xe2]),
      };
    }
  }

  return loops;
}
