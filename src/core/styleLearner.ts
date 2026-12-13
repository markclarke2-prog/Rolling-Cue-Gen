/**
 * "Learn my style" (v1.8.1):
 * Scans tracks with 3 or more hand-set hot cues in the loaded Engine DJ database
 * (skipping program-generated cues marked with *), learns each pad's typical
 * track fraction, most common name, and most common colour, and places cues on
 * new tracks at those positions snapped to the nearest phrase change.
 */

import {
  BEATS_PER_BAR,
  beatTimes,
  gridOrigin,
  hexToRgba,
  rgbaToHex,
  snapPos,
} from './autocue';
import {
  BeatData,
  CUE_COUNT,
  DEFAULT_COLOURS,
  EngineLibrary,
  QuickCueSlot,
  decodeBeatData,
  decodeQuickCues,
} from './engineLib';
import { LearnedStylePad, LearnedStyleProfile } from './settingsStore';

export function isProgramMarkedCue(label: string | null | undefined): boolean {
  const s = String(label || '').trim();
  if (!s) return false;
  return s.includes('*');
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function modeString(values: string[], fallback: string): string {
  if (!values.length) return fallback;
  const counts = new Map<string, number>();
  let best = values[0];
  let bestCount = 0;
  for (const v of values) {
    const next = (counts.get(v) || 0) + 1;
    counts.set(v, next);
    if (next > bestCount) {
      best = v;
      bestCount = next;
    }
  }
  return best || fallback;
}

export function learnStyleFromLibrary(lib: EngineLibrary): {
  profile: LearnedStyleProfile | null;
  tracksScanned: number;
  qualifyingTracks: number;
  skippedAutoCues: number;
} {
  const allTracks = lib.tracks();
  const padFracs: number[][] = Array.from({ length: CUE_COUNT }, () => []);
  const padLabels: string[][] = Array.from({ length: CUE_COUNT }, () => []);
  const padColours: string[][] = Array.from({ length: CUE_COUNT }, () => []);

  let qualifyingTracks = 0;
  let skippedAutoCues = 0;

  for (const t of allTracks) {
    const pd = lib.performanceData(t.id);
    if (!pd || !pd.quickCues) continue;

    let sr = t.sample_rate || 44100;
    let totalSamples = 0;
    if (pd.beatData) {
      try {
        const beat = decodeBeatData(pd.beatData);
        if (beat.sample_rate) sr = beat.sample_rate;
        if (beat.length) totalSamples = beat.length;
      } catch {
        // fallback to track.length below
      }
    }
    if (!totalSamples && t.length) {
      const secs = t.length > 1e5 ? t.length / 1e7 : t.length;
      totalSamples = secs * sr;
    }
    if (!totalSamples || totalSamples <= 0) continue;

    let decoded;
    try {
      decoded = decodeQuickCues(pd.quickCues);
    } catch {
      continue;
    }

    const handCues: { pad: number; pos: number; label: string; colourHex: string }[] = [];
    for (let pad = 0; pad < CUE_COUNT && pad < decoded.cues.length; pad++) {
      const c = decoded.cues[pad];
      if (c.pos === undefined || c.pos === null || c.pos < 0 || Number.isNaN(c.pos)) {
        continue;
      }
      if (isProgramMarkedCue(c.label)) {
        skippedAutoCues += 1;
        continue;
      }
      const cleanLabel = (c.label || '').trim() || `Cue ${pad + 1}`;
      const colourHex = rgbaToHex(
        c.colour && c.colour.length === 4 ? c.colour : DEFAULT_COLOURS[pad]
      );
      handCues.push({
        pad,
        pos: c.pos,
        label: cleanLabel,
        colourHex,
      });
    }

    if (handCues.length < 3) continue;

    qualifyingTracks += 1;
    for (const hc of handCues) {
      const frac = Math.max(0, Math.min(1, hc.pos / totalSamples));
      padFracs[hc.pad].push(frac);
      padLabels[hc.pad].push(hc.label);
      padColours[hc.pad].push(hc.colourHex);
    }
  }

  if (qualifyingTracks === 0) {
    return {
      profile: null,
      tracksScanned: allTracks.length,
      qualifyingTracks: 0,
      skippedAutoCues,
    };
  }

  const pads: LearnedStylePad[] = [];
  for (let pad = 0; pad < CUE_COUNT; pad++) {
    if (!padFracs[pad].length) continue;
    pads.push({
      pad,
      frac: Math.round(median(padFracs[pad]) * 10000) / 10000,
      label: modeString(padLabels[pad], `Cue ${pad + 1}`),
      colour: modeString(padColours[pad], rgbaToHex(DEFAULT_COLOURS[pad])),
      samples: padFracs[pad].length,
    });
  }

  if (!pads.length) {
    return {
      profile: null,
      tracksScanned: allTracks.length,
      qualifyingTracks: 0,
      skippedAutoCues,
    };
  }

  return {
    profile: {
      tracksUsed: qualifyingTracks,
      totalTracksScanned: allTracks.length,
      learnedAt: new Date().toISOString(),
      pads,
    },
    tracksScanned: allTracks.length,
    qualifyingTracks,
    skippedAutoCues,
  };
}

export function styleCues(
  beat: BeatData,
  profile: LearnedStyleProfile,
  phraseBars = 8,
  snap: 'bar' | 'beat' = 'bar'
): QuickCueSlot[] {
  if (!profile?.pads?.length) return [];
  const beats = beatTimes(beat);
  if (!beats.length) return [];
  const step = beats.length > 1 ? beats[1][0] - beats[0][0] : 0;
  if (step <= 0) return [];
  const origin = gridOrigin(beat);
  const total = beat.length || beats[beats.length - 1][0];
  if (!total || total <= 0) return [];

  const barSamples = step * BEATS_PER_BAR;
  const pBars = Math.max(1, Math.trunc(phraseBars || 8));
  const phraseSamples = barSamples * pBars;
  const maxPos = Math.max(0, total - barSamples * 0.5);

  const slots: QuickCueSlot[] = Array.from({ length: CUE_COUNT }, () => ({
    label: '',
    pos: -1,
    colour: new Uint8Array([0, 0, 0, 0]),
  }));

  const sortedPads = [...profile.pads].sort((a, b) => a.pad - b.pad);
  let lastPlacedPos = -1;

  for (const padSpec of sortedPads) {
    if (padSpec.pad < 0 || padSpec.pad >= CUE_COUNT) continue;
    const rawTarget = Math.max(0, Math.min(maxPos, padSpec.frac * total));
    // Snap to nearest phrase boundary from beat grid origin
    let phraseIdx = Math.round((rawTarget - origin) / phraseSamples);
    let snapped = origin + phraseIdx * phraseSamples;
    snapped = snapPos(Math.max(0, snapped), step, snap, origin, beat);

    if (snapped > maxPos) {
      snapped = snapPos(maxPos, step, snap, origin, beat);
    }
    if (snapped < 0) snapped = 0;

    // Avoid collapsing distinct adjacent pads onto the exact same sample if room remains
    if (lastPlacedPos >= 0 && Math.abs(snapped - lastPlacedPos) < barSamples * 0.5) {
      const bumped = Math.round(lastPlacedPos + phraseSamples);
      if (bumped <= maxPos) {
        snapped = snapPos(bumped, step, snap, origin, beat);
      } else {
        const bumpedBar = Math.round(lastPlacedPos + barSamples);
        if (bumpedBar <= maxPos) {
          snapped = snapPos(bumpedBar, step, snap, origin, beat);
        }
      }
    }

    lastPlacedPos = snapped;
    slots[padSpec.pad] = {
      label: padSpec.label.slice(0, 40) || `Cue ${padSpec.pad + 1}`,
      pos: Math.round(snapped),
      colour: new Uint8Array(hexToRgba(padSpec.colour, DEFAULT_COLOURS[padSpec.pad])),
    };
  }

  // Fill empty trailing slots stay pos: -1, return dense active cues if needed or full 8 slots.
  // Encode expects length 8 array where empty has pos: -1, while preview filters pos >= 0.
  return slots;
}
