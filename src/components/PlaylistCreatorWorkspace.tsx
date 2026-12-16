import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDown,
  ArrowUp,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Disc3,
  Download,
  FolderPlus,
  ListMusic,
  ListOrdered,
  Pin,
  Play,
  RotateCcw,
  Settings,
  Sparkles,
  Square,
  Trash2,
  Wand2,
} from 'lucide-react';
import {
  endRcgDrag,
  moveIdsInOrder,
  peekRcgDrag,
  readRcgDrop,
  startRcgDrag,
} from '../core/dragDrop';
import { EngineLibrary, PlaylistRow, TrackRow } from '../core/engineLib';
import { exportM3u8 } from '../core/lexiconEngine';
import { PlaylistPickerModal } from './PlaylistPickerModal';
import {
  AnalyzedTrackMixItem,
  HARMONIC_RULE_OPTIONS,
  MIX_CURVE_OPTIONS,
  MixCurveStyle,
  PlaylistAnalysisResult,
  analyzeTracksForMixPlaylist,
  auditMixOrder,
  buildOptimalMixOrder,
} from '../core/playlistCreator';
import { AudioSourceMap, existingCueCount, fmtTime, keyName } from '../core/planRunner';
import {
  AppSettings,
  PlaylistCreatorSettings,
} from '../core/settingsStore';
import { infoTip } from './InfoTooltip';
import { WorkspaceProgressBar } from './WorkspaceProgressBar';

interface PlaylistCreatorWorkspaceProps {
  lib: EngineLibrary | null;
  rows: TrackRow[];
  playlists: PlaylistRow[];
  currentList: number | null;
  externalSelectedIds: Set<number>;
  cfg: AppSettings;
  audioSources: AudioSourceMap;
  playingTrackId: number | null;
  showDualDeck?: boolean;
  onLoadDeckTrack?: (slot: 'A' | 'B', track: TrackRow) => void;
  onUpdateMixSettings: (patch: Partial<PlaylistCreatorSettings>) => void;
  onOpenSettings: () => void;
  onPlayTrack: (track: TrackRow) => void;
  onStageDualDeckTransition: (deckA: TrackRow, deckB: TrackRow) => void;
  onCommitPlaylist: (payload: {
    title: string;
    parentFolderId: number | null;
    overwritePlaylistId?: number | null;
    saveMode?: 'create' | 'mark_only' | 'overwrite';
    markMixOrderInDb?: boolean;
    orderedTrackIds: number[];
    updates: Map<number, Uint8Array>;
    beatUpdates: Map<number, { beatData: Uint8Array; bpm?: number }>;
    writeCuesAndBeatgrids: boolean;
    onProgress?: (done: number, total: number, detail: string) => void;
  }) => Promise<void>;
  onClearMixMarks?: (trackIds: number[]) => Promise<void>;
  onExportDb?: () => Promise<void>;
  onStatus: (msg: string) => void;
}

type TrackViewScope = 'selected_playlists' | 'ticked_only' | 'all' | number;

function sanitizePlaylistFilename(name: string): string {
  return name
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120);
}

export const PlaylistCreatorWorkspace: React.FC<PlaylistCreatorWorkspaceProps> = ({
  lib,
  rows,
  playlists,
  currentList,
  externalSelectedIds,
  cfg,
  audioSources,
  playingTrackId,
  showDualDeck = false,
  onLoadDeckTrack,
  onUpdateMixSettings,
  onOpenSettings,
  onPlayTrack,
  onStageDualDeckTransition,
  onCommitPlaylist,
  onClearMixMarks,
  onExportDb,
  onStatus,
}) => {
  const mixCfg = cfg.playlist_creator;

  // Source track selection state (seed from Cue Generator/Dexicon selected tracks or active playlist)
  const [poolIds, setPoolIds] = useState<Set<number>>(() => {
    if (externalSelectedIds.size > 0) return new Set(externalSelectedIds);
    if (lib && currentList !== null) {
      return new Set(lib.playlistTracks(currentList));
    }
    return new Set();
  });

  // Track which playlist(s) the user chose so they stay clearly visible in Step 1
  const [selectedPlaylistIds, setSelectedPlaylistIds] = useState<number[]>(() =>
    lib && currentList !== null ? [currentList] : []
  );
  const [viewScope, setViewScope] = useState<TrackViewScope>(() => {
    if (lib && currentList !== null) return 'selected_playlists';
    if (externalSelectedIds.size > 0) return 'ticked_only';
    return 'all';
  });

  const [poolFilter, setPoolFilter] = useState<string>('');
  const [showMixRules, setShowMixRules] = useState<boolean>(() => !showDualDeck);
  const [showPlaylistWindow, setShowPlaylistWindow] = useState<boolean>(false);
  const [pinnedOpenerId, setPinnedOpenerId] = useState<number | null>(null);
  const [saveTargetMode, setSaveTargetMode] = useState<'create' | 'mark_only' | 'overwrite'>('create');
  const [overwritePlaylistId, setOverwritePlaylistId] = useState<number | null>(() =>
    currentList ?? playlists[0]?.id ?? null
  );
  const [playlistName, setPlaylistName] = useState<string>(() => {
    if (lib && currentList !== null) {
      return playlists.find((p) => p.id === currentList)?.title || '';
    }
    return '';
  });
  const playlistNameManuallyEditedRef = useRef<boolean>(false);
  const [targetFolderId, setTargetFolderId] = useState<number | null>(null);
  const [committing, setCommitting] = useState<boolean>(false);
  const [commitProgress, setCommitProgress] = useState<{
    done: number;
    total: number;
    detail: string;
  }>({ done: 0, total: 4, detail: '' });

  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ done: number; total: number; detail: string }>({
    done: 0,
    total: 0,
    detail: '',
  });
  const cancelRef = useRef<boolean>(false);

  const [analysisResult, setAnalysisResult] = useState<PlaylistAnalysisResult | null>(null);
  const [manualOrderIds, setManualOrderIds] = useState<number[] | null>(null);
  const [mixDragOver, setMixDragOver] = useState<{
    kind: 'zone' | 'card' | 'left';
    trackId?: number;
  } | null>(null);

  // When Dual Decks opens, automatically compact the Mix Rules accordion so the playlist track box stays uncovered
  useEffect(() => {
    if (showDualDeck) {
      setShowMixRules(false);
    }
  }, [showDualDeck]);

  // Keep selectedPlaylistIds & save bar synced when a library first loads with an active playlist
  // Reset stale Playlist Creator state only if a completely different Engine DJ database is opened
  const prevLibRef = useRef(lib);
  useEffect(() => {
    if (prevLibRef.current !== lib) {
      prevLibRef.current = lib;
      cancelRef.current = true;
      setAnalyzing(false);
      setAnalysisResult(null);
      setManualOrderIds(null);
      setPinnedOpenerId(null);
      setPoolFilter('');
      if (lib && currentList !== null) {
        const ids = lib.playlistTracks(currentList);
        const title = playlists.find((p) => p.id === currentList)?.title || '';
        setSelectedPlaylistIds([currentList]);
        setViewScope('selected_playlists');
        setPoolIds(new Set(ids));
        setOverwritePlaylistId(currentList);
        setPlaylistName(title);
      } else {
        setSelectedPlaylistIds([]);
        setViewScope('all');
        setPoolIds(new Set());
        setOverwritePlaylistId(playlists[0]?.id ?? null);
        setPlaylistName('');
      }
      playlistNameManuallyEditedRef.current = false;
      return;
    }
    if (lib && currentList !== null && selectedPlaylistIds.length === 0) {
      const ids = lib.playlistTracks(currentList);
      const title = playlists.find((p) => p.id === currentList)?.title || '';
      setSelectedPlaylistIds([currentList]);
      setViewScope('selected_playlists');
      setPoolIds(new Set(ids));
      setOverwritePlaylistId(currentList);
      if (title && !playlistNameManuallyEditedRef.current) {
        setPlaylistName(title);
      }
    }
  }, [lib, currentList, playlists, selectedPlaylistIds.length]);

  // Clean up poolIds if library reloads
  useEffect(() => {
    const valid = new Set(rows.map((r) => r.id));
    setPoolIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => valid.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [rows]);

  const rowById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const playlistById = useMemo(
    () => new Map(playlists.map((p) => [p.id, p])),
    [playlists]
  );

  const selectedPlaylistNames = useMemo(
    () =>
      selectedPlaylistIds
        .map((id) => playlistById.get(id)?.title)
        .filter((n): n is string => Boolean(n)),
    [selectedPlaylistIds, playlistById]
  );

  // Scoped base tracks preserving playlist order when viewing playlist(s)
  const scopedRows = useMemo(() => {
    if (viewScope === 'ticked_only') {
      return rows.filter((r) => poolIds.has(r.id));
    }
    if (typeof viewScope === 'number' && lib) {
      const seen = new Set<number>();
      const out: TrackRow[] = [];
      for (const tid of lib.playlistTracks(viewScope)) {
        if (seen.has(tid)) continue;
        seen.add(tid);
        const tr = rowById.get(tid);
        if (tr) out.push(tr);
      }
      return out;
    }
    if (viewScope === 'selected_playlists' && lib && selectedPlaylistIds.length > 0) {
      const seen = new Set<number>();
      const out: TrackRow[] = [];
      for (const lid of selectedPlaylistIds) {
        for (const tid of lib.playlistTracks(lid)) {
          if (seen.has(tid)) continue;
          seen.add(tid);
          const tr = rowById.get(tid);
          if (tr) out.push(tr);
        }
      }
      return out;
    }
    return rows;
  }, [viewScope, lib, rows, rowById, selectedPlaylistIds, poolIds]);

  const filteredPoolRows = useMemo(() => {
    const q = poolFilter.trim().toLowerCase();
    if (!q) return scopedRows;
    return scopedRows.filter((t) => {
      const hay = `${t.title} ${t.artist} ${t.genre || ''} ${t.bpmAnalyzed || ''} ${keyName(
        t.key
      )}`.toLowerCase();
      return hay.includes(q);
    });
  }, [scopedRows, poolFilter]);

  const folderPlaylists = useMemo(() => {
    const parentIds = new Set(
      playlists.map((p) => p.parent).filter((p): p is number => p !== null && p > 0)
    );
    return playlists.filter((p) => parentIds.has(p.id) || p.count === 0);
  }, [playlists]);

  // Preserve original playlist / view track order instead of sorting by Track.id
  const selectedTracks = useMemo(() => {
    const ordered: TrackRow[] = [];
    const seen = new Set<number>();
    for (const r of scopedRows) {
      if (poolIds.has(r.id) && !seen.has(r.id)) {
        seen.add(r.id);
        ordered.push(r);
      }
    }
    for (const r of rows) {
      if (poolIds.has(r.id) && !seen.has(r.id)) {
        seen.add(r.id);
        ordered.push(r);
      }
    }
    return ordered;
  }, [scopedRows, rows, poolIds]);

  const origPosById = useMemo(() => {
    const map = new Map<number, number>();
    selectedTracks.forEach((tr, idx) => map.set(tr.id, idx + 1));
    return map;
  }, [selectedTracks]);

  const anyDbMixMarked = useMemo(
    () =>
      selectedTracks.some(
        (t) =>
          (t.playOrder !== null && t.playOrder !== undefined && t.playOrder > 0) ||
          /\[Mix #\d+/i.test(t.comment || '')
      ),
    [selectedTracks]
  );

  // Compute solved or manually adjusted ordered sequence
  const orderedSummary = useMemo(() => {
    if (!analysisResult || analysisResult.items.length === 0) return null;

    if (manualOrderIds && manualOrderIds.length > 0) {
      const byId = new Map(analysisResult.items.map((it) => [it.track.id, it]));
      const ordered = manualOrderIds
        .map((id) => byId.get(id))
        .filter((x): x is AnalyzedTrackMixItem => Boolean(x));
      if (ordered.length > 0) {
        return auditMixOrder(ordered, mixCfg);
      }
    }
    return buildOptimalMixOrder(analysisResult.items, mixCfg, pinnedOpenerId);
  }, [analysisResult, manualOrderIds, mixCfg, pinnedOpenerId]);

  const togglePoolTrack = (id: number) => {
    setPoolIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleImportExternal = () => {
    if (externalSelectedIds.size === 0) {
      onStatus('No tracks are currently selected in Cue Generator or Dexicon.');
      return;
    }
    setPoolIds(new Set(externalSelectedIds));
    setViewScope('ticked_only');
    onStatus(`Loaded ${externalSelectedIds.size} selected track(s) into Playlist Creator.`);
  };

  const buildCombinedPlaylistLabel = useCallback(
    (plIds: number[]): string => {
      const names = plIds
        .map((id) => playlistById.get(id)?.title?.trim())
        .filter((n): n is string => Boolean(n));
      if (names.length === 0) return '';
      if (names.length === 1) return names[0];
      if (names.length <= 3) return names.join(' + ');
      return `${names.slice(0, 2).join(' + ')} + ${names.length - 2} more`;
    },
    [playlistById]
  );

  const loadNewPlaylistSelection = useCallback(
    (
      plIds: number[],
      trackIds: number[],
      nextScope: TrackViewScope,
      preferredName?: string
    ) => {
      cancelRef.current = true;
      setAnalyzing(false);
      setAnalysisResult(null);
      setManualOrderIds(null);
      setPinnedOpenerId(null);
      setPoolFilter('');
      setPoolIds(new Set(trackIds));
      setSelectedPlaylistIds(plIds);
      setViewScope(nextScope);
      if (plIds.length > 0) {
        setOverwritePlaylistId(plIds[0]);
      }
      const resolvedName = (preferredName ?? '').trim() || buildCombinedPlaylistLabel(plIds);
      setPlaylistName(resolvedName);
      playlistNameManuallyEditedRef.current = false;
    },
    [buildCombinedPlaylistLabel]
  );

  const handleSelectCurrentPlaylist = () => {
    if (!lib || currentList === null) {
      onStatus('Pick a playlist in Cue Generator first, or open Choose Playlists...');
      return;
    }
    const ids = lib.playlistTracks(currentList);
    const activeTitle = playlistById.get(currentList)?.title || '';
    loadNewPlaylistSelection([currentList], ids, 'selected_playlists', activeTitle);
    onStatus(`Loaded ${ids.length} track(s) from "${activeTitle || 'active playlist'}".`);
  };

  const handleApplyFromPlaylistWindow = (
    trackIds: number[],
    mode: 'replace' | 'merge',
    suggestedTitle: string | undefined,
    chosenPlaylistIds: number[]
  ) => {
    if (mode === 'replace') {
      const resolvedName =
        buildCombinedPlaylistLabel(chosenPlaylistIds) || suggestedTitle || '';
      loadNewPlaylistSelection(
        chosenPlaylistIds,
        trackIds,
        'selected_playlists',
        resolvedName
      );
    } else {
      setPoolIds((prev) => {
        const next = new Set(prev);
        for (const id of trackIds) next.add(id);
        return next;
      });
      if (chosenPlaylistIds.length > 0) {
        setSelectedPlaylistIds((prev) => {
          const merged = Array.from(new Set([...prev, ...chosenPlaylistIds]));
          if (!playlistNameManuallyEditedRef.current && !playlistName.trim()) {
            const label = buildCombinedPlaylistLabel(merged) || suggestedTitle || '';
            if (label) setPlaylistName(label);
          }
          return merged;
        });
        setViewScope('selected_playlists');
      }
    }
    onStatus(
      `${mode === 'replace' ? 'Loaded' : 'Added'} ${trackIds.length} track(s) from ${chosenPlaylistIds.length || 1} playlist(s).`
    );
  };

  const handleAnalyzeAndOrder = async () => {
    if (!lib || selectedTracks.length === 0) {
      onStatus('Select at least 1 track on the left to analyse and sequence.');
      return;
    }

    cancelRef.current = false;
    setAnalyzing(true);
    setProgress({ done: 0, total: selectedTracks.length, detail: '' });
    setManualOrderIds(null);

    try {
      const res = await analyzeTracksForMixPlaylist(
        lib,
        selectedTracks,
        cfg,
        audioSources,
        (done, total, detail) => setProgress({ done, total, detail }),
        () => cancelRef.current
      );

      if (cancelRef.current) {
        onStatus('Playlist analysis cancelled.');
        return;
      }

      setAnalysisResult(res);
      const solved = buildOptimalMixOrder(res.items, mixCfg, pinnedOpenerId);
      const curveLabel =
        MIX_CURVE_OPTIONS.find((o) => o.id === mixCfg.curve)?.label || 'Mix Set';
      const bpmLabel =
        solved.bpmMin > 0
          ? `${Math.round(solved.bpmMin)}-${Math.round(solved.bpmMax)} BPM`
          : 'Auto BPM';
      setPlaylistName((prev) =>
        prev.trim() ? prev : `Mix Set (${bpmLabel}) · ${curveLabel.split(' ')[0]}`
      );
      onStatus(
        `Analysed ${res.items.length} track(s) using "${cfg.mode}" settings — avg mix compatibility ${solved.avgTransitionScore}%.`
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handleMoveEntry = (idx: number, dir: -1 | 1) => {
    if (!orderedSummary) return;
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= orderedSummary.entries.length) return;
    const ids = orderedSummary.entries.map((e) => e.item.track.id);
    const tmp = ids[idx];
    ids[idx] = ids[nextIdx];
    ids[nextIdx] = tmp;
    setManualOrderIds(ids);
  };

  const handleRemoveFromMix = (tid: number) => {
    if (!orderedSummary) return;
    const ids = orderedSummary.entries
      .map((e) => e.item.track.id)
      .filter((id) => id !== tid);
    setManualOrderIds(ids);
    if (pinnedOpenerId === tid) setPinnedOpenerId(null);
  };

  const handleDropIntoMixSequence = async (
    e: React.DragEvent,
    beforeTrackId?: number
  ) => {
    setMixDragOver(null);
    const payload = readRcgDrop(e);
    if (!payload || !lib) return;
    e.preventDefault();
    e.stopPropagation();

    if (payload.kind === 'playlist') {
      const plIds = lib.playlistTracks(payload.playlistId);
      if (plIds.length > 0) {
        const droppedTitle = playlistById.get(payload.playlistId)?.title?.trim() || '';
        setPoolIds((prev) => new Set([...prev, ...plIds]));
        setSelectedPlaylistIds((prev) =>
          prev.includes(payload.playlistId) ? prev : [...prev, payload.playlistId]
        );
        if (!playlistName.trim() && droppedTitle) {
          setPlaylistName(droppedTitle);
        }
        const plTracks = plIds
          .map((id) => rowById.get(id))
          .filter((r): r is TrackRow => Boolean(r));
        if (plTracks.length > 0) {
          cancelRef.current = false;
          setAnalyzing(true);
          setProgress({ done: 0, total: plTracks.length, detail: 'Loading playlist tracks...' });
          try {
            const res = await analyzeTracksForMixPlaylist(
              lib,
              plTracks,
              cfg,
              audioSources,
              (done, total, detail) => setProgress({ done, total, detail }),
              () => cancelRef.current
            );
            if (cancelRef.current) {
              onStatus('Dropped playlist analysis cancelled.');
              return;
            }
            setAnalysisResult((prev) => {
              if (!prev) return res;
              const byId = new Map(prev.items.map((it) => [it.track.id, it]));
              for (const it of res.items) byId.set(it.track.id, it);
              const mergedUpdates = new Map(prev.updates);
              res.updates.forEach((v, k) => mergedUpdates.set(k, v));
              const mergedBeats = new Map(prev.beatUpdates);
              res.beatUpdates.forEach((v, k) => mergedBeats.set(k, v));
              const mergedPreviews = new Map(prev.previews);
              res.previews.forEach((v, k) => mergedPreviews.set(k, v));
              return {
                items: Array.from(byId.values()),
                updates: mergedUpdates,
                beatUpdates: mergedBeats,
                previews: mergedPreviews,
              };
            });
            onStatus(`Dropped playlist tracks (${plTracks.length}) into Mix Preview.`);
          } finally {
            setAnalyzing(false);
          }
        }
      }
      return;
    }

    if (payload.kind === 'tracks' && payload.trackIds.length > 0) {
      const draggedIds = payload.trackIds;
      setPoolIds((prev) => new Set([...prev, ...draggedIds]));

      // Ensure all dragged tracks exist in analysisResult
      const existingIds = new Set(analysisResult?.items.map((it) => it.track.id) || []);
      const missingTracks = draggedIds
        .filter((id) => !existingIds.has(id))
        .map((id) => rowById.get(id))
        .filter((r): r is TrackRow => Boolean(r));

      let workingResult = analysisResult;
      if (missingTracks.length > 0) {
        cancelRef.current = false;
        setAnalyzing(true);
        setProgress({ done: 0, total: missingTracks.length, detail: 'Analysing dropped tracks...' });
        try {
          const extra = await analyzeTracksForMixPlaylist(
            lib,
            missingTracks,
            cfg,
            audioSources,
            (done, total, detail) => setProgress({ done, total, detail }),
            () => cancelRef.current
          );
          if (cancelRef.current) {
            onStatus('Track drop analysis cancelled.');
            return;
          }
          if (!workingResult) {
            workingResult = extra;
          } else {
            const byId = new Map(workingResult.items.map((it) => [it.track.id, it]));
            for (const it of extra.items) byId.set(it.track.id, it);
            const mergedUpdates = new Map(workingResult.updates);
            extra.updates.forEach((v, k) => mergedUpdates.set(k, v));
            const mergedBeats = new Map(workingResult.beatUpdates);
            extra.beatUpdates.forEach((v, k) => mergedBeats.set(k, v));
            const mergedPreviews = new Map(workingResult.previews);
            extra.previews.forEach((v, k) => mergedPreviews.set(k, v));
            workingResult = {
              items: Array.from(byId.values()),
              updates: mergedUpdates,
              beatUpdates: mergedBeats,
              previews: mergedPreviews,
            };
          }
          setAnalysisResult(workingResult);
        } finally {
          setAnalyzing(false);
        }
      }

      const currentOrder =
        orderedSummary?.entries.map((ent) => ent.item.track.id) ||
        workingResult?.items.map((it) => it.track.id) ||
        [];

      if (beforeTrackId !== undefined) {
        const withDragged = currentOrder.slice();
        for (const id of draggedIds) {
          if (!withDragged.includes(id)) withDragged.push(id);
        }
        const reordered = moveIdsInOrder(withDragged, draggedIds, beforeTrackId);
        if (reordered) {
          setManualOrderIds(reordered);
          onStatus('Updated track position in Mix Order Preview.');
        }
      } else {
        const next = currentOrder.slice();
        for (const id of draggedIds) {
          if (!next.includes(id)) next.push(id);
        }
        if (next.length > currentOrder.length || !orderedSummary) {
          setManualOrderIds(next);
          onStatus(`Added ${draggedIds.length} track(s) to Mix Order Preview.`);
        }
      }
    }
  };

  const resolvePlaylistSaveName = useCallback(
    (forExportFile: boolean): string => {
      if (saveTargetMode === 'overwrite') {
        const targetId =
          overwritePlaylistId !== null && playlists.some((p) => p.id === overwritePlaylistId)
            ? overwritePlaylistId
            : selectedPlaylistIds[0] ?? playlists[0]?.id ?? null;
        const overwriteTitle = targetId !== null ? playlistById.get(targetId)?.title?.trim() : '';
        if (overwriteTitle) return overwriteTitle;
      }

      const typed = playlistName.trim();
      if (typed) return typed;

      if (typeof viewScope === 'number') {
        const scopedTitle = playlistById.get(viewScope)?.title?.trim();
        if (scopedTitle) {
          return forExportFile || saveTargetMode === 'mark_only'
            ? scopedTitle
            : `${scopedTitle} (Mix Order)`;
        }
      }

      if (selectedPlaylistNames.length === 1) {
        return forExportFile || saveTargetMode === 'mark_only'
          ? selectedPlaylistNames[0]
          : `${selectedPlaylistNames[0]} (Mix Order)`;
      }

      if (selectedPlaylistNames.length > 1) {
        const joined =
          selectedPlaylistNames.length <= 3
            ? selectedPlaylistNames.join(' + ')
            : `${selectedPlaylistNames.slice(0, 2).join(' + ')} + ${selectedPlaylistNames.length - 2} more`;
        return joined;
      }

      if (currentList !== null) {
        const activeTitle = playlistById.get(currentList)?.title?.trim();
        if (activeTitle) {
          return forExportFile || saveTargetMode === 'mark_only'
            ? activeTitle
            : `${activeTitle} (Mix Order)`;
        }
      }

      return 'Auto Mix Playlist';
    },
    [
      saveTargetMode,
      overwritePlaylistId,
      playlists,
      selectedPlaylistIds,
      playlistById,
      playlistName,
      viewScope,
      selectedPlaylistNames,
      currentList,
    ]
  );

  const exportFileBaseName = useMemo(
    () => sanitizePlaylistFilename(resolvePlaylistSaveName(true)) || 'Auto Mix Playlist',
    [resolvePlaylistSaveName]
  );

  const handleSavePlaylist = async () => {
    if (!lib || !orderedSummary || orderedSummary.entries.length === 0 || committing) return;
    const cleanName = resolvePlaylistSaveName(false);
    const orderedIds = orderedSummary.entries.map((e) => e.item.track.id);
    const activeSet = new Set(orderedIds);

    const filteredUpdates = new Map<number, Uint8Array>();
    const filteredBeats = new Map<number, { beatData: Uint8Array; bpm?: number }>();
    if (analysisResult) {
      for (const [tid, blob] of analysisResult.updates.entries()) {
        if (activeSet.has(tid)) filteredUpdates.set(tid, blob);
      }
      for (const [tid, payload] of analysisResult.beatUpdates.entries()) {
        if (activeSet.has(tid)) filteredBeats.set(tid, payload);
      }
    }

    const validOverwriteId =
      overwritePlaylistId !== null && playlists.some((p) => p.id === overwritePlaylistId)
        ? overwritePlaylistId
        : null;
    const targetId =
      saveTargetMode === 'overwrite'
        ? validOverwriteId ?? selectedPlaylistIds[0] ?? playlists[0]?.id ?? null
        : null;

    setCommitting(true);
    setCommitProgress({ done: 0, total: 4, detail: 'Preparing Engine DJ playlist...' });
    try {
      await onCommitPlaylist({
        title: cleanName,
        parentFolderId: targetFolderId,
        overwritePlaylistId: targetId,
        saveMode: saveTargetMode,
        markMixOrderInDb: saveTargetMode === 'mark_only' ? true : mixCfg.markMixOrderInDb !== false,
        orderedTrackIds: orderedIds,
        updates: filteredUpdates,
        beatUpdates: filteredBeats,
        writeCuesAndBeatgrids: mixCfg.writeCuesWithPlaylist,
        onProgress: (done, total, detail) => setCommitProgress({ done, total, detail }),
      });
    } finally {
      setCommitting(false);
    }
  };

  const handleExportMixM3u8 = async () => {
    if (!orderedSummary || orderedSummary.entries.length === 0) return;
    const baseName = resolvePlaylistSaveName(true);
    const orderedTracks = orderedSummary.entries.map((e) => e.item.track);
    const m3u = exportM3u8(baseName, orderedTracks);
    const safeName = sanitizePlaylistFilename(baseName) || 'Auto Mix Playlist';
    const fileName = `${safeName}.m3u8`;

    const winWithPicker = window as Window & {
      showSaveFilePicker?: (opts: {
        suggestedName?: string;
        types?: { description?: string; accept: Record<string, string[]> }[];
      }) => Promise<{
        name?: string;
        createWritable: () => Promise<{
          write: (data: Blob | string) => Promise<void>;
          close: () => Promise<void>;
        }>;
      }>;
    };

    if (
      typeof winWithPicker.showSaveFilePicker === 'function' &&
      window.self === window.top
    ) {
      try {
        const handle = await winWithPicker.showSaveFilePicker({
          suggestedName: fileName,
          types: [
            {
              description: 'M3U8 Playlist',
              accept: { 'audio/x-mpegurl': ['.m3u8'] },
            },
          ],
        });
        const writable = await handle.createWritable();
        await writable.write(new Blob([m3u], { type: 'audio/x-mpegurl;charset=utf-8' }));
        await writable.close();
        onStatus(
          `Saved ${orderedTracks.length} track(s) in mix order to ${handle.name || fileName}`
        );
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        // Fall through to standard browser download
      }
    }

    const blob = new Blob([m3u], { type: 'audio/x-mpegurl;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    onStatus(`Exported ${orderedTracks.length} track(s) in mix order to ${fileName}`);
  };

  const scoreToneCls = (score: number) => {
    if (score >= 82) return 'text-[#059669] font-bold';
    if (score >= 65) return 'text-[#0891b2] font-semibold';
    if (score >= 48) return 'text-[#d97706] font-semibold';
    return 'text-[#dc2626] font-bold';
  };

  const activeViewLabel = useMemo(() => {
    if (typeof viewScope === 'number') {
      return playlistById.get(viewScope)?.title || 'Playlist';
    }
    if (viewScope === 'selected_playlists') {
      if (selectedPlaylistNames.length === 1) return selectedPlaylistNames[0];
      if (selectedPlaylistNames.length > 1) {
        return `${selectedPlaylistNames[0]} + ${selectedPlaylistNames.length - 1} more`;
      }
      return 'All Library Tracks';
    }
    if (viewScope === 'ticked_only') return 'Ticked Tracks Only';
    return 'All Library Tracks';
  }, [viewScope, selectedPlaylistNames, playlistById]);

  const poolScrollRef = useRef<HTMLDivElement | null>(null);
  const poolVirtualizer = useVirtualizer({
    count: filteredPoolRows.length,
    getScrollElement: () => poolScrollRef.current,
    estimateSize: () => 46,
    overscan: 12,
  });

  const activeCurveLabel =
    MIX_CURVE_OPTIONS.find((o) => o.id === mixCfg.curve)?.label || mixCfg.curve;

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3 px-4 py-1.5 overflow-y-auto lg:overflow-hidden">
      {/* LEFT PANEL: Selected Playlist & Track Selector + Collapsible Settings */}
      <div className="w-full lg:w-[420px] min-h-[280px] lg:min-h-0 flex-1 lg:flex-none shrink-0 bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-md flex flex-col overflow-hidden shadow-2xs">
        <div className="px-3 py-1.5 bg-[#f8fafc] dark:bg-[#1e293b] border-b border-[#e2e8f0] dark:border-slate-700 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <ListOrdered size={14} className="text-[#0891b2] dark:text-cyan-400 shrink-0" />
            <span className="text-[12.5px] font-semibold text-[#141b26] dark:text-slate-100 truncate">
              1. Playlist &amp; Track Selector
            </span>
          </div>
          <span className="font-mono-num text-[11.5px] font-semibold text-[#0891b2] dark:text-cyan-400 shrink-0">
            {selectedTracks.length} selected
          </span>
        </div>

        {/* Selected Playlist Banner + Inline Viewing Switcher */}
        <div className="px-2.5 py-2 border-b border-[#e2e8f0] dark:border-slate-700 space-y-1.5 bg-[#ffffff] dark:bg-[#161f2e] shrink-0">
          <div className="flex items-center gap-1.5">
            <label
              {...infoTip(
                'Viewing Scope',
                'Choose whether the track selector lists tracks from selected Engine DJ playlist(s), only ticked tracks, or your entire library.'
              )}
              className="text-[11px] font-semibold text-[#4b586e] dark:text-slate-400 whitespace-nowrap shrink-0"
            >
              Viewing:
            </label>
            <select
              aria-label="Viewing playlist or track scope"
              value={String(viewScope)}
              {...infoTip(
                'Playlist & Track Source',
                'Pick a source playlist or collection scope to browse tracks before analysing and ordering your mix.'
              )}
              onChange={(e) => {
                const val = e.target.value;
                if (val === 'selected_playlists' || val === 'ticked_only' || val === 'all') {
                  setViewScope(val);
                } else {
                  const plId = Number(val);
                  if (!Number.isNaN(plId)) {
                    const plTrackIds = lib ? lib.playlistTracks(plId) : [];
                    const plTitle = playlistById.get(plId)?.title?.trim() || '';
                    loadNewPlaylistSelection([plId], plTrackIds, plId, plTitle);
                    onStatus(
                      `Loaded ${plTrackIds.length} track(s) from "${plTitle || 'playlist'}" (previous mix list cleared).`
                    );
                  }
                }
              }}
              className="flex-1 min-w-0 bg-[#f0f9ff] dark:bg-[#0d1522] border border-[#7dd3fc] dark:border-cyan-700 rounded px-2 py-1 text-[11.5px] font-semibold text-[#0c4a6e] dark:text-cyan-200 focus:outline-none focus:border-[#0891b2] cursor-pointer"
            >
              {selectedPlaylistIds.length > 0 && (
                <option value="selected_playlists">
                  Selected Playlist{selectedPlaylistNames.length > 1 ? 's' : ''}:{' '}
                  {selectedPlaylistNames.length === 1
                    ? selectedPlaylistNames[0]
                    : `${selectedPlaylistNames[0]} + ${selectedPlaylistNames.length - 1}`}
                </option>
              )}
              <option value="ticked_only">Ticked Tracks Only ({selectedTracks.length})</option>
              <option value="all">All Library Tracks ({rows.length})</option>
              {playlists.length > 0 && (
                <optgroup label="Engine DJ Playlists">
                  {playlists.map((pl) => (
                    <option key={pl.id} value={String(pl.id)}>
                      {pl.title} ({pl.count})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <button
              type="button"
              onClick={() => setShowPlaylistWindow(true)}
              disabled={!lib || playlists.length === 0}
              {...infoTip(
                'Playlists Picker Window',
                'Opens the full Engine DJ playlist folder tree so you can tick one or multiple playlists to combine into a mix set.'
              )}
              className="px-2 py-1 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:bg-[#cbd5e1] disabled:text-[#64748b] dark:disabled:bg-slate-700 dark:disabled:text-slate-500 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <ListMusic size={12} />
              Playlists...
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="text-[11px] text-[#4b586e] dark:text-slate-400 truncate min-w-0">
              Showing <strong className="text-[#141b26] dark:text-slate-100">{activeViewLabel}</strong>{' '}
              <span className="font-mono-num">({filteredPoolRows.length})</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {externalSelectedIds.size > 0 && (
                <button
                  type="button"
                  {...infoTip('Use Selection from Library', 'Populates this Playlist Creator pool with the currently selected tracks from Cue Generator or Dexicon.')}
                  onClick={handleImportExternal}
                  className="px-1.5 py-0.5 rounded bg-[#e0f2fe] hover:bg-[#bae6fd] dark:bg-cyan-950/70 dark:hover:bg-cyan-900/70 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200 text-[10.5px] font-semibold cursor-pointer whitespace-nowrap"
                >
                  Use Selected ({externalSelectedIds.size})
                </button>
              )}
              {lib && currentList !== null && (
                <button
                  type="button"
                  onClick={handleSelectCurrentPlaylist}
                  {...infoTip('Select Active Playlist', 'Selects all tracks inside the currently focused Engine DJ playlist.')}
                  className="px-1.5 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[10.5px] font-medium cursor-pointer whitespace-nowrap"
                >
                  Active
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  setPoolIds((prev) => {
                    const next = new Set(prev);
                    for (const r of filteredPoolRows) next.add(r.id);
                    return next;
                  })
                }
                disabled={!filteredPoolRows.length}
                {...infoTip('Tick Visible Pool', 'Ticks every track currently shown in this playlist pool for analysis and ordering.')}
                className="px-1.5 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 disabled:opacity-45 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[10.5px] cursor-pointer whitespace-nowrap"
              >
                Tick view
              </button>
              <button
                type="button"
                {...infoTip('Untick Visible Pool', 'Unticks all tracks currently visible in this playlist pool.')}
                onClick={() =>
                  setPoolIds((prev) => {
                    const next = new Set(prev);
                    for (const r of filteredPoolRows) next.delete(r.id);
                    return next;
                  })
                }
                disabled={poolIds.size === 0}
                className="px-1.5 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 disabled:opacity-45 border border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 text-[10.5px] cursor-pointer whitespace-nowrap"
              >
                Untick
              </button>
            </div>
          </div>

          <input
            type="text"
            value={poolFilter}
            onChange={(e) => setPoolFilter(e.target.value)}
            placeholder="Filter this playlist by title, artist, BPM, key..."
            className="w-full px-2.5 py-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-[#f8fafc] dark:bg-[#0d1522] text-[11.5px] text-[#141b26] dark:text-slate-100 focus:outline-none focus:border-[#0891b2]"
          />
        </div>

        {/* Virtualized Scrollable Track Checklist */}
        <div ref={poolScrollRef} className="flex-1 min-h-[56px] overflow-y-auto">
          {filteredPoolRows.length === 0 ? (
            <div className="p-4 text-center text-[12px] text-[#64748b] dark:text-slate-400">
              {rows.length === 0
                ? 'Open an Engine DJ library to select tracks.'
                : 'No tracks in this playlist view match your filter.'}
            </div>
          ) : (
            <div
              className="relative w-full"
              style={{ height: `${poolVirtualizer.getTotalSize()}px` }}
            >
              {poolVirtualizer.getVirtualItems().map((vRow) => {
                const rowIdx = vRow.index;
                const t = filteredPoolRows[rowIdx];
                if (!t) return null;
                const checked = poolIds.has(t.id);
                const cueCnt = lib ? existingCueCount(lib.performanceData(t.id)) : 0;
                const isPlaying = playingTrackId === t.id;
                return (
                  <div
                    key={t.id}
                    draggable
                    onDragStart={(e) => {
                      const dragIds =
                        checked && selectedTracks.length > 1
                          ? selectedTracks.map((tr) => tr.id)
                          : [t.id];
                      startRcgDrag(
                        e,
                        {
                          kind: 'tracks',
                          trackIds: dragIds,
                          source: 'playlist_creator',
                        },
                        dragIds.length > 1
                          ? `${dragIds.length} tracks`
                          : t.title || t.filename
                      );
                    }}
                    onDragEnd={() => {
                      endRcgDrag();
                      setMixDragOver(null);
                    }}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className={`flex items-center gap-1.5 px-2.5 text-[12px] border-b border-[#eef2f7] dark:border-slate-800 transition-colors ${
                      isPlaying
                        ? 'bg-[#e0f2fe] dark:bg-cyan-950/60'
                        : checked
                        ? 'bg-[#f0f9ff] dark:bg-cyan-950/25'
                        : 'hover:bg-[#f8fafc] dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
                      <span className="text-[#0891b2] dark:text-cyan-400 shrink-0">
                        {checked ? (
                          <CheckSquare size={14} />
                        ) : (
                          <Square size={14} className="text-[#94a3b8] dark:text-slate-500" />
                        )}
                      </span>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePoolTrack(t.id)}
                        className="sr-only"
                      />
                      <span className="font-mono-num text-[10px] text-[#94a3b8] dark:text-slate-500 w-4 text-right shrink-0">
                        {rowIdx + 1}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="font-medium text-[#141b26] dark:text-slate-100 truncate">
                          {t.title || t.filename || `Track ${t.id}`}
                        </div>
                        <div className="text-[10.5px] text-[#4b586e] dark:text-slate-400 truncate">
                          {t.artist || 'Unknown artist'}
                          {t.genre ? ` · ${t.genre}` : ''}
                        </div>
                      </div>
                    </label>

                    <div className="text-right font-mono-num text-[10.5px] shrink-0">
                      <div className="text-[#141b26] dark:text-slate-200">
                        {t.bpmAnalyzed ? `${t.bpmAnalyzed.toFixed(1)}` : '—'}
                        {keyName(t.key) ? (
                          <span className="text-[#0891b2] dark:text-cyan-400 font-semibold ml-1">
                            {keyName(t.key)}
                          </span>
                        ) : null}
                      </div>
                      <div className="text-[9.5px] text-[#64748b] dark:text-slate-400">
                        {cueCnt > 0 ? `${cueCnt} cues` : 'uncued'}
                      </div>
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0 ml-1">
                      <button
                        type="button"
                        onClick={() => onPlayTrack(t)}
                        {...infoTip('Audition Track', 'Plays or pauses this track in the audio preview bar.')}
                        className="w-5 h-5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#0891b2] dark:text-cyan-400 flex items-center justify-center cursor-pointer"
                      >
                        <Play size={10} />
                      </button>
                      {onLoadDeckTrack && (
                        <>
                          <button
                            type="button"
                            onClick={() => onLoadDeckTrack('A', t)}
                            {...infoTip('Load Deck A', 'Stages this track onto Dual Deck A and opens the Dual Deck player.')}
                            className="w-5 h-5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950 border border-[#cbd5e1] dark:border-slate-600 text-[#0891b2] dark:text-cyan-400 font-mono-num text-[10px] font-bold flex items-center justify-center cursor-pointer"
                          >
                            A
                          </button>
                          <button
                            type="button"
                            onClick={() => onLoadDeckTrack('B', t)}
                            {...infoTip('Load Deck B', 'Stages this track onto Dual Deck B and opens the Dual Deck player.')}
                            className="w-5 h-5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#d1fae5] dark:hover:bg-emerald-950 border border-[#cbd5e1] dark:border-slate-600 text-[#059669] dark:text-emerald-400 font-mono-num text-[10px] font-bold flex items-center justify-center cursor-pointer"
                          >
                            B
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Collapsible Settings + Compact Always-Visible Analyse CTA */}
        <div className="bg-[#f8fafc] dark:bg-[#0d1522] border-t border-[#d6deea] dark:border-slate-700 text-[12px] shrink-0 flex flex-col">
          <div className="px-2.5 py-1.5 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowMixRules((v) => !v)}
              {...infoTip(
                '2. Mix Ordering Rules',
                'Expand or collapse energy flow curve, Camelot harmonic rules, max BPM/energy step limits, and cue-saving options.'
              )}
              className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#0891b2] dark:text-cyan-400 hover:text-[#0c4a6e] dark:hover:text-cyan-300 cursor-pointer min-w-0"
            >
              {showMixRules ? (
                <ChevronDown size={13} className="shrink-0" />
              ) : (
                <ChevronRight size={13} className="shrink-0" />
              )}
              <span className="truncate">2. Mix Ordering Rules</span>
              {!showMixRules && (
                <span className="normal-case font-normal text-[#4b586e] dark:text-slate-400 truncate ml-1">
                  · {activeCurveLabel.split(' ')[0]} · ±{mixCfg.maxBpmJumpPct}% BPM
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              {...infoTip(
                'Cue Settings',
                'Opens full cue generation, preset template, Fluid Beatgrid, and Playlist Creator settings.'
              )}
              className="px-2 py-0.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 text-[10.5px] flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Settings size={10} />
              Cue Settings
            </button>
          </div>

          {showMixRules && (
            <div className="px-2.5 pb-2 space-y-1.5 max-h-[175px] overflow-y-auto border-t border-[#e2e8f0] dark:border-slate-700 pt-1.5">
              <div className="grid grid-cols-2 gap-1.5">
                <div
                  {...infoTip(
                    'Energy Set Curve',
                    'Shapes how track energy progresses across the mix: Warm-Up Ramp, Peak-Time Roller, Festival Drop Wave, or Slow Chill-Down.'
                  )}
                >
                  <label className="block text-[10.5px] font-medium text-[#4b586e] dark:text-slate-400 mb-0.5">
                    Energy Set Curve
                  </label>
                  <select
                    value={mixCfg.curve}
                    onChange={(e) =>
                      onUpdateMixSettings({ curve: e.target.value as MixCurveStyle })
                    }
                    className="w-full bg-[#ffffff] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 rounded px-1.5 py-1 text-[11.5px] text-[#141b26] dark:text-slate-100"
                  >
                    {MIX_CURVE_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div
                  {...infoTip(
                    'Harmonic Rule (Camelot)',
                    'Controls musical key compatibility when sequencing tracks: strict Camelot ±1 / relative A↔B locks, balanced, or free energy priority.'
                  )}
                >
                  <label className="block text-[10.5px] font-medium text-[#4b586e] dark:text-slate-400 mb-0.5">
                    Harmonic Rule (Camelot)
                  </label>
                  <select
                    value={mixCfg.harmonicRule}
                    onChange={(e) =>
                      onUpdateMixSettings({
                        harmonicRule: e.target.value as PlaylistCreatorSettings['harmonicRule'],
                      })
                    }
                    className="w-full bg-[#ffffff] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 rounded px-1.5 py-1 text-[11.5px] text-[#141b26] dark:text-slate-100"
                  >
                    {HARMONIC_RULE_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-1.5 items-end">
                <div
                  {...infoTip(
                    'Max BPM Jump',
                    'Maximum allowed percentage tempo change between consecutive tracks before warning or penalizing the transition.'
                  )}
                >
                  <label className="block text-[10.5px] font-medium text-[#4b586e] dark:text-slate-400 mb-0.5">
                    Max BPM Jump
                  </label>
                  <select
                    value={mixCfg.maxBpmJumpPct}
                    onChange={(e) =>
                      onUpdateMixSettings({ maxBpmJumpPct: Number(e.target.value) })
                    }
                    className="w-full bg-[#ffffff] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 rounded px-1.5 py-1 text-[11.5px] font-mono-num text-[#141b26] dark:text-slate-100"
                  >
                    <option value={2.5}>±2.5% Strict</option>
                    <option value={5}>±5% Standard</option>
                    <option value={8}>±8% Blend</option>
                    <option value={12}>±12% Open</option>
                  </select>
                </div>

                <div
                  {...infoTip(
                    'Max Energy Step',
                    'Limits how abruptly track energy intensity (1–10 scale) can rise or drop from one track to the next.'
                  )}
                >
                  <label className="block text-[10.5px] font-medium text-[#4b586e] dark:text-slate-400 mb-0.5">
                    Max Energy Step
                  </label>
                  <select
                    value={mixCfg.maxEnergyStep}
                    onChange={(e) =>
                      onUpdateMixSettings({ maxEnergyStep: Number(e.target.value) })
                    }
                    className="w-full bg-[#ffffff] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 rounded px-1.5 py-1 text-[11.5px] font-mono-num text-[#141b26] dark:text-slate-100"
                  >
                    <option value={1}>±1 Ultra-Smooth</option>
                    <option value={2}>±2 Balanced</option>
                    <option value={3}>±3 Dynamic</option>
                    <option value={5}>±5 Loose</option>
                  </select>
                </div>

                <label
                  {...infoTip(
                    'Allow 0.5x / 2x BPM',
                    'Permits double-time and half-time transitions (such as 70 BPM Trap ↔ 140 BPM Drum & Bass or Techno) as beatmatched pairs.'
                  )}
                  className="flex items-center gap-1.5 pb-1 cursor-pointer text-[11px] text-[#141b26] dark:text-slate-200 whitespace-nowrap"
                >
                  <input
                    type="checkbox"
                    checked={mixCfg.allowHalfDoubleTime}
                    onChange={(e) =>
                      onUpdateMixSettings({ allowHalfDoubleTime: e.target.checked })
                    }
                    className="accent-[#0891b2]"
                  />
                  <span>0.5x / 2x BPM</span>
                </label>
              </div>

              {selectedTracks.length > 1 && (
                <div
                  {...infoTip(
                    'Pin Opener Track (#1)',
                    'Locks a chosen starting track at slot #1 and sequences the rest of the playlist outward from it.'
                  )}
                >
                  <label className="block text-[10.5px] font-medium text-[#4b586e] dark:text-slate-400 mb-0.5">
                    Pin Opener Track (#1)
                  </label>
                  <select
                    value={pinnedOpenerId ?? ''}
                    onChange={(e) =>
                      setPinnedOpenerId(e.target.value ? Number(e.target.value) : null)
                    }
                    className="w-full bg-[#ffffff] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 rounded px-1.5 py-1 text-[11.5px] text-[#141b26] dark:text-slate-100"
                  >
                    <option value="">Auto-select best opener for curve</option>
                    {selectedTracks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title || t.filename} ({t.bpmAnalyzed ? `${t.bpmAnalyzed.toFixed(0)} BPM` : '—'}{' '}
                        {keyName(t.key)})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="px-2 py-1 rounded bg-[#ffffff] dark:bg-slate-800 border border-[#e2e8f0] dark:border-slate-700 text-[10.5px] text-[#4b586e] dark:text-slate-400 flex flex-wrap gap-x-2.5 gap-y-0.5 font-mono-num">
                <span>Mode: <strong className="text-[#141b26] dark:text-slate-100">{cfg.mode}</strong></span>
                <span>{cfg.phrase_bars}b phrase</span>
                <span>{cfg.read_audio ? 'Audio: ON' : 'Audio: Grid only'}</span>
                <span>{cfg.fluid_beatgrid ? 'Fluid Grid' : 'Fixed Grid'}</span>
              </div>

              <label
                {...infoTip(
                  'Save Cues & Fluid Beatgrids',
                  'When writing the playlist into Engine DJ m.db, also saves the freshly analysed hot cues and elastic beatgrids for those tracks.'
                )}
                className="flex items-center gap-2 cursor-pointer text-[11px] text-[#141b26] dark:text-slate-200"
              >
                <input
                  type="checkbox"
                  checked={mixCfg.writeCuesWithPlaylist}
                  onChange={(e) =>
                    onUpdateMixSettings({ writeCuesWithPlaylist: e.target.checked })
                  }
                  className="accent-[#0891b2]"
                />
                <span>Save analysed hot cues &amp; Fluid Beatgrids into m.db</span>
              </label>
            </div>
          )}

          <div className="px-2.5 pb-2 pt-1">
            {analyzing ? (
              <WorkspaceProgressBar
                compact
                tone="cyan"
                label="Analysing"
                done={progress.done}
                total={progress.total}
                detail={progress.detail}
                cancelLabel="Stop"
                onCancel={() => {
                  cancelRef.current = true;
                }}
              />
            ) : (
              <button
                type="button"
                disabled={!lib || selectedTracks.length === 0}
                onClick={() => void handleAnalyzeAndOrder()}
                {...infoTip(
                  'Analyse & Build Mix Order',
                  'Measures track energy curves, intro/outro phrase alignment, BPM, and Camelot keys to compute an optimal DJ transition order.'
                )}
                className="w-full py-1.5 px-3 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:bg-[#cbd5e1] dark:disabled:bg-slate-700 disabled:text-[#64748b] dark:disabled:text-slate-400 text-white font-semibold text-[12px] flex items-center justify-center gap-1.5 cursor-pointer shadow-xs transition-colors whitespace-nowrap"
              >
                <Wand2 size={14} />
                Analyse Selected Tracks ({selectedTracks.length}) &amp; Build Mix Order
              </button>
            )}
          </div>
        </div>
      </div>

      {/* RIGHT PANEL: Ordered Mix Preview & Commit */}
      <div className="flex-1 min-w-0 min-h-[280px] lg:min-h-0 bg-[#ffffff] dark:bg-[#111927] border border-[#d6deea] dark:border-slate-700 rounded-md flex flex-col overflow-hidden shadow-2xs">
        <div className="px-3 py-2 bg-[#f8fafc] dark:bg-[#0d1522] border-b border-[#e2e8f0] dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles size={14} className="text-[#0891b2] dark:text-cyan-400 shrink-0" />
            <span className="text-[12.5px] font-semibold text-[#141b26] dark:text-slate-100">
              3. Mix Order Preview &amp; Transition Audit
            </span>
          </div>

          {orderedSummary && (
            <div className="flex flex-wrap items-center gap-3 text-[11.5px] font-mono-num text-[#4b586e] dark:text-slate-400">
              <span>
                <strong className="text-[#141b26] dark:text-slate-100">{orderedSummary.entries.length}</strong> tracks
              </span>
              <span>
                Avg Compatibility:{' '}
                <strong className={scoreToneCls(orderedSummary.avgTransitionScore)}>
                  {orderedSummary.avgTransitionScore}%
                </strong>
              </span>
              {orderedSummary.bpmMin > 0 && (
                <span>
                  {orderedSummary.bpmMin.toFixed(1)}–{orderedSummary.bpmMax.toFixed(1)} BPM
                </span>
              )}
              <span>Total {fmtTime(orderedSummary.totalSec * 1000)}</span>
              {analysisResult && analysisResult.items.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    const origIds = selectedTracks
                      .map((tr) => tr.id)
                      .filter((id) => analysisResult.items.some((it) => it.track.id === id));
                    if (origIds.length > 0) setManualOrderIds(origIds);
                  }}
                  {...infoTip(
                    'Original Order',
                    'Switches the preview back to the original playlist order while keeping analysed mix scores and transition hints visible.'
                  )}
                  className="px-2 py-0.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  Original Order
                </button>
              )}
              {manualOrderIds && (
                <button
                  type="button"
                  onClick={() => setManualOrderIds(null)}
                  {...infoTip(
                    'Re-optimize Order',
                    'Restores the harmonic & energy-sorted sequence computed by the Playlist Creator solver.'
                  )}
                  className="px-2 py-0.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#0891b2] dark:text-cyan-400 text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw size={10} />
                  Re-optimize Order
                </button>
              )}
            </div>
          )}
        </div>

        {/* Scrollable Sequence Drop Zone */}
        <div
          onDragOver={(e) => {
            const peek = peekRcgDrag(e);
            if (peek) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              if (mixDragOver?.kind !== 'zone') {
                setMixDragOver({ kind: 'zone' });
              }
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target && mixDragOver?.kind === 'zone') {
              setMixDragOver(null);
            }
          }}
          onDrop={(e) => void handleDropIntoMixSequence(e)}
          className={`flex-1 min-h-0 overflow-y-auto p-3 space-y-1.5 transition-colors ${
            mixDragOver?.kind === 'zone'
              ? 'bg-[#e0f2fe]/45 dark:bg-cyan-950/40 ring-2 ring-inset ring-[#0891b2]'
              : 'bg-[#f8fafc] dark:bg-[#0d1522]'
          }`}
        >
          {!orderedSummary ? (
            <div className="h-full flex flex-col items-center justify-center text-center max-w-[460px] mx-auto px-4 py-8 text-[#4b586e] dark:text-slate-400 space-y-2.5">
              <Wand2 size={28} className="text-[#0891b2] dark:text-cyan-400 opacity-80" />
              <div className="text-[14px] font-semibold text-[#141b26] dark:text-slate-100">
                Ready to build a mix-ready playlist
              </div>
              <p className="text-[12.5px] leading-relaxed">
                Pick tracks or playlists on the left (or <strong>drag &amp; drop tracks straight here</strong>), then click{' '}
                <strong>Analyse Selected Tracks &amp; Build Mix Order</strong>.
              </p>
              {lib && playlists.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowPlaylistWindow(true)}
                  className="px-3.5 py-1.5 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <ListMusic size={14} />
                  Open Playlists Selector Window
                </button>
              )}
            </div>
          ) : (
            orderedSummary.entries.map((entry, idx) => {
              const { item, transitionToNext } = entry;
              const t = item.track;
              const isPlaying = playingTrackId === t.id;
              const nextTrack =
                idx + 1 < orderedSummary.entries.length
                  ? orderedSummary.entries[idx + 1].item.track
                  : null;
              const isCardDrop =
                mixDragOver?.kind === 'card' && mixDragOver.trackId === t.id;

              return (
                <React.Fragment key={t.id}>
                  <div
                    draggable
                    onDragStart={(e) =>
                      startRcgDrag(
                        e,
                        {
                          kind: 'tracks',
                          trackIds: [t.id],
                          source: 'playlist_creator',
                        },
                        t.title || t.filename
                      )
                    }
                    onDragEnd={() => {
                      endRcgDrag();
                      setMixDragOver(null);
                    }}
                    onDragOver={(e) => {
                      const peek = peekRcgDrag(e);
                      if (peek?.kind === 'tracks') {
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = 'move';
                        if (
                          mixDragOver?.kind !== 'card' ||
                          mixDragOver.trackId !== t.id
                        ) {
                          setMixDragOver({ kind: 'card', trackId: t.id });
                        }
                      }
                    }}
                    onDragLeave={() => {
                      if (mixDragOver?.kind === 'card' && mixDragOver.trackId === t.id) {
                        setMixDragOver(null);
                      }
                    }}
                    onDrop={(e) => void handleDropIntoMixSequence(e, t.id)}
                    className={`rounded border px-3 py-2 bg-[#ffffff] dark:bg-[#111927] flex flex-wrap items-center justify-between gap-2 cursor-grab active:cursor-grabbing transition-colors ${
                      isCardDrop ? 'border-t-2 border-t-[#0891b2] ring-1 ring-[#0891b2]' : ''
                    } ${
                      isPlaying
                        ? 'border-[#0891b2] bg-[#f0f9ff] dark:bg-cyan-950/35'
                        : 'border-[#d6deea] dark:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <div className="flex flex-col items-center shrink-0">
                        <span
                          {...infoTip(`Mix Position #${entry.position}`, `Slot #${entry.position} in the newly ordered harmonic/energy sequence.`)}
                          className="w-6 h-6 rounded bg-[#e0f2fe] dark:bg-cyan-950 text-[#0c4a6e] dark:text-cyan-300 font-mono-num text-[11.5px] font-bold flex items-center justify-center"
                        >
                          {entry.position}
                        </span>
                        {origPosById.has(t.id) && (
                          <span
                            {...infoTip(
                              `Original Slot #${origPosById.get(t.id)}`,
                              'Preserved reference index showing where this track sat in the original Engine DJ playlist.'
                            )}
                            className={`text-[9.5px] font-mono-num mt-0.5 ${
                              origPosById.get(t.id) !== entry.position
                                ? 'text-[#64748b] dark:text-slate-400'
                                : 'text-[#94a3b8] dark:text-slate-500'
                            }`}
                          >
                            Orig #{origPosById.get(t.id)}
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[13px] font-semibold text-[#141b26] dark:text-slate-100 truncate">
                            {t.title || t.filename}
                          </span>
                          {pinnedOpenerId === t.id && (
                            <span className="text-[10.5px] font-semibold text-[#0891b2] dark:text-cyan-400 shrink-0">
                              [Opener]
                            </span>
                          )}
                          {/\[Mix #\d+/i.test(t.comment || '') && (
                            <span
                              {...infoTip('Saved Engine DJ Mix Tag', t.comment || 'Written into m.db Comment & playOrder.')}
                              className="px-1.5 py-0.2 rounded bg-[#ecfdf5] dark:bg-emerald-950 border border-[#a7f3d0] dark:border-emerald-800 text-[#047857] dark:text-emerald-300 font-mono-num text-[9.5px] font-semibold shrink-0"
                            >
                              {(t.comment || '').match(/\[Mix #[^\]]+\]/i)?.[0]}
                            </span>
                          )}
                        </div>
                        <div className="text-[11.5px] text-[#4b586e] dark:text-slate-400 truncate">
                          {t.artist || 'Unknown artist'} · {item.grooveStyle} · Mix In{' '}
                          <span className="font-mono-num">{fmtTime(item.mixInSec * 1000)}</span> / Out{' '}
                          <span className="font-mono-num">{fmtTime(item.mixOutSec * 1000)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <div className="text-right font-mono-num text-[11.5px]">
                        <div className="text-[#141b26] dark:text-slate-100 font-semibold">
                          {item.bpm.toFixed(1)} BPM
                          {item.camelotKey && (
                            <span className="text-[#0891b2] dark:text-cyan-400 ml-1.5">{item.camelotKey}</span>
                          )}
                          <span className="text-[#d97706] dark:text-amber-400 ml-1.5">E{item.energyRating}</span>
                        </div>
                        <div className="text-[10.5px] text-[#64748b] dark:text-slate-400">
                          {item.cuesWillWrite > 0
                            ? `${item.cuesWillWrite} new cues queued`
                            : item.cueCount > 0
                            ? `${item.cueCount} existing cues`
                            : 'no cues'}
                          {item.audioAnalyzed ? ' · Audio OK' : ' · Grid only'}
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onPlayTrack(t)}
                          {...infoTip('Audition Track', 'Plays this track in the main audio player.')}
                          className="w-6 h-6 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#0891b2] dark:text-cyan-400 flex items-center justify-center cursor-pointer"
                        >
                          <Play size={11} />
                        </button>
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMoveEntry(idx, -1)}
                          {...infoTip('Move Track Earlier', 'Shifts this track one position earlier in the generated mix order.')}
                          className="w-6 h-6 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 disabled:opacity-35 flex items-center justify-center cursor-pointer"
                        >
                          <ArrowUp size={11} />
                        </button>
                        <button
                          type="button"
                          disabled={idx === orderedSummary.entries.length - 1}
                          onClick={() => handleMoveEntry(idx, 1)}
                          {...infoTip('Move Track Later', 'Shifts this track one position later in the generated mix order.')}
                          className="w-6 h-6 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 disabled:opacity-35 flex items-center justify-center cursor-pointer"
                        >
                          <ArrowDown size={11} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setManualOrderIds(null);
                            setPinnedOpenerId((cur) => (cur === t.id ? null : t.id));
                          }}
                          {...infoTip('Pin as #1 Opener', 'Locks this track at position #1 and re-solves the optimal mix chain from here.')}
                          className={`w-6 h-6 rounded border flex items-center justify-center cursor-pointer ${
                            pinnedOpenerId === t.id
                              ? 'bg-[#0891b2] border-[#0891b2] text-white'
                              : 'bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300'
                          }`}
                        >
                          <Pin size={11} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveFromMix(t.id)}
                          {...infoTip('Remove from Mix Preview', 'Removes this track from the generated mix sequence without touching m.db.')}
                          className="w-6 h-6 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#fee2e2] dark:hover:bg-red-950 border border-[#cbd5e1] dark:border-slate-600 text-[#64748b] dark:text-slate-400 hover:text-[#dc2626] dark:hover:text-red-400 flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Transition connector bar between Track i and Track i+1 */}
                  {transitionToNext && nextTrack && (
                    <div className="mx-4 px-2.5 py-1 rounded bg-[#eef2f7] dark:bg-slate-800/80 border border-[#d6deea] dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className={`font-mono-num ${scoreToneCls(transitionToNext.score)}`}>
                          Mix {transitionToNext.score}%
                        </span>
                        <span className="text-[#4b586e] dark:text-slate-300 truncate">
                          {transitionToNext.summary}
                        </span>
                        {transitionToNext.warnings.length > 0 && (
                          <span className="text-[#b45309] dark:text-amber-400 font-medium">
                            ({transitionToNext.warnings.join(', ')})
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const trackA = rowById.get(t.id) || t;
                          const trackB = rowById.get(nextTrack.id) || nextTrack;
                          onStageDualDeckTransition(trackA, trackB);
                        }}
                        {...infoTip('Audition Transition in Dual Decks', 'Loads Deck A and Deck B at their Mix-Out / Mix-In cues with Auto-Beatmatch active.')}
                        className="px-2 py-0.5 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950 border border-[#cbd5e1] dark:border-slate-600 text-[#0891b2] dark:text-cyan-400 font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Disc3 size={11} />
                        Preview Mix (Dual Decks)
                      </button>
                    </div>
                  )}
                </React.Fragment>
              );
            })
          )}
        </div>

        {/* Bottom Write Playlist to Engine DJ Commit Bar */}
        <div className="px-3 py-2 bg-[#ffffff] dark:bg-[#111927] border-t border-[#d6deea] dark:border-slate-700 space-y-1.5 text-[12px] shrink-0">
          {committing && (
            <WorkspaceProgressBar
              compact
              tone="emerald"
              label="Saving Playlist"
              done={commitProgress.done}
              total={commitProgress.total}
              detail={commitProgress.detail}
            />
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
              <select
                aria-label="Playlist database write mode"
                value={saveTargetMode}
                {...infoTip(
                  'Database Write Mode',
                  'Choose how to save: Create a new mix-ordered playlist (leaving original intact), Mark order in Comments/playOrder without altering playlists, or Overwrite an existing playlist.'
                )}
                onChange={(e) => {
                  const next = e.target.value as 'create' | 'mark_only' | 'overwrite';
                  setSaveTargetMode(next);
                  if (
                    next === 'overwrite' &&
                    overwritePlaylistId === null &&
                    (selectedPlaylistIds[0] || currentList || playlists[0]?.id)
                  ) {
                    setOverwritePlaylistId(
                      selectedPlaylistIds[0] ?? currentList ?? playlists[0]?.id ?? null
                    );
                  }
                }}
                className="bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 rounded px-2 py-1.5 text-[12px] font-medium text-[#141b26] dark:text-slate-100"
              >
                <option value="create">Create New Playlist (keep original intact)</option>
                <option value="mark_only">Mark Mix Order in DB Only (keep original playlist)</option>
                {playlists.length > 0 && (
                  <option value="overwrite">Overwrite Existing Playlist Order</option>
                )}
              </select>

              {saveTargetMode === 'create' ? (
                <>
                  <input
                    type="text"
                    value={playlistName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPlaylistName(val);
                      playlistNameManuallyEditedRef.current = val.trim().length > 0;
                    }}
                    placeholder={
                      selectedPlaylistNames.length === 1
                        ? `${selectedPlaylistNames[0]} (Mix Order)`
                        : 'New Engine DJ Playlist Name...'
                    }
                    className="flex-1 min-w-[170px] px-2.5 py-1.5 rounded border border-[#cbd5e1] dark:border-slate-600 bg-[#f8fafc] dark:bg-slate-800 text-[#141b26] dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#0891b2]"
                  />
                  <select
                    value={targetFolderId ?? ''}
                    onChange={(e) =>
                      setTargetFolderId(e.target.value ? Number(e.target.value) : null)
                    }
                    {...infoTip(
                      'Destination Playlist Folder',
                      'Places the newly created Engine DJ playlist at top level or nested inside a selected parent playlist folder.'
                    )}
                    className="bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 rounded px-2 py-1.5 text-[#141b26] dark:text-slate-100 max-w-[180px]"
                  >
                    <option value="">Folder: Top Level</option>
                    {folderPlaylists.map((pl) => (
                      <option key={pl.id} value={pl.id}>
                        Inside: {pl.title}
                      </option>
                    ))}
                  </select>
                </>
              ) : saveTargetMode === 'mark_only' ? (
                <input
                  type="text"
                  value={playlistName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setPlaylistName(val);
                    playlistNameManuallyEditedRef.current = val.trim().length > 0;
                  }}
                  placeholder={
                    selectedPlaylistNames.length === 1
                      ? `Tag label: ${selectedPlaylistNames[0]}`
                      : 'Optional tag label for [Mix #01 · Label]...'
                  }
                  className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded border border-[#cbd5e1] dark:border-slate-600 bg-[#f8fafc] dark:bg-slate-800 text-[#141b26] dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#0891b2]"
                />
              ) : (
                <select
                  aria-label="Target existing Engine DJ playlist"
                  value={overwritePlaylistId ?? ''}
                  onChange={(e) =>
                    setOverwritePlaylistId(e.target.value ? Number(e.target.value) : null)
                  }
                  className="flex-1 min-w-[200px] bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 rounded px-2.5 py-1.5 text-[#141b26] dark:text-slate-100"
                >
                  {playlists.map((pl) => (
                    <option key={pl.id} value={pl.id}>
                      Replace tracks in: {pl.title} ({pl.count})
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {onClearMixMarks && lib && anyDbMixMarked && (
                <button
                  type="button"
                  onClick={() => void onClearMixMarks(selectedTracks.map((t) => t.id))}
                  {...infoTip(
                    'Clear Mix Marks',
                    'Removes [Mix #01] comment tags and playOrder sequence numbers from the selected tracks inside Engine DJ m.db.'
                  )}
                  className="px-2.5 py-1.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#fee2e2] dark:hover:bg-red-950 border border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 hover:text-[#dc2626] dark:hover:text-red-400 text-[11.5px] font-medium cursor-pointer whitespace-nowrap"
                >
                  Clear Marks
                </button>
              )}
              <button
                type="button"
                disabled={!orderedSummary || orderedSummary.entries.length === 0}
                onClick={() => void handleExportMixM3u8()}
                {...infoTip(
                  'Export .m3u8 Mix File',
                  `Saves your ordered mix playlist as "${exportFileBaseName}.m3u8" without modifying Engine DJ m.db.`
                )}
                className="px-2.5 py-1.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 disabled:opacity-45 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[12px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Download size={12} />
                Export .m3u8
              </button>
              {onExportDb && lib && (
                <button
                  type="button"
                  onClick={() => void onExportDb()}
                  {...infoTip(
                    'Save m.db',
                    'Saves or exports your current in-session Engine DJ database changes to disk.'
                  )}
                  className="px-2.5 py-1.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[12px] font-medium cursor-pointer whitespace-nowrap"
                >
                  Save m.db...
                </button>
              )}
              <button
                type="button"
                disabled={
                  committing ||
                  !lib ||
                  !orderedSummary ||
                  orderedSummary.entries.length === 0
                }
                onClick={() => void handleSavePlaylist()}
                {...infoTip(
                  'Write to Engine DJ DB',
                  'Commits the ordered playlist, [Mix #01] sequence tags, and optional analysed hot cues/beatgrids into m.db with automatic backup.'
                )}
                className="px-4 py-1.5 rounded bg-[#059669] hover:bg-[#047857] disabled:bg-[#cbd5e1] dark:disabled:bg-slate-700 disabled:text-[#64748b] dark:disabled:text-slate-400 text-white font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs transition-colors whitespace-nowrap shrink-0"
              >
                <FolderPlus size={14} />
                {committing
                  ? 'Writing to Engine DJ...'
                  : saveTargetMode === 'mark_only'
                  ? 'Mark Mix Order in Engine DJ DB'
                  : saveTargetMode === 'overwrite'
                  ? 'Update Playlist in Engine DJ DB'
                  : 'Write Playlist to Engine DJ DB'}
              </button>
            </div>
          </div>

          <div className="text-[11px] text-[#4b586e] dark:text-slate-400 flex flex-wrap items-center justify-between gap-2">
            <label
              {...infoTip(
                'Mark Created Mix Order in DB',
                'Writes zero-padded [Mix #01 · Set Name] into Engine DJ Track Comments and sets Track.playOrder = 1..N while keeping your original playlist track order intact.'
              )}
              className="flex items-center gap-1.5 cursor-pointer text-[#141b26] dark:text-slate-200"
            >
              <input
                type="checkbox"
                checked={saveTargetMode === 'mark_only' ? true : mixCfg.markMixOrderInDb !== false}
                disabled={saveTargetMode === 'mark_only'}
                onChange={(e) =>
                  onUpdateMixSettings({ markMixOrderInDb: e.target.checked })
                }
                className="accent-[#0891b2]"
              />
              <span>
                Mark created mix order in Engine DJ DB (<code className="text-[#0c4a6e] dark:text-cyan-300">[Mix #01]</code> Comment &amp;{' '}
                <code className="text-[#0c4a6e] dark:text-cyan-300">playOrder</code>) — keeps original playlist order
              </span>
            </label>

            <div className="flex items-center gap-2 font-mono-num">
              <span>
                DB:{' '}
                <strong className="text-[#141b26] dark:text-slate-200">
                  {lib ? lib.dbPath : 'No Engine DJ database loaded'}
                </strong>
              </span>
              {lib?.dirty && (
                <span className="text-[#d97706] dark:text-amber-400 font-semibold">Unsaved m.db changes</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {showPlaylistWindow && lib && (
        <PlaylistPickerModal
          lib={lib}
          playlists={playlists}
          rows={rows}
          initialPlaylistId={currentList}
          initialTickedPlaylistIds={selectedPlaylistIds}
          onApplyTracks={handleApplyFromPlaylistWindow}
          onClose={() => setShowPlaylistWindow(false)}
        />
      )}
    </div>
  );
};
