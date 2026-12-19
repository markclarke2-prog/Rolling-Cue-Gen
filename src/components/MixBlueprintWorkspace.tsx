import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Disc3,
  Download,
  FileText,
  GitMerge,
  GripVertical,
  Link2,
  ListMusic,
  Music2,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  RotateCcw,
  Save,
  Search,
  Sliders,
  Sparkles,
  Tag,
  Trash2,
  Undo2,
  Users,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import { EngineLibrary, PlaylistRow, TrackRow } from '../core/engineLib';
import { AudioSourceMap, KEY_NAMES, camelotRelation, fmtTime, keyName } from '../core/planRunner';
import { AppSettings } from '../core/settingsStore';
import {
  CheckedPlaylistMap,
  clearCheckedPlaylists,
  loadCheckedPlaylists,
  saveCheckedPlaylists,
} from '../core/checkedPlaylistsStore';
import { exportM3u8 } from '../core/lexiconEngine';
import {
  AnalyzedTrackMixItem,
  BridgeTrackSuggestion,
  HARMONIC_RULE_OPTIONS,
  HarmonicRuleStyle,
  MIX_CURVE_OPTIONS,
  MixCurveStyle,
  OrderedMixEntry,
  analyzeTracksForMixPlaylist,
  auditMixOrder,
  buildOptimalMixOrder,
  findBridgeTrackCandidates,
} from '../core/playlistCreator';
import {
  ClashRisk,
  MixBlueprintPlan,
  MixCuePadMode,
  OverlapBars,
  TRANSITION_STYLE_META,
  TransitionBlueprint,
  TransitionOverride,
  TransitionStyle,
  buildMixBlueprint,
  buildMixCueUpdates,
  evaluateTransitionAutomation,
  exportPrintableMixSheetHtml,
  findBestAutoFixOverride,
} from '../core/mixBlueprint';
import { infoTip } from './InfoTooltip';
import { BlueprintMixQueue, DualDeckPlaybackTick } from './DualDeckPlayer';
import { WorkspaceProgressBar } from './WorkspaceProgressBar';

export interface MixBlueprintWorkspaceProps {
  lib: EngineLibrary | null;
  rows: TrackRow[];
  playlists: PlaylistRow[];
  currentList: number | null;
  cfg: AppSettings;
  audioSources: AudioSourceMap;
  playingTrackId: number | null;
  isPlaying: boolean;
  playPosMs: number;
  previewEndedNonce: number;
  externalActiveTransitionIdx?: number | null;
  dualDeckPos?: DualDeckPlaybackTick | null;
  onPlayTrack: (track: TrackRow, seekSec?: number) => void;
  onStageBlueprintDualDeck: (queue: BlueprintMixQueue) => void;
  onWriteMixCues: (
    updates: Map<number, Uint8Array>,
    summary: {
      tracksUpdated: number;
      cuesPlaced: number;
      loopsPlaced?: number;
      skippedFullTracks: number;
      padMode: MixCuePadMode;
    },
    loopUpdates?: Map<number, { loops: Uint8Array; activeOnLoadMask: number }>
  ) => Promise<void> | void;
  onUpdateTrackMetadata?: (
    trackId: number,
    patch: Partial<TrackRow>
  ) => Promise<{ savedToDb: boolean; message?: string }>;
  onOpenTrackInCueEditor?: (track: TrackRow) => void;
  onSaveMixOrderPlaylist: (payload: {
    title: string;
    parentFolderId: number | null;
    overwritePlaylistId?: number | null;
    saveMode: 'create' | 'overwrite';
    orderedTrackIds: number[];
    updates?: Map<number, Uint8Array>;
    loopUpdates?: Map<number, { loops: Uint8Array; activeOnLoadMask: number }>;
    writeCuesAndBeatgrids?: boolean;
  }) => Promise<void> | void;
  onStatus: (msg: string) => void;
  onAlert: (title: string, msg: string) => void;
}

function sanitizeFileName(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .slice(0, 80);
  return cleaned || fallback;
}

function scoreColorClasses(score: number): string {
  if (score >= 82) {
    return 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700/70';
  }
  if (score >= 66) {
    return 'bg-cyan-100 text-cyan-800 border-cyan-300 dark:bg-cyan-950/60 dark:text-cyan-300 dark:border-cyan-700/70';
  }
  if (score >= 50) {
    return 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700/70';
  }
  return 'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-700/70';
}

function clashBadgeClasses(risk: ClashRisk): string {
  if (risk === 'high') {
    return 'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-700';
  }
  if (risk === 'medium') {
    return 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700';
  }
  return 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700';
}

function fmtSec(sec: number): string {
  return fmtTime(Math.max(0, sec) * 1000);
}

const DualOverlapWaveform: React.FC<{
  transition: TransitionBlueprint;
  playingTrackId: number | null;
  playPosMs: number;
  dualDeckPos?: DualDeckPlaybackTick | null;
  onSeekA: (sec: number) => void;
  onSeekB: (sec: number) => void;
}> = ({ transition, playingTrackId, playPosMs, dualDeckPos, onSeekA, onSeekB }) => {
  const { fromWave, toWave, overlapBars, bassSwapAtBar, fromWindowSec, toWindowSec } = transition;
  const totalWindowBars = overlapBars + 8; // 4 bars lead-in + overlapBars + 4 bars tail
  const startFrac = 4 / totalWindowBars;
  const endFrac = (4 + overlapBars) / totalWindowBars;
  const swapFrac = (4 + bassSwapAtBar) / totalWindowBars;

  const width = 640;
  const laneH = 60;
  const gap = 20;
  const topPad = 24;
  const height = topPad + laneH * 2 + gap + 18;
  const bins = Math.max(1, fromWave.length);
  const barW = width / bins;

  const resolvePosSecForTrack = (trackId: number): number | null => {
    if (dualDeckPos) {
      if (dualDeckPos.trackAId === trackId) return dualDeckPos.posAMs / 1000;
      if (dualDeckPos.trackBId === trackId) return dualDeckPos.posBMs / 1000;
    }
    if (playingTrackId === trackId) return playPosMs / 1000;
    return null;
  };

  const posASec = resolvePosSecForTrack(transition.from.track.id);
  const posBSec = resolvePosSecForTrack(transition.to.track.id);

  const playheadAX =
    posASec !== null && posASec >= fromWindowSec[0] && posASec <= fromWindowSec[1]
      ? ((posASec - fromWindowSec[0]) / Math.max(0.1, fromWindowSec[1] - fromWindowSec[0])) * width
      : null;
  const playheadBX =
    posBSec !== null && posBSec >= toWindowSec[0] && posBSec <= toWindowSec[1]
      ? ((posBSec - toWindowSec[0]) / Math.max(0.1, toWindowSec[1] - toWindowSec[0])) * width
      : null;

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const xFrac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const yPx = ((e.clientY - rect.top) / Math.max(1, rect.height)) * height;
    if (yPx < topPad + laneH + gap / 2) {
      const sec = fromWindowSec[0] + xFrac * (fromWindowSec[1] - fromWindowSec[0]);
      onSeekA(Math.max(0, Math.min(transition.from.durationSec, sec)));
    } else {
      const sec = toWindowSec[0] + xFrac * (toWindowSec[1] - toWindowSec[0]);
      onSeekB(Math.max(0, Math.min(transition.to.durationSec, sec)));
    }
  };

  const gridLines: { x: number; label: string }[] = [];
  for (let b = 0; b <= totalWindowBars; b += 4) {
    const x = (b / totalWindowBars) * width;
    const rel = b - 4;
    const label = rel === 0 ? '0b' : rel > 0 ? `+${rel}b` : `${rel}b`;
    gridLines.push({ x, label });
  }

  // Build EQ / Bass-Swap / Filter automation polylines across the overlap window
  const eqSwapRatio = Math.max(0.15, Math.min(0.85, bassSwapAtBar / Math.max(1, overlapBars)));
  const curveSteps = 32;
  const outLowPts: string[] = [];
  const inLowPts: string[] = [];
  const auxPts: string[] = [];
  const showAuxCurve = transition.style === 'echo_out' || transition.style === 'breakdown_bridge';
  for (let s = 0; s <= curveSteps; s++) {
    const p = s / curveSteps;
    const x = (startFrac + p * (endFrac - startFrac)) * width;
    const frame = evaluateTransitionAutomation(transition.style, p, eqSwapRatio);
    const outLowNorm = Math.max(0, Math.min(1, (frame.outLowDb + 26) / 26));
    const inLowNorm = Math.max(0, Math.min(1, (frame.inLowDb + 26) / 26));
    const yOut = topPad + laneH - 5 - outLowNorm * (laneH - 10);
    const yIn = topPad + laneH + gap + laneH - 5 - inLowNorm * (laneH - 10);
    outLowPts.push(`${x.toFixed(1)},${yOut.toFixed(1)}`);
    inLowPts.push(`${x.toFixed(1)},${yIn.toFixed(1)}`);
    if (showAuxCurve) {
      const auxNorm =
        transition.style === 'echo_out'
          ? Math.max(0, Math.min(1, frame.outFilter / 100))
          : Math.max(0, Math.min(1, (frame.outMidDb + 12) / 12));
      const yAux = topPad + laneH - 5 - auxNorm * (laneH - 10);
      auxPts.push(`${x.toFixed(1)},${yAux.toFixed(1)}`);
    }
  }

  return (
    <div className="rounded-lg border border-[#d6deea] dark:border-slate-700/80 bg-[#0b1220] text-slate-100 p-2.5 select-none min-w-0 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-300 mb-1.5 px-0.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="w-2.5 h-2.5 rounded-sm bg-amber-400 shrink-0" />
            <strong className="text-amber-300">Deck A Outro</strong> (Mix-Out {fmtSec(transition.mixOut.sec)})
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="w-2.5 h-2.5 rounded-sm bg-cyan-400 shrink-0" />
            <strong className="text-cyan-300">Deck B Intro</strong> (Mix-In {fmtSec(transition.mixIn.sec)})
          </span>
        </div>
        <span className="text-[10.5px] text-slate-400 whitespace-nowrap">
          {transition.hasRealWaveform ? '3-band · ' : 'Phrase · '}Red = vocal clash · Lines = EQ/Swap · Click to seek
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        onClick={handleSvgClick}
        className="w-full h-[178px] cursor-pointer block"
      >
        {/* Shaded Overlap Window */}
        <rect
          x={startFrac * width}
          y={topPad - 4}
          width={(endFrac - startFrac) * width}
          height={laneH * 2 + gap + 8}
          fill="rgba(56, 189, 248, 0.10)"
          stroke="rgba(56, 189, 248, 0.25)"
          strokeWidth={1}
        />

        {/* Bin-by-Bin Vocal/Mid Clash Heatmap Overlay */}
        {transition.clashBins &&
          transition.clashBins.map((c, i) => {
            if (c < 0.42) return null;
            const alpha = Math.min(0.45, 0.16 + (c - 0.42) * 0.65);
            return (
              <rect
                key={`clash-${i}`}
                x={i * barW}
                y={topPad - 2}
                width={Math.max(1.2, barW)}
                height={laneH * 2 + gap + 4}
                fill={`rgba(244, 63, 94, ${alpha.toFixed(2)})`}
              />
            );
          })}

        {/* 4-bar phrase gridlines */}
        {gridLines.map((gl, idx) => (
          <g key={idx}>
            <line
              x1={gl.x}
              y1={topPad - 4}
              x2={gl.x}
              y2={topPad + laneH * 2 + gap + 4}
              stroke="rgba(148, 163, 184, 0.16)"
              strokeDasharray="2 3"
              strokeWidth={1}
            />
            <text
              x={Math.min(width - 14, Math.max(4, gl.x + 2))}
              y={height - 4}
              fill="rgba(148, 163, 184, 0.72)"
              fontSize="9"
              fontFamily="ui-monospace, SFMono-Regular, monospace"
            >
              {gl.label}
            </text>
          </g>
        ))}

        {/* Lane backgrounds */}
        <rect
          x={0}
          y={topPad}
          width={width}
          height={laneH}
          rx={4}
          fill="rgba(15, 23, 42, 0.75)"
        />
        <rect
          x={0}
          y={topPad + laneH + gap}
          width={width}
          height={laneH}
          rx={4}
          fill="rgba(15, 23, 42, 0.75)"
        />

        {/* Deck A Waveform (Outro) */}
        {fromWave.map((b, i) => {
          const x = i * barW;
          const lowH = Math.max(1, b.low * (laneH * 0.46));
          const midH = Math.max(1, b.mid * (laneH * 0.42));
          const hiH = Math.max(0.5, b.high * (laneH * 0.32));
          const cy = topPad + laneH * 0.5;
          const peak = Math.max(lowH, midH, hiH);
          return (
            <g key={`a-${i}`}>
              <rect
                x={x}
                y={cy - peak}
                width={Math.max(1, barW - 0.8)}
                height={peak * 2}
                fill="rgba(251, 146, 60, 0.38)"
              />
              <rect
                x={x}
                y={cy - lowH * 0.85}
                width={Math.max(1, barW - 0.8)}
                height={lowH * 1.7}
                fill="rgba(245, 158, 11, 0.85)"
              />
              {b.mid > 0.35 && (
                <rect
                  x={x}
                  y={cy - midH * 0.5}
                  width={Math.max(1, barW - 0.8)}
                  height={midH}
                  fill="rgba(253, 224, 71, 0.55)"
                />
              )}
            </g>
          );
        })}

        {/* Deck B Waveform (Intro) */}
        {toWave.map((b, i) => {
          const x = i * barW;
          const lowH = Math.max(1, b.low * (laneH * 0.46));
          const midH = Math.max(1, b.mid * (laneH * 0.42));
          const hiH = Math.max(0.5, b.high * (laneH * 0.32));
          const cy = topPad + laneH + gap + laneH * 0.5;
          const peak = Math.max(lowH, midH, hiH);
          return (
            <g key={`b-${i}`}>
              <rect
                x={x}
                y={cy - peak}
                width={Math.max(1, barW - 0.8)}
                height={peak * 2}
                fill="rgba(56, 189, 248, 0.35)"
              />
              <rect
                x={x}
                y={cy - lowH * 0.85}
                width={Math.max(1, barW - 0.8)}
                height={lowH * 1.7}
                fill="rgba(6, 182, 212, 0.85)"
              />
              {b.mid > 0.35 && (
                <rect
                  x={x}
                  y={cy - midH * 0.5}
                  width={Math.max(1, barW - 0.8)}
                  height={midH}
                  fill="rgba(165, 243, 252, 0.55)"
                />
              )}
            </g>
          );
        })}

        {/* Automated EQ / Bass-Swap / Filter Overlay Curves */}
        <polyline
          fill="none"
          stroke="#fde047"
          strokeWidth={1.75}
          strokeOpacity={0.92}
          points={outLowPts.join(' ')}
        />
        <polyline
          fill="none"
          stroke="#67e8f9"
          strokeWidth={1.75}
          strokeOpacity={0.92}
          points={inLowPts.join(' ')}
        />
        {showAuxCurve && auxPts.length > 1 && (
          <polyline
            fill="none"
            stroke="#c084fc"
            strokeWidth={1.5}
            strokeDasharray="3 2"
            strokeOpacity={0.9}
            points={auxPts.join(' ')}
          />
        )}

        {/* Mix-Out / Mix-In start vertical line */}
        <line
          x1={startFrac * width}
          y1={topPad - 8}
          x2={startFrac * width}
          y2={topPad + laneH * 2 + gap + 6}
          stroke="#fbbf24"
          strokeWidth={2}
        />
        <text
          x={startFrac * width + 4}
          y={14}
          fill="#fbbf24"
          fontSize="10"
          fontWeight="700"
        >
          START MIX (Bar {transition.mixOut.bar} → Bar {transition.mixIn.bar})
        </text>

        {/* Bass Swap / Cut vertical marker */}
        <line
          x1={swapFrac * width}
          y1={topPad - 4}
          x2={swapFrac * width}
          y2={topPad + laneH * 2 + gap + 4}
          stroke="#34d399"
          strokeWidth={1.75}
          strokeDasharray="4 3"
        />
        <text
          x={Math.min(width - 104, swapFrac * width + 5)}
          y={topPad + laneH + 14}
          fill="#34d399"
          fontSize="9.5"
          fontWeight="700"
        >
          {transition.style === 'echo_out'
            ? `ECHO/CUT +${bassSwapAtBar}b`
            : transition.style === 'drop_swap'
              ? `DROP CUT +${bassSwapAtBar}b`
              : `BASS SWAP +${bassSwapAtBar}b`}
        </text>

        {/* Overlap End vertical line */}
        <line
          x1={endFrac * width}
          y1={topPad - 4}
          x2={endFrac * width}
          y2={topPad + laneH * 2 + gap + 4}
          stroke="#38bdf8"
          strokeWidth={1.5}
          strokeDasharray="3 3"
        />
        <text
          x={endFrac * width - 4}
          y={14}
          textAnchor="end"
          fill="#38bdf8"
          fontSize="9.5"
          fontWeight="700"
        >
          DECK A OUT
        </text>

        {/* Live Playhead Needles */}
        {playheadAX !== null && (
          <g>
            <line
              x1={playheadAX}
              y1={topPad}
              x2={playheadAX}
              y2={topPad + laneH}
              stroke="#ffffff"
              strokeWidth={2}
            />
            <polygon
              points={`${playheadAX - 4},${topPad} ${playheadAX + 4},${topPad} ${playheadAX},${topPad + 5}`}
              fill="#fb7185"
            />
          </g>
        )}
        {playheadBX !== null && (
          <g>
            <line
              x1={playheadBX}
              y1={topPad + laneH + gap}
              x2={playheadBX}
              y2={topPad + laneH * 2 + gap}
              stroke="#ffffff"
              strokeWidth={2}
            />
            <polygon
              points={`${playheadBX - 4},${topPad + laneH + gap} ${playheadBX + 4},${topPad + laneH + gap} ${playheadBX},${topPad + laneH + gap + 5}`}
              fill="#fb7185"
            />
          </g>
        )}
      </svg>
    </div>
  );
};

const SetArcSparkline: React.FC<{
  blueprint: MixBlueprintPlan;
  activeTransitionIdx: number;
  onSelectTransition: (idx: number) => void;
}> = ({ blueprint, activeTransitionIdx, onSelectTransition }) => {
  const n = blueprint.entries.length;
  if (n < 2) return null;
  const w = 640;
  const h = 38;
  const padX = 16;
  const padY = 6;
  const spanX = w - padX * 2;
  const spanY = h - padY * 2;
  const pts = blueprint.entries.map((e, idx) => {
    const x = padX + (idx / Math.max(1, n - 1)) * spanX;
    const normE = Math.max(1, Math.min(10, e.item.energyRating || 5)) / 10;
    const y = padY + (1 - normE) * spanY;
    return { x, y, entry: e, idx };
  });

  const polyline = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  return (
    <div className="px-4 py-1 bg-[#f8fafc] dark:bg-slate-900/50 border-b border-[#d6deea] dark:border-slate-800 flex items-center gap-3 shrink-0">
      <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#64748b] dark:text-slate-400 whitespace-nowrap shrink-0">
        Set Energy Arc
      </span>
      <svg viewBox={`0 0 ${w} ${h}`} className="flex-1 h-[32px] max-w-[780px] overflow-visible">
        <polyline
          fill="none"
          stroke="rgba(148, 163, 184, 0.4)"
          strokeWidth={1.5}
          points={polyline}
        />
        {blueprint.transitions.map((tr, i) => {
          const p0 = pts[i];
          const p1 = pts[i + 1];
          if (!p0 || !p1) return null;
          const isActive = i === activeTransitionIdx;
          const stroke =
            tr.warnings.length > 0
              ? '#f59e0b'
              : tr.audit.score >= 82
                ? '#10b981'
                : '#0891b2';
          return (
            <line
              key={tr.key}
              x1={p0.x}
              y1={p0.y}
              x2={p1.x}
              y2={p1.y}
              stroke={stroke}
              strokeWidth={isActive ? 3.5 : 2}
              className="cursor-pointer"
              onClick={() => onSelectTransition(i)}
            >
              <title>
                Mix #{i + 1} → #{i + 2}: {Math.round(tr.audit.score)}/100 · {tr.styleLabel} ({tr.overlapBars}b)
              </title>
            </line>
          );
        })}
        {pts.map((p) => {
          const isLinked = p.idx === activeTransitionIdx || p.idx === activeTransitionIdx + 1;
          return (
            <circle
              key={p.entry.item.track.id}
              cx={p.x}
              cy={p.y}
              r={isLinked ? 4.2 : 2.8}
              fill={isLinked ? '#0891b2' : '#64748b'}
              stroke="#ffffff"
              strokeWidth={1}
              className="cursor-pointer"
              onClick={() =>
                onSelectTransition(Math.min(blueprint.transitions.length - 1, p.idx))
              }
            >
              <title>
                #{p.idx + 1} {p.entry.item.track.title || p.entry.item.track.filename} ·{' '}
                {p.entry.item.bpm.toFixed(1)} BPM · {p.entry.item.camelotKey} · E
                {p.entry.item.energyRating}/10
              </title>
            </circle>
          );
        })}
      </svg>
      <span className="text-[10.5px] text-[#64748b] dark:text-slate-400 hidden sm:inline whitespace-nowrap">
        Click any segment to jump
      </span>
    </div>
  );
};

export const MixBlueprintWorkspace: React.FC<MixBlueprintWorkspaceProps> = ({
  lib,
  rows,
  playlists,
  currentList,
  cfg,
  audioSources,
  playingTrackId,
  isPlaying,
  playPosMs,
  previewEndedNonce,
  externalActiveTransitionIdx = null,
  dualDeckPos = null,
  onPlayTrack,
  onStageBlueprintDualDeck,
  onWriteMixCues,
  onUpdateTrackMetadata,
  onOpenTrackInCueEditor,
  onSaveMixOrderPlaylist,
  onStatus,
  onAlert,
}) => {
  const leafPlaylists = useMemo(() => {
    const withTracks = playlists.filter((p) => p.count > 0);
    return withTracks.length > 0 ? withTracks : playlists;
  }, [playlists]);

  const [selectedPlaylistId, setSelectedPlaylistId] = useState<number | null>(() => {
    if (currentList !== null && playlists.some((p) => p.id === currentList)) {
      return currentList;
    }
    return leafPlaylists[0]?.id ?? null;
  });

  // Sync default playlist selection when library first loads
  useEffect(() => {
    if (selectedPlaylistId !== null && leafPlaylists.some((p) => p.id === selectedPlaylistId)) {
      return;
    }
    if (currentList !== null && leafPlaylists.some((p) => p.id === currentList)) {
      setSelectedPlaylistId(currentList);
    } else if (leafPlaylists.length > 0) {
      setSelectedPlaylistId(leafPlaylists[0].id);
    } else {
      setSelectedPlaylistId(null);
    }
  }, [currentList, leafPlaylists, selectedPlaylistId]);

  const selectedPlaylist = useMemo(
    () => leafPlaylists.find((p) => p.id === selectedPlaylistId) || null,
    [leafPlaylists, selectedPlaylistId]
  );

  const [checkedPlaylists, setCheckedPlaylists] = useState<CheckedPlaylistMap>({});

  useEffect(() => {
    setCheckedPlaylists(loadCheckedPlaylists('mix_blueprint', lib?.dbPath));
  }, [lib]);

  const checkedPlaylistCount = useMemo(
    () => leafPlaylists.filter((p) => Boolean(checkedPlaylists[String(p.id)])).length,
    [leafPlaylists, checkedPlaylists]
  );

  const selectedPlaylistChecked =
    selectedPlaylistId !== null ? checkedPlaylists[String(selectedPlaylistId)] : undefined;

  const playlistTracks = useMemo(() => {
    if (!lib || selectedPlaylistId === null) return [];
    const ids = lib.playlistTracks(selectedPlaylistId);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => byId.get(id)).filter((t): t is TrackRow => Boolean(t));
  }, [lib, rows, selectedPlaylistId]);

  // Mix planning rules
  const [curve, setCurve] = useState<MixCurveStyle>(
    cfg.playlist_creator?.curve || 'warm_peak_cool'
  );
  const [harmonicRule, setHarmonicRule] = useState<HarmonicRuleStyle>(
    cfg.playlist_creator?.harmonicRule || 'energy_boost'
  );
  const [maxBpmJumpPct, setMaxBpmJumpPct] = useState<number>(
    cfg.playlist_creator?.maxBpmJumpPct || 6
  );
  const [pinnedOpenerId, setPinnedOpenerId] = useState<number | null>(null);
  const [pinnedCloserId, setPinnedCloserId] = useState<number | null>(null);
  const [avoidBackToBackArtist, setAvoidBackToBackArtist] = useState<boolean>(true);
  const [solverUsed, setSolverUsed] = useState<'exact_dp' | 'or_opt_2opt' | 'audit' | undefined>(
    undefined
  );

  // Analyzed pool & ordered mix sequence
  const [analyzedItems, setAnalyzedItems] = useState<AnalyzedTrackMixItem[]>([]);
  const [orderedEntries, setOrderedEntries] = useState<OrderedMixEntry[]>([]);
  const [overrides, setOverrides] = useState<Record<string, TransitionOverride>>({});
  const [activeTransitionIdx, setActiveTransitionIdx] = useState<number>(0);

  // Library Bridge Track Finder state
  const [bridgePanelForKey, setBridgePanelForKey] = useState<string | null>(null);
  const [bridgeCandidates, setBridgeCandidates] = useState<BridgeTrackSuggestion[]>([]);
  const [insertingBridgeId, setInsertingBridgeId] = useState<number | null>(null);

  // Track editing, drag-reorder, undo history & smart library picker state
  const [orderHistory, setOrderHistory] = useState<AnalyzedTrackMixItem[][]>([]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const [editingTrackId, setEditingTrackId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<{
    title: string;
    artist: string;
    bpm: string;
    key: number | null;
    energyRating: number;
    saveToDb: boolean;
  } | null>(null);
  const [savingTrackEdit, setSavingTrackEdit] = useState<boolean>(false);
  const [trackPickerMode, setTrackPickerMode] = useState<
    | { kind: 'add'; insertAfterIdx: number | null }
    | { kind: 'replace'; replaceIdx: number }
    | null
  >(null);
  const [pickerSearch, setPickerSearch] = useState<string>('');
  const [pickerPlaylistId, setPickerPlaylistId] = useState<number | 'all'>('all');
  const [pickerSort, setPickerSort] = useState<'fit' | 'bpm' | 'title'>('fit');
  const [pickerBusyId, setPickerBusyId] = useState<number | null>(null);

  // Auto-load next track during preview & collapsible Mix Rules tray
  const [autoLoadNext, setAutoLoadNext] = useState<boolean>(true);
  const [autoJumpAtMixOut, setAutoJumpAtMixOut] = useState<boolean>(false);
  const [showMixRules, setShowMixRules] = useState<boolean>(true);
  const lastHandledEndNonceRef = useRef<number>(previewEndedNonce);
  const lastMixOutJumpKeyRef = useRef<string>('');
  const queueIdSeqRef = useRef<number>(1);

  // Output bar state
  const [saveTitle, setSaveTitle] = useState<string>('');
  const [saveMode, setSaveMode] = useState<'create' | 'overwrite'>('create');
  const [padMode, setPadMode] = useState<MixCuePadMode>('free_slots');
  const [includeCuesOnSave, setIncludeCuesOnSave] = useState<boolean>(true);
  const [savingPlaylist, setSavingPlaylist] = useState<boolean>(false);

  // Analysis progress & cancellation
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ done: number; total: number; detail: string }>({
    done: 0,
    total: 1,
    detail: '',
  });
  const cancelRef = useRef<boolean>(false);

  // Reset stale Mix Blueprint state whenever a completely different Engine DJ database is opened
  const prevLibRef = useRef(lib);
  useEffect(() => {
    if (prevLibRef.current !== lib) {
      prevLibRef.current = lib;
      cancelRef.current = true;
      setAnalyzing(false);
      setAnalyzedItems([]);
      setOrderedEntries([]);
      setOverrides({});
      setOrderHistory([]);
      setEditingTrackId(null);
      setEditDraft(null);
      setTrackPickerMode(null);
      setActiveTransitionIdx(0);
      setPinnedOpenerId(null);
      setPinnedCloserId(null);
      setSolverUsed(undefined);
      setBridgePanelForKey(null);
      setBridgeCandidates([]);
      setSaveTitle('');
      setSaveMode('create');
    }
  }, [lib]);

  // Whenever user picks a different playlist, clear stale plan and load its name into the save bar
  const handleSelectPlaylist = useCallback(
    (nextId: number | null) => {
      setSelectedPlaylistId(nextId);
      setAnalyzedItems([]);
      setOrderedEntries([]);
      setOverrides({});
      setOrderHistory([]);
      setEditingTrackId(null);
      setEditDraft(null);
      setTrackPickerMode(null);
      setActiveTransitionIdx(0);
      setPinnedOpenerId(null);
      setPinnedCloserId(null);
      setSolverUsed(undefined);
      setBridgePanelForKey(null);
      setBridgeCandidates([]);
      if (nextId === null) setSaveMode('create');
      const pl = leafPlaylists.find((p) => p.id === nextId);
      setSaveTitle(pl ? `${pl.title} (Mix Blueprint)` : '');
    },
    [leafPlaylists]
  );

  // Initialize saveTitle when first playlist resolves
  useEffect(() => {
    if (!saveTitle && selectedPlaylist) {
      setSaveTitle(`${selectedPlaylist.title} (Mix Blueprint)`);
    }
  }, [saveTitle, selectedPlaylist]);

  // Build full Transition Blueprints synchronously whenever order or overrides change
  const blueprint: MixBlueprintPlan | null = useMemo(() => {
    if (!lib || orderedEntries.length === 0) return null;
    return buildMixBlueprint(
      lib,
      saveTitle.trim() || selectedPlaylist?.title || 'Mix Blueprint',
      orderedEntries,
      overrides,
      solverUsed
    );
  }, [lib, orderedEntries, overrides, saveTitle, selectedPlaylist?.title, solverUsed]);

  const activeTransition: TransitionBlueprint | null = useMemo(() => {
    if (!blueprint || blueprint.transitions.length === 0) return null;
    const clamped = Math.max(0, Math.min(blueprint.transitions.length - 1, activeTransitionIdx));
    return blueprint.transitions[clamped] || null;
  }, [activeTransitionIdx, blueprint]);

  // Sync inspector highlight when Dual Deck player auto-advances to the next transition
  useEffect(() => {
    if (
      externalActiveTransitionIdx !== null &&
      externalActiveTransitionIdx !== undefined &&
      blueprint &&
      externalActiveTransitionIdx >= 0 &&
      externalActiveTransitionIdx < blueprint.transitions.length
    ) {
      setActiveTransitionIdx(externalActiveTransitionIdx);
    }
  }, [blueprint, externalActiveTransitionIdx]);

  const buildDualDeckQueue = useCallback(
    (startIndex: number, autoPlay = false): BlueprintMixQueue | null => {
      if (!blueprint || blueprint.entries.length < 2) return null;
      const steps = blueprint.entries.map((entry, idx) => {
        const incoming = idx > 0 ? blueprint.transitions[idx - 1] : null;
        const outgoing = idx < blueprint.transitions.length ? blueprint.transitions[idx] : null;
        const bpm = entry.item.bpm > 40 && entry.item.bpm < 260 ? entry.item.bpm : 124;
        const barSec = (60 / bpm) * 4;
        return {
          track: entry.item.track,
          bpm,
          mixInSec: incoming ? incoming.mixIn.sec : 0,
          mixOutSec: outgoing
            ? outgoing.mixOut.sec
            : Math.max(0, entry.item.durationSec - 16),
          overlapSec: outgoing ? outgoing.overlapSec : 16,
          mixInBar: incoming ? incoming.mixIn.bar : 1,
          mixOutBar: outgoing ? outgoing.mixOut.bar : undefined,
          mixInBeat: incoming ? incoming.mixIn.beat : 0,
          mixOutBeat: outgoing ? outgoing.mixOut.beat : undefined,
          overlapBars: outgoing ? outgoing.overlapBars : undefined,
          style: outgoing ? outgoing.style : undefined,
          styleLabel: outgoing ? TRANSITION_STYLE_META[outgoing.style].shortLabel : undefined,
          bassSwapAtBar: outgoing ? outgoing.bassSwapAtBar : undefined,
          keyShiftSemitones: outgoing?.keyShiftSuggestion?.semitones,
          recommendedLoopBars: outgoing?.recommendedLoop?.bars,
          recommendedLoopStartSec: outgoing?.recommendedLoop?.startSec,
          bpmPitchPct: outgoing ? outgoing.bpmPitchPct : null,
          barSec,
        };
      });
      queueIdSeqRef.current += 1;
      return {
        id: queueIdSeqRef.current,
        playlistName: blueprint.playlistName,
        steps,
        startIndex: Math.max(0, Math.min(steps.length - 2, startIndex)),
        autoPlay,
      };
    },
    [blueprint]
  );

  const handleLoadMixIntoDualDecks = useCallback(
    (startIndex = 0, autoPlay = false) => {
      const q = buildDualDeckQueue(startIndex, autoPlay);
      if (!q) {
        onAlert(
          'Need at Least 2 Tracks',
          'Build a Mix Blueprint with at least 2 tracks before loading it into Dual Decks.'
        );
        return;
      }
      setActiveTransitionIdx(q.startIndex);
      onStageBlueprintDualDeck(q);
    },
    [buildDualDeckQueue, onAlert, onStageBlueprintDualDeck]
  );

  // Auto-load & play next blueprint track when single-deck preview ends
  useEffect(() => {
    if (previewEndedNonce === lastHandledEndNonceRef.current) return;
    lastHandledEndNonceRef.current = previewEndedNonce;
    if (!autoLoadNext || !blueprint || playingTrackId === null) return;
    const idx = blueprint.entries.findIndex((e) => e.item.track.id === playingTrackId);
    if (idx < 0 || idx >= blueprint.entries.length - 1) return;
    const nextEntry = blueprint.entries[idx + 1];
    const transition = blueprint.transitions[idx];
    const nextStartSec = transition ? transition.mixIn.sec : 0;
    const nextTransIdx = Math.min(blueprint.transitions.length - 1, idx + 1);
    setActiveTransitionIdx(nextTransIdx);
    onPlayTrack(nextEntry.item.track, nextStartSec);
    onStatus(
      `Auto-loaded #${String(idx + 2).padStart(2, '0')} "${
        nextEntry.item.track.title || nextEntry.item.track.filename
      }" @ Mix-In ${fmtSec(nextStartSec)}.`
    );
  }, [autoLoadNext, blueprint, onPlayTrack, onStatus, playingTrackId, previewEndedNonce]);

  // Optional Mix-Out Auto-Jump: seamlessly jump into the next track's Mix-In point right at Mix-Out
  useEffect(() => {
    if (!autoLoadNext || !autoJumpAtMixOut || !isPlaying || !blueprint || playingTrackId === null) {
      return;
    }
    const idx = blueprint.entries.findIndex((e) => e.item.track.id === playingTrackId);
    if (idx < 0 || idx >= blueprint.transitions.length) return;
    const tr = blueprint.transitions[idx];
    const curSec = playPosMs / 1000;
    const jumpKey = `${tr.key}@${Math.round(tr.mixOut.sec)}`;
    if (
      curSec >= tr.mixOut.sec + Math.min(6, tr.overlapSec * 0.35) &&
      lastMixOutJumpKeyRef.current !== jumpKey
    ) {
      lastMixOutJumpKeyRef.current = jumpKey;
      const nextEntry = blueprint.entries[idx + 1];
      const nextTransIdx = Math.min(blueprint.transitions.length - 1, idx + 1);
      setActiveTransitionIdx(nextTransIdx);
      onPlayTrack(nextEntry.item.track, tr.mixIn.sec);
      onStatus(
        `Mix-Out handoff → #${String(idx + 2).padStart(2, '0')} "${
          nextEntry.item.track.title || nextEntry.item.track.filename
        }" @ Mix-In ${fmtSec(tr.mixIn.sec)}.`
      );
    }
  }, [autoJumpAtMixOut, autoLoadNext, blueprint, isPlaying, onPlayTrack, onStatus, playPosMs, playingTrackId]);

  // Clear jump guard whenever active track changes
  useEffect(() => {
    lastMixOutJumpKeyRef.current = '';
  }, [playingTrackId]);

  const mixOpts = useMemo(
    () => ({
      curve,
      harmonicRule,
      maxBpmJumpPct,
      allowHalfDoubleTime: true,
      avoidBackToBackArtist,
    }),
    [avoidBackToBackArtist, curve, harmonicRule, maxBpmJumpPct]
  );

  const handleAnalyzeAndBuild = useCallback(async () => {
    if (!lib) {
      onAlert('No Engine DJ Library', 'Connect or open an Engine DJ m.db library first.');
      return;
    }
    if (playlistTracks.length < 2) {
      onAlert(
        'Need at Least 2 Tracks',
        'Select a playlist containing at least 2 tracks to build a Mix Blueprint.'
      );
      return;
    }
    cancelRef.current = false;
    setAnalyzing(true);
    setProgress({ done: 0, total: playlistTracks.length, detail: 'Starting phrase & harmonic scan...' });
    try {
      const res = await analyzeTracksForMixPlaylist(
        lib,
        playlistTracks,
        cfg,
        audioSources,
        (done, total, detail) => {
          setProgress({ done, total, detail });
        },
        () => cancelRef.current
      );
      if (cancelRef.current || res.items.length < 2) {
        onStatus('Mix Blueprint analysis cancelled.');
        return;
      }
      setAnalyzedItems(res.items);
      const solved = buildOptimalMixOrder(
        res.items,
        mixOpts,
        pinnedOpenerId,
        pinnedCloserId
      );
      setOrderedEntries(solved.entries);
      setSolverUsed(solved.solverUsed);
      setOverrides({});
      setOrderHistory([]);
      setEditingTrackId(null);
      setEditDraft(null);
      setTrackPickerMode(null);
      setBridgePanelForKey(null);
      setBridgeCandidates([]);
      setActiveTransitionIdx(0);
      setShowMixRules(false);
      if (selectedPlaylist) {
        setSaveTitle(`${selectedPlaylist.title} (Mix Blueprint)`);
        setCheckedPlaylists((prev) => {
          const next: CheckedPlaylistMap = {
            ...prev,
            [String(selectedPlaylist.id)]: {
              checkedAt: Date.now(),
              status: 'ok',
              trackCount: solved.entries.length,
              issueCount: 0,
              mode: 'blueprint',
            },
          };
          saveCheckedPlaylists('mix_blueprint', lib.dbPath, next);
          return next;
        });
      }
      const solverTag =
        solved.solverUsed === 'exact_dp'
          ? ' · Exact Optimal DP'
          : solved.solverUsed === 'or_opt_2opt'
            ? ' · Or-Opt + 2-Opt'
            : '';
      onStatus(
        `Mix Blueprint built for "${selectedPlaylist?.title || 'Playlist'}" — ${solved.entries.length} tracks · Flow ${Math.round(solved.avgTransitionScore)}/100${solverTag}.`
      );
    } catch (err) {
      onAlert(
        'Analysis Error',
        err instanceof Error ? err.message : 'Failed to analyze tracks for Mix Blueprint.'
      );
    } finally {
      setAnalyzing(false);
    }
  }, [
    audioSources,
    cfg,
    lib,
    mixOpts,
    onAlert,
    onStatus,
    pinnedCloserId,
    pinnedOpenerId,
    playlistTracks,
    selectedPlaylist,
  ]);

  const commitSequenceChange = useCallback(
    (
      nextItems: AnalyzedTrackMixItem[],
      opts?: {
        nextActiveIdx?: number;
        syncAnalyzedPool?: boolean;
        recordUndo?: boolean;
      }
    ) => {
      if (opts?.recordUndo !== false && orderedEntries.length > 0) {
        const snapshot = orderedEntries.map((e) => e.item);
        setOrderHistory((prev) => [...prev.slice(-19), snapshot]);
      }
      if (opts?.syncAnalyzedPool) {
        setAnalyzedItems(nextItems);
      }
      const reaudited = auditMixOrder(nextItems, mixOpts);
      setOrderedEntries(reaudited.entries);
      setSolverUsed('audit');
      setBridgePanelForKey(null);
      setBridgeCandidates([]);
      const maxTrans = Math.max(0, nextItems.length - 2);
      if (opts?.nextActiveIdx !== undefined) {
        setActiveTransitionIdx(Math.max(0, Math.min(maxTrans, opts.nextActiveIdx)));
      } else {
        setActiveTransitionIdx((cur) => Math.max(0, Math.min(maxTrans, cur)));
      }
    },
    [mixOpts, orderedEntries]
  );

  const handleUndoSequence = useCallback(() => {
    if (orderHistory.length === 0) return;
    const prevSnapshot = orderHistory[orderHistory.length - 1];
    setOrderHistory((prev) => prev.slice(0, -1));
    setAnalyzedItems(prevSnapshot);
    const reaudited = auditMixOrder(prevSnapshot, mixOpts);
    setOrderedEntries(reaudited.entries);
    setSolverUsed('audit');
    setEditingTrackId(null);
    setEditDraft(null);
    setBridgePanelForKey(null);
    setActiveTransitionIdx((cur) => Math.max(0, Math.min(Math.max(0, prevSnapshot.length - 2), cur)));
    onStatus(`Undid last Mix Blueprint edit (${prevSnapshot.length} tracks restored).`);
  }, [mixOpts, onStatus, orderHistory]);

  const handleReoptimizeOrder = useCallback(() => {
    if (analyzedItems.length < 2) return;
    if (orderedEntries.length > 0) {
      setOrderHistory((prev) => [...prev.slice(-19), orderedEntries.map((e) => e.item)]);
    }
    const solved = buildOptimalMixOrder(
      analyzedItems,
      mixOpts,
      pinnedOpenerId,
      pinnedCloserId
    );
    setOrderedEntries(solved.entries);
    setSolverUsed(solved.solverUsed);
    setBridgePanelForKey(null);
    setBridgeCandidates([]);
    setActiveTransitionIdx(0);
    const solverTag =
      solved.solverUsed === 'exact_dp' ? ' (Exact Optimal DP)' : ' (Or-Opt + 2-Opt)';
    onStatus(
      `Re-ordered ${solved.entries.length} tracks${solverTag} · Flow ${Math.round(solved.avgTransitionScore)}/100.`
    );
  }, [analyzedItems, mixOpts, onStatus, orderedEntries, pinnedCloserId, pinnedOpenerId]);

  const handleMoveTrack = useCallback(
    (index: number, delta: -1 | 1) => {
      const target = index + delta;
      if (target < 0 || target >= orderedEntries.length) return;
      const nextItems = orderedEntries.map((e) => e.item);
      const [moved] = nextItems.splice(index, 1);
      nextItems.splice(target, 0, moved);
      const nextIdx =
        delta < 0 && target > 0
          ? target - 1
          : target < nextItems.length - 1
            ? target
            : Math.max(0, nextItems.length - 2);
      commitSequenceChange(nextItems, { nextActiveIdx: nextIdx });
    },
    [commitSequenceChange, orderedEntries]
  );

  const handleDropTrack = useCallback(
    (fromIdx: number, toIdx: number) => {
      setDragIdx(null);
      setDragOverIdx(null);
      if (
        fromIdx === toIdx ||
        fromIdx < 0 ||
        toIdx < 0 ||
        fromIdx >= orderedEntries.length ||
        toIdx >= orderedEntries.length
      ) {
        return;
      }
      const nextItems = orderedEntries.map((e) => e.item);
      const [moved] = nextItems.splice(fromIdx, 1);
      nextItems.splice(toIdx, 0, moved);
      commitSequenceChange(nextItems, {
        nextActiveIdx: Math.min(Math.max(0, nextItems.length - 2), Math.max(0, toIdx - 1)),
      });
      onStatus(
        `Moved "${moved.track.title || moved.track.filename}" to slot #${String(toIdx + 1).padStart(2, '0')}.`
      );
    },
    [commitSequenceChange, onStatus, orderedEntries]
  );

  const handleRemoveTrack = useCallback(
    (index: number) => {
      if (orderedEntries.length <= 1) {
        onAlert(
          'Cannot Remove Last Track',
          'A Mix Blueprint needs at least 1 track. Use Replace or Add Track to change tracks.'
        );
        return;
      }
      const removed = orderedEntries[index]?.item;
      if (!removed) return;
      const nextItems = orderedEntries
        .filter((_, idx) => idx !== index)
        .map((e) => e.item);
      if (pinnedOpenerId === removed.track.id) setPinnedOpenerId(null);
      if (pinnedCloserId === removed.track.id) setPinnedCloserId(null);
      if (editingTrackId === removed.track.id) {
        setEditingTrackId(null);
        setEditDraft(null);
      }
      commitSequenceChange(nextItems, {
        nextActiveIdx: Math.max(0, Math.min(nextItems.length - 2, index - 1)),
        syncAnalyzedPool: true,
      });
      onStatus(
        `Removed "${removed.track.title || removed.track.filename}" from Mix Blueprint (Undo available).`
      );
    },
    [
      commitSequenceChange,
      editingTrackId,
      onAlert,
      onStatus,
      orderedEntries,
      pinnedCloserId,
      pinnedOpenerId,
    ]
  );

  const openTrackEditor = useCallback((item: AnalyzedTrackMixItem) => {
    setEditingTrackId(item.track.id);
    setEditDraft({
      title: item.track.title || '',
      artist: item.track.artist || '',
      bpm: item.bpm > 0 ? String(Math.round(item.bpm * 100) / 100) : '',
      key:
        item.track.key !== null && item.track.key !== undefined && item.track.key >= 0 && item.track.key < 24
          ? Math.trunc(item.track.key)
          : null,
      energyRating: Math.max(1, Math.min(10, Math.round(item.energyRating || 5))),
      saveToDb: true,
    });
    requestAnimationFrame(() => {
      document
        .getElementById(`mix-bp-track-${item.track.id}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }, []);

  useEffect(() => {
    if (!trackPickerMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && pickerBusyId === null) {
        setTrackPickerMode(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pickerBusyId, trackPickerMode]);

  const handleSaveTrackEdit = useCallback(
    async (item: AnalyzedTrackMixItem) => {
      if (!editDraft) return;
      const parsedBpm = parseFloat(editDraft.bpm);
      const nextBpm =
        Number.isFinite(parsedBpm) && parsedBpm >= 30 && parsedBpm <= 280
          ? Math.round(parsedBpm * 100) / 100
          : item.bpm;
      const nextTitle = editDraft.title.trim() || item.track.title || item.track.filename || '';
      const nextArtist = editDraft.artist.trim();
      const nextKey = editDraft.key;
      const nextCamelot = nextKey !== null ? keyName(nextKey) : '';
      const nextEnergy = Math.max(1, Math.min(10, Math.round(editDraft.energyRating)));

      const updatedTrack: TrackRow = {
        ...item.track,
        title: nextTitle,
        artist: nextArtist,
        bpmAnalyzed: nextBpm,
        key: nextKey,
      };
      const updatedItem: AnalyzedTrackMixItem = {
        ...item,
        track: updatedTrack,
        bpm: nextBpm,
        camelotKey: nextCamelot,
        energyRating: nextEnergy,
      };

      setSavingTrackEdit(true);
      try {
        const nextItems = orderedEntries.map((e) =>
          e.item.track.id === item.track.id ? updatedItem : e.item
        );
        commitSequenceChange(nextItems, { syncAnalyzedPool: true });

        let dbNote = '';
        if (editDraft.saveToDb && onUpdateTrackMetadata) {
          const res = await onUpdateTrackMetadata(item.track.id, {
            title: nextTitle,
            artist: nextArtist,
            bpmAnalyzed: nextBpm,
            key: nextKey,
          });
          if (res.savedToDb) {
            dbNote = ' & saved to m.db';
          }
        }
        setEditingTrackId(null);
        setEditDraft(null);
        onStatus(
          `Updated "${nextTitle}" (${nextBpm.toFixed(1)} BPM · ${nextCamelot || 'No Key'} · E${nextEnergy})${dbNote}.`
        );
      } finally {
        setSavingTrackEdit(false);
      }
    },
    [commitSequenceChange, editDraft, onStatus, onUpdateTrackMetadata, orderedEntries]
  );

  const openTrackPicker = useCallback(
    (mode: { kind: 'add'; insertAfterIdx: number | null } | { kind: 'replace'; replaceIdx: number }) => {
      setTrackPickerMode(mode);
      setPickerSearch('');
      setPickerPlaylistId('all');
      setPickerSort('fit');
    },
    []
  );

  const pickerCandidates = useMemo(() => {
    if (!trackPickerMode) return [];
    const existingIds = new Set(orderedEntries.map((e) => e.item.track.id));

    let pool = rows;
    if (pickerPlaylistId !== 'all' && lib) {
      const ids = new Set(lib.playlistTracks(pickerPlaylistId));
      pool = rows.filter((t) => ids.has(t.id));
    }

    const q = pickerSearch.trim().toLowerCase();
    const filtered = pool.filter((t) => {
      if (existingIds.has(t.id)) return false;
      if (!q) return true;
      const cam = keyName(t.key).toLowerCase();
      const bpmStr = t.bpmAnalyzed > 0 ? t.bpmAnalyzed.toFixed(1) : '';
      return (
        (t.title || '').toLowerCase().includes(q) ||
        (t.artist || '').toLowerCase().includes(q) ||
        (t.filename || '').toLowerCase().includes(q) ||
        (t.genre || '').toLowerCase().includes(q) ||
        cam.includes(q) ||
        bpmStr.includes(q)
      );
    });

    // Determine neighbor(s) to compute harmonic & BPM fit score
    let prevNeighbor: AnalyzedTrackMixItem | null = null;
    let nextNeighbor: AnalyzedTrackMixItem | null = null;
    if (trackPickerMode.kind === 'replace') {
      prevNeighbor =
        trackPickerMode.replaceIdx > 0
          ? orderedEntries[trackPickerMode.replaceIdx - 1]?.item || null
          : null;
      nextNeighbor =
        trackPickerMode.replaceIdx < orderedEntries.length - 1
          ? orderedEntries[trackPickerMode.replaceIdx + 1]?.item || null
          : null;
    } else {
      const afterIdx =
        trackPickerMode.insertAfterIdx !== null
          ? trackPickerMode.insertAfterIdx
          : orderedEntries.length - 1;
      prevNeighbor = afterIdx >= 0 ? orderedEntries[afterIdx]?.item || null : null;
      nextNeighbor =
        afterIdx + 1 < orderedEntries.length ? orderedEntries[afterIdx + 1]?.item || null : null;
    }

    const scoreAgainstNeighbor = (
      cand: TrackRow,
      ref: AnalyzedTrackMixItem
    ): { score: number; label: string; bpmPct: number | null } => {
      let s = 55;
      let keyLabel = '';
      const rel = camelotRelation(ref.track.key, cand.key);
      if (rel === 'exact') {
        s += 30;
        keyLabel = 'Exact Key';
      } else if (rel === 'harmonic') {
        s += 24;
        keyLabel = 'Harmonic ±1';
      } else if (rel === 'relative') {
        s += 18;
        keyLabel = 'Relative A/B';
      } else if (ref.track.key !== null && cand.key !== null) {
        s -= 14;
        keyLabel = 'Key Jump';
      }
      let bpmPct: number | null = null;
      if (ref.bpm > 0 && cand.bpmAnalyzed > 0) {
        const direct = ((cand.bpmAnalyzed - ref.bpm) / ref.bpm) * 100;
        const half = ((cand.bpmAnalyzed * 0.5 - ref.bpm) / ref.bpm) * 100;
        const dbl = ((cand.bpmAnalyzed * 2 - ref.bpm) / ref.bpm) * 100;
        const best = [direct, half, dbl].sort((a, b) => Math.abs(a) - Math.abs(b))[0];
        bpmPct = Math.round(best * 10) / 10;
        const abs = Math.abs(best);
        if (abs <= 2.5) s += 15;
        else if (abs <= 5) s += 8;
        else if (abs <= 8) s -= 4;
        else s -= 20;
      }
      return {
        score: Math.max(0, Math.min(100, Math.round(s))),
        label: keyLabel,
        bpmPct,
      };
    };

    const scored = filtered.map((track) => {
      let fitScore = 60;
      let fitLabel = '';
      let bpmPct: number | null = null;
      if (prevNeighbor && nextNeighbor) {
        const a = scoreAgainstNeighbor(track, prevNeighbor);
        const b = scoreAgainstNeighbor(track, nextNeighbor);
        fitScore = Math.round((a.score + b.score) / 2);
        fitLabel = a.label && b.label ? `${a.label} / ${b.label}` : a.label || b.label;
        bpmPct = a.bpmPct;
      } else if (prevNeighbor) {
        const a = scoreAgainstNeighbor(track, prevNeighbor);
        fitScore = a.score;
        fitLabel = a.label;
        bpmPct = a.bpmPct;
      } else if (nextNeighbor) {
        const b = scoreAgainstNeighbor(track, nextNeighbor);
        fitScore = b.score;
        fitLabel = b.label;
        bpmPct = b.bpmPct;
      }
      return {
        track,
        camelotKey: keyName(track.key),
        fitScore,
        fitLabel,
        bpmPct,
      };
    });

    scored.sort((a, b) => {
      if (pickerSort === 'bpm') {
        return (a.track.bpmAnalyzed || 999) - (b.track.bpmAnalyzed || 999);
      }
      if (pickerSort === 'title') {
        return (a.track.title || a.track.filename || '').localeCompare(
          b.track.title || b.track.filename || ''
        );
      }
      return b.fitScore - a.fitScore;
    });

    return scored.slice(0, 80);
  }, [lib, orderedEntries, pickerPlaylistId, pickerSearch, pickerSort, rows, trackPickerMode]);

  const handlePickTrackFromLibrary = useCallback(
    async (chosenTrack: TrackRow) => {
      if (!lib || !trackPickerMode) return;
      setPickerBusyId(chosenTrack.id);
      try {
        const res = await analyzeTracksForMixPlaylist(lib, [chosenTrack], cfg, audioSources);
        const analyzed = res.items[0];
        if (!analyzed) {
          onAlert('Track Analysis Failed', 'Could not analyze the selected track.');
          return;
        }
        const nextItems = orderedEntries.map((e) => e.item);
        if (trackPickerMode.kind === 'replace') {
          const idx = trackPickerMode.replaceIdx;
          const oldTrack = nextItems[idx]?.track;
          nextItems[idx] = analyzed;
          if (oldTrack && pinnedOpenerId === oldTrack.id) setPinnedOpenerId(analyzed.track.id);
          if (oldTrack && pinnedCloserId === oldTrack.id) setPinnedCloserId(analyzed.track.id);
          commitSequenceChange(nextItems, {
            nextActiveIdx: Math.max(0, Math.min(nextItems.length - 2, idx)),
            syncAnalyzedPool: true,
          });
          onStatus(
            `Replaced #${String(idx + 1).padStart(2, '0')} with "${analyzed.track.title || analyzed.track.filename}" (${analyzed.bpm.toFixed(1)} BPM · ${analyzed.camelotKey || '-'}).`
          );
        } else {
          const insertAt =
            trackPickerMode.insertAfterIdx !== null
              ? Math.min(nextItems.length, trackPickerMode.insertAfterIdx + 1)
              : nextItems.length;
          nextItems.splice(insertAt, 0, analyzed);
          commitSequenceChange(nextItems, {
            nextActiveIdx: Math.max(0, Math.min(nextItems.length - 2, insertAt - 1)),
            syncAnalyzedPool: true,
          });
          onStatus(
            `Added "${analyzed.track.title || analyzed.track.filename}" at slot #${String(insertAt + 1).padStart(2, '0')} (${analyzed.bpm.toFixed(1)} BPM · ${analyzed.camelotKey || '-'}).`
          );
        }
        setTrackPickerMode(null);
      } catch (err) {
        onAlert(
          'Add / Replace Track Error',
          err instanceof Error ? err.message : 'Failed to load track into Mix Blueprint.'
        );
      } finally {
        setPickerBusyId(null);
      }
    },
    [
      audioSources,
      cfg,
      commitSequenceChange,
      lib,
      onAlert,
      onStatus,
      orderedEntries,
      pinnedCloserId,
      pinnedOpenerId,
      trackPickerMode,
    ]
  );

  const patchOverride = useCallback(
    (transKey: string, patch: Partial<TransitionOverride>) => {
      setOverrides((prev) => {
        const cur = prev[transKey] || {};
        return {
          ...prev,
          [transKey]: {
            ...cur,
            ...patch,
          },
        };
      });
    },
    []
  );

  const nudgeBar = useCallback(
    (transKey: string, field: 'mixOutBarDelta' | 'mixInBarDelta', delta: number) => {
      setOverrides((prev) => {
        const cur = prev[transKey] || {};
        const nextVal = (cur[field] || 0) + delta;
        return {
          ...prev,
          [transKey]: {
            ...cur,
            [field]: nextVal,
          },
        };
      });
    },
    []
  );

  const handleAutoFixTransition = useCallback(
    (tr: TransitionBlueprint) => {
      if (!lib) return;
      const bestPatch = findBestAutoFixOverride(lib, tr, overrides[tr.key]);
      patchOverride(tr.key, bestPatch);
      onStatus(
        `Joint Auto-Fix tuned Transition #${tr.index + 1} → #${tr.index + 2} (${
          TRANSITION_STYLE_META[bestPatch.style || tr.style].shortLabel
        }, ${bestPatch.overlapBars || tr.overlapBars}b) to minimize aligned vocal/bass clash.`
      );
    },
    [lib, onStatus, overrides, patchOverride]
  );

  const handleSuggestBridgeTracks = useCallback(
    (tr: TransitionBlueprint) => {
      if (bridgePanelForKey === tr.key) {
        setBridgePanelForKey(null);
        return;
      }
      const existingIds = new Set(orderedEntries.map((e) => e.item.track.id));
      const cands = findBridgeTrackCandidates(
        tr.from,
        tr.to,
        rows,
        existingIds,
        mixOpts,
        6
      );
      setBridgeCandidates(cands);
      setBridgePanelForKey(tr.key);
      if (cands.length === 0) {
        onStatus(
          `No library bridge tracks improved ${tr.from.camelotKey} → ${tr.to.camelotKey} (${tr.from.bpm.toFixed(0)} → ${tr.to.bpm.toFixed(0)} BPM).`
        );
      } else {
        onStatus(
          `Found ${cands.length} library bridge candidate(s) connecting Mix #${tr.index + 1} → #${tr.index + 2}.`
        );
      }
    },
    [bridgePanelForKey, mixOpts, onStatus, orderedEntries, rows]
  );

  const handleInsertBridgeTrack = useCallback(
    async (tr: TransitionBlueprint, cand: BridgeTrackSuggestion) => {
      if (!lib) return;
      setInsertingBridgeId(cand.track.id);
      try {
        const res = await analyzeTracksForMixPlaylist(
          lib,
          [cand.track],
          cfg,
          audioSources
        );
        const analyzedBridge = res.items[0];
        if (!analyzedBridge) {
          onAlert('Bridge Insert Failed', 'Could not analyze the selected bridge track.');
          return;
        }
        const nextItems = orderedEntries.map((e) => e.item);
        const insertAt = Math.min(nextItems.length, tr.index + 1);
        nextItems.splice(insertAt, 0, analyzedBridge);
        commitSequenceChange(nextItems, {
          nextActiveIdx: tr.index,
          syncAnalyzedPool: true,
        });
        onStatus(
          `Inserted bridge track "${cand.track.title || cand.track.filename}" (${cand.camelotKey}, ${cand.bpm.toFixed(1)} BPM) between #${tr.index + 1} and #${tr.index + 2}.`
        );
      } catch (err) {
        onAlert(
          'Bridge Insert Error',
          err instanceof Error ? err.message : 'Failed to insert bridge track.'
        );
      } finally {
        setInsertingBridgeId(null);
      }
    },
    [audioSources, cfg, lib, mixOpts, onAlert, onStatus, orderedEntries]
  );

  const handleWriteCuesClick = useCallback(async () => {
    if (!lib || !blueprint) return;
    const res = buildMixCueUpdates(lib, blueprint, padMode);
    if (res.updates.size === 0 && res.loopUpdates.size === 0) {
      onAlert(
        'No Free Pad Slots',
        'Every track already uses all 8 hot cue pads. Switch pad mode to "Pads 7 & 8" if you want Mix In / Mix Out placed on Pads 7 & 8.'
      );
      return;
    }
    await onWriteMixCues(
      res.updates,
      {
        tracksUpdated: res.tracksUpdated,
        cuesPlaced: res.cuesPlaced,
        loopsPlaced: res.loopsPlaced,
        skippedFullTracks: res.skippedFullTracks,
        padMode,
      },
      res.loopUpdates
    );
  }, [blueprint, lib, onAlert, onWriteMixCues, padMode]);

  const handleSavePlaylistClick = useCallback(async () => {
    if (!blueprint || blueprint.entries.length === 0 || savingPlaylist) return;
    const cleanTitle =
      saveTitle.trim() ||
      (selectedPlaylist ? `${selectedPlaylist.title} (Mix Blueprint)` : 'Mix Blueprint');
    setSavingPlaylist(true);
    try {
      let updates: Map<number, Uint8Array> | undefined;
      let loopUpdates: Map<number, { loops: Uint8Array; activeOnLoadMask: number }> | undefined;
      let writeCuesAndBeatgrids = false;
      if (includeCuesOnSave && lib) {
        const cueRes = buildMixCueUpdates(lib, blueprint, padMode);
        if (cueRes.updates.size > 0 || cueRes.loopUpdates.size > 0) {
          updates = cueRes.updates;
          loopUpdates = cueRes.loopUpdates;
          writeCuesAndBeatgrids = true;
        }
      }
      await onSaveMixOrderPlaylist({
        title: cleanTitle,
        parentFolderId: selectedPlaylist?.parent ?? null,
        overwritePlaylistId: saveMode === 'overwrite' ? selectedPlaylist?.id ?? null : null,
        saveMode,
        orderedTrackIds: blueprint.entries.map((e) => e.item.track.id),
        updates,
        loopUpdates,
        writeCuesAndBeatgrids,
      });
    } finally {
      setSavingPlaylist(false);
    }
  }, [
    blueprint,
    includeCuesOnSave,
    lib,
    onSaveMixOrderPlaylist,
    padMode,
    saveMode,
    saveTitle,
    savingPlaylist,
    selectedPlaylist,
  ]);

  const handleExportHtmlSheet = useCallback(() => {
    if (!blueprint) return;
    const html = exportPrintableMixSheetHtml(blueprint);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const baseName = sanitizeFileName(
      saveTitle.trim() || selectedPlaylist?.title || 'mix_blueprint',
      'mix_blueprint'
    );
    a.href = url;
    a.download = `${baseName}_mix_sheet.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    onStatus(`Exported printable Mix Sheet (${baseName}_mix_sheet.html).`);
  }, [blueprint, onStatus, saveTitle, selectedPlaylist]);

  const handleExportM3u8 = useCallback(() => {
    if (!blueprint) return;
    const cleanName = saveTitle.trim() || selectedPlaylist?.title || 'Mix Blueprint';
    const content = exportM3u8(
      cleanName,
      blueprint.entries.map((e) => e.item.track)
    );
    const blob = new Blob([content], { type: 'audio/x-mpegurl;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${sanitizeFileName(cleanName, 'mix_blueprint')}.m3u8`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    onStatus(`Exported ${sanitizeFileName(cleanName, 'mix_blueprint')}.m3u8`);
  }, [blueprint, onStatus, saveTitle, selectedPlaylist]);

  const customOverrideCount = Object.keys(overrides).length;
  const activeCurveLabel =
    MIX_CURVE_OPTIONS.find((o) => o.id === curve)?.label || 'Warm → Peak';
  const rulesExpanded = !blueprint || showMixRules;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#f5f7fb] dark:bg-slate-950 text-[#182232] dark:text-slate-100 overflow-hidden">
      {/* Top Planner Header: Clean Single-Row Primary Bar + Collapsible Mix Rules Tray */}
      <div className="bg-white dark:bg-slate-900 border-b border-[#d6deea] dark:border-slate-800 shrink-0">
        <div className="px-4 py-2 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <div className="flex items-center gap-1.5 pr-2 border-r border-[#e2e8f0] dark:border-slate-800">
              <GitMerge className="w-4 h-4 text-[#0e7490] dark:text-cyan-400 shrink-0" />
              <span className="text-[13px] font-bold tracking-tight whitespace-nowrap">
                Mix Blueprint
              </span>
            </div>

            {/* Source Playlist Picker */}
            <div className="flex items-center gap-1.5 min-w-0">
              <label className="text-[11.5px] font-medium text-[#526077] dark:text-slate-400 shrink-0">
                Playlist
              </label>
              <select
                value={selectedPlaylistId ?? ''}
                onChange={(e) =>
                  handleSelectPlaylist(e.target.value ? Number(e.target.value) : null)
                }
                disabled={analyzing || leafPlaylists.length === 0}
                {...infoTip(
                  'Source Engine DJ Playlist',
                  'Pick any synced Engine DJ playlist to calculate an optimal mix order and exact Mix-Out / Mix-In cue points for every transition. Playlists marked with ✓ have already been checked.'
                )}
                className={`h-7 px-2.5 rounded-md border text-[12px] font-medium max-w-[240px] transition-colors ${
                  selectedPlaylistChecked
                    ? 'border-[#10b981] dark:border-emerald-600 bg-[#ecfdf5] dark:bg-emerald-950/40 text-[#065f46] dark:text-emerald-200'
                    : 'border-[#c8d2e1] dark:border-slate-700 bg-white dark:bg-slate-800'
                }`}
              >
                {leafPlaylists.length === 0 ? (
                  <option value="">No playlists loaded</option>
                ) : (
                  leafPlaylists.map((p) => (
                    <option key={p.id} value={p.id}>
                      {checkedPlaylists[String(p.id)] ? `✓ ${p.title}` : p.title}
                    </option>
                  ))
                )}
              </select>
              <span className="px-1.5 py-0.5 rounded bg-[#f1f5f9] dark:bg-slate-800 text-[11px] font-mono-num font-semibold text-[#475569] dark:text-slate-300 whitespace-nowrap">
                {playlistTracks.length} track{playlistTracks.length === 1 ? '' : 's'}
              </span>
              {selectedPlaylistChecked && (
                <span
                  {...infoTip(
                    'Playlist Checked',
                    `Mix Blueprint analyzed ${new Date(selectedPlaylistChecked.checkedAt).toLocaleString()}.`
                  )}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#ecfdf5] dark:bg-emerald-950/50 border border-[#6ee7b7] dark:border-emerald-700 text-[#065f46] dark:text-emerald-300 text-[11px] font-semibold whitespace-nowrap"
                >
                  <CheckCircle2 size={11} />
                  Checked
                </span>
              )}
              {checkedPlaylistCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    clearCheckedPlaylists('mix_blueprint', lib?.dbPath);
                    setCheckedPlaylists({});
                  }}
                  {...infoTip(
                    'Clear Checked Highlights',
                    `${checkedPlaylistCount} playlist(s) marked checked in Mix Blueprint. Click to clear.`
                  )}
                  className="px-1.5 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[10.5px] font-medium text-[#475569] dark:text-slate-300 cursor-pointer whitespace-nowrap"
                >
                  {checkedPlaylistCount} done · Clear
                </button>
              )}
            </div>

            {/* Collapsible Mix Rules Toggle */}
            {blueprint && (
              <button
                type="button"
                onClick={() => setShowMixRules((v) => !v)}
                {...infoTip(
                  'Mix Rules & Pinning Options',
                  'Expand or hide Energy Arc, Harmonic Key Rule, Max BPM jump, Opener/Closer pinning, and Artist Separation controls.'
                )}
                className={`h-7 px-2.5 rounded-md border text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                  rulesExpanded
                    ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200'
                    : 'bg-[#f8fafc] dark:bg-slate-800/80 border-[#cbd5e1] dark:border-slate-700 text-[#475569] dark:text-slate-300 hover:bg-[#eef2f7] dark:hover:bg-slate-700'
                }`}
              >
                <Sliders className="w-3 h-3" />
                <span>
                  {activeCurveLabel} · ±{maxBpmJumpPct}%
                  {pinnedOpenerId || pinnedCloserId ? ' · Pinned' : ''}
                </span>
                {rulesExpanded ? (
                  <ChevronUp className="w-3 h-3 opacity-75" />
                ) : (
                  <ChevronDown className="w-3 h-3 opacity-75" />
                )}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {analyzedItems.length >= 2 && !analyzing && (
              <button
                type="button"
                onClick={handleReoptimizeOrder}
                {...infoTip(
                  'Re-Solve Mix Order',
                  'Instantly re-runs harmonic & energy set ordering using the updated Arc, Key, BPM, or Opener settings without re-scanning audio.'
                )}
                className="h-7 px-2.5 rounded-md border border-[#c8d2e1] dark:border-slate-700 bg-[#f8fafc] hover:bg-[#eef2f7] dark:bg-slate-800 dark:hover:bg-slate-700 text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Re-Order
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleAnalyzeAndBuild()}
              disabled={analyzing || !lib || playlistTracks.length < 2}
              className="h-7 px-3 rounded-md bg-[#0891b2] hover:bg-[#0e7490] disabled:opacity-45 text-white text-[12px] font-semibold inline-flex items-center gap-1.5 shadow-xs cursor-pointer transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {analyzing ? 'Analysing...' : blueprint ? 'Rebuild Blueprint' : 'Analyse & Build Blueprint'}
            </button>
          </div>
        </div>

        {/* Collapsible Mix Rules Tray */}
        {rulesExpanded && (
          <div className="px-4 py-1.5 bg-[#f8fafc] dark:bg-slate-950/60 border-t border-[#e2e8f0] dark:border-slate-800/80 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11.5px]">
            <div className="flex items-center gap-1.5">
              <label className="font-medium text-[#526077] dark:text-slate-400">Arc</label>
              <select
                value={curve}
                onChange={(e) => setCurve(e.target.value as MixCurveStyle)}
                disabled={analyzing}
                className="h-6.5 px-2 rounded border border-[#c8d2e1] dark:border-slate-700 bg-white dark:bg-slate-800 text-[11.5px]"
              >
                {MIX_CURVE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <label className="font-medium text-[#526077] dark:text-slate-400">Keys</label>
              <select
                value={harmonicRule}
                onChange={(e) => setHarmonicRule(e.target.value as HarmonicRuleStyle)}
                disabled={analyzing}
                className="h-6.5 px-2 rounded border border-[#c8d2e1] dark:border-slate-700 bg-white dark:bg-slate-800 text-[11.5px]"
              >
                {HARMONIC_RULE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <label className="font-medium text-[#526077] dark:text-slate-400">Max BPM</label>
              <select
                value={maxBpmJumpPct}
                onChange={(e) => setMaxBpmJumpPct(Number(e.target.value))}
                disabled={analyzing}
                className="h-6.5 px-1.5 rounded border border-[#c8d2e1] dark:border-slate-700 bg-white dark:bg-slate-800 text-[11.5px] font-mono-num"
              >
                <option value={3}>±3%</option>
                <option value={5}>±5%</option>
                <option value={6}>±6%</option>
                <option value={8}>±8%</option>
                <option value={12}>±12%</option>
              </select>
            </div>

            {playlistTracks.length >= 2 && (
              <>
                <div className="flex items-center gap-1.5">
                  <label className="font-medium text-[#526077] dark:text-slate-400">Opener</label>
                  <select
                    value={pinnedOpenerId ?? ''}
                    onChange={(e) => {
                      const v = e.target.value ? Number(e.target.value) : null;
                      setPinnedOpenerId(v);
                      if (v !== null && v === pinnedCloserId) setPinnedCloserId(null);
                    }}
                    disabled={analyzing}
                    className="h-6.5 px-2 rounded border border-[#c8d2e1] dark:border-slate-700 bg-white dark:bg-slate-800 text-[11.5px] max-w-[155px]"
                  >
                    <option value="">Auto Opener</option>
                    {playlistTracks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title || t.filename}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-1.5">
                  <label className="font-medium text-[#526077] dark:text-slate-400">Closer</label>
                  <select
                    value={pinnedCloserId ?? ''}
                    onChange={(e) => {
                      const v = e.target.value ? Number(e.target.value) : null;
                      setPinnedCloserId(v);
                      if (v !== null && v === pinnedOpenerId) setPinnedOpenerId(null);
                    }}
                    disabled={analyzing}
                    className="h-6.5 px-2 rounded border border-[#c8d2e1] dark:border-slate-700 bg-white dark:bg-slate-800 text-[11.5px] max-w-[155px]"
                  >
                    <option value="">Auto Closer</option>
                    {playlistTracks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title || t.filename}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => setAvoidBackToBackArtist((v) => !v)}
                  disabled={analyzing}
                  {...infoTip(
                    'Artist Separation',
                    'Penalizes playing two tracks by the same primary artist back-to-back during set order optimization.'
                  )}
                  className={`h-6.5 px-2 rounded border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap ${
                    avoidBackToBackArtist
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-300'
                      : 'bg-white dark:bg-slate-800 border-[#c8d2e1] dark:border-slate-700 text-[#526077] dark:text-slate-300'
                  }`}
                >
                  <Users className="w-3 h-3" />
                  Split Artists: {avoidBackToBackArtist ? 'ON' : 'OFF'}
                </button>
              </>
            )}
          </div>
        )}

        {analyzing && (
          <div className="px-4 py-2 border-t border-[#e2e8f0] dark:border-slate-800">
            <WorkspaceProgressBar
              label="Building Mix Blueprint"
              done={progress.done}
              total={progress.total}
              detail={progress.detail}
              tone="cyan"
              compact
              onCancel={() => {
                cancelRef.current = true;
              }}
            />
          </div>
        )}
      </div>

      {/* Main Content Area */}
      {!blueprint ? (
        <div className="flex-1 min-h-0 flex items-center justify-center p-6 overflow-y-auto">
          <div className="max-w-2xl w-full bg-white dark:bg-slate-900 border border-[#d6deea] dark:border-slate-800 rounded-xl p-6 shadow-sm space-y-5">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-lg bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0284c7] dark:text-cyan-400 flex items-center justify-center shrink-0">
                <GitMerge className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-[16px] font-bold tracking-tight">
                  Playlist-to-Set Mix Blueprint &amp; Beatmatched Planner
                </h2>
                <p className="text-[12.5px] text-[#526077] dark:text-slate-400 mt-1 leading-relaxed">
                  Select any Engine DJ playlist above and click{' '}
                  <strong>Analyse &amp; Build Blueprint</strong>. Rollin Cue solves the smoothest
                  harmonic &amp; energy sequence, maps phrase-locked <strong>Mix-Out</strong> and{' '}
                  <strong>Mix-In</strong> cues, and previews every transition beatmatched on Dual
                  Decks.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[12px]">
              <div className="p-3.5 rounded-lg bg-[#f8fafc] dark:bg-slate-800/60 border border-[#e2e8f0] dark:border-slate-700/70">
                <div className="font-semibold flex items-center gap-1.5 text-[#0e7490] dark:text-cyan-400 mb-1">
                  <ListMusic className="w-3.5 h-3.5" />
                  1. Optimal Set Order
                </div>
                <p className="text-[#526077] dark:text-slate-400 text-[11.5px] leading-relaxed">
                  Optimises Camelot key flow, BPM pitch jumps (including ½x/2x), energy arc, and
                  artist separation with optional Opener/Closer pinning.
                </p>
              </div>
              <div className="p-3.5 rounded-lg bg-[#f8fafc] dark:bg-slate-800/60 border border-[#e2e8f0] dark:border-slate-700/70">
                <div className="font-semibold flex items-center gap-1.5 text-amber-600 dark:text-amber-400 mb-1">
                  <Sliders className="w-3.5 h-3.5" />
                  2. Exact Mix Points
                </div>
                <p className="text-[#526077] dark:text-slate-400 text-[11.5px] leading-relaxed">
                  Locks Mix-Out &amp; Mix-In to beatgrid phrases, detects vocal/bass clashes, and
                  schedules EQ bass-swaps and smart outro loops.
                </p>
              </div>
              <div className="p-3.5 rounded-lg bg-[#f8fafc] dark:bg-slate-800/60 border border-[#e2e8f0] dark:border-slate-700/70">
                <div className="font-semibold flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 mb-1">
                  <Disc3 className="w-3.5 h-3.5" />
                  3. Beatmatched Preview
                </div>
                <p className="text-[#526077] dark:text-slate-400 text-[11.5px] leading-relaxed">
                  Audition tempo- &amp; phase-locked transitions live on Dual Decks, stamp hot cues
                  &amp; loops to m.db, or export a printable gig sheet.
                </p>
              </div>
            </div>

            {selectedPlaylist && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#e2e8f0] dark:border-slate-800 text-[12px]">
                <span className="text-[#526077] dark:text-slate-400">
                  Ready to analyse: <strong className="text-[#182232] dark:text-slate-100">{selectedPlaylist.title}</strong>{' '}
                  ({playlistTracks.length} tracks)
                </span>
                <button
                  type="button"
                  onClick={() => void handleAnalyzeAndBuild()}
                  disabled={analyzing || playlistTracks.length < 2}
                  className="px-4 py-1.5 rounded-md bg-[#0891b2] hover:bg-[#0e7490] disabled:opacity-45 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-xs transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Build Blueprint Now
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Clean Set KPI & Beatmatched Preview Strip */}
          <div className="px-4 py-1.5 bg-[#eef2f7] dark:bg-slate-900/75 border-b border-[#d6deea] dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11.5px] shrink-0">
            <div className="flex flex-wrap items-center gap-3.5 font-mono-num">
              <span className="inline-flex items-center gap-1">
                <span className="font-sans text-[#64748b] dark:text-slate-400">Tracks</span>
                <strong className="text-[#182232] dark:text-slate-100">{blueprint.entries.length}</strong>
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="font-sans text-[#64748b] dark:text-slate-400">Mix Time</span>
                <strong className="text-[#182232] dark:text-slate-100">
                  {fmtSec(blueprint.effectiveMixDurationSec)}
                </strong>
                <span className="text-[10.5px] text-[#64748b] dark:text-slate-500">
                  / {fmtSec(blueprint.totalDurationSec)}
                </span>
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="font-sans text-[#64748b] dark:text-slate-400">Flow</span>
                <strong className="text-[#0e7490] dark:text-cyan-400">
                  {blueprint.avgScore}/100
                </strong>
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="font-sans text-[#64748b] dark:text-slate-400">Alerts</span>
                <strong
                  className={
                    blueprint.clashCount > 0
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }
                >
                  {blueprint.clashCount}
                </strong>
              </span>
              {blueprint.solverUsed && (
                <span
                  {...infoTip(
                    'Set-Order Solver',
                    blueprint.solverUsed === 'exact_dp'
                      ? 'Guaranteed globally optimal track sequence found via Held-Karp exact dynamic programming.'
                      : blueprint.solverUsed === 'or_opt_2opt'
                        ? 'Optimized via directional Or-Opt block relocation + 2-Opt refinement.'
                        : 'Custom manually adjusted sequence.'
                  )}
                  className="px-1.5 py-0.5 rounded bg-white/85 dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[10px] font-sans font-semibold text-[#475569] dark:text-slate-300"
                >
                  {blueprint.solverUsed === 'exact_dp'
                    ? 'Exact DP'
                    : blueprint.solverUsed === 'or_opt_2opt'
                      ? 'Or-Opt + 2-Opt'
                      : 'Manual Order'}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={blueprint.entries.length < 2}
                onClick={() => handleLoadMixIntoDualDecks(0, true)}
                {...infoTip(
                  'Play Beatmatched Mix from Start',
                  'Opens Dual Decks and immediately starts playing your Mix Blueprint beatmatched from Track #1 → #2 with phase-locked tempo sync, automated EQ/bass-swap, and continuous auto-load.'
                )}
                className="px-2.5 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 shadow-xs cursor-pointer transition-colors"
              >
                <Play className="w-3 h-3 fill-current" />
                Play Beatmatched Mix
              </button>
              <button
                type="button"
                disabled={blueprint.entries.length < 2}
                onClick={() => handleLoadMixIntoDualDecks(activeTransitionIdx, false)}
                {...infoTip(
                  'Stage on Dual Decks (Manual Rehearsal)',
                  'Loads the current transition onto Dual Deck A/B cued to Mix-Out & Mix-In with Auto-Beatmatch armed, paused for manual practice.'
                )}
                className="px-2 py-0.5 rounded-md border border-[#bae6fd] dark:border-cyan-800 bg-white dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 disabled:opacity-45 text-[#0e7490] dark:text-cyan-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Disc3 className="w-3 h-3" />
                Stage Decks
              </button>
              <button
                type="button"
                onClick={() => setAutoLoadNext((v) => !v)}
                {...infoTip(
                  'Auto-Load Next Track',
                  'When previewing your Mix Blueprint, automatically cues and continues into the next track in mix order.'
                )}
                className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold cursor-pointer transition-colors ${
                  autoLoadNext
                    ? 'bg-emerald-100/90 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700'
                    : 'bg-white dark:bg-slate-800 text-[#475569] dark:text-slate-300 border-[#cbd5e1] dark:border-slate-700'
                }`}
              >
                Auto-Next: {autoLoadNext ? 'ON' : 'OFF'}
              </button>
              {autoLoadNext && (
                <button
                  type="button"
                  onClick={() => setAutoJumpAtMixOut((v) => !v)}
                  {...infoTip(
                    'Single-Deck Jump at Mix-Out',
                    'When auditing individual tracks in single-deck mode, jumps to the next track Mix-In right after Mix-Out.'
                  )}
                  className={`px-2 py-0.5 rounded-md border text-[11px] font-medium cursor-pointer transition-colors ${
                    autoJumpAtMixOut
                      ? 'bg-cyan-100 text-cyan-800 border-cyan-300 dark:bg-cyan-950/60 dark:text-cyan-300 dark:border-cyan-700'
                      : 'bg-white dark:bg-slate-800 text-[#64748b] dark:text-slate-400 border-[#cbd5e1] dark:border-slate-700'
                  }`}
                >
                  Jump @ Out: {autoJumpAtMixOut ? 'ON' : 'OFF'}
                </button>
              )}
              {customOverrideCount > 0 && (
                <button
                  type="button"
                  onClick={() => setOverrides({})}
                  className="text-[11px] font-semibold text-[#0e7490] dark:text-cyan-400 hover:underline inline-flex items-center gap-1 ml-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset {customOverrideCount}
                </button>
              )}
            </div>
          </div>

          {/* Interactive Set Energy & Flow Arc */}
          <SetArcSparkline
            blueprint={blueprint}
            activeTransitionIdx={activeTransitionIdx}
            onSelectTransition={(idx) => setActiveTransitionIdx(idx)}
          />

          {/* 2-Pane Split: Left Set Sequence | Right Active Transition Inspector */}
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
            {/* Left Pane: Mix Sequence & Editable Track Cards */}
            <div className="h-[42%] min-h-[140px] max-h-[46%] lg:h-auto lg:min-h-0 lg:max-h-none lg:w-[40%] xl:w-[38%] shrink-0 border-b lg:border-b-0 lg:border-r border-[#d6deea] dark:border-slate-800 flex flex-col overflow-hidden bg-[#f8fafc] dark:bg-slate-950/60">
              {/* Sequence Edit Toolbar */}
              <div className="px-3 py-1.5 border-b border-[#e2e8f0] dark:border-slate-800 bg-white/85 dark:bg-slate-900/80 flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#475569] dark:text-slate-300">
                    Set Tracks
                  </span>
                  <span className="text-[10.5px] text-[#64748b] dark:text-slate-500 hidden sm:inline">
                    · Drag to reorder · Edit BPM/Key/Info
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {orderHistory.length > 0 && (
                    <button
                      type="button"
                      onClick={handleUndoSequence}
                      {...infoTip(
                        'Undo Track Edit',
                        'Reverts the last track reorder, addition, replacement, removal, or metadata edit.'
                      )}
                      className="h-6 px-2 rounded border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 text-[#475569] dark:text-slate-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
                    >
                      <Undo2 className="w-3 h-3" />
                      Undo
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openTrackPicker({ kind: 'add', insertAfterIdx: null })}
                    {...infoTip(
                      'Add Track from Library',
                      'Search your Engine DJ library (sorted by harmonic & BPM compatibility) and add a track into this Mix Blueprint.'
                    )}
                    className="h-6 px-2 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <Plus className="w-3 h-3" />
                    Add Track
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-1.5">
              {blueprint.entries.map((entry, idx) => {
                const trOut = idx < blueprint.transitions.length ? blueprint.transitions[idx] : null;
                const trIn = idx > 0 ? blueprint.transitions[idx - 1] : null;
                const isDeckPlaying =
                  playingTrackId === entry.item.track.id ||
                  dualDeckPos?.trackAId === entry.item.track.id ||
                  dualDeckPos?.trackBId === entry.item.track.id;
                const isInActivePair =
                  idx === activeTransitionIdx || idx === activeTransitionIdx + 1;
                const isEditingThis = editingTrackId === entry.item.track.id && editDraft !== null;
                const isDragOver = dragOverIdx === idx && dragIdx !== null && dragIdx !== idx;
                const isPinnedOpener = pinnedOpenerId === entry.item.track.id;
                const isPinnedCloser = pinnedCloserId === entry.item.track.id;

                return (
                  <React.Fragment key={entry.item.track.id}>
                    {/* Track Card */}
                    <div
                      id={`mix-bp-track-${entry.item.track.id}`}
                      draggable={!isEditingThis}
                      onDragStart={(e) => {
                        if (isEditingThis) return;
                        setDragIdx(idx);
                        e.dataTransfer.effectAllowed = 'move';
                        try {
                          e.dataTransfer.setData('text/plain', String(idx));
                        } catch {
                          // ignore
                        }
                      }}
                      onDragOver={(e) => {
                        if (dragIdx === null || dragIdx === idx) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (dragOverIdx !== idx) setDragOverIdx(idx);
                      }}
                      onDragLeave={() => {
                        if (dragOverIdx === idx) setDragOverIdx(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragIdx !== null) {
                          handleDropTrack(dragIdx, idx);
                        }
                      }}
                      onDragEnd={() => {
                        setDragIdx(null);
                        setDragOverIdx(null);
                      }}
                      onClick={() => {
                        if (isEditingThis) return;
                        if (idx < blueprint.transitions.length) {
                          setActiveTransitionIdx(idx);
                        } else if (idx > 0) {
                          setActiveTransitionIdx(idx - 1);
                        }
                      }}
                      className={`rounded-lg border px-2.5 py-2 bg-white dark:bg-slate-900 transition-all ${
                        isEditingThis ? '' : 'cursor-pointer'
                      } ${
                        dragIdx === idx ? 'opacity-50' : ''
                      } ${
                        isDragOver
                          ? 'border-[#0891b2] dark:border-cyan-400 ring-2 ring-[#0891b2]/40'
                          : isEditingThis
                            ? 'border-[#0891b2] dark:border-cyan-500 ring-1 ring-[#0891b2]/30 shadow-sm'
                            : isDeckPlaying
                              ? 'border-[#0891b2] dark:border-cyan-500 ring-1 ring-[#0891b2]/25 shadow-xs'
                              : isInActivePair
                                ? 'border-[#94a3b8]/70 dark:border-slate-700'
                                : 'border-[#e2e8f0] dark:border-slate-800/90 hover:border-[#cbd5e1] dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-1.5 min-w-0">
                          <span
                            title="Drag to reorder track"
                            className="mt-1 text-[#94a3b8] dark:text-slate-600 hover:text-[#475569] dark:hover:text-slate-400 cursor-grab active:cursor-grabbing shrink-0"
                          >
                            <GripVertical className="w-3.5 h-3.5" />
                          </span>
                          <span
                            className={`w-6 h-6 rounded-md text-[11px] font-mono-num font-bold flex items-center justify-center shrink-0 mt-0.5 ${
                              isInActivePair
                                ? 'bg-[#e0f2fe] dark:bg-cyan-950/70 text-[#0369a1] dark:text-cyan-300'
                                : 'bg-[#eef2f7] dark:bg-slate-800 text-[#475569] dark:text-slate-300'
                            }`}
                          >
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <div className="min-w-0">
                            <div className="text-[12.5px] font-semibold truncate leading-snug flex items-center gap-1">
                              <span className="truncate">
                                {entry.item.track.title || entry.item.track.filename}
                              </span>
                              {(isPinnedOpener || isPinnedCloser) && (
                                <span className="px-1 py-0 rounded bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 text-[9.5px] font-bold uppercase shrink-0">
                                  {isPinnedOpener ? 'Opener' : 'Closer'}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#64748b] dark:text-slate-400 truncate">
                              {entry.item.track.artist || 'Unknown Artist'}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0 font-mono-num text-[10.5px]">
                          <span className="px-1.5 py-0.5 rounded bg-[#e0f2fe] dark:bg-cyan-950/70 text-[#0369a1] dark:text-cyan-300 font-bold">
                            {entry.item.camelotKey || '-'}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[#f1f5f9] dark:bg-slate-800 font-semibold text-[#1e293b] dark:text-slate-200">
                            {entry.item.bpm.toFixed(1)}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[#f1f5f9] dark:bg-slate-800 text-[#64748b] dark:text-slate-400">
                            E{entry.item.energyRating}
                          </span>
                        </div>
                      </div>

                      <div className="mt-1.5 pt-1 border-t border-[#f1f5f9] dark:border-slate-800/70 flex items-center justify-between gap-2 text-[10.5px] font-mono-num">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          {trIn ? (
                            <span className="text-[#0e7490] dark:text-cyan-400">
                              IN {fmtSec(trIn.mixIn.sec)}{' '}
                              <span className="opacity-75">B{trIn.mixIn.bar}</span>
                            </span>
                          ) : (
                            <span className="text-[10px] font-sans font-semibold uppercase tracking-wider text-[#64748b] dark:text-slate-500">
                              Opener
                            </span>
                          )}
                          {trOut ? (
                            <span className="text-amber-700 dark:text-amber-400">
                              OUT {fmtSec(trOut.mixOut.sec)}{' '}
                              <span className="opacity-75">B{trOut.mixOut.bar}</span>
                            </span>
                          ) : (
                            <span className="text-[10px] font-sans font-semibold uppercase tracking-wider text-[#64748b] dark:text-slate-500">
                              Closer
                            </span>
                          )}
                        </div>

                        <div
                          className="flex items-center gap-0.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              onPlayTrack(
                                entry.item.track,
                                trIn ? trIn.mixIn.sec : 0
                              )
                            }
                            title="Preview track solo"
                            className="p-1 rounded hover:bg-[#e2e8f0] dark:hover:bg-slate-800 text-[#475569] dark:text-slate-300 cursor-pointer"
                          >
                            <Play className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditingThis) {
                                setEditingTrackId(null);
                                setEditDraft(null);
                              } else {
                                openTrackEditor(entry.item);
                              }
                            }}
                            title="Edit track Title, Artist, BPM, Key & Energy"
                            className={`p-1 rounded cursor-pointer transition-colors ${
                              isEditingThis
                                ? 'bg-[#0891b2] text-white'
                                : 'hover:bg-[#e2e8f0] dark:hover:bg-slate-800 text-[#475569] dark:text-slate-300'
                            }`}
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openTrackPicker({ kind: 'replace', replaceIdx: idx })}
                            title="Swap / replace track with a compatible library track"
                            className="p-1 rounded hover:bg-[#e2e8f0] dark:hover:bg-slate-800 text-[#475569] dark:text-slate-300 cursor-pointer"
                          >
                            <ArrowLeftRight className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openTrackPicker({ kind: 'add', insertAfterIdx: idx })}
                            title="Insert another track right after this track"
                            className="p-1 rounded hover:bg-[#e2e8f0] dark:hover:bg-slate-800 text-[#475569] dark:text-slate-300 cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMoveTrack(idx, -1)}
                            disabled={idx === 0}
                            title="Move track earlier"
                            className="p-1 rounded hover:bg-[#e2e8f0] dark:hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMoveTrack(idx, 1)}
                            disabled={idx === blueprint.entries.length - 1}
                            title="Move track later"
                            className="p-1 rounded hover:bg-[#e2e8f0] dark:hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveTrack(idx)}
                            disabled={blueprint.entries.length <= 1}
                            title="Remove track from Mix Blueprint"
                            className="p-1 rounded hover:bg-rose-100 dark:hover:bg-rose-950/60 text-[#64748b] hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400 disabled:opacity-30 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {/* Inline Track Metadata & Mix Parameter Editor */}
                      {isEditingThis && editDraft && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="mt-2 pt-2.5 border-t border-[#e2e8f0] dark:border-slate-800 space-y-2 text-[11.5px]"
                        >
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            <label className="space-y-0.5">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#64748b] dark:text-slate-400">
                                Title
                              </span>
                              <input
                                type="text"
                                value={editDraft.title}
                                onChange={(e) =>
                                  setEditDraft((d) => (d ? { ...d, title: e.target.value } : d))
                                }
                                className="w-full h-7 px-2 rounded border border-[#cbd5e1] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-800 text-[12px]"
                              />
                            </label>
                            <label className="space-y-0.5">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#64748b] dark:text-slate-400">
                                Artist
                              </span>
                              <input
                                type="text"
                                value={editDraft.artist}
                                onChange={(e) =>
                                  setEditDraft((d) => (d ? { ...d, artist: e.target.value } : d))
                                }
                                className="w-full h-7 px-2 rounded border border-[#cbd5e1] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-800 text-[12px]"
                              />
                            </label>
                          </div>

                          <div className="grid grid-cols-2 gap-1.5">
                            <div className="space-y-0.5">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#64748b] dark:text-slate-400">
                                BPM
                              </span>
                              <div className="flex items-center gap-1">
                                <input
                                  type="number"
                                  step="0.1"
                                  min="40"
                                  max="260"
                                  value={editDraft.bpm}
                                  onChange={(e) =>
                                    setEditDraft((d) => (d ? { ...d, bpm: e.target.value } : d))
                                  }
                                  className="w-full h-7 px-2 rounded border border-[#cbd5e1] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-800 text-[12px] font-mono-num"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditDraft((d) => {
                                      if (!d) return d;
                                      const v = parseFloat(d.bpm);
                                      if (!Number.isFinite(v) || v < 60) return d;
                                      return { ...d, bpm: String(Math.round((v / 2) * 100) / 100) };
                                    })
                                  }
                                  title="Halve BPM (÷2)"
                                  className="h-7 px-1.5 rounded border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 text-[10.5px] font-mono-num font-semibold cursor-pointer shrink-0"
                                >
                                  ÷2
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditDraft((d) => {
                                      if (!d) return d;
                                      const v = parseFloat(d.bpm);
                                      if (!Number.isFinite(v) || v > 140) return d;
                                      return { ...d, bpm: String(Math.round(v * 2 * 100) / 100) };
                                    })
                                  }
                                  title="Double BPM (×2)"
                                  className="h-7 px-1.5 rounded border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 text-[10.5px] font-mono-num font-semibold cursor-pointer shrink-0"
                                >
                                  ×2
                                </button>
                              </div>
                            </div>

                            <label className="space-y-0.5">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#64748b] dark:text-slate-400">
                                Camelot Key
                              </span>
                              <select
                                value={editDraft.key === null ? '' : String(editDraft.key)}
                                onChange={(e) =>
                                  setEditDraft((d) =>
                                    d
                                      ? {
                                          ...d,
                                          key: e.target.value === '' ? null : Number(e.target.value),
                                        }
                                      : d
                                  )
                                }
                                className="w-full h-7 px-2 rounded border border-[#cbd5e1] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-800 text-[12px] font-mono-num"
                              >
                                <option value="">Unknown Key</option>
                                {KEY_NAMES.map((kn, kIdx) => (
                                  <option key={kn} value={kIdx}>
                                    {kn}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#64748b] dark:text-slate-400">
                                Energy
                              </span>
                              <div className="inline-flex items-center rounded border border-[#cbd5e1] dark:border-slate-700 overflow-hidden bg-[#f8fafc] dark:bg-slate-800">
                                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((lvl) => (
                                  <button
                                    key={lvl}
                                    type="button"
                                    onClick={() =>
                                      setEditDraft((d) => (d ? { ...d, energyRating: lvl } : d))
                                    }
                                    className={`w-5 h-5.5 text-[10px] font-mono-num font-bold cursor-pointer transition-colors ${
                                      editDraft.energyRating === lvl
                                        ? 'bg-[#0891b2] text-white'
                                        : 'hover:bg-[#e2e8f0] dark:hover:bg-slate-700 text-[#475569] dark:text-slate-300'
                                    }`}
                                  >
                                    {lvl}
                                  </button>
                                ))}
                              </div>
                            </div>

                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  const next = isPinnedOpener ? null : entry.item.track.id;
                                  setPinnedOpenerId(next);
                                  if (next !== null && pinnedCloserId === next) setPinnedCloserId(null);
                                }}
                                className={`h-5.5 px-1.5 rounded border text-[10px] font-semibold inline-flex items-center gap-0.5 cursor-pointer ${
                                  isPinnedOpener
                                    ? 'bg-amber-100 border-amber-400 text-amber-900 dark:bg-amber-950/70 dark:border-amber-600 dark:text-amber-300'
                                    : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-700 text-[#64748b] dark:text-slate-400'
                                }`}
                              >
                                <Pin className="w-2.5 h-2.5" />
                                Opener
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const next = isPinnedCloser ? null : entry.item.track.id;
                                  setPinnedCloserId(next);
                                  if (next !== null && pinnedOpenerId === next) setPinnedOpenerId(null);
                                }}
                                className={`h-5.5 px-1.5 rounded border text-[10px] font-semibold inline-flex items-center gap-0.5 cursor-pointer ${
                                  isPinnedCloser
                                    ? 'bg-amber-100 border-amber-400 text-amber-900 dark:bg-amber-950/70 dark:border-amber-600 dark:text-amber-300'
                                    : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-700 text-[#64748b] dark:text-slate-400'
                                }`}
                              >
                                <Pin className="w-2.5 h-2.5" />
                                Closer
                              </button>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#f1f5f9] dark:border-slate-800">
                            <div className="flex items-center gap-2.5">
                              {onUpdateTrackMetadata && (
                                <label className="inline-flex items-center gap-1.5 text-[11px] text-[#475569] dark:text-slate-300 cursor-pointer select-none">
                                  <input
                                    type="checkbox"
                                    checked={editDraft.saveToDb}
                                    onChange={(e) =>
                                      setEditDraft((d) =>
                                        d ? { ...d, saveToDb: e.target.checked } : d
                                      )
                                    }
                                    className="rounded border-[#cbd5e1] text-[#0891b2]"
                                  />
                                  Save to m.db
                                </label>
                              )}
                              {onOpenTrackInCueEditor && (
                                <button
                                  type="button"
                                  onClick={() => onOpenTrackInCueEditor(entry.item.track)}
                                  className="text-[11px] font-semibold text-[#0e7490] dark:text-cyan-400 hover:underline cursor-pointer"
                                >
                                  Edit Hot Cues →
                                </button>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingTrackId(null);
                                  setEditDraft(null);
                                }}
                                disabled={savingTrackEdit}
                                className="h-6.5 px-2 rounded border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 text-[11px] font-semibold cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSaveTrackEdit(entry.item)}
                                disabled={savingTrackEdit}
                                className="h-6.5 px-2.5 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                {savingTrackEdit ? 'Saving...' : 'Apply'}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Transition Connector Strip */}
                    {trOut && (
                      <div
                        className={`w-full px-2.5 py-1 rounded-md border flex items-center justify-between gap-2 text-[11px] transition-all ${
                          activeTransitionIdx === idx
                            ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 border-[#0891b2] dark:border-cyan-500 shadow-xs'
                            : 'bg-white/65 dark:bg-slate-900/45 border-dashed border-[#cbd5e1] dark:border-slate-700/80 hover:border-[#0891b2]/60'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setActiveTransitionIdx(idx)}
                          className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                        >
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-mono-num font-bold shrink-0 ${scoreColorClasses(
                              trOut.audit.score
                            )}`}
                          >
                            {Math.round(trOut.audit.score)}
                          </span>
                          <span className="font-semibold truncate">
                            Mix #{idx + 1}→#{idx + 2} · {TRANSITION_STYLE_META[trOut.style].shortLabel}
                          </span>
                          <span className="text-[10.5px] font-mono-num text-[#64748b] dark:text-slate-400 shrink-0">
                            {trOut.overlapBars}b
                          </span>
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {trOut.bpmPitchPct !== null && (
                            <span className="text-[10px] font-mono-num text-[#475569] dark:text-slate-400">
                              {trOut.bpmPitchPct > 0 ? '+' : ''}
                              {trOut.bpmPitchPct}%
                            </span>
                          )}
                          {trOut.warnings.length > 0 ? (
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                          )}
                          <button
                            type="button"
                            onClick={() => handleLoadMixIntoDualDecks(idx, true)}
                            {...infoTip(
                              `Preview Beatmatched Mix #${idx + 1} → #${idx + 2}`,
                              'Immediately plays this transition beatmatched on Dual Decks A/B.'
                            )}
                            className="p-1 rounded bg-[#0891b2]/15 hover:bg-[#0891b2] text-[#0e7490] dark:text-cyan-300 hover:text-white transition-colors cursor-pointer"
                          >
                            <Play className="w-2.5 h-2.5 fill-current" />
                          </button>
                        </div>
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
              </div>
            </div>

            {/* Right Pane: Active Transition Inspector */}
            <div className="flex-1 min-h-0 min-w-0 overflow-y-auto p-4 space-y-3 bg-white dark:bg-slate-900">
              {activeTransition ? (
                <>
                  {/* Transition Header */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-[#e2e8f0] dark:border-slate-800">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <div className="inline-flex items-center rounded-md border border-[#cbd5e1] dark:border-slate-700 bg-[#f1f5f9] dark:bg-slate-800 overflow-hidden">
                          <button
                            type="button"
                            disabled={activeTransition.index <= 0}
                            onClick={() =>
                              setActiveTransitionIdx((i) => Math.max(0, i - 1))
                            }
                            title="Previous transition"
                            className="px-1.5 py-0.5 hover:bg-[#e2e8f0] dark:hover:bg-slate-700 disabled:opacity-35 cursor-pointer"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                          </button>
                          <span className="text-[11px] font-mono-num font-bold uppercase tracking-wider px-2 py-0.5 text-[#334155] dark:text-slate-200">
                            Mix #{activeTransition.index + 1} → #{activeTransition.index + 2}
                          </span>
                          <button
                            type="button"
                            disabled={
                              activeTransition.index >= blueprint.transitions.length - 1
                            }
                            onClick={() =>
                              setActiveTransitionIdx((i) =>
                                Math.min(blueprint.transitions.length - 1, i + 1)
                              )
                            }
                            title="Next transition"
                            className="px-1.5 py-0.5 hover:bg-[#e2e8f0] dark:hover:bg-slate-700 disabled:opacity-35 cursor-pointer"
                          >
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <span
                          className={`text-[11px] font-mono-num font-bold px-2 py-0.5 rounded border ${scoreColorClasses(
                            activeTransition.audit.score
                          )}`}
                        >
                          {Math.round(activeTransition.audit.score)}/100
                        </span>
                        <span className="text-[11.5px] font-medium text-[#0e7490] dark:text-cyan-400">
                          {activeTransition.from.camelotKey} → {activeTransition.to.camelotKey} ·{' '}
                          {activeTransition.camelotRelation}
                        </span>
                        {activeTransition.bpmPitchPct !== null && (
                          <span className="text-[11px] font-mono-num px-1.5 py-0.5 rounded bg-[#f1f5f9] dark:bg-slate-800 text-[#475569] dark:text-slate-300">
                            Sync B:{' '}
                            <strong>
                              {activeTransition.bpmPitchPct > 0 ? '+' : ''}
                              {activeTransition.bpmPitchPct}%
                            </strong>
                            {activeTransition.bpmMatchMode === 'half_time'
                              ? ' (½x)'
                              : activeTransition.bpmMatchMode === 'double_time'
                                ? ' (2x)'
                                : ''}
                          </span>
                        )}
                      </div>
                      <h3 className="text-[14px] font-bold leading-snug truncate">
                        <span className="text-amber-700 dark:text-amber-400">
                          {activeTransition.from.track.title || activeTransition.from.track.filename}
                        </span>{' '}
                        <span className="text-[#94a3b8] font-normal mx-1">→</span>
                        <span className="text-[#0e7490] dark:text-cyan-400">
                          {activeTransition.to.track.title || activeTransition.to.track.filename}
                        </span>
                      </h3>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleLoadMixIntoDualDecks(activeTransition.index, true)}
                      {...infoTip(
                        'Preview Beatmatched A → B Transition',
                        'Loads both tracks into Dual Decks and immediately starts a tempo- & phase-locked beatmatched preview from 4 bars before Mix-Out with automated EQ / Bass-Swap.'
                      )}
                      className="px-3.5 py-1.5 rounded-md bg-[#0891b2] hover:bg-[#0e7490] text-white text-[12px] font-semibold inline-flex items-center gap-1.5 shadow-sm cursor-pointer shrink-0 transition-colors"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      Preview Beatmatched A → B
                    </button>
                  </div>

                  {/* Overlapping Dual Waveform Visualizer */}
                  <DualOverlapWaveform
                    transition={activeTransition}
                    playingTrackId={playingTrackId}
                    playPosMs={playPosMs}
                    dualDeckPos={dualDeckPos}
                    onSeekA={(sec) => onPlayTrack(activeTransition.from.track, sec)}
                    onSeekB={(sec) => onPlayTrack(activeTransition.to.track, sec)}
                  />

                  {/* Mix-Out & Mix-In Fine-Tuning Cards */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {/* Deck A Mix-Out Card */}
                    <div className="rounded-lg border border-amber-300/75 dark:border-amber-700/60 bg-amber-50/35 dark:bg-amber-950/20 p-3 flex flex-col justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10.5px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                              Deck A · Mix-Out
                            </span>
                            <button
                              type="button"
                              onClick={() => openTrackEditor(activeTransition.from)}
                              title="Edit Deck A track BPM, Key, Energy or Title"
                              className="p-0.5 rounded hover:bg-amber-200/70 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-300 cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openTrackPicker({
                                  kind: 'replace',
                                  replaceIdx: activeTransition.index,
                                })
                              }
                              title="Swap Deck A track"
                              className="p-0.5 rounded hover:bg-amber-200/70 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-300 cursor-pointer"
                            >
                              <ArrowLeftRight className="w-3 h-3" />
                            </button>
                          </div>
                          <span className="text-[13.5px] font-mono-num font-bold text-amber-900 dark:text-amber-200">
                            {fmtSec(activeTransition.mixOut.sec)}{' '}
                            <span className="text-[11px] font-semibold opacity-75">
                              Bar {activeTransition.mixOut.bar}
                            </span>
                          </span>
                        </div>
                        <p className="text-[11.5px] text-[#475569] dark:text-slate-300 leading-snug">
                          {activeTransition.mixOut.reason}
                        </p>
                        {activeTransition.mixOut.existingCueMatch && (
                          <div className="text-[11px] text-amber-800 dark:text-amber-300 inline-flex items-center gap-1">
                            <Tag className="w-3 h-3" />
                            Near cue: <strong>{activeTransition.mixOut.existingCueMatch}</strong>
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-amber-200/70 dark:border-amber-800/40">
                        <div className="inline-flex items-center gap-1">
                          {[-8, -4, 4, 8].map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() => nudgeBar(activeTransition.key, 'mixOutBarDelta', d)}
                              className="px-1.5 py-0.5 rounded border border-amber-300/90 dark:border-amber-700 bg-white dark:bg-slate-900 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-[11px] font-mono-num font-semibold cursor-pointer"
                            >
                              {d > 0 ? `+${d}b` : `${d}b`}
                            </button>
                          ))}
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              const barSec =
                                (60 / Math.max(40, activeTransition.from.bpm || 124)) * 4;
                              onPlayTrack(
                                activeTransition.from.track,
                                Math.max(0, activeTransition.mixOut.sec - barSec * 4)
                              );
                            }}
                            title="Play 4 bars before Mix-Out"
                            className="px-2 py-0.5 rounded border border-amber-400/90 dark:border-amber-700 bg-white dark:bg-slate-900 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-amber-800 dark:text-amber-300 text-[11px] font-semibold cursor-pointer"
                          >
                            -4b
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onPlayTrack(
                                activeTransition.from.track,
                                Math.max(0, activeTransition.mixOut.sec)
                              )
                            }
                            className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Volume2 className="w-3 h-3" />
                            Mix-Out
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Deck B Mix-In Card */}
                    <div className="rounded-lg border border-cyan-300/75 dark:border-cyan-700/60 bg-cyan-50/35 dark:bg-cyan-950/20 p-3 flex flex-col justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10.5px] font-bold uppercase tracking-wider text-cyan-800 dark:text-cyan-300">
                              Deck B · Mix-In
                            </span>
                            <button
                              type="button"
                              onClick={() => openTrackEditor(activeTransition.to)}
                              title="Edit Deck B track BPM, Key, Energy or Title"
                              className="p-0.5 rounded hover:bg-cyan-200/70 dark:hover:bg-cyan-900/50 text-cyan-800 dark:text-cyan-300 cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openTrackPicker({
                                  kind: 'replace',
                                  replaceIdx: activeTransition.index + 1,
                                })
                              }
                              title="Swap Deck B track"
                              className="p-0.5 rounded hover:bg-cyan-200/70 dark:hover:bg-cyan-900/50 text-cyan-800 dark:text-cyan-300 cursor-pointer"
                            >
                              <ArrowLeftRight className="w-3 h-3" />
                            </button>
                          </div>
                          <span className="text-[13.5px] font-mono-num font-bold text-cyan-900 dark:text-cyan-200">
                            {fmtSec(activeTransition.mixIn.sec)}{' '}
                            <span className="text-[11px] font-semibold opacity-75">
                              Bar {activeTransition.mixIn.bar}
                            </span>
                          </span>
                        </div>
                        <p className="text-[11.5px] text-[#475569] dark:text-slate-300 leading-snug">
                          {activeTransition.mixIn.reason}
                        </p>
                        {activeTransition.mixIn.existingCueMatch && (
                          <div className="text-[11px] text-cyan-800 dark:text-cyan-300 inline-flex items-center gap-1">
                            <Tag className="w-3 h-3" />
                            Near cue: <strong>{activeTransition.mixIn.existingCueMatch}</strong>
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-cyan-200/70 dark:border-cyan-800/40">
                        <div className="inline-flex items-center gap-1">
                          {[-8, -4, 4, 8].map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() => nudgeBar(activeTransition.key, 'mixInBarDelta', d)}
                              className="px-1.5 py-0.5 rounded border border-cyan-300/90 dark:border-cyan-700 bg-white dark:bg-slate-900 hover:bg-cyan-100 dark:hover:bg-cyan-900/40 text-[11px] font-mono-num font-semibold cursor-pointer"
                            >
                              {d > 0 ? `+${d}b` : `${d}b`}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            onPlayTrack(
                              activeTransition.to.track,
                              Math.max(0, activeTransition.mixIn.sec)
                            )
                          }
                          className="px-2 py-0.5 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Volume2 className="w-3 h-3" />
                          Mix-In
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Overlap Length, Style & Clash Radar */}
                  <div className="rounded-lg border border-[#d6deea] dark:border-slate-800 bg-[#f8fafc] dark:bg-slate-950/60 p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-[#526077] dark:text-slate-400">
                            Overlap
                          </span>
                          <div className="inline-flex rounded-md border border-[#cbd5e1] dark:border-slate-700 overflow-hidden bg-white dark:bg-slate-900">
                            {([4, 8, 16, 32] as OverlapBars[]).map((bars) => (
                              <button
                                key={bars}
                                type="button"
                                onClick={() =>
                                  patchOverride(activeTransition.key, { overlapBars: bars })
                                }
                                className={`px-2 py-0.5 text-[11px] font-mono-num font-semibold border-r last:border-r-0 border-[#cbd5e1] dark:border-slate-700 cursor-pointer transition-colors ${
                                  activeTransition.overlapBars === bars
                                    ? 'bg-[#0891b2] text-white'
                                    : 'hover:bg-[#eef2f7] dark:hover:bg-slate-800 text-[#334155] dark:text-slate-300'
                                }`}
                              >
                                {bars}b
                              </button>
                            ))}
                          </div>
                          <span className="text-[11px] font-mono-num text-[#64748b] dark:text-slate-400">
                            {Math.round(activeTransition.overlapSec)}s
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-[#526077] dark:text-slate-400">
                            Style
                          </span>
                          <select
                            value={activeTransition.style}
                            onChange={(e) =>
                              patchOverride(activeTransition.key, {
                                style: e.target.value as TransitionStyle,
                              })
                            }
                            className="h-6.5 px-2 rounded-md border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-900 text-[11.5px] font-medium"
                          >
                            {(Object.keys(TRANSITION_STYLE_META) as TransitionStyle[]).map((st) => (
                              <option key={st} value={st}>
                                {TRANSITION_STYLE_META[st].label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                        <span
                          className={`px-2 py-0.5 rounded border font-semibold ${clashBadgeClasses(
                            activeTransition.vocalClashRisk
                          )}`}
                        >
                          Vocal: {activeTransition.vocalClashRisk.toUpperCase()}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded border font-semibold ${clashBadgeClasses(
                            activeTransition.bassClashRisk
                          )}`}
                        >
                          Bass: {activeTransition.bassClashRisk.toUpperCase()}
                        </span>
                        {activeTransition.keyShiftSuggestion && (
                          <span
                            {...infoTip(
                              'Harmonic Key-Shift Rescue',
                              activeTransition.keyShiftSuggestion.naturalPitchTip
                                ? `${activeTransition.keyShiftSuggestion.label} — ${activeTransition.keyShiftSuggestion.naturalPitchTip}`
                                : `${activeTransition.keyShiftSuggestion.label} turns a key clash into a smooth harmonic lock on your Engine DJ / Prime deck.`
                            )}
                            className="px-2 py-0.5 rounded border bg-violet-100 text-violet-800 border-violet-300 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-700 font-semibold inline-flex items-center gap-1"
                          >
                            <Music2 className="w-3 h-3" />
                            {activeTransition.keyShiftSuggestion.label}
                          </span>
                        )}
                        {activeTransition.recommendedLoop && (
                          <span
                            {...infoTip(
                              'Short-Outro Smart Saved Loop',
                              `${activeTransition.recommendedLoop.reason} Written automatically to Engine DJ saved loops when you stamp cues.`
                            )}
                            className="px-2 py-0.5 rounded border bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700 font-semibold inline-flex items-center gap-1"
                          >
                            <Repeat className="w-3 h-3" />
                            Loop {activeTransition.recommendedLoop.bars}b @ B
                            {activeTransition.recommendedLoop.startBar}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* DJ Coaching Cue Note */}
                    <div className="rounded-md bg-white dark:bg-slate-900 border border-[#e2e8f0] dark:border-slate-800 border-l-2 border-l-[#0891b2] px-3 py-2 text-[12px] leading-relaxed">
                      <span className="font-bold text-[#0e7490] dark:text-cyan-400 mr-1.5">
                        Mix Cue:
                      </span>
                      {activeTransition.coachingTip}
                    </div>

                    {(activeTransition.warnings.length > 0 || activeTransition.audit.score < 74) && (
                      <div className="space-y-1.5 pt-0.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[10.5px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                            {activeTransition.warnings.length > 0
                              ? `Transition Alerts (${activeTransition.warnings.length})`
                              : 'Transition Rescue Tools'}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleSuggestBridgeTracks(activeTransition)}
                              {...infoTip(
                                'Find Bridge Track in Library',
                                'Scans your entire loaded Engine DJ library for a single track that smoothly bridges Track A and Track B harmonically and tempo-wise.'
                              )}
                              className="px-2 py-0.5 rounded border border-cyan-500/70 bg-cyan-50 hover:bg-cyan-100 dark:bg-cyan-950/50 dark:hover:bg-cyan-900/60 text-cyan-800 dark:text-cyan-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <GitMerge className="w-3 h-3" />
                              {bridgePanelForKey === activeTransition.key
                                ? 'Hide Bridges'
                                : 'Suggest Bridge Track'}
                            </button>
                            {activeTransition.warnings.length > 0 && (
                              <button
                                type="button"
                                onClick={() => handleAutoFixTransition(activeTransition)}
                                {...infoTip(
                                  'Joint Auto-Fix Clash',
                                  'Searches across overlap lengths (4/8/16b), bar nudges, and transition styles to pick the lowest vocal/bass clash setup.'
                                )}
                                className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Wand2 className="w-3 h-3" />
                                Auto-Fix Clash
                              </button>
                            )}
                          </div>
                        </div>

                        {activeTransition.warnings.map((w, i) => (
                          <div
                            key={i}
                            className="flex items-start gap-1.5 text-[11.5px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 rounded px-2.5 py-1"
                          >
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span>{w}</span>
                          </div>
                        ))}

                        {/* Inline Bridge Track Candidates Drawer */}
                        {bridgePanelForKey === activeTransition.key && (
                          <div className="rounded-md border border-cyan-300/80 dark:border-cyan-800 bg-white dark:bg-slate-900 p-2.5 space-y-1.5">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="font-bold text-[#0e7490] dark:text-cyan-300">
                                Library Bridge Candidates ({activeTransition.from.camelotKey} → [Bridge] →{' '}
                                {activeTransition.to.camelotKey})
                              </span>
                              <span className="text-[#64748b] dark:text-slate-400">
                                Direct: {Math.round(activeTransition.audit.score)}/100
                              </span>
                            </div>
                            {bridgeCandidates.length === 0 ? (
                              <div className="text-[11.5px] text-[#64748b] dark:text-slate-400 py-1">
                                No tracks in your loaded library significantly bridge this gap. Try
                                switching style to Echo-Out or applying a ±1 Key Shift.
                              </div>
                            ) : (
                              <div className="space-y-1">
                                {bridgeCandidates.map((cand) => (
                                  <div
                                    key={cand.track.id}
                                    className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5 rounded bg-[#f8fafc] dark:bg-slate-800/70 border border-[#e2e8f0] dark:border-slate-700 text-[11.5px]"
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="font-semibold truncate">
                                        {cand.track.title || cand.track.filename}{' '}
                                        <span className="font-normal text-[#64748b] dark:text-slate-400">
                                          — {cand.track.artist || 'Unknown'}
                                        </span>
                                      </div>
                                      <div className="text-[10.5px] font-mono-num text-[#475569] dark:text-slate-300">
                                        {cand.keyPath} · {cand.bpm.toFixed(1)} BPM · Flow{' '}
                                        <strong className="text-emerald-700 dark:text-emerald-400">
                                          {cand.combinedScore}/100
                                        </strong>{' '}
                                        ({cand.improvementPts >= 0 ? '+' : ''}
                                        {cand.improvementPts}) · {cand.summary}
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => onPlayTrack(cand.track, 0)}
                                        title="Preview bridge track"
                                        className="p-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-[#e2e8f0] dark:hover:bg-slate-700 cursor-pointer"
                                      >
                                        <Play className="w-3 h-3" />
                                      </button>
                                      <button
                                        type="button"
                                        disabled={insertingBridgeId !== null}
                                        onClick={() =>
                                          void handleInsertBridgeTrack(activeTransition, cand)
                                        }
                                        className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                      >
                                        <Plus className="w-3 h-3" />
                                        {insertingBridgeId === cand.track.id
                                          ? 'Inserting...'
                                          : 'Insert Bridge'}
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="text-[12.5px] text-[#64748b] dark:text-slate-400 p-6 flex flex-col items-start gap-2.5">
                  <p>
                    {blueprint.entries.length < 2
                      ? 'Add at least one more track to create and inspect transitions between tracks.'
                      : 'Select any transition connector on the left to inspect its Mix-Out and Mix-In points.'}
                  </p>
                  {blueprint.entries.length < 2 && (
                    <button
                      type="button"
                      onClick={() => openTrackPicker({ kind: 'add', insertAfterIdx: null })}
                      className="px-3 py-1.5 rounded-md bg-[#0891b2] hover:bg-[#0e7490] text-white text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Track from Library
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Dedicated Bottom Save & Export Action Bar */}
          <div className="px-4 py-2 bg-white dark:bg-slate-900 border-t border-[#d6deea] dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-[11.5px] font-semibold text-[#475569] dark:text-slate-400">
                Save Name
              </label>
              <input
                type="text"
                value={saveTitle}
                onChange={(e) => setSaveTitle(e.target.value)}
                placeholder="Mix Blueprint playlist name"
                className="h-7 px-2.5 rounded-md border border-[#c8d2e1] dark:border-slate-700 bg-white dark:bg-slate-800 text-[12px] w-[220px]"
              />
              <select
                value={saveMode}
                onChange={(e) => setSaveMode(e.target.value as 'create' | 'overwrite')}
                className="h-7 px-2 rounded-md border border-[#c8d2e1] dark:border-slate-700 bg-white dark:bg-slate-800 text-[11.5px]"
              >
                <option value="create">Save as New Playlist</option>
                {selectedPlaylist && (
                  <option value="overwrite">Reorder "{selectedPlaylist.title}"</option>
                )}
              </select>
              <select
                value={padMode}
                onChange={(e) => setPadMode(e.target.value as MixCuePadMode)}
                {...infoTip(
                  'Hot Cue Pad Placement',
                  'Free Slots preserves all existing hot cues and places Mix In / Mix Out on empty pads. Pads 7 & 8 always stamps Mix In on Pad 7 and Mix Out on Pad 8.'
                )}
                className="h-7 px-2 rounded-md border border-[#c8d2e1] dark:border-slate-700 bg-white dark:bg-slate-800 text-[11.5px]"
              >
                <option value="free_slots">Cues → Free Pads (safe)</option>
                <option value="pads_7_8">Cues → Pads 7 &amp; 8</option>
              </select>
              <label
                className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[#475569] dark:text-slate-300 cursor-pointer select-none pl-1"
                {...infoTip(
                  'Write Cues & Outro Loops on Save',
                  'When enabled, Save Mix Blueprint writes the ordered playlist AND stamps Mix-In/Mix-Out cues and Smart Outro Loops into Engine DJ m.db in one step.'
                )}
              >
                <input
                  type="checkbox"
                  checked={includeCuesOnSave}
                  onChange={(e) => setIncludeCuesOnSave(e.target.checked)}
                  className="rounded border-[#c8d2e1] dark:border-slate-700 accent-emerald-600 cursor-pointer"
                />
                + Cues &amp; Loops
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleWriteCuesClick()}
                {...infoTip(
                  'Write Mix Cues & Outro Loops to m.db',
                  'Stamps cyan Mix-In and amber Mix-Out hot cues plus emerald Smart Outro Loops (for short outros) into your Engine DJ database.'
                )}
                className="h-7 px-2.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Tag className="w-3.5 h-3.5" />
                Write Cues Only
              </button>
              <button
                type="button"
                disabled={savingPlaylist}
                onClick={() => void handleSavePlaylistClick()}
                className="h-7 px-3 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Save className="w-3.5 h-3.5" />
                {savingPlaylist ? 'Saving...' : 'Save Mix Blueprint'}
              </button>
              <div className="h-4 w-px bg-[#e2e8f0] dark:bg-slate-800 mx-0.5 hidden sm:block" />
              <button
                type="button"
                onClick={handleExportHtmlSheet}
                className="h-7 px-2.5 rounded-md border border-[#c8d2e1] dark:border-slate-700 bg-[#f8fafc] hover:bg-[#eef2f7] dark:bg-slate-800 dark:hover:bg-slate-700 text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <FileText className="w-3.5 h-3.5" />
                Mix Sheet
              </button>
              <button
                type="button"
                onClick={handleExportM3u8}
                className="h-7 px-2.5 rounded-md border border-[#c8d2e1] dark:border-slate-700 bg-[#f8fafc] hover:bg-[#eef2f7] dark:bg-slate-800 dark:hover:bg-slate-700 text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                .m3u8
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Smart Library Track Picker Modal (Add / Insert / Replace Track) */}
      {trackPickerMode && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => {
            if (pickerBusyId === null) setTrackPickerMode(null);
          }}
        >
          <div
            className="w-full max-w-2xl max-h-[82vh] flex flex-col rounded-xl border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-[14px] font-bold tracking-tight flex items-center gap-2">
                  {trackPickerMode.kind === 'replace' ? (
                    <>
                      <ArrowLeftRight className="w-4 h-4 text-[#0891b2] dark:text-cyan-400" />
                      Replace Track #{String(trackPickerMode.replaceIdx + 1).padStart(2, '0')}
                    </>
                  ) : (
                    <>
                      <Plus className="w-4 h-4 text-[#0891b2] dark:text-cyan-400" />
                      {trackPickerMode.insertAfterIdx !== null
                        ? `Insert Track After #${String(trackPickerMode.insertAfterIdx + 1).padStart(2, '0')}`
                        : 'Add Track to Mix Blueprint'}
                    </>
                  )}
                </h3>
                <p className="text-[11.5px] text-[#64748b] dark:text-slate-400 truncate mt-0.5">
                  {trackPickerMode.kind === 'replace'
                    ? `Swapping "${
                        orderedEntries[trackPickerMode.replaceIdx]?.item.track.title ||
                        orderedEntries[trackPickerMode.replaceIdx]?.item.track.filename ||
                        ''
                      }" — sorted by harmonic & BPM fit with neighbors`
                    : 'Sorted by harmonic & BPM compatibility with the adjacent track'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTrackPickerMode(null)}
                disabled={pickerBusyId !== null}
                className="p-1.5 rounded-md hover:bg-[#f1f5f9] dark:hover:bg-slate-800 text-[#64748b] dark:text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Search & Filter Bar */}
            <div className="px-4 py-2.5 bg-[#f8fafc] dark:bg-slate-950/60 border-b border-[#e2e8f0] dark:border-slate-800 flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-3.5 h-3.5 text-[#94a3b8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  autoFocus
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                  placeholder="Search title, artist, Camelot key (e.g. 8A), BPM, genre..."
                  className="w-full h-8 pl-8 pr-3 rounded-md border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-900 text-[12px]"
                />
              </div>

              <select
                value={pickerPlaylistId === 'all' ? 'all' : String(pickerPlaylistId)}
                onChange={(e) =>
                  setPickerPlaylistId(e.target.value === 'all' ? 'all' : Number(e.target.value))
                }
                className="h-8 px-2 rounded-md border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-900 text-[11.5px] max-w-[175px]"
              >
                <option value="all">All Library ({rows.length})</option>
                {leafPlaylists.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} ({p.count})
                  </option>
                ))}
              </select>

              <select
                value={pickerSort}
                onChange={(e) => setPickerSort(e.target.value as 'fit' | 'bpm' | 'title')}
                className="h-8 px-2 rounded-md border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-900 text-[11.5px]"
              >
                <option value="fit">Sort: Best Mix Fit</option>
                <option value="bpm">Sort: BPM</option>
                <option value="title">Sort: Title A–Z</option>
              </select>
            </div>

            {/* Candidate List */}
            <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[#f1f5f9] dark:divide-slate-800/80">
              {pickerCandidates.length === 0 ? (
                <div className="p-8 text-center text-[12.5px] text-[#64748b] dark:text-slate-400">
                  No matching tracks found outside the current Mix Blueprint.
                </div>
              ) : (
                pickerCandidates.map((cand) => {
                  const isBusy = pickerBusyId === cand.track.id;
                  return (
                    <div
                      key={cand.track.id}
                      className="px-4 py-2 flex items-center justify-between gap-3 hover:bg-[#f8fafc] dark:hover:bg-slate-800/50 transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[12.5px] font-semibold truncate">
                          {cand.track.title || cand.track.filename}
                        </div>
                        <div className="text-[11px] text-[#64748b] dark:text-slate-400 truncate flex items-center gap-2">
                          <span className="truncate">{cand.track.artist || 'Unknown Artist'}</span>
                          {cand.track.length > 0 && (
                            <span className="font-mono-num opacity-75 shrink-0">
                              {fmtSec(cand.track.length)}
                            </span>
                          )}
                          {cand.fitLabel && (
                            <span className="text-[#0e7490] dark:text-cyan-400 font-medium shrink-0">
                              · {cand.fitLabel}
                              {cand.bpmPct !== null
                                ? ` (${cand.bpmPct > 0 ? '+' : ''}${cand.bpmPct}%)`
                                : ''}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 font-mono-num text-[11px]">
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${scoreColorClasses(
                            cand.fitScore
                          )}`}
                        >
                          Fit {cand.fitScore}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-[#e0f2fe] dark:bg-cyan-950/70 text-[#0369a1] dark:text-cyan-300 font-bold min-w-[30px] text-center">
                          {cand.camelotKey || '-'}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-[#f1f5f9] dark:bg-slate-800 font-semibold min-w-[46px] text-center">
                          {cand.track.bpmAnalyzed > 0 ? cand.track.bpmAnalyzed.toFixed(1) : '--'}
                        </span>
                        <button
                          type="button"
                          onClick={() => onPlayTrack(cand.track, 0)}
                          title="Preview track"
                          className="p-1.5 rounded border border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 cursor-pointer"
                        >
                          <Play className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={pickerBusyId !== null}
                          onClick={() => void handlePickTrackFromLibrary(cand.track)}
                          className="h-7 px-2.5 rounded-md bg-[#0891b2] hover:bg-[#0e7490] disabled:opacity-50 text-white font-sans text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
                        >
                          {isBusy
                            ? 'Adding...'
                            : trackPickerMode.kind === 'replace'
                              ? 'Swap In'
                              : 'Add'}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
