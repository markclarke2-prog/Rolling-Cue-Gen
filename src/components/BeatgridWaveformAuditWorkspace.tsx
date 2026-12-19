import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileAudio,
  Folder,
  FolderOpen,
  Globe,
  ListMusic,
  Lock,
  MinusSquare,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Unlock,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import {
  AuditOptions,
  AuditTrackResult,
  applyAuthorizedAuditFixesAsync,
  auditPlaylistTracks,
  buildOctaveBpmOverrideResult,
  buildWebBpmOverrideResult,
} from '../core/beatgridWaveformAudit';
import * as autocue from '../core/autocue';
import { fluidBeatToSample, inspectBeatgrid } from '../core/djayPro';
import * as energy from '../core/energy';
import {
  decodeBeatData,
  decodeOverviewWaveformData,
  decodeQuickCues,
  decodeTrackData,
  type EngineLibrary,
  type PlaylistRow,
  type TrackRow,
} from '../core/engineLib';
import { fmtTime, keyName, type AudioSourceMap, type CuePreviewTuple } from '../core/planRunner';
import type { AppSettings } from '../core/settingsStore';
import { CueCanvas } from './CueCanvas';
import { infoTip } from './InfoTooltip';
import { MarqueeSelectionBox } from './MarqueeSelectionBox';
import { WorkspaceProgressBar } from './WorkspaceProgressBar';
import { useDragSweepList, useVirtualizedMarqueeSelect } from '../core/useMouseBulkSelect';
import {
  clearCheckedPlaylists,
  loadCheckedPlaylists,
  loadWebBpmSearchEnabled,
  saveCheckedPlaylists,
  saveWebBpmSearchEnabled,
  type CheckedPlaylistMap,
} from '../core/checkedPlaylistsStore';

interface BeatgridWaveformAuditWorkspaceProps {
  isActive?: boolean;
  lib: EngineLibrary | null;
  rows: TrackRow[];
  playlists: PlaylistRow[];
  currentList: number | null;
  cfg?: AppSettings;
  audioSources: AudioSourceMap;
  audioRevision?: number;
  playingTrackId: number | null;
  playPosMs: number;
  onPlayTrack: (track: TrackRow, seekSec?: number) => void;
  onUnlockTrackGrid?: (trackId: number) => void | Promise<void>;
  onUnlockTrackGrids?: (trackIds: number[]) => void | Promise<void>;
  onBindAudioFiles?: (
    files: File[],
    targetTrackIds?: number[]
  ) => { filesLoaded: number; matchedTrackIds: number[] };
  onFixesApplied: (summary: {
    updatedTracks: number;
    beatGridsFixed: number;
    waveformsFixed: number;
    lengthsSynced: number;
    cuesRealigned: number;
    keysFixed?: number;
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

function trackApproxDurationSec(t: TrackRow): number {
  if (!t.length || t.length <= 0) return 0;
  return t.length > 1e5 ? t.length / 1e7 : t.length;
}

export const BeatgridWaveformAuditWorkspace: React.FC<
  BeatgridWaveformAuditWorkspaceProps
> = ({
  isActive = true,
  lib,
  rows,
  playlists,
  currentList,
  cfg,
  audioSources,
  audioRevision = 0,
  playingTrackId,
  playPosMs,
  onPlayTrack,
  onUnlockTrackGrid,
  onUnlockTrackGrids,
  onBindAudioFiles,
  onFixesApplied,
  onStatus,
  onAlert,
  onConfirm,
}) => {
  const [selectAllLibrary, setSelectAllLibrary] = useState<boolean>(() => currentList === null);
  const [selectedPlaylistIds, setSelectedPlaylistIds] = useState<Set<number>>(() =>
    currentList !== null ? new Set([currentList]) : new Set()
  );
  const lastPlaylistAnchorRef = useRef<number | null>(currentList);
  const [playlistFilter, setPlaylistFilter] = useState<string>('');
  const [trackFilter, setTrackFilter] = useState<string>('');
  const [expandedFolders, setExpandedFolders] = useState<Set<number>>(() => new Set());
  const [opts, setOpts] = useState<AuditOptions>(() => ({
    checkBeatgrid: true,
    checkWaveform: true,
    checkKey: true,
    checkLoudness: true,
    defaultSnapCues: false,
    searchWebBpm: loadWebBpmSearchEnabled(),
  }));
  const [checkedPlaylists, setCheckedPlaylists] = useState<CheckedPlaylistMap>(() =>
    loadCheckedPlaylists('audit', lib?.dbPath)
  );

  const webBpmEnabled = opts.searchWebBpm !== false;
  const setWebBpmEnabled = (enabled: boolean) => {
    saveWebBpmSearchEnabled(enabled);
    setOpts((o) => ({ ...o, searchWebBpm: enabled }));
    onStatus(
      enabled
        ? 'Web Original BPM Search turned ON — BPM checks will verify against online DJ databases.'
        : 'Web Original BPM Search turned OFF — BPM checks will use local audio & database analysis only.'
    );
  };

  // Track checkboxes (usable both BEFORE scanning and AFTER scanning for files, checks, unlocks, fixes)
  const [checkedIds, setCheckedIds] = useState<Set<number>>(() => new Set());
  const lastCheckAnchorRef = useRef<number | null>(null);
  const headerCheckboxRef = useRef<HTMLInputElement | null>(null);
  const lastAuthAnchorRef = useRef<number | null>(null);
  const fixHeaderCheckboxRef = useRef<HTMLInputElement | null>(null);

  // Audio file / folder attachment refs
  const fileAttachInputRef = useRef<HTMLInputElement | null>(null);
  const folderAttachInputRef = useRef<HTMLInputElement | null>(null);
  const pendingAttachTargetsRef = useRef<number[] | undefined>(undefined);

  const [scanning, setScanning] = useState<boolean>(false);
  const [scanProgress, setScanProgress] = useState<{
    done: number;
    total: number;
    detail: string;
  }>({ done: 0, total: 0, detail: '' });
  const cancelScanRef = useRef<boolean>(false);

  const [results, setResults] = useState<AuditTrackResult[]>([]);
  const [filterMode, setFilterMode] = useState<'issues' | 'all' | 'ok'>('issues');
  const [preScanTrackId, setPreScanTrackId] = useState<number | null>(null);
  const [activeTrackId, setActiveTrackId] = useState<number | null>(null);
  const [inspectorHidden, setInspectorHidden] = useState<boolean>(false);
  const [compareMode, setCompareMode] = useState<'proposed' | 'before'>('proposed');
  const [applying, setApplying] = useState<boolean>(false);
  const [applyProgress, setApplyProgress] = useState<{
    done: number;
    total: number;
    detail: string;
  }>({ done: 0, total: 0, detail: '' });

  // Reset stale audit state only when a completely different Engine DJ database is opened
  const prevLibRef = useRef(lib);
  const prevCurrentListRef = useRef(currentList);
  useEffect(() => {
    if (prevLibRef.current !== lib) {
      prevLibRef.current = lib;
      prevCurrentListRef.current = currentList;
      cancelScanRef.current = true;
      setScanning(false);
      setResults([]);
      setCheckedIds(new Set());
      setActiveTrackId(null);
      setPreScanTrackId(null);
      setSelectAllLibrary(currentList === null);
      setSelectedPlaylistIds(currentList !== null ? new Set([currentList]) : new Set());
      lastPlaylistAnchorRef.current = currentList;
      setCheckedPlaylists(loadCheckedPlaylists('audit', lib?.dbPath));
      return;
    }
    if (
      prevCurrentListRef.current !== currentList &&
      currentList !== null &&
      results.length === 0 &&
      !scanning
    ) {
      prevCurrentListRef.current = currentList;
      setSelectAllLibrary(false);
      setSelectedPlaylistIds(new Set([currentList]));
      lastPlaylistAnchorRef.current = currentList;
    }
  }, [lib, currentList, results.length, scanning]);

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

  const playlistById = useMemo(() => {
    const map = new Map<number, PlaylistRow>();
    for (const p of playlists) map.set(p.id, p);
    return map;
  }, [playlists]);

  const getDescendantPlaylistIds = (rootId: number): number[] => {
    const out = [rootId];
    const stack = [rootId];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const child of playlistsByParent.get(cur) || []) {
        out.push(child.id);
        stack.push(child.id);
      }
    }
    return out;
  };

  const rowsById = useMemo(() => {
    const map = new Map<number, TrackRow>();
    for (const r of rows) map.set(r.id, r);
    return map;
  }, [rows]);

  const targetTracks = useMemo(() => {
    if (!lib) return [] as TrackRow[];
    if (selectAllLibrary) return rows;
    if (selectedPlaylistIds.size === 0) return [] as TrackRow[];
    const ids = lib.playlistTrackIdsRecursive(Array.from(selectedPlaylistIds));
    const seen = new Set<number>();
    const out: TrackRow[] = [];
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const tr = rowsById.get(id);
      if (tr) out.push(tr);
    }
    return out;
  }, [lib, rows, rowsById, selectAllLibrary, selectedPlaylistIds]);

  const selectedPlaylistTitles = useMemo(() => {
    if (selectAllLibrary) return [];
    const titles: string[] = [];
    for (const p of playlists) {
      if (selectedPlaylistIds.has(p.id)) titles.push(p.title);
    }
    return titles;
  }, [playlists, selectAllLibrary, selectedPlaylistIds]);

  const selectedPlaylistName = useMemo(() => {
    if (selectAllLibrary) return `All Collection Tracks (${rows.length})`;
    if (selectedPlaylistIds.size === 0) return 'No Playlists Selected (0)';
    if (selectedPlaylistIds.size === 1) {
      const onlyId = Array.from(selectedPlaylistIds)[0];
      const pl = playlistById.get(onlyId);
      return pl ? `${pl.title} (${targetTracks.length})` : `1 Playlist (${targetTracks.length})`;
    }
    const firstTitle = selectedPlaylistTitles[0] || 'Playlists';
    return `${firstTitle} + ${selectedPlaylistIds.size - 1} more (${targetTracks.length} unique)`;
  }, [
    selectAllLibrary,
    rows.length,
    selectedPlaylistIds,
    playlistById,
    targetTracks.length,
    selectedPlaylistTitles,
  ]);

  // Track-level DB info + audio readiness (reactive to audioRevision)
  const trackReadyMap = useMemo(() => {
    const map = new Map<number, boolean>();
    for (const t of targetTracks) {
      map.set(t.id, Boolean(audioSources.getAudioForTrack(t)));
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetTracks, audioSources, audioRevision]);

  const filteredPreScanTracks = useMemo(() => {
    const q = trackFilter.trim().toLowerCase();
    if (!q) return targetTracks;
    return targetTracks.filter((t) => {
      const hasAud = trackReadyMap.get(t.id) ?? false;
      if (q === 'db only' || q === 'missing audio' || q === 'no audio') return !hasAud;
      if (q === 'audio' || q === 'audio ready') return hasAud;
      if (q === 'locked') return Boolean(t.isBeatGridLocked);
      return (
        (t.title || '').toLowerCase().includes(q) ||
        (t.artist || '').toLowerCase().includes(q) ||
        (t.filename || '').toLowerCase().includes(q) ||
        (t.path || '').toLowerCase().includes(q)
      );
    });
  }, [targetTracks, trackFilter, trackReadyMap]);

  const stats = useMemo(() => {
    const total = results.length;
    const issuesRows = results.filter((r) => r.status === 'needs_fix').length;
    const okRows = results.filter((r) => r.status === 'ok').length;
    const missingAudio = results.filter((r) => !r.checkedWithAudio).length;
    const authorizedCount = results.filter((r) => r.authorize && r.canApplyFix).length;
    return { total, issuesRows, okRows, missingAudio, authorizedCount };
  }, [results]);

  const filteredResults = useMemo(() => {
    const base =
      filterMode === 'issues'
        ? results.filter((r) => r.status === 'needs_fix')
        : filterMode === 'ok'
        ? results.filter((r) => r.status === 'ok')
        : results;

    const q = trackFilter.trim().toLowerCase();
    if (!q) return base;
    return base.filter((r) => {
      const liveAudio =
        r.checkedWithAudio || (rowsById.get(r.trackId) ? Boolean(trackReadyMap.get(r.trackId)) : false);
      if (q === 'db only' || q === 'missing audio' || q === 'no audio') return !liveAudio;
      if (q === 'audio' || q === 'audio ready') return liveAudio;
      if (q === 'locked') return r.isBeatGridLocked;
      return (
        r.title.toLowerCase().includes(q) ||
        r.artist.toLowerCase().includes(q) ||
        r.issues.some((iss) => iss.label.toLowerCase().includes(q))
      );
    });
  }, [results, filterMode, trackFilter, rowsById, trackReadyMap]);

  const visibleRowIds = useMemo(
    () =>
      results.length > 0
        ? filteredResults.map((r) => r.trackId)
        : filteredPreScanTracks.map((t) => t.id),
    [results.length, filteredResults, filteredPreScanTracks]
  );

  const checkedInPlaylistIds = useMemo(() => {
    const valid = new Set(targetTracks.map((t) => t.id));
    return Array.from(checkedIds).filter((id) => valid.has(id));
  }, [checkedIds, targetTracks]);

  const checkedVisibleCount = useMemo(
    () => visibleRowIds.filter((id) => checkedIds.has(id)).length,
    [visibleRowIds, checkedIds]
  );

  const allVisibleChecked =
    visibleRowIds.length > 0 && checkedVisibleCount === visibleRowIds.length;
  const someVisibleChecked =
    checkedVisibleCount > 0 && checkedVisibleCount < visibleRowIds.length;

  useEffect(() => {
    if (headerCheckboxRef.current) {
      headerCheckboxRef.current.indeterminate = someVisibleChecked;
    }
  }, [someVisibleChecked]);

  // Fix-column master bulk checkbox state across currently visible fixable rows
  const visibleFixableRows = useMemo(
    () => filteredResults.filter((r) => r.canApplyFix),
    [filteredResults]
  );
  const visibleAuthorizedCount = useMemo(
    () => visibleFixableRows.filter((r) => r.authorize).length,
    [visibleFixableRows]
  );
  const allVisibleFixAuthorized =
    visibleFixableRows.length > 0 && visibleAuthorizedCount === visibleFixableRows.length;
  const someVisibleFixAuthorized =
    visibleAuthorizedCount > 0 && visibleAuthorizedCount < visibleFixableRows.length;

  useEffect(() => {
    if (fixHeaderCheckboxRef.current) {
      fixHeaderCheckboxRef.current.indeterminate = someVisibleFixAuthorized;
    }
  }, [someVisibleFixAuthorized]);

  // Keyboard bulk-select shortcuts (Ctrl/Cmd+A selects all visible tracks; Escape clears selection)
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isInput) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && visibleRowIds.length > 0) {
        e.preventDefault();
        setCheckedIds(new Set(visibleRowIds));
        onStatus(`Bulk selected all ${visibleRowIds.length} visible track(s).`);
      } else if (e.key === 'Escape' && checkedIds.size > 0) {
        setCheckedIds(new Set());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, visibleRowIds, checkedIds.size, onStatus]);

  const checkedLockedIds = useMemo(() => {
    return checkedInPlaylistIds.filter((id) => {
      const tr = rowsById.get(id);
      const res = results.find((r) => r.trackId === id);
      return Boolean(res ? res.isBeatGridLocked : tr?.isBeatGridLocked);
    });
  }, [checkedInPlaylistIds, rowsById, results]);

  const auditListRef = useRef<HTMLDivElement | null>(null);
  const auditVirtualizer = useVirtualizer({
    count: results.length > 0 ? filteredResults.length : filteredPreScanTracks.length,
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

  // Pre-scan live DB preview when clicking any track before scanning
  const preScanInspector = useMemo(() => {
    if (results.length > 0 || !lib) return null;
    const t =
      (preScanTrackId !== null && rowsById.get(preScanTrackId)) ||
      filteredPreScanTracks[0] ||
      targetTracks[0] ||
      null;
    if (!t) return null;

    const pd = lib.performanceData(t.id);
    const beat = pd?.beatData?.length ? decodeBeatData(pd.beatData) : null;
    const usableBeat = Boolean(beat && beat.grid && beat.grid.length >= 2);
    const info = inspectBeatgrid(beat);
    const td = pd?.trackData ? decodeTrackData(pd.trackData) : null;
    const sr =
      (beat?.sample_rate && beat.sample_rate > 0 ? beat.sample_rate : td?.sample_rate) ||
      t.sample_rate ||
      44100;
    const bdDur = beat && beat.length > 0 ? beat.length / sr : 0;
    const tdDur = td && td.length > 0 ? td.length / (td.sample_rate || sr) : 0;
    const dur = bdDur || tdDur || trackApproxDurationSec(t);
    const originMs = usableBeat && beat ? Math.round((fluidBeatToSample(beat, 0) / sr) * 1000) : 0;
    const bpm = info.avgBpm > 0 ? info.avgBpm : t.bpmAnalyzed || 0;

    const cacheKey = `track_${t.id}_${t.path}`;
    const audioBands = energy.bandsForTrack(cacheKey) || null;
    const decodedOverview = pd?.overviewWaveFormData
      ? decodeOverviewWaveformData(pd.overviewWaveFormData)
      : null;
    const dbBands = decodedOverview ? energy.bandsFromOverviewWaveform(decodedOverview, sr, dur) : null;

    const cues: CuePreviewTuple[] = [];
    const bars: (number | null)[] = [];
    if (pd?.quickCues) {
      try {
        const decodedCues = decodeQuickCues(pd.quickCues);
        const items: { tuple: CuePreviewTuple; bar: number | null }[] = [];
        for (const c of decodedCues.cues) {
          if (c.pos === undefined || c.pos === null || c.pos < 0) continue;
          const rgba: [number, number, number, number] =
            c.colour && c.colour.length === 4
              ? [c.colour[0], c.colour[1], c.colour[2], c.colour[3]]
              : [0xff, 0xea, 0xc5, 0x32];
          const bar = beat && beat.grid.length >= 2 ? autocue.barNumberForPos(beat, c.pos) : null;
          items.push({ tuple: [c.label || '', c.pos / sr, rgba, 0], bar });
        }
        items.sort((a, b) => a.tuple[1] - b.tuple[1]);
        for (const it of items) {
          cues.push(it.tuple);
          bars.push(it.bar);
        }
      } catch {
        // ignore invalid cue blob
      }
    }

    return {
      track: t,
      hasAudio: trackReadyMap.get(t.id) ?? false,
      beat,
      info,
      bands: audioBands || dbBands,
      cues,
      bars,
      total: dur,
      bpm,
      originMs,
    };
  }, [results.length, lib, preScanTrackId, rowsById, filteredPreScanTracks, targetTracks, trackReadyMap, audioRevision]);

  const toggleCheckedTrack = (trackId: number, shiftKey = false) => {
    const idx = visibleRowIds.indexOf(trackId);
    if (shiftKey && lastCheckAnchorRef.current !== null && idx >= 0) {
      const anchorIdx = visibleRowIds.indexOf(lastCheckAnchorRef.current);
      if (anchorIdx >= 0) {
        const lo = Math.min(anchorIdx, idx);
        const hi = Math.max(anchorIdx, idx);
        const targetState = !checkedIds.has(trackId);
        setCheckedIds((prev) => {
          const next = new Set(prev);
          for (let i = lo; i <= hi; i++) {
            const id = visibleRowIds[i];
            if (targetState) next.add(id);
            else next.delete(id);
          }
          return next;
        });
        lastCheckAnchorRef.current = trackId;
        return;
      }
    }
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(trackId)) next.delete(trackId);
      else next.add(trackId);
      return next;
    });
    lastCheckAnchorRef.current = trackId;
  };

  const toggleAllVisibleChecked = () => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleChecked) {
        for (const id of visibleRowIds) next.delete(id);
      } else {
        for (const id of visibleRowIds) next.add(id);
      }
      return next;
    });
  };

  const tickMissingAudioVisible = () => {
    const missingIds = visibleRowIds.filter((id) => {
      const tr = rowsById.get(id);
      if (!tr) return false;
      const res = results.find((r) => r.trackId === id);
      const hasAud = res ? res.checkedWithAudio || trackReadyMap.get(id) : trackReadyMap.get(id);
      return !hasAud;
    });
    setCheckedIds((prev) => {
      const next = new Set(prev);
      for (const id of missingIds) next.add(id);
      return next;
    });
    onStatus(
      missingIds.length > 0
        ? `Ticked ${missingIds.length} track(s) waiting for audio files.`
        : 'All visible tracks already have audio attached.'
    );
  };

  const tickHalfBpmVisible = () => {
    const lowIds =
      results.length > 0
        ? filteredResults
            .filter((r) => r.currentBpm >= 40 && r.currentBpm < 88)
            .map((r) => r.trackId)
        : filteredPreScanTracks
            .filter((t) => (t.bpmAnalyzed || 0) >= 40 && (t.bpmAnalyzed || 0) < 88)
            .map((t) => t.id);
    setCheckedIds(new Set(lowIds));
    onStatus(
      lowIds.length > 0
        ? `Bulk selected ${lowIds.length} track(s) under 88 BPM (potential halved BPMs).`
        : 'No visible tracks under 88 BPM found.'
    );
  };

  const selectIssueRowsVisible = () => {
    const issueIds = filteredResults
      .filter((r) => r.status === 'needs_fix' || r.canApplyFix)
      .map((r) => r.trackId);
    setCheckedIds(new Set(issueIds));
    onStatus(
      issueIds.length > 0
        ? `Bulk selected ${issueIds.length} track(s) with detected issues.`
        : 'No visible issue tracks found.'
    );
  };

  const invertVisibleSelection = () => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      for (const id of visibleRowIds) {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  const markPlaylistsCheckedFromResults = (
    auditOut: AuditTrackResult[],
    mode: 'audit' | 'bpm' | 'fixed',
    isFullScope: boolean
  ) => {
    if (!lib || !auditOut.length || !isFullScope) return;
    const byId = new Map(auditOut.map((r) => [r.trackId, r]));
    setCheckedPlaylists((prev) => {
      const next: CheckedPlaylistMap = { ...prev };
      const now = Date.now();
      if (selectAllLibrary) {
        const issueCount = auditOut.filter((r) => r.status === 'needs_fix').length;
        next['__all__'] = {
          checkedAt: now,
          status: issueCount > 0 ? 'issues' : mode === 'fixed' ? 'fixed' : 'ok',
          issueCount,
          trackCount: auditOut.length,
          mode,
        };
      } else {
        for (const plId of selectedPlaylistIds) {
          const plTrackIds = lib.playlistTrackIdsRecursive([plId]);
          const matched = plTrackIds
            .map((tid) => byId.get(tid))
            .filter((r): r is AuditTrackResult => Boolean(r));
          if (plTrackIds.length > 0 && matched.length === 0) continue;
          const issueCount = matched.filter((r) => r.status === 'needs_fix').length;
          next[String(plId)] = {
            checkedAt: now,
            status: issueCount > 0 ? 'issues' : mode === 'fixed' ? 'fixed' : 'ok',
            issueCount,
            trackCount: matched.length || plTrackIds.length,
            mode,
          };
        }
      }
      saveCheckedPlaylists('audit', lib.dbPath, next);
      return next;
    });
  };

  const handleClearCheckedPlaylists = () => {
    setCheckedPlaylists(clearCheckedPlaylists('audit', lib?.dbPath));
    onStatus('Cleared checked playlist highlights for Beatgrid & Waveform Audit.');
  };

  const handleStartBpmRestoreScan = async (explicitIds?: number[], forceWebRefresh = false) => {
    if (!lib) {
      onAlert('BPM Check & Restore', 'Load your Engine DJ database first.', 'warning');
      return;
    }
    const scanList =
      explicitIds && explicitIds.length > 0
        ? targetTracks.filter((t) => explicitIds.includes(t.id))
        : checkedInPlaylistIds.length > 0
        ? targetTracks.filter((t) => checkedIds.has(t.id))
        : targetTracks;

    if (!scanList.length) {
      onAlert('No Tracks Selected', 'Select a playlist or tick tracks to check BPM.', 'info');
      return;
    }

    const isSubsetReScan =
      Boolean(explicitIds && explicitIds.length > 0) ||
      (results.length > 0 && checkedInPlaylistIds.length > 0);
    const isFullScope =
      !(explicitIds && explicitIds.length > 0) && checkedInPlaylistIds.length === 0;
    const useWebSearch = opts.searchWebBpm !== false;

    setScanning(true);
    cancelScanRef.current = false;
    setScanProgress({
      done: 0,
      total: scanList.length,
      detail: useWebSearch
        ? 'Checking audio beatgrid & searching web for original BPM...'
        : 'Analyzing audio tempo & detecting half/double BPMs (Web BPM OFF)...',
    });
    onStatus(
      `Checking BPM across ${scanList.length} track(s) in ${selectedPlaylistName}${
        useWebSearch ? ' (audio + web original BPM)' : ' (audio only, web BPM off)'
      }...`
    );

    try {
      const auditOut = await auditPlaylistTracks(
        lib,
        scanList,
        {
          checkBeatgrid: true,
          checkWaveform: false,
          checkKey: false,
          checkLoudness: false,
          defaultSnapCues: opts.defaultSnapCues,
          respectBeatgridLock: cfg ? cfg.respect_beatgrid_lock !== false : true,
          bpmRestoreOnly: true,
          searchWebBpm: useWebSearch,
          forceWebBpmRefresh: useWebSearch && forceWebRefresh,
        },
        audioSources,
        (done, total, detail) => setScanProgress({ done, total, detail }),
        () => cancelScanRef.current
      );

      if (!cancelScanRef.current) {
        markPlaylistsCheckedFromResults(auditOut, 'bpm', isFullScope);
      }

      if (isSubsetReScan && results.length > 0) {
        const byId = new Map(auditOut.map((r) => [r.trackId, r]));
        setResults((prev) => {
          const updated = prev.map((r) => byId.get(r.trackId) || r);
          const existingIds = new Set(prev.map((r) => r.trackId));
          for (const nr of auditOut) {
            if (!existingIds.has(nr.trackId)) updated.push(nr);
          }
          return updated;
        });
        if (auditOut.length === 1) {
          setActiveTrackId(auditOut[0].trackId);
          setInspectorHidden(false);
          if (auditOut[0].canApplyFix) setCompareMode('proposed');
        }
      } else {
        setResults(auditOut);
        const anyIssues = auditOut.filter((r) => r.status === 'needs_fix');
        if (anyIssues.length > 0) {
          setFilterMode('issues');
          setActiveTrackId(anyIssues[0].trackId);
          setCompareMode('proposed');
        } else {
          setFilterMode('all');
          setActiveTrackId(auditOut[0]?.trackId ?? null);
        }
      }

      const halfCount = auditOut.filter((r) =>
        r.issues.some((i) => i.kind === 'half_bpm_error')
      ).length;
      const webMatched = auditOut.filter((r) => r.webBpm?.found).length;
      const firstWebErr = auditOut.find((r) => r.webBpm?.error)?.webBpm?.error;
      const bpmIssues = auditOut.filter((r) => r.canApplyFix).length;
      onStatus(
        cancelScanRef.current
          ? `BPM check stopped after ${auditOut.length} track(s).`
          : bpmIssues > 0
          ? `BPM Check ready: ${bpmIssues} track(s) need BPM correction (${halfCount} half-BPM${
              webMatched > 0 ? `, ${webMatched} web-verified` : ''
            }). Review & click Authorize & Fix.`
          : firstWebErr && webMatched === 0
          ? `BPM check finished (${auditOut.length} track(s)); web lookup note: ${firstWebErr}`
          : `BPM check complete: all ${auditOut.length} track(s) match their original BPM${
              webMatched > 0 ? ` (${webMatched} web-verified)` : ''
            }.`
      );
    } finally {
      setScanning(false);
    }
  };

  const handleApplyWebBpm = async (trackId: number) => {
    if (!lib || scanning || applying) return;
    const existing = results.find((r) => r.trackId === trackId);
    const track = rowsById.get(trackId);
    if (!existing?.webBpm?.found || !existing.webBpm.bpm || !track) return;
    const respectLock = cfg ? cfg.respect_beatgrid_lock !== false : true;

    let audioBuffer: AudioBuffer | undefined;
    try {
      const src = audioSources.resolveAudioForTrack
        ? await audioSources.resolveAudioForTrack(track)
        : audioSources.getAudioForTrack(track);
      if (src?.buffer) {
        audioBuffer = src.buffer;
      } else if (src?.blob) {
        audioBuffer = await energy.decodeAudioBlob(src.blob);
      }
    } catch {
      // fall back to DB-anchored beatgrid if audio decode fails
    }

    const next = buildWebBpmOverrideResult(
      lib,
      track,
      existing.webBpm,
      existing,
      existing.playlistOrder,
      {
        respectBeatgridLock: respectLock,
        hasAudio: existing.hasAudio || Boolean(audioBuffer),
        defaultSnapCues: opts.defaultSnapCues,
        forceApply: true,
        audioBuffer,
      }
    );
    setResults((prev) => prev.map((r) => (r.trackId === trackId ? next : r)));
    setCompareMode('proposed');
    onStatus(
      `Staged Web Original BPM (${next.proposedBpm.toFixed(2)} BPM${
        audioBuffer ? ', phase-locked to audio kicks' : ''
      }) for "${track.title || track.filename}". Click Authorize & Fix to save to m.db.`
    );
  };

  const handleOctaveBpmAdjust = (trackIds: number[], factor: 2 | 0.5) => {
    if (!lib || scanning || applying || trackIds.length === 0) return;
    const respectLock = cfg ? cfg.respect_beatgrid_lock !== false : true;
    const idSet = new Set(trackIds);
    const existingById = new Map(results.map((r) => [r.trackId, r]));
    const updatedMap = new Map<number, AuditTrackResult>();
    let changedCount = 0;
    let lockedSkipped = 0;

    targetTracks.forEach((t, idx) => {
      if (!idSet.has(t.id)) return;
      if (t.isBeatGridLocked && respectLock) {
        lockedSkipped++;
        return;
      }
      const next = buildOctaveBpmOverrideResult(
        lib,
        t,
        factor,
        existingById.get(t.id) || null,
        idx + 1,
        {
          respectBeatgridLock: respectLock,
          hasAudio: trackReadyMap.get(t.id) ?? false,
          defaultSnapCues: opts.defaultSnapCues,
        }
      );
      if (next) {
        updatedMap.set(t.id, next);
        changedCount++;
      }
    });

    if (changedCount === 0) {
      onStatus(
        lockedSkipped > 0
          ? `Skipped ${lockedSkipped} beatgrid-locked track(s). Unlock them first to change BPM.`
          : 'No tracks could be rescaled (BPM would fall outside 40–250 BPM).'
      );
      return;
    }

    setResults((prev) => {
      if (prev.length === 0) {
        return Array.from(updatedMap.values());
      }
      const out = prev.map((r) => updatedMap.get(r.trackId) || r);
      const prevIds = new Set(prev.map((r) => r.trackId));
      for (const nr of updatedMap.values()) {
        if (!prevIds.has(nr.trackId)) out.push(nr);
      }
      return out;
    });
    const firstChanged = Array.from(updatedMap.keys())[0];
    if (firstChanged !== undefined) setActiveTrackId(firstChanged);
    setCompareMode('proposed');
    setFilterMode('issues');
    onStatus(
      `Prepared ${factor === 2 ? '×2' : '÷2'} sample-locked BPM restore for ${changedCount} track(s)${
        lockedSkipped > 0 ? ` (${lockedSkipped} locked skipped)` : ''
      }. Preview & click Authorize & Fix to save to m.db.`
    );
  };

  const handleStartScan = async (explicitIds?: number[]) => {
    if (!lib) {
      onAlert('Beatgrid & Waveform Audit', 'Load your Engine DJ database first.', 'warning');
      return;
    }
    if (!opts.checkBeatgrid && !opts.checkWaveform && !opts.checkKey && !opts.checkLoudness) {
      onAlert('Audit Options', 'Select at least one check (Beatgrid, Waveform, Key, or Loudness).', 'warning');
      return;
    }
    const scanList =
      explicitIds && explicitIds.length > 0
        ? targetTracks.filter((t) => explicitIds.includes(t.id))
        : checkedInPlaylistIds.length > 0
        ? targetTracks.filter((t) => checkedIds.has(t.id))
        : targetTracks;

    if (!scanList.length) {
      onAlert('No Tracks Selected', 'Select a playlist or tick tracks to check.', 'info');
      return;
    }

    const isSubsetReScan =
      Boolean(explicitIds && explicitIds.length > 0) ||
      (results.length > 0 && checkedInPlaylistIds.length > 0);
    const isFullScope =
      !(explicitIds && explicitIds.length > 0) && checkedInPlaylistIds.length === 0;

    setScanning(true);
    cancelScanRef.current = false;
    setScanProgress({ done: 0, total: scanList.length, detail: 'Starting scan...' });
    onStatus(
      `Scanning ${scanList.length} ${checkedInPlaylistIds.length > 0 || explicitIds ? 'checked' : ''} track(s) in ${selectedPlaylistName}...`
    );

    try {
      const auditOut = await auditPlaylistTracks(
        lib,
        scanList,
        {
          ...opts,
          respectBeatgridLock: cfg ? cfg.respect_beatgrid_lock !== false : true,
        },
        audioSources,
        (done, total, detail) => setScanProgress({ done, total, detail }),
        () => cancelScanRef.current
      );

      if (!cancelScanRef.current) {
        markPlaylistsCheckedFromResults(auditOut, 'audit', isFullScope);
      }

      if (isSubsetReScan && results.length > 0) {
        const byId = new Map(auditOut.map((r) => [r.trackId, r]));
        setResults((prev) => {
          const updated = prev.map((r) => byId.get(r.trackId) || r);
          const existingIds = new Set(prev.map((r) => r.trackId));
          for (const nr of auditOut) {
            if (!existingIds.has(nr.trackId)) updated.push(nr);
          }
          return updated;
        });
      } else {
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
      }

      if (isSubsetReScan && results.length > 0) {
        const anyIssues = auditOut.filter((r) => r.status === 'needs_fix').length;
        onStatus(
          `Re-checked ${auditOut.length} track(s): ${anyIssues} issue(s) found.`
        );
      }
    } finally {
      setScanning(false);
    }
  };

  const handleOpenAttachFiles = (overrideTargetIds?: number[]) => {
    const ids =
      overrideTargetIds && overrideTargetIds.length > 0
        ? overrideTargetIds
        : checkedInPlaylistIds.length > 0
        ? checkedInPlaylistIds
        : visibleRowIds;
    pendingAttachTargetsRef.current = ids;
    fileAttachInputRef.current?.click();
  };

  const handleOpenAttachFolder = () => {
    pendingAttachTargetsRef.current =
      checkedInPlaylistIds.length > 0 ? checkedInPlaylistIds : visibleRowIds;
    folderAttachInputRef.current?.click();
  };

  const handleFilesSelected = async (rawList: FileList | null) => {
    if (!rawList || !rawList.length || !onBindAudioFiles) return;
    const files = Array.from(rawList);
    const targetIds = pendingAttachTargetsRef.current;
    const { filesLoaded, matchedTrackIds } = onBindAudioFiles(files, targetIds);
    pendingAttachTargetsRef.current = undefined;

    if (filesLoaded === 0) {
      onAlert(
        'No Audio Files Found',
        'No supported audio files (.mp3, .wav, .flac, .m4a, .aac, .ogg, .aiff) were selected.',
        'warning'
      );
      return;
    }

    if (matchedTrackIds.length === 0) {
      onAlert(
        'Audio Loaded by Filename',
        `Loaded ${filesLoaded} audio file(s). None matched the checked track filenames automatically.\n\nTip: Tick a single track checkbox (or click its "+ File" button) and choose 1 audio file to link it directly even if the filename changed.`,
        'info'
      );
      return;
    }

    if (results.length > 0) {
      const rescanIds = matchedTrackIds.filter((id) => results.some((r) => r.trackId === id));
      if (rescanIds.length > 0) {
        await handleStartScan(rescanIds);
      }
    }
  };

  const handleBatchUnlockChecked = async () => {
    if (!checkedLockedIds.length || scanning || applying) return;
    if (onUnlockTrackGrids) {
      await onUnlockTrackGrids(checkedLockedIds);
    } else if (onUnlockTrackGrid) {
      for (const id of checkedLockedIds) {
        await onUnlockTrackGrid(id);
      }
    }
    if (results.length > 0) {
      await handleStartScan(checkedLockedIds);
    }
  };

  const toggleAuthorizeRow = (trackId: number, shiftKey = false) => {
    const idx = filteredResults.findIndex((r) => r.trackId === trackId);
    if (shiftKey && lastAuthAnchorRef.current !== null && idx >= 0) {
      const anchorIdx = filteredResults.findIndex((r) => r.trackId === lastAuthAnchorRef.current);
      if (anchorIdx >= 0) {
        const lo = Math.min(anchorIdx, idx);
        const hi = Math.max(anchorIdx, idx);
        const clickedRow = filteredResults[idx];
        const targetState = clickedRow ? !clickedRow.authorize : true;
        const rangeIds = new Set(
          filteredResults.slice(lo, hi + 1).map((r) => r.trackId)
        );
        setResults((prev) =>
          prev.map((r) =>
            rangeIds.has(r.trackId) && r.canApplyFix ? { ...r, authorize: targetState } : r
          )
        );
        lastAuthAnchorRef.current = trackId;
        return;
      }
    }
    setResults((prev) =>
      prev.map((r) =>
        r.trackId === trackId && r.canApplyFix
          ? { ...r, authorize: !r.authorize }
          : r
      )
    );
    lastAuthAnchorRef.current = trackId;
  };

  const toggleAllVisibleFixAuthorized = () => {
    const visibleFixIds = new Set(visibleFixableRows.map((r) => r.trackId));
    const nextState = !allVisibleFixAuthorized;
    setResults((prev) =>
      prev.map((r) =>
        visibleFixIds.has(r.trackId) && r.canApplyFix ? { ...r, authorize: nextState } : r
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

  const setAuthorizedForScope = (on: boolean) => {
    const scopeChecked = checkedInPlaylistIds.length > 0;
    const picked = new Set(checkedInPlaylistIds);
    setResults((prev) =>
      prev.map((r) => {
        if (!r.canApplyFix) return r;
        if (scopeChecked && !picked.has(r.trackId)) return r;
        return { ...r, authorize: on };
      })
    );
  };

  const handleAuthorizeAndApply = async () => {
    if (!lib || applying) return;
    const chosen = results.filter((r) => r.authorize && r.canApplyFix);
    if (!chosen.length) {
      onAlert('Nothing Authorized', 'Tick at least one fixable issue row in the Fix column first.', 'info');
      return;
    }

    const bgCount = chosen.filter((r) => Boolean(r.proposedBeatBlob)).length;
    const wfCount = chosen.filter((r) => Boolean(r.proposedOverviewBlob)).length;
    const lenCount = chosen.filter((r) => Boolean(r.proposedTrackDataBlob)).length;
    const keyCount = chosen.filter((r) => r.proposedKey !== null).length;
    const cueCount = chosen.filter(
      (r) => r.authorizeSnapCues && Boolean(r.proposedQuickCuesBlob)
    ).length;

    const ok = await onConfirm(
      'Authorize Beatgrid, Waveform & Key Corrections',
      `You are authorizing changes to ${chosen.length} track(s) in Engine DJ m.db:\n` +
        `• Beatgrids updated: ${bgCount}\n` +
        `• Overview waveforms rebuilt: ${wfCount}\n` +
        `• Track durations/sample rates synced: ${lenCount}\n` +
        (keyCount > 0 ? `• Musical keys (Camelot) updated: ${keyCount}\n` : '') +
        (cueCount > 0 ? `• Hot cues re-aligned onto corrected grid: ${cueCount}\n` : '') +
        `\nA backup of m.db will be created automatically before writing. Close Engine DJ first if running on desktop.`,
      { confirmLabel: `Authorize & Apply (${chosen.length})` }
    );
    if (!ok) return;

    setApplying(true);
    setApplyProgress({
      done: 0,
      total: chosen.length + 2,
      detail: 'Preparing authorized beatgrid & waveform fixes...',
    });
    onStatus(`Applying ${chosen.length} authorized beatgrid & waveform correction(s)...`);
    try {
      const applied = await applyAuthorizedAuditFixesAsync(
        lib,
        results,
        (done, total, detail) => setApplyProgress({ done, total, detail })
      );
      const fixedKeys: string[] = [];
      for (const c of chosen) {
        const tr = rows.find((row) => row.id === c.trackId);
        if (tr) {
          fixedKeys.push(`track_${tr.id}_${tr.path}`);
        }
      }
      setApplyProgress({
        done: chosen.length + 1,
        total: chosen.length + 2,
        detail: 'Writing updated Engine DJ m.db to disk...',
      });
      energy.clearBandCache();
      await onFixesApplied({ ...applied, fixedTrackKeys: fixedKeys });
      setApplyProgress({
        done: chosen.length + 2,
        total: chosen.length + 2,
        detail: 'Completed and saved to Engine DJ m.db',
      });
      await new Promise((r) => setTimeout(r, 150));

      const appliedIds = new Set(chosen.map((c) => c.trackId));
      const updatedResults = results.map((r) => {
        if (!appliedIds.has(r.trackId)) return r;
        const snappedApplied = Boolean(r.authorizeSnapCues && r.proposedQuickCuesBlob);
        const nextCues = snappedApplied && r.proposedCues ? r.proposedCues : r.cues;
        const nextBars = snappedApplied ? r.proposedCueBars : r.beforeCueBars;
        const nextKey = r.proposedKey !== null ? r.proposedKey : r.currentKey;
        const remainingWarnings = r.issues.filter(
          (iss) => !iss.fixable && (iss.severity === 'error' || iss.severity === 'warn')
        );
        return {
          ...r,
          status: (remainingWarnings.length > 0 ? 'needs_fix' : 'ok') as AuditTrackResult['status'],
          issues: remainingWarnings,
          canApplyFix: false,
          authorize: false,
          authorizeSnapCues: false,
          currentBpm: r.proposedBpm,
          currentOriginMs: r.proposedOriginMs,
          phaseDeltaMs: 0,
          currentDurationSec: r.proposedDurationSec,
          currentKey: nextKey,
          proposedKey: null,
          beforeBeat: r.proposedBeat,
          beforeBands: r.proposedBands,
          beforeInfo: r.proposedInfo,
          cues: nextCues,
          proposedCues: nextCues,
          beforeCueBars: nextBars,
          proposedCueBars: nextBars,
          proposedBeatBlob: null,
          proposedOverviewBlob: null,
          proposedTrackDataBlob: null,
          proposedQuickCuesBlob: null,
          proposedTrackBpm: null,
          proposedLengthSec: null,
        };
      });
      setResults(updatedResults);
      markPlaylistsCheckedFromResults(updatedResults, 'fixed', true);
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

  // Flattened visible tree order for Shift+Click range bulk-select & Tick All/Filtered
  const visibleOrderedPlaylistIds = useMemo(() => {
    const out: number[] = [];
    const walk = (parentId: number | null) => {
      const list = (playlistsByParent.get(parentId) || []).filter(matchesPlaylistFilter);
      for (const pl of list) {
        out.push(pl.id);
        const kids = (playlistsByParent.get(pl.id) || []).filter(matchesPlaylistFilter);
        const isExp = expandedFolders.has(pl.id) || playlistFilter.trim().length > 0;
        if (kids.length > 0 && isExp) walk(pl.id);
      }
    };
    walk(null);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlistsByParent, expandedFolders, playlistFilter]);

  const allMatchingPlaylistIds = useMemo(() => {
    const out: number[] = [];
    const walk = (parentId: number | null) => {
      const list = (playlistsByParent.get(parentId) || []).filter(matchesPlaylistFilter);
      for (const pl of list) {
        out.push(pl.id);
        walk(pl.id);
      }
    };
    walk(null);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlistsByParent, playlistFilter]);

  const allMatchingSelected =
    !selectAllLibrary &&
    allMatchingPlaylistIds.length > 0 &&
    allMatchingPlaylistIds.every((id) => selectedPlaylistIds.has(id));

  const resetScopeResults = () => {
    setResults([]);
    setCheckedIds(new Set());
    setPreScanTrackId(null);
    setActiveTrackId(null);
    setInspectorHidden(false);
    lastCheckAnchorRef.current = null;
  };

  const selectEntireLibrary = () => {
    if (scanning || applying) return;
    setSelectAllLibrary(true);
    setSelectedPlaylistIds(new Set());
    lastPlaylistAnchorRef.current = null;
    resetScopeResults();
  };

  const selectSinglePlaylist = (plId: number) => {
    if (scanning || applying) return;
    setSelectAllLibrary(false);
    setSelectedPlaylistIds(new Set([plId]));
    lastPlaylistAnchorRef.current = plId;
    resetScopeResults();
  };

  const togglePlaylistBulk = (plId: number, shiftKey = false) => {
    if (scanning || applying) return;
    const anchor = lastPlaylistAnchorRef.current;
    if (shiftKey && anchor !== null && visibleOrderedPlaylistIds.includes(anchor)) {
      const i0 = visibleOrderedPlaylistIds.indexOf(anchor);
      const i1 = visibleOrderedPlaylistIds.indexOf(plId);
      if (i0 >= 0 && i1 >= 0) {
        const lo = Math.min(i0, i1);
        const hi = Math.max(i0, i1);
        const rangeIds = visibleOrderedPlaylistIds.slice(lo, hi + 1);
        setSelectAllLibrary(false);
        setSelectedPlaylistIds((prev) => {
          const next = selectAllLibrary ? new Set<number>() : new Set(prev);
          const willCheck = !next.has(plId);
          for (const rid of rangeIds) {
            const branch = getDescendantPlaylistIds(rid);
            for (const bid of branch) {
              if (willCheck) next.add(bid);
              else next.delete(bid);
            }
          }
          return next;
        });
        lastPlaylistAnchorRef.current = plId;
        resetScopeResults();
        return;
      }
    }

    const branch = getDescendantPlaylistIds(plId);
    setSelectAllLibrary(false);
    setSelectedPlaylistIds((prev) => {
      const next = selectAllLibrary ? new Set<number>() : new Set(prev);
      const allBranchChecked = branch.every((id) => next.has(id));
      for (const id of branch) {
        if (allBranchChecked) next.delete(id);
        else next.add(id);
      }
      return next;
    });
    lastPlaylistAnchorRef.current = plId;
    resetScopeResults();
  };

  const toggleSelectAllMatchingPlaylists = () => {
    if (scanning || applying || allMatchingPlaylistIds.length === 0) return;
    setSelectAllLibrary(false);
    if (allMatchingSelected) {
      setSelectedPlaylistIds((prev) => {
        const next = new Set(prev);
        for (const id of allMatchingPlaylistIds) next.delete(id);
        return next;
      });
    } else {
      setSelectedPlaylistIds((prev) => {
        const next = selectAllLibrary ? new Set<number>() : new Set(prev);
        for (const id of allMatchingPlaylistIds) next.add(id);
        return next;
      });
    }
    resetScopeResults();
  };

  const clearPlaylistSelection = () => {
    if (scanning || applying) return;
    setSelectAllLibrary(false);
    setSelectedPlaylistIds(new Set());
    lastPlaylistAnchorRef.current = null;
    resetScopeResults();
  };

  const fixableRowIdSet = useMemo(
    () => new Set(filteredResults.filter((r) => r.canApplyFix).map((r) => r.trackId)),
    [filteredResults]
  );

  const authorizedFixIdSet = useMemo(
    () => new Set(results.filter((r) => r.canApplyFix && r.authorize).map((r) => r.trackId)),
    [results]
  );

  const trackMarquee = useVirtualizedMarqueeSelect({
    containerRef: auditListRef,
    orderedIds: visibleRowIds,
    rowHeight: 48,
    selectedIds: checkedIds,
    onChange: setCheckedIds,
    disabled: scanning || applying,
  });

  const fixMarquee = useVirtualizedMarqueeSelect({
    containerRef: auditListRef,
    orderedIds: visibleRowIds,
    rowHeight: 48,
    selectedIds: authorizedFixIdSet,
    onChange: (nextAuthIds) => {
      setResults((prev) =>
        prev.map((r) =>
          r.canApplyFix ? { ...r, authorize: nextAuthIds.has(r.trackId) } : r
        )
      );
    },
    disabled: scanning || applying || results.length === 0,
    canSelectId: (id) => fixableRowIdSet.has(id),
  });

  const playlistSweep = useDragSweepList({
    orderedIds: visibleOrderedPlaylistIds,
    selectedIds: selectAllLibrary ? new Set<number>() : selectedPlaylistIds,
    expandIds: getDescendantPlaylistIds,
    disabled: scanning || applying,
    onChange: (next) => {
      setSelectAllLibrary(false);
      setSelectedPlaylistIds(next);
      resetScopeResults();
    },
  });

  const renderTree = (parentId: number | null, depth: number): React.ReactNode => {
    const list = (playlistsByParent.get(parentId) || []).filter(matchesPlaylistFilter);
    return list.map((pl) => {
      const kids = (playlistsByParent.get(pl.id) || []).filter(matchesPlaylistFilter);
      const allKids = playlistsByParent.get(pl.id) || [];
      const hasKids = allKids.length > 0;
      const isExp = expandedFolders.has(pl.id) || playlistFilter.trim().length > 0;
      const branch = hasKids ? getDescendantPlaylistIds(pl.id) : [pl.id];
      const checkedCountInBranch = selectAllLibrary
        ? 0
        : branch.filter((id) => selectedPlaylistIds.has(id)).length;
      const isFullyChecked = !selectAllLibrary && checkedCountInBranch === branch.length;
      const isPartiallyChecked =
        !selectAllLibrary && checkedCountInBranch > 0 && checkedCountInBranch < branch.length;
      const isSel = !selectAllLibrary && selectedPlaylistIds.has(pl.id);
      const checkedRec = checkedPlaylists[String(pl.id)] || null;
      const checkedIsIssues = checkedRec?.status === 'issues';
      const checkedIsClean = checkedRec && checkedRec.status !== 'issues';

      return (
        <React.Fragment key={pl.id}>
          <div
            onMouseDown={(e) => {
              if (e.button === 0 && !(e.target as HTMLElement).closest('button[data-expand]')) {
                playlistSweep.startSweep(pl.id, isFullyChecked, e);
              }
            }}
            onMouseEnter={() => playlistSweep.enterSweep(pl.id)}
            onClick={(e) => {
              if (playlistSweep.consumeJustSwept()) return;
              if (e.shiftKey) {
                togglePlaylistBulk(pl.id, true);
              } else if (e.ctrlKey || e.metaKey) {
                togglePlaylistBulk(pl.id, false);
              } else {
                selectSinglePlaylist(pl.id);
              }
            }}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            title={
              checkedRec
                ? `${pl.title} — Checked in Audit (${
                    checkedIsIssues
                      ? `${checkedRec.issueCount || 1} issue(s) found`
                      : checkedRec.status === 'fixed'
                      ? 'Fixed & verified'
                      : 'All OK'
                  })`
                : pl.title
            }
            className={`flex items-center justify-between pr-2.5 py-1 text-[12.5px] cursor-pointer select-none transition-colors ${
              checkedIsClean
                ? 'border-l-2 border-[#10b981] dark:border-emerald-500'
                : checkedIsIssues
                ? 'border-l-2 border-[#f59e0b] dark:border-amber-500'
                : ''
            } ${
              isSel
                ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100 font-semibold'
                : checkedIsClean
                ? 'bg-[#ecfdf5]/85 dark:bg-emerald-950/35 hover:bg-[#d1fae5]/80 dark:hover:bg-emerald-950/55 text-[#065f46] dark:text-emerald-200'
                : checkedIsIssues
                ? 'bg-[#fffbeb]/85 dark:bg-amber-950/30 hover:bg-[#fef3c7]/80 dark:hover:bg-amber-950/50 text-[#92400e] dark:text-amber-200'
                : isPartiallyChecked
                ? 'bg-[#f0f9ff]/70 dark:bg-cyan-950/25 text-[#0c2432] dark:text-cyan-200'
                : 'hover:bg-[#f1f5f9] dark:hover:bg-slate-800/60 text-[#141b26] dark:text-slate-200'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              {hasKids ? (
                <button
                  type="button"
                  data-expand="true"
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
              <button
                type="button"
                disabled={scanning || applying}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  playlistSweep.startSweep(pl.id, isFullyChecked, e);
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (playlistSweep.consumeJustSwept()) return;
                  togglePlaylistBulk(pl.id, e.shiftKey);
                }}
                {...infoTip(
                  isFullyChecked ? 'Unselect Playlist' : 'Bulk Select Playlist',
                  hasKids
                    ? 'Tick or untick this folder and all its sub-playlists for batch audit. Shift+Click to select a range.'
                    : 'Tick or untick this playlist to include it in a multi-playlist batch audit. Shift+Click to select a range.'
                )}
                className="shrink-0 cursor-pointer disabled:opacity-45 flex items-center text-[#0891b2] dark:text-cyan-400"
                aria-label={`${isFullyChecked ? 'Deselect' : 'Select'} playlist ${pl.title}`}
              >
                {isFullyChecked ? (
                  <CheckSquare size={14} />
                ) : isPartiallyChecked ? (
                  <MinusSquare size={14} />
                ) : (
                  <Square size={14} className="text-[#94a3b8] dark:text-slate-500" />
                )}
              </button>
              {hasKids ? (
                <Folder size={13} className="text-[#0284c7] dark:text-cyan-400 shrink-0" />
              ) : (
                <ListMusic
                  size={13}
                  className={
                    checkedIsClean
                      ? 'text-[#059669] dark:text-emerald-400 shrink-0'
                      : checkedIsIssues
                      ? 'text-[#d97706] dark:text-amber-400 shrink-0'
                      : 'text-[#64748b] dark:text-slate-400 shrink-0'
                  }
                />
              )}
              <span className="truncate">{pl.title}</span>
            </div>
            <div className="flex items-center gap-1 shrink-0 ml-1">
              {checkedIsClean && (
                <CheckCircle2
                  size={12}
                  className="text-[#059669] dark:text-emerald-400 shrink-0"
                  aria-label="Playlist checked"
                />
              )}
              {checkedIsIssues && (
                <span className="inline-flex items-center gap-0.5 px-1 py-px rounded bg-[#fef3c7] dark:bg-amber-900/60 border border-[#fcd34d] dark:border-amber-700 text-[#b45309] dark:text-amber-200 font-mono-num text-[9.5px] font-semibold leading-none">
                  <AlertTriangle size={9} />
                  {checkedRec.issueCount || '!'}
                </span>
              )}
              <span className="font-mono-num text-[11px] text-[#64748b] dark:text-slate-400 shrink-0">
                {pl.count}
              </span>
            </div>
          </div>
          {kids.length > 0 && isExp && renderTree(pl.id, depth + 1)}
        </React.Fragment>
      );
    });
  };

  const checkedPlaylistCount = Object.keys(checkedPlaylists).length;
  const allLibCheckedRec = checkedPlaylists['__all__'] || null;

  const scanButtonCount =
    checkedInPlaylistIds.length > 0 ? checkedInPlaylistIds.length : targetTracks.length;

  return (
    <div className="flex-1 min-h-0 flex flex-col md:flex-row px-4 py-2 gap-3 overflow-y-auto md:overflow-hidden">
      {/* Hidden File & Folder Audio Inputs */}
      <input
        ref={fileAttachInputRef}
        type="file"
        multiple
        accept="audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.aiff,.aif,.opus,.alac,.wma"
        className="hidden"
        onChange={(e) => {
          void handleFilesSelected(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={folderAttachInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          void handleFilesSelected(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Left: Playlist selector + Audit Checks + Scan Trigger */}
      <div className="w-full md:w-[27%] md:min-w-[260px] md:max-w-[350px] flex flex-col gap-2 min-h-[260px] md:min-h-0 overflow-y-auto md:overflow-hidden shrink-0 md:shrink">
        <div className="bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-md flex flex-col flex-1 min-h-[110px] overflow-hidden shadow-2xs">
          <div className="px-3 py-2 border-b border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-[#1e293b] flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold tracking-wider uppercase text-[#0891b2] dark:text-cyan-400">
              1. Pick Playlists to Audit
            </span>
            <span className="text-[11px] font-mono-num text-[#64748b] dark:text-slate-400">
              {checkedInPlaylistIds.length > 0
                ? `${checkedInPlaylistIds.length}/${targetTracks.length} checked`
                : `${targetTracks.length} track(s)`}
            </span>
          </div>

          <div className="p-2 border-b border-[#e2e8f0] dark:border-slate-700 space-y-1.5">
            <div className="relative">
              <Search
                size={12}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#64748b] dark:text-slate-400"
              />
              <input
                type="text"
                value={playlistFilter}
                onChange={(e) => setPlaylistFilter(e.target.value)}
                {...infoTip(
                  'Filter Playlists',
                  'Type a playlist or folder name to narrow the list below, then use Tick Filtered to bulk-select matches.'
                )}
                placeholder="Filter playlists..."
                className="w-full pl-7 pr-2.5 py-1 text-[12px] bg-[#f8fafc] dark:bg-[#0d1522] border border-[#cbd5e1] dark:border-slate-600 rounded text-[#141b26] dark:text-slate-100 focus:outline-none focus:border-[#0891b2]"
              />
            </div>

            {lib && playlists.length > 0 && (
              <div className="flex items-center justify-between gap-1.5 text-[11px]">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={scanning || applying || allMatchingPlaylistIds.length === 0}
                    onClick={toggleSelectAllMatchingPlaylists}
                    {...infoTip(
                      playlistFilter.trim()
                        ? allMatchingSelected
                          ? 'Untick Filtered Playlists'
                          : 'Tick All Filtered Playlists'
                        : allMatchingSelected
                        ? 'Untick All Playlists'
                        : 'Tick All Playlists',
                      'Bulk-selects or deselects every playlist currently matching the filter above. Tip: Shift+Click or Ctrl+Click playlists to pick a custom batch.'
                    )}
                    className="px-2 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 disabled:opacity-40 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 font-medium cursor-pointer whitespace-nowrap"
                  >
                    {allMatchingSelected
                      ? playlistFilter.trim()
                        ? 'Untick Filtered'
                        : 'Untick All'
                      : playlistFilter.trim()
                      ? `Tick Filtered (${allMatchingPlaylistIds.length})`
                      : `Tick All (${allMatchingPlaylistIds.length})`}
                  </button>
                  <button
                    type="button"
                    disabled={
                      scanning ||
                      applying ||
                      (!selectAllLibrary && selectedPlaylistIds.size === 0)
                    }
                    onClick={clearPlaylistSelection}
                    {...infoTip(
                      'Clear Playlist Selection',
                      'Clears all selected playlists so you can tick a fresh batch.'
                    )}
                    className="px-2 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 disabled:opacity-40 border border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 cursor-pointer whitespace-nowrap"
                  >
                    Clear
                  </button>
                </div>
                <div className="flex items-center gap-1.5 min-w-0">
                  {checkedPlaylistCount > 0 && (
                    <button
                      type="button"
                      onClick={handleClearCheckedPlaylists}
                      {...infoTip(
                        'Clear Checked Playlist Highlights',
                        'Resets the green/amber checked markers on playlists in this workspace.'
                      )}
                      className="px-1.5 py-0.5 rounded bg-[#ecfdf5] dark:bg-emerald-950/50 hover:bg-[#d1fae5] dark:hover:bg-emerald-900/60 border border-[#a7f3d0] dark:border-emerald-800 text-[#047857] dark:text-emerald-300 font-medium text-[10.5px] cursor-pointer whitespace-nowrap"
                    >
                      {checkedPlaylistCount} done · Clear
                    </button>
                  )}
                  <span className="font-mono-num text-[#0891b2] dark:text-cyan-400 font-semibold truncate">
                    {selectAllLibrary
                      ? 'All Library'
                      : `${selectedPlaylistIds.size} picked`}
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto py-1">
            {!lib ? (
              <div className="p-4 text-[12.5px] text-[#64748b] dark:text-slate-400">
                Load your Engine DJ database first to inspect playlists.
              </div>
            ) : (
              <>
                <div
                  onClick={selectEntireLibrary}
                  className={`flex items-center justify-between px-3 py-1.5 text-[12.5px] cursor-pointer select-none border-b border-[#f1f5f9] dark:border-slate-800 transition-colors ${
                    allLibCheckedRec
                      ? allLibCheckedRec.status === 'issues'
                        ? 'border-l-2 border-l-[#f59e0b]'
                        : 'border-l-2 border-l-[#10b981]'
                      : ''
                  } ${
                    selectAllLibrary
                      ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100 font-semibold'
                      : allLibCheckedRec?.status === 'issues'
                      ? 'bg-[#fffbeb]/80 dark:bg-amber-950/25 hover:bg-[#fef3c7]/80 text-[#92400e] dark:text-amber-200'
                      : allLibCheckedRec
                      ? 'bg-[#ecfdf5]/80 dark:bg-emerald-950/30 hover:bg-[#d1fae5]/80 text-[#065f46] dark:text-emerald-200'
                      : 'hover:bg-[#f1f5f9] dark:hover:bg-slate-800/60 text-[#141b26] dark:text-slate-200'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Sparkles size={13} className="text-[#0891b2] dark:text-cyan-400 shrink-0" />
                    <span className="truncate">Entire Library Collection</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {allLibCheckedRec && allLibCheckedRec.status !== 'issues' && (
                      <CheckCircle2 size={12} className="text-[#059669] dark:text-emerald-400" />
                    )}
                    {allLibCheckedRec?.status === 'issues' && (
                      <AlertTriangle size={11} className="text-[#d97706] dark:text-amber-400" />
                    )}
                    <span className="font-mono-num text-[11px] text-[#64748b] dark:text-slate-400 shrink-0">
                      {rows.length}
                    </span>
                  </div>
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
          <label
            {...infoTip(
              'Verify Beatgrid BPM, Phase & Drift',
              'Analyses kick transients in attached audio to check BPM accuracy, Beat 1 downbeat alignment, and multi-anchor Fluid Beatgrid tempo drift against Engine DJ m.db.'
            )}
            className="flex items-start gap-2 text-[12px] text-[#141b26] dark:text-slate-200 cursor-pointer"
          >
            <input
              type="checkbox"
              checked={opts.checkBeatgrid}
              disabled={scanning || applying}
              onChange={(e) =>
                setOpts((o) => ({ ...o, checkBeatgrid: e.target.checked }))
              }
              className="mt-0.5 accent-[#0891b2]"
            />
            <span>Verify Beatgrid BPM, Beat 1 kick phase &amp; Fluid tempo drift</span>
          </label>
          <label
            {...infoTip(
              'Verify Overview Waveforms',
              'Checks that Engine DJ overview waveforms exist, match the real RGB frequency bands of the track audio, and line up with the true decoded track duration.'
            )}
            className="flex items-start gap-2 text-[12px] text-[#141b26] dark:text-slate-200 cursor-pointer"
          >
            <input
              type="checkbox"
              checked={opts.checkWaveform}
              disabled={scanning || applying}
              onChange={(e) =>
                setOpts((o) => ({ ...o, checkWaveform: e.target.checked }))
              }
              className="mt-0.5 accent-[#0891b2]"
            />
            <span>Verify Overview Waveforms &amp; audio duration alignment</span>
          </label>
          <label
            {...infoTip(
              'Audio Musical Key Detection (Camelot)',
              'Runs multi-octave chromagram harmonic analysis on attached audio to fill missing Camelot keys (1A–12B) or flag mismatched DB keys.'
            )}
            className="flex items-start gap-2 text-[12px] text-[#141b26] dark:text-slate-200 cursor-pointer"
          >
            <input
              type="checkbox"
              checked={opts.checkKey !== false}
              disabled={scanning || applying}
              onChange={(e) =>
                setOpts((o) => ({ ...o, checkKey: e.target.checked }))
              }
              className="mt-0.5 accent-[#0891b2]"
            />
            <span>Detect Musical Key (Camelot repair) from audio</span>
          </label>
          <label
            {...infoTip(
              'Loudness (LUFS), Clipping & Silence Audit',
              'Measures ITU-R BS.1770 integrated LUFS loudness, digital peak clipping bursts, and dead-air intro/outro silence so you avoid volume jumps live.'
            )}
            className="flex items-start gap-2 text-[12px] text-[#141b26] dark:text-slate-200 cursor-pointer"
          >
            <input
              type="checkbox"
              checked={opts.checkLoudness !== false}
              disabled={scanning || applying}
              onChange={(e) =>
                setOpts((o) => ({ ...o, checkLoudness: e.target.checked }))
              }
              className="mt-0.5 accent-[#0891b2]"
            />
            <span>Audit Loudness (LUFS), clipping &amp; dead silence</span>
          </label>
          <div
            {...infoTip(
              'Web Original BPM Search (ON / OFF)',
              'Turn ON to look up each track’s official published BPM on SongBPM & Deezer during BPM checks. Turn OFF for faster offline/local-audio-only BPM analysis.'
            )}
            className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded border text-[12px] transition-colors ${
              webBpmEnabled
                ? 'bg-[#f0f9ff] dark:bg-cyan-950/40 border-[#7dd3fc] dark:border-cyan-800 text-[#0c4a6e] dark:text-cyan-100'
                : 'bg-[#f8fafc] dark:bg-slate-800/60 border-[#cbd5e1] dark:border-slate-700 text-[#475569] dark:text-slate-300'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <Globe
                size={13}
                className={
                  webBpmEnabled
                    ? 'text-[#0891b2] dark:text-cyan-400 shrink-0'
                    : 'text-[#94a3b8] dark:text-slate-500 shrink-0'
                }
              />
              <span className="font-medium truncate">Web BPM Search</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={webBpmEnabled}
              disabled={scanning || applying}
              onClick={() => setWebBpmEnabled(!webBpmEnabled)}
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-bold tracking-wide cursor-pointer disabled:opacity-45 shrink-0 transition-colors ${
                webBpmEnabled
                  ? 'bg-[#0891b2] text-white'
                  : 'bg-[#cbd5e1] dark:bg-slate-700 text-[#334155] dark:text-slate-300'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  webBpmEnabled ? 'bg-emerald-300' : 'bg-slate-400 dark:bg-slate-500'
                }`}
              />
              {webBpmEnabled ? 'ON' : 'OFF'}
            </button>
          </div>
          <label
            {...infoTip(
              'Re-Align Hot Cues',
              'Offers an optional per-track checkbox to snap existing hot cues onto the corrected beatgrid bars when Beat 1 phase or BPM was shifted.'
            )}
            className="flex items-start gap-2 text-[12px] text-[#141b26] dark:text-slate-200 cursor-pointer"
          >
            <input
              type="checkbox"
              checked={opts.defaultSnapCues}
              disabled={scanning || applying}
              onChange={(e) =>
                setOpts((o) => ({ ...o, defaultSnapCues: e.target.checked }))
              }
              className="mt-0.5 accent-[#0891b2]"
            />
            <span>Offer to re-align existing Hot Cues onto fixed beatgrid</span>
          </label>

          {scanning ? (
            <WorkspaceProgressBar
              compact
              tone="cyan"
              label="Scanning"
              done={scanProgress.done}
              total={scanProgress.total}
              detail={scanProgress.detail}
              cancelLabel="Stop Scan"
              onCancel={() => {
                cancelScanRef.current = true;
              }}
            />
          ) : (
            <div className="flex flex-col gap-1.5 mt-1">
              <button
                type="button"
                disabled={!lib || applying || scanButtonCount === 0}
                onClick={() => void handleStartScan()}
                {...infoTip(
                  checkedInPlaylistIds.length > 0
                    ? 'Check Checked Tracks'
                    : selectAllLibrary
                    ? 'Check Entire Library'
                    : selectedPlaylistIds.size > 1
                    ? `Check ${selectedPlaylistIds.size} Selected Playlists`
                    : 'Check Selected Playlist',
                  checkedInPlaylistIds.length > 0
                    ? 'Scans only the tracks you ticked with checkboxes in the table and lists any beatgrid or waveform issues for your authorization.'
                    : 'Scans every unique track across your selected playlist(s) read-only and lists beatgrid/waveform issues for your review before any changes are made.'
                )}
                className="w-full py-2 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:opacity-45 text-white text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer shadow-xs transition-colors"
              >
                <Activity size={14} />
                {checkedInPlaylistIds.length > 0
                  ? `Check Checked Tracks (${checkedInPlaylistIds.length})`
                  : selectAllLibrary
                  ? `Check Entire Library (${targetTracks.length})`
                  : selectedPlaylistIds.size > 1
                  ? `Check ${selectedPlaylistIds.size} Playlists (${targetTracks.length})`
                  : selectedPlaylistIds.size === 1
                  ? `Check Selected Playlist (${targetTracks.length})`
                  : 'Select Playlist(s) to Check'}
              </button>
              <button
                type="button"
                disabled={!lib || applying || scanButtonCount === 0}
                onClick={() => void handleStartBpmRestoreScan()}
                {...infoTip(
                  'Check & Restore Original BPM',
                  'Checks real audio beat transients AND searches online DJ databases (SongBPM, Deezer) for each track’s original published BPM in one unified pass—detecting and fixing halved (×2), doubled (÷2), or wrong BPMs.'
                )}
                className="w-full py-1.5 rounded bg-[#f0f9ff] dark:bg-cyan-950/60 hover:bg-[#e0f2fe] dark:hover:bg-cyan-900/70 disabled:opacity-45 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200 text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <RotateCcw size={13} />
                {checkedInPlaylistIds.length > 0
                  ? `Check & Restore BPM (${checkedInPlaylistIds.length})`
                  : `Check & Restore BPM (${targetTracks.length})`}
              </button>
              {results.length > 0 && checkedInPlaylistIds.length > 0 && (
                <button
                  type="button"
                  disabled={!lib || applying || targetTracks.length === 0}
                  onClick={() => {
                    setCheckedIds(new Set());
                    void handleStartScan(targetTracks.map((t) => t.id));
                  }}
                  {...infoTip(
                    'Re-Scan All Selected Playlist Tracks',
                    'Clears the checked-track subset and re-runs a full audit across every track in your selected playlist(s).'
                  )}
                  className="w-full py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[11.5px] text-[#334155] dark:text-slate-200 cursor-pointer"
                >
                  Re-Scan All Selected Tracks ({targetTracks.length})
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right: Track Picker / Audit Report Table + File Linking + Authorization + Before/After Waveform & Beatgrid Preview */}
      <div className="flex-1 min-w-0 min-h-[320px] md:min-h-0 flex flex-col gap-2 overflow-hidden">
        {/* Top Metrics & Actions Strip */}
        <div className="bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-md px-3 py-2 flex flex-col gap-2 shrink-0 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span
                title={
                  selectedPlaylistTitles.length > 1
                    ? selectedPlaylistTitles.join(', ')
                    : selectedPlaylistName
                }
                className="font-semibold text-[#141b26] dark:text-slate-100 truncate max-w-[260px]"
              >
                {selectedPlaylistName}
              </span>
              {checkedInPlaylistIds.length > 0 && (
                <span
                  {...infoTip(
                    'Checked Tracks',
                    'Tracks currently ticked in the Pick checkbox column for scanning, attaching audio files, batch unlocking, or selecting fixes.'
                  )}
                  className="px-2 py-0.5 rounded bg-[#e0f2fe] dark:bg-cyan-950/60 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200 font-mono-num font-semibold"
                >
                  Picked: {checkedInPlaylistIds.length}
                </span>
              )}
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
                      {...infoTip(
                        'Database-Only Checks',
                        'Tracks without local audio files attached are audited using their stored m.db metadata and existing waveform blobs only.'
                      )}
                      className="px-2 py-0.5 rounded bg-[#fffbeb] dark:bg-amber-950/50 border border-[#fde68a] dark:border-amber-800 text-[#92400e] dark:text-amber-300 font-mono-num"
                    >
                      DB-Only: {stats.missingAudio}
                    </span>
                  )}
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                role="switch"
                aria-checked={webBpmEnabled}
                disabled={scanning || applying}
                onClick={() => setWebBpmEnabled(!webBpmEnabled)}
                {...infoTip(
                  webBpmEnabled ? 'Web BPM Search is ON' : 'Web BPM Search is OFF',
                  webBpmEnabled
                    ? 'Click to turn OFF web original BPM lookups and run local audio/database BPM checks only.'
                    : 'Click to turn ON web original BPM lookups (SongBPM & Deezer) during BPM checks.'
                )}
                className={`px-2 py-1 rounded border text-[11.5px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 whitespace-nowrap transition-colors ${
                  webBpmEnabled
                    ? 'bg-[#ecfdf5] dark:bg-emerald-950/50 border-[#6ee7b7] dark:border-emerald-700 text-[#065f46] dark:text-emerald-200 hover:bg-[#d1fae5] dark:hover:bg-emerald-900/60'
                    : 'bg-[#f8fafc] dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#64748b] dark:text-slate-400 hover:bg-[#eef2f7] dark:hover:bg-slate-700'
                }`}
              >
                <Globe size={12} />
                Web BPM: {webBpmEnabled ? 'ON' : 'OFF'}
              </button>
              {/* Track Selection & File Linking Controls (work both BEFORE & AFTER scan) */}
              {onBindAudioFiles && (
                <>
                  <button
                    type="button"
                    disabled={!lib || scanning || applying || targetTracks.length === 0}
                    onClick={() => handleOpenAttachFiles()}
                    {...infoTip(
                      checkedInPlaylistIds.length > 0
                        ? 'Attach Audio File(s) to Checked Tracks'
                        : 'Attach Audio File(s)',
                      checkedInPlaylistIds.length === 1
                        ? 'Pick a local audio file (.mp3, .wav, .flac, etc.) to bind directly to the checked track—even if its filename differs.'
                        : 'Pick local audio files to link to your checked tracks (or all visible tracks) by filename so kick transients and overview waveforms can be verified.',
                      'Shift+Click rows to tick a range'
                    )}
                    className="px-2.5 py-1 rounded bg-[#e0f2fe] dark:bg-cyan-950/70 hover:bg-[#bae6fd] dark:hover:bg-cyan-900/70 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200 text-[11.5px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                  >
                    <FileAudio size={12} />
                    {checkedInPlaylistIds.length > 0
                      ? `Attach Files (${checkedInPlaylistIds.length})...`
                      : 'Attach Audio Files...'}
                  </button>
                  <button
                    type="button"
                    disabled={!lib || scanning || applying || targetTracks.length === 0}
                    onClick={handleOpenAttachFolder}
                    {...infoTip(
                      'Attach Audio Folder',
                      'Select a folder (or USB Music folder) to automatically link audio files to your checked tracks or playlist.'
                    )}
                    className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[11.5px] text-[#141b26] dark:text-slate-100 flex items-center gap-1 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                  >
                    <FolderOpen size={12} />
                    Attach Folder...
                  </button>
                </>
              )}

              {checkedLockedIds.length > 0 && (onUnlockTrackGrids || onUnlockTrackGrid) && (
                <button
                  type="button"
                  disabled={scanning || applying}
                  onClick={() => void handleBatchUnlockChecked()}
                  {...infoTip(
                    'Unlock Checked Beatgrids',
                    'Removes Engine DJ beatgrid protection from all checked locked tracks in m.db so they can be repaired.'
                  )}
                  className="px-2 py-1 rounded bg-[#fffbeb] dark:bg-amber-950/60 hover:bg-[#fef3c7] dark:hover:bg-amber-900/60 border border-[#fcd34d] dark:border-amber-700 text-[#92400e] dark:text-amber-300 text-[11.5px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                >
                  <Unlock size={12} />
                  Unlock Checked ({checkedLockedIds.length})
                </button>
              )}

              {results.length > 0 && (
                <button
                  type="button"
                  disabled={scanning || applying || stats.authorizedCount === 0}
                  onClick={() => void handleAuthorizeAndApply()}
                  {...infoTip(
                    'Authorize & Fix',
                    'Creates a backup of Engine DJ m.db, writes the ticked beatgrid/waveform repairs in the Fix column, and saves the updated database to disk.'
                  )}
                  className="px-3 py-1 rounded bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer shadow-2xs transition-colors whitespace-nowrap"
                >
                  <ShieldCheck size={13} />
                  {applying
                    ? `Applying Fixes (${applyProgress.done}/${Math.max(1, applyProgress.total)})...`
                    : `Authorize & Fix (${stats.authorizedCount})`}
                </button>
              )}
            </div>
          </div>

          {/* Second Row: Track Search Filter + Quick Checkbox Tools + Post-Scan Result Filter Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#eef2f7] dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-[220px]">
              <div className="relative flex-1 min-w-[180px] max-w-[300px]">
                <Search
                  size={12}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#64748b] dark:text-slate-400"
                />
                <input
                  type="text"
                  value={trackFilter}
                  onChange={(e) => setTrackFilter(e.target.value)}
                  {...infoTip(
                    'Filter Track Rows',
                    'Filter tracks by title, artist, filename, "db only", "audio", or "locked".'
                  )}
                  placeholder='Filter tracks (title, artist, "db only")...'
                  className="w-full pl-7 pr-2.5 py-1 text-[11.5px] bg-[#f8fafc] dark:bg-[#0d1522] border border-[#cbd5e1] dark:border-slate-600 rounded text-[#141b26] dark:text-slate-100 focus:outline-none focus:border-[#0891b2]"
                />
              </div>

              <button
                type="button"
                disabled={visibleRowIds.length === 0 || scanning || applying}
                onClick={toggleAllVisibleChecked}
                {...infoTip(
                  allVisibleChecked ? 'Clear Visible Bulk Selection' : 'Bulk Select All Visible Tracks',
                  'Selects or deselects every visible track (Ctrl+A). Tip: Shift+Click any row to select a range, or Ctrl+Click rows to multi-select.'
                )}
                className={`px-2 py-1 rounded border text-[11px] font-medium disabled:opacity-40 cursor-pointer whitespace-nowrap ${
                  allVisibleChecked
                    ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200'
                    : 'bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100'
                }`}
              >
                {allVisibleChecked ? 'Deselect All' : `Select All (${visibleRowIds.length})`}
              </button>

              {results.length > 0 && stats.issuesRows > 0 && (
                <button
                  type="button"
                  disabled={scanning || applying}
                  onClick={selectIssueRowsVisible}
                  {...infoTip(
                    'Bulk Select Issue Tracks',
                    'Selects every visible track with a detected BPM, beatgrid, or waveform issue for batch BPM restore, ×2/÷2, or fix authorization.'
                  )}
                  className="px-2 py-1 rounded bg-[#fef2f2] dark:bg-red-950/40 hover:bg-[#fee2e2] dark:hover:bg-red-900/50 border border-[#fca5a5] dark:border-red-800 text-[11px] font-medium text-[#991b1b] dark:text-red-300 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  Select Issues
                </button>
              )}

              <button
                type="button"
                disabled={visibleRowIds.length === 0 || scanning || applying}
                onClick={tickHalfBpmVisible}
                {...infoTip(
                  'Bulk Select Tracks Under 88 BPM',
                  'Quickly selects every visible track stored below 88 BPM so you can analyze or ×2 restore any halved BPMs back to their original tempo.'
                )}
                className="px-2 py-1 rounded bg-[#fef2f2] dark:bg-red-950/40 hover:bg-[#fee2e2] dark:hover:bg-red-900/50 border border-[#fca5a5] dark:border-red-800 text-[11px] font-medium text-[#991b1b] dark:text-red-300 disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                Select &lt;88 BPM
              </button>

              <button
                type="button"
                disabled={visibleRowIds.length === 0 || scanning || applying}
                onClick={tickMissingAudioVisible}
                {...infoTip(
                  'Bulk Select DB-Only Tracks',
                  'Selects all visible tracks that still need audio files attached so you can link their audio files in one step.'
                )}
                className="px-2 py-1 rounded bg-[#fffbeb] dark:bg-amber-950/40 hover:bg-[#fef3c7] dark:hover:bg-amber-900/50 border border-[#fde68a] dark:border-amber-800 text-[11px] text-[#92400e] dark:text-amber-300 disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                Missing Audio
              </button>

              <button
                type="button"
                disabled={visibleRowIds.length === 0 || scanning || applying}
                onClick={invertVisibleSelection}
                {...infoTip(
                  'Invert Bulk Selection',
                  'Flips the selection across all currently visible tracks.'
                )}
                className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[11px] text-[#4b586e] dark:text-slate-300 disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                Invert
              </button>

              <button
                type="button"
                disabled={checkedIds.size === 0 || scanning || applying}
                onClick={() => setCheckedIds(new Set())}
                {...infoTip(
                  'Clear Bulk Selection',
                  'Clears all selected track checkboxes (Esc).'
                )}
                className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[11px] text-[#4b586e] dark:text-slate-300 disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                Clear ({checkedInPlaylistIds.length})
              </button>
            </div>

            {results.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="flex rounded border border-[#cbd5e1] dark:border-slate-600 overflow-hidden text-[11px]">
                  <button
                    type="button"
                    onClick={() => setFilterMode('issues')}
                    {...infoTip(
                      'Issues Tab',
                      'Shows only tracks with detected beatgrid drift, Beat 1 phase error, BPM mismatch, or missing/outdated waveforms.'
                    )}
                    className={`px-2 py-1 cursor-pointer whitespace-nowrap ${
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
                    {...infoTip(
                      'All Audited Tracks Tab',
                      'Shows every scanned track in the selected playlist, including both tracks with issues and healthy tracks.'
                    )}
                    className={`px-2 py-1 border-l border-[#cbd5e1] dark:border-slate-600 cursor-pointer whitespace-nowrap ${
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
                    {...infoTip(
                      'Healthy Tracks Tab',
                      'Shows tracks whose Engine DJ beatgrid and overview waveform passed verification with no corrections needed.'
                    )}
                    className={`px-2 py-1 border-l border-[#cbd5e1] dark:border-slate-600 cursor-pointer whitespace-nowrap ${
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
                  disabled={scanning || applying || stats.issuesRows === 0}
                  onClick={() => setAuthorizedForScope(true)}
                  {...infoTip(
                    checkedInPlaylistIds.length > 0
                      ? 'Tick Fixes for Picked Tracks'
                      : 'Tick All Fixable',
                    checkedInPlaylistIds.length > 0
                      ? 'Approves fixes in the Fix column only for the tracks currently ticked in the Pick column.'
                      : 'Selects every unlocked issue row that has a verified repair ready so you can authorize them all together.'
                  )}
                  className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[11px] text-[#141b26] dark:text-slate-100 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  {checkedInPlaylistIds.length > 0 ? 'Fix Picked' : 'Tick All Fixable'}
                </button>
                <button
                  type="button"
                  disabled={scanning || applying || stats.authorizedCount === 0}
                  onClick={() => setAuthorizedForScope(false)}
                  {...infoTip(
                    checkedInPlaylistIds.length > 0
                      ? 'Untick Fixes on Picked Tracks'
                      : 'Clear Authorizations',
                    'Unticks fix approval checkboxes so no tracks are modified until you re-tick them.'
                  )}
                  className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[11px] text-[#4b586e] dark:text-slate-300 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  Clear Fixes
                </button>
                <button
                  type="button"
                  disabled={scanning || applying}
                  onClick={() => {
                    setResults([]);
                    setFilterMode('all');
                  }}
                  {...infoTip(
                    'Back to Full Playlist View',
                    'Clears the current scan/review list and shows every track in the selected playlist(s) again.'
                  )}
                  className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[11px] text-[#4b586e] dark:text-slate-300 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  Show Playlist
                </button>
              </div>
            )}
          </div>
        </div>

        {checkedInPlaylistIds.length > 0 && !applying && (
          <div className="bg-[#f0f9ff] dark:bg-cyan-950/40 border border-[#7dd3fc] dark:border-cyan-800 rounded-md px-3 py-1.5 shrink-0 flex flex-wrap items-center justify-between gap-2 text-[11.5px] shadow-2xs">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[#0c4a6e] dark:text-cyan-200 font-mono-num">
                Bulk Selected: {checkedInPlaylistIds.length} track{checkedInPlaylistIds.length === 1 ? '' : 's'}
              </span>
              <span className="text-[10.5px] text-[#475569] dark:text-slate-400 hidden sm:inline">
                Drag mouse to box-select · Shift+Click range · Ctrl+Click toggle · Ctrl+A all · Esc clear
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={scanning || applying}
                onClick={() => void handleStartBpmRestoreScan(checkedInPlaylistIds)}
                {...infoTip(
                  'Check & Restore Original BPM (Audio + Web)',
                  'Analyzes real audio beat transients and searches online databases for the original published BPM of all selected tracks in one step.'
                )}
                className="px-2.5 py-1 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40 whitespace-nowrap"
              >
                <RotateCcw size={11} />
                Check &amp; Restore BPM ({checkedInPlaylistIds.length})
              </button>
              <button
                type="button"
                disabled={scanning || applying}
                onClick={() => handleOctaveBpmAdjust(checkedInPlaylistIds, 2)}
                className="px-2 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-900/60 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200 font-semibold cursor-pointer disabled:opacity-40 whitespace-nowrap"
              >
                ×2 BPM
              </button>
              <button
                type="button"
                disabled={scanning || applying}
                onClick={() => handleOctaveBpmAdjust(checkedInPlaylistIds, 0.5)}
                className="px-2 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#334155] dark:text-slate-200 font-semibold cursor-pointer disabled:opacity-40 whitespace-nowrap"
              >
                ÷2 BPM
              </button>
              <button
                type="button"
                disabled={scanning || applying}
                onClick={() => void handleStartScan(checkedInPlaylistIds)}
                className="px-2 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 font-medium cursor-pointer disabled:opacity-40 whitespace-nowrap"
              >
                Full Audit ({checkedInPlaylistIds.length})
              </button>
              {results.length > 0 && (
                <button
                  type="button"
                  disabled={scanning || applying}
                  onClick={() => setAuthorizedForScope(true)}
                  className="px-2 py-1 rounded bg-[#ecfdf5] dark:bg-emerald-950/60 hover:bg-[#d1fae5] dark:hover:bg-emerald-900/60 border border-[#6ee7b7] dark:border-emerald-700 text-[#065f46] dark:text-emerald-300 font-semibold cursor-pointer disabled:opacity-40 whitespace-nowrap"
                >
                  Authorize Selected
                </button>
              )}
              <button
                type="button"
                disabled={scanning || applying}
                onClick={() => setCheckedIds(new Set())}
                className="px-2 py-1 rounded bg-transparent hover:bg-[#e0f2fe] dark:hover:bg-slate-800 text-[#475569] dark:text-slate-300 cursor-pointer whitespace-nowrap"
              >
                Clear
              </button>
            </div>
          </div>
        )}

        {applying && (
          <WorkspaceProgressBar
            tone="emerald"
            label="Authorize & Fix"
            done={applyProgress.done}
            total={applyProgress.total}
            detail={applyProgress.detail}
          />
        )}

        {/* Track Picker (Pre-Scan) OR Audit Review Table (Post-Scan), both Virtualized */}
        <div className="flex-1 min-h-0 bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-md flex flex-col overflow-hidden shadow-2xs">
          {results.length === 0 ? (
            <div className="grid grid-cols-[38px_36px_1.4fr_110px_86px_1.1fr_80px] bg-[#eef2f7] dark:bg-[#1e293b] text-[#4b586e] dark:text-slate-300 text-[11.5px] font-semibold border-b border-[#d6deea] dark:border-slate-700 px-2.5 py-1.5 shrink-0 items-center">
              <div
                className="flex justify-center"
                {...infoTip(
                  'Pick All Visible Tracks',
                  'Tick or untick all visible tracks to attach audio files, unlock beatgrids, or scan only chosen tracks.'
                )}
              >
                <input
                  ref={headerCheckboxRef}
                  type="checkbox"
                  checked={allVisibleChecked}
                  disabled={visibleRowIds.length === 0}
                  onChange={toggleAllVisibleChecked}
                  className="accent-[#0891b2] cursor-pointer"
                />
              </div>
              <div className="text-center">#</div>
              <div>Track / Artist / Filename</div>
              <div className="text-center">Audio Source</div>
              <div className="text-right pr-2">DB BPM</div>
              <div>DB Beatgrid &amp; Waveform State</div>
              <div className="text-center">Cues</div>
            </div>
          ) : (
            <div className="grid grid-cols-[38px_42px_32px_1.2fr_102px_112px_68px_1.4fr_84px] bg-[#eef2f7] dark:bg-[#1e293b] text-[#4b586e] dark:text-slate-300 text-[11.5px] font-semibold border-b border-[#d6deea] dark:border-slate-700 px-2.5 py-1.5 shrink-0 items-center">
              <div
                className="flex justify-center"
                {...infoTip(
                  'Pick All Visible Tracks',
                  'Tick tracks here to attach audio files, re-check specific rows, unlock beatgrids, or toggle fixes in batch.'
                )}
              >
                <input
                  ref={headerCheckboxRef}
                  type="checkbox"
                  checked={allVisibleChecked}
                  disabled={visibleRowIds.length === 0}
                  onChange={toggleAllVisibleChecked}
                  className="accent-[#0891b2] cursor-pointer"
                />
              </div>
              <div
                className="flex items-center justify-center gap-1"
                {...infoTip(
                  'Bulk Authorize All Visible Fixable Tracks',
                  'Ticks or unticks fix authorization across every visible fixable track. Tip: Shift+Click any Fix checkbox to toggle a range.'
                )}
              >
                <input
                  ref={fixHeaderCheckboxRef}
                  type="checkbox"
                  checked={allVisibleFixAuthorized}
                  disabled={visibleFixableRows.length === 0 || scanning || applying}
                  onChange={toggleAllVisibleFixAuthorized}
                  className="accent-[#059669] cursor-pointer"
                />
                <span>Fix</span>
              </div>
              <div className="text-center">#</div>
              <div>Track / Artist</div>
              <div className="text-center">Source</div>
              <div className="text-right pr-2">BPM (Now→Fix)</div>
              <div className="text-right pr-2">Phase</div>
              <div>Detected Issues</div>
              <div className="text-center">Cues</div>
            </div>
          )}

          <div
            ref={auditListRef}
            onMouseDown={(e) => trackMarquee.startMarquee(e, 'marquee')}
            className="flex-1 overflow-y-auto select-none"
          >
            {!lib ? (
              <div className="h-full flex flex-col items-center justify-center p-6 text-center text-[#5c687d] dark:text-slate-400 gap-2">
                <Wrench size={24} className="text-[#0891b2] dark:text-cyan-400" />
                <div className="text-[14px] font-semibold text-[#141b26] dark:text-slate-100">
                  Non-Destructive Beatgrid &amp; Waveform Audit
                </div>
                <p className="text-[12.5px] max-w-[500px]">
                  Load your Engine DJ database first, then tick the tracks you want to attach audio files to, unlock, scan, or repair.
                </p>
              </div>
            ) : results.length === 0 ? (
              filteredPreScanTracks.length === 0 ? (
                <div className="p-8 text-center text-[13px] text-[#64748b] dark:text-slate-400">
                  {targetTracks.length === 0
                    ? 'This playlist has no tracks yet.'
                    : 'No tracks match your filter.'}
                </div>
              ) : (
                <div
                  className="relative w-full"
                  style={{ height: `${auditVirtualizer.getTotalSize()}px` }}
                >
                  {auditVirtualizer.getVirtualItems().map((vRow) => {
                    const t = filteredPreScanTracks[vRow.index];
                    if (!t) return null;
                    const isPicked = checkedIds.has(t.id);
                    const isRowSelected = preScanInspector?.track.id === t.id;
                    const isRowPlaying = playingTrackId === t.id;
                    const hasAudio = trackReadyMap.get(t.id) ?? false;
                    const pd = lib.performanceData(t.id);
                    const hasBeat = Boolean(pd?.beatData && pd.beatData.length > 0);
                    const hasWave = Boolean(
                      pd?.overviewWaveFormData && pd.overviewWaveFormData.length > 0
                    );
                    const cueCnt = pd?.quickCues
                      ? (() => {
                          try {
                            return decodeQuickCues(pd.quickCues).cues.filter(
                              (c) => c.pos !== undefined && c.pos >= 0
                            ).length;
                          } catch {
                            return 0;
                          }
                        })()
                      : 0;

                    return (
                      <div
                        key={t.id}
                        onClick={(e) => {
                          if (trackMarquee.consumeJustDragged()) return;
                          if (e.shiftKey) {
                            e.preventDefault();
                            toggleCheckedTrack(t.id, true);
                          } else if (e.ctrlKey || e.metaKey) {
                            e.preventDefault();
                            toggleCheckedTrack(t.id, false);
                          } else {
                            lastCheckAnchorRef.current = t.id;
                          }
                          setPreScanTrackId(t.id);
                          setInspectorHidden(false);
                        }}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          height: `${vRow.size}px`,
                          transform: `translateY(${vRow.start}px)`,
                        }}
                        className={`grid grid-cols-[38px_36px_1.4fr_110px_86px_1.1fr_80px] items-center px-2.5 text-[12px] cursor-pointer transition-colors border-b border-[#e2e8f0] dark:border-slate-700/80 ${
                          isRowSelected
                            ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100'
                            : isPicked
                            ? 'bg-[#f0f9ff] dark:bg-cyan-950/25 text-[#141b26] dark:text-slate-100'
                            : 'hover:bg-[#f8fafc] dark:hover:bg-slate-800/60 text-[#141b26] dark:text-slate-200'
                        }`}
                      >
                        <div
                          className="flex justify-center"
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            trackMarquee.startMarquee(e, 'paint', t.id);
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (trackMarquee.consumeJustDragged()) return;
                            toggleCheckedTrack(t.id, e.shiftKey);
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={isPicked}
                            onChange={() => {}}
                            {...infoTip(
                              'Pick Track',
                              'Tick tracks to attach audio files, unlock locked beatgrids, or scan only your chosen tracks (Shift+Click selects a range).'
                            )}
                            className="accent-[#0891b2] cursor-pointer"
                          />
                        </div>

                        <div className="text-center font-mono-num text-[#64748b] dark:text-slate-400">
                          {vRow.index + 1}
                        </div>

                        <div className="min-w-0 pr-2 flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onPlayTrack(t);
                            }}
                            {...infoTip('Audition Track', 'Play or pause track preview.')}
                            className={`w-5 h-5 rounded flex items-center justify-center shrink-0 border cursor-pointer ${
                              isRowPlaying
                                ? 'bg-[#0891b2] border-[#0891b2] text-white'
                                : 'bg-[#f8fafc] dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 hover:text-[#0891b2]'
                            }`}
                          >
                            <Play size={10} />
                          </button>
                          <div className="min-w-0">
                            <div className="truncate font-semibold">
                              {t.title || t.filename || `Track #${t.id}`}
                            </div>
                            <div className="truncate text-[10.5px] text-[#64748b] dark:text-slate-400">
                              {t.artist || t.filename || t.path}
                            </div>
                          </div>
                        </div>

                        {/* Source + Attach file shortcut */}
                        <div className="flex items-center justify-center gap-1">
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                              hasAudio
                                ? 'bg-[#ecfdf5] dark:bg-emerald-950/50 border-[#a7f3d0] dark:border-emerald-800 text-[#065f46] dark:text-emerald-300'
                                : 'bg-[#fffbeb] dark:bg-amber-950/50 border-[#fde68a] dark:border-amber-800 text-[#92400e] dark:text-amber-300'
                            }`}
                          >
                            {hasAudio ? 'Audio' : 'DB Only'}
                          </span>
                          {onBindAudioFiles && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenAttachFiles([t.id]);
                              }}
                              {...infoTip(
                                'Attach Audio File to Track',
                                `Choose an audio file on disk to bind directly to "${t.title || t.filename}".`
                              )}
                              className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/70 border border-[#cbd5e1] dark:border-slate-600 text-[#0c4a6e] dark:text-cyan-300 cursor-pointer"
                            >
                              {hasAudio ? 'Swap' : '+ File'}
                            </button>
                          )}
                        </div>

                        <div className="text-right pr-2 font-mono-num text-[11.5px]">
                          {t.bpmAnalyzed > 0 ? t.bpmAnalyzed.toFixed(1) : '—'}
                        </div>

                        <div className="min-w-0 pr-2 flex flex-wrap gap-1 items-center">
                          {t.isBeatGridLocked && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#fffbeb] dark:bg-amber-950/60 border border-[#fde68a] dark:border-amber-800 text-[#92400e] dark:text-amber-300">
                              <Lock size={9} />
                              Locked
                            </span>
                          )}
                          {!hasBeat && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#fef2f2] dark:bg-red-950/60 border border-[#fca5a5] dark:border-red-800 text-[#991b1b] dark:text-red-300">
                              No Beatgrid
                            </span>
                          )}
                          {!hasWave && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#fef2f2] dark:bg-red-950/60 border border-[#fca5a5] dark:border-red-800 text-[#991b1b] dark:text-red-300">
                              No Waveform
                            </span>
                          )}
                          {hasBeat && hasWave && !t.isBeatGridLocked && (
                            <span className="text-[11px] text-[#4b586e] dark:text-slate-400">
                              Ready to audit
                            </span>
                          )}
                          {t.isBeatGridLocked && onUnlockTrackGrid && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void onUnlockTrackGrid(t.id);
                              }}
                              {...infoTip(
                                'Unlock Beatgrid',
                                'Removes Engine DJ beatgrid lock for this track.'
                              )}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] border border-[#cbd5e1] dark:border-slate-600 text-[#0c4a6e] dark:text-cyan-300 cursor-pointer"
                            >
                              <Unlock size={9} />
                              Unlock
                            </button>
                          )}
                        </div>

                        <div className="text-center font-mono-num text-[11px] text-[#64748b] dark:text-slate-400">
                          {cueCnt > 0 ? `${cueCnt} cues` : '—'}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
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
                  const isPicked = checkedIds.has(r.trackId);
                  const isSelected = inspectedResult?.trackId === r.trackId;
                  const isRowPlaying = playingTrackId === r.trackId;
                  const hasLiveAudio = r.checkedWithAudio || (trackReadyMap.get(r.trackId) ?? false);
                  return (
                    <div
                      key={r.trackId}
                      onClick={(e) => {
                        if (trackMarquee.consumeJustDragged() || fixMarquee.consumeJustDragged()) return;
                        if (e.shiftKey) {
                          e.preventDefault();
                          toggleCheckedTrack(r.trackId, true);
                        } else if (e.ctrlKey || e.metaKey) {
                          e.preventDefault();
                          toggleCheckedTrack(r.trackId, false);
                        } else {
                          lastCheckAnchorRef.current = r.trackId;
                        }
                        setActiveTrackId(r.trackId);
                        setInspectorHidden(false);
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
                      className={`grid grid-cols-[38px_42px_32px_1.2fr_102px_112px_68px_1.4fr_84px] items-center px-2.5 text-[12px] cursor-pointer transition-colors border-b border-[#e2e8f0] dark:border-slate-700/80 ${
                        isSelected
                          ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100'
                          : isPicked
                          ? 'bg-[#f0f9ff] dark:bg-cyan-950/25 text-[#141b26] dark:text-slate-100'
                          : r.status === 'needs_fix'
                          ? 'bg-[#fffcfc] dark:bg-red-950/15 hover:bg-[#fef2f2]/60 dark:hover:bg-red-950/30 text-[#141b26] dark:text-slate-100'
                          : 'hover:bg-[#f8fafc] dark:hover:bg-slate-800/60 text-[#141b26] dark:text-slate-200'
                      }`}
                    >
                      {/* Pick track checkbox (for files, re-checks, unlocking, batch toggling) */}
                      <div
                        className="flex justify-center"
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          trackMarquee.startMarquee(e, 'paint', r.trackId);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (trackMarquee.consumeJustDragged()) return;
                          toggleCheckedTrack(r.trackId, e.shiftKey);
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={isPicked}
                          onChange={() => {}}
                          {...infoTip(
                            'Pick Track',
                            'Select this track to attach audio files, re-check, unlock beatgrid, or toggle fix authorization (drag mouse or Shift+Click to bulk select).'
                          )}
                          className="accent-[#0891b2] cursor-pointer"
                        />
                      </div>

                      {/* Fix Auth checkbox */}
                      <div
                        className="flex justify-center"
                        onMouseDown={(e) => {
                          if (!r.canApplyFix) return;
                          e.stopPropagation();
                          fixMarquee.startMarquee(e, 'paint', r.trackId);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (fixMarquee.consumeJustDragged()) return;
                          toggleAuthorizeRow(r.trackId, e.shiftKey);
                        }}
                      >
                        {r.canApplyFix ? (
                          <input
                            type="checkbox"
                            checked={r.authorize}
                            onChange={() => {}}
                            {...infoTip(
                              'Authorize Fix',
                              'Tick to authorize writing this track\'s repaired beatgrid and waveform to Engine DJ m.db.'
                            )}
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
                            const tr = rowsById.get(r.trackId);
                            if (tr) onPlayTrack(tr);
                          }}
                          {...infoTip('Audition Track', 'Play or pause track preview.')}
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

                      {/* Audio verified / DB only + File button */}
                      <div className="flex items-center justify-center gap-1">
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                            hasLiveAudio
                              ? 'bg-[#ecfdf5] dark:bg-emerald-950/50 border-[#a7f3d0] dark:border-emerald-800 text-[#065f46] dark:text-emerald-300'
                              : 'bg-[#fffbeb] dark:bg-amber-950/50 border-[#fde68a] dark:border-amber-800 text-[#92400e] dark:text-amber-300'
                          }`}
                        >
                          {r.checkedWithAudio ? 'Audio' : hasLiveAudio ? 'Linked' : 'DB Only'}
                        </span>
                        {onBindAudioFiles && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenAttachFiles([r.trackId]);
                            }}
                            {...infoTip(
                              'Attach Audio File',
                              `Bind a local audio file directly to "${r.title}" and re-verify its beatgrid and waveform.`
                            )}
                            className="px-1 py-0.5 rounded text-[9.5px] font-medium bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/70 border border-[#cbd5e1] dark:border-slate-600 text-[#0c4a6e] dark:text-cyan-300 cursor-pointer"
                          >
                            {hasLiveAudio ? 'File' : '+ File'}
                          </button>
                        )}
                      </div>

                      {/* BPM Now -> Fix (+ Web original reference) */}
                      <div className="text-right pr-2 font-mono-num text-[11.5px] leading-tight">
                        <div>
                          {Math.abs(r.proposedBpm - r.currentBpm) >= 0.04 && r.canApplyFix ? (
                            <span>
                              <span className="text-[#dc2626] dark:text-red-400 line-through mr-1">
                                {r.currentBpm > 0 ? r.currentBpm.toFixed(2) : '?'}
                              </span>
                              <span className="text-[#059669] dark:text-emerald-400 font-semibold">
                                {r.proposedBpm.toFixed(2)}
                              </span>
                            </span>
                          ) : r.currentBpm > 0 ? (
                            <span>{r.currentBpm.toFixed(2)}</span>
                          ) : (
                            <span className="text-[#94a3b8] dark:text-slate-500">—</span>
                          )}
                        </div>
                        {r.webBpm?.found && r.webBpm.bpm && (
                          <div
                            {...infoTip(
                              `Web Original BPM: ${r.webBpm.bpm} BPM`,
                              [
                                r.webBpm.matchedArtist || r.webBpm.matchedTitle
                                  ? `Matched: ${[r.webBpm.matchedArtist, r.webBpm.matchedTitle].filter(Boolean).join(' - ')}`
                                  : null,
                                r.webBpm.note || null,
                                r.webBpm.sources[0]?.title ? `Source: ${r.webBpm.sources[0].title}` : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')
                            )}
                            className="text-[9.5px] text-[#0891b2] dark:text-cyan-400 truncate"
                          >
                            Web {r.webBpm.bpm}
                          </div>
                        )}
                      </div>

                      {/* Phase delta */}
                      <div className="text-right pr-2 font-mono-num text-[11.5px]">
                        {Math.abs(r.phaseDeltaMs) >= 12 ? (
                          <span className="text-[#dc2626] dark:text-red-400 font-semibold">
                            {r.phaseDeltaMs >= 0 ? `+${r.phaseDeltaMs}` : r.phaseDeltaMs}ms
                          </span>
                        ) : (
                          <span className="text-[#64748b] dark:text-slate-400">
                            {r.phaseDeltaMs === 0 ? '0ms' : `${r.phaseDeltaMs > 0 ? '+' : ''}${r.phaseDeltaMs}ms`}
                          </span>
                        )}
                      </div>

                      {/* Detected issues summary */}
                      <div className="min-w-0 pr-2 flex flex-wrap gap-1 items-center overflow-hidden">
                        {r.issues.length === 0 ? (
                          <span className="text-[11px] text-[#059669] dark:text-emerald-400 truncate">
                            {r.checkedWithAudio && r.webBpm?.found
                              ? `Beatgrid, waveform & web BPM (${r.webBpm.bpm}) verified`
                              : r.checkedWithAudio
                              ? 'Beatgrid & waveform accurate'
                              : r.webBpm?.found
                              ? `BPM verified via web (${r.webBpm.bpm} BPM)`
                              : 'DB structure OK (attach audio to verify kicks)'}
                          </span>
                        ) : (
                          r.issues.map((iss, idx) => (
                            <span
                              key={idx}
                              {...infoTip(iss.label, iss.detail)}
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
                              void (async () => {
                                await onUnlockTrackGrid(r.trackId);
                                await handleStartScan([r.trackId]);
                              })();
                            }}
                            {...infoTip(
                              'Unlock Beatgrid',
                              'Unlocks this track\'s beatgrid in Engine DJ m.db and re-scans it immediately.'
                            )}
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
                            {...infoTip(
                              'Snap Existing Hot Cues',
                              `Re-aligns ${r.cueCount} stored hot cue(s) onto the repaired beatgrid bars when applied.`
                            )}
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
        {(inspectedResult || preScanInspector) && inspectorHidden ? (
          <div className="bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-md px-3 py-1.5 shrink-0 flex items-center justify-between gap-2 text-[11.5px] shadow-2xs">
            <span className="text-[#4b586e] dark:text-slate-400 truncate">
              <strong className="text-[#0891b2] dark:text-cyan-400 uppercase tracking-wider text-[10.5px] mr-1.5">
                Waveform Preview
              </strong>
              Collapsed — click any track row or press Show Preview to inspect beatgrid &amp; waveform.
            </span>
            <button
              type="button"
              onClick={() => setInspectorHidden(false)}
              className="px-2 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#0c4a6e] dark:text-cyan-300 font-medium cursor-pointer whitespace-nowrap shrink-0"
            >
              Show Preview
            </button>
          </div>
        ) : inspectedResult ? (
          <div className="bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-md p-2.5 shrink-0 max-h-[46%] overflow-y-auto shadow-2xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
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

              <div className="flex items-center gap-1.5 shrink-0">
                <div className="inline-flex rounded border border-[#cbd5e1] dark:border-slate-600 overflow-hidden text-[11px] shrink-0">
                  <button
                    type="button"
                    disabled={scanning || applying}
                    onClick={() => void handleStartBpmRestoreScan([inspectedResult.trackId], true)}
                    {...infoTip(
                      webBpmEnabled ? 'Check BPM (Audio + Web)' : 'Check BPM (Audio Only)',
                      webBpmEnabled
                        ? 'Runs full-rate audio beatgrid analysis together with a fresh web search for this track’s original published BPM.'
                        : 'Runs full-rate audio beatgrid analysis only (Web BPM Search is turned OFF).'
                    )}
                    className="px-2 py-0.5 bg-[#f0f9ff] dark:bg-cyan-950/60 hover:bg-[#e0f2fe] dark:hover:bg-cyan-900/70 text-[#0c4a6e] dark:text-cyan-200 font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-40"
                  >
                    <Globe size={10} />
                    Check BPM
                  </button>
                  <button
                    type="button"
                    disabled={scanning || applying}
                    onClick={() => handleOctaveBpmAdjust([inspectedResult.trackId], 2)}
                    {...infoTip(
                      'Double BPM (×2)',
                      'Doubles this track’s BPM and beatgrid while keeping Beat 1 locked to the exact same audio sample.'
                    )}
                    className="px-2 py-0.5 border-l border-[#cbd5e1] dark:border-slate-600 bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 text-[#0c4a6e] dark:text-cyan-300 font-semibold cursor-pointer whitespace-nowrap disabled:opacity-40"
                  >
                    ×2
                  </button>
                  <button
                    type="button"
                    disabled={scanning || applying}
                    onClick={() => handleOctaveBpmAdjust([inspectedResult.trackId], 0.5)}
                    {...infoTip(
                      'Halve BPM (÷2)',
                      'Halves this track’s BPM and beatgrid while keeping Beat 1 locked to the exact same audio sample.'
                    )}
                    className="px-2 py-0.5 border-l border-[#cbd5e1] dark:border-slate-600 bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 text-[#334155] dark:text-slate-300 font-semibold cursor-pointer whitespace-nowrap disabled:opacity-40"
                  >
                    ÷2
                  </button>
                </div>
                {inspectedResult.canApplyFix && (
                  <div className="flex rounded border border-[#cbd5e1] dark:border-slate-600 overflow-hidden text-[11px] shrink-0">
                    <button
                      type="button"
                      onClick={() => setCompareMode('before')}
                      {...infoTip(
                        'Before (Current m.db)',
                        'Shows the existing Engine DJ beatgrid bars, Beat 1 origin, and stored overview waveform before applying any repairs.'
                      )}
                      className={`px-2.5 py-0.5 cursor-pointer whitespace-nowrap ${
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
                      {...infoTip(
                        'After (Proposed Fix)',
                        'Previews the re-aligned kick-locked beatgrid, repaired overview waveform, and snapped hot cues before writing.'
                      )}
                      className={`px-2.5 py-0.5 border-l border-[#cbd5e1] dark:border-slate-600 cursor-pointer whitespace-nowrap ${
                        compareMode === 'proposed'
                          ? 'bg-[#059669] text-white font-semibold'
                          : 'bg-[#f8fafc] dark:bg-slate-800 text-[#4b586e] dark:text-slate-300 hover:bg-[#eef2f7] dark:hover:bg-slate-700'
                      }`}
                    >
                      After (Proposed Fix)
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setInspectorHidden(true)}
                  {...infoTip('Collapse Waveform Preview', 'Collapses the bottom waveform inspector to expand the audit table vertically.')}
                  className="p-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 hover:text-[#141b26] dark:hover:text-slate-100 cursor-pointer shrink-0"
                  aria-label="Hide waveform preview"
                >
                  <X size={12} />
                </button>
              </div>
            </div>

            {inspectedResult.webBpm && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-[#f0f9ff] dark:bg-cyan-950/35 border border-[#7dd3fc] dark:border-cyan-800/80 rounded px-2.5 py-1 text-[#0c4a6e] dark:text-cyan-200">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
                  <span className="inline-flex items-center gap-1 font-semibold">
                    <Globe size={11} className="text-[#0891b2] dark:text-cyan-400 shrink-0" />
                    {inspectedResult.webBpm.found && inspectedResult.webBpm.bpm ? (
                      <>
                        Web Original BPM:{' '}
                        <strong className="font-mono-num text-[#0369a1] dark:text-cyan-300">
                          {inspectedResult.webBpm.bpm} BPM
                        </strong>{' '}
                        <span className="text-[10px] font-normal opacity-80">
                          ({inspectedResult.webBpm.confidence} confidence
                          {inspectedResult.webBpm.genre ? ` · ${inspectedResult.webBpm.genre}` : ''})
                        </span>
                      </>
                    ) : inspectedResult.webBpm.error ? (
                      <span className="text-[#b45309] dark:text-amber-300">
                        Web BPM lookup unavailable: {inspectedResult.webBpm.error}
                      </span>
                    ) : (
                      <span>
                        Web BPM: No verified listing found
                        {inspectedResult.webBpm.note ? ` (${inspectedResult.webBpm.note})` : ''}
                      </span>
                    )}
                  </span>
                  {inspectedResult.webBpm.found &&
                    (inspectedResult.webBpm.matchedArtist || inspectedResult.webBpm.matchedTitle) && (
                      <span className="text-[10.5px] opacity-85 truncate max-w-[300px]">
                        Match:{' '}
                        {[inspectedResult.webBpm.matchedArtist, inspectedResult.webBpm.matchedTitle]
                          .filter(Boolean)
                          .join(' – ')}
                      </span>
                    )}
                  {inspectedResult.webBpm.sources.length > 0 && (
                    <span className="inline-flex flex-wrap items-center gap-1.5 text-[10.5px]">
                      <span className="opacity-75">Sources:</span>
                      {inspectedResult.webBpm.sources.slice(0, 3).map((src, sIdx) => (
                        <a
                          key={sIdx}
                          href={src.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-0.5 underline hover:text-[#0891b2] dark:hover:text-cyan-100"
                        >
                          {src.title}
                          <ExternalLink size={9} />
                        </a>
                      ))}
                    </span>
                  )}
                </div>
                {inspectedResult.webBpm.found &&
                  inspectedResult.webBpm.bpm &&
                  !inspectedResult.isBeatGridLocked &&
                  Math.abs(inspectedResult.webBpm.bpm - inspectedResult.proposedBpm) >= 0.4 && (
                    <button
                      type="button"
                      disabled={scanning || applying}
                      onClick={() => void handleApplyWebBpm(inspectedResult.trackId)}
                      className="px-2 py-0.5 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white text-[10.5px] font-semibold cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40"
                    >
                      Apply {inspectedResult.webBpm.bpm} BPM
                    </button>
                  )}
              </div>
            )}

            {(inspectedResult.detectedKey || inspectedResult.loudness) && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono-num bg-[#f0f9ff] dark:bg-cyan-950/30 border border-[#bae6fd] dark:border-cyan-800/70 rounded px-2.5 py-1 text-[#0c4a6e] dark:text-cyan-200">
                {inspectedResult.detectedKey && (
                  <span>
                    Key: <strong>{keyName(inspectedResult.currentKey) || 'None'}</strong>
                    {inspectedResult.proposedKey !== null ? (
                      <>
                        {' → '}
                        <strong className="text-[#059669] dark:text-emerald-400">
                          {inspectedResult.detectedKey.camelot} ({inspectedResult.detectedKey.musicalName})
                        </strong>
                      </>
                    ) : (
                      ` (audio ${inspectedResult.detectedKey.camelot})`
                    )}{' '}
                    [{Math.round(inspectedResult.detectedKey.confidence * 100)}%]
                  </span>
                )}
                {inspectedResult.loudness && (
                  <>
                    <span
                      className={
                        inspectedResult.loudness.isClipping
                          ? 'text-[#dc2626] dark:text-red-400 font-semibold'
                          : inspectedResult.loudness.isQuiet
                          ? 'text-[#d97706] dark:text-amber-400 font-semibold'
                          : ''
                      }
                    >
                      Loudness: <strong>{inspectedResult.loudness.integratedLufs.toFixed(1)} LUFS</strong>
                    </span>
                    <span>
                      Peak: <strong>{inspectedResult.loudness.peakDbfs.toFixed(1)} dBFS</strong>
                      {inspectedResult.loudness.clippedSamples > 0
                        ? ` (${inspectedResult.loudness.clippedSamples} clips)`
                        : ''}
                    </span>
                    <span>
                      Silence: Intro {inspectedResult.loudness.leadingSilenceSec.toFixed(1)}s · Outro{' '}
                      {inspectedResult.loudness.trailingSilenceSec.toFixed(1)}s
                    </span>
                  </>
                )}
              </div>
            )}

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
                compareMode === 'proposed' &&
                inspectedResult.authorizeSnapCues &&
                inspectedResult.proposedQuickCuesBlob
                  ? inspectedResult.proposedCueBars
                  : inspectedResult.beforeCueBars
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
              fontSize={cfg?.cue_font_size}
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
                  : 'Use Attach Audio Files or Attach Folder above to link audio for kick & waveform verification'
              }
              onSeek={(secs) => {
                const tr = rowsById.get(inspectedResult.trackId);
                if (tr) onPlayTrack(tr, secs);
              }}
              onCueClick={(secs) => {
                const tr = rowsById.get(inspectedResult.trackId);
                if (tr) onPlayTrack(tr, secs);
              }}
            />
          </div>
        ) : (
          preScanInspector && (
            <div className="bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-md p-2.5 shrink-0 max-h-[46%] overflow-y-auto shadow-2xs space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="font-bold text-[#141b26] dark:text-slate-100 truncate">
                    {preScanInspector.track.title || preScanInspector.track.filename}
                  </span>
                  <span className="text-[11px] font-mono-num text-[#4b586e] dark:text-slate-400">
                    m.db: Beat 1 @ {preScanInspector.originMs}ms ·{' '}
                    {preScanInspector.bpm.toFixed(2)} BPM ·{' '}
                    {fmtTime(preScanInspector.total * 1000)}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="inline-flex rounded border border-[#cbd5e1] dark:border-slate-600 overflow-hidden text-[11px] shrink-0">
                    <button
                      type="button"
                      disabled={scanning || applying}
                      onClick={() => void handleStartBpmRestoreScan([preScanInspector.track.id], true)}
                      {...infoTip(
                        webBpmEnabled ? 'Check BPM (Audio + Web)' : 'Check BPM (Audio Only)',
                        webBpmEnabled
                          ? 'Analyzes this track’s audio transients AND searches the web for its original published BPM in one click.'
                          : 'Analyzes this track’s audio transients only (Web BPM Search is turned OFF).'
                      )}
                      className="px-2 py-0.5 bg-[#f0f9ff] dark:bg-cyan-950/60 hover:bg-[#e0f2fe] dark:hover:bg-cyan-900/70 text-[#0c4a6e] dark:text-cyan-200 font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-40"
                    >
                      <Globe size={10} />
                      Check BPM
                    </button>
                    <button
                      type="button"
                      disabled={scanning || applying}
                      onClick={() => handleOctaveBpmAdjust([preScanInspector.track.id], 2)}
                      {...infoTip(
                        'Restore ×2 BPM',
                        'Doubles this track’s BPM and beatgrid while keeping Beat 1 locked to the exact same audio sample.'
                      )}
                      className="px-2 py-0.5 border-l border-[#cbd5e1] dark:border-slate-600 bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 text-[#0c4a6e] dark:text-cyan-300 font-semibold cursor-pointer whitespace-nowrap disabled:opacity-40"
                    >
                      ×2
                    </button>
                    <button
                      type="button"
                      disabled={scanning || applying}
                      onClick={() => handleOctaveBpmAdjust([preScanInspector.track.id], 0.5)}
                      {...infoTip(
                        'Halve ÷2 BPM',
                        'Halves this track’s BPM and beatgrid while keeping Beat 1 locked to the exact same audio sample.'
                      )}
                      className="px-2 py-0.5 border-l border-[#cbd5e1] dark:border-slate-600 bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 text-[#334155] dark:text-slate-300 font-semibold cursor-pointer whitespace-nowrap disabled:opacity-40"
                    >
                      ÷2
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setInspectorHidden(true)}
                    {...infoTip('Collapse Waveform Preview', 'Collapses the bottom waveform preview so more track rows are visible.')}
                    className="p-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 hover:text-[#141b26] dark:hover:text-slate-100 cursor-pointer shrink-0"
                    aria-label="Hide waveform preview"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
              <CueCanvas
                cues={preScanInspector.cues}
                total={preScanInspector.total}
                bars={preScanInspector.bars}
                beat={preScanInspector.beat}
                bands={preScanInspector.bands}
                fluidInfo={preScanInspector.info}
                fontSize={cfg?.cue_font_size}
                waveformTheme={cfg?.waveform_theme}
                showCueBars={cfg?.show_cue_bars}
                gridLocked={Boolean(preScanInspector.track.isBeatGridLocked)}
                bgClass="bg-[#f8fafc] dark:bg-[#0d1522]"
                playheadSec={
                  playingTrackId === preScanInspector.track.id ? playPosMs / 1000 : null
                }
                message={
                  preScanInspector.hasAudio
                    ? 'Audio attached — click Check Selected Playlist or Check Checked Tracks to verify beatgrid & waveform'
                    : 'Current Engine DJ m.db waveform & grid preview — click + File or Attach Audio Files to verify against audio'
                }
                onSeek={(secs) => onPlayTrack(preScanInspector.track, secs)}
                onCueClick={(secs) => onPlayTrack(preScanInspector.track, secs)}
              />
            </div>
          )
        )}
      </div>
      <MarqueeSelectionBox rect={trackMarquee.marqueeRect} tone="cyan" />
      <MarqueeSelectionBox rect={fixMarquee.marqueeRect} tone="emerald" />
    </div>
  );
};
