import React, { useEffect, useMemo, useState } from 'react';
import { EngineLibrary, TrackRow } from '../core/engineLib';
import {
  AudioQualityReport,
  AudioQualityTier,
  auditAudioQuality,
} from '../core/audioQualityAudit';
import {
  GigHistoryReport,
  analyzeGigHistory,
  formatSetlistRecapCsv,
  formatSetlistRecapText,
} from '../core/gigHistory';
import {
  BridgeTrackSuggestion,
  FlowOrderStyle,
  analyzeSetlistFlow,
  autoOrderSetlistFlow,
  buildFlowM3U8,
  suggestBridgeTracks,
} from '../core/setlistFlow';
import { fmtTime } from '../core/planRunner';
import { infoTip } from './InfoTooltip';

function triggerDownloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================================
// 1. Setlist Energy & Harmonic Flow Planner Modal
// ============================================================================

export interface SetlistFlowModalProps {
  open: boolean;
  onClose: () => void;
  lib: EngineLibrary | null;
  sourceLabel: string;
  initialTracks: TrackRow[];
  allLibraryTracks: TrackRow[];
  activePlaylistId: number | null;
  onApplyPlaylistOrder: (orderedTrackIds: number[], createNewName?: string) => void;
}

export const SetlistFlowModal: React.FC<SetlistFlowModalProps> = ({
  open,
  onClose,
  lib,
  sourceLabel,
  initialTracks,
  allLibraryTracks,
  activePlaylistId,
  onApplyPlaylistOrder,
}) => {
  const [workingTracks, setWorkingTracks] = useState<TrackRow[]>(initialTracks);
  const [flowStyle, setFlowStyle] = useState<FlowOrderStyle>('warm_peak_cool');
  const [selectedTransitionIdx, setSelectedTransitionIdx] = useState<number | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>('');

  useEffect(() => {
    if (open) {
      setWorkingTracks(initialTracks);
      setSelectedTransitionIdx(null);
      setStatusMsg('');
    }
  }, [open, initialTracks]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const report = useMemo(
    () => (open ? analyzeSetlistFlow(lib, workingTracks) : null),
    [open, lib, workingTracks]
  );

  const bridgeSuggestions: BridgeTrackSuggestion[] = useMemo(() => {
    if (!open || !report || selectedTransitionIdx === null) return [];
    const tr = report.transitions[selectedTransitionIdx];
    if (!tr) return [];
    const nodeA = report.nodes[tr.fromIdx];
    const nodeB = report.nodes[tr.toIdx];
    if (!nodeA || !nodeB) return [];
    const exclude = new Set(workingTracks.map((t) => t.id));
    return suggestBridgeTracks(lib, allLibraryTracks, nodeA.track, nodeB.track, exclude, 6);
  }, [open, report, selectedTransitionIdx, workingTracks, lib, allLibraryTracks]);

  if (!open || !report) return null;

  const handleAutoOrder = () => {
    if (workingTracks.length < 3) return;
    const next = autoOrderSetlistFlow(lib, workingTracks, flowStyle);
    setWorkingTracks(next);
    setSelectedTransitionIdx(null);
    const styleName =
      flowStyle === 'warm_peak_cool'
        ? 'Warm-Up → Peak → Cool-Down'
        : flowStyle === 'ramp_up'
          ? 'Ramp-Up'
          : 'Harmonic Chain';
    setStatusMsg(`Auto-ordered ${next.length} tracks using ${styleName}.`);
  };

  const handleInsertBridge = (afterIdx: number, bridgeTrack: TrackRow) => {
    const next = [
      ...workingTracks.slice(0, afterIdx + 1),
      bridgeTrack,
      ...workingTracks.slice(afterIdx + 1),
    ];
    setWorkingTracks(next);
    setSelectedTransitionIdx(null);
    setStatusMsg(
      `Inserted bridge "${bridgeTrack.title || bridgeTrack.filename}" between #${afterIdx + 1} and #${afterIdx + 2}.`
    );
  };

  const handleRemoveTrack = (idx: number) => {
    const next = workingTracks.filter((_, i) => i !== idx);
    setWorkingTracks(next);
    setSelectedTransitionIdx(null);
  };

  const handleMoveTrack = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= workingTracks.length) return;
    const next = [...workingTracks];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    setWorkingTracks(next);
    setSelectedTransitionIdx(null);
  };

  // SVG chart coordinates
  const svgW = 860;
  const svgH = 190;
  const padL = 38;
  const padR = 26;
  const padT = 22;
  const padB = 34;
  const innerW = svgW - padL - padR;
  const innerH = svgH - padT - padB;
  const n = report.nodes.length;

  const xFor = (i: number) =>
    n <= 1 ? padL + innerW / 2 : padL + (i / (n - 1)) * innerW;

  const yForEnergy = (e: number) =>
    padT + innerH - ((Math.max(1, Math.min(10, e)) - 1) / 9) * innerH;

  const bpmMin = Math.max(60, Math.floor((report.minBpm || 100) - 8));
  const bpmMax = Math.max(bpmMin + 16, Math.ceil((report.maxBpm || 140) + 8));
  const yForBpm = (bpm: number) => {
    const clamped = Math.max(bpmMin, Math.min(bpmMax, bpm || (bpmMin + bpmMax) / 2));
    return padT + innerH - ((clamped - bpmMin) / (bpmMax - bpmMin)) * innerH;
  };

  const energyPath = report.nodes
    .map((nd, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yForEnergy(nd.energy).toFixed(1)}`)
    .join(' ');
  const bpmPath = report.nodes
    .map((nd, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yForBpm(nd.bpm).toFixed(1)}`)
    .join(' ');

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden bg-white dark:bg-[#111827] border border-[#cbd5e1] dark:border-slate-700 rounded-md shadow-2xl text-[#0f172a] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold">
              Setlist Energy &amp; Harmonic Flow Planner
            </h2>
            <p className="text-[11px] text-[#475569] dark:text-slate-400">
              Source: <span className="font-semibold">{sourceLabel}</span> · {workingTracks.length} tracks ·{' '}
              {fmtTime(report.totalDurationSec * 1000)} total
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 text-[12px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700"
          >
            Close
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {/* KPI strip + Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-[#f8fafc] dark:bg-slate-900/70 border border-[#e2e8f0] dark:border-slate-700/80 rounded p-3">
            <div className="flex flex-wrap items-center gap-4 text-[12px]">
              <div>
                <div className="text-[10px] uppercase tracking-wide text-[#64748b] dark:text-slate-400">
                  Flow Score
                </div>
                <div
                  className={`text-[18px] font-bold ${
                    report.overallScore >= 80
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : report.overallScore >= 60
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {report.overallScore}/100
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wide text-[#64748b] dark:text-slate-400">
                  Transitions
                </div>
                <div className="font-semibold flex items-center gap-2">
                  <span className="text-emerald-600 dark:text-emerald-400">
                    {report.smoothCount} smooth
                  </span>
                  <span className="text-amber-600 dark:text-amber-400">
                    {report.cautionCount} caution
                  </span>
                  <span className="text-rose-600 dark:text-rose-400">
                    {report.clashCount} clash
                  </span>
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wide text-[#64748b] dark:text-slate-400">
                  BPM Range
                </div>
                <div className="font-semibold">
                  {report.minBpm > 0
                    ? `${report.minBpm.toFixed(1)} – ${report.maxBpm.toFixed(1)} (avg ${report.avgBpm.toFixed(1)})`
                    : '—'}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wide text-[#64748b] dark:text-slate-400">
                  Avg Energy
                </div>
                <div className="font-semibold">
                  {report.avgEnergy.toFixed(1)} / 10
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={flowStyle}
                onChange={(e) => setFlowStyle(e.target.value as FlowOrderStyle)}
                className="px-2 py-1.5 text-[12px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800"
                {...infoTip(
                  'Auto-Flow Curve',
                  'Choose how Auto-Flow shapes your set: Warm-Up → Peak → Cool-Down, steady Ramp-Up, or tightest Camelot Harmonic Chain.'
                )}
              >
                <option value="warm_peak_cool">Warm-Up → Peak → Cool-Down</option>
                <option value="ramp_up">Steady Ramp-Up</option>
                <option value="harmonic_chain">Harmonic Chain (Camelot)</option>
              </select>
              <button
                type="button"
                onClick={handleAutoOrder}
                disabled={workingTracks.length < 3}
                className="px-3 py-1.5 text-[12px] font-semibold rounded bg-[#0284c7] text-white hover:bg-[#0369a1] disabled:opacity-40"
                {...infoTip(
                  'Auto-Flow Order',
                  'Reorders the current tracklist to eliminate key clashes and steep BPM jumps while following your chosen energy curve.'
                )}
              >
                Auto-Flow Order
              </button>
              <button
                type="button"
                onClick={() => {
                  setWorkingTracks(initialTracks);
                  setSelectedTransitionIdx(null);
                  setStatusMsg('Restored original track order.');
                }}
                className="px-2.5 py-1.5 text-[12px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700"
              >
                Reset
              </button>
            </div>
          </div>

          {statusMsg && (
            <div className="px-3 py-2 text-[12px] rounded bg-sky-50 dark:bg-sky-950/50 border border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-200">
              {statusMsg}
            </div>
          )}

          {/* SVG Energy & BPM Arc */}
          {report.nodes.length >= 2 ? (
            <div className="border border-[#e2e8f0] dark:border-slate-700 rounded bg-[#0b1220] p-3">
              <div className="flex items-center justify-between text-[11px] text-slate-300 mb-1.5">
                <span className="font-semibold">
                  Setlist Arc — Energy (Cyan) &amp; BPM (Amber)
                </span>
                <span className="flex items-center gap-3 text-[10px]">
                  <span className="text-emerald-400">● Smooth</span>
                  <span className="text-amber-400">● Caution</span>
                  <span className="text-rose-400">● Clash (click marker to suggest bridge)</span>
                </span>
              </div>
              <div className="w-full overflow-x-auto">
                <svg
                  viewBox={`0 0 ${svgW} ${svgH}`}
                  className="w-full min-w-[540px] h-[190px] block"
                >
                  {/* Horizontal gridlines */}
                  {[2, 4, 6, 8, 10].map((lvl) => (
                    <g key={lvl}>
                      <line
                        x1={padL}
                        x2={svgW - padR}
                        y1={yForEnergy(lvl)}
                        y2={yForEnergy(lvl)}
                        stroke="#1e293b"
                        strokeDasharray="3 3"
                      />
                      <text
                        x={padL - 8}
                        y={yForEnergy(lvl) + 3}
                        textAnchor="end"
                        fontSize="9"
                        fill="#64748b"
                      >
                        E{lvl}
                      </text>
                    </g>
                  ))}

                  {/* BPM dashed line */}
                  <path
                    d={bpmPath}
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth="1.75"
                    strokeDasharray="5 3"
                    opacity="0.85"
                  />

                  {/* Energy curve */}
                  <path
                    d={energyPath}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="2.5"
                  />

                  {/* Transition midpoint clickable indicators */}
                  {report.transitions.map((tr, i) => {
                    const mx = (xFor(tr.fromIdx) + xFor(tr.toIdx)) / 2;
                    const my =
                      (yForEnergy(report.nodes[tr.fromIdx].energy) +
                        yForEnergy(report.nodes[tr.toIdx].energy)) /
                      2;
                    const fill =
                      tr.severity === 'clash'
                        ? '#f43f5e'
                        : tr.severity === 'caution'
                          ? '#f59e0b'
                          : '#10b981';
                    const isSelected = selectedTransitionIdx === i;
                    return (
                      <g
                        key={`tr-${i}`}
                        className="cursor-pointer"
                        onClick={() =>
                          setSelectedTransitionIdx(isSelected ? null : i)
                        }
                      >
                        <circle
                          cx={mx}
                          cy={my}
                          r={isSelected ? 7.5 : tr.severity === 'smooth' ? 4 : 5.5}
                          fill={fill}
                          stroke={isSelected ? '#ffffff' : '#0b1220'}
                          strokeWidth={isSelected ? 2 : 1.5}
                        />
                      </g>
                    );
                  })}

                  {/* Track nodes */}
                  {report.nodes.map((nd, i) => (
                    <g key={`nd-${nd.track.id}-${i}`}>
                      <circle
                        cx={xFor(i)}
                        cy={yForEnergy(nd.energy)}
                        r="4.5"
                        fill="#0ea5e9"
                        stroke="#e0f2fe"
                        strokeWidth="1.2"
                      />
                      {n <= 24 || i % Math.ceil(n / 18) === 0 ? (
                        <text
                          x={xFor(i)}
                          y={svgH - 12}
                          textAnchor="middle"
                          fontSize="9"
                          fill="#94a3b8"
                        >
                          #{i + 1} {nd.keyLabel || ''}
                        </text>
                      ) : null}
                    </g>
                  ))}
                </svg>
              </div>
            </div>
          ) : (
            <div className="p-4 text-[12px] text-[#64748b] dark:text-slate-400 border border-dashed border-[#cbd5e1] dark:border-slate-700 rounded text-center">
              Load at least 2 tracks in a playlist or selection to visualize the setlist flow arc.
            </div>
          )}

          {/* Bridge Track Suggestion Drawer when a transition is selected */}
          {selectedTransitionIdx !== null && report.transitions[selectedTransitionIdx] && (
            <div className="border border-amber-300 dark:border-amber-700/80 bg-amber-50/70 dark:bg-amber-950/30 rounded p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[12px] font-bold text-amber-900 dark:text-amber-200">
                  Bridge Track Suggestions between #{selectedTransitionIdx + 1} (
                  {report.nodes[selectedTransitionIdx].track.title || 'Track'} ·{' '}
                  {report.nodes[selectedTransitionIdx].bpm.toFixed(1)} BPM ·{' '}
                  {report.nodes[selectedTransitionIdx].keyLabel || '—'}) → #
                  {selectedTransitionIdx + 2} (
                  {report.nodes[selectedTransitionIdx + 1].track.title || 'Track'} ·{' '}
                  {report.nodes[selectedTransitionIdx + 1].bpm.toFixed(1)} BPM ·{' '}
                  {report.nodes[selectedTransitionIdx + 1].keyLabel || '—'})
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedTransitionIdx(null)}
                  className="text-[11px] px-2 py-0.5 rounded border border-amber-300 dark:border-amber-700"
                >
                  Dismiss
                </button>
              </div>

              {bridgeSuggestions.length === 0 ? (
                <div className="text-[12px] text-amber-800 dark:text-amber-300">
                  No matching bridge tracks found in the rest of your library within ±11% BPM. Try Auto-Flow Order or load more tracks.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {bridgeSuggestions.map((b) => (
                    <div
                      key={b.track.id}
                      className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 border border-[#e2e8f0] dark:border-slate-700 rounded px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <div className="text-[12px] font-semibold truncate">
                          {b.track.artist ? `${b.track.artist} — ` : ''}
                          {b.track.title || b.track.filename}
                        </div>
                        <div className="text-[11px] text-[#64748b] dark:text-slate-400">
                          {b.bpm > 0 ? `${b.bpm.toFixed(1)} BPM` : '—'} ·{' '}
                          <span className="font-semibold text-cyan-600 dark:text-cyan-400">
                            {b.keyLabel || 'No Key'}
                          </span>{' '}
                          · E{b.energy} · Score {b.score}
                        </div>
                        <div className="text-[10px] text-emerald-700 dark:text-emerald-400 truncate">
                          {b.reason}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleInsertBridge(selectedTransitionIdx, b.track)}
                        className="shrink-0 px-2.5 py-1 text-[11px] font-semibold rounded bg-emerald-600 text-white hover:bg-emerald-700"
                      >
                        + Insert
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Tracklist & Transition Breakdown */}
          <div className="border border-[#e2e8f0] dark:border-slate-700 rounded overflow-hidden">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead className="bg-[#f1f5f9] dark:bg-slate-800/90 text-[11px] text-[#475569] dark:text-slate-300">
                <tr>
                  <th className="py-1.5 px-2 w-10">#</th>
                  <th className="py-1.5 px-2">Track</th>
                  <th className="py-1.5 px-2 w-20 text-right">BPM</th>
                  <th className="py-1.5 px-2 w-16 text-center">Key</th>
                  <th className="py-1.5 px-2 w-16 text-center">Energy</th>
                  <th className="py-1.5 px-2">Next Transition</th>
                  <th className="py-1.5 px-2 w-24 text-right">Order</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e2e8f0] dark:divide-slate-800">
                {report.nodes.map((nd, idx) => {
                  const tr = report.transitions[idx];
                  return (
                    <tr
                      key={`${nd.track.id}-${idx}`}
                      className="hover:bg-[#f8fafc] dark:hover:bg-slate-800/40"
                    >
                      <td className="py-1.5 px-2 font-mono text-[11px] text-[#64748b] dark:text-slate-400">
                        {idx + 1}
                      </td>
                      <td className="py-1.5 px-2 max-w-[260px]">
                        <div className="font-medium truncate">
                          {nd.track.title || nd.track.filename}
                        </div>
                        <div className="text-[10px] text-[#64748b] dark:text-slate-400 truncate">
                          {nd.track.artist || 'Unknown Artist'}
                        </div>
                      </td>
                      <td className="py-1.5 px-2 text-right font-mono text-[11px]">
                        {nd.bpm > 0 ? nd.bpm.toFixed(1) : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-center font-semibold text-cyan-700 dark:text-cyan-400">
                        {nd.keyLabel || '—'}
                      </td>
                      <td className="py-1.5 px-2 text-center font-mono text-[11px]">
                        E{nd.energy}
                      </td>
                      <td className="py-1.5 px-2">
                        {tr ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                tr.severity === 'smooth'
                                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : tr.severity === 'caution'
                                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                                    : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                              }`}
                            >
                              {tr.severity.toUpperCase()} ({tr.score})
                            </span>
                            <span className="text-[11px] text-[#475569] dark:text-slate-300">
                              {tr.issues.length > 0
                                ? tr.issues.join(' · ')
                                : `${tr.keyRelation === 'unknown' ? 'BPM smooth' : tr.keyRelation} · ${
                                    tr.bpmDeltaPct >= 0 ? '+' : ''
                                  }${tr.bpmDeltaPct.toFixed(1)}%`}
                            </span>
                            {tr.severity !== 'smooth' && (
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedTransitionIdx(
                                    selectedTransitionIdx === idx ? null : idx
                                  )
                                }
                                className="px-1.5 py-0.5 text-[10px] font-semibold rounded border border-amber-400 dark:border-amber-600 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40"
                              >
                                Suggest Bridge
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-[11px] text-[#94a3b8] dark:text-slate-500">
                            Set Closer
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 px-2 text-right whitespace-nowrap">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMoveTrack(idx, -1)}
                          className="px-1 text-[11px] text-[#475569] dark:text-slate-300 hover:text-sky-600 disabled:opacity-30"
                          title="Move up"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          disabled={idx === report.nodes.length - 1}
                          onClick={() => handleMoveTrack(idx, 1)}
                          className="px-1 text-[11px] text-[#475569] dark:text-slate-300 hover:text-sky-600 disabled:opacity-30"
                          title="Move down"
                        >
                          ▼
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveTrack(idx)}
                          className="px-1 text-[11px] text-rose-500 hover:text-rose-700"
                          title="Remove from working flow"
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer */}
        <div className="shrink-0 px-4 py-3 border-t border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-[#64748b] dark:text-slate-400">
            Session-only staging — m.db is never modified until you save your Engine DJ database.
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={workingTracks.length === 0}
              onClick={() => {
                const m3u = buildFlowM3U8(workingTracks, sourceLabel);
                const safeName = sourceLabel.replace(/[^a-z0-9-_]+/gi, '_') || 'setlist_flow';
                triggerDownloadText(`${safeName}.m3u8`, m3u, 'audio/x-mpegurl;charset=utf-8');
              }}
              className="px-3 py-1.5 text-[12px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700 disabled:opacity-40"
            >
              Export .m3u8
            </button>
            <button
              type="button"
              disabled={workingTracks.length === 0}
              onClick={() => {
                const name = `${sourceLabel} (Flow)`;
                onApplyPlaylistOrder(
                  workingTracks.map((t) => t.id),
                  name
                );
                onClose();
              }}
              className="px-3 py-1.5 text-[12px] font-semibold rounded border border-sky-600 text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/50 disabled:opacity-40"
            >
              Save as New Playlist (Session)
            </button>
            {activePlaylistId !== null && (
              <button
                type="button"
                disabled={workingTracks.length === 0}
                onClick={() => {
                  onApplyPlaylistOrder(workingTracks.map((t) => t.id));
                  onClose();
                }}
                className="px-3 py-1.5 text-[12px] font-semibold rounded bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40"
              >
                Apply Order to Active Playlist
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 2. Audio Quality & Bitrate Audit Modal
// ============================================================================

export interface AudioQualityModalProps {
  open: boolean;
  onClose: () => void;
  tracks: TrackRow[];
  scopeLabel: string;
  onCreateReplacePlaylist: (trackIds: number[]) => void;
  onTagLowBitrateComment: (trackIds: number[]) => void;
}

export const AudioQualityModal: React.FC<AudioQualityModalProps> = ({
  open,
  onClose,
  tracks,
  scopeLabel,
  onCreateReplacePlaylist,
  onTagLowBitrateComment,
}) => {
  const [filterTier, setFilterTier] = useState<'all' | 'needs_upgrade' | AudioQualityTier>(
    'needs_upgrade'
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const report: AudioQualityReport | null = useMemo(
    () => (open ? auditAudioQuality(tracks) : null),
    [open, tracks]
  );

  useEffect(() => {
    if (open && report) {
      setFilterTier(report.summary.upgradeCandidateCount > 0 ? 'needs_upgrade' : 'all');
    }
  }, [open, report]);

  if (!open || !report) return null;

  const filteredItems = report.items.filter((it) => {
    if (filterTier === 'all') return true;
    if (filterTier === 'needs_upgrade') return it.needsUpgrade;
    return it.tier === filterTier;
  });

  const upgradeIds = report.items
    .filter((it) => it.needsUpgrade)
    .map((it) => it.track.id);

  const tierBadge = (tier: AudioQualityTier) => {
    switch (tier) {
      case 'lossless':
        return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300';
      case 'high_320':
        return 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300';
      case 'medium_256':
        return 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300';
      case 'low_warn':
        return 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300';
      case 'critical_low':
        return 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300';
      default:
        return 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden bg-white dark:bg-[#111827] border border-[#cbd5e1] dark:border-slate-700 rounded-md shadow-2xl text-[#0f172a] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold">
              Audio Quality &amp; Bitrate Audit
            </h2>
            <p className="text-[11px] text-[#475569] dark:text-slate-400">
              Scope: <span className="font-semibold">{scopeLabel}</span> ({report.summary.total} tracks) ·
              Read-only scan — never modifies or deletes local audio files.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 text-[12px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700"
          >
            Close
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {/* Summary cards */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-center">
            <button
              type="button"
              onClick={() => setFilterTier('lossless')}
              className={`p-2.5 rounded border text-left transition ${
                filterTier === 'lossless'
                  ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40'
                  : 'border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60'
              }`}
            >
              <div className="text-[10px] uppercase text-emerald-700 dark:text-emerald-400 font-semibold">
                Lossless
              </div>
              <div className="text-[18px] font-bold">{report.summary.losslessCount}</div>
              <div className="text-[10px] text-[#64748b] dark:text-slate-400">FLAC / WAV / AIFF</div>
            </button>
            <button
              type="button"
              onClick={() => setFilterTier('high_320')}
              className={`p-2.5 rounded border text-left transition ${
                filterTier === 'high_320'
                  ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/40'
                  : 'border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60'
              }`}
            >
              <div className="text-[10px] uppercase text-sky-700 dark:text-sky-400 font-semibold">
                Club 320k
              </div>
              <div className="text-[18px] font-bold">{report.summary.high320Count}</div>
              <div className="text-[10px] text-[#64748b] dark:text-slate-400">300+ kbps / 256 AAC</div>
            </button>
            <button
              type="button"
              onClick={() => setFilterTier('medium_256')}
              className={`p-2.5 rounded border text-left transition ${
                filterTier === 'medium_256'
                  ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40'
                  : 'border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60'
              }`}
            >
              <div className="text-[10px] uppercase text-indigo-700 dark:text-indigo-400 font-semibold">
                Good 256k
              </div>
              <div className="text-[18px] font-bold">{report.summary.medium256Count}</div>
              <div className="text-[10px] text-[#64748b] dark:text-slate-400">250–299 kbps</div>
            </button>
            <button
              type="button"
              onClick={() => setFilterTier('low_warn')}
              className={`p-2.5 rounded border text-left transition ${
                filterTier === 'low_warn'
                  ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/40'
                  : 'border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60'
              }`}
            >
              <div className="text-[10px] uppercase text-amber-700 dark:text-amber-400 font-semibold">
                Low &lt;256k
              </div>
              <div className="text-[18px] font-bold">{report.summary.lowWarnCount}</div>
              <div className="text-[10px] text-[#64748b] dark:text-slate-400">192–249 kbps</div>
            </button>
            <button
              type="button"
              onClick={() => setFilterTier('critical_low')}
              className={`p-2.5 rounded border text-left transition ${
                filterTier === 'critical_low'
                  ? 'border-rose-500 bg-rose-50 dark:bg-rose-950/40'
                  : 'border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60'
              }`}
            >
              <div className="text-[10px] uppercase text-rose-700 dark:text-rose-400 font-semibold">
                Critical &lt;192k
              </div>
              <div className="text-[18px] font-bold">{report.summary.criticalLowCount}</div>
              <div className="text-[10px] text-[#64748b] dark:text-slate-400">Replace before gigs</div>
            </button>
            <button
              type="button"
              onClick={() => setFilterTier('all')}
              className={`p-2.5 rounded border text-left transition ${
                filterTier === 'all'
                  ? 'border-slate-500 bg-slate-100 dark:bg-slate-800'
                  : 'border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60'
              }`}
            >
              <div className="text-[10px] uppercase text-[#64748b] dark:text-slate-400 font-semibold">
                Avg Lossy
              </div>
              <div className="text-[18px] font-bold">
                {report.summary.avgLossyBitrate > 0 ? `${report.summary.avgLossyBitrate}k` : '—'}
              </div>
              <div className="text-[10px] text-[#64748b] dark:text-slate-400">Show all tracks</div>
            </button>
          </div>

          {/* Filter pills */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFilterTier('needs_upgrade')}
                className={`px-2.5 py-1 rounded border text-[11px] font-semibold ${
                  filterTier === 'needs_upgrade'
                    ? 'bg-rose-600 text-white border-rose-600'
                    : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600'
                }`}
              >
                Needs Upgrade ({report.summary.upgradeCandidateCount})
              </button>
              <button
                type="button"
                onClick={() => setFilterTier('all')}
                className={`px-2.5 py-1 rounded border text-[11px] font-semibold ${
                  filterTier === 'all'
                    ? 'bg-[#0284c7] text-white border-[#0284c7]'
                    : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600'
                }`}
              >
                All Tracks ({report.summary.total})
              </button>
              <button
                type="button"
                onClick={() => setFilterTier('unknown')}
                className={`px-2.5 py-1 rounded border text-[11px] font-semibold ${
                  filterTier === 'unknown'
                    ? 'bg-slate-700 text-white border-slate-700'
                    : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600'
                }`}
              >
                Unknown ({report.summary.unknownCount})
              </button>
            </div>
            <div className="text-[11px] text-[#64748b] dark:text-slate-400">
              Formats:{' '}
              {Object.entries(report.summary.formatCounts)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 6)
                .map(([fmt, cnt]) => `${fmt} (${cnt})`)
                .join(' · ')}
            </div>
          </div>

          {/* Table */}
          <div className="border border-[#e2e8f0] dark:border-slate-700 rounded overflow-hidden">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead className="bg-[#f1f5f9] dark:bg-slate-800/90 text-[11px] text-[#475569] dark:text-slate-300">
                <tr>
                  <th className="py-1.5 px-2.5">Track</th>
                  <th className="py-1.5 px-2 w-20 text-center">Format</th>
                  <th className="py-1.5 px-2 w-28 text-right">Bitrate</th>
                  <th className="py-1.5 px-2 w-24 text-right">Sample Rate</th>
                  <th className="py-1.5 px-2 w-32 text-center">Tier</th>
                  <th className="py-1.5 px-2">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e2e8f0] dark:divide-slate-800">
                {filteredItems.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="py-6 text-center text-[#64748b] dark:text-slate-400"
                    >
                      No tracks match this quality filter.
                    </td>
                  </tr>
                ) : (
                  filteredItems.slice(0, 400).map((it) => (
                    <tr
                      key={it.track.id}
                      className="hover:bg-[#f8fafc] dark:hover:bg-slate-800/40"
                    >
                      <td className="py-1.5 px-2.5 max-w-[260px]">
                        <div className="font-medium truncate">
                          {it.track.title || it.track.filename}
                        </div>
                        <div className="text-[10px] text-[#64748b] dark:text-slate-400 truncate">
                          {it.track.artist || 'Unknown Artist'}
                        </div>
                      </td>
                      <td className="py-1.5 px-2 text-center font-mono text-[11px]">
                        {it.ext}
                      </td>
                      <td className="py-1.5 px-2 text-right font-mono text-[11px]">
                        {it.bitrateKbps > 0
                          ? `${it.bitrateKbps} kbps${it.bitrateSource === 'estimated' ? ' ~' : ''}`
                          : it.isLossless
                            ? 'Lossless'
                            : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-right font-mono text-[11px]">
                        {it.sampleRate > 0 ? `${(it.sampleRate / 1000).toFixed(1)} kHz` : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-center">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${tierBadge(
                            it.tier
                          )}`}
                        >
                          {it.tierLabel}
                        </span>
                      </td>
                      <td className="py-1.5 px-2 text-[11px] text-[#475569] dark:text-slate-300">
                        {it.flags.length > 0 ? it.flags.join(' · ') : 'Club-ready'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            {filteredItems.length > 400 && (
              <div className="px-3 py-1.5 text-[11px] text-[#64748b] dark:text-slate-400 bg-[#f8fafc] dark:bg-slate-900">
                Showing first 400 of {filteredItems.length} tracks. Actions below apply to all{' '}
                {upgradeIds.length} flagged tracks.
              </div>
            )}
          </div>
        </div>

        <div className="shrink-0 px-4 py-3 border-t border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-[#64748b] dark:text-slate-400">
            ~ denotes bitrate estimated from file size &amp; track duration when Engine DJ bitrate metadata is blank.
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={upgradeIds.length === 0}
              onClick={() => {
                onTagLowBitrateComment(upgradeIds);
                onClose();
              }}
              className="px-3 py-1.5 text-[12px] font-semibold rounded border border-amber-600 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 disabled:opacity-40"
              {...infoTip(
                'Tag Low-Bitrate Comment',
                'Appends [LOW-BITRATE] to the Engine DJ Comment field of flagged tracks in your current session so you can spot them on Prime players.'
              )}
            >
              Tag [LOW-BITRATE] Comment ({upgradeIds.length})
            </button>
            <button
              type="button"
              disabled={upgradeIds.length === 0}
              onClick={() => {
                onCreateReplacePlaylist(upgradeIds);
                onClose();
              }}
              className="px-3 py-1.5 text-[12px] font-semibold rounded bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-40"
              {...infoTip(
                'Create Replace Playlist',
                'Creates an Engine DJ playlist named "Low-Bitrate Replace" containing all sub-256 kbps tracks so you can re-download club quality versions.'
              )}
            >
              Create &ldquo;Low-Bitrate Replace&rdquo; Playlist ({upgradeIds.length})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 3. Gig History, Most-Played & "Unplayed Gems" Analytics Modal
// ============================================================================

export interface GigHistoryModalProps {
  open: boolean;
  onClose: () => void;
  lib: EngineLibrary | null;
  tracks: TrackRow[];
  onCreateUnplayedGemsPlaylist: (trackIds: number[]) => void;
}

export const GigHistoryModal: React.FC<GigHistoryModalProps> = ({
  open,
  onClose,
  lib,
  tracks,
  onCreateUnplayedGemsPlaylist,
}) => {
  const [tab, setTab] = useState<'sessions' | 'most_played' | 'unplayed_gems'>('sessions');
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const report: GigHistoryReport | null = useMemo(() => {
    if (!open || !lib) return null;
    return analyzeGigHistory(lib, tracks);
  }, [open, lib, tracks]);

  useEffect(() => {
    if (open && report) {
      if (report.sessions.length > 0) {
        setTab('sessions');
        setSelectedSessionId(report.sessions[0].id);
      } else {
        setTab('unplayed_gems');
        setSelectedSessionId(null);
      }
    }
  }, [open, report]);

  if (!open || !report) return null;

  const activeSession =
    report.sessions.find((s) => s.id === selectedSessionId) ||
    report.sessions[0] ||
    null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden bg-white dark:bg-[#111827] border border-[#cbd5e1] dark:border-slate-700 rounded-md shadow-2xl text-[#0f172a] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold">
              Gig History, Most-Played &amp; Unplayed Gems
            </h2>
            <p className="text-[11px] text-[#475569] dark:text-slate-400">
              {report.schemaNote}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 text-[12px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700"
          >
            Close
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {/* Top KPI strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="p-2.5 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60">
              <div className="text-[10px] uppercase text-[#64748b] dark:text-slate-400">
                Gig Sessions
              </div>
              <div className="text-[18px] font-bold">{report.sessions.length}</div>
            </div>
            <div className="p-2.5 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60">
              <div className="text-[10px] uppercase text-[#64748b] dark:text-slate-400">
                Total Plays Logged
              </div>
              <div className="text-[18px] font-bold">{report.totalHistoryPlays}</div>
            </div>
            <div className="p-2.5 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60">
              <div className="text-[10px] uppercase text-[#64748b] dark:text-slate-400">
                Unique Tracks Played
              </div>
              <div className="text-[18px] font-bold">{report.uniquePlayedTracks}</div>
            </div>
            <div className="p-2.5 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/30">
              <div className="text-[10px] uppercase text-emerald-700 dark:text-emerald-400 font-semibold">
                Unplayed Gems
              </div>
              <div className="text-[18px] font-bold text-emerald-700 dark:text-emerald-300">
                {report.unplayedGems.length}
              </div>
            </div>
          </div>

          {/* Sub-tabs */}
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[#e2e8f0] dark:border-slate-700 pb-2">
            <button
              type="button"
              onClick={() => setTab('sessions')}
              className={`px-3 py-1.5 text-[12px] font-semibold rounded ${
                tab === 'sessions'
                  ? 'bg-[#0284c7] text-white'
                  : 'bg-[#f1f5f9] dark:bg-slate-800 text-[#334155] dark:text-slate-300'
              }`}
            >
              Gig Sessions ({report.sessions.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('most_played')}
              className={`px-3 py-1.5 text-[12px] font-semibold rounded ${
                tab === 'most_played'
                  ? 'bg-[#0284c7] text-white'
                  : 'bg-[#f1f5f9] dark:bg-slate-800 text-[#334155] dark:text-slate-300'
              }`}
            >
              Most-Played ({report.mostPlayed.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('unplayed_gems')}
              className={`px-3 py-1.5 text-[12px] font-semibold rounded ${
                tab === 'unplayed_gems'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-[#f1f5f9] dark:bg-slate-800 text-[#334155] dark:text-slate-300'
              }`}
            >
              Unplayed Gems ({report.unplayedGems.length})
            </button>
          </div>

          {/* Tab 1: Sessions */}
          {tab === 'sessions' && (
            report.sessions.length === 0 ? (
              <div className="p-6 text-center text-[12px] text-[#64748b] dark:text-slate-400 border border-dashed border-[#cbd5e1] dark:border-slate-700 rounded">
                No Engine DJ History sessions found inside this <code className="font-mono">m.db</code> yet.
                Switch to <strong>Unplayed Gems</strong> to surface 4–5★ and hot-cued tracks ready for your next crate.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="border border-[#e2e8f0] dark:border-slate-700 rounded overflow-hidden max-h-[360px] overflow-y-auto">
                  {report.sessions.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSelectedSessionId(s.id)}
                      className={`w-full text-left px-3 py-2 border-b border-[#e2e8f0] dark:border-slate-800 text-[12px] ${
                        activeSession?.id === s.id
                          ? 'bg-sky-50 dark:bg-sky-950/50 font-semibold text-sky-900 dark:text-sky-200'
                          : 'hover:bg-[#f8fafc] dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="truncate">{s.title}</div>
                      <div className="text-[10px] text-[#64748b] dark:text-slate-400">
                        {s.dateLabel} · {s.trackCount} tracks
                      </div>
                    </button>
                  ))}
                </div>

                {activeSession && (
                  <div className="md:col-span-2 border border-[#e2e8f0] dark:border-slate-700 rounded overflow-hidden flex flex-col">
                    <div className="px-3 py-2 bg-[#f8fafc] dark:bg-slate-900 border-b border-[#e2e8f0] dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[12px] font-bold">
                        {activeSession.title} ({activeSession.dateLabel})
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const txt = formatSetlistRecapText(activeSession);
                            const safe = activeSession.title.replace(/[^a-z0-9-_]+/gi, '_');
                            triggerDownloadText(`${safe}_tracklist.txt`, txt, 'text/plain;charset=utf-8');
                          }}
                          className="px-2 py-1 text-[11px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700"
                        >
                          Export .txt (Mixcloud/YouTube)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const csv = formatSetlistRecapCsv(activeSession);
                            const safe = activeSession.title.replace(/[^a-z0-9-_]+/gi, '_');
                            triggerDownloadText(`${safe}_tracklist.csv`, csv, 'text/csv;charset=utf-8');
                          }}
                          className="px-2 py-1 text-[11px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700"
                        >
                          Export .csv
                        </button>
                      </div>
                    </div>
                    <div className="max-h-[320px] overflow-y-auto">
                      <table className="w-full text-left border-collapse text-[12px]">
                        <tbody className="divide-y divide-[#e2e8f0] dark:divide-slate-800">
                          {activeSession.tracks.map((st) => (
                            <tr key={`${activeSession.id}-${st.position}-${st.trackId}`}>
                              <td className="py-1.5 px-2.5 w-8 font-mono text-[11px] text-[#64748b] dark:text-slate-400">
                                {st.position}
                              </td>
                              <td className="py-1.5 px-2">
                                <div className="font-medium truncate">{st.title}</div>
                                <div className="text-[10px] text-[#64748b] dark:text-slate-400 truncate">
                                  {st.artist}
                                </div>
                              </td>
                              <td className="py-1.5 px-2 w-16 text-right font-mono text-[11px]">
                                {st.bpm > 0 ? st.bpm.toFixed(1) : '—'}
                              </td>
                              <td className="py-1.5 px-2 w-12 text-center font-semibold text-cyan-700 dark:text-cyan-400">
                                {st.keyLabel || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )
          )}

          {/* Tab 2: Most-Played */}
          {tab === 'most_played' && (
            <div className="border border-[#e2e8f0] dark:border-slate-700 rounded overflow-hidden">
              <table className="w-full text-left border-collapse text-[12px]">
                <thead className="bg-[#f1f5f9] dark:bg-slate-800/90 text-[11px] text-[#475569] dark:text-slate-300">
                  <tr>
                    <th className="py-1.5 px-2.5 w-10">#</th>
                    <th className="py-1.5 px-2">Track</th>
                    <th className="py-1.5 px-2 w-20 text-right">Plays</th>
                    <th className="py-1.5 px-2 w-28 text-right">Last Played</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e2e8f0] dark:divide-slate-800">
                  {report.mostPlayed.length === 0 ? (
                    <tr>
                      <td
                        colSpan={4}
                        className="py-6 text-center text-[#64748b] dark:text-slate-400"
                      >
                        No play counts recorded in this database yet.
                      </td>
                    </tr>
                  ) : (
                    report.mostPlayed.slice(0, 150).map((mp, idx) => (
                      <tr key={mp.track.id}>
                        <td className="py-1.5 px-2.5 font-mono text-[11px] text-[#64748b] dark:text-slate-400">
                          {idx + 1}
                        </td>
                        <td className="py-1.5 px-2">
                          <div className="font-medium truncate">
                            {mp.track.title || mp.track.filename}
                          </div>
                          <div className="text-[10px] text-[#64748b] dark:text-slate-400 truncate">
                            {mp.track.artist || 'Unknown Artist'}
                          </div>
                        </td>
                        <td className="py-1.5 px-2 text-right font-bold text-sky-700 dark:text-sky-400">
                          {mp.playCount}×
                        </td>
                        <td className="py-1.5 px-2 text-right text-[11px] text-[#64748b] dark:text-slate-400">
                          {mp.lastPlayedLabel}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Tab 3: Unplayed Gems */}
          {tab === 'unplayed_gems' && (
            <div className="border border-[#e2e8f0] dark:border-slate-700 rounded overflow-hidden">
              <table className="w-full text-left border-collapse text-[12px]">
                <thead className="bg-[#f1f5f9] dark:bg-slate-800/90 text-[11px] text-[#475569] dark:text-slate-300">
                  <tr>
                    <th className="py-1.5 px-2.5">Track</th>
                    <th className="py-1.5 px-2 w-20 text-right">BPM</th>
                    <th className="py-1.5 px-2 w-16 text-center">Rating</th>
                    <th className="py-1.5 px-2 w-16 text-center">Cues</th>
                    <th className="py-1.5 px-2">Why it&rsquo;s a Gem</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e2e8f0] dark:divide-slate-800">
                  {report.unplayedGems.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="py-6 text-center text-[#64748b] dark:text-slate-400"
                      >
                        No unplayed 4–5★ or 3+ hot-cue tracks found right now.
                      </td>
                    </tr>
                  ) : (
                    report.unplayedGems.slice(0, 250).map((g) => (
                      <tr key={g.track.id}>
                        <td className="py-1.5 px-2.5 max-w-[260px]">
                          <div className="font-medium truncate">
                            {g.track.title || g.track.filename}
                          </div>
                          <div className="text-[10px] text-[#64748b] dark:text-slate-400 truncate">
                            {g.track.artist || 'Unknown Artist'}
                          </div>
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono text-[11px]">
                          {g.track.bpmAnalyzed > 0 ? g.track.bpmAnalyzed.toFixed(1) : '—'}
                        </td>
                        <td className="py-1.5 px-2 text-center text-amber-500">
                          {g.rating > 0 ? '★'.repeat(g.rating) : '—'}
                        </td>
                        <td className="py-1.5 px-2 text-center font-mono text-[11px]">
                          {g.cueCount}
                        </td>
                        <td className="py-1.5 px-2 text-[11px] text-emerald-700 dark:text-emerald-400">
                          {g.reason}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="shrink-0 px-4 py-3 border-t border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-[#64748b] dark:text-slate-400">
            Unplayed Gems = 4–5★ rated or 3+ hot-cued tracks with zero recorded gig plays.
          </div>
          <button
            type="button"
            disabled={report.unplayedGems.length === 0}
            onClick={() => {
              onCreateUnplayedGemsPlaylist(
                report.unplayedGems.map((g) => g.track.id)
              );
              onClose();
            }}
            className="px-3 py-1.5 text-[12px] font-semibold rounded bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40"
          >
            Create &ldquo;Unplayed Gems&rdquo; Playlist ({report.unplayedGems.length})
          </button>
        </div>
      </div>
    </div>
  );
};
