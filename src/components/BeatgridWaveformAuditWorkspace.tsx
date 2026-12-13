import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Folder,
  ListMusic,
  Lock,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
  Unlock,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  AuditOptions,
  AuditTrackResult,
  applyAuthorizedAuditFixes,
  auditPlaylistTracks,
} from '../core/beatgridWaveformAudit';
import * as energy from '../core/energy';
import type { EngineLibrary, PlaylistRow, TrackRow } from '../core/engineLib';
import { fmtTime, type AudioSourceMap } from '../core/planRunner';
import type { AppSettings } from '../core/settingsStore';
import { CueCanvas } from './CueCanvas';

interface BeatgridWaveformAuditWorkspaceProps {
  lib: EngineLibrary | null;
  rows: TrackRow[];
  playlists: PlaylistRow[];
  currentList: number | null;
  cfg?: AppSettings;
  audioSources: AudioSourceMap;
  playingTrackId: number | null;
  playPosMs: number;
  onPlayTrack: (track: TrackRow, seekSec?: number) => void;
  onUnlockTrackGrid?: (trackId: number) => void | Promise<void>;
  onFixesApplied: (summary: {
    updatedTracks: number;
    beatGridsFixed: number;
    waveformsFixed: number;
    lengthsSynced: number;
    cuesRealigned: number;
    backup: string | null;
    fixedTrackKeys: string[];
  }) => void | Promise<void>;
  onStatus: (msg: string) => void;
  onAlert: (title: string, msg: string, kind?: 'info' | 'warning' | 'error') => void;
  onConfirm: (
    title: string,
    msg: string,
    options?: { confirmLabel?: string; danger?: boolean }
  ) => Promise<boolean>;
}

export const BeatgridWaveformAuditWorkspace: React.FC<
  BeatgridWaveformAuditWorkspaceProps
> = ({
  lib,
  rows,
  playlists,
  currentList,
  cfg,
  audioSources,
  playingTrackId,
  playPosMs,
  onPlayTrack,
  onUnlockTrackGrid,
  onFixesApplied,
  onStatus,
  onAlert,
  onConfirm,
}) => {
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<number | 'all'>(() =>
    currentList !== null ? currentList : 'all'
  );
  const [playlistFilter, setPlaylistFilter] = useState<string>('');
  const [expandedFolders, setExpandedFolders] = useState<Set<number>>(() => new Set());
  const [opts, setOpts] = useState<AuditOptions>({
    checkBeatgrid: true,
    checkWaveform: true,
    defaultSnapCues: false,
  });

  const [scanning, setScanning] = useState<boolean>(false);
  const [scanProgress, setScanProgress] = useState<{
    done: number;
    total: number;
    detail: string;
  }>({ done: 0, total: 0, detail: '' });
  const cancelScanRef = useRef<boolean>(false);

  const [results, setResults] = useState<AuditTrackResult[]>([]);
  const [filterMode, setFilterMode] = useState<'issues' | 'all' | 'ok'>('issues');
  const [activeTrackId, setActiveTrackId] = useState<number | null>(null);
  const [compareMode, setCompareMode] = useState<'proposed' | 'before'>('proposed');
  const [applying, setApplying] = useState<boolean>(false);

  // Sync default playlist selection if user hasn't picked one yet
  useEffect(() => {
    if (currentList !== null && results.length === 0 && !scanning) {
      setSelectedPlaylistId(currentList);
    }
  }, [currentList, results.length, scanning]);

  // Expand folders by default so playlists are immediately pickable
  useEffect(() => {
    const folders = new Set<number>();
    for (const p of playlists) {
      if (playlists.some((c) => c.parent === p.id)) folders.add(p.id);
    }
    setExpandedFolders(folders);
  }, [playlists]);

  const playlistsByParent = useMemo(() => {
    const map = new Map<number | null, PlaylistRow[]>();
    for (const p of playlists) {
      const arr = map.get(p.parent) || [];
      arr.push(p);
      map.set(p.parent, arr);
    }
    return map;
  }, [playlists]);

  const selectedPlaylistName = useMemo(() => {
    if (selectedPlaylistId === 'all') return `All Collection Tracks (${rows.length})`;
    const pl = playlists.find((p) => p.id === selectedPlaylistId);
    return pl ? `${pl.title} (${pl.count})` : 'Select a playlist';
  }, [selectedPlaylistId, playlists, rows.length]);

  const targetTracks = useMemo(() => {
    if (!lib) return [] as TrackRow[];
    if (selectedPlaylistId === 'all') return rows;
    const ids = lib.playlistTrackIdsRecursive([selectedPlaylistId]);
    const byId = new Map<number, TrackRow>();
    for (const r of rows) byId.set(r.id, r);
    return ids.map((id) => byId.get(id)).filter((t): t is TrackRow => Boolean(t));
  }, [lib, rows, selectedPlaylistId]);

  const stats = useMemo(() => {
    const total = results.length;
    const issuesRows = results.filter((r) => r.status === 'needs_fix').length;
    const okRows = results.filter((r) => r.status === 'ok').length;
    const missingAudio = results.filter((r) => !r.checkedWithAudio).length;
    const authorizedCount = results.filter((r) => r.authorize && r.canApplyFix).length;
    return { total, issuesRows, okRows, missingAudio, authorizedCount };
  }, [results]);

  const filteredResults = useMemo(() => {
    if (filterMode === 'issues') return results.filter((r) => r.status === 'needs_fix');
    if (filterMode === 'ok') return results.filter((r) => r.status === 'ok');
    return results;
  }, [results, filterMode]);

  const auditListRef = useRef<HTMLDivElement | null>(null);
  const auditVirtualizer = useVirtualizer({
    count: filteredResults.length,
    getScrollElement: () => auditListRef.current,
    estimateSize: () => 48,
    overscan: 10,
  });

  const inspectedResult = useMemo(() => {
    if (!results.length) return null;
    return (
      results.find((r) => r.trackId === activeTrackId) ||
      filteredResults[0] ||
      results[0] ||
      null
    );
  }, [results, filteredResults, activeTrackId]);

  const handleStartScan = async () => {
    if (!lib) {
      onAlert('Beatgrid & Waveform Audit', 'Load your Engine DJ database first.', 'warning');
      return;
    }
    if (!opts.checkBeatgrid && !opts.checkWaveform) {
      onAlert('Audit Options', 'Select at least one check (Beatgrid or Waveform).', 'warning');
      return;
    }
    if (!targetTracks.length) {
      onAlert('Empty Playlist', 'This playlist contains no tracks to check.', 'info');
      return;
    }

    setScanning(true);
    cancelScanRef.current = false;
    setScanProgress({ done: 0, total: targetTracks.length, detail: 'Starting scan...' });
    onStatus(`Scanning ${targetTracks.length} track(s) in ${selectedPlaylistName}...`);

    try {
      const auditOut = await auditPlaylistTracks(
        lib,
        targetTracks,
        {
          ...opts,
          respectBeatgridLock: cfg ? cfg.respect_beatgrid_lock !== false : true,
        },
        audioSources,
        (done, total, detail) => setScanProgress({ done, total, detail }),
        () => cancelScanRef.current
      );
      setResults(auditOut);
      const fixable = auditOut.filter((r) => r.canApplyFix);
      const anyIssues = auditOut.filter((r) => r.status === 'needs_fix');
      if (anyIssues.length > 0) {
        setFilterMode('issues');
        setActiveTrackId(anyIssues[0].trackId);
        setCompareMode('proposed');
      } else {
        setFilterMode('all');
        setActiveTrackId(auditOut[0]?.trackId ?? null);
      }
      onStatus(
        cancelScanRef.current
          ? `Audit stopped after ${auditOut.length} track(s).`
          : `Audit complete: ${auditOut.length} checked · ${anyIssues.length} issue(s) found (${fixable.length} ready to authorize).`
      );
    } finally {
      setScanning(false);
    }
  };

  const toggleAuthorizeRow = (trackId: number) => {
    setResults((prev) =>
      prev.map((r) =>
        r.trackId === trackId && r.canApplyFix
          ? { ...r, authorize: !r.authorize }
          : r
      )
    );
  };

  const toggleSnapCuesRow = (trackId: number) => {
    setResults((prev) =>
      prev.map((r) =>
        r.trackId === trackId && r.proposedQuickCuesBlob
          ? { ...r, authorizeSnapCues: !r.authorizeSnapCues }
          : r
      )
    );
  };

  const setAllAuthorized = (on: boolean) => {
    setResults((prev) =>
      prev.map((r) => (r.canApplyFix ? { ...r, authorize: on } : r))
    );
  };

  const handleAuthorizeAndApply = async () => {
    if (!lib || applying) return;
    const chosen = results.filter((r) => r.authorize && r.canApplyFix);
    if (!chosen.length) {
      onAlert('Nothing Authorized', 'Tick at least one fixable issue row first.', 'info');
      return;
    }

    const bgCount = chosen.filter((r) => Boolean(r.proposedBeatBlob)).length;
    const wfCount = chosen.filter((r) => Boolean(r.proposedOverviewBlob)).length;
    const lenCount = chosen.filter((r) => Boolean(r.proposedTrackDataBlob)).length;
    const cueCount = chosen.filter(
      (r) => r.authorizeSnapCues && Boolean(r.proposedQuickCuesBlob)
    ).length;

    const ok = await onConfirm(
      'Authorize Beatgrid & Waveform Corrections',
      `You are authorizing changes to ${chosen.length} track(s) in Engine DJ m.db:\n` +
        `• Beatgrids updated: ${bgCount}\n` +
        `• Overview waveforms rebuilt: ${wfCount}\n` +
        `• Track durations/sample rates synced: ${lenCount}\n` +
        (cueCount > 0 ? `• Hot cues re-aligned onto corrected grid: ${cueCount}\n` : '') +
        `\nA backup of m.db will be created automatically before writing. Close Engine DJ first if running on desktop.`,
      { confirmLabel: `Authorize & Apply (${chosen.length})` }
    );
    if (!ok) return;

    setApplying(true);
    try {
      const applied = applyAuthorizedAuditFixes(lib, results);
      const fixedKeys: string[] = [];
      for (const c of chosen) {
        const tr = rows.find((row) => row.id === c.trackId);
        if (tr) {
          fixedKeys.push(`track_${tr.id}_${tr.path}`);
        }
      }
      // Clear energy cache so UI recomputes cleanly against synced DB state
      energy.clearBandCache();
      await onFixesApplied({ ...applied, fixedTrackKeys: fixedKeys });

      // Mark authorized fixed tracks as OK in the current audit table while preserving inspection
      const appliedIds = new Set(chosen.map((c) => c.trackId));
      setResults((prev) =>
        prev.map((r) =>
          appliedIds.has(r.trackId)
            ? {
                ...r,
                status: 'ok',
                issues: [],
                canApplyFix: false,
                authorize: false,
                currentBpm: r.proposedBpm,
                currentOriginMs: r.proposedOriginMs,
                phaseDeltaMs: 0,
                currentDurationSec: r.proposedDurationSec,
                beforeBeat: r.proposedBeat,
                beforeBands: r.proposedBands,
                beforeInfo: r.proposedInfo,
                beforeCueBars: r.proposedCueBars,
                proposedBeatBlob: null,
                proposedOverviewBlob: null,
                proposedTrackDataBlob: null,
                proposedQuickCuesBlob: null,
              }
            : r
        )
      );
      setFilterMode('all');
    } catch (e) {
      onAlert(
        'Correction Failed',
        e instanceof Error ? e.message : String(e),
        'error'
      );
    } finally {
      setApplying(false);
    }
  };

  const matchesPlaylistFilter = (pl: PlaylistRow): boolean => {
    const q = playlistFilter.trim().toLowerCase();
    if (!q) return true;
    if (pl.title.toLowerCase().includes(q)) return true;
    const kids = playlistsByParent.get(pl.id) || [];
    return kids.some(matchesPlaylistFilter);
  };

  const renderTree = (parentId: number | null, depth: number): React.ReactNode => {
    const list = (playlistsByParent.get(parentId) || []).filter(matchesPlaylistFilter);
    return list.map((pl) => {
      const kids = (playlistsByParent.get(pl.id) || []).filter(matchesPlaylistFilter);
      const hasKids = kids.length > 0;
      const isExp = expandedFolders.has(pl.id) || playlistFilter.trim().length > 0;
      const isSel = selectedPlaylistId === pl.id;
      return (
        <React.Fragment key={pl.id}>
          <div
            onClick={() => {
              if (!scanning) setSelectedPlaylistId(pl.id);
            }}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            className={`flex items-center justify-between pr-2.5 py-1 text-[12.5px] cursor-pointer transition-colors ${
              isSel
                ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100 font-semibold'
                : 'hover:bg-[#f1f5f9] dark:hover:bg-slate-800/60 text-[#141b26] dark:text-slate-200'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              {hasKids ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpandedFolders((prev) => {
                      const next = new Set(prev);
                      if (next.has(pl.id)) next.delete(pl.id);
                      else next.add(pl.id);
                      return next;
                    });
                  }}
                  className="text-[#64748b] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-100 shrink-0 cursor-pointer"
                >
                  {isExp ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </button>
              ) : (
                <span className="w-3 shrink-0" />
              )}
              {hasKids ? (
                <Folder size={13} className="text-[#0284c7] dark:text-cyan-400 shrink-0" />
              ) : (
                <ListMusic size={13} className="text-[#64748b] dark:text-slate-400 shrink-0" />
              )}
              <span className="truncate">{pl.title}</span>
            </div>
            <span className="font-mono-num text-[11px] text-[#64748b] dark:text-slate-400 shrink-0">
              {pl.count}
            </span>
          </div>
          {hasKids && isExp && renderTree(pl.id, depth + 1)}
        </React.Fragment>
      );
    });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col md:flex-row px-4 py-2 gap-3 overflow-hidden">
      {/* Left: Playlist selector + Audit Checks + Scan Trigger */}
      <div className="w-full md:w-[27%] md:min-w-[260px] md:max-w-[350px] flex flex-col gap-2 min-h-0">
        <div className="bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-md flex flex-col flex-1 min-h-0 overflow-hidden shadow-2xs">
          <div className="px-3 py-2 border-b border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-[#1e293b] flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold tracking-wider uppercase text-[#0891b2] dark:text-cyan-400">
              1. Pick Playlist to Audit
            </span>
            <span className="text-[11px] font-mono-num text-[#64748b] dark:text-slate-400">
              {targetTracks.length} track(s)
            </span>
          </div>

          <div className="p-2 border-b border-[#e2e8f0] dark:border-slate-700">
            <div className="relative">
              <Search
                size={12}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#64748b] dark:text-slate-400"
              />
              <input
                type="text"
                value={playlistFilter}
                onChange={(e) => setPlaylistFilter(e.target.value)}
                placeholder="Filter playlists..."
                className="w-full pl-7 pr-2.5 py-1 text-[12px] bg-[#f8fafc] dark:bg-[#0d1522] border border-[#cbd5e1] dark:border-slate-600 rounded text-[#141b26] dark:text-slate-100 focus:outline-none focus:border-[#0891b2]"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto py-1">
            {!lib ? (
              <div className="p-4 text-[12.5px] text-[#64748b] dark:text-slate-400">
                Load your Engine DJ database first to inspect playlists.
              </div>
            ) : (
              <>
                <div
                  onClick={() => {
                    if (!scanning) setSelectedPlaylistId('all');
                  }}
                  className={`flex items-center justify-between px-3 py-1.5 text-[12.5px] cursor-pointer border-b border-[#f1f5f9] dark:border-slate-800 ${
                    selectedPlaylistId === 'all'
                      ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100 font-semibold'
                      : 'hover:bg-[#f1f5f9] dark:hover:bg-slate-800/60 text-[#141b26] dark:text-slate-200'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Sparkles size={13} className="text-[#0891b2] dark:text-cyan-400 shrink-0" />
                    <span className="truncate">Entire Library Collection</span>
                  </div>
                  <span className="font-mono-num text-[11px] text-[#64748b] dark:text-slate-400 shrink-0">
                    {rows.length}
                  </span>
                </div>
                {renderTree(null, 0)}
              </>
            )}
          </div>
        </div>

        {/* Audit Scope & Scan Button */}
        <div className="bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-md p-3 flex flex-col gap-2 shadow-2xs shrink-0">
          <div className="text-[11px] font-bold tracking-wider uppercase text-[#4b586e] dark:text-slate-400">
            2. Verification Checks
          </div>
          <label className="flex items-start gap-2 text-[12px] text-[#141b26] dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={opts.checkBeatgrid}
              disabled={scanning}
              onChange={(e) =>
                setOpts((o) => ({ ...o, checkBeatgrid: e.target.checked }))
              }
              className="mt-0.5 accent-[#0891b2]"
            />
            <span>Verify Beatgrid BPM, Beat 1 kick phase &amp; Fluid tempo drift</span>
          </label>
          <label className="flex items-start gap-2 text-[12px] text-[#141b26] dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={opts.checkWaveform}
              disabled={scanning}
              onChange={(e) =>
                setOpts((o) => ({ ...o, checkWaveform: e.target.checked }))
              }
              className="mt-0.5 accent-[#0891b2]"
            />
            <span>Verify Overview Waveforms &amp; audio duration alignment</span>
          </label>
          <label className="flex items-start gap-2 text-[12px] text-[#141b26] dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={opts.defaultSnapCues}
              disabled={scanning}
              onChange={(e) =>
                setOpts((o) => ({ ...o, defaultSnapCues: e.target.checked }))
              }
              className="mt-0.5 accent-[#0891b2]"
            />
            <span>Offer to re-align existing Hot Cues onto fixed beatgrid</span>
          </label>

          {scanning ? (
            <div className="pt-1 space-y-1.5">
              <div className="flex items-center justify-between text-[11.5px] font-mono-num text-[#0c4a6e] dark:text-cyan-300">
                <span className="truncate pr-2">{scanProgress.detail}</span>
                <span>
                  {scanProgress.done}/{scanProgress.total}
                </span>
              </div>
              <div className="h-2 bg-[#e2e8f0] dark:bg-slate-700 rounded overflow-hidden">
                <div
                  className="h-full bg-[#0891b2] transition-all duration-75"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round(
                        (scanProgress.done / Math.max(1, scanProgress.total)) * 100
                      )
                    )}%`,
                  }}
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  cancelScanRef.current = true;
                }}
                className="w-full py-1.5 rounded bg-[#fee2e2] hover:bg-[#fecaca] dark:bg-red-950/60 dark:hover:bg-red-900/70 border border-[#fca5a5] dark:border-red-700 text-[#991b1b] dark:text-red-300 text-[12px] font-semibold cursor-pointer"
              >
                Stop Scan
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={!lib || targetTracks.length === 0}
              onClick={() => void handleStartScan()}
              className="mt-1 w-full py-2 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:opacity-45 text-white text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer shadow-xs transition-colors"
            >
              <Activity size={14} />
              Check Selected Playlist ({targetTracks.length})
            </button>
          )}
        </div>
      </div>

      {/* Right: Audit Report Table + Authorization + Before/After Waveform & Beatgrid Preview */}
      <div className="flex-1 min-w-0 flex flex-col gap-2 min-h-0 overflow-hidden">
        {/* Top Metrics & Authorization Action Strip */}
        <div className="bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-md px-3 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0 shadow-2xs">
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <span className="font-semibold text-[#141b26] dark:text-slate-100 truncate max-w-[260px]">
              {selectedPlaylistName}
            </span>
            {results.length > 0 && (
              <>
                <span className="px-2 py-0.5 rounded bg-[#f1f5f9] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 text-[#334155] dark:text-slate-300 font-mono-num">
                  Checked: {stats.total}
                </span>
                <span className="px-2 py-0.5 rounded bg-[#ecfdf5] dark:bg-emerald-950/50 border border-[#a7f3d0] dark:border-emerald-800 text-[#065f46] dark:text-emerald-300 font-mono-num">
                  OK: {stats.okRows}
                </span>
                <span
                  className={`px-2 py-0.5 rounded border font-mono-num font-semibold ${
                    stats.issuesRows > 0
                      ? 'bg-[#fef2f2] dark:bg-red-950/50 border-[#fca5a5] dark:border-red-800 text-[#991b1b] dark:text-red-300'
                      : 'bg-[#ecfdf5] dark:bg-emerald-950/50 border-[#a7f3d0] dark:border-emerald-800 text-[#065f46] dark:text-emerald-300'
                  }`}
                >
                  Issues: {stats.issuesRows}
                </span>
                {stats.missingAudio > 0 && (
                  <span
                    title="Tracks without audio attached are checked against m.db metadata only"
                    className="px-2 py-0.5 rounded bg-[#fffbeb] dark:bg-amber-950/50 border border-[#fde68a] dark:border-amber-800 text-[#92400e] dark:text-amber-300 font-mono-num"
                  >
                    DB-Only: {stats.missingAudio}
                  </span>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {results.length > 0 && (
              <>
                <div className="flex rounded border border-[#cbd5e1] dark:border-slate-600 overflow-hidden text-[11.5px]">
                  <button
                    type="button"
                    onClick={() => setFilterMode('issues')}
                    className={`px-2 py-1 cursor-pointer ${
                      filterMode === 'issues'
                        ? 'bg-[#0891b2] text-white font-semibold'
                        : 'bg-[#f8fafc] dark:bg-slate-800 text-[#4b586e] dark:text-slate-300 hover:bg-[#eef2f7] dark:hover:bg-slate-700'
                    }`}
                  >
                    Issues ({stats.issuesRows})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilterMode('all')}
                    className={`px-2 py-1 border-l border-[#cbd5e1] dark:border-slate-600 cursor-pointer ${
                      filterMode === 'all'
                        ? 'bg-[#0891b2] text-white font-semibold'
                        : 'bg-[#f8fafc] dark:bg-slate-800 text-[#4b586e] dark:text-slate-300 hover:bg-[#eef2f7] dark:hover:bg-slate-700'
                    }`}
                  >
                    All ({stats.total})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilterMode('ok')}
                    className={`px-2 py-1 border-l border-[#cbd5e1] dark:border-slate-600 cursor-pointer ${
                      filterMode === 'ok'
                        ? 'bg-[#0891b2] text-white font-semibold'
                        : 'bg-[#f8fafc] dark:bg-slate-800 text-[#4b586e] dark:text-slate-300 hover:bg-[#eef2f7] dark:hover:bg-slate-700'
                    }`}
                  >
                    Healthy ({stats.okRows})
                  </button>
                </div>

                <button
                  type="button"
                  disabled={scanning || stats.issuesRows === 0}
                  onClick={() => setAllAuthorized(true)}
                  className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[11.5px] text-[#141b26] dark:text-slate-100 disabled:opacity-40 cursor-pointer"
                >
                  Tick All Fixable
                </button>
                <button
                  type="button"
                  disabled={scanning || stats.authorizedCount === 0}
                  onClick={() => setAllAuthorized(false)}
                  className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[11.5px] text-[#4b586e] dark:text-slate-300 disabled:opacity-40 cursor-pointer"
                >
                  Clear
                </button>
              </>
            )}

            <button
              type="button"
              disabled={scanning || applying || stats.authorizedCount === 0}
              onClick={() => void handleAuthorizeAndApply()}
              className="px-3 py-1.5 rounded bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer shadow-2xs transition-colors whitespace-nowrap"
            >
              <ShieldCheck size={13} />
              Authorize &amp; Fix ({stats.authorizedCount})
            </button>
          </div>
        </div>

        {/* Review Table (Virtualized) */}
        <div className="flex-1 min-h-0 bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-md flex flex-col overflow-hidden shadow-2xs">
          <div className="grid grid-cols-[44px_34px_1.2fr_76px_118px_72px_1.5fr_92px] bg-[#eef2f7] dark:bg-[#1e293b] text-[#4b586e] dark:text-slate-300 text-[11.5px] font-semibold border-b border-[#d6deea] dark:border-slate-700 px-2.5 py-1.5 shrink-0">
            <div className="text-center">Auth</div>
            <div className="text-center">#</div>
            <div>Track / Artist</div>
            <div className="text-center">Source</div>
            <div className="text-right pr-2">BPM (Now→Fix)</div>
            <div className="text-right pr-2">Phase</div>
            <div>Detected Issues</div>
            <div className="text-center">Cues</div>
          </div>

          <div ref={auditListRef} className="flex-1 overflow-y-auto">
            {results.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center p-6 text-center text-[#5c687d] dark:text-slate-400 gap-2">
                <Wrench size={24} className="text-[#0891b2] dark:text-cyan-400" />
                <div className="text-[14px] font-semibold text-[#141b26] dark:text-slate-100">
                  Non-Destructive Beatgrid &amp; Waveform Audit
                </div>
                <p className="text-[12.5px] max-w-[500px]">
                  Choose any playlist on the left and click <strong>Check Selected Playlist</strong>. Nothing in Engine DJ is altered until you inspect the detected issues and authorize the corrections.
                </p>
              </div>
            ) : filteredResults.length === 0 ? (
              <div className="p-8 text-center text-[13px] text-[#059669] dark:text-emerald-400 font-medium flex items-center justify-center gap-2">
                <CheckCircle2 size={16} />
                No tracks match this filter — everything shown is healthy!
              </div>
            ) : (
              <div
                className="relative w-full"
                style={{ height: `${auditVirtualizer.getTotalSize()}px` }}
              >
                {auditVirtualizer.getVirtualItems().map((vRow) => {
                  const r = filteredResults[vRow.index];
                  if (!r) return null;
                  const isSelected = inspectedResult?.trackId === r.trackId;
                  const isRowPlaying = playingTrackId === r.trackId;
                  return (
                    <div
                      key={r.trackId}
                      onClick={() => {
                        setActiveTrackId(r.trackId);
                        if (r.canApplyFix) setCompareMode('proposed');
                      }}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: `${vRow.size}px`,
                        transform: `translateY(${vRow.start}px)`,
                      }}
                      className={`grid grid-cols-[44px_34px_1.2fr_76px_118px_72px_1.5fr_92px] items-center px-2.5 text-[12px] cursor-pointer transition-colors border-b border-[#e2e8f0] dark:border-slate-700/80 ${
                        isSelected
                          ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100'
                          : r.status === 'needs_fix'
                          ? 'bg-[#fffcfc] dark:bg-red-950/15 hover:bg-[#fef2f2]/60 dark:hover:bg-red-950/30 text-[#141b26] dark:text-slate-100'
                          : 'hover:bg-[#f8fafc] dark:hover:bg-slate-800/60 text-[#141b26] dark:text-slate-200'
                      }`}
                    >
                      {/* Auth checkbox */}
                      <div
                        className="flex justify-center"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleAuthorizeRow(r.trackId);
                        }}
                      >
                        {r.canApplyFix ? (
                          <input
                            type="checkbox"
                            checked={r.authorize}
                            onChange={() => {}}
                            title="Authorize fixing this track in m.db"
                            className="accent-[#059669] cursor-pointer"
                          />
                        ) : r.isBeatGridLocked ? (
                          <Lock
                            size={13}
                            className="text-[#d97706] dark:text-amber-400"
                            aria-label="Beatgrid locked in Engine DJ"
                          />
                        ) : r.status === 'ok' ? (
                          <CheckCircle2 size={14} className="text-[#059669] dark:text-emerald-400" />
                        ) : (
                          <AlertTriangle
                            size={14}
                            className="text-[#d97706] dark:text-amber-400"
                            aria-label="Audio required to verify or repair"
                          />
                        )}
                      </div>

                      <div className="text-center font-mono-num text-[#64748b] dark:text-slate-400">
                        {r.playlistOrder}
                      </div>

                      {/* Title / Artist + quick audition */}
                      <div className="min-w-0 pr-2 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const tr = rows.find((item) => item.id === r.trackId);
                            if (tr) onPlayTrack(tr);
                          }}
                          title="Audition track"
                          className={`w-5 h-5 rounded flex items-center justify-center shrink-0 border cursor-pointer ${
                            isRowPlaying
                              ? 'bg-[#0891b2] border-[#0891b2] text-white'
                              : 'bg-[#f8fafc] dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 hover:text-[#0891b2]'
                          }`}
                        >
                          <Play size={10} />
                        </button>
                        <div className="min-w-0">
                          <div className="truncate font-semibold">{r.title}</div>
                          {r.artist && (
                            <div className="truncate text-[10.5px] text-[#64748b] dark:text-slate-400">
                              {r.artist}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Audio verified / DB only */}
                      <div className="text-center">
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                            r.checkedWithAudio
                              ? 'bg-[#ecfdf5] dark:bg-emerald-950/50 border-[#a7f3d0] dark:border-emerald-800 text-[#065f46] dark:text-emerald-300'
                              : 'bg-[#fffbeb] dark:bg-amber-950/50 border-[#fde68a] dark:border-amber-800 text-[#92400e] dark:text-amber-300'
                          }`}
                        >
                          {r.checkedWithAudio ? 'Audio' : 'DB Only'}
                        </span>
                      </div>

                      {/* BPM Now -> Fix */}
                      <div className="text-right pr-2 font-mono-num text-[11.5px]">
                        {Math.abs(r.proposedBpm - r.currentBpm) >= 0.25 && r.canApplyFix ? (
                          <span>
                            <span className="text-[#dc2626] dark:text-red-400 line-through mr-1">
                              {r.currentBpm > 0 ? r.currentBpm.toFixed(1) : '?'}
                            </span>
                            <span className="text-[#059669] dark:text-emerald-400 font-semibold">
                              {r.proposedBpm.toFixed(1)}
                            </span>
                          </span>
                        ) : r.currentBpm > 0 ? (
                          <span>{r.currentBpm.toFixed(1)}</span>
                        ) : (
                          <span className="text-[#94a3b8] dark:text-slate-500">—</span>
                        )}
                      </div>

                      {/* Phase delta */}
                      <div className="text-right pr-2 font-mono-num text-[11.5px]">
                        {Math.abs(r.phaseDeltaMs) >= 18 ? (
                          <span className="text-[#dc2626] dark:text-red-400 font-semibold">
                            {r.phaseDeltaMs >= 0 ? `+${r.phaseDeltaMs}` : r.phaseDeltaMs}ms
                          </span>
                        ) : (
                          <span className="text-[#64748b] dark:text-slate-400">0ms</span>
                        )}
                      </div>

                      {/* Detected issues summary */}
                      <div className="min-w-0 pr-2 flex flex-wrap gap-1 items-center overflow-hidden">
                        {r.issues.length === 0 ? (
                          <span className="text-[11px] text-[#059669] dark:text-emerald-400 truncate">
                            {r.checkedWithAudio
                              ? 'Beatgrid & waveform accurate'
                              : 'DB structure OK (attach audio to verify kicks)'}
                          </span>
                        ) : (
                          r.issues.map((iss, idx) => (
                            <span
                              key={idx}
                              title={iss.detail}
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-medium border ${
                                iss.severity === 'error'
                                  ? 'bg-[#fef2f2] dark:bg-red-950/60 border-[#fca5a5] dark:border-red-800 text-[#991b1b] dark:text-red-300'
                                  : iss.severity === 'warn'
                                  ? 'bg-[#fffbeb] dark:bg-amber-950/60 border-[#fde68a] dark:border-amber-800 text-[#92400e] dark:text-amber-300'
                                  : 'bg-[#f1f5f9] dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#475569] dark:text-slate-300'
                              }`}
                            >
                              {iss.severity === 'error' && <XCircle size={10} />}
                              {iss.label}
                            </span>
                          ))
                        )}
                        {r.isBeatGridLocked && onUnlockTrackGrid && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void onUnlockTrackGrid(r.trackId);
                            }}
                            title="Unlock beatgrid in m.db so you can re-scan and repair it"
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#0c4a6e] dark:text-cyan-300 cursor-pointer"
                          >
                            <Unlock size={9} />
                            Unlock
                          </button>
                        )}
                      </div>

                      {/* Optional Cue re-alignment toggle */}
                      <div
                        className="text-center"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSnapCuesRow(r.trackId);
                        }}
                      >
                        {r.proposedQuickCuesBlob ? (
                          <label
                            className="inline-flex items-center gap-1 text-[10.5px] text-[#0c4a6e] dark:text-cyan-300 cursor-pointer"
                            title={`Snap ${r.cueCount} existing cues onto fixed beatgrid`}
                          >
                            <input
                              type="checkbox"
                              checked={r.authorizeSnapCues}
                              onChange={() => {}}
                              className="accent-[#0891b2]"
                            />
                            <span>Fix {r.cueCount}</span>
                          </label>
                        ) : r.cueCount > 0 ? (
                          <span className="text-[10.5px] text-[#64748b] dark:text-slate-400 font-mono-num">
                            {r.cueCount} OK
                          </span>
                        ) : (
                          <span className="text-[10.5px] text-[#94a3b8] dark:text-slate-500">—</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Bottom Before / Proposed Waveform & Beatgrid Visual Inspector */}
        {inspectedResult && (
          <div className="bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-md p-2.5 shrink-0 shadow-2xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-bold text-[#141b26] dark:text-slate-100 truncate">
                  {inspectedResult.title}
                </span>
                <span className="text-[11px] font-mono-num text-[#4b586e] dark:text-slate-400">
                  Current: Beat 1 @ {inspectedResult.currentOriginMs}ms ·{' '}
                  {inspectedResult.currentBpm.toFixed(2)} BPM ·{' '}
                  {fmtTime(inspectedResult.currentDurationSec * 1000)}
                </span>
                {inspectedResult.canApplyFix && (
                  <span className="text-[11px] font-mono-num text-[#059669] dark:text-emerald-400 font-semibold">
                    → Proposed: Beat 1 @ {inspectedResult.proposedOriginMs}ms ·{' '}
                    {inspectedResult.proposedBpm.toFixed(2)} BPM ·{' '}
                    {fmtTime(inspectedResult.proposedDurationSec * 1000)}
                  </span>
                )}
              </div>

              {inspectedResult.canApplyFix && (
                <div className="flex rounded border border-[#cbd5e1] dark:border-slate-600 overflow-hidden text-[11px] shrink-0">
                  <button
                    type="button"
                    onClick={() => setCompareMode('before')}
                    className={`px-2.5 py-0.5 cursor-pointer ${
                      compareMode === 'before'
                        ? 'bg-[#334155] text-white font-semibold'
                        : 'bg-[#f8fafc] dark:bg-slate-800 text-[#4b586e] dark:text-slate-300 hover:bg-[#eef2f7] dark:hover:bg-slate-700'
                    }`}
                  >
                    Before (Current m.db)
                  </button>
                  <button
                    type="button"
                    onClick={() => setCompareMode('proposed')}
                    className={`px-2.5 py-0.5 border-l border-[#cbd5e1] dark:border-slate-600 cursor-pointer ${
                      compareMode === 'proposed'
                        ? 'bg-[#059669] text-white font-semibold'
                        : 'bg-[#f8fafc] dark:bg-slate-800 text-[#4b586e] dark:text-slate-300 hover:bg-[#eef2f7] dark:hover:bg-slate-700'
                    }`}
                  >
                    After (Proposed Fix)
                  </button>
                </div>
              )}
            </div>

            {inspectedResult.issues.length > 0 && (
              <div className="flex flex-wrap gap-2 text-[11px] text-[#4b586e] dark:text-slate-300 bg-[#f8fafc] dark:bg-[#0d1522] border border-[#e2e8f0] dark:border-slate-700 rounded px-2.5 py-1">
                {inspectedResult.issues.map((iss, idx) => (
                  <span key={idx}>
                    <strong className="text-[#141b26] dark:text-slate-100">{iss.label}:</strong> {iss.detail}
                    {idx + 1 < inspectedResult.issues.length ? ' · ' : ''}
                  </span>
                ))}
              </div>
            )}

            <CueCanvas
              cues={
                compareMode === 'proposed' &&
                inspectedResult.authorizeSnapCues &&
                inspectedResult.proposedCues
                  ? inspectedResult.proposedCues
                  : inspectedResult.cues
              }
              total={
                compareMode === 'before'
                  ? inspectedResult.currentDurationSec || inspectedResult.proposedDurationSec
                  : inspectedResult.proposedDurationSec || inspectedResult.currentDurationSec
              }
              bars={
                compareMode === 'before'
                  ? inspectedResult.beforeCueBars
                  : inspectedResult.proposedCueBars
              }
              beat={
                compareMode === 'before'
                  ? inspectedResult.beforeBeat
                  : inspectedResult.proposedBeat
              }
              bands={
                compareMode === 'before'
                  ? inspectedResult.beforeBands
                  : inspectedResult.proposedBands
              }
              fluidInfo={
                compareMode === 'before'
                  ? inspectedResult.beforeInfo
                  : inspectedResult.proposedInfo
              }
              waveformTheme={cfg?.waveform_theme}
              showCueBars={cfg?.show_cue_bars}
              gridLocked={inspectedResult.isBeatGridLocked}
              bgClass="bg-[#f8fafc] dark:bg-[#0d1522]"
              playheadSec={
                playingTrackId === inspectedResult.trackId ? playPosMs / 1000 : null
              }
              message={
                compareMode === 'before' && !inspectedResult.beforeBands
                  ? 'No overview waveform stored in m.db — switch to After (Proposed Fix) to preview rebuilt audio waveform'
                  : inspectedResult.checkedWithAudio
                  ? 'Beatgrid bar lines overlaid on audio waveform — click anywhere to audition'
                  : 'Attach audio folder to verify kick transients & rebuild waveforms'
              }
              onSeek={(secs) => {
                const tr = rows.find((item) => item.id === inspectedResult.trackId);
                if (tr) onPlayTrack(tr, secs);
              }}
              onCueClick={(secs) => {
                const tr = rows.find((item) => item.id === inspectedResult.trackId);
                if (tr) onPlayTrack(tr, secs);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
};
