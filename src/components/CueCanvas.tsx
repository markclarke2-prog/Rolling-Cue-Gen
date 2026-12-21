import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Bookmark, Lock, Pencil, Plus, Repeat, Trash2, ZoomIn, ZoomOut } from 'lucide-react';
import { argbHex } from '../core/autocue';
import type { BandCurves } from '../core/energy';
import {
  fluidBeatTimes,
  FluidBeatgridInfo,
  PhraseSyncMatch,
  SongSectionSpan,
  TrackSenseProfile,
} from '../core/djayPro';
import {
  BeatData,
  DEFAULT_COLOURS,
  LoopSlot,
  QuickCueSlot,
} from '../core/engineLib';
import {
  MAX_MEMORY_CUES,
  MemoryCueItem,
  computeNextCueCountdown,
  makeMemoryCueId,
  mergeHotCuesIntoMemoryCues,
  promoteMemoryCuesToHotSlots,
} from '../core/memoryCuesStore';
import { CuePreviewTuple, fmtTime, LoopPreviewItem } from '../core/planRunner';
import type { WaveformTheme } from '../core/settingsStore';
import { infoTip } from './InfoTooltip';

export type BeatgridAdjustAction =
  | { type: 'shift'; deltaMs: number }
  | { type: 'set_downbeat' }
  | { type: 'double_bpm' }
  | { type: 'halve_bpm' };

interface CueCanvasProps {
  cues: CuePreviewTuple[];
  total: number;
  message?: string;
  bgClass?: string;
  fontSize?: number;
  playheadSec?: number | null;
  bars?: (number | null)[];
  beat?: BeatData | null;
  bands?: BandCurves | null;
  energyRating?: number | null;
  sections?: SongSectionSpan[];
  fluidInfo?: FluidBeatgridInfo | null;
  trackSense?: TrackSenseProfile | null;
  phraseSyncMatch?: PhraseSyncMatch | null;
  activeCueIdx?: number | null;
  waveformTheme?: WaveformTheme;
  showCueBars?: boolean;
  loops?: LoopPreviewItem[];
  memoryCues?: MemoryCueItem[];
  mainCueSec?: number | null;
  rawCueSlots?: QuickCueSlot[];
  rawLoopSlots?: LoopSlot[];
  sampleRate?: number;
  gridLocked?: boolean;
  onCueClick?: (seconds: number, index: number) => void;
  onSeek?: (seconds: number) => void;
  onMoveCue?: (index: number, newSeconds: number) => void;
  onAdjustBeatgrid?: (action: BeatgridAdjustAction) => void;
  onUpdateCues?: (slots: QuickCueSlot[]) => void;
  onUpdateLoops?: (slots: LoopSlot[]) => void;
  onUpdateMemoryCues?: (cues: MemoryCueItem[]) => void;
  onSetMainCue?: (seconds: number) => void;
}

const ZOOM_STEPS = [1, 2, 4, 8, 16] as const;

function padTextInk(hex: string): string {
  const h = hex.replace('#', '');
  if (h.length !== 6) return '#10141c';
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const lum = (r * 299 + g * 587 + b * 114) / 1000;
  return lum > 152 ? '#10141c' : '#ffffff';
}

function colorForWaveColumn(
  rl: number,
  rm: number,
  rh: number,
  amp: number,
  theme: WaveformTheme
): string {
  if (theme === 'rekordbox_blue') {
    const bassGlow = Math.round(rl * 35);
    const bright = 0.45 + 0.55 * amp;
    const r = Math.min(180, Math.round((14 + rh * 120 + bassGlow) * bright));
    const g = Math.min(235, Math.round((115 + rm * 70 + rh * 45) * bright));
    const b = Math.min(255, Math.round((215 + rh * 40) * Math.max(0.65, bright)));
    return `rgb(${r}, ${g}, ${b})`;
  }
  if (theme === 'serato_rgb') {
    const r = Math.min(248, Math.max(20, Math.round(rl * 248 + rm * 40 + rh * 18)));
    const g = Math.min(220, Math.max(30, Math.round(rl * 42 + rm * 210 + rh * 165)));
    const b = Math.min(252, Math.max(36, Math.round(rl * 38 + rm * 70 + rh * 248)));
    return `rgb(${r}, ${g}, ${b})`;
  }
  if (theme === 'monochrome') {
    const shade = Math.round(58 + amp * 135);
    return `rgb(${shade}, ${shade + 8}, ${Math.min(225, shade + 18)})`;
  }
  // Default club_rgb: Warm Red/Amber (Bass), Emerald/Teal (Mid), Royal Blue (High)
  const r = Math.min(232, Math.max(24, Math.round(rl * 245 + rm * 35 + rh * 25)));
  const g = Math.min(185, Math.max(40, Math.round(rl * 68 + rm * 172 + rh * 110)));
  const b = Math.min(238, Math.max(45, Math.round(rl * 48 + rm * 138 + rh * 242)));
  return `rgb(${r}, ${g}, ${b})`;
}

const EMPTY_SECTIONS: SongSectionSpan[] = [];
const EMPTY_LOOPS: LoopPreviewItem[] = [];
const EMPTY_MEMORY_CUES: MemoryCueItem[] = [];

export const CueCanvas: React.FC<CueCanvasProps> = ({
  cues,
  total,
  message = 'Select a track to see its cue points',
  bgClass = 'bg-[#ffffff] dark:bg-[#111827]',
  fontSize = 0,
  playheadSec = null,
  bars,
  beat = null,
  bands = null,
  energyRating = null,
  sections = EMPTY_SECTIONS,
  fluidInfo = null,
  trackSense = null,
  phraseSyncMatch = null,
  activeCueIdx = null,
  waveformTheme = 'club_rgb',
  showCueBars = true,
  loops = EMPTY_LOOPS,
  memoryCues = EMPTY_MEMORY_CUES,
  mainCueSec = null,
  rawCueSlots,
  rawLoopSlots,
  sampleRate = 44100,
  gridLocked = false,
  onCueClick,
  onSeek,
  onMoveCue,
  onAdjustBeatgrid,
  onUpdateCues,
  onUpdateLoops,
  onUpdateMemoryCues,
  onSetMainCue,
}) => {
  const ts = Math.max(10, fontSize || 11);
  const shown = cues.slice(0, 8);
  const leftCol = shown.slice(0, 4);
  const rightCol = shown.slice(4, 8);

  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [viewStartRatio, setViewStartRatio] = useState<number>(0);
  const [hoverCueIdx, setHoverCueIdx] = useState<number | null>(null);
  const [draggingCue, setDraggingCue] = useState<{ idx: number; sec: number } | null>(null);
  const [showPadEditor, setShowPadEditor] = useState(false);
  const [editorTab, setEditorTab] = useState<'cues' | 'memory' | 'loops'>('cues');
  const [cueLabelDrafts, setCueLabelDrafts] = useState<Record<number, string>>({});
  const [loopLabelDrafts, setLoopLabelDrafts] = useState<Record<number, string>>({});
  const [memLabelDrafts, setMemLabelDrafts] = useState<Record<string, string>>({});

  const timelineRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(false);

  // Sync inline label drafts whenever the underlying track cue/loop slots change
  useEffect(() => {
    setCueLabelDrafts((prev) => (Object.keys(prev).length === 0 ? prev : {}));
  }, [rawCueSlots]);

  useEffect(() => {
    setLoopLabelDrafts((prev) => (Object.keys(prev).length === 0 ? prev : {}));
  }, [rawLoopSlots]);

  useEffect(() => {
    setMemLabelDrafts((prev) => (Object.keys(prev).length === 0 ? prev : {}));
  }, [memoryCues]);

  const effectiveSr = beat?.sample_rate && beat.sample_rate > 0 ? beat.sample_rate : sampleRate || 44100;
  const effectiveBpm = fluidInfo?.avgBpm && fluidInfo.avgBpm > 30 ? fluidInfo.avgBpm : 128;
  const secPerBeat = 60 / effectiveBpm;

  const snapSecToBeat = (sec: number): number => {
    const clamped = Math.min(Math.max(0, sec), Math.max(0, total));
    if (!beat || !beat.grid || beat.grid.length < 2) return clamped;
    const bt = fluidBeatTimes(beat);
    if (!bt.length) return clamped;
    let bestSec = clamped;
    let bestDist = Infinity;
    for (let i = 0; i < bt.length; i++) {
      const s = bt[i][0] / effectiveSr;
      const d = Math.abs(s - clamped);
      if (d < bestDist) {
        bestDist = d;
        bestSec = s;
      } else if (s > clamped && d > bestDist) {
        break;
      }
    }
    return bestDist <= secPerBeat * 0.6 ? Math.max(0, bestSec) : clamped;
  };

  const normalizedCueSlots: QuickCueSlot[] = useMemo(() => {
    const base = rawCueSlots ?? [];
    return Array.from({ length: 8 }, (_, i) => {
      const slot = base[i];
      if (slot) {
        return {
          label: slot.label || '',
          pos: Number.isFinite(slot.pos) ? slot.pos : -1,
          colour:
            slot.colour && slot.colour.length === 4
              ? new Uint8Array(slot.colour)
              : new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]),
        };
      }
      return {
        label: '',
        pos: -1,
        colour: new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]),
      };
    });
  }, [rawCueSlots]);

  const normalizedLoopSlots: LoopSlot[] = useMemo(() => {
    const base = rawLoopSlots ?? [];
    return Array.from({ length: 8 }, (_, i) => {
      const slot = base[i];
      if (slot) {
        return {
          label: slot.label || '',
          startPos: Number.isFinite(slot.startPos) ? slot.startPos : -1,
          endPos: Number.isFinite(slot.endPos) ? slot.endPos : -1,
          isStartSet: Boolean(slot.isStartSet && slot.startPos >= 0),
          isEndSet: Boolean(slot.isEndSet && slot.endPos > slot.startPos),
          isActiveOnLoad: Boolean(slot.isActiveOnLoad),
          colour:
            slot.colour && slot.colour.length === 4
              ? new Uint8Array(slot.colour)
              : new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]),
        };
      }
      return {
        label: '',
        startPos: -1,
        endPos: -1,
        isStartSet: false,
        isEndSet: false,
        isActiveOnLoad: false,
        colour: new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]),
      };
    });
  }, [rawLoopSlots]);

  const commitCueSlot = (idx: number, patch: Partial<QuickCueSlot>) => {
    if (!onUpdateCues) return;
    const next = normalizedCueSlots.map((slot, i) =>
      i === idx
        ? {
            ...slot,
            ...patch,
            colour:
              patch.colour && patch.colour.length === 4
                ? new Uint8Array(patch.colour)
                : slot.colour && slot.colour.length === 4 && (slot.colour[0] || slot.colour[1] || slot.colour[2] || slot.colour[3])
                ? new Uint8Array(slot.colour)
                : new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]),
          }
        : slot
    );
    onUpdateCues(next);
  };

  const commitLoopSlot = (idx: number, patch: Partial<LoopSlot>) => {
    if (!onUpdateLoops) return;
    const next = normalizedLoopSlots.map((slot, i) =>
      i === idx
        ? {
            ...slot,
            ...patch,
            colour:
              patch.colour && patch.colour.length === 4
                ? new Uint8Array(patch.colour)
                : new Uint8Array(slot.colour),
          }
        : slot
    );
    onUpdateLoops(next);
  };

  const addLoopAtPlayhead = (barsCount: number) => {
    if (!onUpdateLoops || total <= 0) return;
    const emptyIdx = normalizedLoopSlots.findIndex((s) => !(s.isStartSet && s.isEndSet && s.endPos > s.startPos));
    const targetIdx = emptyIdx >= 0 ? emptyIdx : 7;
    const rawStart = playheadSec !== null && playheadSec >= 0 ? playheadSec : 0;
    const startSec = snapSecToBeat(rawStart);
    const durSec = barsCount * 4 * secPerBeat;
    const endSec = Math.min(total, startSec + durSec);
    if (endSec <= startSec + 0.1) return;
    commitLoopSlot(targetIdx, {
      label: `${barsCount} Bar Loop`,
      startPos: startSec * effectiveSr,
      endPos: endSec * effectiveSr,
      isStartSet: true,
      isEndSet: true,
      isActiveOnLoad: targetIdx === 0 && !normalizedLoopSlots.some((l) => l.isActiveOnLoad),
      colour: new Uint8Array(DEFAULT_COLOURS[targetIdx % DEFAULT_COLOURS.length]),
    });
  };

  const addMemoryCueAtPlayhead = () => {
    if (!onUpdateMemoryCues || total <= 0 || memoryCues.length >= MAX_MEMORY_CUES) return;
    const rawStart = playheadSec !== null && playheadSec >= 0 ? playheadSec : 0;
    const posSec = snapSecToBeat(rawStart);
    const next: MemoryCueItem[] = [
      ...memoryCues,
      {
        id: makeMemoryCueId(),
        label: `Memory ${memoryCues.length + 1}`,
        posSec,
        colour: '#ef4444',
      },
    ].sort((a, b) => a.posSec - b.posSec);
    onUpdateMemoryCues(next.slice(0, MAX_MEMORY_CUES));
  };

  const updateMemoryCueItem = (id: string, patch: Partial<MemoryCueItem>) => {
    if (!onUpdateMemoryCues) return;
    const next = memoryCues
      .map((m) => (m.id === id ? { ...m, ...patch } : m))
      .sort((a, b) => a.posSec - b.posSec);
    onUpdateMemoryCues(next);
  };

  const deleteMemoryCueItem = (id: string) => {
    if (!onUpdateMemoryCues) return;
    onUpdateMemoryCues(memoryCues.filter((m) => m.id !== id));
  };

  const nextCueCountdown = useMemo(
    () =>
      computeNextCueCountdown(
        playheadSec,
        memoryCues,
        shown.map(([label, sec, rgba]) => ({
          label,
          sec,
          colour: argbHex(rgba),
        })),
        beat,
        effectiveBpm
      ),
    [playheadSec, memoryCues, shown, beat, effectiveBpm]
  );

  const windowSpanRatio = 1 / Math.max(1, zoomLevel);
  const maxStartRatio = Math.max(0, 1 - windowSpanRatio);
  const clampedStartRatio = zoomLevel <= 1 ? 0 : Math.min(maxStartRatio, Math.max(0, viewStartRatio));
  const viewStartSec = total > 0 ? clampedStartRatio * total : 0;
  const viewDurSec = total > 0 ? windowSpanRatio * total : 0;
  const viewEndSec = viewStartSec + viewDurSec;

  const toViewPct = (sec: number): number => {
    if (viewDurSec <= 0) return 0;
    return ((sec - viewStartSec) / viewDurSec) * 100;
  };

  const applyZoom = (nextZoom: number, anchorSec?: number) => {
    const z = Math.min(16, Math.max(1, nextZoom));
    if (z <= 1 || total <= 0) {
      setZoomLevel(1);
      setViewStartRatio(0);
      return;
    }
    const curRatio =
      anchorSec !== undefined && total > 0
        ? (anchorSec - viewStartSec) / Math.max(0.01, viewDurSec)
        : 0.5;
    const focusSec = anchorSec !== undefined ? anchorSec : viewStartSec + viewDurSec * 0.5;
    const nextSpanRatio = 1 / z;
    const nextStartSec = focusSec - curRatio * nextSpanRatio * total;
    const nextStartRatio = Math.min(1 - nextSpanRatio, Math.max(0, nextStartSec / total));
    setZoomLevel(z);
    setViewStartRatio(nextStartRatio);
  };

  // Sample-time-exact tri-band symmetric RGB waveform columns over [viewStartSec, viewEndSec]
  const waveBars = useMemo(() => {
    if (!bands || !bands.full.length) return [];
    const hasHiRes = Boolean(
      bands.wavePeak &&
        bands.wavePeak.length > 0 &&
        bands.waveFps &&
        bands.waveFps > 0
    );
    const peakArr = hasHiRes ? bands.wavePeak! : bands.full;
    const lowArr = hasHiRes && bands.waveLow ? bands.waveLow : bands.low;
    const midArr = hasHiRes && bands.waveMid ? bands.waveMid : bands.mid;
    const highArr = hasHiRes && bands.waveHigh ? bands.waveHigh : bands.high;
    const fps = hasHiRes ? bands.waveFps! : 1 / Math.max(1e-4, bands.hop);
    const n = peakArr.length;
    if (!n) return [];

    let maxPeak = 1e-6;
    for (let j = 0; j < n; j++) {
      if (peakArr[j] > maxPeak) maxPeak = peakArr[j];
    }

    const timelineDur = total > 0 ? total : bands.durationSec || n / Math.max(1e-4, fps);
    if (timelineDur <= 0) return [];

    const wStart = zoomLevel > 1 ? clampedStartRatio * timelineDur : 0;
    const wDur = zoomLevel > 1 ? timelineDur / zoomLevel : timelineDur;

    const cols = zoomLevel >= 8 ? 320 : 220;
    const out: { x: number; h: number; color: string }[] = [];
    for (let i = 0; i < cols; i++) {
      const t0 = wStart + (i / cols) * wDur;
      const t1 = wStart + ((i + 1) / cols) * wDur;
      const i0 = Math.floor(t0 * fps);
      const i1 = Math.max(i0 + 1, Math.ceil(t1 * fps));
      if (i0 >= n) {
        out.push({ x: i, h: 0.04, color: 'rgb(148, 163, 184)' });
        continue;
      }

      let p = 0;
      let l = 0;
      let m = 0;
      let hi = 0;
      for (let j = Math.max(0, i0); j < i1 && j < n; j++) {
        if (peakArr[j] > p) p = peakArr[j];
        if ((lowArr[j] ?? 0) > l) l = lowArr[j] ?? 0;
        const mj = midArr ? midArr[j] ?? 0 : Math.max(0, (peakArr[j] ?? 0) * 0.65 - (lowArr[j] ?? 0) * 0.35);
        if (mj > m) m = mj;
        if ((highArr[j] ?? 0) > hi) hi = highArr[j] ?? 0;
      }

      const amp = Math.min(1, p / maxPeak);
      const wl = l * 1.45;
      const wm = m * 1.05;
      const wh = hi * 1.35;
      const specSum = wl + wm + wh + 1e-6;
      const rl = wl / specSum;
      const rm = wm / specSum;
      const rh = wh / specSum;

      out.push({
        x: i,
        h: amp > 0.01 ? Math.max(0.06, amp) : 0.04,
        color: colorForWaveColumn(rl, rm, rh, amp, waveformTheme),
      });
    }
    return out;
  }, [bands, total, zoomLevel, clampedStartRatio, waveformTheme]);

  // Exact beatgrid beat, downbeat bar & 4-bar phrase marker lines mapped into visible zoomed range
  const beatBarLines = useMemo(() => {
    if (!beat || !beat.grid || beat.grid.length < 2 || viewDurSec <= 0) return [];
    const sr = beat.sample_rate > 0 ? beat.sample_rate : 44100;
    const bt = fluidBeatTimes(beat);
    if (bt.length < 4) return [];
    const totalBars = Math.floor(bt.length / 4);
    const visibleBarsApprox = (totalBars * viewDurSec) / Math.max(1, total);
    const showIndividualBeats = visibleBarsApprox <= 24;
    const lines: { pct: number; isPhrase: boolean; isDownbeat: boolean; key: string }[] = [];

    if (showIndividualBeats) {
      for (let beatIdx = 0; beatIdx < bt.length; beatIdx++) {
        const sec = bt[beatIdx][0] / sr;
        if (sec < viewStartSec || sec > viewEndSec) continue;
        const beatNum = bt[beatIdx][1];
        const isDownbeat = ((beatNum % 4) + 4) % 4 === 0;
        const isPhrase = ((beatNum % 16) + 16) % 16 === 0;
        lines.push({
          pct: ((sec - viewStartSec) / viewDurSec) * 100,
          isPhrase,
          isDownbeat,
          key: `bt-${beatIdx}`,
        });
      }
      return lines;
    }

    const barStep = visibleBarsApprox > 160 ? 2 : 1;
    for (let barIdx = 0; barIdx < totalBars; barIdx += barStep) {
      const beatIdx = barIdx * 4;
      if (beatIdx >= bt.length) break;
      const sec = bt[beatIdx][0] / sr;
      if (sec < viewStartSec || sec > viewEndSec) continue;
      lines.push({
        pct: ((sec - viewStartSec) / viewDurSec) * 100,
        isPhrase: barIdx % 4 === 0,
        isDownbeat: true,
        key: `bar-${barIdx}`,
      });
    }
    return lines;
  }, [beat, total, viewStartSec, viewEndSec, viewDurSec]);

  const effectiveEnergy = energyRating ?? trackSense?.energyRating ?? null;
  const hasTimelineData =
    total > 0 &&
    (cues.length > 0 ||
      sections.length > 0 ||
      waveBars.length > 0 ||
      beatBarLines.length > 0 ||
      loops.length > 0);

  // Hovered cue section highlight span ([cueSec, nextCueSec])
  const hoverSpan = useMemo(() => {
    if (hoverCueIdx === null || hoverCueIdx < 0 || hoverCueIdx >= shown.length || viewDurSec <= 0) {
      return null;
    }
    const startSec = shown[hoverCueIdx][1];
    const endSec = hoverCueIdx + 1 < shown.length ? shown[hoverCueIdx + 1][1] : total;
    if (endSec <= startSec) return null;
    const sPct = Math.max(0, Math.min(100, ((startSec - viewStartSec) / viewDurSec) * 100));
    const ePct = Math.max(0, Math.min(100, ((endSec - viewStartSec) / viewDurSec) * 100));
    if (ePct <= sPct) return null;
    return {
      leftPct: sPct,
      widthPct: ePct - sPct,
      color: argbHex(shown[hoverCueIdx][2]),
      label: shown[hoverCueIdx][0],
    };
  }, [hoverCueIdx, shown, total, viewStartSec, viewDurSec]);

  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const handleCuePointerDown = (e: React.PointerEvent<HTMLButtonElement>, idx: number) => {
    if (!onMoveCue || total <= 0 || e.button !== 0) return;
    e.stopPropagation();
    const container = timelineRef.current;
    if (!container) return;
    dragCleanupRef.current?.();
    const startX = e.clientX;
    let moved = false;

    const clientXToSec = (clientX: number) => {
      const rect = container.getBoundingClientRect();
      const pct = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
      return Math.min(total, Math.max(0, viewStartSec + pct * viewDurSec));
    };

    const handleMove = (mv: PointerEvent) => {
      if (!moved && Math.abs(mv.clientX - startX) < 4) return;
      moved = true;
      setDraggingCue({ idx, sec: clientXToSec(mv.clientX) });
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      dragCleanupRef.current = null;
    };

    const handleUp = (up: PointerEvent) => {
      cleanup();
      if (moved) {
        suppressClickRef.current = true;
        setTimeout(() => {
          suppressClickRef.current = false;
        }, 60);
        const finalSec = clientXToSec(up.clientX);
        setDraggingCue(null);
        onMoveCue(idx, finalSec);
      } else {
        setDraggingCue(null);
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  return (
    <div
      className={`${bgClass} border border-[#d6deea] dark:border-[#334155] rounded-md px-3.5 py-2.5 flex flex-col justify-between select-none shadow-xs transition-colors`}
      style={{ minHeight: 164 }}
    >
      {/* Top ruler header */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
        <span className="text-[11px] font-semibold tracking-wider text-[#0891b2] dark:text-[#22d3ee] whitespace-nowrap shrink-0">
          CUE POINTS & STRUCTURE
        </span>
        <div className="flex-1 h-px bg-gradient-to-r from-[#cbd5e1] via-[#e2e8f0] dark:from-[#334155] dark:via-[#1e293b] to-transparent min-w-[20px]" />
        {fluidInfo && fluidInfo.avgBpm > 0 && (
          <span
            {...infoTip(
              fluidInfo.isFluid ? 'Fluid Beatgrid Active' : 'Steady Beatgrid',
              fluidInfo.isFluid
                ? `Multi-segment tempo map across ${fluidInfo.segments.length} segments (${fluidInfo.minBpm.toFixed(1)}–${fluidInfo.maxBpm.toFixed(1)} BPM).`
                : `Constant tempo grid locked at ${fluidInfo.avgBpm.toFixed(1)} BPM.`
            )}
            className={`text-[11px] font-mono-num whitespace-nowrap shrink-0 inline-flex items-center gap-1 ${
              fluidInfo.isFluid
                ? 'text-[#7c3aed] dark:text-[#a78bfa] font-semibold'
                : 'text-[#4b586e] dark:text-[#94a3b8]'
            }`}
          >
            {gridLocked && <Lock className="w-3 h-3 text-[#b45309] dark:text-[#fbbf24]" />}
            {fluidInfo.isFluid
              ? `FLUID ${fluidInfo.minBpm.toFixed(1)}–${fluidInfo.maxBpm.toFixed(1)} BPM`
              : `${fluidInfo.avgBpm.toFixed(1)} BPM`}
          </span>
        )}
        {effectiveEnergy !== null && effectiveEnergy > 0 && (
          <span
            {...infoTip(
              'TrackSense Energy Rating',
              'Calculated (1–10) from bass kick weight, vocal/mid presence, and high-frequency dynamics.'
            )}
            className="text-[11px] font-mono-num text-[#059669] dark:text-[#34d399] font-semibold whitespace-nowrap shrink-0"
          >
            E{effectiveEnergy}/10
          </span>
        )}
        {hasTimelineData && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              disabled={zoomLevel <= 1}
              onClick={() => {
                const idx = ZOOM_STEPS.indexOf(zoomLevel as (typeof ZOOM_STEPS)[number]);
                const prev = idx > 0 ? ZOOM_STEPS[idx - 1] : 1;
                applyZoom(prev, playheadSec ?? undefined);
              }}
              className="p-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] bg-[#f8fafc] dark:bg-[#1e293b] text-[#4b586e] dark:text-[#cbd5e1] hover:bg-[#e2e8f0] dark:hover:bg-[#334155] disabled:opacity-40 cursor-pointer"
              {...infoTip('Zoom Out Waveform', 'Decreases waveform magnification toward full-track overview (or use Ctrl+Wheel).')}
            >
              <ZoomOut className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => {
                const idx = ZOOM_STEPS.indexOf(zoomLevel as (typeof ZOOM_STEPS)[number]);
                const next = idx >= 0 && idx < ZOOM_STEPS.length - 1 ? ZOOM_STEPS[idx + 1] : 1;
                applyZoom(next, playheadSec ?? undefined);
              }}
              className="px-1.5 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] bg-[#f8fafc] dark:bg-[#1e293b] text-[10px] font-mono-num text-[#141b26] dark:text-[#f1f5f9] hover:bg-[#e2e8f0] dark:hover:bg-[#334155] cursor-pointer whitespace-nowrap"
              {...infoTip('Waveform Zoom Level', 'Cycles magnification between 1x, 2x, 4x, 8x, and 16x around the playhead.')}
            >
              {zoomLevel}x
            </button>
            <button
              type="button"
              disabled={zoomLevel >= 16}
              onClick={() => {
                const idx = ZOOM_STEPS.indexOf(zoomLevel as (typeof ZOOM_STEPS)[number]);
                const next = idx >= 0 && idx < ZOOM_STEPS.length - 1 ? ZOOM_STEPS[idx + 1] : 16;
                applyZoom(next, playheadSec ?? undefined);
              }}
              className="p-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] bg-[#f8fafc] dark:bg-[#1e293b] text-[#4b586e] dark:text-[#cbd5e1] hover:bg-[#e2e8f0] dark:hover:bg-[#334155] disabled:opacity-40 cursor-pointer"
              {...infoTip('Zoom In Waveform', 'Magnifies waveform and beatgrid bar lines (up to 16x) to verify exact transient alignment.')}
            >
              <ZoomIn className="w-3 h-3" />
            </button>
          </div>
        )}
        {shown.length > 0 && (
          <span
            {...infoTip('Quick Preview Keys', 'Press 1–8 to audition hot cues, [ or ] to jump phrase, or M to launch Dual Deck mix audition.')}
            className="text-[10.5px] font-mono-num text-[#64748b] dark:text-[#94a3b8] hidden md:inline whitespace-nowrap shrink-0"
          >
            Keys 1–8 · [/] Phrase · M Mix
          </span>
        )}
        {nextCueCountdown && (
          <span
            {...infoTip(
              nextCueCountdown.source === 'memory'
                ? 'CDJ Memory Cue Bar Countdown'
                : 'Next Hot Cue Bar Countdown',
              `Live phrase countdown to "${nextCueCountdown.label}" at ${fmtTime(nextCueCountdown.targetSec * 1000)} (${nextCueCountdown.remainingSec.toFixed(1)}s remaining).`
            )}
            className={`text-[11px] font-mono-num font-semibold whitespace-nowrap shrink-0 ${
              nextCueCountdown.remainingBars <= 4
                ? 'text-[#dc2626] dark:text-[#f87171]'
                : nextCueCountdown.source === 'memory'
                ? 'text-[#be123c] dark:text-[#fb7185]'
                : 'text-[#0891b2] dark:text-[#22d3ee]'
            }`}
          >
            {nextCueCountdown.source === 'memory' ? 'MEM ' : 'NEXT '}
            {nextCueCountdown.label} · {nextCueCountdown.remainingBars.toFixed(1)}b
          </span>
        )}
        {memoryCues.length > 0 && !nextCueCountdown && (
          <span
            {...infoTip(
              'Rekordbox Memory Cues',
              `${memoryCues.length} Memory Cue marker(s) on this track (exported to Rekordbox XML as Num="-1" for CDJ bar countdowns).`
            )}
            className="text-[11px] font-mono-num text-[#be123c] dark:text-[#fb7185] font-medium whitespace-nowrap shrink-0"
          >
            {memoryCues.length} Mem
          </span>
        )}
        {total > 0 && (onUpdateCues || onUpdateLoops || onUpdateMemoryCues) && (
          <button
            type="button"
            onClick={() => setShowPadEditor((v) => !v)}
            {...infoTip(
              'Inline Hot Cues, Memory Cues & Loop Editor',
              'Edit hot-cue pads, Rekordbox-style Memory Cues, Engine DJ Main Load Cue, or 4/8/16/32-bar saved loops directly in session.'
            )}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10.5px] font-medium cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              showPadEditor
                ? 'bg-[#0891b2] border-[#0891b2] text-white'
                : 'bg-[#f8fafc] dark:bg-[#1e293b] border-[#cbd5e1] dark:border-[#334155] text-[#0c4a6e] dark:text-[#38bdf8] hover:bg-[#e0f2fe] dark:hover:bg-[#164e63]'
            }`}
          >
            <Pencil className="w-3 h-3" />
            {showPadEditor ? 'Hide Pad Editor' : 'Edit Cues & Loops'}
          </button>
        )}
        {total > 0 && (
          <span className="text-[11px] font-mono-num text-[#4b586e] dark:text-[#94a3b8] whitespace-nowrap shrink-0">
            {fmtTime(total * 1000)}
          </span>
        )}
      </div>

      {/* Inline Beatgrid Nudge & Loop indicator bar when handler is provided */}
      {hasTimelineData && onAdjustBeatgrid && (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[#64748b] dark:text-[#94a3b8] font-medium mr-0.5">Grid:</span>
            {[
              { label: '-10ms', action: { type: 'shift', deltaMs: -10 } as BeatgridAdjustAction },
              { label: '+10ms', action: { type: 'shift', deltaMs: 10 } as BeatgridAdjustAction },
              { label: 'Beat 1 Here', action: { type: 'set_downbeat' } as BeatgridAdjustAction },
              { label: '÷2', action: { type: 'halve_bpm' } as BeatgridAdjustAction },
              { label: '×2', action: { type: 'double_bpm' } as BeatgridAdjustAction },
            ].map((btn) => (
              <button
                key={btn.label}
                type="button"
                disabled={gridLocked}
                onClick={() => onAdjustBeatgrid(btn.action)}
                {...infoTip(
                  `Grid: ${btn.label}`,
                  gridLocked
                    ? 'Beatgrid is locked in Engine DJ m.db — unlock before adjusting.'
                    : `Applies ${btn.label} adjustment to this deck’s beatgrid anchors.`
                )}
                className="px-1.5 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] bg-[#f8fafc] dark:bg-[#1e293b] text-[#334155] dark:text-[#e2e8f0] hover:bg-[#e0f2fe] dark:hover:bg-[#164e63] font-mono-num cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
              >
                {btn.label}
              </button>
            ))}
          </div>
          {loops.length > 0 && (
            <div className="flex items-center gap-1.5 text-[#0f766e] dark:text-[#5eead4] font-mono-num">
              {loops.map((lp, li) => (
                <button
                  key={`${lp.label}-${li}`}
                  type="button"
                  onClick={() => onSeek && onSeek(lp.startSec)}
                  className="px-1.5 py-0.5 rounded border border-[#99f6e4] dark:border-[#115e59] bg-[#f0fdfa] dark:bg-[#042f2e] hover:brightness-95 cursor-pointer whitespace-nowrap"
                  {...infoTip(
                    `${lp.active ? 'Active Loop' : 'Saved Loop'}: ${lp.label}`,
                    `Span ${fmtTime(lp.startSec * 1000)}–${fmtTime(lp.endSec * 1000)}${lp.active ? ' (auto-armed on track load)' : ''}. Click to seek.`
                  )}
                >
                  {lp.active ? 'ACTIVE ' : 'LOOP '}
                  {lp.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Empty state or Song Structure + RGB waveform + cues */}
      {!hasTimelineData ? (
        <div className="flex-1 flex items-center text-[13px] text-[#5c687d] dark:text-[#94a3b8] py-3">
          {message || 'No cue points'}
        </div>
      ) : (
        <>
          {/* Exact Time-Locked Song Structure Strip */}
          {sections.length > 0 && viewDurSec > 0 && (
            <div className="mt-1.5 relative h-[17px] w-full rounded-t overflow-hidden border border-b-0 border-[#cbd5e1] dark:border-[#334155] bg-[#f8fafc] dark:bg-[#0f172a]">
              {sections.map((sec, i) => {
                if (sec.endSec <= viewStartSec || sec.startSec >= viewEndSec) return null;
                const visStart = Math.max(viewStartSec, sec.startSec);
                const visEnd = Math.min(viewEndSec, sec.endSec);
                const startPct = toViewPct(visStart);
                const endPct = toViewPct(visEnd);
                const widthPct = Math.max(0.5, endPct - startPct);
                return (
                  <button
                    key={`${sec.label}-${i}`}
                    type="button"
                    onClick={() => onSeek && onSeek(sec.startSec)}
                    {...infoTip(
                      sec.label,
                      `Bars ${sec.startBar}–${sec.endBar} (${fmtTime(sec.startSec * 1000)}–${fmtTime(sec.endSec * 1000)}). Click to seek directly to this section.`
                    )}
                    className="absolute top-0 bottom-0 px-1 text-[10px] font-semibold text-white truncate flex items-center justify-center border-r last:border-r-0 border-white/40 hover:brightness-110 transition-[filter] cursor-pointer"
                    style={{
                      left: `${startPct}%`,
                      width: `${widthPct}%`,
                      backgroundColor: sec.color,
                    }}
                  >
                    {widthPct >= 6.5 ? sec.label : ''}
                  </button>
                );
              })}
            </div>
          )}

          {/* Symmetric Tri-Band Waveform + Saved Loops + Beatgrid Bar Ticks + Draggable Cue Pins */}
          <div
            ref={timelineRef}
            onWheel={(e) => {
              if (!total || (!e.ctrlKey && !e.altKey && Math.abs(e.deltaY) < 4)) return;
              if (e.ctrlKey || zoomLevel > 1) {
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
                const anchor = viewStartSec + pct * viewDurSec;
                const curIdx = ZOOM_STEPS.indexOf(zoomLevel as (typeof ZOOM_STEPS)[number]);
                if (e.deltaY < 0 && curIdx < ZOOM_STEPS.length - 1) {
                  applyZoom(ZOOM_STEPS[curIdx + 1], anchor);
                } else if (e.deltaY > 0 && curIdx > 0) {
                  applyZoom(ZOOM_STEPS[curIdx - 1], anchor);
                }
              }
            }}
            onClick={(e) => {
              if (suppressClickRef.current) return;
              if (!onSeek || viewDurSec <= 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
              onSeek(Math.min(total, Math.max(0, viewStartSec + pct * viewDurSec)));
            }}
            className={`relative h-12 ${sections.length ? 'mt-0' : 'mt-1.5'} mb-1.5 flex items-center ${onSeek ? 'cursor-pointer' : ''}`}
          >
            {/* Background RGB tri-band symmetric waveform */}
            <div
              className={`absolute inset-x-0 top-0 bottom-0 bg-[#eef2f7] dark:bg-[#0f172a] border border-[#cbd5e1] dark:border-[#334155] ${
                sections.length ? 'rounded-b' : 'rounded'
              } overflow-hidden flex items-center`}
            >
              {/* Hover Cue Section Highlight */}
              {hoverSpan && (
                <div
                  className="absolute top-0 bottom-0 pointer-events-none transition-opacity"
                  style={{
                    left: `${hoverSpan.leftPct}%`,
                    width: `${hoverSpan.widthPct}%`,
                    backgroundColor: hoverSpan.color,
                    opacity: 0.16,
                  }}
                />
              )}

              {/* Saved / Active Phrase Loops Overlay */}
              {loops.map((lp, li) => {
                if (viewDurSec <= 0 || lp.endSec <= viewStartSec || lp.startSec >= viewEndSec) {
                  return null;
                }
                const sPct = Math.max(0, Math.min(100, toViewPct(lp.startSec)));
                const ePct = Math.max(sPct, Math.min(100, toViewPct(lp.endSec)));
                const wPct = Math.max(0.6, ePct - sPct);
                return (
                  <div
                    key={`loop-${li}`}
                    className="absolute top-0 bottom-0 border-t-2 border-x pointer-events-none"
                    style={{
                      left: `${sPct}%`,
                      width: `${wPct}%`,
                      backgroundColor: `${lp.colorHex}22`,
                      borderColor: lp.active ? '#0891b2' : lp.colorHex,
                    }}
                  />
                );
              })}

              {/* Zero-crossing axis */}
              <div className="absolute inset-x-0 top-1/2 h-px bg-[#cbd5e1]/65 dark:bg-[#334155]/75 pointer-events-none" />

              {waveBars.length > 0 ? (
                <svg
                  viewBox={`0 0 ${waveBars.length * 2} 40`}
                  preserveAspectRatio="none"
                  className="w-full h-full opacity-95 pointer-events-none relative z-[1]"
                >
                  {waveBars.map((wb) => {
                    const barH = Math.max(1.5, wb.h * 36);
                    const y = (40 - barH) / 2;
                    return (
                      <rect
                        key={wb.x}
                        x={wb.x * 2 + 0.3}
                        y={y}
                        width={1.4}
                        height={barH}
                        fill={wb.color}
                        rx={0.25}
                      />
                    );
                  })}
                </svg>
              ) : (
                shown.map(([, seconds, rgba], idx) => {
                  if (seconds > viewEndSec) return null;
                  const nextSec = idx + 1 < shown.length ? shown[idx + 1][1] : total;
                  if (nextSec < viewStartSec) return null;
                  const startPct = Math.max(0, toViewPct(seconds));
                  const endPct = Math.min(100, Math.max(startPct, toViewPct(nextSec)));
                  const widthPct = Math.max(0.8, endPct - startPct);
                  return (
                    <div
                      key={`seg-${idx}`}
                      className="absolute top-1/2 -translate-y-1/2 h-2.5 opacity-80"
                      style={{
                        left: `${startPct}%`,
                        width: `${widthPct}%`,
                        backgroundColor: argbHex(rgba),
                      }}
                    />
                  );
                })
              )}

              {/* Engine DJ Beatgrid Downbeat / Beat / Phrase Ticks */}
              {beatBarLines.map((bl) => (
                <div
                  key={bl.key}
                  className={`absolute top-0 bottom-0 pointer-events-none ${
                    bl.isPhrase
                      ? 'w-[1.5px] bg-[#ef4444]/75 dark:bg-[#f87171]/80'
                      : bl.isDownbeat
                      ? 'w-px bg-[#ef4444]/45 dark:bg-[#f87171]/50'
                      : 'w-px bg-[#64748b]/30 dark:bg-[#cbd5e1]/30'
                  }`}
                  style={{ left: `${bl.pct}%` }}
                />
              ))}

              {/* Fluid Beatgrid Tempo Shift Markers */}
              {fluidInfo?.isFluid &&
                fluidInfo.segments.slice(1).map((seg, i) => {
                  if (seg.startSec < viewStartSec || seg.startSec > viewEndSec) return null;
                  const leftPct = Math.min(99, Math.max(1, toViewPct(seg.startSec)));
                  return (
                    <div
                      key={`fluid-${i}`}
                      {...infoTip(
                        'Fluid Tempo Anchor',
                        `Tempo changes to ${seg.bpm.toFixed(1)} BPM at ${fmtTime(seg.startSec * 1000)}.`
                      )}
                      className="absolute top-0 bottom-0 w-[1.5px] bg-[#7c3aed]/80"
                      style={{ left: `${leftPct}%` }}
                    />
                  );
                })}
            </div>

            {mainCueSec !== null &&
              mainCueSec >= viewStartSec &&
              mainCueSec <= viewEndSec &&
              viewDurSec > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSeek && onSeek(mainCueSec);
                  }}
                  {...infoTip(
                    'Engine DJ Main Load Cue',
                    `Track loads paused at ${fmtTime(mainCueSec * 1000)}. Click to seek, or open Edit Cues & Loops → Memory Cues to reposition.`
                  )}
                  className="absolute top-0 bottom-0 -translate-x-1/2 z-[12] group cursor-pointer"
                  style={{ left: `${Math.min(99.5, Math.max(0.5, toViewPct(mainCueSec)))}%` }}
                >
                  <span className="block w-[1.5px] h-full bg-[#f59e0b]/85 mx-auto" />
                  <span className="absolute -top-0.5 left-1/2 -translate-x-1/2 px-1 py-0 text-[8.5px] leading-tight font-bold rounded-[2px] bg-[#f59e0b] text-[#111827] shadow-xs">
                    M
                  </span>
                </button>
              )}

            {/* Pioneer CDJ / Rekordbox-style Memory Cue Top Triangles */}
            {memoryCues.map((mc) => {
              if (mc.posSec < viewStartSec || mc.posSec > viewEndSec || viewDurSec <= 0) return null;
              const pct = Math.min(99.2, Math.max(0.8, toViewPct(mc.posSec)));
              return (
                <button
                  key={mc.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSeek && onSeek(mc.posSec);
                  }}
                  {...infoTip(
                    `Memory Cue: ${mc.label || 'Memory'}`,
                    `${fmtTime(mc.posSec * 1000)}${mc.endSec ? ` → ${fmtTime(mc.endSec * 1000)} (Active Loop)` : ''}. Click to jump.`
                  )}
                  className="absolute top-0 bottom-0 -translate-x-1/2 z-[11] cursor-pointer group"
                  style={{ left: `${pct}%` }}
                >
                  <span
                    className="block w-px h-full mx-auto opacity-65 group-hover:opacity-100"
                    style={{ backgroundColor: mc.colour || '#ef4444' }}
                  />
                  <span
                    className="absolute top-0 left-1/2 -translate-x-1/2 w-0 h-0 border-l-[5px] border-r-[5px] border-t-[7px] border-l-transparent border-r-transparent drop-shadow-xs group-hover:scale-125 transition-transform"
                    style={{ borderTopColor: mc.colour || '#ef4444' }}
                  />
                </button>
              );
            })}

            {playheadSec !== null &&
              playheadSec >= viewStartSec &&
              playheadSec <= viewEndSec &&
              viewDurSec > 0 && (
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-[#0f172a] dark:bg-white shadow-[0_0_4px_rgba(8,145,178,0.6)] z-20 pointer-events-none"
                  style={{
                    left: `${Math.min(100, Math.max(0, toViewPct(playheadSec)))}%`,
                  }}
                >
                  <div className="w-2 h-2 -ml-[3px] -mt-0.5 rotate-45 bg-[#0891b2] dark:bg-[#22d3ee] border border-white dark:border-[#0b111b]" />
                </div>
              )}

            {/* Cue Markers: Hairline stem pinned to EXACT timestamp pct + draggable pad badge */}
            {shown.map(([label, rawSeconds, rgba], idx) => {
              const seconds =
                draggingCue && draggingCue.idx === idx ? draggingCue.sec : rawSeconds;
              if (seconds < viewStartSec || seconds > viewEndSec) return null;
              const exactPct = Math.min(100, Math.max(0, toViewPct(seconds)));
              const badgePct = Math.min(98.4, Math.max(1.6, exactPct));
              const colour = argbHex(rgba);
              const ink = padTextInk(colour);
              const barNum = bars && idx < bars.length ? bars[idx] : null;
              const isActiveCue = activeCueIdx === idx || hoverCueIdx === idx;
              return (
                <React.Fragment key={`${idx}-${label}`}>
                  <div
                    className="absolute top-0 bottom-0 w-[1.5px] -translate-x-1/2 z-[9] pointer-events-none shadow-[0_0_1px_rgba(15,23,42,0.45)]"
                    style={{ left: `${exactPct}%`, backgroundColor: colour }}
                  />
                  <button
                    type="button"
                    onPointerDown={(e) => handleCuePointerDown(e, idx)}
                    onMouseEnter={() => setHoverCueIdx(idx)}
                    onMouseLeave={() => setHoverCueIdx((cur) => (cur === idx ? null : cur))}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (suppressClickRef.current) return;
                      onCueClick && onCueClick(seconds, idx);
                    }}
                    {...infoTip(
                      `Hot Cue ${idx + 1}: ${label}`,
                      `${fmtTime(seconds * 1000)}${barNum ? ` · Bar ${barNum}` : ''}.${onMoveCue ? ' Click to jump or drag horizontally to nudge position.' : ' Click or press key to jump.'}`
                    )}
                    className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[20px] h-[20px] flex items-center justify-center text-[11px] font-bold border border-[#0f172a]/35 rounded-[4px] shadow-sm hover:scale-115 transition-transform z-10 ${
                      onMoveCue ? 'cursor-ew-resize' : 'cursor-pointer'
                    } ${isActiveCue ? 'ring-2 ring-[#0891b2] dark:ring-[#22d3ee] scale-120 z-20' : ''}`}
                    style={{
                      left: `${badgePct}%`,
                      backgroundColor: colour,
                      color: ink,
                    }}
                  >
                    {idx + 1}
                  </button>
                  {showCueBars && barNum !== null && barNum > 0 && zoomLevel >= 2 && (
                    <span
                      className="absolute -bottom-3 -translate-x-1/2 px-1 rounded bg-[#0f172a]/80 text-[9px] font-mono-num text-white pointer-events-none z-10"
                      style={{ left: `${badgePct}%` }}
                    >
                      B{barNum}
                    </span>
                  )}
                </React.Fragment>
              );
            })}

            {draggingCue && (
              <div className="absolute -top-5 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded bg-[#0f172a] text-white text-[10px] font-mono-num shadow z-30 pointer-events-none">
                Pad {draggingCue.idx + 1} → {fmtTime(draggingCue.sec * 1000)}
              </div>
            )}
          </div>

          {/* Zoom Pan Slider when zoomed > 1x */}
          {zoomLevel > 1 && total > 0 && (
            <div className="mb-1.5 flex items-center gap-2 text-[10px] font-mono-num text-[#4b586e] dark:text-[#94a3b8]">
              <span>Pan {fmtTime(viewStartSec * 1000)}–{fmtTime(viewEndSec * 1000)}</span>
              <input
                type="range"
                min={0}
                max={Math.max(0.001, maxStartRatio)}
                step={0.002}
                value={clampedStartRatio}
                onChange={(e) => setViewStartRatio(parseFloat(e.target.value))}
                className="rcg-slider flex-1"
              />
              <button
                type="button"
                onClick={() => applyZoom(1)}
                className="px-1.5 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] hover:bg-[#eef2f7] dark:hover:bg-[#1e293b] cursor-pointer"
              >
                Reset
              </button>
            </div>
          )}

          {/* TrackSense & Phrase Sync telemetry strip */}
          {(trackSense || phraseSyncMatch) && (
            <div className="mb-1.5 px-2 py-1 rounded bg-[#f8fafc] dark:bg-[#0f172a] border border-[#e2e8f0] dark:border-[#334155] flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5 text-[11px] text-[#4b586e] dark:text-[#94a3b8]">
              {trackSense && (
                <div className="flex flex-wrap items-center gap-x-3 min-w-0">
                  <span className="font-semibold text-[#0c4a6e] dark:text-[#38bdf8]">
                    TrackSense: {trackSense.grooveStyle}
                  </span>
                  <span className="font-mono-num">
                    Phrase {trackSense.phraseLengthBars}b
                  </span>
                  <span className="font-mono-num">
                    Bass {trackSense.bassWeight}% · Vocal {trackSense.vocalPresence}%
                  </span>
                  <span className="truncate text-[#64748b] dark:text-[#94a3b8] hidden lg:inline">
                    {trackSense.mixTip}
                  </span>
                </div>
              )}
              {phraseSyncMatch && (
                <div className="font-mono-num text-[#0891b2] dark:text-[#22d3ee] font-medium truncate">
                  PHRASE SYNC: {phraseSyncMatch.alignmentSummary}
                </div>
              )}
            </div>
          )}

          {/* 2-column legend */}
          {shown.length > 0 ? (
            <div className="grid grid-cols-2 gap-x-6 gap-y-1">
              {[leftCol, rightCol].map((col, colIdx) => (
                <div key={colIdx} className="flex flex-col gap-1 min-w-0">
                  {col.map(([label, seconds, rgba], rowIdx) => {
                    const padNum = colIdx * 4 + rowIdx;
                    const colour = argbHex(rgba);
                    const ink = padTextInk(colour);
                    const barNum = bars && padNum < bars.length ? bars[padNum] : null;
                    const isActiveCue = activeCueIdx === padNum || hoverCueIdx === padNum;
                    return (
                      <button
                        key={padNum}
                        type="button"
                        onMouseEnter={() => setHoverCueIdx(padNum)}
                        onMouseLeave={() =>
                          setHoverCueIdx((cur) => (cur === padNum ? null : cur))
                        }
                        onClick={() => onCueClick && onCueClick(seconds, padNum)}
                        {...infoTip(
                          `Cue ${padNum + 1}: ${label}`,
                          `Jumps audition playback to ${fmtTime(seconds * 1000)}${barNum ? ` (Bar ${barNum})` : ''} — shortcut key ${padNum + 1}.`
                        )}
                        className={`flex items-center gap-2 text-left rounded px-1.5 py-0.5 transition-colors cursor-pointer min-w-0 ${
                          isActiveCue
                            ? 'bg-[#e0f2fe] dark:bg-[#164e63] ring-1 ring-[#0891b2] dark:ring-[#22d3ee]'
                            : 'hover:bg-[#eef2f7] dark:hover:bg-[#1e293b]'
                        }`}
                      >
                        <span
                          className="w-[15px] h-[15px] flex items-center justify-center text-[9px] font-bold border border-[#0f172a]/30 shrink-0 rounded-[3px] shadow-2xs"
                          style={{ backgroundColor: colour, color: ink }}
                        >
                          {padNum + 1}
                        </span>
                        <span
                          className="font-semibold text-[#141b26] dark:text-[#f1f5f9] truncate flex-1"
                          style={{ fontSize: `${ts}px` }}
                        >
                          {label}
                        </span>
                        {showCueBars && barNum !== null && barNum > 0 && (
                          <span className="font-mono-num text-[10px] text-[#64748b] dark:text-[#94a3b8] shrink-0">
                            B{barNum}
                          </span>
                        )}
                        <span
                          className="font-mono-num text-[#4b586e] dark:text-[#cbd5e1] shrink-0"
                          style={{ fontSize: `${Math.max(10, ts - 1)}px` }}
                        >
                          {fmtTime(seconds * 1000)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : (
            <div className="text-[12px] text-[#5c687d] dark:text-[#94a3b8] py-1">
              {message || 'No hot cues written yet — press Generate cues'}
            </div>
          )}
          {/* Collapsible Inline Cue, Memory Cue & Loop Pad Editor */}
          {showPadEditor && total > 0 && (onUpdateCues || onUpdateLoops || onUpdateMemoryCues) && (
            <div className="mt-2 pt-2 border-t border-[#d6deea] dark:border-[#334155] flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {onUpdateCues && (
                    <button
                      type="button"
                      onClick={() => setEditorTab('cues')}
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer ${
                        editorTab === 'cues'
                          ? 'bg-[#0891b2] text-white'
                          : 'bg-[#f1f5f9] dark:bg-[#1e293b] text-[#475569] dark:text-[#cbd5e1] hover:bg-[#e2e8f0] dark:hover:bg-[#334155]'
                      }`}
                    >
                      Hot Cues ({normalizedCueSlots.filter((s) => s.pos >= 0).length}/8)
                    </button>
                  )}
                  {onUpdateMemoryCues && (
                    <button
                      type="button"
                      onClick={() => setEditorTab('memory')}
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1 ${
                        editorTab === 'memory'
                          ? 'bg-[#be123c] text-white'
                          : 'bg-[#f1f5f9] dark:bg-[#1e293b] text-[#475569] dark:text-[#cbd5e1] hover:bg-[#e2e8f0] dark:hover:bg-[#334155]'
                      }`}
                    >
                      <Bookmark className="w-3 h-3" />
                      Memory Cues ({memoryCues.length}/{MAX_MEMORY_CUES})
                    </button>
                  )}
                  {onUpdateLoops && (
                    <button
                      type="button"
                      onClick={() => setEditorTab('loops')}
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1 ${
                        editorTab === 'loops'
                          ? 'bg-[#0f766e] text-white'
                          : 'bg-[#f1f5f9] dark:bg-[#1e293b] text-[#475569] dark:text-[#cbd5e1] hover:bg-[#e2e8f0] dark:hover:bg-[#334155]'
                      }`}
                    >
                      <Repeat className="w-3 h-3" />
                      Saved Loops ({normalizedLoopSlots.filter((l) => l.isStartSet && l.isEndSet && l.endPos > l.startPos).length}/8)
                    </button>
                  )}
                </div>
                <span className="text-[10.5px] text-[#64748b] dark:text-[#94a3b8]">
                  Edits stage safely in session — press Save m.db when ready.
                </span>
              </div>

              {editorTab === 'cues' && onUpdateCues && (
                <div className="max-h-[210px] overflow-y-auto pr-1 grid grid-cols-1 lg:grid-cols-2 gap-1.5">
                  {normalizedCueSlots.map((slot, idx) => {
                    const isSet = slot.pos >= 0;
                    const sec = isSet ? slot.pos / effectiveSr : 0;
                    const colourHex = argbHex(slot.colour);
                    const ink = padTextInk(colourHex);
                    const draftVal = cueLabelDrafts[idx] ?? slot.label;
                    return (
                      <div
                        key={`edit-cue-${idx}`}
                        className="flex items-center gap-1.5 px-2 py-1 rounded border border-[#e2e8f0] dark:border-[#334155] bg-[#f8fafc] dark:bg-[#0f172a] text-[11px]"
                      >
                        <span
                          className="w-5 h-5 rounded flex items-center justify-center text-[10px] font-bold shrink-0 border border-black/20"
                          style={{ backgroundColor: isSet ? colourHex : '#cbd5e1', color: isSet ? ink : '#475569' }}
                        >
                          {idx + 1}
                        </span>
                        {/* Color swatch cycle */}
                        <div className="flex items-center gap-0.5 shrink-0">
                          {DEFAULT_COLOURS.map((col, ci) => {
                            const hex = argbHex(new Uint8Array(col));
                            const selected =
                              slot.colour &&
                              slot.colour[1] === col[1] &&
                              slot.colour[2] === col[2] &&
                              slot.colour[3] === col[3];
                            return (
                              <button
                                key={ci}
                                type="button"
                                disabled={!isSet}
                                onClick={() =>
                                  commitCueSlot(idx, { colour: new Uint8Array(col) })
                                }
                                title={`Set pad ${idx + 1} color`}
                                className={`w-2.5 h-2.5 rounded-full cursor-pointer disabled:opacity-25 ${
                                  selected ? 'ring-1 ring-offset-1 ring-[#0f172a] dark:ring-white' : ''
                                }`}
                                style={{ backgroundColor: hex }}
                              />
                            );
                          })}
                        </div>
                        <input
                          type="text"
                          value={draftVal}
                          disabled={!isSet}
                          placeholder={isSet ? `Cue ${idx + 1}` : 'Empty pad'}
                          onChange={(e) =>
                            setCueLabelDrafts((prev) => ({ ...prev, [idx]: e.target.value }))
                          }
                          onBlur={() => {
                            if (isSet && draftVal !== slot.label) {
                              commitCueSlot(idx, { label: draftVal.trim() });
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && isSet) {
                              (e.currentTarget as HTMLInputElement).blur();
                            }
                          }}
                          className="flex-1 min-w-[70px] px-1.5 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] bg-white dark:bg-[#1e293b] text-[#141b26] dark:text-[#f1f5f9] text-[11px] disabled:opacity-45"
                        />
                        <span className="font-mono-num text-[10px] text-[#4b586e] dark:text-[#94a3b8] w-10 text-right shrink-0">
                          {isSet ? fmtTime(sec * 1000) : '—'}
                        </span>
                        {isSet && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                const nextSec = Math.max(0, sec - secPerBeat);
                                commitCueSlot(idx, { pos: snapSecToBeat(nextSec) * effectiveSr });
                              }}
                              title="Nudge cue back 1 beat"
                              className="px-1 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] hover:bg-[#e2e8f0] dark:hover:bg-[#334155] font-mono-num text-[10px] cursor-pointer"
                            >
                              -1b
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const nextSec = Math.min(total, sec + secPerBeat);
                                commitCueSlot(idx, { pos: snapSecToBeat(nextSec) * effectiveSr });
                              }}
                              title="Nudge cue forward 1 beat"
                              className="px-1 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] hover:bg-[#e2e8f0] dark:hover:bg-[#334155] font-mono-num text-[10px] cursor-pointer"
                            >
                              +1b
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const targetSec = snapSecToBeat(
                              playheadSec !== null && playheadSec >= 0 ? playheadSec : 0
                            );
                            commitCueSlot(idx, {
                              label: slot.label || `Cue ${idx + 1}`,
                              pos: targetSec * effectiveSr,
                              colour:
                                slot.pos >= 0 && slot.colour?.length === 4
                                  ? slot.colour
                                  : new Uint8Array(DEFAULT_COLOURS[idx % DEFAULT_COLOURS.length]),
                            });
                          }}
                          title="Set pad at current playhead (snapped to beat)"
                          className="px-1.5 py-0.5 rounded border border-[#bae6fd] dark:border-[#0e7490] bg-[#e0f2fe] dark:bg-[#164e63] text-[#0c4a6e] dark:text-[#e0f2fe] text-[10px] font-medium cursor-pointer whitespace-nowrap"
                        >
                          Set
                        </button>
                        {isSet && (
                          <button
                            type="button"
                            onClick={() =>
                              commitCueSlot(idx, {
                                label: '',
                                pos: -1,
                                colour: new Uint8Array([0, 0, 0, 0]),
                              })
                            }
                            title={`Clear Hot Cue ${idx + 1}`}
                            className="p-0.5 rounded text-[#dc2626] dark:text-[#f87171] hover:bg-[#fee2e2] dark:hover:bg-red-950/50 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {editorTab === 'memory' && onUpdateMemoryCues && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <button
                      type="button"
                      disabled={memoryCues.length >= MAX_MEMORY_CUES}
                      onClick={addMemoryCueAtPlayhead}
                      className="px-2 py-0.5 rounded border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:brightness-95 font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                    >
                      <Plus className="w-3 h-3" />
                      Add Memory Cue ({fmtTime((playheadSec ?? 0) * 1000)})
                    </button>
                    <button
                      type="button"
                      disabled={!normalizedCueSlots.some((s) => s.pos >= 0)}
                      onClick={() => {
                        const res = mergeHotCuesIntoMemoryCues(normalizedCueSlots, effectiveSr, memoryCues);
                        if (res.added > 0) onUpdateMemoryCues(res.next);
                      }}
                      {...infoTip(
                        'Copy Hot Cues → Memory Cues',
                        'Copies this track’s active Hot Cue pads into Rekordbox-style Memory Cues for CDJ phrase countdowns and XML export.'
                      )}
                      className="px-2 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] bg-[#f8fafc] dark:bg-[#1e293b] text-[#334155] dark:text-[#e2e8f0] hover:bg-[#e2e8f0] dark:hover:bg-[#334155] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                    >
                      <ArrowLeftRight className="w-3 h-3" />
                      Hot &rarr; Memory
                    </button>
                    {onUpdateCues && (
                      <button
                        type="button"
                        disabled={memoryCues.length === 0}
                        onClick={() => {
                          const res = promoteMemoryCuesToHotSlots(memoryCues, normalizedCueSlots, effectiveSr);
                          if (res.promoted > 0) onUpdateCues(res.nextSlots);
                        }}
                        {...infoTip(
                          'Promote Memory Cues → Free Hot Pads',
                          'Copies Memory Cues into any empty Engine DJ Hot Cue pads (1–8) so they trigger directly on Denon hardware.'
                        )}
                        className="px-2 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] bg-[#f8fafc] dark:bg-[#1e293b] text-[#334155] dark:text-[#e2e8f0] hover:bg-[#e2e8f0] dark:hover:bg-[#334155] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                      >
                        <ArrowLeftRight className="w-3 h-3" />
                        Memory &rarr; Hot Pads
                      </button>
                    )}
                    {onSetMainCue && (
                      <button
                        type="button"
                        onClick={() => {
                          const targetSec = snapSecToBeat(
                            playheadSec !== null && playheadSec >= 0 ? playheadSec : 0
                          );
                          onSetMainCue(targetSec);
                        }}
                        {...infoTip(
                          'Set Engine DJ Main Load Cue',
                          `Sets the track’s default Engine DJ Load Point (quickCues.main) to the beat-snapped playhead.${mainCueSec !== null ? ` Current: ${fmtTime(mainCueSec * 1000)}.` : ''}`
                        )}
                        className="px-2 py-0.5 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 hover:brightness-95 font-medium cursor-pointer whitespace-nowrap ml-auto"
                      >
                        Set Main Cue Here{mainCueSec !== null ? ` (${fmtTime(mainCueSec * 1000)})` : ''}
                      </button>
                    )}
                  </div>
                  <div className="max-h-[175px] overflow-y-auto pr-1 space-y-1">
                    {memoryCues.map((mc, idx) => {
                      const draftVal = memLabelDrafts[mc.id] ?? mc.label;
                      return (
                        <div
                          key={mc.id}
                          className="flex flex-wrap items-center gap-1.5 px-2 py-1 rounded border border-[#e2e8f0] dark:border-[#334155] bg-[#f8fafc] dark:bg-[#0f172a] text-[11px]"
                        >
                          <span
                            className="w-5 h-5 rounded flex items-center justify-center text-[10px] font-bold text-white shrink-0"
                            style={{ backgroundColor: mc.colour || '#ef4444' }}
                          >
                            M{idx + 1}
                          </span>
                          <input
                            type="color"
                            value={mc.colour || '#ef4444'}
                            onChange={(e) => updateMemoryCueItem(mc.id, { colour: e.target.value })}
                            title="Memory cue colour"
                            className="w-5 h-5 p-0 border-0 bg-transparent cursor-pointer shrink-0"
                          />
                          <input
                            type="text"
                            value={draftVal}
                            onChange={(e) =>
                              setMemLabelDrafts((prev) => ({ ...prev, [mc.id]: e.target.value }))
                            }
                            onBlur={() => {
                              if (draftVal !== mc.label) {
                                updateMemoryCueItem(mc.id, { label: draftVal.trim() || `Memory ${idx + 1}` });
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
                            }}
                            className="min-w-0 flex-1 px-1.5 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] bg-white dark:bg-[#1e293b] text-[#141b26] dark:text-[#f1f5f9] text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={() => onSeek && onSeek(mc.posSec)}
                            className="font-mono-num text-[10.5px] text-[#be123c] dark:text-[#fb7185] hover:underline cursor-pointer shrink-0"
                            title="Seek to Memory Cue"
                          >
                            {fmtTime(mc.posSec * 1000)}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateMemoryCueItem(mc.id, {
                                posSec: snapSecToBeat(Math.max(0, mc.posSec - secPerBeat)),
                              })
                            }
                            title="Nudge back 1 beat"
                            className="px-1 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] hover:bg-[#e2e8f0] dark:hover:bg-[#334155] font-mono-num text-[10px] cursor-pointer"
                          >
                            -1b
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateMemoryCueItem(mc.id, {
                                posSec: snapSecToBeat(Math.min(total, mc.posSec + secPerBeat)),
                              })
                            }
                            title="Nudge forward 1 beat"
                            className="px-1 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] hover:bg-[#e2e8f0] dark:hover:bg-[#334155] font-mono-num text-[10px] cursor-pointer"
                          >
                            +1b
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteMemoryCueItem(mc.id)}
                            title="Delete Memory Cue"
                            className="p-0.5 rounded text-[#dc2626] dark:text-[#f87171] hover:bg-[#fee2e2] dark:hover:bg-red-950/50 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                    {memoryCues.length === 0 && (
                      <div className="text-[11px] text-[#64748b] dark:text-[#94a3b8] py-1">
                        No Memory Cues yet. Click <strong>Add Memory Cue</strong> at the playhead or <strong>Hot &rarr; Memory</strong> to copy this track&rsquo;s Hot Cues for Rekordbox/CDJ countdowns.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {editorTab === 'loops' && onUpdateLoops && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-[#4b586e] dark:text-[#94a3b8] font-medium inline-flex items-center gap-1">
                      <Plus className="w-3 h-3" /> Add Loop at Playhead ({fmtTime((playheadSec ?? 0) * 1000)}):
                    </span>
                    {[4, 8, 16, 32].map((bCount) => (
                      <button
                        key={bCount}
                        type="button"
                        onClick={() => addLoopAtPlayhead(bCount)}
                        className="px-2 py-0.5 rounded border border-[#99f6e4] dark:border-[#115e59] bg-[#f0fdfa] dark:bg-[#042f2e] text-[#0f766e] dark:text-[#5eead4] hover:brightness-95 font-mono-num cursor-pointer"
                      >
                        +{bCount} Bars
                      </button>
                    ))}
                  </div>
                  <div className="max-h-[175px] overflow-y-auto pr-1 space-y-1">
                    {normalizedLoopSlots.map((slot, idx) => {
                      const active = slot.isStartSet && slot.isEndSet && slot.endPos > slot.startPos;
                      if (!active) return null;
                      const startSec = slot.startPos / effectiveSr;
                      const endSec = slot.endPos / effectiveSr;
                      const draftVal = loopLabelDrafts[idx] ?? slot.label;
                      return (
                        <div
                          key={`edit-loop-${idx}`}
                          className="flex flex-wrap items-center gap-1.5 px-2 py-1 rounded border border-[#cbd5e1] dark:border-[#334155] bg-[#f8fafc] dark:bg-[#0f172a] text-[11px]"
                        >
                          <span className="px-1.5 py-0.5 rounded bg-[#0f766e] text-white font-mono-num text-[10px] font-bold">
                            L{idx + 1}
                          </span>
                          <input
                            type="text"
                            value={draftVal}
                            onChange={(e) =>
                              setLoopLabelDrafts((prev) => ({ ...prev, [idx]: e.target.value }))
                            }
                            onBlur={() => {
                              if (draftVal !== slot.label) {
                                commitLoopSlot(idx, { label: draftVal.trim() || `Loop ${idx + 1}` });
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
                            }}
                            className="w-36 px-1.5 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] bg-white dark:bg-[#1e293b] text-[#141b26] dark:text-[#f1f5f9] text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={() => onSeek && onSeek(startSec)}
                            className="font-mono-num text-[10.5px] text-[#0891b2] dark:text-[#22d3ee] hover:underline cursor-pointer"
                            title="Seek to loop start"
                          >
                            {fmtTime(startSec * 1000)} → {fmtTime(endSec * 1000)}
                          </button>
                          <div className="flex items-center gap-0.5 ml-auto">
                            {[4, 8, 16, 32].map((bLen) => (
                              <button
                                key={bLen}
                                type="button"
                                onClick={() => {
                                  const nextEnd = Math.min(total, startSec + bLen * 4 * secPerBeat);
                                  if (nextEnd > startSec + 0.1) {
                                    commitLoopSlot(idx, { endPos: nextEnd * effectiveSr });
                                  }
                                }}
                                title={`Resize loop to ${bLen} bars`}
                                className="px-1 py-0.5 rounded border border-[#cbd5e1] dark:border-[#334155] hover:bg-[#e2e8f0] dark:hover:bg-[#334155] font-mono-num text-[10px] cursor-pointer"
                              >
                                {bLen}b
                              </button>
                            ))}
                          </div>
                          <label className="inline-flex items-center gap-1 text-[10.5px] text-[#334155] dark:text-[#cbd5e1] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={slot.isActiveOnLoad}
                              onChange={(e) =>
                                commitLoopSlot(idx, { isActiveOnLoad: e.target.checked })
                              }
                              className="accent-[#0f766e]"
                            />
                            Active on Load
                          </label>
                          <button
                            type="button"
                            onClick={() =>
                              commitLoopSlot(idx, {
                                label: '',
                                startPos: -1,
                                endPos: -1,
                                isStartSet: false,
                                isEndSet: false,
                                isActiveOnLoad: false,
                              })
                            }
                            title={`Delete Loop ${idx + 1}`}
                            className="p-0.5 rounded text-[#dc2626] dark:text-[#f87171] hover:bg-[#fee2e2] dark:hover:bg-red-950/50 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                    {normalizedLoopSlots.every((l) => !(l.isStartSet && l.isEndSet && l.endPos > l.startPos)) && (
                      <div className="text-[11px] text-[#64748b] dark:text-[#94a3b8] py-1">
                        No saved loops on this track yet. Click +4/+8/+16/+32 Bars above to create one at the current playhead.
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};
