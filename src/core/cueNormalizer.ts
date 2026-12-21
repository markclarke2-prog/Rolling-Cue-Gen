/**
 * Cue-Point Normalizer, Colour Palette Remapper & Auto Outro Safety Loop
 * - Sorts hot cues chronologically into Pads 1..8
 * - Removes near-duplicate cues within 1 beat
 * - Cleans generic labels ("HOT CUE 1", "Cue A", etc.) into clean DJ roles
 * - Remaps pad colours across 4 DJ colour schemes (Engine DJ, Rekordbox, Serato, Role-Based)
 * - Optionally writes an 8-bar / 16-bar Outro Safety Loop into Saved Loop slot 1 (or first free slot)
 *
 * SAFETY: Stages edits only in the in-memory Engine DJ m.db session; never modifies disk audio files.
 */

import {
  CUE_COUNT,
  DEFAULT_COLOURS,
  EngineLibrary,
  LOOP_COUNT,
  LoopSlot,
  QuickCueSlot,
  TrackRow,
  decodeBeatData,
  decodeLoops,
  decodeQuickCues,
  encodeLoops,
  encodeQuickCues,
} from './engineLib';
import { fluidBeatToSample } from './djayPro';
import {
  MemoryCueItem,
  MemoryCueMap,
  batchUpdateMemoryCues,
  loadMemoryCuesMap,
  mergeHotCuesIntoMemoryCues,
  promoteMemoryCuesToHotSlots,
} from './memoryCuesStore';

export type CuePaletteId =
  | 'keep'
  | 'engine_classic'
  | 'rekordbox_rgb'
  | 'serato_vivid'
  | 'role_semantic';

export type MainCueAlignMode = 'keep' | 'first_cue' | 'beat_one';

export interface CueNormalizeOptions {
  sortChronological: boolean;
  dedupeWithinBeat: boolean;
  standardizeGenericLabels: boolean;
  /** Lexicon-style cleanup: comma-separated cue label keywords to remove (e.g. "Intro, Scratch") */
  removeLabelPattern?: string;
  /** Engine DJ native Main Load Cue alignment */
  mainCueMode?: MainCueAlignMode;
  /** Copy active Hot Cues into the track's Rekordbox-style Memory Cues bank (up to 10) */
  copyHotToMemory?: boolean;
  /** Fill free Engine DJ Hot Cue pads (1–8) from stored Memory Cues */
  promoteMemoryToHot?: boolean;
  palette: CuePaletteId;
  addOutroSafetyLoop: boolean;
  outroLoopBars: 4 | 8 | 16;
  outroLoopActiveOnLoad: boolean;
  /** Optional 4/8/16-bar Intro / Mix-In Loop on beatgrid Beat 1 */
  addMixInLoop?: boolean;
  mixInLoopBars?: 4 | 8 | 16;
}

export interface CueNormalizePreview {
  totalTracks: number;
  tracksWithCues: number;
  cueTracksModified: number;
  dedupedCueCount: number;
  removedByLabelCount: number;
  relabeledCueCount: number;
  reorderedTracks: number;
  recoloredTracks: number;
  mainCueUpdatedTracks: number;
  memoryCueTracksSynced: number;
  promotedFromMemoryCount: number;
  outroLoopsAdded: number;
  mixInLoopsAdded: number;
}

export interface CueNormalizeResult extends CueNormalizePreview {
  backup: string | null;
}

export const CUE_PALETTES: Record<
  Exclude<CuePaletteId, 'keep'>,
  { name: string; description: string; argb: [number, number, number, number][] }
> = {
  engine_classic: {
    name: 'Engine DJ Classic',
    description: 'Denon Prime default yellow → orange → purple → red → green → teal → cyan → blue.',
    argb: DEFAULT_COLOURS,
  },
  rekordbox_rgb: {
    name: 'Pioneer / Rekordbox',
    description: 'Rekordbox pad layout: Emerald, Cyan, Blue, Purple, Magenta, Red, Orange, Yellow.',
    argb: [
      [0xff, 0x28, 0xe2, 0x14],
      [0xff, 0x00, 0xe0, 0xff],
      [0xff, 0x20, 0x60, 0xff],
      [0xff, 0xaa, 0x33, 0xff],
      [0xff, 0xff, 0x33, 0xaa],
      [0xff, 0xe6, 0x22, 0x22],
      [0xff, 0xff, 0x88, 0x11],
      [0xff, 0xff, 0xdd, 0x22],
    ],
  },
  serato_vivid: {
    name: 'Serato DJ Vivid',
    description: 'Serato classic cue colours: Red, Orange, Blue, Yellow, Green, Purple, Cyan, Pink.',
    argb: [
      [0xff, 0xcc, 0x00, 0x00],
      [0xff, 0xcc, 0x55, 0x00],
      [0xff, 0x00, 0x66, 0xff],
      [0xff, 0xcc, 0xbb, 0x00],
      [0xff, 0x00, 0xb8, 0x4d],
      [0xff, 0x99, 0x33, 0xff],
      [0xff, 0x00, 0xbb, 0xdd],
      [0xff, 0xff, 0x44, 0x99],
    ],
  },
  role_semantic: {
    name: 'Role-Based (Intro / Drop / Vocal / Out)',
    description: 'Colours pads by cue label meaning: Intro=Blue, Build=Amber, Drop=Red, Break=Purple, Vocal=Pink, Mix-Out=Green.',
    argb: [
      [0xff, 0x1d, 0x9b, 0xf0], // Intro (Blue)
      [0xff, 0xf5, 0x9e, 0x0b], // Build (Amber)
      [0xff, 0xef, 0x44, 0x44], // Drop 1 (Red)
      [0xff, 0xa8, 0x55, 0xf7], // Break (Purple)
      [0xff, 0xec, 0x48, 0x99], // Vocal (Pink)
      [0xff, 0xef, 0x44, 0x44], // Drop 2 (Red)
      [0xff, 0x10, 0xb9, 0x81], // Mix Out (Green)
      [0xff, 0x06, 0xb6, 0xd4], // Outro (Cyan)
    ],
  },
};

const GENERIC_LABEL_RE =
  /^(|hot\s*cue\s*\d*|cue\s*[a-h0-9]*|pad\s*\d*|memory\s*\d*|point\s*\d*|c\d+|#\d+)$/i;

function colourForRoleLabel(label: string, slotIdx: number): Uint8Array {
  const s = label.toLowerCase();
  if (/mix\s*out|outro|fade|end/.test(s)) return new Uint8Array([0xff, 0x10, 0xb9, 0x81]); // green
  if (/drop|peak|chorus|climax|bass/.test(s)) return new Uint8Array([0xff, 0xef, 0x44, 0x44]); // red
  if (/vocal|vox|hook|verse|acapella/.test(s)) return new Uint8Array([0xff, 0xec, 0x48, 0x99]); // pink
  if (/break|bridge|mid|calm/.test(s)) return new Uint8Array([0xff, 0xa8, 0x55, 0xf7]); // purple
  if (/build|riser|pre|lift/.test(s)) return new Uint8Array([0xff, 0xf5, 0x9e, 0x0b]); // amber
  if (/intro|mix\s*in|start|beat\s*1/.test(s)) return new Uint8Array([0xff, 0x1d, 0x9b, 0xf0]); // blue
  const fallback = CUE_PALETTES.role_semantic.argb[slotIdx % 8];
  return new Uint8Array(fallback);
}

function inferRoleLabel(posSec: number, durationSec: number, idx: number, total: number): string {
  const frac = durationSec > 10 ? posSec / durationSec : idx / Math.max(1, total);
  if (idx === 0 && frac < 0.2) return 'Intro';
  if (idx === total - 1 && frac > 0.72) return 'Mix Out';
  if (frac < 0.24) return 'Build';
  if (frac < 0.48) return 'Drop 1';
  if (frac < 0.64) return 'Break';
  if (frac < 0.82) return 'Drop 2';
  return 'Outro';
}

function coloursEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== 4 || b.length !== 4) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

function parseLabelRemovalTokens(pattern?: string): string[] {
  if (!pattern || !pattern.trim()) return [];
  return pattern
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function normalizeTrackCuesAndLoops(
  lib: EngineLibrary,
  track: TrackRow,
  opts: CueNormalizeOptions,
  memoryMap: MemoryCueMap
): {
  cueBlob: Uint8Array | null;
  memoryCuesNext: MemoryCueItem[] | null;
  loopPayload: { loops: Uint8Array; activeOnLoadMask: number } | null;
  hasCues: boolean;
  deduped: number;
  removedByLabel: number;
  relabeled: number;
  reordered: boolean;
  recolored: boolean;
  mainCueUpdated: boolean;
  promotedFromMemory: number;
  outroLoopAdded: boolean;
  mixInLoopAdded: boolean;
} {
  const sr = track.sample_rate > 0 ? track.sample_rate : 44100;
  const durationSec =
    track.length > 1e5 ? track.length / 1e7 : Math.max(0, Number(track.length || 0));
  const bpm = track.bpmAnalyzed > 40 && track.bpmAnalyzed < 260 ? track.bpmAnalyzed : 128;
  const beatSamples = (60 / bpm) * sr;

  const decoded = decodeQuickCues(track.quickCues);
  const existingMem = memoryMap[String(track.id)] || [];
  let baseSlots: QuickCueSlot[] = decoded.cues.map((c) => ({
    label: c.label,
    pos: c.pos,
    colour: new Uint8Array(c.colour),
  }));

  let promotedFromMemory = 0;
  if (opts.promoteMemoryToHot && existingMem.length > 0) {
    const promotedRes = promoteMemoryCuesToHotSlots(existingMem, baseSlots, sr);
    if (promotedRes.promoted > 0) {
      baseSlots = promotedRes.nextSlots;
      promotedFromMemory = promotedRes.promoted;
    }
  }

  const activeBefore = baseSlots
    .map((c, idx) => ({ ...c, origIdx: idx }))
    .filter((c) => c.pos >= 0);

  let cueBlob: Uint8Array | null = null;
  let deduped = 0;
  let removedByLabel = 0;
  let relabeled = 0;
  let reordered = false;
  let recolored = false;
  let mainCueUpdated = false;
  let finalSlots: QuickCueSlot[] = baseSlots;

  const removeTokens = parseLabelRemovalTokens(opts.removeLabelPattern);

  if (activeBefore.length > 0 || opts.mainCueMode === 'beat_one') {
    let working: (QuickCueSlot & { origIdx: number })[] = activeBefore.map((c) => ({
      ...c,
      colour: new Uint8Array(c.colour),
    }));

    if (removeTokens.length > 0 && working.length > 0) {
      const filtered: typeof working = [];
      for (const c of working) {
        const lbl = (c.label || '').trim().toLowerCase();
        const matches = lbl && removeTokens.some((tok) => lbl.includes(tok));
        if (matches) {
          removedByLabel += 1;
        } else {
          filtered.push(c);
        }
      }
      working = filtered;
    }

    if (opts.sortChronological && working.length > 0) {
      const sorted = [...working].sort((a, b) => a.pos - b.pos);
      for (let i = 0; i < sorted.length; i++) {
        if (sorted[i].origIdx !== working[i].origIdx || sorted[i].origIdx !== i) {
          reordered = true;
          break;
        }
      }
      working = sorted;
    }

    if (opts.dedupeWithinBeat && working.length > 1) {
      const kept: typeof working = [];
      for (const c of working) {
        const dup = kept.some((k) => Math.abs(k.pos - c.pos) <= beatSamples * 0.85);
        if (dup) {
          deduped += 1;
        } else {
          kept.push(c);
        }
      }
      working = kept;
    }

    if (opts.standardizeGenericLabels && working.length > 0) {
      working = working.map((c, idx) => {
        const trimmed = (c.label || '').trim();
        if (GENERIC_LABEL_RE.test(trimmed)) {
          const nextLabel = inferRoleLabel(c.pos / sr, durationSec, idx, working.length);
          if (nextLabel !== trimmed) {
            relabeled += 1;
            return { ...c, label: nextLabel };
          }
        }
        return c;
      });
    }

    if (opts.palette !== 'keep' && working.length > 0) {
      const targetPalette = opts.palette;
      working = working.map((c, idx) => {
        const targetColour =
          targetPalette === 'role_semantic'
            ? colourForRoleLabel(c.label || '', idx)
            : new Uint8Array(CUE_PALETTES[targetPalette].argb[idx % 8]);
        if (!coloursEqual(c.colour, targetColour)) {
          recolored = true;
        }
        return { ...c, colour: targetColour };
      });
    }

    finalSlots = Array.from({ length: CUE_COUNT }, (_, idx) => {
      if (opts.sortChronological || deduped > 0 || removedByLabel > 0) {
        const item = working[idx];
        if (!item) {
          return { label: '', pos: -1, colour: new Uint8Array([0, 0, 0, 0]) };
        }
        return { label: item.label, pos: item.pos, colour: item.colour };
      }
      const match = working.find((w) => w.origIdx === idx);
      if (!match) {
        return { label: '', pos: -1, colour: new Uint8Array([0, 0, 0, 0]) };
      }
      return { label: match.label, pos: match.pos, colour: match.colour };
    });

    const firstPos = finalSlots.find((s) => s.pos >= 0)?.pos ?? decoded.main;
    let targetMain = decoded.main >= 0 ? decoded.main : firstPos;
    let nextOverridden = decoded.overridden;

    if (opts.mainCueMode === 'first_cue' && firstPos >= 0) {
      if (Math.abs(targetMain - firstPos) > sr * 0.02 || decoded.main < 0) {
        targetMain = firstPos;
        nextOverridden = 1;
        mainCueUpdated = true;
      }
    } else if (opts.mainCueMode === 'beat_one') {
      const pd = lib.performanceData(track.id);
      const bd = pd?.beatData ? decodeBeatData(pd.beatData) : null;
      if (bd && bd.grid.length >= 2) {
        let beatOneSample = fluidBeatToSample(bd, 0);
        if (beatOneSample < 0) beatOneSample = Math.max(0, bd.grid[0].pos);
        if (Math.abs(targetMain - beatOneSample) > sr * 0.02 || decoded.main < 0) {
          targetMain = beatOneSample;
          nextOverridden = 1;
          mainCueUpdated = true;
        }
      }
    }

    if (
      promotedFromMemory > 0 ||
      removedByLabel > 0 ||
      deduped > 0 ||
      relabeled > 0 ||
      reordered ||
      recolored ||
      mainCueUpdated
    ) {
      cueBlob = encodeQuickCues(finalSlots, targetMain, nextOverridden);
    }
  }

  let memoryCuesNext: MemoryCueItem[] | null = null;
  if (opts.copyHotToMemory) {
    const merged = mergeHotCuesIntoMemoryCues(finalSlots, sr, existingMem);
    if (merged.added > 0) {
      memoryCuesNext = merged.next;
    }
  }

  let loopPayload: { loops: Uint8Array; activeOnLoadMask: number } | null = null;
  let outroLoopAdded = false;
  let mixInLoopAdded = false;

  if ((opts.addOutroSafetyLoop || opts.addMixInLoop) && durationSec >= 45) {
    const pd = lib.performanceData(track.id);
    const existingLoops = decodeLoops(pd?.loops, pd?.activeOnLoadLoops ?? 0);
    const nextLoops: LoopSlot[] = existingLoops.slice(0, LOOP_COUNT).map((lp) => ({
      ...lp,
      colour: new Uint8Array(lp.colour),
    }));
    while (nextLoops.length < LOOP_COUNT) {
      nextLoops.push({
        label: '',
        startPos: -1,
        endPos: -1,
        isStartSet: false,
        isEndSet: false,
        isActiveOnLoad: false,
        colour: new Uint8Array([0, 0, 0, 0]),
      });
    }

    const bd = pd?.beatData ? decodeBeatData(pd.beatData) : null;
    const barSamples = beatSamples * 4;

    if (opts.addMixInLoop) {
      const alreadyHasMixIn = nextLoops.some(
        (lp) => lp.isStartSet && lp.isEndSet && /mix[\s-]*in|intro/i.test(lp.label || '')
      );
      if (!alreadyHasMixIn) {
        const bars = opts.mixInLoopBars || 8;
        let startSample = 0;
        if (bd && bd.grid.length >= 2) {
          startSample = Math.max(0, fluidBeatToSample(bd, 0));
        }
        const endSample = Math.min(durationSec * sr, startSample + barSamples * bars);
        if (endSample > startSample + sr * 2) {
          let targetSlot = nextLoops.findIndex((lp) => !lp.isStartSet || !lp.isEndSet);
          if (targetSlot < 0) targetSlot = 0;
          nextLoops[targetSlot] = {
            label: `Mix-In (${bars}b)`,
            startPos: startSample,
            endPos: endSample,
            isStartSet: true,
            isEndSet: true,
            isActiveOnLoad: false,
            colour: new Uint8Array([0xff, 0x08, 0x91, 0xb2]),
          };
          mixInLoopAdded = true;
        }
      }
    }

    if (opts.addOutroSafetyLoop) {
      const alreadyHasOutro = nextLoops.some(
        (lp) =>
          lp.isStartSet &&
          lp.isEndSet &&
          /outro|safety/i.test(lp.label || '')
      );

      if (!alreadyHasOutro) {
        const loopLenSamples = barSamples * opts.outroLoopBars;
        let endSample = Math.max(loopLenSamples + sr * 4, (durationSec - 12) * sr);

        if (bd && bd.grid.length >= 2) {
          const anchor = bd.grid[0];
          const barsFromAnchor = Math.max(
            opts.outroLoopBars,
            Math.floor((endSample - anchor.pos) / barSamples)
          );
          endSample = anchor.pos + barsFromAnchor * barSamples;
        }
        const startSample = Math.max(0, endSample - loopLenSamples);
        if (endSample > startSample + sr * 2) {
          let targetSlot = nextLoops.findIndex((lp) => !lp.isStartSet || !lp.isEndSet);
          if (targetSlot < 0) targetSlot = LOOP_COUNT - 1;
          nextLoops[targetSlot] = {
            label: `Outro Safety (${opts.outroLoopBars}b)`,
            startPos: startSample,
            endPos: endSample,
            isStartSet: true,
            isEndSet: true,
            isActiveOnLoad: opts.outroLoopActiveOnLoad,
            colour: new Uint8Array([0xff, 0x10, 0xb9, 0x81]),
          };
          outroLoopAdded = true;
        }
      }
    }

    if (outroLoopAdded || mixInLoopAdded) {
      const enc = encodeLoops(nextLoops);
      loopPayload = {
        loops: enc.blob,
        activeOnLoadMask: enc.activeOnLoadMask,
      };
    }
  }

  return {
    cueBlob,
    memoryCuesNext,
    loopPayload,
    hasCues: activeBefore.length > 0,
    deduped,
    removedByLabel,
    relabeled,
    reordered,
    recolored,
    mainCueUpdated,
    promotedFromMemory,
    outroLoopAdded,
    mixInLoopAdded,
  };
}

export function previewCueNormalization(
  lib: EngineLibrary,
  tracks: TrackRow[],
  opts: CueNormalizeOptions
): CueNormalizePreview {
  const memoryMap = loadMemoryCuesMap(lib.dbPath);
  let tracksWithCues = 0;
  let cueTracksModified = 0;
  let dedupedCueCount = 0;
  let removedByLabelCount = 0;
  let relabeledCueCount = 0;
  let reorderedTracks = 0;
  let recoloredTracks = 0;
  let mainCueUpdatedTracks = 0;
  let memoryCueTracksSynced = 0;
  let promotedFromMemoryCount = 0;
  let outroLoopsAdded = 0;
  let mixInLoopsAdded = 0;

  for (const t of tracks) {
    const res = normalizeTrackCuesAndLoops(lib, t, opts, memoryMap);
    if (res.hasCues) tracksWithCues += 1;
    if (res.cueBlob) cueTracksModified += 1;
    dedupedCueCount += res.deduped;
    removedByLabelCount += res.removedByLabel;
    relabeledCueCount += res.relabeled;
    if (res.reordered) reorderedTracks += 1;
    if (res.recolored) recoloredTracks += 1;
    if (res.mainCueUpdated) mainCueUpdatedTracks += 1;
    if (res.memoryCuesNext) memoryCueTracksSynced += 1;
    promotedFromMemoryCount += res.promotedFromMemory;
    if (res.outroLoopAdded) outroLoopsAdded += 1;
    if (res.mixInLoopAdded) mixInLoopsAdded += 1;
  }

  return {
    totalTracks: tracks.length,
    tracksWithCues,
    cueTracksModified,
    dedupedCueCount,
    removedByLabelCount,
    relabeledCueCount,
    reorderedTracks,
    recoloredTracks,
    mainCueUpdatedTracks,
    memoryCueTracksSynced,
    promotedFromMemoryCount,
    outroLoopsAdded,
    mixInLoopsAdded,
  };
}

export function applyCueNormalization(
  lib: EngineLibrary,
  tracks: TrackRow[],
  opts: CueNormalizeOptions
): CueNormalizeResult {
  const memoryMap = loadMemoryCuesMap(lib.dbPath);
  const cueUpdates = new Map<number, Uint8Array>();
  const memoryUpdates = new Map<number, MemoryCueItem[]>();
  const loopUpdates = new Map<number, { loops: Uint8Array; activeOnLoadMask: number }>();

  let tracksWithCues = 0;
  let dedupedCueCount = 0;
  let removedByLabelCount = 0;
  let relabeledCueCount = 0;
  let reorderedTracks = 0;
  let recoloredTracks = 0;
  let mainCueUpdatedTracks = 0;
  let promotedFromMemoryCount = 0;
  let outroLoopsAdded = 0;
  let mixInLoopsAdded = 0;

  for (const t of tracks) {
    const res = normalizeTrackCuesAndLoops(lib, t, opts, memoryMap);
    if (res.hasCues) tracksWithCues += 1;
    if (res.cueBlob) cueUpdates.set(t.id, res.cueBlob);
    if (res.memoryCuesNext) memoryUpdates.set(t.id, res.memoryCuesNext);
    if (res.loopPayload) loopUpdates.set(t.id, res.loopPayload);
    dedupedCueCount += res.deduped;
    removedByLabelCount += res.removedByLabel;
    relabeledCueCount += res.relabeled;
    if (res.reordered) reorderedTracks += 1;
    if (res.recolored) recoloredTracks += 1;
    if (res.mainCueUpdated) mainCueUpdatedTracks += 1;
    promotedFromMemoryCount += res.promotedFromMemory;
    if (res.outroLoopAdded) outroLoopsAdded += 1;
    if (res.mixInLoopAdded) mixInLoopsAdded += 1;
  }

  let backup: string | null = null;
  if (cueUpdates.size > 0 || loopUpdates.size > 0) {
    backup = lib.backup('cue-normalize');
  }
  if (cueUpdates.size > 0) {
    lib.writeQuickCues(cueUpdates);
  }
  if (loopUpdates.size > 0) {
    lib.writeLoops(loopUpdates);
  }
  const memoryCueTracksSynced = batchUpdateMemoryCues(lib.dbPath, memoryUpdates);

  return {
    totalTracks: tracks.length,
    tracksWithCues,
    cueTracksModified: cueUpdates.size,
    dedupedCueCount,
    removedByLabelCount,
    relabeledCueCount,
    reorderedTracks,
    recoloredTracks,
    mainCueUpdatedTracks,
    memoryCueTracksSynced,
    promotedFromMemoryCount,
    outroLoopsAdded,
    mixInLoopsAdded,
    backup,
  };
}
