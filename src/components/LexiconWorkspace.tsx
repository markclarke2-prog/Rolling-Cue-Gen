import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  CopyPlus,
  Disc3,
  Download,
  Edit3,
  FileCode2,
  Folder,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  ListMinus,
  ListMusic,
  Lock,
  Pin,
  Play,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Star,
  Trash2,
  Unlock,
  Upload,
  Wand2,
  Zap,
} from 'lucide-react';
import {
  endRcgDrag,
  hasExternalFiles,
  moveIdsInOrder,
  peekRcgDrag,
  readRcgDrop,
  startRcgDrag,
} from '../core/dragDrop';
import {
  EngineLibrary,
  PlaylistRow,
  TrackRow,
  decodeQuickCues,
} from '../core/engineLib';
import {
  PLAYLIST_COLOR_SWATCHES,
  buildTrackPlaylistsIndex,
  evaluateSmartlist,
  findRelatedTracks,
  matchesParsedQuery,
  parseNaturalLibraryQuery,
} from '../core/djDiscovery';
import {
  AuditBucket,
  EditableTagField,
  DEXICON_RECIPES,
  DexiconRecipeId,
  TagPatchPreview,
  exportDexiconJson,
  exportLibraryCsv,
  exportM3u8,
  exportRekordboxXml,
  filterByAuditBucket,
  importDexiconJsonIntoLibrary,
  importRekordboxXmlIntoLibrary,
  parseKeyToEngineIndex,
  previewFindAndReplace,
  previewDexiconRecipe,
} from '../core/lexiconEngine';
import { KEY_NAMES, existingCueCount, fmtTime, keyName } from '../core/planRunner';
import { SmartlistDefinition } from '../core/settingsStore';
import { infoTip } from './InfoTooltip';
import { WorkspaceProgressBar } from './WorkspaceProgressBar';

type SortColumn =
  | 'order'
  | 'id'
  | 'title'
  | 'artist'
  | 'album'
  | 'genre'
  | 'bpm'
  | 'key'
  | 'rating'
  | 'length'
  | 'cues'
  | 'year'
  | 'label';

type InspectorTab = 'tags' | 'cleanup' | 'radar' | 'sync';

interface DexiconWorkspaceProps {
  lib: EngineLibrary | null;
  rows: TrackRow[];
  playlists: PlaylistRow[];
  currentList: number | null;
  playingTrackId: number | null;
  favoritePlaylists: number[];
  playlistColors: Record<string, string>;
  smartlists: SmartlistDefinition[];
  onToggleFavoritePlaylist: (listId: number) => void;
  onSetPlaylistColor: (listId: number, hex: string | null) => void;
  onSaveSmartlist: (def: SmartlistDefinition) => void;
  onDeleteSmartlist: (id: string) => void;
  onStageDualDeck?: (slot: 'A' | 'B', track: TrackRow) => void;
  onSelectPlaylist: (listId: number) => void;
  onRefreshLibrary: (rememberListId?: number | null) => void;
  onSaveToDisk: (backupName?: string | null, opts?: { quiet?: boolean }) => Promise<void>;
  onPlayTrack: (track: TrackRow) => void;
  onDeleteTracks: (
    trackIds: number[],
    opts?: { deleteDiskFiles?: boolean; skipConfirm?: boolean }
  ) => Promise<void>;
  onDeletePlaylists: (
    listIds: number[],
    opts?: { removeTracksFromDb?: boolean; deleteDiskFiles?: boolean; skipConfirm?: boolean }
  ) => Promise<void>;
  onDeleteFolder: (
    folderPath?: string,
    opts?: { trashFolderOnDisk?: boolean }
  ) => Promise<void>;
  plTicks: Set<number>;
  onTogglePlTick: (listId: number) => void;
  onSetPlTicks: (next: Set<number>) => void;
  onCuePlaylists: (listIds: number[]) => Promise<void>;
  onCueTracks?: (trackIds: number[]) => Promise<void> | void;
  busy?: boolean;
  onStatus: (msg: string) => void;
  onAlert: (title: string, message: string, kind?: 'info' | 'warning' | 'error') => void;
  onConfirm: (
    title: string,
    message: string,
    opts?: { confirmLabel?: string; danger?: boolean }
  ) => Promise<boolean>;
  onOpenFindLibrary: () => void;
  onBrowseDb: () => void;
  onImportAudioFiles: () => void;
  onImportDroppedFiles?: (files: FileList) => void;
  onSelectedIdsChange?: (ids: Set<number>) => void;
}

const ALL_EDITABLE_FIELDS: { key: EditableTagField; label: string }[] = [
  { key: 'title', label: 'Title' },
  { key: 'artist', label: 'Artist' },
  { key: 'album', label: 'Album' },
  { key: 'genre', label: 'Genre' },
  { key: 'label', label: 'Label' },
  { key: 'comment', label: 'Comment' },
  { key: 'remixer', label: 'Remixer' },
  { key: 'composer', label: 'Composer' },
];

export const DexiconWorkspace: React.FC<DexiconWorkspaceProps> = ({
  lib,
  rows,
  playlists,
  currentList,
  playingTrackId,
  favoritePlaylists,
  playlistColors,
  smartlists,
  onToggleFavoritePlaylist,
  onSetPlaylistColor,
  onSaveSmartlist,
  onDeleteSmartlist,
  onStageDualDeck,
  onSelectPlaylist,
  onRefreshLibrary,
  onSaveToDisk,
  onPlayTrack,
  onDeleteTracks,
  onDeletePlaylists,
  onDeleteFolder,
  plTicks,
  onTogglePlTick,
  onSetPlTicks,
  onCuePlaylists,
  onCueTracks,
  busy = false,
  onStatus,
  onAlert,
  onConfirm,
  onOpenFindLibrary,
  onBrowseDb,
  onImportAudioFiles,
  onImportDroppedFiles,
  onSelectedIdsChange,
}) => {
  const [auditBucket, setAuditBucket] = useState<AuditBucket>(
    currentList !== null ? 'playlist' : 'all'
  );
  const [activeSmartlistId, setActiveSmartlistId] = useState<string | null>(null);
  const [smartlistModalName, setSmartlistModalName] = useState<string | null>(null);
  const [expandedPl, setExpandedPl] = useState<Set<number>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [minBpmFilter, setMinBpmFilter] = useState('');
  const [maxBpmFilter, setMaxBpmFilter] = useState('');
  const [sortCol, setSortCol] = useState<SortColumn>('order');
  const [sortAsc, setSortAsc] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    onSelectedIdsChange?.(selectedIds);
  }, [selectedIds, onSelectedIdsChange]);
  const lastClickedRef = useRef<number | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const [dndOver, setDndOver] = useState<{
    kind: 'pl-into' | 'pl-before' | 'pl-root' | 'pl-fav' | 'track' | 'track-box';
    id?: number;
  } | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('tags');

  // Playlist creation / rename modal inline prompt state
  const [playlistModal, setPlaylistModal] = useState<{
    mode: 'create-pl' | 'create-folder' | 'rename';
    targetListId?: number | null;
    initialValue: string;
  } | null>(null);
  const [playlistInputVal, setPlaylistInputVal] = useState('');
  const [copyTargetListId, setCopyTargetListId] = useState<string>('');
  const [deletePlaylistModal, setDeletePlaylistModal] = useState<{
    playlist: PlaylistRow;
    subCount: number;
    trackCount: number;
  } | null>(null);
  const [deletePlaylistDiskFiles, setDeletePlaylistDiskFiles] = useState(false);

  // Tag editor draft
  const [tagDraft, setTagDraft] = useState<{
    title: string;
    artist: string;
    album: string;
    genre: string;
    label: string;
    year: string;
    bpm: string;
    keyStr: string;
    rating: number | null;
    remixer: string;
    composer: string;
    comment: string;
    path: string;
    beatGridLocked: boolean | null;
  }>({
    title: '',
    artist: '',
    album: '',
    genre: '',
    label: '',
    year: '',
    bpm: '',
    keyStr: '',
    rating: null,
    remixer: '',
    composer: '',
    comment: '',
    path: '',
    beatGridLocked: null,
  });

  // Cleanup / Find & Replace state
  const [selectedRecipe, setSelectedRecipe] = useState<DexiconRecipeId>('clean_whitespace');
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [findField, setFindField] = useState<'all' | EditableTagField>('all');
  const [findRegex, setFindRegex] = useState(false);
  const [findCase, setFindCase] = useState(false);
  const [diffPreview, setDiffPreview] = useState<{
    sourceLabel: string;
    items: TagPatchPreview[];
  } | null>(null);
  const [cueShiftMs, setCueShiftMs] = useState<string>('0');
  const [lexProgress, setLexProgress] = useState<{
    label: string;
    done: number;
    total: number;
    detail: string;
    tone?: 'cyan' | 'emerald';
  } | null>(null);

  // Hidden XML / JSON import refs
  const xmlImportRef = useRef<HTMLInputElement | null>(null);
  const jsonImportRef = useRef<HTMLInputElement | null>(null);

  // Keep playlist expanded tree updated
  useEffect(() => {
    const parents = new Set<number>();
    for (const p of playlists) {
      if (p.parent !== null) parents.add(p.parent);
    }
    setExpandedPl((prev) => new Set([...prev, ...parents]));
  }, [playlists]);

  // Keep selectedIds valid if tracks were deleted from Engine DJ m.db
  useEffect(() => {
    const valid = new Set(rows.map((r) => r.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<number>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [rows]);

  // If currentList becomes non-null externally while on playlist mode, keep synced
  useEffect(() => {
    if (currentList !== null && auditBucket === 'playlist') {
      setSelectedIds(new Set());
    }
  }, [currentList, auditBucket]);

  // Set default copy target playlist when playlists change
  useEffect(() => {
    if (!playlists.length) {
      setCopyTargetListId('');
      return;
    }
    const alt = playlists.find((p) => p.id !== currentList) || playlists[0];
    if (!copyTargetListId || !playlists.some((p) => String(p.id) === copyTargetListId)) {
      setCopyTargetListId(alt ? String(alt.id) : '');
    }
  }, [playlists, currentList, copyTargetListId]);

  const playlistsByParent = useMemo(() => {
    const map = new Map<number | null, PlaylistRow[]>();
    for (const p of playlists) {
      const arr = map.get(p.parent) || [];
      arr.push(p);
      map.set(p.parent, arr);
    }
    return map;
  }, [playlists]);

  const duplicateGroups = useMemo(() => {
    if (!lib) return [];
    return lib.findLibraryDuplicates();
  }, [lib, rows]);

  const duplicateIdSet = useMemo(() => {
    const set = new Set<number>();
    for (const g of duplicateGroups) {
      for (const t of g.tracks) set.add(t.id);
    }
    return set;
  }, [duplicateGroups]);

  const playlistOrderMap = useMemo(() => {
    const map = new Map<number, number>();
    if (!lib || currentList === null || auditBucket !== 'playlist') return map;
    lib.playlistTracks(currentList).forEach((tid, idx) => map.set(tid, idx));
    return map;
  }, [lib, currentList, auditBucket, rows, playlists]);

  const trackPlaylistsMap = useMemo(
    () => buildTrackPlaylistsIndex(lib, playlists),
    [lib, playlists, rows]
  );

  const activeSmartlist = useMemo(
    () => (activeSmartlistId ? smartlists.find((s) => s.id === activeSmartlistId) || null : null),
    [activeSmartlistId, smartlists]
  );

  const smartlistCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (!lib) return counts;
    for (const sl of smartlists) {
      counts.set(sl.id, evaluateSmartlist(lib, rows, sl).length);
    }
    return counts;
  }, [lib, rows, smartlists]);

  const baseTracks = useMemo(() => {
    if (!lib) return [];
    if (activeSmartlist) {
      return evaluateSmartlist(lib, rows, activeSmartlist);
    }
    if (auditBucket === 'playlist' && currentList !== null) {
      return rows.filter((r) => playlistOrderMap.has(r.id));
    }
    return filterByAuditBucket(lib, rows, auditBucket, duplicateIdSet);
  }, [lib, rows, activeSmartlist, auditBucket, currentList, playlistOrderMap, duplicateIdSet]);

  const parsedQuery = useMemo(
    () => parseNaturalLibraryQuery(searchQuery),
    [searchQuery]
  );

  const displayedTracks = useMemo(() => {
    const minB = parseFloat(minBpmFilter);
    const maxB = parseFloat(maxBpmFilter);

    const filtered = baseTracks.filter((t) =>
      matchesParsedQuery(
        t,
        parsedQuery,
        lib,
        Number.isFinite(minB) ? minB : undefined,
        Number.isFinite(maxB) ? maxB : undefined
      )
    );

    const sorted = filtered.slice().sort((a, b) => {
      let cmp = 0;
      switch (sortCol) {
        case 'order':
          if (!activeSmartlist && auditBucket === 'playlist' && currentList !== null) {
            cmp = (playlistOrderMap.get(a.id) ?? 0) - (playlistOrderMap.get(b.id) ?? 0);
          } else {
            cmp = a.id - b.id;
          }
          break;
        case 'id':
          cmp = a.id - b.id;
          break;
        case 'title':
          cmp = (a.title || '').localeCompare(b.title || '');
          break;
        case 'artist':
          cmp = (a.artist || '').localeCompare(b.artist || '');
          break;
        case 'album':
          cmp = (a.album || '').localeCompare(b.album || '');
          break;
        case 'genre':
          cmp = (a.genre || '').localeCompare(b.genre || '');
          break;
        case 'label':
          cmp = (a.label || '').localeCompare(b.label || '');
          break;
        case 'bpm':
          cmp = (a.bpmAnalyzed || 0) - (b.bpmAnalyzed || 0);
          break;
        case 'key':
          cmp = (a.key ?? 99) - (b.key ?? 99);
          break;
        case 'rating':
          cmp = (a.rating || 0) - (b.rating || 0);
          break;
        case 'length':
          cmp = (a.length || 0) - (b.length || 0);
          break;
        case 'year':
          cmp = (a.year || 0) - (b.year || 0);
          break;
        case 'cues': {
          const ca = lib ? existingCueCount(lib.performanceData(a.id)) : 0;
          const cb = lib ? existingCueCount(lib.performanceData(b.id)) : 0;
          cmp = ca - cb;
          break;
        }
      }
      return sortAsc ? cmp : -cmp;
    });

    return sorted;
  }, [
    baseTracks,
    parsedQuery,
    minBpmFilter,
    maxBpmFilter,
    sortCol,
    sortAsc,
    activeSmartlist,
    auditBucket,
    currentList,
    playlistOrderMap,
    lib,
  ]);

  const trackVirtualizer = useVirtualizer({
    count: displayedTracks.length,
    getScrollElement: () => tableScrollRef.current,
    estimateSize: () => 34,
    overscan: 15,
  });

  const selectedTrackList = useMemo(
    () => rows.filter((t) => selectedIds.has(t.id)),
    [rows, selectedIds]
  );

  const relatedMatches = useMemo(() => {
    if (!lib || selectedTrackList.length !== 1) return [];
    return findRelatedTracks(selectedTrackList[0], rows, lib, { limit: 35 });
  }, [lib, rows, selectedTrackList]);

  // Populate Tag Inspector when selection changes
  useEffect(() => {
    if (selectedTrackList.length === 0) {
      setTagDraft({
        title: '',
        artist: '',
        album: '',
        genre: '',
        label: '',
        year: '',
        bpm: '',
        keyStr: '',
        rating: null,
        remixer: '',
        composer: '',
        comment: '',
        path: '',
        beatGridLocked: null,
      });
      return;
    }

    if (selectedTrackList.length === 1) {
      const t = selectedTrackList[0];
      setTagDraft({
        title: t.title || '',
        artist: t.artist || '',
        album: t.album || '',
        genre: t.genre || '',
        label: t.label || '',
        year: t.year ? String(t.year) : '',
        bpm: t.bpmAnalyzed ? String(Math.round(t.bpmAnalyzed * 100) / 100) : '',
        keyStr: keyName(t.key),
        rating: t.rating ?? 0,
        remixer: t.remixer || '',
        composer: t.composer || '',
        comment: t.comment || '',
        path: t.path || '',
        beatGridLocked: Boolean(t.isBeatGridLocked),
      });
      return;
    }

    // Batch selection: show common value if all agree, otherwise blank so user edits only fields they touch
    const commonStr = (getter: (t: TrackRow) => string): string => {
      const first = getter(selectedTrackList[0]);
      return selectedTrackList.every((t) => getter(t) === first) ? first : '';
    };
    const commonRating = selectedTrackList.every(
      (t) => (t.rating ?? 0) === (selectedTrackList[0].rating ?? 0)
    )
      ? selectedTrackList[0].rating ?? 0
      : null;

    setTagDraft({
      title: commonStr((t) => t.title || ''),
      artist: commonStr((t) => t.artist || ''),
      album: commonStr((t) => t.album || ''),
      genre: commonStr((t) => t.genre || ''),
      label: commonStr((t) => t.label || ''),
      year: commonStr((t) => (t.year ? String(t.year) : '')),
      bpm: commonStr((t) =>
        t.bpmAnalyzed ? String(Math.round(t.bpmAnalyzed * 100) / 100) : ''
      ),
      keyStr: commonStr((t) => keyName(t.key)),
      rating: commonRating,
      remixer: commonStr((t) => t.remixer || ''),
      composer: commonStr((t) => t.composer || ''),
      comment: commonStr((t) => t.comment || ''),
      path: '',
      beatGridLocked: selectedTrackList.every(
        (t) => Boolean(t.isBeatGridLocked) === Boolean(selectedTrackList[0].isBeatGridLocked)
      )
        ? Boolean(selectedTrackList[0].isBeatGridLocked)
        : null,
    });
  }, [selectedTrackList]);

  const handleSort = (col: SortColumn) => {
    if (sortCol === col) {
      setSortAsc((prev) => !prev);
    } else {
      setSortCol(col);
      setSortAsc(true);
    }
  };

  const handleRowSelect = (tid: number, idx: number, e: React.MouseEvent) => {
    if (e.shiftKey && lastClickedRef.current !== null) {
      const lastIdx = displayedTracks.findIndex((t) => t.id === lastClickedRef.current);
      if (lastIdx >= 0) {
        const [lo, hi] = [Math.min(lastIdx, idx), Math.max(lastIdx, idx)];
        const slice = displayedTracks.slice(lo, hi + 1).map((t) => t.id);
        setSelectedIds((prev) => {
          const next = e.ctrlKey || e.metaKey ? new Set(prev) : new Set<number>();
          for (const id of slice) next.add(id);
          return next;
        });
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(tid)) next.delete(tid);
        else next.add(tid);
        return next;
      });
    } else {
      setSelectedIds(new Set([tid]));
    }
    lastClickedRef.current = tid;
  };

  // ------------------------------------------------------------- Tag Editing & Quick Star Rating

  const handleSaveTagInspector = async (commitDisk: boolean) => {
    if (!lib || selectedTrackList.length === 0) return;
    const isBatch = selectedTrackList.length > 1;
    const updates = new Map<number, Partial<TrackRow>>();

    for (const t of selectedTrackList) {
      const patch: Partial<TrackRow> = {};
      if (!isBatch || tagDraft.title.trim() !== '') {
        if (!isBatch || tagDraft.title !== '') patch.title = tagDraft.title.trim();
        else if (!isBatch) patch.title = '';
      }
      if (!isBatch || tagDraft.artist !== '') patch.artist = tagDraft.artist.trim();
      if (!isBatch || tagDraft.album !== '') patch.album = tagDraft.album.trim();
      if (!isBatch || tagDraft.genre !== '') patch.genre = tagDraft.genre.trim();
      if (!isBatch || tagDraft.label !== '') patch.label = tagDraft.label.trim();
      if (!isBatch || tagDraft.remixer !== '') patch.remixer = tagDraft.remixer.trim();
      if (!isBatch || tagDraft.composer !== '') patch.composer = tagDraft.composer.trim();
      if (!isBatch || tagDraft.comment !== '') patch.comment = tagDraft.comment.trim();

      if (tagDraft.year.trim() !== '') {
        const yr = parseInt(tagDraft.year.trim(), 10);
        if (Number.isFinite(yr) && yr > 1900 && yr <= 2100) patch.year = yr;
      } else if (!isBatch) {
        patch.year = null;
      }

      if (tagDraft.bpm.trim() !== '') {
        const b = parseFloat(tagDraft.bpm.trim());
        if (Number.isFinite(b) && b > 20 && b < 300) patch.bpmAnalyzed = b;
      }

      if (tagDraft.keyStr.trim() !== '') {
        const kIdx = parseKeyToEngineIndex(tagDraft.keyStr.trim());
        if (kIdx !== null) patch.key = kIdx;
      } else if (!isBatch) {
        patch.key = null;
      }

      if (tagDraft.rating !== null) patch.rating = tagDraft.rating;
      if (tagDraft.beatGridLocked !== null) patch.isBeatGridLocked = tagDraft.beatGridLocked;
      if (!isBatch && tagDraft.path.trim() && tagDraft.path.trim() !== t.path) {
        patch.path = tagDraft.path.trim();
      }

      updates.set(t.id, patch);
    }

    const showBar = commitDisk || updates.size > 5;
    let updated = 0;
    let backup: string | null = null;
    try {
      if (showBar) {
        setLexProgress({
          label: commitDisk ? 'Apply & Save Tags' : 'Applying Tags',
          done: 0,
          total: updates.size,
          detail: `Updating ${updates.size} track(s)...`,
          tone: commitDisk ? 'emerald' : 'cyan',
        });
        await new Promise((r) => setTimeout(r, 12));
      }
      const res = lib.updateTracksMetadata(updates);
      updated = res.updated;
      backup = res.backup;
      onRefreshLibrary(currentList);
      if (commitDisk) {
        if (showBar) {
          setLexProgress({
            label: 'Saving Database',
            done: updates.size,
            total: updates.size,
            detail: 'Writing Engine DJ m.db to disk...',
            tone: 'emerald',
          });
          await new Promise((r) => setTimeout(r, 12));
        }
        await onSaveToDisk(backup);
      } else {
        onStatus(`Updated metadata for ${updated} track(s) in Engine DJ session (Backup: ${backup}).`);
      }
    } finally {
      setLexProgress(null);
    }
  };

  const handleQuickStarClick = async (track: TrackRow, starValue: number) => {
    if (!lib) return;
    const nextRating = track.rating === starValue ? 0 : starValue;
    const map = new Map<number, Partial<TrackRow>>();
    map.set(track.id, { rating: nextRating });
    const { backup } = lib.updateTracksMetadata(map);
    onRefreshLibrary(currentList);
    await onSaveToDisk(backup, { quiet: true });
    onStatus(`Set "${track.title}" rating to ${nextRating} star(s) and saved to m.db.`);
  };

  // ------------------------------------------------------------- Playlist Management

  const handleConfirmPlaylistModal = async () => {
    if (!lib || !playlistModal) return;
    const title = playlistInputVal.trim();
    if (!title) return;

    if (playlistModal.mode === 'rename' && playlistModal.targetListId) {
      const { backup } = lib.renamePlaylist(playlistModal.targetListId, title);
      onRefreshLibrary(playlistModal.targetListId);
      setPlaylistModal(null);
      await onSaveToDisk(backup, { quiet: true });
      onStatus(`Renamed playlist to "${title}" and saved to m.db.`);
      return;
    }

    const parentId =
      playlistModal.targetListId !== undefined ? playlistModal.targetListId : null;
    const { id, backup } = lib.createPlaylist(title, parentId);
    let finalBackup = backup;
    if (playlistModal.mode === 'create-pl' && selectedIds.size > 0 && id > 0) {
      const addRes = lib.addTracksToPlaylist(id, Array.from(selectedIds), true);
      if (addRes.backup) finalBackup = addRes.backup;
    }
    onRefreshLibrary(id);
    setAuditBucket('playlist');
    onSelectPlaylist(id);
    setPlaylistModal(null);
    await onSaveToDisk(finalBackup, { quiet: true });
    onStatus(`Created Engine DJ ${playlistModal.mode === 'create-folder' ? 'folder' : 'playlist'} "${title}" and saved to m.db.`);
  };

  const handleMovePlaylistTrack = async (direction: -1 | 1) => {
    if (!lib || currentList === null || auditBucket !== 'playlist' || selectedIds.size !== 1) {
      return;
    }
    if (sortCol !== 'order' || !sortAsc) {
      setSortCol('order');
      setSortAsc(true);
    }
    const orderedIds = lib.playlistTracks(currentList);
    const targetId = Array.from(selectedIds)[0];
    const idx = orderedIds.indexOf(targetId);
    if (idx < 0) return;
    const swapIdx = idx + direction;
    if (swapIdx < 0 || swapIdx >= orderedIds.length) return;

    const nextOrder = orderedIds.slice();
    [nextOrder[idx], nextOrder[swapIdx]] = [nextOrder[swapIdx], nextOrder[idx]];
    const { backup } = lib.reorderPlaylistTracks(currentList, nextOrder);
    onRefreshLibrary(currentList);
    await onSaveToDisk(backup, { quiet: true });
    onStatus(`Reordered track position in playlist and saved to m.db.`);
  };

  const handleAddSelectedToPlaylist = async () => {
    if (!lib || !copyTargetListId || selectedIds.size === 0) return;
    const lid = Number(copyTargetListId);
    const { added, skipped, backup } = lib.addTracksToPlaylist(lid, Array.from(selectedIds), true);
    const targetName = playlists.find((p) => p.id === lid)?.title || 'playlist';
    onRefreshLibrary(currentList);
    await onSaveToDisk(backup, { quiet: true });
    onStatus(`Added ${added} track(s) to "${targetName}"${skipped ? ` (${skipped} already present)` : ''} and saved to m.db.`);
  };

  const handleRemoveFromCurrentPlaylist = async () => {
    if (!lib || currentList === null || auditBucket !== 'playlist' || selectedIds.size === 0) {
      return;
    }
    const plTitle = playlists.find((p) => p.id === currentList)?.title || 'this playlist';
    const ok = await onConfirm(
      'Remove tracks from playlist?',
      `Remove ${selectedIds.size} selected track(s) from "${plTitle}"?\n\nThe tracks stay in your Engine DJ collection and audio files on disk are NOT touched.`,
      { confirmLabel: 'Remove from playlist' }
    );
    if (!ok) return;
    const { removed, backup } = lib.removeTracksFromPlaylist(currentList, Array.from(selectedIds));
    setSelectedIds(new Set());
    onRefreshLibrary(currentList);
    await onSaveToDisk(backup, { quiet: true });
    onStatus(`Removed ${removed} track(s) from "${plTitle}" and saved to m.db.`);
  };

  // ------------------------------------------------------------- Recipes / Find & Replace / Cues / Dedup

  const recipeTargetTracks =
    selectedTrackList.length > 0 ? selectedTrackList : displayedTracks;

  const handlePreviewRecipe = (recipeId: DexiconRecipeId) => {
    setSelectedRecipe(recipeId);
    const items = previewDexiconRecipe(recipeTargetTracks, recipeId);
    const info = DEXICON_RECIPES.find((r) => r.id === recipeId);
    setDiffPreview({
      sourceLabel: `${info?.label || recipeId} (${recipeTargetTracks.length} track(s) scanned)`,
      items,
    });
  };

  const handlePreviewFindReplace = () => {
    const fields =
      findField === 'all' ? ALL_EDITABLE_FIELDS.map((f) => f.key) : [findField];
    const { previews, regexError } = previewFindAndReplace(
      recipeTargetTracks,
      fields,
      findText,
      replaceText,
      { caseSensitive: findCase, useRegex: findRegex }
    );
    if (regexError) {
      onAlert('Find & Replace error', regexError, 'warning');
      return;
    }
    setDiffPreview({
      sourceLabel: `Find "${findText}" -> "${replaceText}"`,
      items: previews,
    });
  };

  const handleApplyDiffPreview = async () => {
    if (!lib || !diffPreview || !diffPreview.items.length) return;
    const items = diffPreview.items;
    const total = items.length;
    const chunkSize = total <= 20 ? 4 : 25;
    const backup = lib.backup();
    let updated = 0;
    try {
      setLexProgress({
        label: 'Applying Cleanup',
        done: 0,
        total,
        detail: `Applying 0/${total} tag fix(es)...`,
        tone: 'emerald',
      });
      await new Promise((r) => setTimeout(r, 12));

      for (let i = 0; i < total; i += chunkSize) {
        const chunk = items.slice(i, i + chunkSize);
        const map = new Map<number, Partial<TrackRow>>();
        for (const item of chunk) map.set(item.trackId, item.patch);
        const res = lib.updateTracksMetadata(map, { skipBackup: true });
        updated += res.updated;
        const doneCount = Math.min(total, i + chunk.length);
        setLexProgress({
          label: 'Applying Cleanup',
          done: doneCount,
          total,
          detail: `Updated ${doneCount}/${total} track(s)...`,
          tone: 'emerald',
        });
        await new Promise((r) => setTimeout(r, 10));
      }

      setDiffPreview(null);
      onRefreshLibrary(currentList);
      setLexProgress({
        label: 'Saving Database',
        done: total,
        total,
        detail: 'Writing Engine DJ m.db to disk...',
        tone: 'emerald',
      });
      await onSaveToDisk(backup, { quiet: true });
      onStatus(`Applied ${updated} tag update(s) and saved to Engine DJ m.db.`);
    } finally {
      setLexProgress(null);
    }
  };

  const handleShiftCues = async () => {
    if (!lib) return;
    const ms = parseFloat(cueShiftMs);
    if (!Number.isFinite(ms) || ms === 0) {
      onAlert('Cue Shift', 'Enter a non-zero offset in milliseconds (e.g. -250 or +500).', 'warning');
      return;
    }
    const ids = recipeTargetTracks.map((t) => t.id);
    if (!ids.length) return;
    const total = ids.length;
    const chunkSize = total <= 20 ? 4 : 25;
    const backup = lib.backup();
    let updated = 0;
    try {
      setLexProgress({
        label: 'Shifting Cues & Grid',
        done: 0,
        total,
        detail: `Shifting ${ms > 0 ? '+' : ''}${ms} ms across ${total} track(s)...`,
        tone: 'emerald',
      });
      await new Promise((r) => setTimeout(r, 12));

      for (let i = 0; i < total; i += chunkSize) {
        const chunk = ids.slice(i, i + chunkSize);
        const res = lib.shiftTracksCuesAndGrid(chunk, ms / 1000, { skipBackup: true });
        updated += res.updated;
        const doneCount = Math.min(total, i + chunk.length);
        setLexProgress({
          label: 'Shifting Cues & Grid',
          done: doneCount,
          total,
          detail: `Shifted ${doneCount}/${total} track(s)...`,
          tone: 'emerald',
        });
        await new Promise((r) => setTimeout(r, 10));
      }

      onRefreshLibrary(currentList);
      setLexProgress({
        label: 'Saving Database',
        done: total,
        total,
        detail: 'Writing Engine DJ m.db to disk...',
        tone: 'emerald',
      });
      await onSaveToDisk(backup, { quiet: true });
      onStatus(
        `Shifted cues & beatgrids by ${ms > 0 ? '+' : ''}${ms} ms across ${updated} track(s) and saved to m.db.`
      );
    } finally {
      setLexProgress(null);
    }
  };

  const handleDeduplicateLibrary = async () => {
    if (!lib) return;
    if (!duplicateGroups.length) {
      onAlert('Library Duplicates', 'No duplicate tracks detected across your Engine DJ library.', 'info');
      return;
    }

    // For each duplicate group, keep the best track (most cues, highest rating, or lowest id)
    const doomedIds: number[] = [];
    const lines: string[] = [
      `Found ${duplicateGroups.length} duplicate group(s) in your Engine DJ collection:`,
      '',
    ];
    for (const g of duplicateGroups.slice(0, 10)) {
      const sorted = g.tracks.slice().sort((a, b) => {
        const ca = existingCueCount(lib.performanceData(a.id));
        const cb = existingCueCount(lib.performanceData(b.id));
        if (ca !== cb) return cb - ca;
        if ((a.rating || 0) !== (b.rating || 0)) return (b.rating || 0) - (a.rating || 0);
        return a.id - b.id;
      });
      const keep = sorted[0];
      const drop = sorted.slice(1);
      lines.push(`Keep: ${keep.artist || '?'} - ${keep.title || '?'} (#${keep.id})`);
      for (const d of drop) {
        doomedIds.push(d.id);
        lines.push(`  Remove duplicate: #${d.id} (${d.filename || d.path})`);
      }
    }
    if (duplicateGroups.length > 10) {
      for (const g of duplicateGroups.slice(10)) {
        const sorted = g.tracks.slice().sort((a, b) => a.id - b.id);
        for (const d of sorted.slice(1)) doomedIds.push(d.id);
      }
      lines.push(`... and ${duplicateGroups.length - 10} more group(s).`);
    }
    lines.push(
      '',
      `Total duplicate track entries to remove from m.db: ${doomedIds.length}.`,
      'Audio files on disk are NOT deleted. A full backup of m.db is made first.'
    );

    const ok = await onConfirm('Clean Library Duplicates?', lines.join('\n'), {
      confirmLabel: `Remove ${doomedIds.length} duplicate(s)`,
      danger: true,
    });
    if (!ok) return;

    const total = doomedIds.length;
    const chunkSize = total <= 20 ? 5 : 25;
    const backup = lib.backup();
    let deleted = 0;
    try {
      setLexProgress({
        label: 'Removing Duplicates',
        done: 0,
        total,
        detail: `Cleaning ${total} duplicate entry(s)...`,
        tone: 'cyan',
      });
      await new Promise((r) => setTimeout(r, 12));

      for (let i = 0; i < total; i += chunkSize) {
        const chunk = doomedIds.slice(i, i + chunkSize);
        const res = lib.deleteTracks(chunk, { skipBackup: true });
        deleted += res.deleted;
        const doneCount = Math.min(total, i + chunk.length);
        setLexProgress({
          label: 'Removing Duplicates',
          done: doneCount,
          total,
          detail: `Removed ${doneCount}/${total} duplicate(s)...`,
          tone: 'cyan',
        });
        await new Promise((r) => setTimeout(r, 10));
      }

      onRefreshLibrary(currentList);
      setLexProgress({
        label: 'Saving Database',
        done: total,
        total,
        detail: 'Writing updated Engine DJ m.db...',
        tone: 'emerald',
      });
      await onSaveToDisk(backup, { quiet: true });
      onStatus(`Removed ${deleted} library duplicate track(s) and saved to m.db (Backup: ${backup}).`);
    } finally {
      setLexProgress(null);
    }
  };

  // ------------------------------------------------------------- Export / Import / Restore

  const triggerTextDownload = (filename: string, content: string, mime = 'text/plain;charset=utf-8') => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRestoreLatestBackup = async () => {
    if (!lib || !lib.backups.length) return;
    const latest = lib.backups[0];
    const ok = await onConfirm(
      'Restore previous backup?',
      `Restore in-memory database to backup "${latest.filename}" (taken at ${latest.timestamp})?\n\nUnsaved edits after that backup will be reverted.`,
      { confirmLabel: 'Restore backup', danger: true }
    );
    if (!ok) return;
    const reopened = await EngineLibrary.fromBytes(latest.bytes, lib.dbPath, lib.fileHandle);
    reopened.dbDirHandle = lib.dbDirHandle;
    reopened.desktopDbPath = lib.desktopDbPath;
    reopened.libraryRoot = lib.libraryRoot;
    reopened.backups = lib.backups.slice(1);
    reopened.dirty = true;
    // Update the underlying db instance cleanly in place
    lib.db = reopened.db;
    lib.backups = reopened.backups;
    lib.dirty = true;
    onRefreshLibrary(currentList);
    onStatus(`Restored session backup: ${latest.filename}`);
  };

  // ------------------------------------------------------------- Playlist Tree Render

  const favSet = useMemo(() => new Set(favoritePlaylists), [favoritePlaylists]);
  const favoritePlaylistRows = useMemo(
    () => playlists.filter((p) => favSet.has(p.id)),
    [playlists, favSet]
  );

  const handleDropOnPlaylist = async (
    e: React.DragEvent,
    targetListId: number | null,
    mode: 'into' | 'before' | 'root' | 'fav'
  ) => {
    setDndOver(null);
    if (!lib) return;
    const payload = readRcgDrop(e);
    if (!payload) return;
    e.preventDefault();
    e.stopPropagation();

    if (payload.kind === 'tracks') {
      if (targetListId === null) return;
      const { added, skipped, backup } = lib.addTracksToPlaylist(
        targetListId,
        payload.trackIds,
        true
      );
      const targetName = playlists.find((p) => p.id === targetListId)?.title || 'playlist';
      onRefreshLibrary(currentList);
      await onSaveToDisk(backup, { quiet: true });
      onStatus(
        `Added ${added} track(s) to "${targetName}"${skipped ? ` (${skipped} already present)` : ''} and saved to m.db.`
      );
      return;
    }

    if (payload.kind === 'playlist') {
      if (mode === 'fav') {
        if (!favSet.has(payload.playlistId)) {
          onToggleFavoritePlaylist(payload.playlistId);
        }
        return;
      }
      if (mode === 'root') {
        const res = lib.movePlaylist(payload.playlistId, null, null);
        if (res.moved) {
          onRefreshLibrary(currentList);
          await onSaveToDisk(res.backup, { quiet: true });
          onStatus('Moved playlist to Top Level and saved to m.db.');
        }
        return;
      }
      if (targetListId === null || targetListId === payload.playlistId) return;
      const targetPl = playlists.find((p) => p.id === targetListId);
      const newParent = mode === 'before' ? (targetPl?.parent ?? null) : targetListId;
      const insertBefore = mode === 'before' ? targetListId : null;
      const res = lib.movePlaylist(payload.playlistId, newParent, insertBefore);
      if (res.moved) {
        if (mode === 'into') {
          setExpandedPl((prev) => new Set(prev).add(targetListId));
        }
        onRefreshLibrary(currentList);
        await onSaveToDisk(res.backup, { quiet: true });
        onStatus(
          mode === 'before'
            ? `Reordered playlist before "${targetPl?.title || 'target'}" and saved to m.db.`
            : `Moved playlist inside "${targetPl?.title || 'folder'}" and saved to m.db.`
        );
      }
    }
  };

  const renderPlTree = (parentId: number | null, depth = 0): React.ReactNode => {
    const kids = playlistsByParent.get(parentId) || [];
    return kids.map((p) => {
      const sub = playlistsByParent.get(p.id) || [];
      const hasKids = sub.length > 0;
      const isExpanded = expandedPl.has(p.id);
      const isActive = !activeSmartlist && auditBucket === 'playlist' && currentList === p.id;
      const isTicked = plTicks.has(p.id);
      const isFav = favSet.has(p.id);
      const colorHex = playlistColors[String(p.id)] || '';
      const isDropInto = dndOver?.kind === 'pl-into' && dndOver.id === p.id;
      const isDropBefore = dndOver?.kind === 'pl-before' && dndOver.id === p.id;

      return (
        <React.Fragment key={p.id}>
          <div
            draggable
            onDragStart={(e) =>
              startRcgDrag(e, { kind: 'playlist', playlistId: p.id, source: 'dexicon' }, p.title)
            }
            onDragEnd={() => {
              endRcgDrag();
              setDndOver(null);
            }}
            onDragOver={(e) => {
              const peek = peekRcgDrag(e);
              if (!peek) return;
              if (peek.kind === 'playlist' && peek.playlistId === p.id) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = peek.kind === 'tracks' ? 'copy' : 'move';
              if (peek.kind === 'playlist') {
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const nearTop = e.clientY - rect.top < 6 || e.shiftKey;
                const nextKind = nearTop ? 'pl-before' : 'pl-into';
                if (dndOver?.kind !== nextKind || dndOver.id !== p.id) {
                  setDndOver({ kind: nextKind, id: p.id });
                }
              } else if (dndOver?.kind !== 'pl-into' || dndOver.id !== p.id) {
                setDndOver({ kind: 'pl-into', id: p.id });
              }
            }}
            onDragLeave={() => {
              if (dndOver?.id === p.id) setDndOver(null);
            }}
            onDrop={(e) => {
              const mode =
                dndOver?.kind === 'pl-before' && dndOver.id === p.id ? 'before' : 'into';
              void handleDropOnPlaylist(e, p.id, mode);
            }}
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey) {
                onTogglePlTick(p.id);
              } else {
                setActiveSmartlistId(null);
                setAuditBucket('playlist');
                onSelectPlaylist(p.id);
              }
            }}
            className={`group flex items-center justify-between pr-2 py-1 text-[12.5px] cursor-pointer transition-colors ${
              isDropBefore ? 'border-t-2 border-[#0891b2]' : ''
            } ${
              isDropInto
                ? 'bg-[#bae6fd] dark:bg-cyan-900/60 ring-1 ring-inset ring-[#0891b2] text-[#0c2432] dark:text-cyan-100 font-semibold'
                : isActive
                ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100 font-semibold'
                : 'hover:bg-[#f1f5f9] dark:hover:bg-slate-800/70 text-[#141b26] dark:text-slate-200'
            }`}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              {hasKids ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpandedPl((prev) => {
                      const next = new Set(prev);
                      if (next.has(p.id)) next.delete(p.id);
                      else next.add(p.id);
                      return next;
                    });
                  }}
                  className="p-0.5 text-[#4b586e] dark:text-slate-400 hover:text-[#0891b2] dark:hover:text-cyan-400 cursor-pointer shrink-0"
                >
                  {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </button>
              ) : (
                <span className="w-[14px] shrink-0" />
              )}
              {colorHex && (
                <span
                  className="w-2 h-2 rounded-full shrink-0 border border-black/10 dark:border-white/20"
                  style={{ backgroundColor: colorHex }}
                />
              )}
              {hasKids ? (
                isExpanded ? (
                  <FolderOpen size={13} className="text-[#0891b2] dark:text-cyan-400 shrink-0" />
                ) : (
                  <Folder size={13} className="text-[#d97706] dark:text-amber-400 shrink-0" />
                )
              ) : (
                <ListMusic
                  size={13}
                  className={isActive ? 'text-[#0891b2] dark:text-cyan-400 shrink-0' : 'text-[#64748b] dark:text-slate-400 shrink-0'}
                />
              )}
              <span className="truncate">{p.title}</span>
            </div>
            <div className="flex items-center gap-1 shrink-0 ml-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFavoritePlaylist(p.id);
                }}
                {...infoTip(
                  isFav ? 'Unpin Favorite' : 'Pin to Favorites',
                  'Pins or unpins this playlist in your top Favorites shelf for fast access.'
                )}
                className={`p-0.5 cursor-pointer transition-opacity ${
                  isFav
                    ? 'text-[#f59e0b] opacity-100'
                    : 'text-[#cbd5e1] dark:text-slate-600 opacity-0 group-hover:opacity-100 hover:text-[#f59e0b]'
                }`}
              >
                <Pin size={11} />
              </button>
              <span className="font-mono-num text-[11px] text-[#4b586e] dark:text-slate-400">
                {p.count}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePlTick(p.id);
                }}
                {...infoTip('Tick Playlist', 'Include or exclude this playlist for batch hot-cue generation.')}
                className={`w-6 text-center font-mono-num text-[11px] cursor-pointer ${
                  isTicked
                    ? 'text-[#0891b2] dark:text-cyan-400 font-bold'
                    : 'text-[#64748b]/60 dark:text-slate-500 hover:text-[#141b26] dark:hover:text-slate-200'
                }`}
              >
                {isTicked ? '[x]' : '[ ]'}
              </button>
            </div>
          </div>
          {hasKids && isExpanded && renderPlTree(p.id, depth + 1)}
        </React.Fragment>
      );
    });
  };

  if (!lib) {
    return (
      <div className="flex-1 min-h-0 px-4 py-4 flex items-center justify-center">
        <div className="max-w-lg w-full bg-[#ffffff] dark:bg-[#111927] border border-[#d6deea] dark:border-slate-700 rounded-md p-6 text-center space-y-4 shadow-2xs">
          <div className="w-10 h-10 mx-auto rounded-md bg-[#e0f2fe] dark:bg-cyan-950 border border-[#7dd3fc] dark:border-cyan-800 flex items-center justify-center text-[#0891b2] dark:text-cyan-400">
            <ListMusic size={20} />
          </div>
          <div>
            <h2 className="text-[16px] font-bold text-[#141b26] dark:text-slate-100">
              Dexicon Engine DJ Library Manager
            </h2>
            <p className="text-[13px] text-[#4b586e] dark:text-slate-400 mt-1">
              Connect your synced Engine DJ database (<span className="font-mono-num">m.db</span>) to edit track tags, star ratings, playlists, run batch Dexicon cleanup recipes, deduplicate tracks, and import/export Rekordbox XML.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={onOpenFindLibrary}
              className="px-4 py-2 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white text-[13px] font-semibold cursor-pointer whitespace-nowrap"
            >
              Auto-locate library...
            </button>
            <button
              type="button"
              onClick={onBrowseDb}
              className="px-4 py-2 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[13px] font-medium cursor-pointer whitespace-nowrap"
            >
              Browse m.db...
            </button>
          </div>
        </div>
      </div>
    );
  }

  const activePlaylist = playlists.find((p) => p.id === currentList) || null;
  const sortIndicator = (col: SortColumn) =>
    sortCol === col ? (sortAsc ? ' ▲' : ' ▼') : '';

  const singleSelected = selectedTrackList.length === 1 ? selectedTrackList[0] : null;
  const singleCueCount = singleSelected ? existingCueCount(lib.performanceData(singleSelected.id)) : 0;
  const singleCues = singleSelected
    ? decodeQuickCues(lib.performanceData(singleSelected.id)?.quickCues).cues.filter((c) => c.pos >= 0)
    : [];

  return (
    <div className="flex-1 min-h-0 px-4 pb-2 pt-1 flex gap-2.5 overflow-hidden">
      {/* Hidden XML & JSON inputs */}
      <input
        ref={xmlImportRef}
        type="file"
        accept=".xml,text/xml"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          try {
            setLexProgress({
              label: 'Importing Rekordbox XML',
              done: 1,
              total: 3,
              detail: `Reading ${f.name}...`,
              tone: 'cyan',
            });
            await new Promise((r) => setTimeout(r, 12));
            const text = await f.text();
            setLexProgress({
              label: 'Importing Rekordbox XML',
              done: 2,
              total: 3,
              detail: 'Matching tracks, tags, cues, and playlists into Engine DJ...',
              tone: 'cyan',
            });
            await new Promise((r) => setTimeout(r, 12));
            const res = importRekordboxXmlIntoLibrary(lib, text);
            setLexProgress({
              label: 'Importing Rekordbox XML',
              done: 3,
              total: 3,
              detail: `Matched ${res.matchedTracks} track(s)`,
              tone: 'emerald',
            });
            onRefreshLibrary(currentList);
            onStatus(
              `Imported Rekordbox XML: matched ${res.matchedTracks} track(s), updated ${res.updatedMetadata} tag(s), ${res.updatedCues} cue set(s), ${res.createdPlaylists} playlist(s).`
            );
            onAlert(
              'Rekordbox XML Import',
              `Matched ${res.matchedTracks} track(s) in Engine DJ.\n• Metadata updated: ${res.updatedMetadata}\n• Hot cue sets written: ${res.updatedCues}\n• Playlists created/updated: ${res.createdPlaylists}\n\nClick Save changes to m.db when ready.`,
              'info'
            );
          } catch (err) {
            onAlert('XML Import failed', err instanceof Error ? err.message : String(err), 'error');
          } finally {
            setLexProgress(null);
          }
        }}
      />
      <input
        ref={jsonImportRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          try {
            setLexProgress({
              label: 'Importing Dexicon JSON',
              done: 1,
              total: 3,
              detail: `Reading ${f.name}...`,
              tone: 'cyan',
            });
            await new Promise((r) => setTimeout(r, 12));
            const text = await f.text();
            setLexProgress({
              label: 'Importing Dexicon JSON',
              done: 2,
              total: 3,
              detail: 'Merging metadata, hot cues, and playlists...',
              tone: 'cyan',
            });
            await new Promise((r) => setTimeout(r, 12));
            const res = importDexiconJsonIntoLibrary(lib, text);
            setLexProgress({
              label: 'Importing Dexicon JSON',
              done: 3,
              total: 3,
              detail: `Updated ${res.updatedMetadata} track(s)`,
              tone: 'emerald',
            });
            onRefreshLibrary(currentList);
            onStatus(
              `Imported Dexicon JSON: updated ${res.updatedMetadata} track(s), ${res.updatedCues} cue set(s), ${res.createdPlaylists} playlist(s).`
            );
            onAlert(
              'Dexicon JSON Restore / Merge',
              `Updated ${res.updatedMetadata} track(s) and ${res.updatedCues} cue set(s). Created ${res.createdPlaylists} playlist(s).`,
              'info'
            );
          } catch (err) {
            onAlert('JSON Import failed', err instanceof Error ? err.message : String(err), 'error');
          } finally {
            setLexProgress(null);
          }
        }}
      />

      {/* LEFT SIDEBAR: Engine DJ Playlists + Dexicon Smart Views */}
      <aside className="w-[245px] shrink-0 flex flex-col gap-2 h-full overflow-hidden">
        {/* Synced Playlists Box */}
        <div className="flex-1 min-h-0 bg-[#ffffff] dark:bg-[#111927] border border-[#d6deea] dark:border-slate-700 rounded-md flex flex-col overflow-hidden shadow-2xs">
          <div className="px-2.5 py-2 bg-[#eef2f7] dark:bg-[#0d1522] border-b border-[#d6deea] dark:border-slate-700 flex items-center justify-between gap-1 shrink-0">
            <span className="text-[11px] font-semibold tracking-wider text-[#0891b2] dark:text-cyan-400 uppercase whitespace-nowrap">
              Playlists ({playlists.length})
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                {...infoTip('New Engine DJ Playlist', 'Creates a new synced playlist in m.db. If tracks are currently selected, adds them automatically.')}
                onClick={() => {
                  setPlaylistInputVal('');
                  setPlaylistModal({ mode: 'create-pl', targetListId: null, initialValue: '' });
                }}
                className="p-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 cursor-pointer"
              >
                <Plus size={12} />
              </button>
              <button
                type="button"
                {...infoTip('New Sub-Playlist / Folder', 'Creates a child playlist or crate folder inside the currently selected Engine DJ playlist.')}
                onClick={() => {
                  setPlaylistInputVal('');
                  setPlaylistModal({
                    mode: 'create-folder',
                    targetListId: currentList,
                    initialValue: '',
                  });
                }}
                className="p-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 cursor-pointer"
              >
                <FolderPlus size={12} />
              </button>
              <button
                type="button"
                disabled={!activePlaylist}
                {...infoTip('Rename Playlist', 'Renames the active Engine DJ playlist or folder and writes the change to m.db.')}
                onClick={() => {
                  if (!activePlaylist) return;
                  setPlaylistInputVal(activePlaylist.title);
                  setPlaylistModal({
                    mode: 'rename',
                    targetListId: activePlaylist.id,
                    initialValue: activePlaylist.title,
                  });
                }}
                className="p-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                <Edit3 size={12} />
              </button>
              <button
                type="button"
                disabled={!activePlaylist}
                {...infoTip('Delete Playlist / Folder', 'Removes the selected playlist from m.db, with an option to also delete its tracks or audio files.')}
                onClick={() => {
                  if (!activePlaylist || !lib) return;
                  const stack = [activePlaylist.id];
                  const seen = new Set<number>();
                  while (stack.length) {
                    const lid = stack.pop()!;
                    if (seen.has(lid)) continue;
                    seen.add(lid);
                    for (const p of playlists) if (p.parent === lid) stack.push(p.id);
                  }
                  const trackCount = lib.playlistTrackIdsRecursive([activePlaylist.id]).length;
                  setDeletePlaylistDiskFiles(false);
                  setDeletePlaylistModal({
                    playlist: activePlaylist,
                    subCount: Math.max(0, seen.size - 1),
                    trackCount,
                  });
                }}
                className="p-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#fee2e2] dark:hover:bg-red-950 border border-[#cbd5e1] dark:border-slate-600 text-[#b91c1c] dark:text-red-400 disabled:opacity-40 cursor-pointer"
              >
                <Trash2 size={12} />
              </button>
              <button
                type="button"
                {...infoTip('Delete Folder from PC & m.db', 'Desktop helper to remove an audio folder from disk and purge all matching tracks from Engine DJ.')}
                onClick={() => void onDeleteFolder()}
                className="p-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#fee2e2] dark:hover:bg-red-950 border border-[#cbd5e1] dark:border-slate-600 text-[#b91c1c] dark:text-red-400 cursor-pointer"
              >
                <FolderMinus size={12} />
              </button>
            </div>
          </div>
          {activePlaylist && (
            <div className="px-2.5 py-1 bg-[#f8fafc] dark:bg-[#0d1522] border-b border-[#e2e8f0] dark:border-slate-700 flex items-center justify-between gap-1 shrink-0 text-[11px]">
              <span className="text-[#64748b] dark:text-slate-400 truncate">Color:</span>
              <div className="flex items-center gap-1">
                {PLAYLIST_COLOR_SWATCHES.map((sw) => {
                  const isCurrent = playlistColors[String(activePlaylist.id)] === sw.hex;
                  return (
                    <button
                      key={sw.id}
                      type="button"
                      {...infoTip(`Color: ${sw.label}`, `Applies ${sw.label} visual color tag to "${activePlaylist.title}".`)}
                      onClick={() =>
                        onSetPlaylistColor(activePlaylist.id, isCurrent ? null : sw.hex)
                      }
                      className={`w-3.5 h-3.5 rounded-full cursor-pointer border transition-transform hover:scale-110 ${
                        isCurrent ? 'border-[#141b26] dark:border-white ring-1 ring-[#0891b2]' : 'border-black/15 dark:border-white/20'
                      }`}
                      style={{ backgroundColor: sw.hex }}
                    />
                  );
                })}
                {playlistColors[String(activePlaylist.id)] && (
                  <button
                    type="button"
                    onClick={() => onSetPlaylistColor(activePlaylist.id, null)}
                    className="ml-0.5 text-[10px] text-[#64748b] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-200 cursor-pointer"
                    {...infoTip('Clear Playlist Color', 'Removes the custom color dot from this playlist.')}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          )}

          <div
            onDragOver={(e) => {
              const peek = peekRcgDrag(e);
              if (peek?.kind === 'playlist') {
                e.preventDefault();
                if (dndOver?.kind !== 'pl-root') setDndOver({ kind: 'pl-root' });
              }
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target && dndOver?.kind === 'pl-root') {
                setDndOver(null);
              }
            }}
            onDrop={(e) => {
              const peek = peekRcgDrag(e);
              if (peek?.kind === 'playlist') {
                void handleDropOnPlaylist(e, null, 'root');
              }
            }}
            className={`flex-1 overflow-y-auto py-1 transition-colors ${
              dndOver?.kind === 'pl-root' ? 'ring-2 ring-inset ring-[#0891b2]/40 bg-[#f0f9ff]/40 dark:bg-cyan-950/30' : ''
            }`}
          >
            {favoritePlaylistRows.length > 0 && (
              <div
                onDragOver={(e) => {
                  const peek = peekRcgDrag(e);
                  if (peek?.kind === 'playlist') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dndOver?.kind !== 'pl-fav') setDndOver({ kind: 'pl-fav' });
                  }
                }}
                onDragLeave={() => {
                  if (dndOver?.kind === 'pl-fav') setDndOver(null);
                }}
                onDrop={(e) => void handleDropOnPlaylist(e, null, 'fav')}
                className={`mb-1 border-b border-[#eef2f7] dark:border-slate-800 pb-1 transition-colors ${
                  dndOver?.kind === 'pl-fav' ? 'bg-[#fef3c7]/60 dark:bg-amber-950/40' : ''
                }`}
              >
                <div className="px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#b45309] dark:text-amber-400 flex items-center gap-1">
                  <Pin size={10} />
                  Favorites
                </div>
                {favoritePlaylistRows.map((fp) => {
                  const isActive =
                    !activeSmartlist && auditBucket === 'playlist' && currentList === fp.id;
                  const cHex = playlistColors[String(fp.id)];
                  return (
                    <div
                      key={`fav-${fp.id}`}
                      draggable
                      onDragStart={(e) =>
                        startRcgDrag(
                          e,
                          { kind: 'playlist', playlistId: fp.id, source: 'dexicon' },
                          fp.title
                        )
                      }
                      onDragEnd={() => {
                        endRcgDrag();
                        setDndOver(null);
                      }}
                      onDragOver={(e) => {
                        const peek = peekRcgDrag(e);
                        if (peek?.kind === 'tracks') {
                          e.preventDefault();
                          e.stopPropagation();
                        }
                      }}
                      onDrop={(e) => void handleDropOnPlaylist(e, fp.id, 'into')}
                      onClick={() => {
                        setActiveSmartlistId(null);
                        setAuditBucket('playlist');
                        onSelectPlaylist(fp.id);
                      }}
                      className={`flex items-center justify-between px-2.5 py-1 text-[12px] cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100 font-semibold'
                          : 'hover:bg-[#f1f5f9] dark:hover:bg-slate-800/70 text-[#141b26] dark:text-slate-200'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        {cHex && (
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: cHex }}
                          />
                        )}
                        <span className="truncate">{fp.title}</span>
                      </div>
                      <span className="font-mono-num text-[11px] text-[#4b586e] dark:text-slate-400 shrink-0">
                        {fp.count}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {playlists.length === 0 ? (
              <div className="p-3 text-[12px] text-[#4b586e] dark:text-slate-400">
                No synced playlists yet. Click + above to create one.
              </div>
            ) : (
              renderPlTree(null, 0)
            )}
          </div>
          {playlists.length > 0 && (
            <div className="px-2 py-1.5 bg-[#f8fafc] dark:bg-[#0d1522] border-t border-[#e2e8f0] dark:border-slate-700 flex items-center justify-between gap-1 shrink-0 text-[11.5px]">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  {...infoTip('Untick All Playlists', 'Clears all [x] playlist checkboxes.')}
                  onClick={() => onSetPlTicks(new Set())}
                  className="px-1.5 py-0.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 cursor-pointer"
                >
                  None
                </button>
                <button
                  type="button"
                  {...infoTip('Tick All Playlists', 'Checks every synced playlist [x] for batch hot-cue generation.')}
                  onClick={() => onSetPlTicks(new Set(playlists.map((p) => p.id)))}
                  className="px-1.5 py-0.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 cursor-pointer"
                >
                  All
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onCuePlaylists(Array.from(plTicks))}
                {...infoTip('Cue Ticked Playlists', 'Generates hot cues across every unique track inside all ticked playlists.')}
                className={`px-2 py-0.5 rounded border font-medium flex items-center gap-1 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap ${
                  plTicks.size > 0
                    ? 'bg-[#0891b2] hover:bg-[#0e7490] border-[#0891b2] text-white'
                    : 'bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-slate-700 border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200'
                }`}
              >
                <Sparkles size={11} />
                {plTicks.size > 0 ? `Cue ${plTicks.size} Ticked` : 'Cue Ticked'}
              </button>
            </div>
          )}
        </div>

        {/* Traktor-Style Dynamic Smartlists */}
        <div className="bg-[#ffffff] dark:bg-[#111927] border border-[#d6deea] dark:border-slate-700 rounded-md overflow-hidden shrink-0 shadow-2xs">
          <div className="px-2.5 py-1.5 bg-[#eef2f7] dark:bg-[#0d1522] border-b border-[#d6deea] dark:border-slate-700 flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wider text-[#0891b2] dark:text-cyan-400 uppercase flex items-center gap-1">
              <Zap size={11} />
              Smartlists ({smartlists.length})
            </span>
          </div>
          <div className="max-h-[118px] overflow-y-auto divide-y divide-[#eef2f7] dark:divide-slate-800 text-[12px]">
            {smartlists.map((sl) => {
              const active = activeSmartlistId === sl.id;
              const cnt = smartlistCounts.get(sl.id) ?? 0;
              return (
                <div
                  key={sl.id}
                  onClick={() => {
                    setActiveSmartlistId(sl.id);
                    setSelectedIds(new Set());
                  }}
                  {...infoTip(`Smartlist: ${sl.name}`, `Live rule filter: ${sl.query}`)}
                  className={`group px-2.5 py-1 flex items-center justify-between cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100 font-semibold'
                      : 'hover:bg-[#f1f5f9] dark:hover:bg-slate-800/70 text-[#141b26] dark:text-slate-200'
                  }`}
                >
                  <span className="truncate">{sl.name}</span>
                  <div className="flex items-center gap-1.5 shrink-0 ml-1">
                    {!sl.isDefault && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (activeSmartlistId === sl.id) setActiveSmartlistId(null);
                          onDeleteSmartlist(sl.id);
                        }}
                        {...infoTip('Delete Smartlist', 'Removes this saved custom Smartlist rule.')}
                        className="opacity-0 group-hover:opacity-100 text-[#64748b] dark:text-slate-400 hover:text-[#dc2626] dark:hover:text-red-400 cursor-pointer"
                      >
                        ✕
                      </button>
                    )}
                    <span className="font-mono-num text-[11px] text-[#4b586e] dark:text-slate-400">{cnt}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Dexicon Audit & Collection Views */}
        <div className="bg-[#ffffff] dark:bg-[#111927] border border-[#d6deea] dark:border-slate-700 rounded-md overflow-hidden shrink-0 shadow-2xs">
          <div className="px-2.5 py-1.5 bg-[#eef2f7] dark:bg-[#0d1522] border-b border-[#d6deea] dark:border-slate-700 text-[11px] font-semibold tracking-wider text-[#4b586e] dark:text-slate-400 uppercase">
            Library Views & Audit
          </div>
          <div className="divide-y divide-[#eef2f7] dark:divide-slate-800 text-[12.5px]">
            {(
              [
                ['all', `All Engine DJ Tracks`, rows.length, 'Displays every track stored in your Engine DJ collection.'],
                [
                  'missing_tags',
                  `Missing Title / Artist / Genre`,
                  rows.filter((t) => !t.title?.trim() || !t.artist?.trim() || !t.genre?.trim()).length,
                  'Finds tracks missing core title, artist, or genre metadata so you can fill them cleanly.',
                ],
                [
                  'uncued',
                  `Uncued Tracks`,
                  rows.filter((t) => existingCueCount(lib.performanceData(t.id)) === 0).length,
                  'Filters tracks that have zero Engine DJ hot cues saved yet.',
                ],
                [
                  'missing_bpm',
                  `Missing BPM`,
                  rows.filter((t) => !t.bpmAnalyzed || t.bpmAnalyzed <= 0).length,
                  'Filters tracks with no analysed BPM tempo in m.db.',
                ],
                [
                  'missing_key',
                  `Missing Key`,
                  rows.filter((t) => t.key === null || t.key === undefined).length,
                  'Filters tracks missing a musical / Camelot key.',
                ],
                ['duplicates', `Library Duplicates`, duplicateIdSet.size, 'Groups duplicate tracks matching the same title/artist or filename for safe cleanup.'],
                [
                  'unrated',
                  `Unrated Tracks`,
                  rows.filter((t) => !t.rating || t.rating <= 0).length,
                  'Shows tracks with a 0-star rating.',
                ],
              ] as [AuditBucket, string, number, string][]
            ).map(([bucketKey, label, count, tipDesc]) => {
              const active = !activeSmartlist && auditBucket === bucketKey;
              return (
                <button
                  key={bucketKey}
                  type="button"
                  {...infoTip(label, tipDesc)}
                  onClick={() => {
                    setActiveSmartlistId(null);
                    setAuditBucket(bucketKey);
                    setSelectedIds(new Set());
                  }}
                  className={`w-full px-2.5 py-1 flex items-center justify-between text-left cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100 font-semibold'
                      : 'hover:bg-[#f1f5f9] dark:hover:bg-slate-800/70 text-[#141b26] dark:text-slate-200'
                  }`}
                >
                  <span className="truncate">{label}</span>
                  <span className="font-mono-num text-[11px] text-[#4b586e] dark:text-slate-400 ml-2 shrink-0">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </aside>

      {/* CENTER: Track Management Grid + Dexicon Action Bar */}
      <section className="flex-1 min-w-0 flex flex-col gap-2 h-full overflow-hidden">
        {/* Search + Natural Language Query + Filter + Commit Bar */}
        <div className="bg-[#ffffff] dark:bg-[#111927] border border-[#d6deea] dark:border-slate-700 rounded-md px-3 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0 shadow-2xs">
          <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
            <div className="relative flex-1 min-w-[230px] max-w-[400px]">
              <Search
                size={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#64748b] dark:text-slate-400"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                {...infoTip('Smart Library Search', 'Supports plain text plus DJ tokens like BPM ranges (124-128), Camelot keys (8A), ratings (4+ stars), or "no cues".')}
                placeholder='Search or filter: "house 122-128 8A 4+ stars no cues"'
                className="w-full pl-8 pr-2.5 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 text-[12.5px] text-[#141b26] dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#0891b2]"
              />
            </div>

            <div
              {...infoTip('BPM Range Filter', 'Restricts visible tracks to those with analyzed tempo between Min and Max BPM.')}
              className="flex items-center gap-1 text-[12px] text-[#4b586e] dark:text-slate-400 shrink-0"
            >
              <span>BPM:</span>
              <input
                type="number"
                value={minBpmFilter}
                onChange={(e) => setMinBpmFilter(e.target.value)}
                placeholder="Min"
                className="w-14 px-1.5 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 text-[12px] font-mono-num text-[#141b26] dark:text-slate-100"
              />
              <span>–</span>
              <input
                type="number"
                value={maxBpmFilter}
                onChange={(e) => setMaxBpmFilter(e.target.value)}
                placeholder="Max"
                className="w-14 px-1.5 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 text-[12px] font-mono-num text-[#141b26] dark:text-slate-100"
              />
            </div>

            {(searchQuery.trim() || minBpmFilter || maxBpmFilter) && (
              <button
                type="button"
                onClick={() => {
                  const parts: string[] = [];
                  if (searchQuery.trim()) parts.push(searchQuery.trim());
                  if (minBpmFilter && maxBpmFilter) parts.push(`${minBpmFilter}-${maxBpmFilter} bpm`);
                  else if (minBpmFilter) parts.push(`>=${minBpmFilter} bpm`);
                  else if (maxBpmFilter) parts.push(`<=${maxBpmFilter} bpm`);
                  setSmartlistModalName(parts.join(' ').slice(0, 28) || 'Custom Smartlist');
                }}
                {...infoTip('Save Smartlist', 'Saves the current search query and BPM range as a dynamic Smartlist rule on the left.')}
                className="px-2 py-1 rounded bg-[#e0f2fe] dark:bg-cyan-950 hover:bg-[#bae6fd] dark:hover:bg-cyan-900 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200 text-[11.5px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Zap size={11} />
                Save Smartlist
              </button>
            )}

            <span className="text-[12px] text-[#4b586e] dark:text-slate-400 font-mono-num whitespace-nowrap">
              {activeSmartlist ? `${activeSmartlist.name}: ` : ''}
              {displayedTracks.length} track(s)
              {selectedIds.size > 0 ? ` · ${selectedIds.size} selected` : ''}
            </span>

            {parsedQuery.tokensSummary.length > 0 && (
              <span className="text-[11px] font-mono-num text-[#0891b2] dark:text-cyan-400 truncate max-w-[260px]">
                [{parsedQuery.tokensSummary.join(' · ')}]
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              {...infoTip('Add Tracks to Engine DJ', 'Selects audio files to import into your m.db library and current playlist.')}
              onClick={onImportAudioFiles}
              className="px-2.5 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[12px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus size={13} className="text-[#0891b2] dark:text-cyan-400" />
              Add tracks...
            </button>
            {lib.backups.length > 0 && (
              <button
                type="button"
                onClick={handleRestoreLatestBackup}
                {...infoTip('Undo to Previous Backup', `Reverts recent session database changes back to snapshot "${lib.backups[0].filename}".`)}
                className="px-2.5 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[12px] flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <RotateCcw size={12} />
                Undo
              </button>
            )}
            <button
              type="button"
              {...infoTip('Save Engine DJ Database', 'Writes all session edits, playlist moves, cue shifts, and tag changes straight to m.db on disk.')}
              onClick={async () => {
                setLexProgress({
                  label: 'Saving Database',
                  done: 1,
                  total: 1,
                  detail: 'Writing updated Engine DJ m.db to disk...',
                  tone: 'emerald',
                });
                await new Promise((r) => setTimeout(r, 12));
                try {
                  await onSaveToDisk(lib.backups[0]?.filename || null);
                } finally {
                  setLexProgress(null);
                }
              }}
              className={`px-3 py-1 rounded text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                lib.dirty
                  ? 'bg-[#059669] hover:bg-[#047857] text-white shadow-xs'
                  : 'bg-[#0891b2] hover:bg-[#0e7490] text-white'
              }`}
            >
              <Save size={13} />
              {lib.dirty ? 'Save changes to m.db' : 'Save m.db'}
            </button>
          </div>
        </div>

        {lexProgress && (
          <WorkspaceProgressBar
            compact
            tone={lexProgress.tone || 'cyan'}
            label={lexProgress.label}
            done={lexProgress.done}
            total={lexProgress.total}
            detail={lexProgress.detail}
          />
        )}

        {/* High-Density Dexicon Data Grid */}
        <div className="flex-1 min-h-0 bg-[#ffffff] dark:bg-[#111927] border border-[#d6deea] dark:border-slate-700 rounded-md flex flex-col overflow-hidden shadow-2xs">
          <div className="overflow-x-auto flex-1 flex flex-col min-h-0">
            <div className="min-w-[980px] flex-1 flex flex-col min-h-0">
              {/* Header */}
              <div className="grid grid-cols-[44px_34px_1.5fr_1.15fr_1fr_92px_62px_50px_92px_54px_46px_52px_95px] bg-[#eef2f7] dark:bg-[#0d1522] text-[#4b586e] dark:text-slate-400 text-[11.5px] font-semibold border-b border-[#d6deea] dark:border-slate-700 px-2 py-1.5 shrink-0 select-none">
                <button type="button" onClick={() => handleSort('id')} className="text-left cursor-pointer hover:text-[#141b26] dark:hover:text-slate-100">
                  ID{sortIndicator('id')}
                </button>
                <div className="text-center">Play</div>
                <button type="button" onClick={() => handleSort('title')} className="text-left cursor-pointer hover:text-[#141b26] dark:hover:text-slate-100">
                  Title{sortIndicator('title')}
                </button>
                <button type="button" onClick={() => handleSort('artist')} className="text-left cursor-pointer hover:text-[#141b26] dark:hover:text-slate-100">
                  Artist{sortIndicator('artist')}
                </button>
                <button type="button" onClick={() => handleSort('album')} className="text-left cursor-pointer hover:text-[#141b26] dark:hover:text-slate-100">
                  Album{sortIndicator('album')}
                </button>
                <button type="button" onClick={() => handleSort('genre')} className="text-left cursor-pointer hover:text-[#141b26] dark:hover:text-slate-100">
                  Genre{sortIndicator('genre')}
                </button>
                <button type="button" onClick={() => handleSort('bpm')} className="text-right pr-2 cursor-pointer hover:text-[#141b26] dark:hover:text-slate-100">
                  BPM{sortIndicator('bpm')}
                </button>
                <button type="button" onClick={() => handleSort('key')} className="text-center cursor-pointer hover:text-[#141b26] dark:hover:text-slate-100">
                  Key{sortIndicator('key')}
                </button>
                <button type="button" onClick={() => handleSort('rating')} className="text-center cursor-pointer hover:text-[#141b26] dark:hover:text-slate-100">
                  Rating{sortIndicator('rating')}
                </button>
                <button type="button" onClick={() => handleSort('length')} className="text-right pr-2 cursor-pointer hover:text-[#141b26] dark:hover:text-slate-100">
                  Time{sortIndicator('length')}
                </button>
                <button type="button" onClick={() => handleSort('cues')} className="text-center cursor-pointer hover:text-[#141b26] dark:hover:text-slate-100">
                  Cues{sortIndicator('cues')}
                </button>
                <button type="button" onClick={() => handleSort('year')} className="text-center cursor-pointer hover:text-[#141b26] dark:hover:text-slate-100">
                  Year{sortIndicator('year')}
                </button>
                <button type="button" onClick={() => handleSort('label')} className="text-left pl-1 cursor-pointer hover:text-[#141b26] dark:hover:text-slate-100">
                  Label{sortIndicator('label')}
                </button>
              </div>

              {/* Rows */}
              <div
                ref={tableScrollRef}
                onDragOver={(e) => {
                  if (hasExternalFiles(e) && onImportDroppedFiles) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    if (dndOver?.kind !== 'track-box') setDndOver({ kind: 'track-box' });
                  }
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget === e.target && dndOver?.kind === 'track-box') {
                    setDndOver(null);
                  }
                }}
                onDrop={(e) => {
                  setDndOver(null);
                  if (hasExternalFiles(e) && onImportDroppedFiles) {
                    e.preventDefault();
                    onImportDroppedFiles(e.dataTransfer.files);
                  }
                }}
                className={`flex-1 overflow-y-auto transition-colors ${
                  dndOver?.kind === 'track-box' ? 'bg-[#e0f2fe]/40 dark:bg-cyan-950/35 ring-2 ring-inset ring-[#0891b2]' : ''
                }`}
              >
                {displayedTracks.length === 0 ? (
                  <div className="p-6 text-[13px] text-[#4b586e] dark:text-slate-400">
                    {auditBucket === 'duplicates'
                      ? 'No duplicate tracks detected in this library.'
                      : 'No tracks match the current playlist / audit filter (drop audio files here to import).'}
                  </div>
                ) : (
                  <div
                    style={{
                      height: `${trackVirtualizer.getTotalSize()}px`,
                      width: '100%',
                      position: 'relative',
                    }}
                  >
                    {trackVirtualizer.getVirtualItems().map((vRow) => {
                      const idx = vRow.index;
                      const t = displayedTracks[idx];
                      const isSel = selectedIds.has(t.id);
                      const cueCnt = existingCueCount(lib.performanceData(t.id));
                      const bpmTxt = t.bpmAnalyzed
                        ? (Math.round(t.bpmAnalyzed * 10) / 10).toFixed(1)
                        : '';
                      const isPlaying = playingTrackId === t.id;
                      const canReorderHere =
                        !activeSmartlist &&
                        auditBucket === 'playlist' &&
                        currentList !== null &&
                        sortCol === 'order';
                      const isTrackDrop =
                        dndOver?.kind === 'track' && dndOver.id === t.id;

                      return (
                        <div
                          key={t.id}
                          draggable
                          onDragStart={(e) => {
                            const dragIds =
                              selectedIds.has(t.id) && selectedIds.size > 1
                                ? Array.from(selectedIds)
                                : [t.id];
                            startRcgDrag(
                              e,
                              {
                                kind: 'tracks',
                                trackIds: dragIds,
                                sourcePlaylistId: currentList,
                                source: 'dexicon',
                              },
                              dragIds.length > 1
                                ? `${dragIds.length} tracks`
                                : t.title || t.filename
                            );
                          }}
                          onDragEnd={() => {
                            endRcgDrag();
                            setDndOver(null);
                          }}
                          onDragOver={(e) => {
                            const peek = peekRcgDrag(e);
                            if (peek?.kind === 'tracks' && canReorderHere) {
                              e.preventDefault();
                              e.dataTransfer.dropEffect = 'move';
                              if (dndOver?.kind !== 'track' || dndOver.id !== t.id) {
                                setDndOver({ kind: 'track', id: t.id });
                              }
                            }
                          }}
                          onDragLeave={() => {
                            if (dndOver?.kind === 'track' && dndOver.id === t.id) {
                              setDndOver(null);
                            }
                          }}
                          onDrop={async (e) => {
                            setDndOver(null);
                            if (hasExternalFiles(e) && onImportDroppedFiles) {
                              e.preventDefault();
                              e.stopPropagation();
                              onImportDroppedFiles(e.dataTransfer.files);
                              return;
                            }
                            const payload = readRcgDrop(e);
                            if (!payload || payload.kind !== 'tracks' || !canReorderHere || currentList === null) {
                              return;
                            }
                            e.preventDefault();
                            e.stopPropagation();
                            const currentOrder = lib.playlistTracks(currentList);
                            const nextOrder = moveIdsInOrder(currentOrder, payload.trackIds, t.id);
                            if (!nextOrder) return;
                            const { backup } = lib.reorderPlaylistTracks(currentList, nextOrder);
                            onRefreshLibrary(currentList);
                            await onSaveToDisk(backup, { quiet: true });
                            onStatus('Reordered tracks in playlist and saved to m.db.');
                          }}
                          onClick={(e) => handleRowSelect(t.id, idx, e)}
                          onDoubleClick={() => onPlayTrack(t)}
                          style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: '100%',
                            height: `${vRow.size}px`,
                            transform: `translateY(${vRow.start}px)`,
                          }}
                          className={`grid grid-cols-[44px_34px_1.5fr_1.15fr_1fr_92px_62px_50px_92px_54px_46px_52px_95px] items-center px-2 border-b border-[#e2e8f0] dark:border-slate-800 text-[12.5px] cursor-pointer transition-colors ${
                            isTrackDrop ? 'border-t-2 border-t-[#0891b2]' : ''
                          } ${
                            isSel
                              ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100 font-medium'
                              : idx % 2 === 1
                              ? 'bg-[#f8fafc] dark:bg-slate-900/40 hover:bg-[#f1f5f9] dark:hover:bg-slate-800/70 text-[#141b26] dark:text-slate-200'
                              : 'hover:bg-[#f1f5f9] dark:hover:bg-slate-800/70 text-[#141b26] dark:text-slate-200'
                          }`}
                        >
                          <div className="font-mono-num text-[11px] text-[#64748b] dark:text-slate-500">
                            {t.id}
                          </div>
                          <div className="flex justify-center">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onPlayTrack(t);
                              }}
                              {...infoTip('Play Preview', 'Auditions this track in the bottom preview player.')}
                              className={`p-1 rounded cursor-pointer ${
                                isPlaying
                                  ? 'bg-[#059669] text-white'
                                  : 'text-[#64748b] dark:text-slate-400 hover:text-[#0891b2] dark:hover:text-cyan-400 hover:bg-[#e0f2fe] dark:hover:bg-slate-700'
                              }`}
                            >
                              <Play size={11} />
                            </button>
                          </div>
                          <div className="truncate pr-2 font-medium">
                            {t.title || t.filename || 'Untitled'}
                          </div>
                          <div className="truncate pr-2 text-[#4b586e] dark:text-slate-300">{t.artist}</div>
                          <div className="truncate pr-2 text-[#64748b] dark:text-slate-400 text-[12px]">
                            {t.album}
                          </div>
                          <div className="truncate pr-2 text-[#4b586e] dark:text-slate-300 text-[12px]">
                            {t.genre}
                          </div>
                          <div className="text-right pr-2 font-mono-num text-[12px]">
                            {bpmTxt}
                          </div>
                          <div className="text-center font-mono-num text-[12px] text-[#0891b2] dark:text-cyan-400 font-semibold">
                            {keyName(t.key)}
                          </div>
                          <div
                            className="flex items-center justify-center gap-0.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {[1, 2, 3, 4, 5].map((star) => (
                              <button
                                key={star}
                                type="button"
                                onClick={() => handleQuickStarClick(t, star)}
                                {...infoTip(`Rate ${star} Star${star > 1 ? 's' : ''}`, 'Updates star rating directly in Engine DJ m.db (click active star again to clear).')}
                                className="cursor-pointer p-0 text-[#f59e0b]"
                              >
                                <Star
                                  size={11}
                                  fill={(t.rating || 0) >= star ? '#f59e0b' : 'none'}
                                  className={
                                    (t.rating || 0) >= star
                                      ? 'text-[#f59e0b]'
                                      : 'text-[#cbd5e1] dark:text-slate-600 hover:text-[#f59e0b]'
                                  }
                                />
                              </button>
                            ))}
                          </div>
                          <div className="text-right pr-2 font-mono-num text-[11.5px] text-[#4b586e] dark:text-slate-400">
                            {fmtTime((t.length || 0) * 1000)}
                          </div>
                          <div
                            className={`text-center font-mono-num text-[12px] ${
                              cueCnt > 0 ? 'text-[#059669] dark:text-emerald-400 font-semibold' : 'text-[#94a3b8] dark:text-slate-600'
                            }`}
                          >
                            {cueCnt || '—'}
                          </div>
                          <div className="text-center font-mono-num text-[11.5px] text-[#4b586e] dark:text-slate-400">
                            {t.year || ''}
                          </div>
                          <div className="truncate pl-1 text-[11.5px] text-[#64748b] dark:text-slate-400">
                            {t.label}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Track Action Strip */}
        <div className="bg-[#ffffff] dark:bg-[#111927] border border-[#d6deea] dark:border-slate-700 rounded-md px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 shrink-0 text-[12px] shadow-2xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              {...infoTip('Select All Visible', 'Selects every track currently shown in the center library grid.')}
              onClick={() => setSelectedIds(new Set(displayedTracks.map((t) => t.id)))}
              className="px-2 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 cursor-pointer whitespace-nowrap"
            >
              Select all
            </button>
            <button
              type="button"
              {...infoTip('Clear Selection', 'Deselects all tracks in the grid.')}
              onClick={() => setSelectedIds(new Set())}
              className="px-2 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 cursor-pointer whitespace-nowrap"
            >
              Clear
            </button>

            {auditBucket === 'playlist' && currentList !== null && (
              <>
                <button
                  type="button"
                  disabled={selectedIds.size !== 1}
                  onClick={() => handleMovePlaylistTrack(-1)}
                  {...infoTip('Move Track Up', 'Moves the selected track one position higher in this Engine DJ playlist.')}
                  className="px-2 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 disabled:opacity-40 flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <ArrowUp size={12} />
                  Up
                </button>
                <button
                  type="button"
                  disabled={selectedIds.size !== 1}
                  onClick={() => handleMovePlaylistTrack(1)}
                  {...infoTip('Move Track Down', 'Moves the selected track one position lower in this Engine DJ playlist.')}
                  className="px-2 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 disabled:opacity-40 flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <ArrowDown size={12} />
                  Down
                </button>
                <button
                  type="button"
                  disabled={selectedIds.size === 0}
                  {...infoTip('Remove from Playlist', 'Removes selected track(s) from this playlist without deleting them from your collection or disk.')}
                  onClick={handleRemoveFromCurrentPlaylist}
                  className="px-2 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#fee2e2] dark:hover:bg-red-950 border border-[#cbd5e1] dark:border-slate-600 text-[#b91c1c] dark:text-red-400 disabled:opacity-40 flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <ListMinus size={12} />
                  Remove from playlist
                </button>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {playlists.length > 0 && (
              <div className="flex items-center gap-1">
                <select
                  value={copyTargetListId}
                  onChange={(e) => setCopyTargetListId(e.target.value)}
                  {...infoTip('Destination Playlist', 'Target Engine DJ playlist where selected tracks will be added.')}
                  className="bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-600 rounded px-2 py-1 text-[12px] text-[#141b26] dark:text-slate-100 max-w-[160px]"
                >
                  {playlists.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={selectedIds.size === 0 || !copyTargetListId}
                  {...infoTip('Add to Playlist', 'Appends the selected track(s) to the chosen playlist in m.db without duplicates.')}
                  onClick={handleAddSelectedToPlaylist}
                  className="px-2.5 py-1 rounded bg-[#e0f2fe] dark:bg-cyan-950 hover:bg-[#bae6fd] dark:hover:bg-cyan-900 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200 font-medium disabled:opacity-40 flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <CopyPlus size={12} />
                  Add to playlist
                </button>
              </div>
            )}

            {onCueTracks && (
              <button
                type="button"
                disabled={busy || selectedIds.size === 0}
                onClick={() => void onCueTracks(Array.from(selectedIds))}
                {...infoTip('Generate Cues for Selected', 'Runs hot-cue and beatgrid analysis directly on the currently selected tracks in Dexicon.')}
                className="px-2.5 py-1 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:bg-[#cbd5e1] dark:disabled:bg-slate-700 disabled:text-[#64748b] dark:disabled:text-slate-400 text-white font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Sparkles size={12} />
                Cue Selected ({selectedIds.size})
              </button>
            )}

            <button
              type="button"
              disabled={selectedIds.size === 0}
              onClick={() =>
                void onDeleteTracks(Array.from(selectedIds), { deleteDiskFiles: false })
              }
              {...infoTip('Remove from Engine DJ m.db', 'Removes selected tracks from your Engine DJ database while leaving audio files untouched on disk.')}
              className="px-2.5 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#fee2e2] dark:hover:bg-red-950 border border-[#fca5a5] dark:border-red-800 text-[#b91c1c] dark:text-red-400 disabled:opacity-40 flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Trash2 size={12} />
              Remove from m.db
            </button>
            <button
              type="button"
              disabled={selectedIds.size === 0}
              onClick={() =>
                void onDeleteTracks(Array.from(selectedIds), { deleteDiskFiles: true })
              }
              {...infoTip('Delete Files + m.db', 'Moves audio files on disk to Recycle Bin / Trash AND removes their entries from Engine DJ m.db.')}
              className="px-2.5 py-1 rounded bg-[#fee2e2] dark:bg-red-950/60 hover:bg-[#fecaca] dark:hover:bg-red-900/70 border border-[#fca5a5] dark:border-red-700 text-[#b91c1c] dark:text-red-300 font-medium disabled:opacity-40 flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Trash2 size={12} />
              Delete Files + m.db
            </button>
          </div>
        </div>
      </section>

      {/* RIGHT INSPECTOR: Tag Editor | Dexicon Cleanup | Collection Radar | Interop & Sync */}
      <aside className="w-[338px] shrink-0 bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 rounded-md flex flex-col h-full overflow-hidden shadow-2xs">
        <div className="grid grid-cols-4 bg-[#eef2f7] dark:bg-slate-950 border-b border-[#d6deea] dark:border-slate-800 text-[11.5px] font-semibold shrink-0">
          {(
            [
              ['tags', 'Tags', 'Edit title, artist, genre, BPM, Camelot key, star rating, beatgrid lock, and file path.'],
              ['cleanup', 'Cleanup', 'Run Dexicon tag cleanup recipes, Find & Replace, or bulk-shift hot cues and beatgrids.'],
              ['radar', 'Radar', 'Finds harmonically and tempo-compatible tracks in your library for the selected seed track.'],
              ['sync', 'XML & Sync', 'Commit m.db edits, remove duplicate library entries, or import/export Rekordbox XML, JSON, M3U8, and CSV.'],
            ] as [InspectorTab, string, string][]
          ).map(([key, label, tipDesc]) => (
            <button
              key={key}
              type="button"
              {...infoTip(`${label} Tab`, tipDesc)}
              onClick={() => setInspectorTab(key)}
              className={`py-2 px-1 text-center border-b-2 cursor-pointer transition-colors whitespace-nowrap ${
                inspectorTab === key
                  ? 'bg-[#ffffff] dark:bg-slate-900 border-[#0891b2] dark:border-cyan-400 text-[#0c4a6e] dark:text-cyan-300'
                  : 'border-transparent text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-3 text-[12.5px] space-y-3">
          {inspectorTab === 'tags' && (
            <>
              {selectedTrackList.length === 0 ? (
                <div className="py-8 text-center text-[#4b586e] dark:text-slate-400 text-[12.5px]">
                  Select one or more tracks to view and edit Engine DJ metadata directly.
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between border-b border-[#eef2f7] dark:border-slate-800 pb-2">
                    <span className="font-semibold text-[#141b26] dark:text-slate-100">
                      {selectedTrackList.length === 1
                        ? `Editing Track #${selectedTrackList[0].id}`
                        : `Batch Edit (${selectedTrackList.length} tracks)`}
                    </span>
                    <button
                      type="button"
                      {...infoTip('Beatgrid Lock', 'Prevents Fluid Beatgrid and Audit tools from altering this track’s tempo grid when lock protection is enabled.')}
                      onClick={() =>
                        setTagDraft((d) => ({
                          ...d,
                          beatGridLocked: !d.beatGridLocked,
                        }))
                      }
                      className={`px-2 py-0.5 rounded text-[11px] border flex items-center gap-1 cursor-pointer ${
                        tagDraft.beatGridLocked
                          ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-300'
                          : 'bg-[#f8fafc] dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-700 text-[#4b586e] dark:text-slate-400'
                      }`}
                    >
                      {tagDraft.beatGridLocked ? <Lock size={11} /> : <Unlock size={11} />}
                      {tagDraft.beatGridLocked ? 'Grid Locked' : 'Grid Unlocked'}
                    </button>
                  </div>

                  {/* Rating row */}
                  <div className="flex items-center justify-between">
                    <span className="text-[#4b586e] dark:text-slate-400">Rating:</span>
                    <div className="flex items-center gap-1">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <button
                          key={star}
                          type="button"
                          onClick={() =>
                            setTagDraft((d) => ({
                              ...d,
                              rating: d.rating === star ? 0 : star,
                            }))
                          }
                          className="p-0.5 cursor-pointer"
                        >
                          <Star
                            size={15}
                            fill={(tagDraft.rating || 0) >= star ? '#f59e0b' : 'none'}
                            className={
                              (tagDraft.rating || 0) >= star
                                ? 'text-[#f59e0b]'
                                : 'text-[#cbd5e1] dark:text-slate-600 hover:text-[#f59e0b]'
                            }
                          />
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2">
                    {(
                      [
                        ['title', 'Title'],
                        ['artist', 'Artist'],
                        ['album', 'Album'],
                        ['genre', 'Genre'],
                        ['label', 'Label'],
                        ['remixer', 'Remixer'],
                        ['composer', 'Composer'],
                        ['comment', 'Comment'],
                      ] as const
                    ).map(([field, label]) => (
                      <div key={field} className="space-y-0.5">
                        <label className="text-[11px] font-medium text-[#4b586e] dark:text-slate-400">
                          {label}
                        </label>
                        <input
                          type="text"
                          value={tagDraft[field]}
                          placeholder={
                            selectedTrackList.length > 1
                              ? '(Leave blank to keep existing)'
                              : ''
                          }
                          onChange={(e) =>
                            setTagDraft((d) => ({ ...d, [field]: e.target.value }))
                          }
                          className="w-full px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[12.5px] text-[#141b26] dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0891b2] dark:focus:border-cyan-400"
                        />
                      </div>
                    ))}

                    <div className="grid grid-cols-3 gap-2">
                      <div className="space-y-0.5">
                        <label className="text-[11px] font-medium text-[#4b586e] dark:text-slate-400">BPM</label>
                        <input
                          type="text"
                          value={tagDraft.bpm}
                          onChange={(e) =>
                            setTagDraft((d) => ({ ...d, bpm: e.target.value }))
                          }
                          className="w-full px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 font-mono-num text-[12.5px] text-[#141b26] dark:text-slate-100"
                        />
                      </div>
                      <div className="space-y-0.5">
                        <label className="text-[11px] font-medium text-[#4b586e] dark:text-slate-400">
                          Key (1A–12B)
                        </label>
                        <input
                          type="text"
                          list="camelot-key-options"
                          value={tagDraft.keyStr}
                          onChange={(e) =>
                            setTagDraft((d) => ({ ...d, keyStr: e.target.value }))
                          }
                          placeholder="e.g. 8A / Am"
                          className="w-full px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 font-mono-num text-[12.5px] text-[#141b26] dark:text-slate-100"
                        />
                        <datalist id="camelot-key-options">
                          {KEY_NAMES.map((k) => (
                            <option key={k} value={k} />
                          ))}
                        </datalist>
                      </div>
                      <div className="space-y-0.5">
                        <label className="text-[11px] font-medium text-[#4b586e] dark:text-slate-400">Year</label>
                        <input
                          type="text"
                          value={tagDraft.year}
                          onChange={(e) =>
                            setTagDraft((d) => ({ ...d, year: e.target.value }))
                          }
                          className="w-full px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 font-mono-num text-[12.5px] text-[#141b26] dark:text-slate-100"
                        />
                      </div>
                    </div>

                    {selectedTrackList.length === 1 && (
                      <div className="space-y-0.5 pt-1">
                        <label className="text-[11px] font-medium text-[#4b586e] dark:text-slate-400">
                          Audio File Path in m.db (Relink)
                        </label>
                        <input
                          type="text"
                          value={tagDraft.path}
                          onChange={(e) =>
                            setTagDraft((d) => ({ ...d, path: e.target.value }))
                          }
                          className="w-full px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 font-mono-num text-[11px] text-[#4b586e] dark:text-slate-300"
                        />
                      </div>
                    )}
                  </div>

                  {singleSelected && (
                    <>
                      <div className="p-2 rounded bg-[#f8fafc] dark:bg-slate-800/70 border border-[#e2e8f0] dark:border-slate-700 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-[#4b586e] dark:text-slate-400">
                          <span className="font-semibold text-[#141b26] dark:text-slate-100">
                            Hot Cues ({singleCueCount})
                          </span>
                          <span className="font-mono-num">
                            {fmtTime((singleSelected.length || 0) * 1000)}
                          </span>
                        </div>
                        {singleCues.length === 0 ? (
                          <div className="text-[11px] text-[#64748b] dark:text-slate-500">No hot cues saved.</div>
                        ) : (
                          <div className="grid grid-cols-2 gap-1">
                            {singleCues.slice(0, 8).map((c, idx) => (
                              <span
                                key={`${c.label}_${idx}`}
                                className="px-1.5 py-0.5 rounded bg-[#ffffff] dark:bg-slate-900 border border-[#cbd5e1] dark:border-slate-700 text-[10.5px] font-mono-num text-[#141b26] dark:text-slate-200 truncate"
                              >
                                {c.label || `Cue ${idx + 1}`}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Serato DJ Pro 4-style: Show in Playlists */}
                      <div className="p-2 rounded bg-[#f8fafc] dark:bg-slate-800/70 border border-[#e2e8f0] dark:border-slate-700 space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-semibold text-[#141b26] dark:text-slate-100">
                            Show in Playlists ({(trackPlaylistsMap.get(singleSelected.id) || []).length})
                          </span>
                          {onStageDualDeck && (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => onStageDualDeck('A', singleSelected)}
                                className="px-1.5 py-0.5 rounded bg-[#e0f2fe] dark:bg-cyan-950/70 hover:bg-[#bae6fd] dark:hover:bg-cyan-900 text-[#0c4a6e] dark:text-cyan-300 font-mono-num text-[10px] font-semibold cursor-pointer"
                                {...infoTip('Load Deck A', 'Stages this track onto Dual Deck A for live blend audition.')}
                              >
                                Deck A
                              </button>
                              <button
                                type="button"
                                onClick={() => onStageDualDeck('B', singleSelected)}
                                className="px-1.5 py-0.5 rounded bg-[#d1fae5] dark:bg-emerald-950/70 hover:bg-[#a7f3d0] dark:hover:bg-emerald-900 text-[#065f46] dark:text-emerald-300 font-mono-num text-[10px] font-semibold cursor-pointer"
                                {...infoTip('Load Deck B', 'Stages this track onto Dual Deck B for live blend audition.')}
                              >
                                Deck B
                              </button>
                            </div>
                          )}
                        </div>
                        {(trackPlaylistsMap.get(singleSelected.id) || []).length === 0 ? (
                          <div className="text-[11px] text-[#64748b] dark:text-slate-500">
                            Not in any Engine DJ playlist yet.
                          </div>
                        ) : (
                          <div className="flex flex-col gap-1 max-h-24 overflow-y-auto">
                            {(trackPlaylistsMap.get(singleSelected.id) || []).map((pl) => (
                              <button
                                key={pl.id}
                                type="button"
                                onClick={() => {
                                  setActiveSmartlistId(null);
                                  setAuditBucket('playlist');
                                  onSelectPlaylist(pl.id);
                                  setSelectedIds(new Set([singleSelected.id]));
                                }}
                                className="text-left px-2 py-0.5 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 border border-[#cbd5e1] dark:border-slate-700 text-[11.5px] text-[#141b26] dark:text-slate-200 flex items-center justify-between gap-2 cursor-pointer"
                              >
                                <span className="truncate">{pl.title}</span>
                                <span className="font-mono-num text-[10.5px] text-[#64748b] dark:text-slate-400 shrink-0">
                                  Jump →
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      {...infoTip('Apply Tags (Session)', 'Updates metadata in the current session so you can keep editing before writing m.db to disk.')}
                      onClick={() => void handleSaveTagInspector(false)}
                      className="py-1.5 px-2.5 rounded bg-[#e0f2fe] dark:bg-cyan-950/70 hover:bg-[#bae6fd] dark:hover:bg-cyan-900 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-300 font-semibold flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Check size={13} />
                      Apply tags
                    </button>
                    <button
                      type="button"
                      {...infoTip('Apply & Save to Engine DJ DB', 'Applies edited metadata and writes the updated Engine DJ m.db straight to disk.')}
                      onClick={() => void handleSaveTagInspector(true)}
                      className="py-1.5 px-2.5 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white font-semibold flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Save size={13} />
                      Apply & Save DB
                    </button>
                  </div>
                </>
              )}
            </>
          )}

          {inspectorTab === 'cleanup' && (
            <>
              <div className="text-[11.5px] text-[#4b586e] dark:text-slate-400 bg-[#f8fafc] dark:bg-slate-800/70 border border-[#e2e8f0] dark:border-slate-700 rounded px-2.5 py-1.5">
                Scope:{' '}
                <strong className="text-[#141b26] dark:text-slate-100">
                  {selectedTrackList.length > 0
                    ? `${selectedTrackList.length} selected track(s)`
                    : `${displayedTracks.length} visible track(s)`}
                </strong>
              </div>

              {/* Dexicon Cleanup Recipes */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0891b2] dark:text-cyan-400">
                  Dexicon Recipes
                </div>
                <div className="space-y-1">
                  {DEXICON_RECIPES.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      {...infoTip(r.label, r.description, 'Opens a preview diff before writing to m.db.')}
                      onClick={() => handlePreviewRecipe(r.id)}
                      className={`w-full text-left px-2.5 py-1.5 rounded border text-[12px] cursor-pointer transition-colors ${
                        selectedRecipe === r.id
                          ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200'
                          : 'bg-[#ffffff] dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700 border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-100'
                      }`}
                    >
                      <div className="font-medium flex items-center gap-1.5">
                        <Wand2 size={12} className="text-[#0891b2] dark:text-cyan-400 shrink-0" />
                        <span>{r.label}</span>
                      </div>
                      <div className="text-[11px] text-[#4b586e] dark:text-slate-400 mt-0.5">{r.description}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Find & Replace */}
              <div className="border-t border-[#e2e8f0] dark:border-slate-800 pt-2.5 space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0891b2] dark:text-cyan-400">
                  Find & Replace in Tags
                </div>
                <select
                  value={findField}
                  onChange={(e) => setFindField(e.target.value as 'all' | EditableTagField)}
                  {...infoTip('Target Tag Field', 'Choose whether Find & Replace scans a single metadata column or all editable text tags.')}
                  className="w-full px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[12px] text-[#141b26] dark:text-slate-100"
                >
                  <option value="all">All Text Tag Fields</option>
                  {ALL_EDITABLE_FIELDS.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label} only
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={findText}
                    onChange={(e) => setFindText(e.target.value)}
                    placeholder="Find..."
                    className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[12px] text-[#141b26] dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                  />
                  <input
                    type="text"
                    value={replaceText}
                    onChange={(e) => setReplaceText(e.target.value)}
                    placeholder="Replace with..."
                    className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[12px] text-[#141b26] dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                  />
                </div>
                <div className="flex items-center justify-between text-[11.5px] text-[#4b586e] dark:text-slate-400">
                  <label
                    {...infoTip('Case Sensitive', 'Matches exact uppercase/lowercase lettering during Find & Replace.')}
                    className="flex items-center gap-1 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={findCase}
                      onChange={(e) => setFindCase(e.target.checked)}
                      className="accent-[#0891b2]"
                    />
                    Case sensitive
                  </label>
                  <label
                    {...infoTip('Regular Expression (Regex)', 'Treats the Find pattern as a JavaScript regular expression for advanced tag parsing.')}
                    className="flex items-center gap-1 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={findRegex}
                      onChange={(e) => setFindRegex(e.target.checked)}
                      className="accent-[#0891b2]"
                    />
                    Regex
                  </label>
                  <button
                    type="button"
                    disabled={!findText}
                    {...infoTip('Preview Find & Replace', 'Builds a safe before/after change preview without modifying m.db yet.')}
                    onClick={handlePreviewFindReplace}
                    className="px-2.5 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 border border-[#cbd5e1] dark:border-slate-700 text-[#0c4a6e] dark:text-cyan-300 font-medium disabled:opacity-40 cursor-pointer"
                  >
                    Preview
                  </button>
                </div>
              </div>

              {/* Cue & Beatgrid Shift */}
              <div className="border-t border-[#e2e8f0] dark:border-slate-800 pt-2.5 space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0891b2] dark:text-cyan-400">
                  Shift Hot Cues & Beatgrid
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    step="10"
                    value={cueShiftMs}
                    onChange={(e) => setCueShiftMs(e.target.value)}
                    {...infoTip('Cue & Beatgrid Offset (ms)', 'Negative moves cues and beat markers earlier; positive moves them later to fix MP3 encoder padding shifts.')}
                    className="w-24 px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 font-mono-num text-[12px] text-[#141b26] dark:text-slate-100"
                  />
                  <span className="text-[11.5px] text-[#4b586e] dark:text-slate-400">ms</span>
                  <button
                    type="button"
                    {...infoTip('Shift Hot Cues & Beatgrid', 'Offsets both hot cues and beatgrid markers on all target tracks by the entered milliseconds and saves m.db.')}
                    onClick={handleShiftCues}
                    className="flex-1 py-1 px-2.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-100 font-medium cursor-pointer whitespace-nowrap"
                  >
                    Shift Cues
                  </button>
                </div>
              </div>

              {/* Diff Preview Drawer */}
              {diffPreview && (
                <div className="border border-[#0891b2]/50 dark:border-cyan-700 bg-[#f8fafc] dark:bg-slate-800/80 rounded p-2.5 space-y-2">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="font-semibold text-[#0c4a6e] dark:text-cyan-300 truncate">
                      {diffPreview.sourceLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => setDiffPreview(null)}
                      className="text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-100 cursor-pointer"
                    >
                      ✕
                    </button>
                  </div>
                  {diffPreview.items.length === 0 ? (
                    <div className="text-[11.5px] text-[#4b586e] dark:text-slate-400">
                      No matching changes needed across scope tracks.
                    </div>
                  ) : (
                    <>
                      <div className="max-h-36 overflow-y-auto space-y-1 text-[11px]">
                        {diffPreview.items.slice(0, 25).map((it) => (
                          <div key={it.trackId} className="bg-[#ffffff] dark:bg-slate-900 border border-[#e2e8f0] dark:border-slate-700 rounded px-2 py-1">
                            {it.changes.map((c, idx) => (
                              <div key={idx} className="truncate">
                                <span className="font-semibold uppercase text-[#4b586e] dark:text-slate-400 mr-1">
                                  {c.field}:
                                </span>
                                <span className="line-through text-[#dc2626] dark:text-red-400 mr-1">{c.before}</span>
                                <span className="text-[#059669] dark:text-emerald-400 font-medium">→ {c.after}</span>
                              </div>
                            ))}
                          </div>
                        ))}
                        {diffPreview.items.length > 25 && (
                          <div className="text-[#4b586e] dark:text-slate-400 text-center">
                            ... and {diffPreview.items.length - 25} more track(s)
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleApplyDiffPreview()}
                        className="w-full py-1.5 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white font-semibold cursor-pointer"
                      >
                        Apply {diffPreview.items.length} change(s) to m.db
                      </button>
                    </>
                  )}
                </div>
              )}
            </>
          )}

          {inspectorTab === 'radar' && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between border-b border-[#eef2f7] dark:border-slate-800 pb-2">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0c4a6e] dark:text-cyan-300">
                  <Compass size={14} className="text-[#0891b2] dark:text-cyan-400" />
                  Collection Radar (Related Tracks)
                </div>
                {singleSelected && onStageDualDeck && (
                  <button
                    type="button"
                    onClick={() => onStageDualDeck('A', singleSelected)}
                    className="px-2 py-0.5 rounded bg-[#e0f2fe] dark:bg-cyan-950/70 hover:bg-[#bae6fd] dark:hover:bg-cyan-900 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-300 text-[11px] font-semibold cursor-pointer"
                  >
                    Lock Deck A
                  </button>
                )}
              </div>

              {!singleSelected ? (
                <div className="py-8 text-center text-[#4b586e] dark:text-slate-400 text-[12.5px]">
                  Select a track in your library to scan compatible Camelot keys, tempo matches (±6.5% &amp; half/double-time), and shared genres.
                </div>
              ) : (
                <>
                  <div className="p-2 rounded bg-[#f8fafc] dark:bg-slate-800/70 border border-[#e2e8f0] dark:border-slate-700 text-[11.5px]">
                    <div className="font-semibold text-[#141b26] dark:text-slate-100 truncate">
                      Seed: {singleSelected.title || singleSelected.filename}
                    </div>
                    <div className="font-mono-num text-[#4b586e] dark:text-slate-400 mt-0.5">
                      {singleSelected.bpmAnalyzed
                        ? `${singleSelected.bpmAnalyzed.toFixed(1)} BPM`
                        : 'No BPM'}
                      {keyName(singleSelected.key) ? ` · ${keyName(singleSelected.key)}` : ''}
                      {singleSelected.genre ? ` · ${singleSelected.genre}` : ''}
                    </div>
                  </div>

                  {relatedMatches.length === 0 ? (
                    <div className="py-6 text-center text-[12px] text-[#64748b] dark:text-slate-500">
                      No close BPM/harmonic matches found within ±6.5% BPM. Analyze BPM &amp; Keys across more tracks first.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {relatedMatches.map((m) => (
                        <div
                          key={m.track.id}
                          className="p-2 rounded bg-[#ffffff] dark:bg-slate-800/80 hover:bg-[#f8fafc] dark:hover:bg-slate-800 border border-[#d6deea] dark:border-slate-700 space-y-1 transition-colors"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-semibold text-[12px] text-[#141b26] dark:text-slate-100 truncate">
                                {m.track.title || m.track.filename}
                              </div>
                              <div className="text-[11px] text-[#4b586e] dark:text-slate-400 truncate">
                                {m.track.artist || 'Unknown artist'}
                              </div>
                            </div>
                            <span
                              className={`font-mono-num text-[11px] font-bold shrink-0 ${
                                m.score >= 80
                                  ? 'text-[#059669] dark:text-emerald-400'
                                  : m.score >= 60
                                  ? 'text-[#0891b2] dark:text-cyan-400'
                                  : 'text-[#4b586e] dark:text-slate-400'
                              }`}
                            >
                              {m.score}%
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 text-[10.5px] font-mono-num text-[#4b586e] dark:text-slate-400">
                            <span>
                              {m.track.bpmAnalyzed ? m.track.bpmAnalyzed.toFixed(1) : '—'} BPM
                            </span>
                            {keyName(m.track.key) && (
                              <span className="text-[#0891b2] dark:text-cyan-400 font-semibold">
                                {keyName(m.track.key)}
                              </span>
                            )}
                            {m.keyMatchLabel && (
                              <span className="text-[#059669] dark:text-emerald-400">{m.keyMatchLabel}</span>
                            )}
                            {m.bpmDeltaPct !== null && (
                              <span>
                                ({m.bpmDeltaPct >= 0 ? '+' : ''}
                                {m.bpmDeltaPct.toFixed(1)}%{m.bpmMultiplier !== 1 ? ` ${m.bpmMultiplier}x` : ''})
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1 pt-0.5">
                            <button
                              type="button"
                              onClick={() => onPlayTrack(m.track)}
                              className="px-2 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-900 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[10.5px] text-[#141b26] dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                            >
                              <Play size={10} />
                              Play
                            </button>
                            {onStageDualDeck && (
                              <button
                                type="button"
                                onClick={() => onStageDualDeck('B', m.track)}
                                className="px-2 py-0.5 rounded bg-[#d1fae5] dark:bg-emerald-950/70 hover:bg-[#a7f3d0] dark:hover:bg-emerald-900 border border-[#6ee7b7] dark:border-emerald-700 text-[10.5px] font-semibold text-[#065f46] dark:text-emerald-300 flex items-center gap-1 cursor-pointer"
                                {...infoTip('Load into Deck B', 'Stages this compatible match onto Dual Deck B to audition the transition.')}
                              >
                                <Disc3 size={10} />
                                Deck B
                              </button>
                            )}
                            {currentList !== null && auditBucket === 'playlist' && (
                              <button
                                type="button"
                                {...infoTip('Add to Active Playlist', 'Appends this compatible track to the currently selected Engine DJ playlist and saves m.db.')}
                                onClick={async () => {
                                  const { added, backup } = lib.addTracksToPlaylist(
                                    currentList,
                                    [m.track.id],
                                    true
                                  );
                                  onRefreshLibrary(currentList);
                                  if (added) {
                                    await onSaveToDisk(backup, { quiet: true });
                                  }
                                  onStatus(
                                    added
                                      ? `Added "${m.track.title}" to active playlist and saved to m.db.`
                                      : `"${m.track.title}" is already in this playlist.`
                                  );
                                }}
                                className="ml-auto px-2 py-0.5 rounded bg-[#e0f2fe] dark:bg-cyan-950/70 hover:bg-[#bae6fd] dark:hover:bg-cyan-900 border border-[#7dd3fc] dark:border-cyan-700 text-[10.5px] font-medium text-[#0c4a6e] dark:text-cyan-300 cursor-pointer"
                              >
                                + Playlist
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {inspectorTab === 'sync' && (
            <div className="space-y-3">
              {/* Direct Engine DJ Sync */}
              <div className="p-2.5 rounded bg-[#f8fafc] dark:bg-slate-800/70 border border-[#e2e8f0] dark:border-slate-700 space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0891b2] dark:text-cyan-400">
                  Engine DJ Database Sync
                </div>
                <p className="text-[11.5px] text-[#4b586e] dark:text-slate-400">
                  Commits all edited tags, ratings, playlists, track order, and cue shifts straight to <span className="font-mono-num">m.db</span> (auto-creates a <span className="font-mono-num">.bak</span> snapshot first).
                </p>
                <button
                  type="button"
                  {...infoTip('Write / Commit Engine DJ m.db', 'Saves all pending tag edits, playlists, cue shifts, and ordering to m.db with an automatic backup.')}
                  onClick={async () => {
                    setLexProgress({
                      label: 'Saving Database',
                      done: 1,
                      total: 1,
                      detail: 'Writing Engine DJ m.db to disk...',
                      tone: 'emerald',
                    });
                    await new Promise((r) => setTimeout(r, 12));
                    try {
                      await onSaveToDisk(lib.backups[0]?.filename || null);
                    } finally {
                      setLexProgress(null);
                    }
                  }}
                  className="w-full py-1.5 px-3 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Save size={13} />
                  Write / Commit Engine DJ m.db
                </button>
                <button
                  type="button"
                  {...infoTip('Clean Library Duplicates', 'Keeps the best copy (most hot cues / highest rating) of each duplicate song and cleans extra entries from m.db.')}
                  onClick={handleDeduplicateLibrary}
                  className="w-full py-1.5 px-3 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#eef2f7] dark:hover:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-100 font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Sparkles size={13} className="text-[#0891b2] dark:text-cyan-400" />
                  Find & Clean Library Duplicates ({duplicateGroups.length})
                </button>
                <button
                  type="button"
                  {...infoTip('Delete Folder from PC & m.db', 'Picks a folder on desktop to trash its audio files and clean matching tracks from m.db.')}
                  onClick={() => void onDeleteFolder()}
                  className="w-full py-1.5 px-3 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#fee2e2] dark:hover:bg-red-950/60 border border-[#fca5a5] dark:border-red-800 text-[#b91c1c] dark:text-red-400 font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <FolderMinus size={13} />
                  Delete Folder from PC & m.db...
                </button>
              </div>

              {/* Rekordbox XML Interop */}
              <div className="p-2.5 rounded bg-[#f8fafc] dark:bg-slate-800/70 border border-[#e2e8f0] dark:border-slate-700 space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0891b2] dark:text-cyan-400">
                  Rekordbox / Dexicon XML
                </div>
                <button
                  type="button"
                  {...infoTip('Export Rekordbox XML', 'Exports tracks, BPM, keys, hot cues, and playlists into a standard Rekordbox XML file.')}
                  onClick={async () => {
                    setLexProgress({
                      label: 'Exporting XML',
                      done: 1,
                      total: 2,
                      detail: `Serializing ${rows.length} tracks to Rekordbox XML...`,
                      tone: 'cyan',
                    });
                    await new Promise((r) => setTimeout(r, 12));
                    const xml = exportRekordboxXml(lib, rows, playlists);
                    setLexProgress({
                      label: 'Exporting XML',
                      done: 2,
                      total: 2,
                      detail: 'Downloading XML...',
                      tone: 'emerald',
                    });
                    triggerTextDownload('engine-dj-rekordbox.xml', xml, 'application/xml;charset=utf-8');
                    setLexProgress(null);
                    onStatus(`Exported Rekordbox XML (${rows.length} tracks, ${playlists.length} playlists).`);
                  }}
                  className="w-full py-1.5 px-3 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-100 font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Download size={13} className="text-[#0891b2] dark:text-cyan-400" />
                  Export Rekordbox XML...
                </button>
                <button
                  type="button"
                  {...infoTip('Import Rekordbox XML', 'Imports tags, hot cues, and playlist trees from a Rekordbox XML file into your Engine DJ library.')}
                  onClick={() => xmlImportRef.current?.click()}
                  className="w-full py-1.5 px-3 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-100 font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Upload size={13} className="text-[#0891b2] dark:text-cyan-400" />
                  Import Rekordbox XML...
                </button>
              </div>

              {/* Dexicon JSON / M3U8 / CSV */}
              <div className="p-2.5 rounded bg-[#f8fafc] dark:bg-slate-800/70 border border-[#e2e8f0] dark:border-slate-700 space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#4b586e] dark:text-slate-400">
                  Dexicon Backup & Playlists
                </div>
                <button
                  type="button"
                  {...infoTip('Export Dexicon JSON Backup', 'Creates a portable JSON snapshot of your metadata, hot cues, and playlists.')}
                  onClick={async () => {
                    setLexProgress({
                      label: 'Exporting JSON',
                      done: 1,
                      total: 2,
                      detail: `Serializing ${rows.length} tracks...`,
                      tone: 'cyan',
                    });
                    await new Promise((r) => setTimeout(r, 12));
                    const json = exportDexiconJson(lib, rows, playlists);
                    triggerTextDownload('rollin-dexicon-backup.json', json, 'application/json');
                    setLexProgress(null);
                    onStatus('Exported Dexicon JSON library snapshot.');
                  }}
                  className="w-full py-1.5 px-3 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#eef2f7] dark:hover:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-100 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <FileCode2 size={13} />
                  Export Dexicon JSON Backup...
                </button>
                <button
                  type="button"
                  {...infoTip('Import Dexicon JSON Backup', 'Restores or merges metadata, cues, and playlists from a Dexicon JSON snapshot.')}
                  onClick={() => jsonImportRef.current?.click()}
                  className="w-full py-1.5 px-3 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#eef2f7] dark:hover:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-100 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Upload size={13} />
                  Import Dexicon JSON Backup...
                </button>
                <button
                  type="button"
                  {...infoTip('Export M3U8 Playlist', 'Exports selected or visible tracks into a standard .m3u8 playlist file.')}
                  onClick={() => {
                    const name = activePlaylist?.title || 'Engine DJ Selection';
                    const target = selectedTrackList.length > 0 ? selectedTrackList : displayedTracks;
                    const m3u = exportM3u8(name, target);
                    const safeName = name.replace(/[^a-z0-9_-]+/gi, '_').toLowerCase();
                    triggerTextDownload(`${safeName}.m3u8`, m3u, 'audio/x-mpegurl');
                    onStatus(`Exported ${target.length} track(s) to ${safeName}.m3u8`);
                  }}
                  className="w-full py-1.5 px-3 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#eef2f7] dark:hover:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-100 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Download size={13} />
                  Export Current View (.m3u8)
                </button>
                <button
                  type="button"
                  {...infoTip('Export CSV Spreadsheet', 'Downloads selected or visible library columns as a .csv spreadsheet.')}
                  onClick={() => {
                    const target = selectedTrackList.length > 0 ? selectedTrackList : displayedTracks;
                    const csv = exportLibraryCsv(lib, target);
                    triggerTextDownload('engine-dj-tracks.csv', csv, 'text/csv;charset=utf-8');
                    onStatus(`Exported ${target.length} track(s) to engine-dj-tracks.csv`);
                  }}
                  className="w-full py-1.5 px-3 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#eef2f7] dark:hover:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-100 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Download size={13} />
                  Export Track Table (.csv)
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Inline Playlist Name Modal */}
      {playlistModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 dark:bg-slate-950/75 backdrop-blur-[1px] p-4">
          <div className="w-full max-w-sm rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 shadow-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-800 font-semibold text-[14px] text-[#141b26] dark:text-slate-100">
              {playlistModal.mode === 'rename'
                ? 'Rename Playlist'
                : playlistModal.mode === 'create-folder'
                ? 'New Sub-Playlist / Folder'
                : 'New Engine DJ Playlist'}
            </div>
            <div className="p-4 space-y-2">
              <input
                type="text"
                autoFocus
                value={playlistInputVal}
                onChange={(e) => setPlaylistInputVal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleConfirmPlaylistModal();
                  if (e.key === 'Escape') setPlaylistModal(null);
                }}
                placeholder="Playlist name..."
                className="w-full px-3 py-1.5 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[13px] text-[#141b26] dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0891b2] dark:focus:border-cyan-400"
              />
              {playlistModal.mode !== 'rename' && selectedIds.size > 0 && (
                <div className="text-[11.5px] text-[#4b586e] dark:text-slate-400">
                  {selectedIds.size} selected track(s) will be added to this new playlist.
                </div>
              )}
            </div>
            <div className="px-4 py-2.5 bg-[#f4f6fa] dark:bg-slate-950 border-t border-[#e2e8f0] dark:border-slate-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPlaylistModal(null)}
                className="px-3 py-1 rounded text-[12.5px] bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmPlaylistModal()}
                className="px-3.5 py-1 rounded text-[12.5px] font-semibold bg-[#0891b2] hover:bg-[#0e7490] text-white cursor-pointer"
              >
                {playlistModal.mode === 'rename' ? 'Rename' : 'Create'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Playlist / Folder Delete Choice Modal */}
      {deletePlaylistModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 dark:bg-slate-950/75 backdrop-blur-[1px] p-4">
          <div className="w-full max-w-md rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 shadow-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-800 font-semibold text-[14px] text-[#141b26] dark:text-slate-100 flex items-center gap-2">
              <Trash2 size={15} className="text-[#b91c1c] dark:text-red-400" />
              Delete "{deletePlaylistModal.playlist.title}"?
            </div>
            <div className="p-4 space-y-3 text-[13px] text-[#141b26] dark:text-slate-200">
              <p className="text-[#4b586e] dark:text-slate-400">
                {deletePlaylistModal.subCount > 0
                  ? `This folder contains ${deletePlaylistModal.subCount} nested sub-playlist(s) and ${deletePlaylistModal.trackCount} track(s).`
                  : `This playlist contains ${deletePlaylistModal.trackCount} track(s).`}
              </p>
              <p className="text-[12.5px] text-[#4b586e] dark:text-slate-400">
                Choose whether to remove only the playlist/folder structure, or also remove its tracks from your Engine DJ database (<span className="font-mono-num">m.db</span>).
              </p>
              {deletePlaylistModal.trackCount > 0 && (
                <label className="flex items-start gap-2 p-2.5 rounded bg-[#fef2f2] dark:bg-red-950/50 border border-[#fecaca] dark:border-red-800 text-[12.5px] text-[#7f1d1d] dark:text-red-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={deletePlaylistDiskFiles}
                    onChange={(e) => setDeletePlaylistDiskFiles(e.target.checked)}
                    className="mt-0.5 accent-[#b91c1c]"
                  />
                  <span>
                    Also delete / move the {deletePlaylistModal.trackCount} audio file(s) on disk to Recycle Bin (when removing tracks from <span className="font-mono-num">m.db</span>)
                  </span>
                </label>
              )}
            </div>
            <div className="px-4 py-2.5 bg-[#f4f6fa] dark:bg-slate-950 border-t border-[#e2e8f0] dark:border-slate-800 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletePlaylistModal(null)}
                className="px-3 py-1.5 rounded text-[12.5px] bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const lid = deletePlaylistModal.playlist.id;
                  setDeletePlaylistModal(null);
                  void onDeletePlaylists([lid], {
                    removeTracksFromDb: false,
                    deleteDiskFiles: false,
                    skipConfirm: true,
                  });
                }}
                className="px-3 py-1.5 rounded text-[12.5px] font-medium bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer"
              >
                Playlist Only
              </button>
              {deletePlaylistModal.trackCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const lid = deletePlaylistModal.playlist.id;
                    const trashFiles = deletePlaylistDiskFiles;
                    setDeletePlaylistModal(null);
                    void onDeletePlaylists([lid], {
                      removeTracksFromDb: true,
                      deleteDiskFiles: trashFiles,
                      skipConfirm: true,
                    });
                  }}
                  className="px-3.5 py-1.5 rounded text-[12.5px] font-semibold bg-[#dc2626] hover:bg-[#b91c1c] text-white cursor-pointer"
                >
                  Delete Playlist + {deletePlaylistModal.trackCount} Track(s)
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Save Dynamic Smartlist Modal */}
      {smartlistModalName !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 dark:bg-slate-950/75 backdrop-blur-[1px] p-4">
          <div className="w-full max-w-sm rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 shadow-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-800 font-semibold text-[14px] text-[#141b26] dark:text-slate-100 flex items-center gap-1.5">
              <Zap size={14} className="text-[#0891b2] dark:text-cyan-400" />
              Save Dynamic Smartlist
            </div>
            <div className="p-4 space-y-2.5 text-[12.5px]">
              <input
                type="text"
                autoFocus
                value={smartlistModalName}
                onChange={(e) => setSmartlistModalName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setSmartlistModalName(null);
                }}
                placeholder="Smartlist name..."
                className="w-full px-3 py-1.5 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[13px] text-[#141b26] dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0891b2] dark:focus:border-cyan-400"
              />
              <div className="p-2 rounded bg-[#f8fafc] dark:bg-slate-800/80 border border-[#e2e8f0] dark:border-slate-700 font-mono-num text-[11px] text-[#4b586e] dark:text-slate-400">
                Rule:{' '}
                {[
                  searchQuery.trim(),
                  minBpmFilter && maxBpmFilter
                    ? `${minBpmFilter}-${maxBpmFilter} bpm`
                    : minBpmFilter
                    ? `>=${minBpmFilter} bpm`
                    : maxBpmFilter
                    ? `<=${maxBpmFilter} bpm`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              </div>
            </div>
            <div className="px-4 py-2.5 bg-[#f4f6fa] dark:bg-slate-950 border-t border-[#e2e8f0] dark:border-slate-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSmartlistModalName(null)}
                className="px-3 py-1 rounded text-[12.5px] bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const name = smartlistModalName.trim() || 'Custom Smartlist';
                  const minB = parseFloat(minBpmFilter);
                  const maxB = parseFloat(maxBpmFilter);
                  const queryStr = [
                    searchQuery.trim(),
                    Number.isFinite(minB) && Number.isFinite(maxB)
                      ? `${minB}-${maxB} bpm`
                      : Number.isFinite(minB)
                      ? `>=${minB} bpm`
                      : Number.isFinite(maxB)
                      ? `<=${maxB} bpm`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' ');
                  const def: SmartlistDefinition = {
                    id: `sl_${Date.now()}`,
                    name,
                    query: queryStr,
                    minBpm: Number.isFinite(minB) ? minB : null,
                    maxBpm: Number.isFinite(maxB) ? maxB : null,
                  };
                  onSaveSmartlist(def);
                  setActiveSmartlistId(def.id);
                  setSmartlistModalName(null);
                }}
                className="px-3.5 py-1 rounded text-[12.5px] font-semibold bg-[#0891b2] hover:bg-[#0e7490] text-white cursor-pointer"
              >
                Save Smartlist
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
