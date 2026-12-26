import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Activity,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Database,
  Disc3,
  Download,
  Folder,
  FolderOpen,
  GitMerge,
  HelpCircle,
  ListMusic,
  Lock,
  Moon,
  Music2,
  Pause,
  Pin,
  Play,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Unlock,
  Wand2,
  Waves,
  X,
} from 'lucide-react';
import * as autocue from './core/autocue';
import * as energy from './core/energy';
import {
  PLAYLIST_COLOR_SWATCHES,
  buildTrackPlaylistsIndex,
  findRelatedTracks,
  matchesParsedQuery,
  parseNaturalLibraryQuery,
} from './core/djDiscovery';
import {
  analyzeFluidBeatgridFromAudio,
  analyzeFluidBeatgridFromEnvelope,
  analyzeTrackSense,
  buildStructureFromCues,
  computePhraseSync,
  detectSongStructureSpans,
  FluidBeatgridInfo,
  fluidBeatToSample,
  inspectBeatgrid,
  PhraseSyncMatch,
  SongSectionSpan,
  TrackSenseProfile,
} from './core/djayPro';
import {
  endRcgDrag,
  hasExternalFiles,
  moveIdsInOrder,
  peekRcgDrag,
  readRcgDrop,
  startRcgDrag,
} from './core/dragDrop';
import { argbHex } from './core/autocue';
import {
  BeatData,
  EngineLibrary,
  LoopSlot,
  PlaylistRow,
  QuickCueSlot,
  TrackRow,
  decodeBeatData,
  decodeLoops,
  decodeOverviewWaveformData,
  decodeQuickCues,
  encodeBeatData,
  encodeLoops,
  encodeQuickCues,
} from './core/engineLib';
import {
  getCuePadNumberFromKeyEvent,
  getTransportShortcutFromKeyEvent,
  isEditableKeyboardTarget,
} from './core/keyboard';
import { useDragSweepList, useVirtualizedMarqueeSelect } from './core/useMouseBulkSelect';
import { MarqueeSelectionBox } from './components/MarqueeSelectionBox';
import {
  CheckedPlaylistMap,
  clearCheckedPlaylists,
  loadCheckedPlaylists,
  saveCheckedPlaylists,
} from './core/checkedPlaylistsStore';
import {
  MAX_MEMORY_CUES,
  MemoryCueDbSyncMode,
  MemoryCueItem,
  batchUpdateMemoryCues,
  loadMemoryCuesMap,
  makeMemoryCueId,
  mergeHotCuesIntoMemoryCues,
  mirrorTracksHotCuesToMemoryCues,
  setTrackMemoryCues,
  syncMemoryCuesToEngineDb,
} from './core/memoryCuesStore';
import { SUPPORTED_EXTS, addFilesToLibrary } from './core/libraryImport';
import {
  DirHandleWithPerm,
  FileHandleWithPerm,
  FoundDesktopLibrary,
  browseDesktopDb,
  browseDesktopFolder,
  clearSavedHandles,
  deleteBrowserTrackFiles,
  deleteDesktopDiskPaths,
  findDesktopLibraries,
  getDesktopFullScreen,
  grantAndLoadSavedLibrary,
  indexAudioHandles,
  isDesktopApp,
  loadUpdateFolderHandle,
  locateFromFileList,
  readDesktopDb,
  readDesktopTrackAudio,
  saveLocatedHandles,
  saveUpdateFolderHandle,
  scanDirectoryForEngineDbs,
  setDesktopFullScreen,
  subscribeDesktopFullScreen,
  toggleDesktopFullScreen,
  tryAutoReconnectBrowserDb,
} from './core/libraryLocator';
import {
  LoopPreviewItem,
  MODE_LABELS,
  MODES,
  PreviewPlanItem,
  buildPlan,
  camelotRelation,
  existingCueCount,
  fmtTime,
  keyName,
  trackCuePreview,
  trackEnergyRating,
} from './core/planRunner';
import {
  APP_NAME,
  APP_VERSION,
  AppSettings,
  CueTargetMode,
  DEFAULTS,
  DEFAULT_SMARTLISTS,
  DEFAULT_UPDATE_URL,
  LearnedStyleProfile,
  PlaylistCreatorSettings,
  SmartlistDefinition,
  loadSettings,
  saveSettings,
} from './core/settingsStore';
import { learnStyleFromLibrary } from './core/styleLearner';
import {
  DesktopUpdateCandidate,
  FolderUpdateCandidate,
  applyWebAppReloadUpdate,
  browseDesktopUpdateFile,
  browseDesktopUpdateFolder,
  buildUpdateFolderReadme,
  candidateFromStandaloneFile,
  checkUpdatesOnline,
  createDesktopUpdateFolder,
  downloadDesktopUpdateToFolder,
  ensureDesktopDefaultUpdateFolder,
  findDesktopUpdatesInFolder,
  isUpdatePackageFilename,
  openDesktopExternalUrl,
  openDesktopUpdateFolder,
  parseUpdateJson,
  resolveOnlineDownloadUrl,
  runDesktopUpdateInstaller,
  scanDirectoryForUpdates,
  scanFileListForUpdates,
  subscribeDesktopUpdateDownloadProgress,
  triggerOnlinePackageDownload,
} from './core/updater';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { ConfirmModal, DialogState } from './components/ConfirmModal';
import { BeatgridAdjustAction, CueCanvas } from './components/CueCanvas';
import { BeatgridWaveformAuditWorkspace } from './components/BeatgridWaveformAuditWorkspace';
import { CuePreviewDialog } from './components/CuePreviewDialog';
import {
  BlueprintMixQueue,
  DualDeckPlaybackTick,
  DualDeckPlayer,
} from './components/DualDeckPlayer';
import { InfoTooltipLayer, infoTip } from './components/InfoTooltip';
import { DexiconWorkspace } from './components/LexiconWorkspace';
import { MidiMapperModal } from './components/MidiMapperModal';
import { MixBlueprintWorkspace } from './components/MixBlueprintWorkspace';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { PlaylistCreatorWorkspace } from './components/PlaylistCreatorWorkspace';
import { MixCuePadMode } from './core/mixBlueprint';
import { AUDIO_TYPES, SettingsModal } from './components/SettingsModal';
import { WorkspaceProgressBar } from './components/WorkspaceProgressBar';
import { GENRE_CUE_PROFILE_SUMMARY } from './core/genreCueProfiles';
import {
  IncomingMidiTrigger,
  MidiActionId,
  MidiBindingMap,
  MidiConnectionHandle,
  MidiInputInfo,
  clearMidiBindings,
  connectWebMidi,
  findActionForTrigger,
  loadMidiBindings,
  saveMidiBindings,
} from './core/midiController';

interface TrackViewState {
  cueCount?: number;
  status?: string;
}

export default function App() {
  const [cfg, setCfg] = useState<AppSettings>(() => loadSettings());
  const [workspaceMode, setWorkspaceMode] = useState<
    'cue_gen' | 'dexicon' | 'playlist_creator' | 'mix_blueprint' | 'beatgrid_audit'
  >('cue_gen');
  const [visitedWorkspaces, setVisitedWorkspaces] = useState<
    Set<'cue_gen' | 'dexicon' | 'playlist_creator' | 'mix_blueprint' | 'beatgrid_audit'>
  >(() => new Set(['cue_gen']));

  useEffect(() => {
    setVisitedWorkspaces((prev) => {
      if (prev.has(workspaceMode)) return prev;
      const next = new Set(prev);
      next.add(workspaceMode);
      return next;
    });
  }, [workspaceMode]);
  const [lib, setLib] = useState<EngineLibrary | null>(null);
  const [dbPath, setDbPath] = useState<string>(() => {
    const saved = loadSettings().db_path;
    return saved && !saved.includes('(Demo Library)')
      ? saved
      : 'No synced Engine DJ library connected';
  });
  const [desktopLocations, setDesktopLocations] = useState<FoundDesktopLibrary[]>([]);
  const [rows, setRows] = useState<TrackRow[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistRow[]>([]);
  const [expandedPl, setExpandedPl] = useState<Set<number>>(() => new Set());
  const [plTicks, setPlTicks] = useState<Set<number>>(() => new Set());
  const [selectedPlNode, setSelectedPlNode] = useState<string | null>(null);
  const [currentList, setCurrentList] = useState<number | null>(null);
  const [visibleIds, setVisibleIds] = useState<Set<number>>(() => new Set());
  const [tracksHeader, setTracksHeader] = useState<string>(
    'TRACKS - pick a synced playlist on the left'
  );
  const [filterText, setFilterText] = useState<string>('');
  const [selectedTracks, setSelectedTracks] = useState<Set<number>>(() => new Set());
  const lastClickedTrackRef = useRef<number | null>(null);
  const [dndCueOver, setDndCueOver] = useState<{
    kind: 'pl-into' | 'pl-before' | 'pl-root' | 'pl-fav' | 'track' | 'track-box' | 'preview' | 'dual-btn';
    id?: number;
  } | null>(null);
  const [trackViewMap, setTrackViewMap] = useState<Map<number, TrackViewState>>(
    () => new Map()
  );

  // Audio attachments: trackId / normalized path -> Blob & object URL & optional AudioBuffer
  const audioMapRef = useRef<
    Map<number, { blob: Blob; url: string; buffer?: AudioBuffer }>
  >(new Map());
  const audioByNameRef = useRef<
    Map<string, { blob: Blob; url: string; buffer?: AudioBuffer }>
  >(new Map());
  const audioHandleByRelRef = useRef<Map<string, FileHandleWithPerm>>(new Map());
  const audioHandleByNameRef = useRef<Map<string, FileHandleWithPerm>>(new Map());

  // Controls
  const [modeKey, setModeKey] = useState<string>(cfg.mode || 'arrangement');
  const [phraseBars, setPhraseBars] = useState<number>(
    Number(cfg.phrase_bars || 8)
  );
  const [overwrite, setOverwrite] = useState<boolean>(Boolean(cfg.overwrite));
  const [flatImport, setFlatImport] = useState<boolean>(Boolean(cfg.flat_import));
  const [cueCheckedPlaylists, setCueCheckedPlaylists] = useState<CheckedPlaylistMap>({});
  const [fullScreen, setFullScreen] = useState<boolean>(() => isDesktopApp());
  const userExitedFsRef = useRef<boolean>(false);

  // Split pane width
  const [leftWidthPct, setLeftWidthPct] = useState<number>(27);
  const draggingSplitRef = useRef(false);

  // Status & Progress
  const [status, setStatus] = useState<string>(
    'Loading Engine DJ database...'
  );
  const [progressState, setProgressState] = useState<{
    active: boolean;
    label: string;
    done: number;
    total: number;
    detail: string;
  }>({ active: false, label: '', done: 0, total: 100, detail: '' });
  const cancelFlagRef = useRef<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);

  // Audio Player state
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const [playingTrackId, setPlayingTrackId] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playPosMs, setPlayPosMs] = useState<number>(0);
  const [playLenMs, setPlayLenMs] = useState<number>(0);
  const [nowPlayingText, setNowPlayingText] = useState<string>(
    'Double-click a track to preview'
  );
  const seekDraggingRef = useRef<boolean>(false);
  const [phraseSyncDeckId, setPhraseSyncDeckId] = useState<number | null>(null);
  const [showDualDeck, setShowDualDeck] = useState<boolean>(false);
  const [showCueStripWithDualDeck, setShowCueStripWithDualDeck] = useState<boolean>(false);
  const [deckATrackId, setDeckATrackId] = useState<number | null>(null);
  const [deckBTrackId, setDeckBTrackId] = useState<number | null>(null);
  const [deckASeekSec, setDeckASeekSec] = useState<number | undefined>(undefined);
  const [deckBSeekSec, setDeckBSeekSec] = useState<number | undefined>(undefined);
  const [deckSeekNonce, setDeckSeekNonce] = useState<number>(0);
  const [blueprintDualQueue, setBlueprintDualQueue] = useState<BlueprintMixQueue | null>(null);
  const [blueprintActiveTransIdx, setBlueprintActiveTransIdx] = useState<number | null>(null);
  const [dualDeckPos, setDualDeckPos] = useState<DualDeckPlaybackTick | null>(null);
  const singlePlaySeqRef = useRef<number>(0);
  const [previewEndedNonce, setPreviewEndedNonce] = useState<number>(0);
  const [showRadarDrawer, setShowRadarDrawer] = useState<boolean>(false);
  const [showMemoryCuesDrawer, setShowMemoryCuesDrawer] = useState<boolean>(false);
  const [memoryDbSyncMode, setMemoryDbSyncMode] = useState<MemoryCueDbSyncMode>('fill_empty');
  const [activeCueIdx, setActiveCueIdx] = useState<number | null>(null);
  const cueHitTimerRef = useRef<number | null>(null);

  // Dialogs & Menus
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [showMidiMapper, setShowMidiMapper] = useState<boolean>(false);
  const [midiConnected, setMidiConnected] = useState<boolean>(false);
  const [midiDevices, setMidiDevices] = useState<MidiInputInfo[]>([]);
  const [midiError, setMidiError] = useState<string | null>(null);
  const [midiBindings, setMidiBindings] = useState<MidiBindingMap>(() => loadMidiBindings());
  const [midiLearningAction, setMidiLearningAction] = useState<MidiActionId | null>(null);
  const [lastMidiTrigger, setLastMidiTrigger] = useState<IncomingMidiTrigger | null>(null);
  const midiHandleRef = useRef<MidiConnectionHandle | null>(null);
  const midiBindingsRef = useRef<MidiBindingMap>(midiBindings);
  const midiLearningRef = useRef<MidiActionId | null>(midiLearningAction);
  const [showUpdateMenu, setShowUpdateMenu] = useState<boolean>(false);
  const [plContextMenu, setPlContextMenu] = useState<{
    x: number;
    y: number;
    lid: number;
  } | null>(null);
  const [previewModal, setPreviewModal] = useState<{
    updates: Map<number, Uint8Array>;
    previews: Map<number, PreviewPlanItem>;
    skipped: number;
    resolve: (approved: Set<number> | null) => void;
  } | null>(null);
  const [libraryPickerModal, setLibraryPickerModal] = useState<{
    title: string;
    subtitle: string;
    items: { label: string; detail: string; onPick: () => Promise<void> }[];
  } | null>(null);
  const [pendingReconnect, setPendingReconnect] = useState<{
    displayPath: string;
    reconnect: () => Promise<void>;
  } | null>(null);
  const [showFolderUpdateModal, setShowFolderUpdateModal] = useState<boolean>(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState<boolean>(false);
  const [savedBrowserUpdateName, setSavedBrowserUpdateName] = useState<string>('');
  const [updateDownloadProgress, setUpdateDownloadProgress] = useState<{
    version: string;
    filename: string;
    receivedBytes: number;
    totalBytes: number;
    percent: number;
  } | null>(null);

  // Hidden file inputs for universal browser compatibility
  const dbInputRef = useRef<HTMLInputElement | null>(null);
  const locateFolderInputRef = useRef<HTMLInputElement | null>(null);
  const addFilesInputRef = useRef<HTMLInputElement | null>(null);
  const addFolderInputRef = useRef<HTMLInputElement | null>(null);
  const attachAudioInputRef = useRef<HTMLInputElement | null>(null);
  const usbUpdateInputRef = useRef<HTMLInputElement | null>(null);
  const usbUpdateFolderInputRef = useRef<HTMLInputElement | null>(null);
  const cueTableScrollRef = useRef<HTMLDivElement | null>(null);
  const [bandVersion, setBandVersion] = useState<number>(0);

  // Helper to show modal alerts/confirms
  const showAlert = useCallback(
    (
      title: string,
      message: string,
      kind: 'info' | 'warning' | 'error' = 'info',
      opts?: { actionHref?: string; actionLabel?: string }
    ) => {
      setDialog({ title, message, kind, ...opts });
    },
    []
  );

  const askConfirm = useCallback(
    (
      title: string,
      message: string,
      options?: {
        confirmLabel?: string;
        cancelLabel?: string;
        danger?: boolean;
        actionHref?: string;
        actionLabel?: string;
      }
    ): Promise<boolean> => {
      return new Promise((resolve) => {
        setDialog({
          title,
          message,
          kind: 'confirm',
          confirmLabel: options?.confirmLabel || 'Yes',
          cancelLabel: options?.cancelLabel,
          danger: options?.danger,
          actionHref: options?.actionHref,
          actionLabel: options?.actionLabel,
          onConfirm: () => resolve(true),
          onCancel: () => resolve(false),
        });
      });
    },
    []
  );

  // Resolve audio source for a TrackRow (sync lookup first, then async disk/handle fallback)
  const getAudioForTrack = useCallback((track: TrackRow) => {
    const byId = audioMapRef.current.get(track.id);
    if (byId) return byId;
    const base = (track.path || '').split(/[\\/]/).pop()?.toLowerCase() || '';
    if (base && audioByNameRef.current.has(base)) {
      return audioByNameRef.current.get(base)!;
    }
    return null;
  }, []);

  const resolveAudioForTrack = useCallback(
    async (
      track: TrackRow
    ): Promise<{ blob: Blob; url: string; buffer?: AudioBuffer } | null> => {
      const existing = getAudioForTrack(track);
      if (existing) return existing;

      // 1. Electron Desktop: read directly from Engine Library folder on disk
      if (lib?.libraryRoot && track.path && isDesktopApp()) {
        try {
          const res = await readDesktopTrackAudio(lib.libraryRoot, track.path);
          if (res && res.bytes) {
            const blob = new Blob([new Uint8Array(res.bytes)], {
              type: res.mimeType || 'audio/mpeg',
            });
            const url = URL.createObjectURL(blob);
            const item = { blob, url };
            audioMapRef.current.set(track.id, item);
            const base = (track.path || '').split(/[\\/]/).pop()?.toLowerCase() || '';
            if (base) audioByNameRef.current.set(base, item);
            return item;
          }
        } catch {
          // ignore disk audio read failures
        }
      }

      // 2. Browser File System Access: read from indexed FileSystemFileHandle
      if (track.path) {
        const cleanRel = track.path
          .replace(/\\/g, '/')
          .replace(/^(\.\.\/)+/, '')
          .replace(/^\/+/, '')
          .toLowerCase();
        const base = cleanRel.split('/').pop() || '';
        const handle =
          audioHandleByRelRef.current.get(cleanRel) ||
          (base ? audioHandleByNameRef.current.get(base) : undefined);

        if (handle) {
          try {
            const file = await handle.getFile();
            const url = URL.createObjectURL(file);
            const item = { blob: file, url };
            audioMapRef.current.set(track.id, item);
            if (base) audioByNameRef.current.set(base, item);
            return item;
          } catch {
            // permission denied or missing file
          }
        }
      }

      return null;
    },
    [getAudioForTrack, lib]
  );

  const expandAllParentPlaylists = useCallback((allPlaylists: PlaylistRow[]) => {
    const parentIds = new Set<number>();
    for (const p of allPlaylists) {
      if (p.parent !== null) parentIds.add(p.parent);
    }
    setExpandedPl((prev) => new Set([...prev, ...parentIds]));
  }, []);

  const refreshLibraryState = useCallback(
    (library: EngineLibrary, rememberPlaylistId?: number | null) => {
      const allTracks = library.tracks();
      const allPlaylists = library.playlists();
      setRows(allTracks);
      setPlaylists(allPlaylists);
      setPlTicks((prev) => {
        const valid = new Set(allPlaylists.map((p) => p.id));
        const next = new Set<number>();
        for (const id of prev) if (valid.has(id)) next.add(id);
        return next;
      });

      // Always reveal all Engine DJ playlist folders so playlists are visible immediately
      expandAllParentPlaylists(allPlaylists);

      if (rememberPlaylistId && allPlaylists.some((p) => p.id === rememberPlaylistId)) {
        const byId = new Map(allPlaylists.map((p) => [p.id, p]));
        const toExpand = new Set<number>();
        let cur = byId.get(rememberPlaylistId);
        while (cur && cur.parent !== null) {
          toExpand.add(cur.parent);
          cur = byId.get(cur.parent);
        }
        setExpandedPl((prev) => new Set([...prev, ...toExpand]));
      }

      return { allTracks, allPlaylists };
    },
    [expandAllParentPlaylists]
  );

  useEffect(() => {
    setCueCheckedPlaylists(loadCheckedPlaylists('cue_gen', lib?.dbPath));
  }, [lib]);

  const markCuePlaylistsChecked = useCallback(
    (listIds: number[], status: 'ok' | 'fixed' = 'ok', mode = 'cue_gen') => {
      if (!lib || listIds.length === 0) return;
      const now = Date.now();
      setCueCheckedPlaylists((prev) => {
        const next: CheckedPlaylistMap = { ...prev };
        for (const id of listIds) {
          const trackCount = lib.playlistTrackIdsRecursive([id]).length;
          next[String(id)] = {
            checkedAt: now,
            status,
            trackCount,
            issueCount: 0,
            mode,
          };
        }
        saveCheckedPlaylists('cue_gen', lib.dbPath, next);
        return next;
      });
    },
    [lib]
  );

  const cueCheckedCount = useMemo(
    () => playlists.filter((p) => Boolean(cueCheckedPlaylists[String(p.id)])).length,
    [playlists, cueCheckedPlaylists]
  );

  const openLibraryBytes = useCallback(
    async (
      bytes: Uint8Array,
      name: string,
      opts?: {
        fileHandle?: FileSystemFileHandle | null;
        dbDirHandle?: FileSystemDirectoryHandle | null;
        libraryDirHandle?: FileSystemDirectoryHandle | null;
        desktopDbPath?: string | null;
        libraryRoot?: string | null;
        isDemo?: boolean;
        audioByRelPath?: Map<string, FileHandleWithPerm>;
        audioByName?: Map<string, FileHandleWithPerm>;
        statusPrefix?: string;
        rememberPlaylistId?: number | null;
        hasActiveWal?: boolean;
        walSize?: number;
      }
    ) => {
      const opened = await EngineLibrary.fromBytes(
        bytes,
        name,
        opts?.fileHandle ?? null
      );
      opened.dbDirHandle = opts?.dbDirHandle ?? null;
      opened.libraryDirHandle = opts?.libraryDirHandle ?? null;
      opened.desktopDbPath = opts?.desktopDbPath ?? null;
      opened.libraryRoot = opts?.libraryRoot ?? null;
      opened.isDemo = Boolean(opts?.isDemo);

      audioMapRef.current.clear();
      audioHandleByRelRef.current = opts?.audioByRelPath || new Map();
      audioHandleByNameRef.current = opts?.audioByName || new Map();

      setLib(opened);
      setDbPath(name);
      setBlueprintDualQueue(null);
      setBlueprintActiveTransIdx(null);
      setDualDeckPos(null);
      setDeckATrackId(null);
      setDeckBTrackId(null);
      setDeckASeekSec(undefined);
      setDeckBSeekSec(undefined);
      if (!opts?.isDemo) {
        setCfg((prev) => {
          const prevRecents = Array.isArray(prev.recent_locations) ? prev.recent_locations : [];
          const recent_locations = [name, ...prevRecents.filter((p) => p && p !== name)].slice(0, 8);
          const next = { ...prev, db_path: name, recent_locations };
          saveSettings(next);
          return next;
        });
      }

      const targetPl = opts?.rememberPlaylistId ?? cfg.last_playlist;
      const { allTracks, allPlaylists } = refreshLibraryState(opened, targetPl);

      // Show Engine DJ playlists immediately on startup: remembered playlist -> first populated -> first playlist
      const fallbackPl =
        allPlaylists.find((p) => p.count > 0)?.id ??
        allPlaylists[0]?.id ??
        null;
      const effectivePl =
        targetPl && allPlaylists.some((p) => p.id === targetPl)
          ? targetPl
          : fallbackPl;

      if (effectivePl !== null) {
        const ids = opened.playlistTracks(effectivePl);
        const plName = allPlaylists.find((p) => p.id === effectivePl)?.title || '';
        setSelectedPlNode(`pl${effectivePl}`);
        setCurrentList(effectivePl);
        setVisibleIds(new Set(ids));
        setTracksHeader(`${plName}  -  ${ids.length} track(s)`);
        if (ids.length) setSelectedTracks(new Set([ids[0]]));
        else setSelectedTracks(new Set());
      } else {
        setSelectedPlNode(null);
        setCurrentList(null);
        setVisibleIds(new Set());
        setTracksHeader(
          allTracks.length > 0
            ? 'No Engine DJ playlists in this library - select another location from the dropdown'
            : 'TRACKS - pick a playlist on the left'
        );
        setSelectedTracks(new Set());
      }

      setTrackViewMap(new Map());
      setPendingReconnect(null);
      const prefix = opts?.statusPrefix ? `${opts.statusPrefix} ` : '';
      setStatus(
        `${prefix}Loaded ${allTracks.length} tracks in ${allPlaylists.length} playlist(s) from ${name}`
      );
      if (opts?.hasActiveWal) {
        const walKb = Math.max(1, Math.round((opts.walSize || 0) / 1024));
        showAlert(
          'Engine DJ Active WAL Detected (m.db-wal)',
          `Found an uncheckpointed SQLite write-ahead log (m.db-wal, ~${walKb} KB) next to:\n${name}\n\n` +
            'This usually means Engine DJ Desktop is currently open or did not finish closing.\n\n' +
            'Before saving any edits:\n' +
            '1. Close Engine DJ Desktop completely so it merges m.db-wal into m.db.\n' +
            '2. Reload this database here before editing, to prevent database corruption or lost recent changes.',
          'warning'
        );
      }
      return opened;
    },
    [cfg.last_playlist, refreshLibraryState, showAlert]
  );

  // Auto-locate Engine DJ database on startup
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const startupCfg = loadSettings();

      // Silent daily GitHub update check when enabled
      const ONE_DAY_MS = 24 * 60 * 60 * 1000;
      const startupUpdateUrl = startupCfg.update_url?.trim() || DEFAULT_UPDATE_URL;
      if (
        startupCfg.check_updates &&
        Date.now() - Number(startupCfg.last_update_check || 0) > ONE_DAY_MS
      ) {
        const checkedAt = Date.now();
        checkUpdatesOnline(startupUpdateUrl)
          .then(async (res) => {
            if (cancelled) return;
            const latest = loadSettings();
            latest.last_update_check = checkedAt;
            saveSettings(latest);
            setCfg((prev) => ({ ...prev, last_update_check: checkedAt }));
            if (res.ok && (res.newer || (!isDesktopApp() && res.webReloadAvailable))) {
              if (!isDesktopApp() && res.webReloadAvailable && !res.newer) {
                const reloadNow = await askConfirm(
                  'Web update ready',
                  `A newer build of Rollin Cue Generator is ready in your browser.\n\nReload now to apply it?`,
                  { confirmLabel: 'Reload now' }
                );
                if (reloadNow) {
                  await applyWebAppReloadUpdate();
                }
                return;
              }
              const effectiveUrl = latest.update_url?.trim() || DEFAULT_UPDATE_URL;
              const dlUrl = resolveOnlineDownloadUrl(res, effectiveUrl);
              const heading = res.sameVersionRefresh
                ? 'Updated build available'
                : 'Update available';
              const introLine = res.sameVersionRefresh
                ? `An updated v${res.version} build is available (you are running an earlier v${APP_VERSION} build).`
                : `A newer version is available: v${res.version} (you have v${APP_VERSION}).`;
              const go = await askConfirm(
                heading,
                `${introLine}${
                  res.sourceLabel ? `\nSource: ${res.sourceLabel}` : ''
                }\n\n${res.notes || ''}\n\n${
                  isDesktopApp()
                    ? `Download to your update folder (${latest.update_folder || DEFAULTS.update_folder}) now?`
                    : 'Download update package now?'
                }`,
                { confirmLabel: 'Download update' }
              );
              if (go && dlUrl) {
                if (isDesktopApp()) {
                  const verLabel = res.version || APP_VERSION;
                  setStatus(`Downloading v${verLabel} to update folder...`);
                  setUpdateDownloadProgress({
                    version: verLabel,
                    filename: '',
                    receivedBytes: 0,
                    totalBytes: 0,
                    percent: 0,
                  });
                  const unsubProgress = subscribeDesktopUpdateDownloadProgress((p) => {
                    const mbGot = (p.receivedBytes / (1024 * 1024)).toFixed(1);
                    const mbTot =
                      p.totalBytes > 0
                        ? ` / ${(p.totalBytes / (1024 * 1024)).toFixed(1)} MB`
                        : ' MB';
                    const pct = p.percent >= 0 ? ` ${p.percent}%` : '';
                    setStatus(`Downloading v${verLabel}...${pct} (${mbGot}${mbTot})`);
                    setUpdateDownloadProgress({
                      version: verLabel,
                      filename: p.filename || '',
                      receivedBytes: p.receivedBytes,
                      totalBytes: p.totalBytes,
                      percent: p.percent,
                    });
                  });
                  let saved;
                  try {
                    saved = await downloadDesktopUpdateToFolder(
                      dlUrl,
                      latest.update_folder,
                      res.sha256,
                      res.fallbackUrls
                    );
                  } finally {
                    unsubProgress();
                    setUpdateDownloadProgress(null);
                  }
                  if (saved?.ok && saved.filePath) {
                    setStatus(`Downloaded v${verLabel} to ${saved.filePath}`);
                    const runNow = await askConfirm(
                      'Update downloaded',
                      `Saved ${saved.filename || 'update'} in:\n${saved.folderPath}${
                        saved.sha256Match ? '\n\nSHA-256 verified.' : ''
                      }\n\nOpen / run it now?`,
                      { confirmLabel: 'Open update' }
                    );
                    if (runNow) {
                      const launchRes = await runDesktopUpdateInstaller(saved.filePath);
                      if (!launchRes.launched) {
                        await openDesktopUpdateFolder(saved.folderPath);
                        showAlert(
                          'Open update installer',
                          `Could not auto-launch the installer (${launchRes.error || 'Windows blocked auto-start'}).\n\nYour update folder has been opened — double-click:\n${saved.filename || saved.filePath}`,
                          'warning'
                        );
                      }
                    }
                    return;
                  }
                  if (saved?.error) {
                    setStatus('Update download failed.');
                    const openInBrowser = await askConfirm(
                      'Download update',
                      `${saved.error}\n\nWould you like to download v${verLabel} directly in your web browser instead?`,
                      { confirmLabel: 'Download in browser' }
                    );
                    if (openInBrowser) {
                      const opened = await openDesktopExternalUrl(dlUrl);
                      if (!opened) {
                        await triggerOnlinePackageDownload(dlUrl, undefined, res.fallbackUrls);
                      }
                    }
                    return;
                  }
                }
                await triggerOnlinePackageDownload(dlUrl, undefined, res.fallbackUrls);
                showAlert(
                  'Update download started',
                  `Downloading v${res.version} update package.\n\nIf your browser or embedded preview blocked the automatic download, click Direct Download below.`,
                  'info',
                  { actionHref: dlUrl, actionLabel: 'Direct Download' }
                );
              }
            }
          })
          .catch(() => {});
      }

      // 1. Desktop Electron: ensure update folder + open remembered DB or auto-scan
      if (isDesktopApp()) {
        ensureDesktopDefaultUpdateFolder()
          .then((res) => {
            if (res?.folderPath && !cancelled) {
              const latest = loadSettings();
              if (!latest.update_folder || latest.update_folder === DEFAULTS.update_folder) {
                const updated = { ...latest, update_folder: res.folderPath };
                saveSettings(updated);
                setCfg(updated);
              }
            }
          })
          .catch(() => {});

        setStatus('Auto-locating Engine DJ library...');
        if (
          startupCfg.remember_db &&
          startupCfg.db_path &&
          !startupCfg.db_path.includes('(Demo Library)')
        ) {
          try {
            const loaded = await readDesktopDb(startupCfg.db_path);
            if (loaded && !cancelled) {
              await openLibraryBytes(loaded.bytes, loaded.dbPath, {
                desktopDbPath: loaded.dbPath,
                libraryRoot: loaded.libraryRoot,
                statusPrefix: 'Auto-opened',
                rememberPlaylistId: startupCfg.last_playlist,
                hasActiveWal: loaded.hasActiveWal,
                walSize: loaded.walSize,
              });
              findDesktopLibraries()
                .then((allFound) => {
                  if (!cancelled) setDesktopLocations(allFound);
                })
                .catch(() => {});
              return;
            }
          } catch {
            // Saved path moved or removed -> fall through to auto-scan
          }
        }

        try {
          const found = await findDesktopLibraries();
          if (!cancelled) setDesktopLocations(found);
          if (found.length > 0 && !cancelled) {
            const best = found[0];
            const loaded = await readDesktopDb(best.dbPath);
            if (loaded && !cancelled) {
              await openLibraryBytes(loaded.bytes, loaded.dbPath, {
                desktopDbPath: loaded.dbPath,
                libraryRoot: loaded.libraryRoot,
                statusPrefix:
                  found.length > 1
                    ? `Auto-located (${found.length} libraries found):`
                    : 'Auto-located:',
                rememberPlaylistId: startupCfg.last_playlist,
                hasActiveWal: loaded.hasActiveWal,
                walSize: loaded.walSize,
              });
              return;
            }
          }
        } catch {
          // fall back to demo
        }

        if (!cancelled) {
          setDbPath('No synced Engine DJ library connected');
          setStatus(
            'No synced Engine DJ library found yet. Click "Find my library" to open Engine Library/Database2/m.db.'
          );
        }
        return;
      }

      // 2. Web Browser / PWA: load saved update folder name & try auto-reconnecting saved DB handle
      loadUpdateFolderHandle()
        .then((rec) => {
          if (rec && !cancelled) {
            setSavedBrowserUpdateName(rec.displayPath || rec.dirHandle?.name || '');
          }
        })
        .catch(() => {});

      if (startupCfg.remember_db) {
        const reconn = await tryAutoReconnectBrowserDb();
        if (reconn.status === 'ready' && !cancelled) {
          await openLibraryBytes(reconn.bytes, reconn.located.displayPath, {
            fileHandle: reconn.located.dbHandle,
            dbDirHandle: reconn.located.dbDirHandle,
            libraryDirHandle: reconn.located.libraryDirHandle,
            audioByRelPath: reconn.located.audioByRelPath,
            audioByName: reconn.located.audioByName,
            statusPrefix: 'Auto-reconnected:',
            rememberPlaylistId: startupCfg.last_playlist,
          });
          return;
        }
        if (reconn.status === 'needs-permission' && !cancelled) {
          setDbPath(reconn.displayPath);
          setStatus(`Synced Engine DJ library ready to reconnect: ${reconn.displayPath}`);
          setPendingReconnect({
            displayPath: reconn.displayPath,
            reconnect: async () => {
              try {
                const granted = await grantAndLoadSavedLibrary(reconn.record);
                await openLibraryBytes(granted.bytes, granted.located.displayPath, {
                  fileHandle: granted.located.dbHandle,
                  dbDirHandle: granted.located.dbDirHandle,
                  libraryDirHandle: granted.located.libraryDirHandle,
                  audioByRelPath: granted.located.audioByRelPath,
                  audioByName: granted.located.audioByName,
                  statusPrefix: 'Reconnected:',
                  rememberPlaylistId: loadSettings().last_playlist,
                });
              } catch (err) {
                showAlert(
                  APP_NAME,
                  err instanceof Error ? err.message : String(err),
                  'warning'
                );
              }
            },
          });
          return;
        }
      }

      if (!cancelled) {
        setDbPath('No synced Engine DJ library connected');
        setStatus(
          'Connect your synced Engine DJ library (click "Find my library" or pick m.db).'
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []); // run once on mount

  // Persist setting changes
  const persistConfig = useCallback(
    (patch: Partial<AppSettings>) => {
      setCfg((prev) => {
        const next = { ...prev, ...patch };
        saveSettings(next);
        return next;
      });
    },
    []
  );

  const favoritePlaylists = useMemo(
    () => (Array.isArray(cfg.favorite_playlists) ? cfg.favorite_playlists : []),
    [cfg.favorite_playlists]
  );

  const playlistColors = useMemo(
    () => (cfg.playlist_colors && typeof cfg.playlist_colors === 'object' ? cfg.playlist_colors : {}),
    [cfg.playlist_colors]
  );

  const smartlists = useMemo(
    () =>
      Array.isArray(cfg.smartlists) && cfg.smartlists.length > 0
        ? cfg.smartlists
        : DEFAULT_SMARTLISTS,
    [cfg.smartlists]
  );

  const toggleFavoritePlaylist = useCallback(
    (listId: number) => {
      const exists = favoritePlaylists.includes(listId);
      const next = exists
        ? favoritePlaylists.filter((id) => id !== listId)
        : [...favoritePlaylists, listId];
      persistConfig({ favorite_playlists: next });
      const title = playlists.find((p) => p.id === listId)?.title || 'Playlist';
      setStatus(exists ? `Unpinned "${title}" from Favorites.` : `Pinned "${title}" to Favorites.`);
    },
    [favoritePlaylists, persistConfig, playlists]
  );

  const setPlaylistColor = useCallback(
    (listId: number, hex: string | null) => {
      const next = { ...playlistColors };
      if (hex) next[String(listId)] = hex;
      else delete next[String(listId)];
      persistConfig({ playlist_colors: next });
    },
    [persistConfig, playlistColors]
  );

  const handleSaveSmartlist = useCallback(
    (def: SmartlistDefinition) => {
      const next = [...smartlists.filter((s) => s.id !== def.id), def];
      persistConfig({ smartlists: next });
      setStatus(`Saved dynamic Smartlist "${def.name}".`);
    },
    [persistConfig, smartlists]
  );

  const handleDeleteSmartlist = useCallback(
    (id: string) => {
      const next = smartlists.filter((s) => s.id !== id);
      persistConfig({ smartlists: next.length ? next : DEFAULT_SMARTLISTS });
      setStatus('Removed custom Smartlist.');
    },
    [persistConfig, smartlists]
  );

  const handleStageDualDeck = useCallback(
    (slot: 'A' | 'B', track: TrackRow) => {
      setShowDualDeck(true);
      if (slot === 'A') setDeckATrackId(track.id);
      else setDeckBTrackId(track.id);
      setStatus(`Staged "${track.title || track.filename}" on Dual Deck ${slot}.`);
    },
    []
  );

  const handleStageDualDeckTransition = useCallback(
    (deckA: TrackRow, deckB: TrackRow) => {
      if (audioElRef.current && !audioElRef.current.paused) {
        audioElRef.current.pause();
        setIsPlaying(false);
      }
      setShowDualDeck(true);
      setBlueprintDualQueue(null);
      setDeckASeekSec(undefined);
      setDeckBSeekSec(undefined);
      setDeckATrackId(deckA.id);
      setDeckBTrackId(deckB.id);
      setDeckSeekNonce((n) => n + 1);
      setStatus(
        `Staged transition "${deckA.title || deckA.filename}" (Deck A) → "${
          deckB.title || deckB.filename
        }" (Deck B) with Auto-Beatmatch.`
      );
    },
    []
  );

  const handleStageBlueprintDualDeck = useCallback((queue: BlueprintMixQueue) => {
    if (queue.steps.length < 2) return;
    if (audioElRef.current && !audioElRef.current.paused) {
      audioElRef.current.pause();
      setIsPlaying(false);
    }
    const start = Math.max(0, Math.min(queue.steps.length - 2, queue.startIndex));
    const stepA = queue.steps[start];
    const stepB = queue.steps[start + 1];
    const leadBarsSec = stepA.barSec ? stepA.barSec * 4 : 8;
    const leadInA = Math.max(0, stepA.mixOutSec - leadBarsSec);
    setShowDualDeck(true);
    setBlueprintDualQueue(queue);
    setBlueprintActiveTransIdx(start);
    setDeckATrackId(stepA.track.id);
    setDeckBTrackId(stepB.track.id);
    setDeckASeekSec(leadInA);
    setDeckBSeekSec(stepB.mixInSec);
    setDeckSeekNonce((n) => n + 1);
    setStatus(
      queue.autoPlay
        ? `Starting beatmatched Mix Blueprint #${start + 1} → #${start + 2} on Dual Decks — Deck A @ ${fmtTime(leadInA * 1000)} → Deck B @ ${fmtTime(stepB.mixInSec * 1000)}.`
        : `Staged Mix Blueprint #${start + 1} → #${start + 2} on Dual Decks (Auto-Beatmatch ON) — Deck A @ ${fmtTime(leadInA * 1000)}, Deck B @ ${fmtTime(stepB.mixInSec * 1000)}.`
    );
  }, []);

  const handleUpdatePlaylistCreatorSettings = useCallback(
    (patch: Partial<PlaylistCreatorSettings>) => {
      persistConfig({
        playlist_creator: {
          ...cfg.playlist_creator,
          ...patch,
        },
      });
    },
    [cfg.playlist_creator, persistConfig]
  );

  const handleCommitMixPlaylist = async (payload: {
    title: string;
    parentFolderId: number | null;
    overwritePlaylistId?: number | null;
    saveMode?: 'create' | 'mark_only' | 'overwrite';
    markMixOrderInDb?: boolean;
    orderedTrackIds: number[];
    updates: Map<number, Uint8Array>;
    loopUpdates?: Map<number, { loops: Uint8Array; activeOnLoadMask: number }>;
    beatUpdates: Map<number, { beatData: Uint8Array; bpm?: number }>;
    writeCuesAndBeatgrids: boolean;
    onProgress?: (done: number, total: number, detail: string) => void;
  }) => {
    if (!lib || !payload.orderedTrackIds.length) return;
    const totalStages = 4;
    const emitStage = async (done: number, detail: string) => {
      payload.onProgress?.(done, totalStages, detail);
      await new Promise((r) => setTimeout(r, 14));
    };
    try {
      const effectiveMode: 'create' | 'mark_only' | 'overwrite' =
        payload.saveMode ||
        (payload.overwritePlaylistId !== null && payload.overwritePlaylistId !== undefined
          ? 'overwrite'
          : 'create');

      await emitStage(0, 'Updating Engine DJ playlist structure...');
      let targetPlId: number | null = currentList;
      let targetTitle: string = payload.title;
      let backup: string | null = null;

      if (effectiveMode === 'overwrite' && payload.overwritePlaylistId != null) {
        targetPlId = payload.overwritePlaylistId;
        const existingPl = lib.playlists().find((p) => p.id === targetPlId);
        targetTitle = existingPl?.title || payload.title;
        const rep = lib.replacePlaylistTracks(targetPlId, payload.orderedTrackIds);
        backup = rep.backup;
      } else if (effectiveMode === 'create') {
        const created = lib.createPlaylistWithTracks(
          payload.title,
          payload.parentFolderId,
          payload.orderedTrackIds
        );
        targetPlId = created.id;
        targetTitle = created.title;
        backup = created.backup;
      } else {
        // mark_only: leave original playlist entity order 100% untouched!
        const activePl =
          currentList !== null ? lib.playlists().find((p) => p.id === currentList) : undefined;
        targetTitle = payload.title.trim() || activePl?.title || 'Mix Set';
      }

      let markedCount = 0;
      if (effectiveMode === 'mark_only' || payload.markMixOrderInDb !== false) {
        await emitStage(
          1,
          `Marking [Mix #01..#${String(payload.orderedTrackIds.length).padStart(2, '0')}] on ${payload.orderedTrackIds.length} track(s)...`
        );
        const markRes = lib.markTrackMixOrder(payload.orderedTrackIds, targetTitle);
        markedCount = markRes.marked;
        if (!backup && markRes.backup) backup = markRes.backup;
      } else {
        await emitStage(1, 'Skipping mix order DB comments (disabled)...');
      }

      let cuesWritten = 0;
      let loopsWritten = 0;
      let beatsWritten = 0;
      if (payload.writeCuesAndBeatgrids) {
        await emitStage(2, 'Writing hot cues, outro loops & beatgrids to m.db...');
        if (payload.beatUpdates.size > 0) {
          beatsWritten = lib.writeBeatGrids(payload.beatUpdates);
        }
        if (payload.updates.size > 0) {
          cuesWritten = lib.writeQuickCues(payload.updates);
        }
        if (payload.loopUpdates && payload.loopUpdates.size > 0) {
          loopsWritten = lib.writeLoops(payload.loopUpdates);
        }
      } else {
        await emitStage(2, 'Preserving existing hot cues & beatgrids...');
      }

      await emitStage(3, 'Writing Engine DJ m.db to disk...');
      const diskRes = await persistDbChanges(backup, {
        quiet: true,
        downloadFallbackOnReadonly: true,
      });

      refreshLibraryState(lib, targetPlId);
      setBandVersion((v) => v + 1);
      if (effectiveMode !== 'mark_only' && targetPlId !== null) {
        const ids = lib.playlistTracks(targetPlId);
        setVisibleIds(new Set(ids));
        setTracksHeader(`${targetTitle}  -  ${ids.length} track(s)`);
        setCurrentList(targetPlId);
      }
      await emitStage(4, 'Done');

      const cueParts: string[] = [];
      if (cuesWritten > 0) cueParts.push(`${cuesWritten} cue track(s)`);
      if (loopsWritten > 0) cueParts.push(`${loopsWritten} outro loop(s)`);
      if (beatsWritten > 0) cueParts.push(`${beatsWritten} beatgrid(s)`);
      const cueSuffix = cueParts.length > 0 ? ` + ${cueParts.join(' / ')}` : '';
      const markSuffix =
        markedCount > 0
          ? ` + marked ${markedCount} track(s) in DB ([Mix #01] Comment & playOrder)`
          : '';
      const diskNote = diskRes.saved
        ? `Written directly to Engine DJ database: ${lib.dbPath}`
        : diskRes.downloaded
        ? `Exported updated m.db file — replace your Engine Library/Database2/m.db with Engine DJ closed.`
        : diskRes.error
        ? `Disk write warning: ${diskRes.error}. Changes are in session — click "Save m.db..." to export.`
        : lib.isDemo
        ? `Saved into active Demo session (open your real Engine DJ m.db folder above to write to disk).`
        : `Changes kept in session — click "Save m.db..." to export.`;

      if (effectiveMode === 'mark_only') {
        setStatus(
          `Marked mix order (#01..#${String(payload.orderedTrackIds.length).padStart(2, '0')}) on ${markedCount} track(s) in Engine DJ DB while keeping original playlist order${cueSuffix}.`
        );
        showAlert(
          APP_NAME,
          `Marked mix order ([Mix #01] in Comments & playOrder) on ${markedCount} track(s) in Engine DJ m.db while keeping your original playlist track order untouched${cueSuffix}.\n\nBackup created: ${diskRes.backupPath || backup}\n${diskNote}`
        );
      } else {
        const actionVerb = effectiveMode === 'overwrite' ? 'Updated' : 'Created';
        const preservedNote =
          effectiveMode === 'create' ? ' (original playlist order kept intact)' : '';
        setStatus(
          `${actionVerb} playlist "${targetTitle}" (${payload.orderedTrackIds.length} tracks in mix order${preservedNote})${markSuffix}${cueSuffix}.`
        );
        showAlert(
          APP_NAME,
          `${actionVerb} Engine DJ playlist "${targetTitle}" with ${payload.orderedTrackIds.length} track(s) in mix order${preservedNote}${markSuffix}${cueSuffix}.\n\nBackup created: ${diskRes.backupPath || backup}\n${diskNote}`
        );
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setStatus(`Failed to write playlist to Engine DJ database: ${msg}`);
      showAlert('Engine DJ Database Write Error', msg, 'error');
    }
  };

  const handleWriteMixBlueprintCues = async (
    updates: Map<number, Uint8Array>,
    summary: {
      tracksUpdated: number;
      cuesPlaced: number;
      loopsPlaced?: number;
      skippedFullTracks: number;
      padMode: MixCuePadMode;
    },
    loopUpdates?: Map<number, { loops: Uint8Array; activeOnLoadMask: number }>
  ) => {
    const hasLoopUpdates = Boolean(loopUpdates && loopUpdates.size > 0);
    if (!lib || (updates.size === 0 && !hasLoopUpdates)) return;
    try {
      const bak = lib.backup('Write Mix Blueprint Mix-In/Mix-Out cues & outro loops');
      const written = updates.size > 0 ? lib.writeQuickCues(updates) : 0;
      const loopsWritten =
        hasLoopUpdates && loopUpdates ? lib.writeLoops(loopUpdates) : 0;
      const diskRes = await persistDbChanges(bak, {
        quiet: true,
        downloadFallbackOnReadonly: true,
      });
      refreshLibraryState(lib, currentList);
      setBandVersion((v) => v + 1);
      const skippedNote =
        summary.skippedFullTracks > 0
          ? `\nSkipped ${summary.skippedFullTracks} track(s) with all 8 cue pads full.`
          : '';
      const loopCount = summary.loopsPlaced ?? loopsWritten;
      const loopNote =
        loopCount > 0 ? ` + ${loopCount} saved Outro Loop(s)` : '';
      const diskNote = diskRes.saved
        ? `Written directly to Engine DJ database: ${lib.dbPath}`
        : diskRes.downloaded
          ? `Exported updated m.db file — replace your Engine Library/Database2/m.db with Engine DJ closed.`
          : diskRes.error
            ? `Disk write warning: ${diskRes.error}. Changes are in session — click "Save m.db..." to export.`
            : `Changes kept in session — click "Save m.db..." to export.`;
      setStatus(
        `Stamped ${summary.cuesPlaced} Mix-In / Mix-Out hot cues${loopNote} across ${Math.max(written, loopsWritten)} track(s).`
      );
      showAlert(
        APP_NAME,
        `Stamped ${summary.cuesPlaced} Mix-In / Mix-Out hot cues${loopNote} onto ${Math.max(written, loopsWritten)} track(s) (${
          summary.padMode === 'pads_7_8' ? 'Pads 7 & 8' : 'free pad slots, existing cues preserved'
        }).${skippedNote}\n\nBackup created: ${diskRes.backupPath || bak}\n${diskNote}`
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setStatus(`Failed to write Mix Blueprint cues: ${msg}`);
      showAlert('Engine DJ Database Write Error', msg, 'error');
    }
  };

  const handleUpdateBlueprintTrackMetadata = async (
    trackId: number,
    patch: Partial<TrackRow>
  ): Promise<{ savedToDb: boolean; message?: string }> => {
    if (!lib) return { savedToDb: false, message: 'No Engine DJ database loaded.' };
    try {
      const updates = new Map<number, Partial<TrackRow>>();
      updates.set(trackId, patch);
      const { updated, backup } = lib.updateTracksMetadata(updates);
      if (updated <= 0) {
        return { savedToDb: false, message: 'No database columns were updated.' };
      }
      const diskRes = await persistDbChanges(backup, {
        quiet: true,
        downloadFallbackOnReadonly: false,
      });
      refreshLibraryState(lib, currentList);
      setBandVersion((v) => v + 1);
      const note = diskRes.saved
        ? `Saved track edits to Engine DJ database (${lib.dbPath}).`
        : 'Updated track metadata in session (use Save m.db to export).';
      setStatus(note);
      return { savedToDb: true, message: note };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      showAlert('Engine DJ Metadata Update Error', msg, 'error');
      return { savedToDb: false, message: msg };
    }
  };

  const handleClearMixMarks = async (trackIds: number[]) => {
    if (!lib || !trackIds.length) return;
    try {
      const { cleared, backup } = lib.clearTrackMixOrderMarks(trackIds);
      if (cleared > 0) {
        await persistDbChanges(backup, {
          quiet: true,
          downloadFallbackOnReadonly: true,
        });
        refreshLibraryState(lib, currentList);
        setBandVersion((v) => v + 1);
        setStatus(`Cleared [Mix #] database markers from ${cleared} track(s).`);
      } else {
        setStatus('No [Mix #] database markers found on the selected tracks.');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      showAlert('Engine DJ Database Error', msg, 'error');
    }
  };

  // Booth Dark Mode class sync on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', cfg.theme === 'dark');
  }, [cfg.theme]);

  // Audio element setup
  useEffect(() => {
    const audio = new Audio();
    audioElRef.current = audio;

    const onTimeUpdate = () => {
      if (!seekDraggingRef.current) {
        setPlayPosMs(audio.currentTime * 1000);
      }
      if (audio.duration && !Number.isNaN(audio.duration)) {
        setPlayLenMs(audio.duration * 1000);
      }
    };
    const onEnded = () => {
      setIsPlaying(false);
      setPlayPosMs(0);
      setPreviewEndedNonce((n) => n + 1);
    };
    const onLoadedMetadata = () => {
      if (audio.duration && !Number.isNaN(audio.duration)) {
        setPlayLenMs(audio.duration * 1000);
      }
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    return () => {
      audio.pause();
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
    };
  }, []);

  // Ensure single-deck audio stops cleanly whenever Dual Decks opens, and clear telemetry on close
  useEffect(() => {
    if (showDualDeck) {
      if (audioElRef.current && !audioElRef.current.paused) {
        audioElRef.current.pause();
        setIsPlaying(false);
      }
    } else {
      setDualDeckPos(null);
    }
  }, [showDualDeck]);

  // Split pane dragging
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingSplitRef.current) return;
      const pct = (e.clientX / window.innerWidth) * 100;
      setLeftWidthPct(Math.max(16, Math.min(48, pct)));
    };
    const onUp = () => {
      draggingSplitRef.current = false;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // Close menus on outside click
  useEffect(() => {
    const closeMenus = () => {
      setShowUpdateMenu(false);
      setPlContextMenu(null);
    };
    window.addEventListener('click', closeMenus);
    return () => window.removeEventListener('click', closeMenus);
  }, []);

  // Fullscreen / Maximized Window Sync (keeps top bar in desktop & PWA)
  const toggleFullScreen = useCallback(() => {
    if (isDesktopApp()) {
      void toggleDesktopFullScreen().then((next) => {
        setFullScreen(next);
        userExitedFsRef.current = !next;
        setStatus(
          next
            ? 'Full screen (maximized with top bar) - press F11 or click Full screen to restore.'
            : 'Restored window size.'
        );
      });
      return;
    }
    if (!document.fullscreenElement) {
      document.documentElement
        .requestFullscreen?.()
        .then(() => {
          setFullScreen(true);
          userExitedFsRef.current = false;
          setStatus('Full screen - press Esc or F11 to go back.');
        })
        .catch(() => {
          setFullScreen((v) => !v);
        });
    } else {
      userExitedFsRef.current = true;
      document.exitFullscreen?.().then(() => {
        setFullScreen(false);
        setStatus('Back to the window.');
      });
    }
  }, []);

  useEffect(() => {
    if (isDesktopApp()) {
      let active = true;
      void getDesktopFullScreen().then((isFs) => {
        if (!active) return;
        if (!isFs && !userExitedFsRef.current) {
          void setDesktopFullScreen(true).then((updated) => {
            if (active) setFullScreen(updated);
          });
        } else {
          setFullScreen(isFs);
        }
      });
      const unsub = subscribeDesktopFullScreen((isFs) => {
        if (!isFs) userExitedFsRef.current = true;
        setFullScreen(isFs);
      });
      const onDesktopKey = (e: KeyboardEvent) => {
        if (e.key === 'F11') {
          e.preventDefault();
          toggleFullScreen();
        }
      };
      window.addEventListener('keydown', onDesktopKey);
      return () => {
        active = false;
        unsub();
        window.removeEventListener('keydown', onDesktopKey);
      };
    }

    // Installed PWA standalone window: expand to fill available screen while keeping top bar
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(display-mode: standalone)').matches
    ) {
      try {
        window.moveTo(0, 0);
        window.resizeTo(window.screen.availWidth, window.screen.availHeight);
      } catch {
        // Ignored if browser blocks window resize
      }
    }

    const onFsChange = () => {
      const active = Boolean(document.fullscreenElement);
      setFullScreen(active);
      if (!active) userExitedFsRef.current = true;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F11') {
        e.preventDefault();
        toggleFullScreen();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKey);
    };
  }, [toggleFullScreen]);

  // ------------------------------------------------------------- Player

  const stopPlay = useCallback(() => {
    const audio = audioElRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    setPlayingTrackId(null);
    setIsPlaying(false);
    setPlayPosMs(0);
    setPlayLenMs(0);
    setNowPlayingText('Double-click a track to preview');
  }, []);

  const playTrackAt = useCallback(
    async (track: TrackRow, seekSec?: number): Promise<boolean> => {
      const audio = audioElRef.current;
      if (!audio) return false;

      const seq = ++singlePlaySeqRef.current;

      const src = await resolveAudioForTrack(track);
      if (seq !== singlePlaySeqRef.current) return false;
      if (!src) {
        setNowPlayingText('Audio file not attached');
        setStatus(
          `Cannot preview ${track.title || 'this track'}: attach the audio file or locate your Engine Library folder.`
        );
        return false;
      }

      if (playingTrackId !== track.id || audio.src !== src.url) {
        audio.pause();
        audio.src = src.url;
        const loadErr = await new Promise<string | null>((resolve) => {
          if (audio.readyState >= 1) {
            resolve(null);
            return;
          }
          let done = false;
          const finish = (errMsg: string | null) => {
            if (done) return;
            done = true;
            window.clearTimeout(timer);
            audio.removeEventListener('loadedmetadata', onReady);
            audio.removeEventListener('error', onError);
            resolve(errMsg);
          };
          const onReady = () => finish(null);
          const onError = () => finish('Audio decode failed');
          const timer = window.setTimeout(() => finish('Audio load timed out'), 10000);
          audio.addEventListener('loadedmetadata', onReady);
          audio.addEventListener('error', onError);
        });
        if (seq !== singlePlaySeqRef.current) return false;
        if (loadErr) {
          setStatus(`Cannot preview ${track.title || track.filename}: ${loadErr}.`);
          return false;
        }
      }

      if (seekSec !== undefined) {
        const clamped =
          audio.duration && !Number.isNaN(audio.duration)
            ? Math.min(Math.max(0, audio.duration - 0.2), Math.max(0, seekSec))
            : Math.max(0, seekSec);
        audio.currentTime = clamped;
      }

      try {
        await audio.play();
        if (seq !== singlePlaySeqRef.current) {
          audio.pause();
          return false;
        }
        setPlayingTrackId(track.id);
        setIsPlaying(true);
        setNowPlayingText(
          `${track.title || track.path}${track.artist ? `  -  ${track.artist}` : ''}`
        );
        setStatus(`Previewing ${track.path.split(/[\\/]/).pop() || track.title}`);
        return true;
      } catch (e) {
        if (seq !== singlePlaySeqRef.current) return false;
        setStatus(`Cannot preview: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    },
    [playingTrackId, resolveAudioForTrack]
  );

  const togglePlay = useCallback(async () => {
    const firstId = Array.from(selectedTracks)[0];
    const activeTrack =
      (playingTrackId !== null &&
      (workspaceMode === 'dexicon' ||
        workspaceMode === 'beatgrid_audit' ||
        workspaceMode === 'mix_blueprint' ||
        !firstId ||
        firstId === playingTrackId)
        ? rows.find((r) => r.id === playingTrackId)
        : undefined) || rows.find((r) => r.id === firstId);
    if (!activeTrack) {
      setStatus('Select a track first, then press Play.');
      return;
    }
    const audio = audioElRef.current;
    if (audio && playingTrackId === activeTrack.id && audio.src) {
      if (isPlaying) {
        audio.pause();
        setIsPlaying(false);
      } else {
        await audio.play().catch(() => {});
        setIsPlaying(true);
      }
      return;
    }
    await playTrackAt(activeTrack);
  }, [isPlaying, playTrackAt, playingTrackId, rows, selectedTracks, workspaceMode]);

  // ------------------------------------------------------------- Derived lists

  const parsedCueFilter = useMemo(
    () => parseNaturalLibraryQuery(filterText),
    [filterText]
  );

  const visibleTracks = useMemo(() => {
    if (!lib) return [];
    let list: TrackRow[];
    if (currentList !== null) {
      const order = new Map<number, number>();
      lib.playlistTracks(currentList).forEach((tid, idx) => order.set(tid, idx));
      list = rows
        .filter((t) => visibleIds.has(t.id))
        .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    } else if (visibleIds.size > 0) {
      list = rows.filter((t) => visibleIds.has(t.id));
    } else {
      return [];
    }
    if (!filterText.trim()) return list;
    return list.filter((t) => matchesParsedQuery(t, parsedCueFilter, lib));
  }, [currentList, filterText, lib, parsedCueFilter, rows, visibleIds]);

  const cueTrackVirtualizer = useVirtualizer({
    count: visibleTracks.length,
    getScrollElement: () => cueTableScrollRef.current,
    estimateSize: () => 30,
    overscan: 15,
  });

  const visibleCueTrackIds = useMemo(() => visibleTracks.map((t) => t.id), [visibleTracks]);
  const cueTrackMarquee = useVirtualizedMarqueeSelect({
    containerRef: cueTableScrollRef,
    orderedIds: visibleCueTrackIds,
    rowHeight: 30,
    selectedIds: selectedTracks,
    onChange: setSelectedTracks,
  });

  const memoryCuesMap = useMemo(
    () => (lib ? loadMemoryCuesMap(lib.dbPath) : {}),
    [lib, bandVersion]
  );

  const selectedTrackCuePreview = useMemo(() => {
    const empty = {
      cues: [] as ReturnType<typeof trackCuePreview>['cues'],
      total: 0,
      bars: [] as (number | null)[],
      beat: null as BeatData | null,
      bands: null as energy.BandCurves | null,
      energyRating: null as number | null,
      sections: [] as SongSectionSpan[],
      fluidInfo: null as FluidBeatgridInfo | null,
      trackSense: null as TrackSenseProfile | null,
      phraseSyncMatch: null as PhraseSyncMatch | null,
      loops: [] as LoopPreviewItem[],
      memoryCues: [] as MemoryCueItem[],
      mainCueSec: null as number | null,
      rawCueSlots: [] as QuickCueSlot[],
      rawLoopSlots: [] as LoopSlot[],
      sampleRate: 44100,
      message: 'Select a track to see its cue points',
    };
    const tid = Array.from(selectedTracks)[0] ?? playingTrackId ?? null;
    if (!lib || tid === null) return empty;
    const track = rows.find((r) => r.id === tid) || null;
    const { cues, length: rawLength, bars } = trackCuePreview(lib, track);
    const cacheKey = track ? `track_${track.id}_${track.path}` : '';
    const pd = lib.performanceData(tid);
    const beat = pd?.beatData ? decodeBeatData(pd.beatData) : null;
    const sr = beat?.sample_rate || track?.sample_rate || 44100;
    const decodedQc = decodeQuickCues(pd?.quickCues);
    const rawCueSlots = decodedQc.cues;
    const mainCueSec = decodedQc.main >= 0 && sr > 0 ? decodedQc.main / sr : null;
    const memoryCues = memoryCuesMap[String(tid)] || [];
    const rawLoopSlots = decodeLoops(pd?.loops, pd?.activeOnLoadLoops ?? 0);
    const loops: LoopPreviewItem[] = rawLoopSlots
      .filter((lp) => lp.isStartSet && lp.isEndSet && lp.startPos >= 0 && lp.endPos > lp.startPos)
      .map((lp, i) => ({
        label: lp.label || `Loop ${i + 1}`,
        startSec: lp.startPos / sr,
        endSec: lp.endPos / sr,
        active: lp.isActiveOnLoad,
        colorHex: argbHex(lp.colour),
      }));
    const cachedBands = cacheKey ? energy.bandsForTrack(cacheKey) || null : null;
    const bands =
      cachedBands ||
      (pd?.overviewWaveFormData
        ? energy.bandsFromOverviewWaveform(
            decodeOverviewWaveformData(pd.overviewWaveFormData),
            sr,
            rawLength
          )
        : null);
    const length = rawLength > 0 ? rawLength : bands?.durationSec || 0;
    const energyRating = trackEnergyRating(bands);

    const fluidInfo = inspectBeatgrid(beat);
    const autoSections =
      cfg.tracksense_auto !== false && length > 0
        ? detectSongStructureSpans(beat, bands, length).spans
        : [];
    const sections =
      autoSections.length > 0
        ? autoSections
        : cfg.tracksense_auto !== false && cues.length > 0
        ? buildStructureFromCues(cues, length, track?.bpmAnalyzed)
        : [];
    const trackSense =
      cfg.tracksense_auto !== false ? analyzeTrackSense(track, beat, bands) : null;

    let phraseSyncMatch: PhraseSyncMatch | null = null;
    if (
      cfg.phrase_sync !== false &&
      phraseSyncDeckId !== null &&
      track &&
      phraseSyncDeckId !== track.id
    ) {
      const deckA = rows.find((r) => r.id === phraseSyncDeckId);
      if (deckA) {
        const pdA = lib.performanceData(deckA.id);
        const beatA = pdA?.beatData ? decodeBeatData(pdA.beatData) : null;
        const bandsA = energy.bandsForTrack(`track_${deckA.id}_${deckA.path}`) || null;
        phraseSyncMatch = computePhraseSync(
          deckA,
          beatA,
          bandsA,
          track,
          beat,
          bands,
          phraseBars
        );
      }
    }

    if (!cues.length) {
      const msg = existingCueCount(pd)
        ? 'Cues stored in a form this app does not read'
        : 'No cue points yet - press Generate cues';
      return {
        cues: [],
        total: length,
        bars: [],
        beat,
        bands,
        energyRating,
        sections,
        fluidInfo,
        trackSense,
        phraseSyncMatch,
        loops,
        memoryCues,
        mainCueSec,
        rawCueSlots,
        rawLoopSlots,
        sampleRate: sr,
        message: msg,
      };
    }
    return {
      cues,
      total: length,
      bars,
      beat,
      bands,
      energyRating,
      sections,
      fluidInfo,
      trackSense,
      phraseSyncMatch,
      loops,
      memoryCues,
      mainCueSec,
      rawCueSlots,
      rawLoopSlots,
      sampleRate: sr,
      message: '',
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    lib,
    rows,
    selectedTracks,
    playingTrackId,
    trackViewMap,
    bandVersion,
    memoryCuesMap,
    phraseSyncDeckId,
    phraseBars,
    cfg.tracksense_auto,
    cfg.phrase_sync,
  ]);

  const activePreviewTrackId = useMemo(
    () => Array.from(selectedTracks)[0] ?? playingTrackId ?? null,
    [selectedTracks, playingTrackId]
  );

  const selectedTrackKey = useMemo(() => {
    if (activePreviewTrackId === null) return null;
    return rows.find((r) => r.id === activePreviewTrackId)?.key ?? null;
  }, [rows, activePreviewTrackId]);

  const primarySelectedTrack = useMemo(() => {
    if (activePreviewTrackId === null) return null;
    return rows.find((r) => r.id === activePreviewTrackId) || null;
  }, [rows, activePreviewTrackId]);

  // Global keyboard numbers 1-8 cue preview listener (Single Deck mode across all workspaces)
  const triggerCuePreviewPad = useCallback(
    (padIdx: number) => {
      if (padIdx < 0 || padIdx >= selectedTrackCuePreview.cues.length) return false;
      const track = primarySelectedTrack;
      if (!track) return false;
      const [label, secs] = selectedTrackCuePreview.cues[padIdx];
      setActiveCueIdx(padIdx);
      if (cueHitTimerRef.current) window.clearTimeout(cueHitTimerRef.current);
      cueHitTimerRef.current = window.setTimeout(() => setActiveCueIdx(null), 1100);
      void playTrackAt(track, secs).then((ok) => {
        if (ok) {
          setStatus(`Cue ${padIdx + 1}: ${label} (${fmtTime(secs * 1000)})`);
        }
      });
      return true;
    },
    [playTrackAt, primarySelectedTrack, selectedTrackCuePreview.cues]
  );

  useEffect(() => {
    const onGlobalDeckKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && showShortcutsModal) {
        e.preventDefault();
        setShowShortcutsModal(false);
        return;
      }
      if (
        showDualDeck ||
        previewModal ||
        showSettings ||
        dialog ||
        libraryPickerModal ||
        pendingReconnect
      ) {
        return;
      }
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (!isEditableKeyboardTarget(e.target) && !document.querySelector('.fixed.inset-0')) {
          e.preventDefault();
          setShowShortcutsModal((v) => !v);
          return;
        }
      }
      if (showShortcutsModal) return;
      // Also skip if any inline overlay modal (e.g. PlaylistPickerModal / Smartlist modal) is open
      if (document.querySelector('.fixed.inset-0')) return;

      const padIdx = getCuePadNumberFromKeyEvent(e);
      if (padIdx !== null) {
        if (triggerCuePreviewPad(padIdx)) {
          e.preventDefault();
        }
        return;
      }

      const seekRelative = (deltaSec: number, label: string) => {
        const audio = audioElRef.current;
        const baseTrack =
          (playingTrackId !== null ? rows.find((r) => r.id === playingTrackId) : undefined) ||
          primarySelectedTrack;
        if (!baseTrack) return;
        const curSec =
          audio && playingTrackId === baseTrack.id ? audio.currentTime : playPosMs / 1000;
        const nextSec = Math.max(0, curSec + deltaSec);
        if (audio && playingTrackId === baseTrack.id && audio.src) {
          audio.currentTime = nextSec;
          setPlayPosMs(nextSec * 1000);
          setStatus(`${label}: ${fmtTime(nextSec * 1000)}`);
        } else {
          void playTrackAt(baseTrack, nextSec);
        }
      };

      const transport = getTransportShortcutFromKeyEvent(e);
      if (transport) {
        e.preventDefault();
        const bpm =
          primarySelectedTrack?.bpmAnalyzed && primarySelectedTrack.bpmAnalyzed > 40
            ? primarySelectedTrack.bpmAnalyzed
            : 128;
        const secPerBar = 240 / bpm;
        if (transport === 'prev_phrase') {
          seekRelative(-8 * secPerBar, 'Jump -8 bars');
        } else if (transport === 'next_phrase') {
          seekRelative(8 * secPerBar, 'Jump +8 bars');
        } else if (transport === 'back_4_bars') {
          seekRelative(-4 * secPerBar, 'Jump -4 bars');
        } else if (transport === 'fwd_4_bars') {
          seekRelative(4 * secPerBar, 'Jump +4 bars');
        } else if (transport === 'audition_mix') {
          if (!triggerCuePreviewPad(0) && primarySelectedTrack) {
            setDeckATrackId(primarySelectedTrack.id);
            setShowDualDeck(true);
          }
        }
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !isEditableKeyboardTarget(e.target)) {
        const tag = e.target instanceof HTMLElement ? e.target.tagName : '';
        if (e.key === ' ' && tag !== 'BUTTON' && tag !== 'A') {
          e.preventDefault();
          void togglePlay();
        } else if (e.key === 'k' || e.key === 'K') {
          e.preventDefault();
          void togglePlay();
        } else if (e.key === 'j' || e.key === 'J') {
          e.preventDefault();
          seekRelative(-10, 'Seek -10s');
        } else if (e.key === 'l' || e.key === 'L') {
          e.preventDefault();
          seekRelative(10, 'Seek +10s');
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          seekRelative(-5, 'Seek -5s');
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          seekRelative(5, 'Seek +5s');
        }
      }
    };
    window.addEventListener('keydown', onGlobalDeckKey);
    return () => window.removeEventListener('keydown', onGlobalDeckKey);
  }, [
    showDualDeck,
    previewModal,
    showSettings,
    dialog,
    libraryPickerModal,
    pendingReconnect,
    showShortcutsModal,
    triggerCuePreviewPad,
    playingTrackId,
    rows,
    primarySelectedTrack,
    playPosMs,
    playTrackAt,
    togglePlay,
  ]);

  const handleDexiconSelectedIds = useCallback((ids: Set<number>) => {
    if (ids.size > 0) setSelectedTracks(new Set(ids));
  }, []);

  const trackPlaylistsIndex = useMemo(
    () => buildTrackPlaylistsIndex(lib, playlists),
    [lib, playlists, rows]
  );

  const cueGenRadarMatches = useMemo(() => {
    if (!lib || !primarySelectedTrack || !showRadarDrawer) return [];
    return findRelatedTracks(primarySelectedTrack, rows, lib, { limit: 25 });
  }, [lib, primarySelectedTrack, rows, showRadarDrawer]);

  const deckATrack = useMemo(
    () => (deckATrackId !== null ? rows.find((r) => r.id === deckATrackId) || null : null),
    [deckATrackId, rows]
  );
  const deckBTrack = useMemo(
    () => (deckBTrackId !== null ? rows.find((r) => r.id === deckBTrackId) || null : null),
    [deckBTrackId, rows]
  );

  const tickedPlaylistSummary = useMemo(() => {
    if (!lib || plTicks.size === 0) {
      return { playlistCount: 0, tracks: [] as TrackRow[] };
    }
    const idSet = new Set(lib.playlistTrackIdsRecursive(Array.from(plTicks)));
    const tracks = rows.filter((r) => idSet.has(r.id));
    return { playlistCount: plTicks.size, tracks };
  }, [lib, plTicks, rows]);

  // Background audio band computation & persistent cache hydration for waveform preview
  useEffect(() => {
    if (!lib || activePreviewTrackId === null) return;
    const track = rows.find((r) => r.id === activePreviewTrackId);
    if (!track) return;
    const cacheKey = `track_${track.id}_${track.path}`;
    if (energy.bandsForTrack(cacheKey)) return;

    let cancelled = false;
    (async () => {
      const cached = await energy.hydrateBandCache(cacheKey);
      if (cached) {
        if (!cancelled) setBandVersion((v) => v + 1);
        return;
      }
      if (cancelled) return;
      const src = await resolveAudioForTrack(track);
      if (!src || cancelled) return;
      try {
        if (src.buffer) {
          await energy.curveFromAudioBuffer(cacheKey, src.buffer);
        } else if (src.blob) {
          await energy.readBandsFromBlob(cacheKey, src.blob);
        }
        if (!cancelled) setBandVersion((v) => v + 1);
      } catch {
        // ignore audio decode error during passive preview
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [lib, rows, activePreviewTrackId, resolveAudioForTrack]);

  // ------------------------------------------------------------- Playlist Tree

  const playlistsByParent = useMemo(() => {
    const map = new Map<number | null, PlaylistRow[]>();
    for (const p of playlists) {
      const list = map.get(p.parent) || [];
      list.push(p);
      map.set(p.parent, list);
    }
    return map;
  }, [playlists]);

  const visibleCuePlaylistIds = useMemo(() => {
    const out: number[] = [];
    const walk = (parentId: number | null) => {
      const children = playlistsByParent.get(parentId) || [];
      for (const p of children) {
        out.push(p.id);
        if (expandedPl.has(p.id)) walk(p.id);
      }
    };
    walk(null);
    return out;
  }, [playlistsByParent, expandedPl]);

  const cuePlaylistSweep = useDragSweepList({
    orderedIds: visibleCuePlaylistIds,
    selectedIds: plTicks,
    onChange: setPlTicks,
  });

  const selectPlaylistNode = (iid: string) => {
    if (!lib) return;
    setSelectedPlNode(iid);
    const lid = parseInt(iid.slice(2), 10);
    const ids = lib.playlistTracks(lid);
    const name = playlists.find((p) => p.id === lid)?.title || '';
    setCurrentList(lid);
    setVisibleIds(new Set(ids));
    setTracksHeader(`${name}  -  ${ids.length} track(s)`);
    setSelectedTracks(new Set());
    persistConfig({ last_playlist: lid });
  };

  const togglePlTick = (lid: number, force?: boolean) => {
    setPlTicks((prev) => {
      const next = new Set(prev);
      const on = force !== undefined ? force : !next.has(lid);
      if (on) next.add(lid);
      else next.delete(lid);
      return next;
    });
  };

  const favPlaylistSet = useMemo(() => new Set(favoritePlaylists), [favoritePlaylists]);
  const favoritePlaylistRows = useMemo(
    () => playlists.filter((p) => favPlaylistSet.has(p.id)),
    [favPlaylistSet, playlists]
  );

  const handleCueGenDropOnPlaylist = async (
    e: React.DragEvent,
    targetListId: number | null,
    mode: 'into' | 'before' | 'root' | 'fav'
  ) => {
    setDndCueOver(null);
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
      const plName = playlists.find((p) => p.id === targetListId)?.title || 'playlist';
      refreshLibraryState(lib, currentList);
      await persistDbChanges(backup, { quiet: true, downloadFallbackOnReadonly: false });
      setStatus(
        `Added ${added} track(s) to "${plName}"${skipped ? ` (${skipped} already there)` : ''}.`
      );
      return;
    }

    if (payload.kind === 'playlist') {
      if (mode === 'fav') {
        if (!favPlaylistSet.has(payload.playlistId)) {
          toggleFavoritePlaylist(payload.playlistId);
        }
        return;
      }
      if (mode === 'root') {
        const res = lib.movePlaylist(payload.playlistId, null, null);
        if (res.moved) {
          refreshLibraryState(lib, currentList);
          await persistDbChanges(res.backup, { quiet: true, downloadFallbackOnReadonly: false });
          setStatus('Moved playlist to Top Level in Engine DJ database.');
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
        refreshLibraryState(lib, currentList);
        await persistDbChanges(res.backup, { quiet: true, downloadFallbackOnReadonly: false });
        setStatus(
          mode === 'before'
            ? `Reordered playlist before "${targetPl?.title || 'target'}".`
            : `Moved playlist into "${targetPl?.title || 'folder'}".`
        );
      }
    }
  };

  const renderPlaylistNodes = (parentId: number | null, depth = 0): React.ReactNode => {
    const children = playlistsByParent.get(parentId) || [];
    return children.map((p) => {
      const subKids = playlistsByParent.get(p.id) || [];
      const hasKids = subKids.length > 0;
      const isExpanded = expandedPl.has(p.id);
      const iid = `pl${p.id}`;
      const isSelected = selectedPlNode === iid;
      const isTicked = plTicks.has(p.id);
      const isFav = favPlaylistSet.has(p.id);
      const checkedRec = cueCheckedPlaylists[String(p.id)];
      const colorHex = playlistColors[String(p.id)] || '';
      const isDropInto = dndCueOver?.kind === 'pl-into' && dndCueOver.id === p.id;
      const isDropBefore = dndCueOver?.kind === 'pl-before' && dndCueOver.id === p.id;

      return (
        <React.Fragment key={p.id}>
          <div
            draggable
            onMouseEnter={() => cuePlaylistSweep.enterSweep(p.id)}
            onDragStart={(e) =>
              startRcgDrag(e, { kind: 'playlist', playlistId: p.id, source: 'cue_gen' }, p.title)
            }
            onDragEnd={() => {
              endRcgDrag();
              setDndCueOver(null);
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
                if (dndCueOver?.kind !== nextKind || dndCueOver.id !== p.id) {
                  setDndCueOver({ kind: nextKind, id: p.id });
                }
              } else if (dndCueOver?.kind !== 'pl-into' || dndCueOver.id !== p.id) {
                setDndCueOver({ kind: 'pl-into', id: p.id });
              }
            }}
            onDragLeave={() => {
              if (dndCueOver?.id === p.id) setDndCueOver(null);
            }}
            onDrop={(e) => {
              const mode =
                dndCueOver?.kind === 'pl-before' && dndCueOver.id === p.id
                  ? 'before'
                  : 'into';
              void handleCueGenDropOnPlaylist(e, p.id, mode);
            }}
            onClick={(e) => {
              if (cuePlaylistSweep.consumeJustSwept()) return;
              if (e.ctrlKey || e.metaKey) {
                togglePlTick(p.id);
              } else {
                selectPlaylistNode(iid);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              selectPlaylistNode(iid);
              setPlContextMenu({ x: e.clientX, y: e.clientY, lid: p.id });
            }}
            className={`group flex items-center justify-between pr-2 py-1 text-[13px] cursor-pointer select-none transition-colors ${
              isDropBefore ? 'border-t-2 border-[#0891b2] dark:border-cyan-400' : ''
            } ${
              isDropInto
                ? 'bg-[#bae6fd] dark:bg-cyan-900/70 ring-1 ring-inset ring-[#0891b2] dark:ring-cyan-400 text-[#0c2432] dark:text-cyan-100 font-medium'
                : isSelected
                ? `bg-[#e0f2fe] dark:bg-cyan-950/70 text-[#0c2432] dark:text-cyan-200 font-medium${
                    checkedRec ? ' border-l-2 border-[#10b981]' : ''
                  }`
                : checkedRec
                ? 'bg-[#ecfdf5]/85 dark:bg-emerald-950/35 hover:bg-[#d1fae5]/85 dark:hover:bg-emerald-950/55 border-l-2 border-[#10b981] text-[#065f46] dark:text-emerald-200'
                : 'hover:bg-[#f1f5f9] dark:hover:bg-slate-800/80 text-[#141b26] dark:text-slate-200'
            }`}
            style={{
              paddingLeft: `${8 + depth * 16}px`,
              fontSize: cfg.cue_font_size ? `${cfg.cue_font_size + 2}px` : undefined,
            }}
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
                  className="p-0.5 text-[#4b586e] dark:text-slate-400 hover:text-[#0891b2] dark:hover:text-cyan-400 shrink-0 cursor-pointer"
                >
                  {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
              ) : (
                <span className="w-[15px] shrink-0" />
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
                  className={
                    isSelected
                      ? 'text-[#0891b2] dark:text-cyan-400 shrink-0'
                      : checkedRec
                      ? 'text-[#059669] dark:text-emerald-400 shrink-0'
                      : 'text-[#64748b] dark:text-slate-400 shrink-0'
                  }
                />
              )}
              <span className="truncate">
                {p.title}
                {p.count > 0 && (
                  <span className="text-[#4b586e] dark:text-slate-400 ml-1.5 font-mono-num text-[11px]">
                    ({p.count})
                  </span>
                )}
              </span>
              {checkedRec && (
                <span
                  {...infoTip(
                    'Playlist Checked in Cue Generator',
                    `Checked ${new Date(checkedRec.checkedAt).toLocaleString()} (${checkedRec.mode === 'duplicates' ? 'Duplicates check' : 'Cue pipeline'}).`
                  )}
                  className="inline-flex items-center shrink-0 text-[#059669] dark:text-emerald-400"
                >
                  <CheckCircle2 size={12} />
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0 ml-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleFavoritePlaylist(p.id);
                }}
                {...infoTip(
                  isFav ? 'Unpin Favorite' : 'Pin to Favorites',
                  'Pins or unpins this playlist in your top Favorites shelf.'
                )}
                className={`p-0.5 cursor-pointer transition-opacity ${
                  isFav
                    ? 'text-[#f59e0b] opacity-100'
                    : 'text-[#cbd5e1] dark:text-slate-600 opacity-0 group-hover:opacity-100 hover:text-[#f59e0b]'
                }`}
              >
                <Pin size={11} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.stopPropagation();
                  cuePlaylistSweep.startSweep(p.id, isTicked, e);
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (cuePlaylistSweep.consumeJustSwept()) return;
                  togglePlTick(p.id);
                }}
                {...infoTip('Tick Playlist', 'Click or drag mouse down checkboxes to include/exclude playlists for batch hot-cue generation or cleanup.')}
                className={`w-6 text-center font-mono-num text-[11px] shrink-0 cursor-pointer ${
                  isTicked
                    ? 'text-[#0891b2] dark:text-cyan-400 font-bold'
                    : 'text-[#64748b]/60 dark:text-slate-500 hover:text-[#141b26] dark:hover:text-slate-200'
                }`}
              >
                {isTicked ? '[x]' : '[ ]'}
              </button>
            </div>
          </div>
          {hasKids && isExpanded && renderPlaylistNodes(p.id, depth + 1)}
        </React.Fragment>
      );
    });
  };

  // ------------------------------------------------------------- DB Load / Export

  const handleOpenDbBytes = async (
    bytes: Uint8Array,
    name: string,
    fileHandle: FileSystemFileHandle | null = null,
    extra?: {
      desktopDbPath?: string | null;
      libraryRoot?: string | null;
      dbDirHandle?: DirHandleWithPerm | null;
      libraryDirHandle?: DirHandleWithPerm | null;
      audioByRelPath?: Map<string, FileHandleWithPerm>;
      audioByName?: Map<string, FileHandleWithPerm>;
      statusPrefix?: string;
      hasActiveWal?: boolean;
      walSize?: number;
    }
  ) => {
    try {
      await openLibraryBytes(bytes, name, {
        fileHandle,
        dbDirHandle: extra?.dbDirHandle ?? null,
        libraryDirHandle: extra?.libraryDirHandle ?? null,
        desktopDbPath: extra?.desktopDbPath ?? null,
        libraryRoot: extra?.libraryRoot ?? null,
        audioByRelPath: extra?.audioByRelPath,
        audioByName: extra?.audioByName,
        statusPrefix: extra?.statusPrefix,
        rememberPlaylistId: null,
        hasActiveWal: extra?.hasActiveWal,
        walSize: extra?.walSize,
      });
    } catch (e) {
      showAlert(
        'Cannot open database',
        e instanceof Error ? e.message : String(e),
        'error'
      );
    }
  };

  const handleBrowseDb = async () => {
    if (isDesktopApp()) {
      try {
        const res = await browseDesktopDb(dbPath);
        if (!res) return;
        await handleOpenDbBytes(res.bytes, res.dbPath, null, {
          desktopDbPath: res.dbPath,
          libraryRoot: res.libraryRoot,
          hasActiveWal: res.hasActiveWal,
          walSize: res.walSize,
        });
      } catch (e) {
        showAlert(
          'Cannot open database',
          e instanceof Error ? e.message : String(e),
          'error'
        );
      }
      return;
    }

    const winAny = window as unknown as {
      showOpenFilePicker?: (opts: unknown) => Promise<FileSystemFileHandle[]>;
    };
    if (winAny.showOpenFilePicker) {
      try {
        const [handle] = await winAny.showOpenFilePicker({
          types: [
            {
              description: 'Engine DJ database',
              accept: { 'application/x-sqlite3': ['.db'] },
            },
          ],
        });
        const file = await handle.getFile();
        const bytes = new Uint8Array(await file.arrayBuffer());
        await saveLocatedHandles({
          displayPath: file.name,
          dbHandle: handle,
        });
        await handleOpenDbBytes(bytes, file.name, handle);
        return;
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
      }
    }
    dbInputRef.current?.click();
  };

  const handleChooseDesktopLibraryFolder = async () => {
    try {
      const picked = await browseDesktopFolder(dbPath);
      if (!picked) return;
      if (picked.kind === 'library') {
        await handleOpenDbBytes(picked.bytes, picked.dbPath, null, {
          desktopDbPath: picked.dbPath,
          libraryRoot: picked.libraryRoot,
          statusPrefix: 'Located:',
          hasActiveWal: picked.hasActiveWal,
          walSize: picked.walSize,
        });
        return;
      }
      showAlert(
        'No Engine DJ library found',
        `Could not find Database2\\m.db inside "${picked.folderPath}".\n\nSelect your Engine Library or Music folder, or browse for m.db directly.`,
        'warning'
      );
      setStatus(`No m.db found in "${picked.folderPath}".`);
    } catch (e) {
      showAlert(
        'Choose Engine Library folder',
        e instanceof Error ? e.message : String(e),
        'error'
      );
    }
  };

  const openBrowserFolderLocator = async () => {
    const winAny = window as unknown as {
      showDirectoryPicker?: (opts?: unknown) => Promise<DirHandleWithPerm>;
    };
    if (window.self === window.top && winAny.showDirectoryPicker) {
      try {
        const pickedRoot = await winAny.showDirectoryPicker({
          id: 'engine-library',
          mode: 'readwrite',
          startIn: 'music',
        });
        setStatus(`Scanning "${pickedRoot.name}" for Engine Library/Database2/m.db...`);
        const scan = await scanDirectoryForEngineDbs(pickedRoot);
        if (scan.candidates.length === 0) {
          showAlert(
            'No Engine DJ library found',
            `Could not find Database2/m.db inside "${pickedRoot.name}".\n\nSelect your Music folder, Engine Library folder, or external DJ drive — or pick Browse database file (m.db)... from the dropdown.`,
            'warning'
          );
          setStatus(`No m.db found in "${pickedRoot.name}".`);
          return;
        }

        const openBrowserCandidate = async (
          cand: (typeof scan.candidates)[0]
        ) => {
          const file = await cand.dbHandle.getFile();
          const bytes = new Uint8Array(await file.arrayBuffer());
          const { audioByRelPath, audioByName } = await indexAudioHandles(
            cand.libraryDirHandle
          );
          await saveLocatedHandles({
            displayPath: cand.displayPath,
            dbHandle: cand.dbHandle,
            dbDirHandle: cand.dbDirHandle,
            libraryDirHandle: cand.libraryDirHandle,
          });
          await handleOpenDbBytes(bytes, cand.displayPath, cand.dbHandle, {
            dbDirHandle: cand.dbDirHandle,
            libraryDirHandle: cand.libraryDirHandle,
            audioByRelPath,
            audioByName,
            statusPrefix: `Auto-located (${audioByName.size} audio file(s) indexed):`,
          });
        };

        if (scan.candidates.length === 1) {
          await openBrowserCandidate(scan.candidates[0]);
          return;
        }

        setLibraryPickerModal({
          title: `Found ${scan.candidates.length} Engine DJ libraries`,
          subtitle: `Pick which database inside "${pickedRoot.name}" to open:`,
          items: scan.candidates.map((c) => ({
            label: c.displayPath,
            detail: 'Engine DJ Database2/m.db',
            onPick: () => openBrowserCandidate(c),
          })),
        });
        return;
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
        // Fall back to webkitdirectory if showDirectoryPicker fails
      }
    }

    locateFolderInputRef.current?.click();
  };

  const handleFindMyLibrary = async () => {
    // 1. Desktop Electron: scan Music / Shell Folders / OneDrive / Documents / C:..Z: drives
    if (isDesktopApp()) {
      setStatus('Auto-locating Engine DJ library folder across PC & drives...');
      try {
        const found = await findDesktopLibraries();
        setDesktopLocations(found);
        if (found.length === 0) {
          const ok = await askConfirm(
            'Engine DJ library not found',
            'Could not auto-locate Engine Library\\Database2\\m.db in Music, OneDrive, Documents, or connected drives (C:-Z:).\n\nWould you like to choose your Engine Library or Music folder?',
            { confirmLabel: 'Choose folder...' }
          );
          if (ok) await handleChooseDesktopLibraryFolder();
          else setStatus('No Engine DJ database found.');
          return;
        }

        const openPicked = async (item: (typeof found)[0]) => {
          const loaded = await readDesktopDb(item.dbPath);
          if (loaded) {
            await handleOpenDbBytes(loaded.bytes, loaded.dbPath, null, {
              desktopDbPath: loaded.dbPath,
              libraryRoot: loaded.libraryRoot,
              statusPrefix: 'Auto-located:',
              hasActiveWal: loaded.hasActiveWal,
              walSize: loaded.walSize,
            });
          }
        };

        if (found.length === 1) {
          await openPicked(found[0]);
          return;
        }

        setLibraryPickerModal({
          title: `Found ${found.length} Engine DJ libraries`,
          subtitle: 'Pick which Engine DJ library folder to open:',
          items: [
            ...found.map((f) => ({
              label: f.dbPath,
              detail: `${(f.size / (1024 * 1024)).toFixed(2)} MB`,
              onPick: () => openPicked(f),
            })),
            {
              label: 'Choose another Engine Library folder...',
              detail: 'Browse PC folder',
              onPick: () => handleChooseDesktopLibraryFolder(),
            },
          ],
        });
      } catch (e) {
        showAlert(
          'Auto-locate Engine DJ library',
          e instanceof Error ? e.message : String(e),
          'error'
        );
      }
      return;
    }

    // 2. Web Browser / PWA: reconnect previously authorized Engine Library folder if waiting, otherwise pick Music / Engine Library
    if (pendingReconnect && !lib) {
      await pendingReconnect.reconnect();
      return;
    }

    await openBrowserFolderLocator();
  };

  const handleLocationDropdownChange = async (value: string) => {
    if (value === '__current__') {
      if (!lib) return;
      const targetLid =
        currentList && playlists.some((p) => p.id === currentList)
          ? currentList
          : playlists.find((p) => p.count > 0)?.id ?? playlists[0]?.id ?? null;
      if (targetLid !== null) {
        selectPlaylistNode(`pl${targetLid}`);
      } else {
        setSelectedPlNode(null);
        setCurrentList(null);
        setVisibleIds(new Set());
        setTracksHeader('No synced Engine DJ playlists in this library');
        setSelectedTracks(new Set());
      }
      return;
    }

    if (value === '__pick_folder__') {
      if (isDesktopApp()) {
        await handleChooseDesktopLibraryFolder();
      } else {
        await openBrowserFolderLocator();
      }
      return;
    }

    if (value === '__pick_file__') {
      if (!isDesktopApp() && window.self !== window.top) {
        dbInputRef.current?.click();
      } else {
        await handleBrowseDb();
      }
      return;
    }

    if (value.startsWith('loc:')) {
      const targetPath = value.slice(4);
      if (isDesktopApp()) {
        try {
          const loaded = await readDesktopDb(targetPath);
          if (loaded) {
            await handleOpenDbBytes(loaded.bytes, loaded.dbPath, null, {
              desktopDbPath: loaded.dbPath,
              libraryRoot: loaded.libraryRoot,
              hasActiveWal: loaded.hasActiveWal,
              walSize: loaded.walSize,
            });
            return;
          }
        } catch (e) {
          showAlert(
            'Cannot load database',
            e instanceof Error ? e.message : String(e),
            'error'
          );
          return;
        }
      }
      if (!isDesktopApp() && window.self !== window.top) {
        locateFolderInputRef.current?.click();
      } else {
        await handleFindMyLibrary();
      }
    }
  };

  const persistDbChanges = async (
    backupFilename?: string | null,
    opts?: { quiet?: boolean; downloadFallbackOnReadonly?: boolean }
  ): Promise<{
    saved: boolean;
    downloaded: boolean;
    mode: string;
    backupPath?: string;
    error?: string;
    walWarning?: string;
  }> => {
    if (!lib) {
      return { saved: false, downloaded: false, mode: 'memory' };
    }
    const diskRes = await lib.saveToDisk(backupFilename);
    if (diskRes.saved) {
      setStatus(`Saved changes directly to ${lib.dbPath}`);
      if (diskRes.walWarning) {
        showAlert(
          'Saved — Check m.db-wal Sidecar',
          `Wrote Engine DJ database to ${lib.dbPath}.\n\n${diskRes.walWarning}`,
          'warning'
        );
      } else if (!opts?.quiet) {
        showAlert('Saved', `Wrote Engine DJ database directly to ${lib.dbPath}.`, 'info');
      }
      return { ...diskRes, downloaded: false };
    }

    if (diskRes.error) {
      setStatus(`Save blocked: ${diskRes.error}`);
      showAlert(
        'Save Blocked — Database Not Written',
        `${diskRes.error}\n\nYour original m.db on disk was left untouched.`,
        'warning'
      );
      return { ...diskRes, downloaded: false };
    }

    if (opts?.downloadFallbackOnReadonly && !lib.isDemo) {
      let bytes: Uint8Array;
      try {
        bytes = lib.exportBytes();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setStatus(`Export blocked: ${msg}`);
        showAlert('Export Blocked', msg, 'error');
        return { ...diskRes, downloaded: false, error: msg };
      }
      const blob = new Blob([new Uint8Array(bytes)], { type: 'application/x-sqlite3' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'm.db';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      lib.dirty = false;
      setStatus(
        'Exported updated m.db - close Engine DJ, remove any m.db-wal/m.db-shm files, and replace Engine Library/Database2/m.db.'
      );
      return { ...diskRes, downloaded: true };
    }

    return { ...diskRes, downloaded: false };
  };

  const handleExportDb = async (
    backupFilename?: string | null,
    opts?: { quiet?: boolean }
  ) => {
    if (!lib) return;
    if (!opts?.quiet) {
      setProgressState({
        active: true,
        label: 'Saving Database',
        done: 1,
        total: 2,
        detail: 'Validating & writing updated Engine DJ m.db to disk...',
      });
      await new Promise((r) => setTimeout(r, 12));
    }
    try {
      await persistDbChanges(backupFilename, {
        quiet: opts?.quiet,
        downloadFallbackOnReadonly: !opts?.quiet,
      });
    } finally {
      if (!opts?.quiet) {
        setProgressState((p) => ({ ...p, active: false }));
      }
    }
  };

  const handleDiagnoseAndRepairDb = async () => {
    if (!lib) {
      showAlert('No database loaded', 'Open an Engine DJ m.db database first to check or repair it.', 'warning');
      return;
    }

    const diag = lib.diagnoseDatabase();
    if (diag.ok) {
      showAlert(
        'Database Health Check — OK',
        `SQLite PRAGMA integrity_check: ok\n` +
          `No orphaned rows, broken playlist links, empty performance blobs, or malformed loop blobs were found in:\n${lib.dbPath}\n\n` +
          'Tip: If Engine DJ still reports corruption on launch, close Engine DJ Desktop and delete any leftover m.db-wal or m.db-shm files next to m.db.',
        'info'
      );
      setStatus(`Database health check passed (integrity_check: ok).`);
      return;
    }

    const summaryLines = [
      `SQLite integrity_check: ${diag.sqliteIntegrity.join(', ') || 'unknown'}`,
      ...diag.issues.map((item) => `• ${item}`),
    ];

    const proceed = await askConfirm(
      `Database Issues Detected (${diag.issues.length})`,
      `${summaryLines.join('\n')}\n\n` +
        'Would you like to automatically repair these Engine DJ database issues and save a clean m.db?\n' +
        '(An automatic m.db.bak-* backup will be saved first.)',
      { confirmLabel: 'Repair & Save m.db', cancelLabel: 'Cancel' }
    );
    if (!proceed) return;

    setProgressState({
      active: true,
      label: 'Repairing Database',
      done: 1,
      total: 3,
      detail: 'Healing playlist chains, performance blobs, and loop records...',
    });
    await new Promise((r) => setTimeout(r, 12));

    try {
      const repair = lib.repairDatabase();
      refreshLibraryState(lib, currentList);

      setProgressState({
        active: true,
        label: 'Repairing Database',
        done: 2,
        total: 3,
        detail: 'Validating & saving repaired m.db to disk...',
      });
      await new Promise((r) => setTimeout(r, 12));

      const saveRes = await persistDbChanges(repair.backup, {
        quiet: true,
        downloadFallbackOnReadonly: true,
      });

      const fixList = repair.summary.map((item) => `• ${item}`);

      const postStatus = repair.after.ok
        ? 'Post-repair health check: OK (integrity_check: ok).'
        : `Remaining issues after repair:\n${repair.after.issues.map((i) => `• ${i}`).join('\n')}`;

      const saveNote = saveRes.saved
        ? `Saved repaired database to ${lib.dbPath}${saveRes.backupPath ? `\nBackup saved: ${saveRes.backupPath}` : ''}.`
        : saveRes.downloaded
        ? 'Downloaded repaired m.db. Close Engine DJ, delete any m.db-wal / m.db-shm files, and replace Engine Library/Database2/m.db.'
        : 'Repaired in memory (not saved to disk yet).';

      showAlert(
        repair.after.ok ? 'Database Repaired' : 'Database Partially Repaired',
        `${fixList.length ? fixList.join('\n') : '• Re-validated SQLite structure'}\n\n${postStatus}\n\n${saveNote}`,
        repair.after.ok ? 'info' : 'warning'
      );
      setStatus(
        repair.after.ok
          ? `Database repaired cleanly (${fixList.length} repair action(s)).`
          : `Database repair finished with ${repair.after.issues.length} remaining issue(s).`
      );
    } catch (e) {
      showAlert(
        'Database Repair Failed',
        e instanceof Error ? e.message : String(e),
        'error'
      );
    } finally {
      setProgressState((p) => ({ ...p, active: false }));
    }
  };

  const handleDownloadBackup = (idx: number) => {
    if (!lib || !lib.backups[idx]) return;
    const b = lib.backups[idx];
    const blob = new Blob([new Uint8Array(b.bytes)], { type: 'application/x-sqlite3' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = b.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  // ------------------------------------------------------------- Mode & Options

  const handleModeChange = (labelOrKey: string) => {
    const idx = MODE_LABELS.indexOf(labelOrKey as (typeof MODE_LABELS)[number]);
    const key = idx >= 0 ? MODES[idx] : labelOrKey;
    setModeKey(key);
    const current = loadSettings();
    if (key in autocue.PRESETS) {
      current.preset = key;
      current.mode = key;
      current.mik = { ...(current.mik || {}), ...autocue.PRESETS[key].opts };
      saveSettings(current);
      setCfg(current);
      setStatus(
        `${autocue.PRESETS[key].label} preset loaded - see Settings for the cue template.`
      );
    } else {
      current.mode = key;
      saveSettings(current);
      setCfg(current);
    }
  };

  // ------------------------------------------------------------- Track Selection

  const handleRowClick = (tid: number, index: number, e: React.MouseEvent) => {
    if (e.shiftKey && lastClickedTrackRef.current !== null) {
      const lastIdx = visibleTracks.findIndex((t) => t.id === lastClickedTrackRef.current);
      if (lastIdx >= 0) {
        const [lo, hi] = [Math.min(lastIdx, index), Math.max(lastIdx, index)];
        const rangeIds = visibleTracks.slice(lo, hi + 1).map((t) => t.id);
        setSelectedTracks((prev) => {
          const next = e.ctrlKey || e.metaKey ? new Set(prev) : new Set<number>();
          for (const id of rangeIds) next.add(id);
          return next;
        });
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      setSelectedTracks((prev) => {
        const next = new Set(prev);
        if (next.has(tid)) next.delete(tid);
        else next.add(tid);
        return next;
      });
    } else {
      setSelectedTracks(new Set([tid]));
    }
    lastClickedTrackRef.current = tid;
  };

  const selectAll = () => setSelectedTracks(new Set(visibleTracks.map((t) => t.id)));
  const selectNone = () => setSelectedTracks(new Set());
  const selectWithoutCues = () => {
    if (!lib) {
      showAlert(APP_NAME, 'Load your Engine DJ database first.');
      return;
    }
    const targetMode: CueTargetMode = cfg.cue_target || 'hot_cues';
    const picks = visibleTracks
      .filter((t) =>
        targetMode === 'memory_cues'
          ? (memoryCuesMap[String(t.id)] || []).length === 0
          : existingCueCount(lib.performanceData(t.id)) === 0
      )
      .map((t) => t.id);
    setSelectedTracks(new Set(picks));
    const where = tracksHeader.split('  -  ')[0] || 'this view';
    const cueNoun = targetMode === 'memory_cues' ? 'memory cues' : 'hot cues';
    setStatus(`Selected ${picks.length} track(s) with no ${cueNoun} in ${where}.`);
  };

  const selectWholePlaylist = () => {
    if (!lib || currentList === null) {
      showAlert(APP_NAME, 'Pick a playlist on the left first.');
      return;
    }
    const ids = new Set(lib.playlistTracks(currentList));
    const kids = playlists.filter((p) => p.parent === currentList).map((p) => p.id);
    while (kids.length) {
      const lid = kids.pop()!;
      for (const tid of lib.playlistTracks(lid)) ids.add(tid);
      for (const p of playlists) if (p.parent === lid) kids.push(p.id);
    }
    const picks = visibleTracks.filter((t) => ids.has(t.id)).map((t) => t.id);
    setSelectedTracks(new Set(picks));
    setStatus(`Selected all ${picks.length} track(s) in this playlist.`);
  };

  // ------------------------------------------------------------- Cue Generation

  const runCuePipeline = async (
    targetTracks: TrackRow[],
    opts?: { scopeLabel?: string }
  ) => {
    if (!lib || busy) return { written: 0, skipped: 0 };
    if (!targetTracks.length) return { written: 0, skipped: 0 };
    const scopeSuffix = opts?.scopeLabel ? ` across ${opts.scopeLabel}` : '';

    cancelFlagRef.current = false;
    setBusy(true);
    setProgressState({
      active: true,
      label: opts?.scopeLabel ? `Analysing (${opts.scopeLabel})` : 'Analysing',
      done: 0,
      total: targetTracks.length,
      detail: '',
    });

    let updates: Map<number, Uint8Array>;
    let beatUpdates: Map<number, { beatData: Uint8Array; bpm?: number }>;
    let loopUpdates: Map<number, { loops: Uint8Array; activeOnLoadMask: number }>;
    let report: Awaited<ReturnType<typeof buildPlan>>['report'];
    let previews: Map<number, PreviewPlanItem>;
    try {
      const res = await buildPlan(
        lib,
        targetTracks,
        modeKey,
        phraseBars,
        overwrite,
        cfg,
        { getAudioForTrack, resolveAudioForTrack },
        (done, total, detail) => {
          setProgressState({
            active: true,
            label: opts?.scopeLabel ? `Analysing (${opts.scopeLabel})` : 'Analysing',
            done,
            total,
            detail,
          });
        },
        () => cancelFlagRef.current
      );
      updates = res.updates;
      beatUpdates = res.beatUpdates;
      loopUpdates = res.loopUpdates;
      report = res.report;
      previews = res.previews;
    } finally {
      setBusy(false);
      setProgressState((p) => ({ ...p, active: false }));
    }

    if (cancelFlagRef.current) {
      setStatus('Cancelled - nothing was written.');
      return { written: 0, skipped: 0 };
    }

    const skipped = report.filter((r) => r.status.startsWith('skipped')).length;
    setTrackViewMap((prev) => {
      const next = new Map(prev);
      for (const r of report) {
        next.set(r.trackId, {
          cueCount: r.cueCount || r.existingCount || undefined,
          status: r.status,
        });
      }
      return next;
    });

    const cueTarget: CueTargetMode = cfg.cue_target || 'hot_cues';
    const writeHot = cueTarget === 'hot_cues' || cueTarget === 'both';
    const writeMemory = cueTarget === 'memory_cues' || cueTarget === 'both';
    const targetNoun =
      cueTarget === 'memory_cues'
        ? 'Memory Cues (+ Main Load Cue)'
        : cueTarget === 'both'
        ? 'Hot Cues + Memory Cues'
        : 'Hot Cues';

    if (updates.size === 0) {
      const existingNoun = cueTarget === 'memory_cues' ? 'Memory Cues' : 'Hot Cues';
      setStatus(
        `Nothing to write${scopeSuffix} - ${skipped} track(s) skipped because they already have ${existingNoun}. Tick 'Overwrite existing cues' to replace them.`
      );
      showAlert(
        APP_NAME,
        `Nothing to write${scopeSuffix}.\n\n${skipped} track(s) already have ${existingNoun}.\nEnable "Overwrite existing cues" to replace existing cues.`
      );
      return { written: 0, skipped };
    }

    // Confirm / Preview before writing
    if (previews.size > 0 && cfg.preview_before_write) {
      const approved = await new Promise<Set<number> | null>((resolve) => {
        setPreviewModal({ updates, previews, skipped, resolve });
      });
      setPreviewModal(null);
      if (!approved) {
        setStatus('Cancelled - nothing written.');
        return { written: 0, skipped };
      }
      for (const tid of Array.from(updates.keys())) {
        if (!approved.has(tid)) {
          updates.delete(tid);
          beatUpdates.delete(tid);
          loopUpdates.delete(tid);
        }
      }
      for (const tid of Array.from(loopUpdates.keys())) {
        if (!approved.has(tid)) {
          loopUpdates.delete(tid);
        }
      }
      if (updates.size === 0) {
        setStatus('No tracks ticked - nothing written.');
        return { written: 0, skipped };
      }
    } else {
      let msg = `${updates.size} unique track(s)${scopeSuffix} will get new ${targetNoun}.`;
      if (cueTarget === 'memory_cues') {
        msg += `\nExisting Engine DJ Hot Cue pads (1–8) will be preserved untouched; Engine DJ Main Load Cue will align to Memory Cue #1.`;
      }
      if (beatUpdates.size > 0) {
        msg += `\n${beatUpdates.size} track(s) will also get Fluid Beatgrid multi-anchor timing.`;
      }
      if (loopUpdates.size > 0) {
        msg += `\n${loopUpdates.size} track(s) will also get saved phrase loops (Mix-In / Drop / Break / Mix-Out).`;
      }
      if (skipped) msg += `\n${skipped} track(s) already have cues and will be skipped.`;
      msg += `\n\nA backup of m.db is made first.\nEngine DJ must be closed for this to work.\n\nWrite now?`;
      const ok = await askConfirm('Write to Engine DJ database?', msg);
      if (!ok) {
        setStatus('Cancelled - nothing written.');
        return { written: 0, skipped };
      }
    }

    // Write updates with backup
    cancelFlagRef.current = false;
    setProgressState({
      active: true,
      label: cueTarget === 'memory_cues' ? 'Writing Memory Cues' : 'Writing cues',
      done: 0,
      total: updates.size,
      detail: '',
    });
    const bak = lib.backup();
    if (beatUpdates.size > 0) {
      lib.writeBeatGrids(beatUpdates);
    }
    let loopsWritten = 0;
    if (loopUpdates.size > 0) {
      loopsWritten = lib.writeLoops(loopUpdates);
    }

    let written = 0;
    let memoryTracksWritten = 0;
    const trackById = new Map(targetTracks.map((tr) => [tr.id, tr]));

    if (writeHot) {
      written = lib.writeQuickCues(
        updates,
        (done, total) => {
          setProgressState({
            active: true,
            label: 'Writing cues',
            done,
            total,
            detail: '',
          });
        },
        () => cancelFlagRef.current
      );
    }

    if (writeMemory && updates.size > 0) {
      const existingMemMap = loadMemoryCuesMap(lib.dbPath);
      const memUpdates = new Map<number, MemoryCueItem[]>();
      const mainOnlyDbUpdates = new Map<number, Uint8Array>();

      for (const [tid, blob] of updates.entries()) {
        const tr = trackById.get(tid);
        const sr = tr && tr.sample_rate > 0 ? tr.sample_rate : 44100;
        const decoded = decodeQuickCues(blob);
        const baseExisting = overwrite ? [] : existingMemMap[String(tid)] || [];
        const merged = mergeHotCuesIntoMemoryCues(decoded.cues, sr, baseExisting);
        if (merged.next.length > 0) {
          memUpdates.set(tid, merged.next);
          if (!writeHot) {
            // Preserve existing Engine DJ Hot Cue pads (1–8), only align native Main Load Cue
            const curQc = decodeQuickCues(lib.performanceData(tid)?.quickCues);
            const firstMemSample = Math.max(0, merged.next[0].posSec) * sr;
            mainOnlyDbUpdates.set(tid, encodeQuickCues(curQc.cues, firstMemSample, 1));
          }
        }
      }
      memoryTracksWritten = batchUpdateMemoryCues(lib.dbPath, memUpdates);
      if (!writeHot && mainOnlyDbUpdates.size > 0) {
        lib.writeQuickCues(mainOnlyDbUpdates);
      }
      if (!writeHot) {
        written = memoryTracksWritten;
      }
    }

    setProgressState((p) => ({ ...p, active: false }));
    const diskRes = await persistDbChanges(bak, {
      quiet: true,
      downloadFallbackOnReadonly: true,
    });
    refreshLibraryState(lib, currentList);
    setBandVersion((v) => v + 1);

    const fluidSuffix =
      beatUpdates.size > 0 ? ` + ${beatUpdates.size} Fluid Beatgrid(s)` : '';
    const loopSuffix =
      loopsWritten > 0 ? ` + ${loopsWritten} saved loop set(s)` : '';
    const memorySuffix =
      writeHot && memoryTracksWritten > 0
        ? ` + ${memoryTracksWritten} Memory Cue set(s)`
        : '';
    const tail = skipped ? ` (${skipped} skipped)` : '';
    const savedNote = diskRes.saved
      ? `Saved directly to ${lib.dbPath}.`
      : diskRes.downloaded
      ? `Updated m.db was downloaded — replace Engine Library/Database2/m.db.`
      : `Use Export m.db in the Update menu to save to disk.`;
    const writeSummaryLabel =
      cueTarget === 'memory_cues'
        ? `Memory Cues (+ Main Load Cue)`
        : `hot cues`;
    setStatus(
      diskRes.saved
        ? `Wrote ${writeSummaryLabel} to ${written} track(s)${scopeSuffix}${fluidSuffix}${loopSuffix}${memorySuffix}${tail} and saved m.db. Backup: ${diskRes.backupPath || bak}`
        : `Wrote ${writeSummaryLabel} to ${written} track(s)${scopeSuffix}${fluidSuffix}${loopSuffix}${memorySuffix}${tail}. Backup: ${bak}`
    );
    if (written === updates.size || (!writeHot && written > 0)) {
      showAlert(
        APP_NAME,
        `Wrote ${writeSummaryLabel} to ${written} track(s)${scopeSuffix}${fluidSuffix}${loopSuffix}${memorySuffix}${tail}.\n\nBackup created: ${diskRes.backupPath || bak}\n${savedNote}`
      );
    }
    return { written, skipped };
  };

  const handleAnalyzeFluidBeatgrid = async () => {
    if (busy) return;
    if (!lib) {
      showAlert(APP_NAME, 'Load your Engine DJ database first.');
      return;
    }
    if (selectedTracks.size === 0) {
      showAlert(APP_NAME, 'Select one or more tracks first.');
      return;
    }
    const selectedList = rows.filter((r) => selectedTracks.has(r.id));
    const respectLock = cfg.respect_beatgrid_lock !== false;
    const lockedCount = respectLock ? selectedList.filter((r) => r.isBeatGridLocked).length : 0;
    const target = respectLock ? selectedList.filter((r) => !r.isBeatGridLocked) : selectedList;
    if (target.length === 0) {
      showAlert(
        'Beatgrid Locked',
        `All ${lockedCount} selected track(s) have Beatgrid Lock enabled in Engine DJ.\n\nUnlock the track beatgrid first (in Lexicon Tags or Beatgrid Audit) or uncheck "Respect Engine DJ Beatgrid Lock" in Settings.`,
        'warning'
      );
      return;
    }

    setBusy(true);
    cancelFlagRef.current = false;
    setProgressState({
      active: true,
      label: 'Fluid Beatgrid',
      done: 0,
      total: target.length,
      detail: '',
    });

    const beatUpdates = new Map<number, { beatData: Uint8Array; bpm?: number }>();
    const details: string[] = [];
    let analyzedCount = 0;

    try {
      for (let i = 0; i < target.length; i++) {
        if (cancelFlagRef.current) break;
        const t = target[i];
        setProgressState({
          active: true,
          label: 'Fluid Beatgrid',
          done: i,
          total: target.length,
          detail: t.title || '',
        });
        const pd = lib.performanceData(t.id);
        if (!pd?.beatData) continue;
        const beat = decodeBeatData(pd.beatData);
        const cacheKey = `track_${t.id}_${t.path}`;
        let bands = energy.bandsForTrack(cacheKey);
        const src = await resolveAudioForTrack(t);
        let audioBuf = src?.buffer;
        if (!audioBuf && src?.blob) {
          try {
            audioBuf = await energy.decodeAudioBlob(src.blob);
          } catch {
            // fallback to envelope bands
          }
        }
        if (!bands && audioBuf) {
          await energy.curveFromAudioBuffer(cacheKey, audioBuf);
          bands = energy.bandsForTrack(cacheKey);
        } else if (!bands && src?.blob) {
          await energy.readBandsFromBlob(cacheKey, src.blob);
          bands = energy.bandsForTrack(cacheKey);
        }
        let res: ReturnType<typeof analyzeFluidBeatgridFromEnvelope> | null = null;
        if (audioBuf) {
          res = analyzeFluidBeatgridFromAudio(audioBuf, beat, t.bpmAnalyzed || 0, true);
        } else if (bands?.tempoEnv && bands.tempoFps) {
          res = analyzeFluidBeatgridFromEnvelope(
            bands.tempoFps,
            bands.tempoEnv,
            beat,
            t.bpmAnalyzed || 0,
            bands.tempoLowEnv,
            true
          );
        }
        if (!res) continue;
        analyzedCount++;
        if (res.changed) {
          beatUpdates.set(t.id, {
            beatData: encodeBeatData(res.beatData),
            bpm: res.info.exactAvgBpm || res.info.avgBpm,
          });
          details.push(
            res.info.isFluid
              ? `${t.title}: Fluid ${res.info.minBpm.toFixed(1)}–${res.info.maxBpm.toFixed(1)} BPM (${res.info.segments.length} segments)`
              : `${t.title}: Phase-locked ${res.info.avgBpm.toFixed(2)} BPM`
          );
        } else {
          details.push(`${t.title}: steady ${res.info.avgBpm.toFixed(1)} BPM`);
        }
      }
    } finally {
      setBusy(false);
      setProgressState((p) => ({ ...p, active: false }));
    }

    if (beatUpdates.size > 0) {
      const bak = lib.backup();
      lib.writeBeatGrids(beatUpdates);
      await persistDbChanges(bak, { quiet: true, downloadFallbackOnReadonly: true });
      refreshLibraryState(lib, currentList);
      setBandVersion((v) => v + 1);
    }

    if (analyzedCount === 0) {
      showAlert(
        'Fluid Beatgrid',
        'No audio files attached/available for the selected track(s). Attach audio or load your Engine Library folder first.',
        'warning'
      );
      return;
    }

    const lockNote = lockedCount > 0 ? ` (${lockedCount} locked track(s) skipped)` : '';
    setStatus(
      beatUpdates.size > 0
        ? `Fluid Beatgrid updated ${beatUpdates.size} track(s) with multi-anchor tempo grids.${lockNote}`
        : `Analyzed ${analyzedCount} track(s) — steady tempo confirmed.${lockNote}`
    );
    showAlert(
      'Fluid Beatgrid analysis',
      `Scanned ${analyzedCount} track(s); saved multi-anchor Fluid Beatgrid on ${beatUpdates.size} track(s).${lockNote}\n\n${details.slice(0, 10).join('\n')}`,
      'info'
    );
  };

  const handleAuditFixesApplied = async (summary: {
    updatedTracks: number;
    beatGridsFixed: number;
    waveformsFixed: number;
    lengthsSynced: number;
    cuesRealigned: number;
    keysFixed?: number;
    backup: string | null;
    fixedTrackKeys: string[];
  }) => {
    if (!lib) return;
    const diskRes = await persistDbChanges(summary.backup, {
      quiet: true,
      downloadFallbackOnReadonly: true,
    });
    refreshLibraryState(lib, currentList);
    if (currentList !== null && lib.playlists().some((p) => p.id === currentList)) {
      const ids = lib.playlistTracks(currentList);
      setVisibleIds(new Set(ids));
    }
    setBandVersion((v) => v + 1);

    const diskNote = diskRes.saved
      ? `Saved directly to ${lib.dbPath}`
      : diskRes.downloaded
      ? `Exported updated m.db`
      : `Updated in session (click Save m.db... to export)`;

    setStatus(
      `Applied audit fixes to ${summary.updatedTracks} track(s) ` +
        `(${summary.beatGridsFixed} beatgrids, ${summary.waveformsFixed} waveforms` +
        `${summary.cuesRealigned > 0 ? `, ${summary.cuesRealigned} cue sets re-aligned` : ''}` +
        `${summary.keysFixed && summary.keysFixed > 0 ? `, ${summary.keysFixed} musical keys repaired` : ''}). ${diskNote}`
    );
  };

  const handleUpdateSelectedCues = (slots: QuickCueSlot[]) => {
    if (!lib || !primarySelectedTrack) return;
    const tid = primarySelectedTrack.id;
    const existing = decodeQuickCues(lib.performanceData(tid)?.quickCues);
    const firstPos = slots.find((s) => s.pos >= 0)?.pos ?? -1;
    const mainPos = existing.main >= 0 ? existing.main : firstPos;
    lib.backup(`Edit hot cues (${primarySelectedTrack.title || primarySelectedTrack.filename})`);
    const blob = encodeQuickCues(slots, mainPos, existing.overridden);
    lib.writeQuickCues(new Map([[tid, blob]]));
    refreshLibraryState(lib, currentList);
    setBandVersion((v) => v + 1);
    setStatus(
      `Updated hot cues for "${primarySelectedTrack.title || primarySelectedTrack.filename}" in session (click Save m.db to write).`
    );
  };

  const handleUpdateSelectedLoops = (slots: LoopSlot[]) => {
    if (!lib || !primarySelectedTrack) return;
    const tid = primarySelectedTrack.id;
    lib.backup(`Edit saved loops (${primarySelectedTrack.title || primarySelectedTrack.filename})`);
    const enc = encodeLoops(slots);
    lib.writeLoops(
      new Map([[tid, { loops: enc.blob, activeOnLoadMask: enc.activeOnLoadMask }]])
    );
    refreshLibraryState(lib, currentList);
    setBandVersion((v) => v + 1);
    setStatus(
      `Updated saved loops for "${primarySelectedTrack.title || primarySelectedTrack.filename}" in session (click Save m.db to write).`
    );
  };

  const handleUpdateSelectedMemoryCues = (nextCues: MemoryCueItem[]) => {
    if (!lib || !primarySelectedTrack) return;
    setTrackMemoryCues(lib.dbPath, primarySelectedTrack.id, nextCues);
    setBandVersion((v) => v + 1);
    setStatus(
      `Saved ${nextCues.length} Memory Cue(s) for "${primarySelectedTrack.title || primarySelectedTrack.filename}" (exported to Rekordbox XML as Num="-1").`
    );
  };

  const handleSetSelectedMainCue = (seconds: number) => {
    if (!lib || !primarySelectedTrack) return;
    const tid = primarySelectedTrack.id;
    const existing = decodeQuickCues(lib.performanceData(tid)?.quickCues);
    const sr = selectedTrackCuePreview.sampleRate || 44100;
    const mainPos = Math.max(0, seconds) * sr;
    lib.backup(`Set Main Load Cue (${primarySelectedTrack.title || primarySelectedTrack.filename})`);
    const blob = encodeQuickCues(existing.cues, mainPos, 1);
    lib.writeQuickCues(new Map([[tid, blob]]));
    refreshLibraryState(lib, currentList);
    setBandVersion((v) => v + 1);
    setStatus(
      `Set Engine DJ Main Load Cue to ${fmtTime(seconds * 1000)} for "${primarySelectedTrack.title || primarySelectedTrack.filename}" in session.`
    );
  };

  const handleSyncMemoryCuesToEngineDb = async (
    targetTracks: TrackRow[],
    scopeLabel: string
  ) => {
    if (!lib || targetTracks.length === 0) return;
    if (memoryDbSyncMode === 'replace_all') {
      const ok = await askConfirm(
        'Replace Engine DJ Hot Pads with Memory Cues?',
        `This will replace Engine DJ Hot Cue pads 1–8 and update the Main Load Cue on ${targetTracks.length} track(s) (${scopeLabel}) that have Memory Cues.\n\nA backup of m.db is created first. Continue?`
      );
      if (!ok) return;
    }
    const res = syncMemoryCuesToEngineDb(lib, targetTracks, memoryDbSyncMode);
    if (res.tracksUpdated === 0) {
      setStatus(
        `No Engine DJ m.db changes needed for ${scopeLabel} (add or copy Memory Cues first, or existing pads already match).`
      );
      return;
    }
    const diskRes = await persistDbChanges(res.backup, {
      quiet: true,
      downloadFallbackOnReadonly: true,
    });
    refreshLibraryState(lib, currentList);
    setBandVersion((v) => v + 1);
    const parts: string[] = [];
    if (res.padsWritten > 0) parts.push(`${res.padsWritten} Hot Cue pad(s)`);
    if (res.mainCuesSet > 0) parts.push(`${res.mainCuesSet} Main Load Cue(s)`);
    if (res.loopsWritten > 0) parts.push(`${res.loopsWritten} Active Loop(s)`);
    const diskNote = diskRes.saved
      ? `Saved directly to ${lib.dbPath}`
      : diskRes.downloaded
      ? `Downloaded updated m.db`
      : `Updated in session (click Save m.db to export)`;
    setStatus(
      `Synced Memory Cues to Engine DJ m.db for ${res.tracksUpdated} track(s) (${parts.join(', ')}). ${diskNote}.`
    );
  };

  const handleBatchMirrorHotToMemory = (targetTracks: TrackRow[], scopeLabel: string) => {
    if (!lib || targetTracks.length === 0) return;
    const res = mirrorTracksHotCuesToMemoryCues(lib, targetTracks);
    setBandVersion((v) => v + 1);
    if (res.tracksUpdated === 0) {
      setStatus(`All active Hot Cues in ${scopeLabel} are already mirrored to Memory Cues.`);
    } else {
      setStatus(
        `Copied ${res.cuesAdded} Hot Cue(s) into Memory Cues across ${res.tracksUpdated} track(s) (${scopeLabel}).`
      );
    }
  };

  const handleMoveSelectedCue = (shownIdx: number, newSec: number) => {
    if (!lib || !primarySelectedTrack) return;
    const slots = selectedTrackCuePreview.rawCueSlots.slice();
    const populatedIndices: number[] = [];
    slots.forEach((s, i) => {
      if (s.pos >= 0) populatedIndices.push(i);
    });
    const slotIdx = populatedIndices[shownIdx];
    if (slotIdx === undefined) return;
    const sr = selectedTrackCuePreview.sampleRate || 44100;
    const nextSlots = slots.map((s, i) =>
      i === slotIdx ? { ...s, pos: Math.max(0, newSec) * sr } : s
    );
    handleUpdateSelectedCues(nextSlots);
  };

  const handleAdjustSelectedBeatgrid = (action: BeatgridAdjustAction) => {
    if (!lib || !primarySelectedTrack) return;
    if (primarySelectedTrack.isBeatGridLocked) {
      setStatus('Beatgrid is locked in Engine DJ m.db — unlock before adjusting.');
      return;
    }
    const beat = selectedTrackCuePreview.beat;
    if (!beat || !beat.grid || beat.grid.length < 2) {
      setStatus('Track has no beatgrid to adjust yet — analyze or run Beatgrid Audit first.');
      return;
    }
    const sr = beat.sample_rate > 0 ? beat.sample_rate : selectedTrackCuePreview.sampleRate || 44100;
    let nextGrid = beat.grid
      .map((m) => ({ ...m }))
      .sort((a, b) => a.beat - b.beat || a.pos - b.pos);
    let nextBpm =
      selectedTrackCuePreview.fluidInfo?.exactAvgBpm ||
      selectedTrackCuePreview.fluidInfo?.avgBpm ||
      primarySelectedTrack.bpmAnalyzed ||
      0;

    if (action.type === 'shift') {
      const deltaSamples = (action.deltaMs / 1000) * sr;
      nextGrid = nextGrid.map((m) => ({ ...m, pos: m.pos + deltaSamples }));
    } else if (action.type === 'set_downbeat') {
      const curSec =
        playingTrackId === primarySelectedTrack.id ? playPosMs / 1000 : 0;
      const targetSample = curSec * sr;
      // Use exact piecewise fluidBeatToSample(beat, 0) so Beat 1 snaps accurately
      // on both steady and multi-anchor Engine DJ beatgrids.
      const curBeat0Pos = fluidBeatToSample(beat, 0);
      const shift = targetSample - curBeat0Pos;
      nextGrid = nextGrid.map((m) => ({ ...m, pos: m.pos + shift }));
    } else if (action.type === 'double_bpm' || action.type === 'halve_bpm') {
      const factor = action.type === 'double_bpm' ? 2 : 0.5;
      // Scale beat numbers around beat 0 (Bar 1 Beat 1) rather than markers[0].beat (-4),
      // compensating sample positions whenever factor=0.5 rounds an odd marker beat so
      // both Beat 1 position and exact BPM are preserved with zero tempo distortion.
      const segSpbs: number[] = [];
      for (let i = 0; i < nextGrid.length - 1; i++) {
        const db = nextGrid[i + 1].beat - nextGrid[i].beat;
        const dp = nextGrid[i + 1].pos - nextGrid[i].pos;
        segSpbs.push(db > 0 && dp > 0 ? dp / db : 0);
      }
      const fallbackSpb =
        segSpbs.find((s) => s > 0) || (sr * 60) / Math.max(40, nextBpm || 128);
      nextGrid = nextGrid.map((m, i) => {
        const exactBeat = m.beat * factor;
        const targetBeat = Math.round(exactBeat);
        const origSpb =
          (i > 0 && segSpbs[i - 1] > 0 ? segSpbs[i - 1] : 0) ||
          (i < segSpbs.length && segSpbs[i] > 0 ? segSpbs[i] : 0) ||
          fallbackSpb;
        // Shift pos along original segment step if rounding moved the beat index
        const deltaOrigBeats = targetBeat / factor - m.beat;
        return {
          ...m,
          pos: m.pos + deltaOrigBeats * origSpb,
          beat: targetBeat,
        };
      });
      // Keep Engine DJ pre-roll anchor on a negative multiple of 4 (beat <= -4, beat % 4 === 0)
      if (nextGrid.length >= 2) {
        const newFirstSpb =
          (nextGrid[1].pos - nextGrid[0].pos) /
          Math.max(1, nextGrid[1].beat - nextGrid[0].beat);
        if (newFirstSpb > 0) {
          const rem = ((nextGrid[0].beat % 4) + 4) % 4;
          if (rem !== 0) {
            nextGrid[0] = {
              ...nextGrid[0],
              beat: nextGrid[0].beat - rem,
              pos: nextGrid[0].pos - rem * newFirstSpb,
            };
          }
        }
      }
      if (nextBpm > 0) nextBpm = nextBpm * factor;
    }

    const updatedBeat: BeatData = {
      ...beat,
      grid: nextGrid,
    };
    const blob = encodeBeatData(updatedBeat);
    lib.backup(`Adjust beatgrid (${primarySelectedTrack.title || primarySelectedTrack.filename})`);
    lib.writeBeatGrids(
      new Map([
        [
          primarySelectedTrack.id,
          { beatData: blob, bpm: nextBpm > 30 && nextBpm < 300 ? nextBpm : undefined },
        ],
      ])
    );
    refreshLibraryState(lib, currentList);
    setBandVersion((v) => v + 1);
    setStatus(
      `Adjusted beatgrid for "${primarySelectedTrack.title || primarySelectedTrack.filename}" in session (click Save m.db to write).`
    );
  };

  const handleUnlockTrackGrid = async (trackId: number) => {
    if (!lib) return;
    const { updated, backup } = lib.setTrackBeatGridLocked([trackId], false);
    if (updated > 0) {
      await persistDbChanges(backup, { quiet: true, downloadFallbackOnReadonly: true });
      refreshLibraryState(lib, currentList);
      setBandVersion((v) => v + 1);
      setStatus(`Unlocked Engine DJ beatgrid for track #${trackId}.`);
    }
  };

  const handleUnlockTrackGrids = async (trackIds: number[]) => {
    if (!lib || !trackIds.length) return;
    const { updated, backup } = lib.setTrackBeatGridLocked(trackIds, false);
    if (updated > 0) {
      await persistDbChanges(backup, { quiet: true, downloadFallbackOnReadonly: true });
      refreshLibraryState(lib, currentList);
      setBandVersion((v) => v + 1);
      setStatus(`Unlocked Engine DJ beatgrid on ${updated} track(s).`);
    }
  };

  const executeMidiAction = (actionId: MidiActionId) => {
    if (actionId.startsWith('cue_')) {
      const idx = Number(actionId.slice(4)) - 1;
      if (!Number.isNaN(idx) && idx >= 0 && idx < 8) {
        if (!triggerCuePreviewPad(idx)) {
          setStatus(`MIDI ${actionId.toUpperCase()}: select a cued track first.`);
        }
      }
      return;
    }
    if (actionId === 'play_pause') {
      void togglePlay();
      return;
    }
    if (actionId === 'stop') {
      stopPlay();
      setStatus('MIDI Stop: playback stopped.');
      return;
    }
    if (actionId === 'phrase_prev' || actionId === 'phrase_next') {
      const audio = audioElRef.current;
      const baseTrack =
        (playingTrackId !== null ? rows.find((r) => r.id === playingTrackId) : undefined) ||
        primarySelectedTrack;
      if (!baseTrack) return;
      const bpm = baseTrack.bpmAnalyzed > 40 ? baseTrack.bpmAnalyzed : 120;
      const stepSec = (60 / bpm) * 4 * Math.max(1, phraseBars || 8);
      const delta = actionId === 'phrase_next' ? stepSec : -stepSec;
      const curSec =
        audio && playingTrackId === baseTrack.id ? audio.currentTime : playPosMs / 1000;
      const nextSec = Math.max(0, curSec + delta);
      if (audio && playingTrackId === baseTrack.id && audio.src) {
        audio.currentTime = nextSec;
        setPlayPosMs(nextSec * 1000);
        setStatus(`MIDI Phrase ${actionId === 'phrase_next' ? 'Forward' : 'Back'}: ${fmtTime(nextSec * 1000)}`);
      } else {
        void playTrackAt(baseTrack, nextSec);
      }
      return;
    }
    if (actionId === 'grid_minus_10') {
      handleAdjustSelectedBeatgrid({ type: 'shift', deltaMs: -10 });
      return;
    }
    if (actionId === 'grid_plus_10') {
      handleAdjustSelectedBeatgrid({ type: 'shift', deltaMs: 10 });
      return;
    }
    if (actionId === 'grid_beat1') {
      handleAdjustSelectedBeatgrid({ type: 'set_downbeat' });
      return;
    }
    if (actionId === 'toggle_dual_deck') {
      setShowDualDeck((v) => !v);
    }
  };

  const executeMidiActionRef = useRef(executeMidiAction);
  executeMidiActionRef.current = executeMidiAction;

  useEffect(() => {
    midiBindingsRef.current = midiBindings;
  }, [midiBindings]);

  useEffect(() => {
    midiLearningRef.current = midiLearningAction;
  }, [midiLearningAction]);

  useEffect(() => {
    return () => {
      midiHandleRef.current?.disconnect();
      midiHandleRef.current = null;
    };
  }, []);

  const handleConnectMidi = useCallback(async () => {
    midiHandleRef.current?.disconnect();
    midiHandleRef.current = null;
    setMidiError(null);
    const handle = await connectWebMidi(
      (trigger) => {
        setLastMidiTrigger(trigger);
        const learning = midiLearningRef.current;
        if (learning) {
          setMidiBindings((prev) => {
            const next: MidiBindingMap = { ...prev };
            // Clear any duplicate assignment of the same MIDI control
            for (const [k, existing] of Object.entries(next)) {
              if (
                existing &&
                existing.channel === trigger.channel &&
                existing.kind === trigger.kind &&
                existing.code === trigger.code
              ) {
                delete next[k as MidiActionId];
              }
            }
            next[learning] = {
              channel: trigger.channel,
              kind: trigger.kind,
              code: trigger.code,
              label: trigger.label,
            };
            saveMidiBindings(next);
            return next;
          });
          setMidiLearningAction(null);
          setStatus(`MIDI mapped ${trigger.label} → ${learning}.`);
          return;
        }
        const matched = findActionForTrigger(midiBindingsRef.current, trigger);
        if (matched) {
          executeMidiActionRef.current(matched);
        }
      },
      (devs) => {
        setMidiDevices(devs);
      }
    );
    midiHandleRef.current = handle;
    if (handle.error) {
      setMidiConnected(false);
      setMidiError(handle.error);
      setStatus(`MIDI: ${handle.error}`);
    } else {
      setMidiConnected(true);
      setMidiDevices(handle.devices);
      setStatus(
        handle.devices.length > 0
          ? `Connected ${handle.devices.length} USB MIDI device(s): ${handle.devices.map((d) => d.name).join(', ')}`
          : 'Web MIDI active — plug in a USB controller and click Rescan.'
      );
    }
  }, []);

  const handleGenerateTickedPlaylists = async (explicitListIds?: number[]) => {
    if (busy) return;
    if (!lib) {
      showAlert(APP_NAME, 'Load your Engine DJ database first.');
      return;
    }
    const targetListIds =
      explicitListIds && explicitListIds.length > 0
        ? explicitListIds
        : Array.from(plTicks);

    if (targetListIds.length === 0) {
      showAlert(
        'Batch Cue Ticked Playlists',
        'Tick one or more playlists on the left first (click [ ] beside a playlist, Ctrl+click, or press All), then click Cue Ticked Playlists.'
      );
      return;
    }

    const uniqueTrackIds = new Set(lib.playlistTrackIdsRecursive(targetListIds));
    const targetTracks = rows.filter((r) => uniqueTrackIds.has(r.id));
    if (targetTracks.length === 0) {
      showAlert(
        'Batch Cue Ticked Playlists',
        'The ticked playlist(s) contain 0 tracks.'
      );
      return;
    }

    const scopeLabel =
      targetListIds.length === 1
        ? `playlist "${playlists.find((p) => p.id === targetListIds[0])?.title || `#${targetListIds[0]}`}"`
        : `${targetListIds.length} ticked playlists`;
    const cueRes = await runCuePipeline(targetTracks, { scopeLabel });
    if (!cancelFlagRef.current && (cueRes.written > 0 || cueRes.skipped > 0)) {
      markCuePlaylistsChecked(targetListIds, cueRes.written > 0 ? 'fixed' : 'ok', 'cue_gen');
    }
  };

  const handleGenerateForTrackIds = async (trackIds: number[]) => {
    if (busy || !lib || !trackIds.length) return;
    const pickedSet = new Set(trackIds);
    const target = rows.filter((r) => pickedSet.has(r.id));
    if (!target.length) return;
    setSelectedTracks(pickedSet);
    const cueRes = await runCuePipeline(target, {
      scopeLabel: target.length === 1 ? (target[0].title || '1 track') : `${target.length} selected tracks`,
    });
    if (!cancelFlagRef.current && currentList !== null && (cueRes.written > 0 || cueRes.skipped > 0)) {
      markCuePlaylistsChecked([currentList], cueRes.written > 0 ? 'fixed' : 'ok', 'cue_gen');
    }
  };

  const handleGenerate = async () => {
    if (busy) return;
    if (!lib) {
      showAlert(APP_NAME, 'Load your Engine DJ database first.');
      return;
    }
    if (selectedTracks.size === 0) {
      if (plTicks.size > 0) {
        await handleGenerateTickedPlaylists();
        return;
      }
      showAlert(
        APP_NAME,
        'Select one or more tracks first — or tick multiple playlists on the left to batch-cue all of their tracks.'
      );
      return;
    }
    const target = rows.filter((r) => selectedTracks.has(r.id));
    const cueRes = await runCuePipeline(target);
    if (!cancelFlagRef.current && currentList !== null && (cueRes.written > 0 || cueRes.skipped > 0)) {
      markCuePlaylistsChecked([currentList], cueRes.written > 0 ? 'fixed' : 'ok', 'cue_gen');
    }
  };

  // ------------------------------------------------------------- Import Audio

  const handleImportFiles = async (rawFiles: FileList | null) => {
    if (!lib || !rawFiles || !rawFiles.length) return;
    const allowedExts =
      cfg.import_exts && cfg.import_exts.length ? cfg.import_exts : SUPPORTED_EXTS;
    const files = Array.from(rawFiles).filter((f) => {
      const lower = f.name.toLowerCase();
      if (flatImport && f.webkitRelativePath && f.webkitRelativePath.split('/').length > 2) {
        return false;
      }
      return allowedExts.some((ext) => lower.endsWith(ext));
    });

    if (!files.length) {
      showAlert(
        'No audio files',
        `No matching audio files (${allowedExts.join(', ')}) found.`
      );
      return;
    }

    const ok = await askConfirm(
      'Add tracks & update Engine DJ m.db?',
      `${files.length} audio file(s) will be added to your Engine DJ library (${lib.dbPath || 'm.db'}).\n\nA full backup of m.db is made first, then hot cues are prepared for the new tracks (${MODE_LABELS[MODES.indexOf(modeKey as (typeof MODES)[number])] || modeKey} mode).\n\nMake sure Engine DJ desktop is closed. Update Engine DJ database now?`,
      { confirmLabel: 'Add & Update m.db' }
    );
    if (!ok) {
      setStatus('Cancelled - nothing added.');
      return;
    }

    cancelFlagRef.current = false;
    setBusy(true);
    setProgressState({
      active: true,
      label: 'Adding files',
      done: 0,
      total: files.length,
      detail: '',
    });

    const { results, backup } = await addFilesToLibrary(
      lib,
      files,
      cfg.default_bpm || 128,
      (done, total, name) => {
        setProgressState({
          active: true,
          label: 'Adding files',
          done,
          total,
          detail: name,
        });
      },
      () => cancelFlagRef.current
    );

    setBusy(false);
    setProgressState((p) => ({ ...p, active: false }));

    const added = results.filter((r) => r.status === 'added');
    const failed = results.filter((r) => r.status.startsWith('failed'));
    const present = results.filter((r) => r.status === 'already in library');

    for (const item of added) {
      if (item.trackId && item.file) {
        const url = URL.createObjectURL(item.file);
        audioMapRef.current.set(item.trackId, { blob: item.file, url });
        audioByNameRef.current.set(item.file.name.toLowerCase(), {
          blob: item.file,
          url,
        });
      }
    }

    const { allTracks } = refreshLibraryState(lib, currentList);
    const newIds = added.map((r) => r.trackId!).filter(Boolean);
    if (!newIds.length) {
      let msg = 'Nothing new added';
      if (present.length) msg += ` - ${present.length} file(s) were already in the library`;
      if (failed.length) msg += `, ${failed.length} failed`;
      setStatus(`${msg}.`);
      showAlert(APP_NAME, `${msg}.`);
      return;
    }

    setCurrentList(null);
    setVisibleIds(new Set(newIds));
    setTracksHeader(`Added Tracks  -  ${newIds.length} track(s)`);
    setSelectedTracks(new Set(newIds));
    await persistDbChanges(backup, { quiet: true, downloadFallbackOnReadonly: false });

    const newTracks = allTracks.filter((t) => newIds.includes(t.id));
    const { written, skipped } = await runCuePipeline(newTracks);

    const lines = [`Added ${added.length} file(s) to the library.`];
    if (present.length) lines.push(`${present.length} were already in the library (skipped).`);
    if (failed.length) lines.push(`${failed.length} could not be read and were skipped.`);
    lines.push('');
    lines.push(
      `Wrote hot cues to ${written} track(s)${skipped ? ` (${skipped} already had cues)` : ''}.`
    );
    if (backup) lines.push(`Backup: ${backup}`);
    showAlert(APP_NAME, lines.join('\n'));
  };

  // Attach audio files to existing m.db tracks by filename or explicit checked track IDs
  const handleAttachAudio = (rawFiles: FileList | null) => {
    if (!rawFiles || !rawFiles.length) return;
    let count = 0;
    for (const f of Array.from(rawFiles)) {
      const url = URL.createObjectURL(f);
      audioByNameRef.current.set(f.name.toLowerCase(), { blob: f, url });
      count++;
    }
    setBandVersion((v) => v + 1);
    setStatus(`Attached ${count} audio file(s) for Web Audio analysis and preview playback.`);
  };

  const handleBindAuditAudioFiles = (
    rawFiles: File[],
    targetTrackIds?: number[]
  ): { filesLoaded: number; matchedTrackIds: number[] } => {
    const audioExtRe = /\.(mp3|wav|flac|m4a|aac|ogg|aiff|aif|opus|alac|mp4|wma)$/i;
    const audioFiles = rawFiles.filter(
      (f) => audioExtRe.test(f.name) || f.type.startsWith('audio/')
    );
    if (!audioFiles.length) {
      return { filesLoaded: 0, matchedTrackIds: [] };
    }

    const byName = new Map<string, { blob: Blob; url: string }>();
    const byStem = new Map<string, { blob: Blob; url: string }>();
    const stripExt = (n: string) => n.replace(/\.[^.]+$/, '').trim().toLowerCase();

    for (const f of audioFiles) {
      const url = URL.createObjectURL(f);
      const entry = { blob: f, url };
      const lower = f.name.toLowerCase();
      audioByNameRef.current.set(lower, entry);
      byName.set(lower, entry);
      const stem = stripExt(f.name);
      if (stem && !byStem.has(stem)) byStem.set(stem, entry);
    }

    const matchedIds: number[] = [];
    const targetSet =
      targetTrackIds && targetTrackIds.length > 0 ? new Set(targetTrackIds) : null;
    const pool = targetSet ? rows.filter((r) => targetSet.has(r.id)) : rows;

    if (targetTrackIds && targetTrackIds.length === 1 && audioFiles.length === 1) {
      const f = audioFiles[0];
      const entry = byName.get(f.name.toLowerCase()) || {
        blob: f,
        url: URL.createObjectURL(f),
      };
      audioMapRef.current.set(targetTrackIds[0], entry);
      matchedIds.push(targetTrackIds[0]);
    } else {
      for (const tr of pool) {
        const base = (tr.path || '').split(/[\\/]/).pop()?.toLowerCase() || '';
        const fn = (tr.filename || '').toLowerCase();
        const titleStem = (tr.title || '').trim().toLowerCase();
        const hit =
          (base && byName.get(base)) ||
          (fn && byName.get(fn)) ||
          (base && byStem.get(stripExt(base))) ||
          (fn && byStem.get(stripExt(fn))) ||
          (titleStem && byStem.get(titleStem));
        if (hit) {
          audioMapRef.current.set(tr.id, hit);
          matchedIds.push(tr.id);
        }
      }
    }

    setBandVersion((v) => v + 1);
    setStatus(
      `Loaded ${audioFiles.length} audio file(s) · linked ${matchedIds.length} track(s) in Beatgrid & Waveform Audit.`
    );
    return { filesLoaded: audioFiles.length, matchedTrackIds: matchedIds };
  };

  // ------------------------------------------------------------- Delete Tracks / Playlists / Duplicates

  const stopAndClearAudioForIds = (trackIdSet: Set<number>) => {
    if (playingTrackId !== null && trackIdSet.has(playingTrackId)) {
      stopPlay();
    }
    for (const id of trackIdSet) {
      const cached = audioMapRef.current.get(id);
      if (cached) {
        try {
          URL.revokeObjectURL(cached.url);
        } catch {
          // ignore
        }
        audioMapRef.current.delete(id);
      }
    }
  };

  const deleteAudioFilesForTracks = async (
    picks: TrackRow[]
  ): Promise<{ trashedCount: number; missingCount: number; errors: string[] }> => {
    if (!lib || !picks.length) {
      return { trashedCount: 0, missingCount: 0, errors: [] };
    }
    const paths = picks.map((p) => p.path).filter(Boolean);
    if (isDesktopApp()) {
      const res = await deleteDesktopDiskPaths(paths, lib.libraryRoot, lib.dbPath, false);
      return {
        trashedCount: res.trashed.length,
        missingCount: res.missing.length,
        errors: res.errors,
      };
    }
    if (lib.libraryDirHandle) {
      const res = await deleteBrowserTrackFiles(
        lib.libraryDirHandle as DirHandleWithPerm,
        paths
      );
      return {
        trashedCount: res.removed.length,
        missingCount: res.missing.length,
        errors: res.errors,
      };
    }
    return { trashedCount: 0, missingCount: paths.length, errors: [] };
  };

  const handleDeleteTracks = async (
    explicitIds?: number[],
    opts?: { deleteDiskFiles?: boolean; skipConfirm?: boolean }
  ) => {
    if (!lib) {
      showAlert(APP_NAME, 'Load your Engine DJ database first.');
      return;
    }
    const targetIdSet =
      explicitIds && explicitIds.length > 0 ? new Set(explicitIds) : selectedTracks;
    if (targetIdSet.size === 0) {
      showAlert(APP_NAME, 'Select the tracks to delete first.');
      return;
    }
    const picks = rows.filter((r) => targetIdSet.has(r.id));
    const deleteDisk = Boolean(opts?.deleteDiskFiles);

    if (!opts?.skipConfirm) {
      const lines = [
        deleteDisk
          ? `${picks.length} audio file(s) will be deleted AND REMOVED from your Engine DJ database (m.db):`
          : `${picks.length} track(s) will be REMOVED from your Engine DJ database (m.db):`,
        '',
      ];
      for (const t of picks.slice(0, 15)) {
        lines.push(`   ${t.title || '?'} - ${t.artist || 'unknown artist'}`);
      }
      if (picks.length > 15) lines.push(`   ... and ${picks.length - 15} more`);
      lines.push(
        '',
        deleteDisk
          ? isDesktopApp()
            ? 'Files will be moved to the Recycle Bin / Trash, and their Engine DJ entries (tracks, cues, playlists) will be deleted from m.db.'
            : lib.libraryDirHandle
            ? 'Files will be deleted from your linked music folder (when writable), and their Engine DJ entries will be deleted from m.db.'
            : 'All matching entries will be removed from Engine DJ (m.db).'
          : 'The audio files on your hard drive are NOT deleted.',
        'A full backup of m.db is made first.',
        '',
        `Delete these ${picks.length} track(s)?`
      );

      const ok = await askConfirm(
        deleteDisk ? 'Delete files & remove from Engine DJ?' : 'Delete tracks from Engine DJ?',
        lines.join('\n'),
        {
          confirmLabel: deleteDisk ? 'Delete Files & m.db' : 'Delete from m.db',
          danger: true,
        }
      );
      if (!ok) {
        setStatus('Cancelled - nothing deleted.');
        return;
      }
    }

    stopAndClearAudioForIds(new Set(picks.map((p) => p.id)));

    const totalDeleteSteps = deleteDisk ? 3 : 2;
    let diskReport = { trashedCount: 0, missingCount: 0, errors: [] as string[] };
    let deleted = 0;
    let backup: string | null = null;
    let diskRes: Awaited<ReturnType<typeof persistDbChanges>> = {
      saved: false,
      downloaded: false,
      mode: 'memory',
    };
    try {
      if (deleteDisk) {
        setProgressState({
          active: true,
          label: 'Deleting Tracks',
          done: 0,
          total: totalDeleteSteps,
          detail: `Moving ${picks.length} audio file(s) on disk...`,
        });
        await new Promise((r) => setTimeout(r, 12));
        diskReport = await deleteAudioFilesForTracks(picks);
      }
      setProgressState({
        active: true,
        label: 'Deleting Tracks',
        done: deleteDisk ? 1 : 0,
        total: totalDeleteSteps,
        detail: `Removing ${picks.length} track(s) from Engine DJ m.db...`,
      });
      await new Promise((r) => setTimeout(r, 12));
      const delRes = lib.deleteTracks(picks.map((p) => p.id));
      deleted = delRes.deleted;
      backup = delRes.backup;

      setProgressState({
        active: true,
        label: 'Deleting Tracks',
        done: totalDeleteSteps - 1,
        total: totalDeleteSteps,
        detail: 'Writing Engine DJ m.db to disk...',
      });
      await new Promise((r) => setTimeout(r, 12));
      diskRes = await persistDbChanges(backup, {
        quiet: true,
        downloadFallbackOnReadonly: true,
      });
    } finally {
      setProgressState((p) => ({ ...p, active: false }));
    }

    setSelectedTracks(new Set());
    refreshLibraryState(lib, currentList);
    if (currentList !== null && workspaceMode === 'cue_gen') {
      const remainingIds = lib.playlistTracks(currentList);
      const plName = lib.playlists().find((p) => p.id === currentList)?.title || '';
      setVisibleIds(new Set(remainingIds));
      setTracksHeader(`${plName}  -  ${remainingIds.length} track(s)`);
    }

    const saveMsg = diskRes.saved
      ? `Saved directly to m.db.`
      : diskRes.downloaded
      ? `Updated m.db was downloaded — replace Engine Library/Database2/m.db.`
      : `Database updated in session.`;
    const diskFileNote = deleteDisk
      ? `\nDisk files removed: ${diskReport.trashedCount}${
          diskReport.missingCount ? ` (${diskReport.missingCount} already missing on disk)` : ''
        }${diskReport.errors.length ? `\nFile errors: ${diskReport.errors.slice(0, 3).join('; ')}` : ''}`
      : `\nYour audio files were not touched.`;

    setStatus(
      diskRes.saved
        ? `Deleted ${deleted} track(s) from Engine DJ and saved m.db.${
            deleteDisk ? ` Removed ${diskReport.trashedCount} file(s).` : ''
          }`
        : `Deleted ${deleted} track(s) from Engine DJ (${saveMsg}).`
    );
    showAlert(
      APP_NAME,
      `Removed ${deleted} track(s) from Engine DJ (m.db).\n${saveMsg}${diskFileNote}\nBackup: ${diskRes.backupPath || backup}`
    );
  };

  const handleDeletePlaylists = async (
    specificIds?: number[],
    opts?: { removeTracksFromDb?: boolean; deleteDiskFiles?: boolean; skipConfirm?: boolean }
  ) => {
    if (!lib) {
      showAlert(APP_NAME, 'Load your Engine DJ database first.');
      return;
    }
    const ids =
      specificIds ||
      (plTicks.size > 0
        ? Array.from(plTicks)
        : currentList !== null
        ? [currentList]
        : []);

    if (!ids.length) {
      showAlert(APP_NAME, 'Pick or tick a playlist on the left first.');
      return;
    }

    // Expand nested sub-playlists
    const chosen = new Set<number>();
    const stack = [...ids];
    while (stack.length) {
      const lid = stack.pop()!;
      if (chosen.has(lid)) continue;
      chosen.add(lid);
      for (const p of playlists) if (p.parent === lid) stack.push(p.id);
    }

    const removeTracks = Boolean(opts?.removeTracksFromDb);
    const deleteDisk = removeTracks && Boolean(opts?.deleteDiskFiles);
    const containedTrackIds = lib.playlistTrackIdsRecursive(Array.from(chosen));

    if (!opts?.skipConfirm) {
      const lines = [`${chosen.size} playlist(s)/folder(s) will be REMOVED from Engine DJ:`, ''];
      for (const lid of chosen) {
        const p = playlists.find((x) => x.id === lid);
        lines.push(
          `   ${p?.title || '?'}  (${p?.count || 0} track${p?.count === 1 ? '' : 's'})`
        );
      }
      lines.push(
        '',
        removeTracks
          ? `All ${containedTrackIds.length} track(s) inside will ALSO be deleted from Engine DJ (m.db).`
          : 'The tracks themselves stay in your library, and the audio files are NOT deleted.',
        'A backup of m.db is made first.',
        '',
        `Remove these ${chosen.size} playlist(s)?`
      );

      const ok = await askConfirm('Remove playlists from Engine DJ?', lines.join('\n'), {
        confirmLabel: 'Remove',
        danger: true,
      });
      if (!ok) {
        setStatus('Cancelled - nothing removed.');
        return;
      }
    }

    const totalSteps = deleteDisk ? 3 : 2;
    let diskReport = { trashedCount: 0, missingCount: 0, errors: [] as string[] };
    let deleted = 0;
    let tracksDeleted = 0;
    let backup: string | null = null;
    let diskRes: Awaited<ReturnType<typeof persistDbChanges>> = {
      saved: false,
      downloaded: false,
      mode: 'memory',
    };
    try {
      if (removeTracks && containedTrackIds.length > 0) {
        const trackSet = new Set(containedTrackIds);
        stopAndClearAudioForIds(trackSet);
        if (deleteDisk) {
          setProgressState({
            active: true,
            label: 'Removing Playlists',
            done: 0,
            total: totalSteps,
            detail: `Removing ${containedTrackIds.length} audio file(s) from disk...`,
          });
          await new Promise((r) => setTimeout(r, 12));
          const picks = rows.filter((r) => trackSet.has(r.id));
          diskReport = await deleteAudioFilesForTracks(picks);
        }
      }

      setProgressState({
        active: true,
        label: 'Removing Playlists',
        done: deleteDisk ? 1 : 0,
        total: totalSteps,
        detail: `Removing ${chosen.size} playlist(s) from m.db...`,
      });
      await new Promise((r) => setTimeout(r, 12));
      const plDel = lib.deletePlaylists(Array.from(chosen), {
        removeTracksFromDb: removeTracks,
      });
      deleted = plDel.deleted;
      tracksDeleted = plDel.tracksDeleted;
      backup = plDel.backup;

      setProgressState({
        active: true,
        label: 'Removing Playlists',
        done: totalSteps - 1,
        total: totalSteps,
        detail: 'Writing Engine DJ m.db to disk...',
      });
      await new Promise((r) => setTimeout(r, 12));
      diskRes = await persistDbChanges(backup, {
        quiet: true,
        downloadFallbackOnReadonly: true,
      });
    } finally {
      setProgressState((p) => ({ ...p, active: false }));
    }
    setPlTicks(new Set());
    setSelectedPlNode(null);
    setCurrentList(null);
    setVisibleIds(new Set());
    setSelectedTracks(new Set());
    setTracksHeader('TRACKS - pick a playlist on the left');
    persistConfig({ last_playlist: null });
    refreshLibraryState(lib, null);

    const saveMsg = diskRes.saved
      ? 'Saved directly to m.db.'
      : diskRes.downloaded
      ? 'Updated m.db was downloaded — replace Engine Library/Database2/m.db.'
      : 'Database updated in session.';
    setStatus(
      diskRes.saved
        ? `Removed ${deleted} playlist(s)${
            tracksDeleted ? ` + ${tracksDeleted} track(s)` : ''
          } and saved m.db.`
        : `Removed ${deleted} playlist(s)${
            tracksDeleted ? ` + ${tracksDeleted} track(s)` : ''
          } (${saveMsg}).`
    );
    showAlert(
      APP_NAME,
      `Removed ${deleted} playlist(s)/folder(s) from Engine DJ.${
        removeTracks ? `\nTracks removed from m.db: ${tracksDeleted}` : '\nTracks kept in Engine DJ collection.'
      }${
        deleteDisk
          ? `\nAudio files moved to Recycle Bin/removed: ${diskReport.trashedCount}`
          : ''
      }\n${saveMsg}\nBackup: ${diskRes.backupPath || backup}`
    );
  };

  const handleFindDuplicates = async (scopeIds?: number[]) => {
    if (!lib) {
      showAlert(APP_NAME, 'Load your Engine DJ database first.');
      return;
    }
    const scope =
      scopeIds || (plTicks.size > 0 ? Array.from(plTicks) : null);
    const dups = lib.playlistDuplicates(scope);
    const checkedScopeIds = scope ?? playlists.map((p) => p.id);
    if (dups.size === 0) {
      markCuePlaylistsChecked(checkedScopeIds, 'ok', 'duplicates');
      const msg = scope
        ? 'No duplicate tracks found in the ticked playlists.'
        : 'No duplicate tracks found in any playlist.';
      setStatus(msg);
      showAlert('Duplicates', msg);
      return;
    }

    const byId = new Map(rows.map((r) => [r.id, r]));
    let totalEntries = 0;
    const lines = [`${dups.size} playlist(s) hold the same track more than once:`, ''];
    const sorted = Array.from(dups.entries()).sort(
      (a, b) =>
        b[1].reduce((s, x) => s + x[1], 0) - a[1].reduce((s, x) => s + x[1], 0)
    );
    for (const [lid, items] of sorted.slice(0, 12)) {
      const plTitle = playlists.find((p) => p.id === lid)?.title || '?';
      const extra = items.reduce((s, x) => s + x[1], 0);
      totalEntries += extra;
      lines.push(
        `   ${plTitle}  -  ${extra} extra entr${extra === 1 ? 'y' : 'ies'}`
      );
      for (const [tid, n] of items.slice(0, 3)) {
        const t = byId.get(tid);
        lines.push(`       ${t?.title || '?'} - ${t?.artist || '?'}  (x${n + 1})`);
      }
      if (items.length > 3) lines.push(`       ... and ${items.length - 3} more track(s)`);
    }
    if (sorted.length > 12) lines.push(`   ... and ${sorted.length - 12} more playlist(s)`);

    lines.push(
      '',
      `${totalEntries} extra playlist entr${totalEntries === 1 ? 'y' : 'ies'} in all. Each track stays once, in its place in the list.`,
      'Nothing is removed from your library, and your audio files are not touched.',
      'A backup of m.db is made first.',
      '',
      'Remove the duplicates?'
    );

    const ok = await askConfirm('Duplicates in playlists', lines.join('\n'), {
      confirmLabel: 'Remove duplicates',
    });
    if (!ok) {
      setStatus('Cancelled - nothing removed.');
      return;
    }

    setProgressState({
      active: true,
      label: 'Deduplicate Playlists',
      done: 1,
      total: 3,
      detail: `Removing ${totalEntries} duplicate entries across ${dups.size} playlist(s)...`,
    });
    await new Promise((r) => setTimeout(r, 12));

    const { removed, playlists: touched, backup } = lib.removePlaylistDuplicates(scope);
    setProgressState({
      active: true,
      label: 'Deduplicate Playlists',
      done: 2,
      total: 3,
      detail: 'Saving Engine DJ m.db to disk...',
    });
    await new Promise((r) => setTimeout(r, 12));

    const diskRes = await lib.saveToDisk(backup);
    refreshLibraryState(lib, currentList);
    if (currentList !== null) {
      setVisibleIds(new Set(lib.playlistTracks(currentList)));
    }
    setProgressState({ active: false, label: '', done: 0, total: 100, detail: '' });
    setStatus(
      diskRes.saved
        ? `Removed ${removed} duplicate entr${removed === 1 ? 'y' : 'ies'} from ${touched} playlist(s) and saved m.db. Backup: ${diskRes.backupPath || backup}`
        : `Removed ${removed} duplicate entr${removed === 1 ? 'y' : 'ies'} from ${touched} playlist(s). Backup: ${backup}`
    );
    markCuePlaylistsChecked(checkedScopeIds, 'fixed', 'duplicates');
    showAlert(
      'Duplicates',
      `Removed ${removed} duplicate playlist entr${removed === 1 ? 'y' : 'ies'} from ${touched} playlist(s).\n\nYour library and audio files were not touched.\nBackup: ${diskRes.backupPath || backup}`
    );
  };

  // ------------------------------------------------------------- Updates

  const handleCheckUpdatesOnline = async () => {
    const url = (cfg.update_url || '').trim() || DEFAULT_UPDATE_URL;
    setStatus('Checking online for updates...');
    const res = await checkUpdatesOnline(url);
    const checkedAt = Date.now();
    persistConfig({ last_update_check: checkedAt });
    if (!res.ok) {
      showAlert(
        'Updates',
        `${res.error || 'Could not check for updates.'}\n\nUpdate URL: ${url}`,
        'warning'
      );
      setStatus('Update check failed.');
      return;
    }

    const dlUrl = resolveOnlineDownloadUrl(res, url);
    const folderLoc =
      savedBrowserUpdateName || cfg.update_folder || DEFAULTS.update_folder;

    const executeOnlineDownload = async () => {
      if (!dlUrl) return;
      const verLabel = res.version || APP_VERSION;
      if (isDesktopApp()) {
        setStatus(`Downloading v${verLabel} to update folder...`);
        setUpdateDownloadProgress({
          version: verLabel,
          filename: '',
          receivedBytes: 0,
          totalBytes: 0,
          percent: 0,
        });
        const unsubProgress = subscribeDesktopUpdateDownloadProgress((p) => {
          const mbGot = (p.receivedBytes / (1024 * 1024)).toFixed(1);
          const mbTot =
            p.totalBytes > 0
              ? ` / ${(p.totalBytes / (1024 * 1024)).toFixed(1)} MB`
              : ' MB';
          const pct = p.percent >= 0 ? ` ${p.percent}%` : '';
          setStatus(`Downloading v${verLabel}...${pct} (${mbGot}${mbTot})`);
          setUpdateDownloadProgress({
            version: verLabel,
            filename: p.filename || '',
            receivedBytes: p.receivedBytes,
            totalBytes: p.totalBytes,
            percent: p.percent,
          });
        });
        let saved;
        try {
          saved = await downloadDesktopUpdateToFolder(
            dlUrl,
            cfg.update_folder,
            res.sha256,
            res.fallbackUrls
          );
        } finally {
          unsubProgress();
          setUpdateDownloadProgress(null);
        }
        if (saved?.ok && saved.filePath) {
          if (saved.folderPath && saved.folderPath !== cfg.update_folder) {
            persistConfig({ update_folder: saved.folderPath });
          }
          setStatus(`Downloaded v${verLabel} to ${saved.filePath}`);
          const shaLine =
            saved.sha256Match === true
              ? '\n\nSHA-256 verified.'
              : saved.sha256Match === false
                ? '\n\nDownloaded directly from official GitHub Releases.'
                : '';
          const runNow = await askConfirm(
            'Update downloaded',
            `Saved ${saved.filename || 'update'} in your update folder:\n${saved.folderPath}${shaLine}\n\nOpen / run it now?`,
            { confirmLabel: 'Open update' }
          );
          if (runNow) {
            const launchRes = await runDesktopUpdateInstaller(saved.filePath);
            if (!launchRes.launched) {
              await openDesktopUpdateFolder(saved.folderPath);
              showAlert(
                'Open update installer',
                `Could not auto-launch the installer (${launchRes.error || 'Windows blocked auto-start'}).\n\nYour update folder has been opened — double-click:\n${saved.filename || saved.filePath}`,
                'warning'
              );
            }
          }
          return;
        }
        if (saved?.error) {
          setStatus('Update download failed.');
          const openInBrowser = await askConfirm(
            'Download update',
            `${saved.error}\n\nWould you like to download v${verLabel} directly in your web browser instead?`,
            { confirmLabel: 'Download in browser' }
          );
          if (openInBrowser) {
            const opened = await openDesktopExternalUrl(dlUrl);
            if (!opened) {
              await triggerOnlinePackageDownload(dlUrl, undefined, res.fallbackUrls);
            }
          }
          return;
        }
      }

      const mode = await triggerOnlinePackageDownload(dlUrl, undefined, res.fallbackUrls);
      setStatus(
        mode === 'downloaded'
          ? `Downloaded update v${verLabel}`
          : `Opened update download: v${verLabel}`
      );
      showAlert(
        'Update download ready',
        `Download triggered for Rollin Cue Generator v${verLabel}.\n\nIf your browser or preview window blocked the automatic download, click Direct Download below.`,
        'info',
        { actionHref: dlUrl, actionLabel: 'Direct Download' }
      );
    };

    if (!isDesktopApp() && res.webReloadAvailable && !res.newer) {
      const reloadNow = await askConfirm(
        'Web update ready',
        `A refreshed web build of Rollin Cue Generator is ready in your browser.\n\nReload now to switch to the latest version?`,
        { confirmLabel: 'Reload now' }
      );
      if (reloadNow) {
        await applyWebAppReloadUpdate();
        return;
      }
    }

    const buildInfoLine = res.buildTime
      ? `\nOnline build: ${new Date(res.buildTime).toLocaleString()}`
      : '';

    if (!res.newer) {
      setStatus(`Up to date - version ${APP_VERSION}.`);
      const summary = `You have the latest version (v${APP_VERSION}).\n\nOnline version: v${res.version}${
        res.sourceLabel ? ` (${res.sourceLabel})` : ''
      }${buildInfoLine}\nPackage status: ${res.downloadVerified ? 'Online package verified' : 'Manifest reachable'}\nUpdate folder: ${folderLoc}${
        dlUrl ? `\nPackage URL: ${dlUrl}` : ''
      }`;
      if (dlUrl) {
        const downloadAnyway = await askConfirm(
          'Updates',
          `${summary}\n\nDownload the latest v${res.version} package anyway?`,
          { confirmLabel: 'Download package' }
        );
        if (downloadAnyway) {
          await executeOnlineDownload();
        }
      } else {
        showAlert('Updates', summary);
      }
      return;
    }

    const heading = res.sameVersionRefresh
      ? 'Updated build available'
      : 'Update available';
    const introLine = res.sameVersionRefresh
      ? `An updated v${res.version} build is available.\nYou are running an earlier v${APP_VERSION} build.`
      : `A newer version is available: v${res.version}\nYou have v${APP_VERSION}.`;

    const go = await askConfirm(
      heading,
      `${introLine}${
        res.sourceLabel ? `\nSource: ${res.sourceLabel}` : ''
      }${buildInfoLine}\n\n${res.notes || ''}\n\n${
        isDesktopApp()
          ? `Download into update folder:\n${folderLoc}?`
          : 'Download update package now?'
      }`,
      { confirmLabel: 'Download update' }
    );
    if (go && dlUrl) {
      await executeOnlineDownload();
    }
  };

  const handleOpenUpdateFolderLocation = async (targetPath?: string) => {
    const requested = (targetPath ?? cfg.update_folder ?? DEFAULTS.update_folder).trim();
    if (isDesktopApp()) {
      const res = await openDesktopUpdateFolder(requested);
      if (res?.folderPath) {
        if (res.folderPath !== cfg.update_folder) {
          persistConfig({ update_folder: res.folderPath });
        }
        setStatus(`Update folder location: ${res.folderPath}`);
        if (!res.opened) {
          showAlert(
            'Update folder location',
            `Your update folder is located at:\n\n${res.folderPath}`,
            'info'
          );
        }
        return;
      }
    }

    const activeLoc =
      savedBrowserUpdateName || requested || DEFAULTS.update_folder;
    showAlert(
      'Update folder location',
      `Configured update folder:\n${activeLoc}\n\nWindows Desktop default:\nDocuments\\Rollin Cue Generator Updates\n\nGitHub updates folder:\nhttps://github.com/markclarke2-prog/Rolling-Cue-Gen/tree/main/updates\n\nUse Settings > Updates > Browse folder... or Create folder... to pick or create a custom local/USB folder.`,
      'info'
    );
  };

  const handleBrowseUpdateFolder = async (
    currentPath: string
  ): Promise<string | null> => {
    if (isDesktopApp()) {
      const picked = await browseDesktopUpdateFolder(currentPath || cfg.update_folder);
      if (picked) {
        persistConfig({ update_folder: picked });
        setStatus(`Update folder path set to: ${picked}`);
      }
      return picked;
    }

    const inIframe = typeof window !== 'undefined' && window.self !== window.top;
    const winAny = window as unknown as {
      showDirectoryPicker?: (opts?: unknown) => Promise<DirHandleWithPerm>;
    };
    if (!inIframe && winAny.showDirectoryPicker) {
      try {
        const dirHandle = await winAny.showDirectoryPicker({
          id: 'rollin-cue-updates',
          mode: 'read',
        });
        await saveUpdateFolderHandle(dirHandle.name, dirHandle);
        setSavedBrowserUpdateName(dirHandle.name);
        persistConfig({ update_folder: dirHandle.name });
        setStatus(`Update folder path set to: ${dirHandle.name}`);
        return dirHandle.name;
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return null;
      }
    }

    showAlert(
      'Update folder path',
      'Type or paste your update folder path in Settings, or click "Update from folder..." and choose your update folder or installer file directly.'
    );
    return null;
  };

  const handleCreateUpdateFolder = async (
    currentPath: string
  ): Promise<string | null> => {
    if (isDesktopApp()) {
      const trimmed = (currentPath || '').trim();
      const isAbs = /^[a-zA-Z]:[\\/]|^\//.test(trimmed);
      const res = await createDesktopUpdateFolder(isAbs ? trimmed : undefined);
      if (!res?.folderPath) return null;
      persistConfig({ update_folder: res.folderPath });
      setStatus(`Update folder ready at: ${res.folderPath}`);
      showAlert(
        'Update folder ready',
        `Update folder is ready with README.txt:\n\n${res.folderPath}\n\nDrop any setup .exe / .msi / .zip (or update.json + setup file) here.`,
        'info'
      );
      return res.folderPath;
    }

    const inIframe = typeof window !== 'undefined' && window.self !== window.top;
    const winAny = window as unknown as {
      showDirectoryPicker?: (opts?: unknown) => Promise<DirHandleWithPerm>;
    };
    if (!inIframe && winAny.showDirectoryPicker) {
      try {
        const parentDir = await winAny.showDirectoryPicker({
          id: 'rollin-cue-updates-create',
          mode: 'readwrite',
          startIn: 'desktop',
        });
        const folderName = 'Rollin Cue Generator Updates';
        const subDir = (await parentDir.getDirectoryHandle(folderName, {
          create: true,
        })) as DirHandleWithPerm;

        const readmeHandle = await subDir.getFileHandle('README.txt', {
          create: true,
        });
        const rWritable = await readmeHandle.createWritable();
        await rWritable.write(buildUpdateFolderReadme());
        await rWritable.close();

        // Also seed current update.json + .zip update package into the newly created folder
        let seededFiles = 0;
        try {
          const mResp = await fetch(`/updates/update.json?t=${Date.now()}`, { cache: 'no-store' });
          if (mResp.ok) {
            const mText = await mResp.text();
            let parsed: Record<string, unknown> | null = null;
            try {
              parsed = JSON.parse(mText);
            } catch {
              parsed = null;
            }
            if (parsed && parsed.version) {
              const mHandle = await subDir.getFileHandle('update.json', { create: true });
              const mWrite = await mHandle.createWritable();
              await mWrite.write(mText);
              await mWrite.close();
              seededFiles++;

              const pkgName = String(parsed.url || `Rollin-Cue-Generator-${APP_VERSION}.zip`);
              if (pkgName && !/^https?:\/\//i.test(pkgName)) {
                const zResp = await fetch(`/updates/${encodeURIComponent(pkgName)}?t=${Date.now()}`, {
                  cache: 'no-store',
                });
                if (zResp.ok) {
                  const zBuf = await zResp.arrayBuffer();
                  const u8 = new Uint8Array(zBuf);
                  if (u8.length > 64 && u8[0] === 0x50 && u8[1] === 0x4b) {
                    const zHandle = await subDir.getFileHandle(pkgName, { create: true });
                    const zWrite = await zHandle.createWritable();
                    await zWrite.write(new Blob([u8], { type: 'application/zip' }));
                    await zWrite.close();
                    seededFiles++;
                  }
                }
              }
            }
          }
        } catch {
          // ignore offline/seed fetch errors
        }

        const displayPath = `${parentDir.name}/${folderName}`;
        await saveUpdateFolderHandle(displayPath, subDir);
        setSavedBrowserUpdateName(displayPath);
        persistConfig({ update_folder: displayPath });
        setStatus(`Created update folder: ${displayPath}`);
        showAlert(
          'Update folder created',
          seededFiles > 0
            ? `Created "${displayPath}" with README.txt, update.json, and Rollin-Cue-Generator-${APP_VERSION}.zip.`
            : `Created "${displayPath}" with README.txt.\n\nPlace your Rollin Cue Generator Setup .exe / .zip (or update.json) inside and choose "Update from folder..." to install.`,
          'info'
        );
        return displayPath;
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return null;
      }
    }

    const fallbackPath = (currentPath || '').trim() || DEFAULTS.update_folder;
    persistConfig({ update_folder: fallbackPath });
    setStatus(`Update folder path set to: ${fallbackPath}`);
    showAlert(
      'Update folder path',
      `Configured path: ${fallbackPath}\n\nCreate that folder on your PC or USB drive, place your update .exe / .zip / update.json inside, then use "Update from a USB stick / folder...".`,
      'info'
    );
    return fallbackPath;
  };

  const handleLearnMyStyle = async (): Promise<LearnedStyleProfile | null> => {
    if (!lib) {
      showAlert('Learn my style', 'Load your Engine DJ database first.', 'warning');
      return null;
    }

    setProgressState({
      active: true,
      label: 'Learning Style',
      done: 1,
      total: 2,
      detail: 'Scanning your hand-cued Engine DJ tracks...',
    });
    await new Promise((r) => setTimeout(r, 12));
    const res = learnStyleFromLibrary(lib);
    setProgressState((p) => ({ ...p, active: false }));
    if (!res.profile) {
      showAlert(
        'Learn my style',
        `Could not find any tracks with 3 or more hand-set cues in the loaded database (${res.tracksScanned} track(s) scanned, ${res.skippedAutoCues} * auto-cue(s) skipped).\n\nAdd hot cues to at least one track in Engine DJ (or rename/keep cues without *) and click Learn my style... again.`,
        'warning'
      );
      return null;
    }

    const summaryLines = res.profile.pads.map(
      (p) =>
        `  Pad ${p.pad + 1}: ${p.label}  ·  ${Math.round(p.frac * 100)}% in track  ·  ${p.colour} (${p.samples} track${p.samples === 1 ? '' : 's'})`
    );
    showAlert(
      'Learned your style',
      `Learned ${res.profile.pads.length} pad(s) from ${res.qualifyingTracks} hand-cued track(s)` +
        (res.skippedAutoCues
          ? ` (skipped ${res.skippedAutoCues} * program cue(s)).`
          : '.') +
        `\n\n${summaryLines.join('\n')}\n\n"Use my style" is now turned on — press Save to keep it.`,
      'info'
    );
    setStatus(
      `Learned ${res.profile.pads.length} pad style positions from ${res.qualifyingTracks} track(s).`
    );
    return res.profile;
  };

  const downloadBrowserUpdateInstaller = async (cand: FolderUpdateCandidate) => {
    const file = cand.installerFile
      ? cand.installerFile
      : cand.installerHandle
      ? await cand.installerHandle.getFile()
      : null;
    if (!file) return;
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = cand.installerName || file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    setStatus(`Saved update file ${cand.installerName || file.name} from folder.`);
  };

  const presentBrowserUpdateCandidates = async (
    candidates: FolderUpdateCandidate[],
    sourceLabel: string
  ) => {
    if (candidates.length === 0) {
      const tryAgain = await askConfirm(
        'No update file found',
        `No update file (.exe, .msi, .zip, or update.json) was found inside "${sourceLabel}".\n\nWould you like to choose another folder or select an update file directly?`,
        { confirmLabel: 'Choose folder or file...' }
      );
      setStatus(`No update file found in "${sourceLabel}".`);
      if (tryAgain) {
        setShowFolderUpdateModal(true);
      }
      return;
    }

    const inspectOne = async (cand: FolderUpdateCandidate) => {
      const { result: res } = cand;
      if (!res.ok) {
        showAlert('Update from folder', res.error || 'Could not read update file.', 'warning');
        return;
      }

      const shaNote =
        cand.sha256Match === true
          ? 'SHA-256 verified'
          : cand.sha256Match === false
          ? 'WARNING: SHA-256 mismatch'
          : cand.installerName
          ? 'file ready'
          : 'no setup .exe beside update.json';
      const installerLine = cand.installerName
        ? `\nFile: ${cand.installerName} (${shaNote})`
        : '\nSetup .exe was not found in that folder.';

      const versionLine =
        res.version && res.version !== 'Setup file'
          ? `Version ${res.version} (you have ${APP_VERSION}).` +
            (res.newer === true
              ? '\n\nThis version is newer.'
              : res.newer === false
              ? '\n\nThat is not newer than the version you have.'
              : '')
          : 'Update installer file found in folder.';

      const msg =
        `Folder: ${cand.folderLabel}\n` +
        versionLine +
        installerLine +
        `${res.notes ? `\n\nNotes:\n${res.notes}` : ''}`;

      if ((cand.installerFile || cand.installerHandle) && cand.sha256Match !== false) {
        const go = await askConfirm(
          'Update from folder',
          `${msg}\n\nSave / run ${cand.installerName} now?`,
          { confirmLabel: `Save & run ${cand.installerName}` }
        );
        if (go) await downloadBrowserUpdateInstaller(cand);
      } else if (res.url && /^https?:\/\//i.test(res.url)) {
        const go = await askConfirm(
          'Update from folder',
          `${msg}\n\nDownload update from:\n${res.url}`,
          { confirmLabel: 'Download update' }
        );
        if (go) {
          const a = document.createElement('a');
          a.href = res.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.download = '';
          a.click();
          setStatus(`Started update download from ${res.url}`);
        }
      } else {
        showAlert('Update from folder', msg, cand.sha256Match === false ? 'warning' : 'info');
      }
    };

    if (candidates.length === 1) {
      await inspectOne(candidates[0]);
      return;
    }

    setLibraryPickerModal({
      title: `Found ${candidates.length} update file(s)`,
      subtitle: `Pick which update inside "${sourceLabel}" to open:`,
      items: candidates.map((c) => ({
        label: c.relativePath || `${c.folderLabel}/${c.installerName || 'update.json'}`,
        detail: `${c.result.version || '?'}${c.installerName ? ` · ${c.installerName}` : ''}`,
        onPick: () => inspectOne(c),
      })),
    });
  };

  const handlePresentDesktopUpdateCandidates = async (
    candidates: DesktopUpdateCandidate[],
    checkedFolder: string
  ) => {
    const inspectOne = async (cand: DesktopUpdateCandidate) => {
      const { result: res } = cand;
      if (!res.ok) {
        showAlert('Update from folder', res.error || 'Could not read update.json.', 'warning');
        return;
      }
      if (cand.sha256Match === false) {
        showAlert(
          'Update from folder',
          `Found ${cand.localPath} (v${res.version}), but the SHA-256 checksum of ${cand.installerName} does not match update.json. Update aborted for safety.`,
          'error'
        );
        return;
      }

      const shaNote =
        cand.sha256Match === true
          ? 'SHA-256 verified'
          : cand.installerName
          ? 'ready to run'
          : 'no setup .exe beside update.json';
      const installerLine = cand.installerPath
        ? `\nFile: ${cand.installerName} (${shaNote})`
        : '\nNo setup .exe / .msi / .zip found beside update.json.';
      const versionLine =
        res.version && res.version !== 'Setup file'
          ? `Version ${res.version} (you have ${APP_VERSION}).` +
            (res.newer === true
              ? '\n\nThis version is newer.'
              : res.newer === false
              ? '\n\nThat is not newer than the version you have.'
              : '')
          : 'Update installer file found in folder.';

      const msg =
        `Location: ${cand.folderPath}\n` +
        versionLine +
        installerLine +
        `${res.notes ? `\n\nWhat's new:\n${res.notes}` : ''}`;

      if (cand.installerPath) {
        const ok = await askConfirm(
          'Update from folder',
          `${msg}\n\nLaunch ${cand.installerName} now?`,
          { confirmLabel: `Run ${cand.installerName}` }
        );
        if (ok) {
          const launched = await runDesktopUpdateInstaller(cand.installerPath);
          if (launched.launched) {
            setStatus(`Launched installer: ${cand.installerName}`);
          } else if (launched.error) {
            setStatus(`Could not launch ${cand.installerName}: ${launched.error}`);
            showAlert(
              'Update from folder',
              `Could not start ${cand.installerName}:\n${launched.error}`,
              'warning'
            );
          } else {
            setStatus(`Opened update package folder for ${cand.installerName}`);
          }
        }
      } else {
        showAlert('Update from folder', msg);
      }
    };

    if (candidates.length === 1) {
      await inspectOne(candidates[0]);
      return;
    }

    setLibraryPickerModal({
      title: `Found ${candidates.length} update(s)`,
      subtitle: checkedFolder
        ? `Updates located in ${checkedFolder}:`
        : 'Pick which update package to inspect:',
      items: candidates.map((c) => ({
        label: c.localPath,
        detail: `${c.result.version ? `v${c.result.version}` : 'Setup file'}${
          c.installerName ? ` · ${c.installerName}` : ''
        }`,
        onPick: () => inspectOne(c),
      })),
    });
  };

  const handleDesktopBrowseAndScanFolder = async () => {
    const latestCfg = loadSettings();
    const chosen = await handleBrowseUpdateFolder(latestCfg.update_folder);
    if (!chosen) return;
    setStatus(`Scanning update folder: ${chosen} ...`);
    const recheck = await findDesktopUpdatesInFolder(chosen);
    if (recheck.candidates.length > 0) {
      await handlePresentDesktopUpdateCandidates(recheck.candidates, chosen);
      return;
    }
    showAlert(
      'No update file found',
      `No setup file (.exe, .msi, .zip) or update.json was found inside "${chosen}".`,
      'warning'
    );
    setStatus(`No update file found in "${chosen}".`);
  };

  const handleDesktopPickUpdateFile = async () => {
    const latestCfg = loadSettings();
    const cand = await browseDesktopUpdateFile(latestCfg.update_folder);
    if (!cand) return;
    if (cand.folderPath) {
      persistConfig({ update_folder: cand.folderPath });
    }
    await handlePresentDesktopUpdateCandidates([cand], cand.folderPath);
  };

  const handleUpdateFromFolder = async (overrideFolderPath?: string) => {
    const latestCfg = loadSettings();
    const targetFolder = (overrideFolderPath || latestCfg.update_folder || '').trim();
    if (overrideFolderPath && overrideFolderPath !== latestCfg.update_folder) {
      persistConfig({ update_folder: targetFolder });
    }

    // 1. Desktop Electron: scan configured update_folder or USB drives / Downloads / Desktop
    if (isDesktopApp()) {
      setStatus(
        targetFolder
          ? `Checking update folder: ${targetFolder} ...`
          : 'Scanning drives and Downloads/Desktop for updates...'
      );
      const { checkedFolder, candidates } = await findDesktopUpdatesInFolder(targetFolder);
      if (candidates.length === 0) {
        setStatus('No update file found yet - choose an update folder or file.');
        setShowFolderUpdateModal(true);
        return;
      }

      await handlePresentDesktopUpdateCandidates(candidates, checkedFolder);
      return;
    }

    // 2. Web / PWA: open synchronous Update from folder dialog so pickers never lose user activation
    setShowFolderUpdateModal(true);
  };

  const handleSaveUpdateFilesToFolder = async () => {
    setStatus(`Preparing v${APP_VERSION} update package files...`);
    if (isDesktopApp()) {
      const res = await openDesktopUpdateFolder(cfg.update_folder);
      if (res?.folderPath) {
        persistConfig({ update_folder: res.folderPath });
        setStatus(`Update files ready in: ${res.folderPath}`);
        showAlert(
          'Update folder ready',
          `Your update files are in:\n\n${res.folderPath}`,
          'info'
        );
        return;
      }
    }

    const zipName = `Rollin-Cue-Generator-${APP_VERSION}.zip`;
    try {
      const savedRec = await loadUpdateFolderHandle();
      if (savedRec?.dirHandle) {
        let perm = savedRec.dirHandle.queryPermission
          ? await savedRec.dirHandle.queryPermission({ mode: 'readwrite' })
          : 'granted';
        if (perm !== 'granted' && savedRec.dirHandle.requestPermission) {
          perm = await savedRec.dirHandle.requestPermission({ mode: 'readwrite' });
        }
        if (perm === 'granted') {
          let wrote = 0;
          try {
            const rh = await savedRec.dirHandle.getFileHandle('README.txt', { create: true });
            const rw = await rh.createWritable();
            await rw.write(buildUpdateFolderReadme());
            await rw.close();
          } catch {
            // ignore readme errors
          }

          const mResp = await fetch(`/updates/update.json?t=${Date.now()}`, { cache: 'no-store' });
          if (mResp.ok) {
            const mText = await mResp.text();
            try {
              const parsedM = JSON.parse(mText);
              if (parsedM && parsedM.version) {
                const mh = await savedRec.dirHandle.getFileHandle('update.json', { create: true });
                const mw = await mh.createWritable();
                await mw.write(mText);
                await mw.close();
                wrote++;
              }
            } catch {
              // skip non-json fallback
            }
          }
          const zResp = await fetch(`/updates/${encodeURIComponent(zipName)}?t=${Date.now()}`, {
            cache: 'no-store',
          });
          if (zResp.ok) {
            const zBuf = await zResp.arrayBuffer();
            const u8 = new Uint8Array(zBuf);
            if (u8.length > 64 && u8[0] === 0x50 && u8[1] === 0x4b) {
              // Remove stale version zips if dirHandle supports removeEntry
              const dirWithRemove = savedRec.dirHandle as DirHandleWithPerm & {
                removeEntry?: (name: string) => Promise<void>;
              };
              if (dirWithRemove.removeEntry) {
                try {
                  for await (const [fname] of savedRec.dirHandle.entries()) {
                    if (/^Rollin-Cue-Generator-.*\.zip$/i.test(fname) && fname !== zipName) {
                      await dirWithRemove.removeEntry(fname);
                    }
                  }
                } catch {
                  // ignore cleanup errors
                }
              }
              const zh = await savedRec.dirHandle.getFileHandle(zipName, { create: true });
              const zw = await zh.createWritable();
              await zw.write(new Blob([u8], { type: 'application/zip' }));
              await zw.close();
              wrote++;
            }
          }
          if (wrote >= 2) {
            setStatus(`Saved ${zipName} & update.json to "${savedRec.dirHandle.name}".`);
            showAlert(
              'Update files saved',
              `Saved ${zipName} and update.json into:\n${savedRec.displayPath || savedRec.dirHandle.name}`,
              'info'
            );
            return;
          }
        }
      }
    } catch {
      // Fall back to direct browser downloads
    }

    await triggerOnlinePackageDownload(`${window.location.origin}/updates/${encodeURIComponent(zipName)}`, zipName);
    await triggerOnlinePackageDownload(`${window.location.origin}/updates/update.json`, 'update.json');
    setStatus(`Downloaded ${zipName} & update.json — move them into your update folder (${cfg.update_folder || DEFAULTS.update_folder}).`);
  };

  const handleScanSavedBrowserFolder = async () => {
    try {
      const savedRec = await loadUpdateFolderHandle();
      const savedDir = savedRec?.dirHandle;
      if (!savedDir) {
        showAlert(
          'Update from folder',
          'No saved browser folder handle yet. Click "Choose update folder..." or "Select update file..." to pick your update.',
          'info'
        );
        return;
      }
      if (savedDir.queryPermission && savedDir.requestPermission) {
        let perm = await savedDir.queryPermission({ mode: 'read' });
        if (perm !== 'granted') {
          perm = await savedDir.requestPermission({ mode: 'read' });
        }
        if (perm !== 'granted') {
          showAlert(
            'Update from folder',
            'Folder read permission was not granted. Pick the folder or file directly instead.',
            'warning'
          );
          return;
        }
      }
      setStatus(`Scanning update folder "${savedDir.name}"...`);
      const cands = await scanDirectoryForUpdates(savedDir);
      await presentBrowserUpdateCandidates(cands, savedDir.name);
    } catch (e) {
      showAlert(
        'Update from folder',
        e instanceof Error ? e.message : String(e),
        'warning'
      );
    }
  };

  const handleBrowserPickFolderSync = () => {
    const inIframe = typeof window !== 'undefined' && window.self !== window.top;
    const winAny = window as unknown as {
      showDirectoryPicker?: (opts?: unknown) => Promise<DirHandleWithPerm>;
    };
    if (!inIframe && winAny.showDirectoryPicker) {
      winAny
        .showDirectoryPicker({ id: 'rollin-cue-updates', mode: 'read' })
        .then(async (picked) => {
          await saveUpdateFolderHandle(picked.name, picked);
          setSavedBrowserUpdateName(picked.name);
          persistConfig({ update_folder: picked.name });
          setStatus(`Scanning update folder "${picked.name}"...`);
          const cands = await scanDirectoryForUpdates(picked);
          await presentBrowserUpdateCandidates(cands, picked.name);
        })
        .catch((e) => {
          if ((e as Error)?.name === 'AbortError') return;
          usbUpdateFolderInputRef.current?.click();
        });
      return;
    }
    // Synchronously trigger folder input so browser user gesture is preserved
    usbUpdateFolderInputRef.current?.click();
  };

  const handleUsbUpdateFolderFiles = async (files: FileList | null) => {
    if (!files || !files.length) return;
    const firstRel = files[0].webkitRelativePath || '';
    const rootName = firstRel.split('/')[0] || 'Selected folder';
    persistConfig({ update_folder: rootName });
    const cands = await scanFileListForUpdates(files);
    await presentBrowserUpdateCandidates(cands, rootName);
  };

  const handleUsbUpdateFile = async (files: FileList | null) => {
    if (!files || !files.length) return;
    const arr = Array.from(files);
    if (arr.length > 1) {
      const cands = await scanFileListForUpdates(files);
      await presentBrowserUpdateCandidates(cands, cfg.update_folder || 'Selected files');
      return;
    }

    const f = arr[0];
    const low = f.name.toLowerCase();

    if (low.endsWith('.json')) {
      const text = await f.text();
      const res = parseUpdateJson(text, f.name);
      if (!res.ok) {
        showAlert('Update from folder', res.error || 'Could not read update file.', 'warning');
        return;
      }

      // If we also have a saved update folder handle, check if the matching installer sits beside it
      try {
        const savedRec = await loadUpdateFolderHandle();
        if (savedRec?.dirHandle) {
          const perm = savedRec.dirHandle.queryPermission
            ? await savedRec.dirHandle.queryPermission({ mode: 'read' })
            : 'granted';
          if (perm === 'granted') {
            const cands = await scanDirectoryForUpdates(savedRec.dirHandle, 2);
            const matched = cands.find(
              (c) =>
                c.installerHandle &&
                (!res.version || !c.result.version || c.result.version === res.version)
            );
            if (matched) {
              await presentBrowserUpdateCandidates([matched], savedRec.dirHandle.name);
              return;
            }
          }
        }
      } catch {
        // ignore handle lookup failure
      }

      await presentBrowserUpdateCandidates(
        [
          {
            relativePath: f.name,
            folderLabel: cfg.update_folder || 'Selected file',
            result: res,
            installerName: '',
          },
        ],
        f.name
      );
      return;
    }

    if (isUpdatePackageFilename(f.name)) {
      const cand = candidateFromStandaloneFile(f, cfg.update_folder || 'Selected file', f.name);
      await presentBrowserUpdateCandidates([cand], f.name);
      return;
    }

    showAlert(
      'Update from folder',
      `"${f.name}" is not a supported update package.\n\nChoose a setup .exe, .msi, .zip, or update.json file.`,
      'warning'
    );
  };

  const listFontSize = cfg.cue_font_size ? `${cfg.cue_font_size + 2}px` : undefined;
  const currentModeLabel =
    MODES.indexOf(modeKey as (typeof MODES)[number]) >= 0
      ? MODE_LABELS[MODES.indexOf(modeKey as (typeof MODES)[number])]
      : modeKey;

  return (
    <div className="h-screen w-screen bg-[#f4f6fa] dark:bg-slate-950 text-[#141b26] dark:text-slate-100 flex flex-col overflow-hidden select-none">
      {/* Hidden native inputs */}
      <input
        ref={dbInputRef}
        type="file"
        accept=".db,.sqlite"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) {
            const bytes = new Uint8Array(await f.arrayBuffer());
            await clearSavedHandles();
            await handleOpenDbBytes(bytes, f.name, null);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={locateFolderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={async (e) => {
          const files = e.target.files;
          if (files && files.length) {
            const located = locateFromFileList(files);
            if (!located.dbFile) {
              showAlert(
                'No Engine DJ library found',
                'Could not find Database2/m.db inside that folder. Select your Music or Engine Library folder, or click Browse... to pick m.db directly.',
                'warning'
              );
            } else {
              const bytes = new Uint8Array(await located.dbFile.arrayBuffer());
              await handleOpenDbBytes(bytes, located.displayPath, null, {
                statusPrefix: `Located (${located.audioFiles.length} audio file(s) attached):`,
              });
              for (const af of located.audioFiles) {
                const url = URL.createObjectURL(af);
                audioByNameRef.current.set(af.name.toLowerCase(), { blob: af, url });
              }
            }
          }
          e.target.value = '';
        }}
      />
      <input
        ref={addFilesInputRef}
        type="file"
        multiple
        accept={AUDIO_TYPES.map(([, ext]) => ext).join(',')}
        className="hidden"
        onChange={(e) => {
          handleImportFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={addFolderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          handleImportFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={attachAudioInputRef}
        type="file"
        multiple
        accept="audio/*"
        className="hidden"
        onChange={(e) => {
          handleAttachAudio(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={usbUpdateInputRef}
        type="file"
        accept=".exe,.msi,.zip,.json"
        multiple
        className="hidden"
        onChange={(e) => {
          handleUsbUpdateFile(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={usbUpdateFolderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          handleUsbUpdateFolderFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Top Spectrum Hairline Accent */}
      <div className="h-[2px] w-full bg-gradient-to-r from-[#0891b2] via-[#059669] to-[#7c3aed] shrink-0" />

      {/* Header */}
      <header className="px-4 pt-2.5 pb-1 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#0891b2]/35 dark:border-cyan-500/40 flex items-center justify-center shrink-0 shadow-2xs">
            <Disc3 size={16} className="text-[#0891b2] dark:text-cyan-400" />
          </div>
          <h1 className="text-[16px] font-bold tracking-tight text-[#141b26] dark:text-slate-100 whitespace-nowrap">
            {APP_NAME}
          </h1>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              const nextTheme = cfg.theme === 'dark' ? 'light' : 'dark';
              persistConfig({ theme: nextTheme });
            }}
            {...infoTip(
              cfg.theme === 'dark' ? 'Switch to Studio Light' : 'Switch to Booth Dark Mode',
              'Toggles all workspaces between daylight Studio Light and low-glare Booth Dark mode.'
            )}
            className="px-2 py-1 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#eef2f7] dark:hover:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 text-[12px] flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            {cfg.theme === 'dark' ? (
              <>
                <Sun size={13} className="text-amber-400" />
                <span>Light</span>
              </>
            ) : (
              <>
                <Moon size={13} className="text-[#0891b2]" />
                <span>Dark</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => setShowShortcutsModal(true)}
            {...infoTip('Keyboard Shortcuts (?)', 'Opens the reference list of transport, hot-cue pad, phrase jump, and fullscreen shortcuts.')}
            className="px-2 py-1 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#eef2f7] dark:hover:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[#4b586e] dark:text-slate-300 text-[12px] flex items-center gap-1 cursor-pointer transition-colors"
          >
            <HelpCircle size={13} />
            <span className="font-mono-num">?</span>
          </button>
          <PWAInstallButton />
          <div className="text-[12px] text-[#4b586e] dark:text-slate-400 font-mono-num shrink-0 pl-0.5">
            v{APP_VERSION}
          </div>
        </div>
      </header>

      {/* Top Database Bar */}
      <div className="mx-4 mt-1 px-3 py-1.5 rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 flex flex-wrap items-center gap-2 shrink-0 text-[13px] shadow-2xs">
        <label
          {...infoTip(
            lib ? 'Connected Engine DJ Library' : 'No Library Connected',
            lib
              ? 'Active Engine DJ SQLite session ready for reading, editing, and saving.'
              : 'Locate or browse your Engine Library/Database2/m.db file to begin.'
          )}
          className="text-[#141b26] dark:text-slate-200 whitespace-nowrap shrink-0 flex items-center gap-1.5 font-medium"
        >
          <Database
            size={14}
            className={lib ? 'text-[#059669] dark:text-emerald-400' : 'text-[#94a3b8] dark:text-slate-500'}
          />
          <span>Engine DJ:</span>
        </label>
        <select
          aria-label="Library or folder location"
          value="__current__"
          onChange={(e) => {
            void handleLocationDropdownChange(e.target.value);
          }}
          {...infoTip('Engine DJ Database Location', 'Displays the active m.db database path and lets you switch between detected Engine Library drives or browse another m.db file.')}
          className="flex-1 min-w-[240px] bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 rounded px-2.5 py-1 text-[13px] text-[#141b26] dark:text-slate-100 focus:outline-none focus:border-[#0891b2] dark:focus:border-cyan-400 cursor-pointer"
        >
          <option value="__current__">
            {dbPath} — Synced Engine DJ playlists ({playlists.length})
          </option>
          {(() => {
            const seen = new Set<string>([dbPath]);
            const extras: string[] = [];
            for (const item of desktopLocations) {
              if (item.dbPath && !seen.has(item.dbPath)) {
                seen.add(item.dbPath);
                extras.push(item.dbPath);
              }
            }
            for (const r of cfg.recent_locations || []) {
              if (r && !r.includes('(Demo Library)') && !seen.has(r)) {
                seen.add(r);
                extras.push(r);
              }
            }
            if (extras.length === 0) return null;
            return (
              <optgroup label="Detected & recent Engine DJ locations">
                {extras.map((p) => (
                  <option key={p} value={`loc:${p}`}>
                    {p}
                  </option>
                ))}
              </optgroup>
            );
          })()}
          <optgroup label="Select Engine DJ library">
            <option value="__pick_folder__">Choose Engine Library folder...</option>
            <option value="__pick_file__">Browse database file (m.db)...</option>
          </optgroup>
        </select>
        <button
          type="button"
          onClick={handleFindMyLibrary}
          {...infoTip('Auto-Locate Engine DJ Library', 'Automatically scans standard Music folders and attached USB drives for Engine Library/Database2/m.db.')}
          className="px-3 py-1 rounded bg-[#e0f2fe] dark:bg-cyan-950/70 hover:bg-[#bae6fd] dark:hover:bg-cyan-900 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-300 font-medium cursor-pointer whitespace-nowrap shrink-0 transition-colors"
        >
          Auto-locate library
        </button>
        {lib?.dirty && (
          <button
            type="button"
            onClick={() => void handleExportDb()}
            {...infoTip('Save / Export Updated m.db', 'Commits all unsaved cue, beatgrid, tag, and playlist edits from any workspace directly to m.db (or downloads updated m.db in browser).')}
            className="px-3 py-1 rounded bg-[#059669] hover:bg-[#047857] text-white font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors shadow-2xs"
          >
            <Download size={13} />
            Save m.db
          </button>
        )}
        <button
          type="button"
          {...infoTip('Program Settings', 'Configure cue colours, labels, waveform theme, djay Pro 6 Engine toggles, Playlist Creator rules, and updates.')}
          onClick={() => setShowSettings(true)}
          className="px-3 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-100 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
        >
          Settings...
        </button>
        <div className="relative shrink-0">
          <button
            type="button"
            {...infoTip('Updates & Database Tools', 'Check online for updates, update from USB/folder, save/export m.db, or download recent session backups.')}
            onClick={(e) => {
              e.stopPropagation();
              setShowUpdateMenu((v) => !v);
            }}
            className="px-3 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-100 cursor-pointer whitespace-nowrap transition-colors"
          >
            Update ▾
          </button>
          {showUpdateMenu && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-full mt-1 w-72 max-h-[calc(100vh-120px)] overflow-y-auto bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 text-[#141b26] dark:text-slate-100 rounded shadow-lg py-1 z-40 text-[13px]"
            >
              <div className="px-3 py-1.5 bg-[#f8fafc] dark:bg-slate-950 border-b border-[#e2e8f0] dark:border-slate-800 text-[11px] text-[#4b586e] dark:text-slate-400">
                <div className="font-semibold text-[#141b26] dark:text-slate-200">Update folder location:</div>
                <div
                  className="font-mono-num text-[#0891b2] dark:text-cyan-400 truncate"
                  {...infoTip('Update Folder Path', savedBrowserUpdateName || cfg.update_folder || DEFAULTS.update_folder)}
                >
                  {savedBrowserUpdateName || cfg.update_folder || DEFAULTS.update_folder}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowUpdateMenu(false);
                  handleCheckUpdatesOnline();
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 cursor-pointer"
              >
                Check for updates online...
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowUpdateMenu(false);
                  handleUpdateFromFolder();
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 cursor-pointer"
              >
                Update from a USB stick / folder...
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowUpdateMenu(false);
                  handleOpenUpdateFolderLocation();
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 cursor-pointer"
              >
                Show / open update folder location...
              </button>
              <div className="my-1 h-px bg-[#e2e8f0] dark:bg-slate-800" />
              <button
                type="button"
                onClick={() => {
                  setShowUpdateMenu(false);
                  handleDiagnoseAndRepairDb();
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 flex items-center gap-2 cursor-pointer"
              >
                <CheckCircle2 size={13} />
                Check &amp; Repair Database (m.db)...
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowUpdateMenu(false);
                  handleExportDb();
                }}
                className="w-full text-left px-3 py-1.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 flex items-center gap-2 cursor-pointer"
              >
                <Download size={13} />
                Save / Export m.db...
              </button>
              {lib && lib.backups.length > 0 && (
                <>
                  <div className="my-1 h-px bg-[#e2e8f0] dark:bg-slate-800" />
                  <div className="px-3 py-1 text-[11px] text-[#4b586e] dark:text-slate-400">
                    Session backups ({lib.backups.length})
                  </div>
                  {lib.backups.slice(0, 3).map((b, idx) => (
                    <button
                      key={b.filename}
                      type="button"
                      onClick={() => {
                        setShowUpdateMenu(false);
                        handleDownloadBackup(idx);
                      }}
                      className="w-full text-left px-3 py-1 text-[12px] hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 truncate cursor-pointer"
                    >
                      Save {b.filename}
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Workspace Mode Switcher Bar */}
      <div className="mx-4 mt-1.5 px-3 py-1.5 rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 shrink-0 text-[12.5px] shadow-2xs">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#4b586e] dark:text-slate-400 mr-0.5">
            Workflow:
          </span>
          <button
            type="button"
            onClick={() => setWorkspaceMode('cue_gen')}
            {...infoTip('1. Cue Generator', 'Analyse playlists or tracks to generate beat-locked Hot Cues, Memory Cues, saved loops, and Fluid Beatgrids straight into Engine DJ.')}
            className={`px-2.5 py-1 rounded font-medium flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
              workspaceMode === 'cue_gen'
                ? 'bg-[#0891b2] text-white'
                : 'bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200'
            }`}
          >
            <Sparkles size={13} />
            Cue Generator
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceMode('beatgrid_audit')}
            {...infoTip('2. Beatgrid & Waveform Audit', 'Scans playlists or library for off-grid anchors, BPM accuracy (with optional web lookup), missing waveforms, and shifted cues.')}
            className={`px-2.5 py-1 rounded font-medium flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
              workspaceMode === 'beatgrid_audit'
                ? 'bg-[#0891b2] text-white'
                : 'bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200'
            }`}
          >
            <Activity size={13} />
            Beatgrid Audit
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceMode('dexicon')}
            {...infoTip('3. Dexicon Library Manager', 'Edit track tags, ratings, Smartlists, Memory Cues & Engine DJ sync, Cue Normalizer, deduplication, and Rekordbox XML / JSON transfer.')}
            className={`px-2.5 py-1 rounded font-medium flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
              workspaceMode === 'dexicon'
                ? 'bg-[#0891b2] text-white'
                : 'bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200'
            }`}
          >
            <ListMusic size={13} />
            Dexicon Library
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceMode('playlist_creator')}
            {...infoTip('4. Playlist Creator', 'Builds harmonic & energy-curved DJ set orders, auditions transitions on Dual Deck A/B, and writes Mix #01 marks or playlists to m.db.')}
            className={`px-2.5 py-1 rounded font-medium flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
              workspaceMode === 'playlist_creator'
                ? 'bg-[#0891b2] text-white'
                : 'bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200'
            }`}
          >
            <Wand2 size={13} />
            Playlist Creator
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceMode('mix_blueprint')}
            {...infoTip('5. Mix Blueprint', 'Takes any playlist, builds an optimal harmonic/energy mix order, and calculates exact phrase-locked Mix-Out & Mix-In points with Dual Deck audition.')}
            className={`px-2.5 py-1 rounded font-medium flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
              workspaceMode === 'mix_blueprint'
                ? 'bg-[#0891b2] text-white'
                : 'bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200'
            }`}
          >
            <GitMerge size={13} />
            Mix Blueprint
          </button>
        </div>

        <div className="flex items-center gap-2.5 text-[12px] text-[#4b586e] dark:text-slate-400">
          {lib && (
            <span className="font-mono-num whitespace-nowrap">
              {rows.length} tracks · {playlists.length} playlists
            </span>
          )}
          <div className="h-3.5 w-px bg-[#e2e8f0] dark:bg-slate-700 hidden sm:block" />
          <button
            type="button"
            onClick={() => setShowMidiMapper(true)}
            {...infoTip(
              'USB MIDI Controller Mapping',
              'Connect a USB DJ controller or pad grid via Web MIDI and map pads/buttons to Hot Cues 1–8, Transport, Phrase Jumps, Beatgrid Nudges, and Dual Deck.'
            )}
            className={`px-2 py-0.5 rounded border font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${
              midiConnected && midiDevices.length > 0
                ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                : 'border-[#cbd5e1] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-slate-700 text-[#141b26] dark:text-slate-200'
            }`}
          >
            <SlidersHorizontal size={12} />
            <span>
              {midiConnected && midiDevices.length > 0
                ? 'MIDI On'
                : midiConnected
                  ? 'MIDI Ready'
                  : 'MIDI'}
            </span>
          </button>
          <label
            {...infoTip('Full Screen Mode (F11)', 'Toggles fullscreen presentation while keeping the top database bar and workspace switcher accessible.')}
            className="flex items-center gap-1.5 cursor-pointer whitespace-nowrap text-[#141b26] dark:text-slate-200"
          >
            <input
              type="checkbox"
              checked={fullScreen}
              onChange={toggleFullScreen}
              className="accent-[#0891b2]"
            />
            <span>Full screen</span>
          </label>
        </div>
      </div>

      {pendingReconnect && (
        <div className="mx-4 mt-1.5 px-3 py-1.5 rounded border border-[#0891b2]/50 dark:border-cyan-700 bg-[#f0f9ff] dark:bg-cyan-950/40 flex flex-wrap items-center justify-between gap-2 text-[12px] shrink-0 shadow-2xs">
          <span className="text-[#141b26] dark:text-slate-200 truncate">
            Saved library ready:{' '}
            <strong className="font-mono-num text-[#0891b2] dark:text-cyan-400">
              {pendingReconnect.displayPath}
            </strong>
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => pendingReconnect.reconnect()}
              className="rounded bg-[#0891b2] hover:bg-[#0e7490] px-2.5 py-0.5 font-semibold text-white cursor-pointer whitespace-nowrap"
            >
              Reconnect
            </button>
            <button
              type="button"
              onClick={() => setPendingReconnect(null)}
              className="px-1.5 py-0.5 text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-200 cursor-pointer whitespace-nowrap"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Persistent Workspaces (lazy keep-alive): mount on first visit and stay alive so running analyses, audits, and state continue seamlessly when switching tabs */}
      {visitedWorkspaces.has('dexicon') && (
        <div className={workspaceMode === 'dexicon' ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'hidden'}>
          <AppErrorBoundary name="Dexicon Workspace">
            <DexiconWorkspace
              isActive={workspaceMode === 'dexicon'}
              lib={lib}
              rows={rows}
              playlists={playlists}
              currentList={currentList}
              playingTrackId={playingTrackId}
              favoritePlaylists={favoritePlaylists}
              playlistColors={playlistColors}
              smartlists={smartlists}
              onToggleFavoritePlaylist={toggleFavoritePlaylist}
              onSetPlaylistColor={setPlaylistColor}
              onSaveSmartlist={handleSaveSmartlist}
              onDeleteSmartlist={handleDeleteSmartlist}
              onStageDualDeck={handleStageDualDeck}
              onSelectPlaylist={(lid) => selectPlaylistNode(`pl${lid}`)}
              onRefreshLibrary={(rememberLid) => {
                if (lib) {
                  const effective = rememberLid !== undefined ? rememberLid : currentList;
                  refreshLibraryState(lib, effective);
                  if (effective !== null && lib.playlists().some((p) => p.id === effective)) {
                    const ids = lib.playlistTracks(effective);
                    const plName = lib.playlists().find((p) => p.id === effective)?.title || '';
                    setVisibleIds(new Set(ids));
                    setTracksHeader(`${plName}  -  ${ids.length} track(s)`);
                  }
                }
              }}
              onSaveToDisk={handleExportDb}
              onPlayTrack={(t) => void playTrackAt(t)}
              onDeleteTracks={(ids, opts) =>
                handleDeleteTracks(ids, { ...opts, deleteDiskFiles: false })
              }
              onDeletePlaylists={(ids, opts) =>
                handleDeletePlaylists(ids, { ...opts, deleteDiskFiles: false })
              }
              plTicks={plTicks}
              onTogglePlTick={(lid) => togglePlTick(lid)}
              onSetPlTicks={setPlTicks}
              onCuePlaylists={(ids) => handleGenerateTickedPlaylists(ids)}
              onCueTracks={(ids) => handleGenerateForTrackIds(ids)}
              busy={busy}
              onStatus={setStatus}
              onAlert={showAlert}
              onConfirm={askConfirm}
              onOpenFindLibrary={() => void handleFindMyLibrary()}
              onBrowseDb={() => {
                if (!isDesktopApp() && window.self !== window.top) {
                  dbInputRef.current?.click();
                } else {
                  void handleBrowseDb();
                }
              }}
              onImportAudioFiles={() => addFilesInputRef.current?.click()}
              onImportDroppedFiles={(files) => void handleImportFiles(files)}
              onSelectedIdsChange={handleDexiconSelectedIds}
              audioSources={{ getAudioForTrack, resolveAudioForTrack }}
            />
          </AppErrorBoundary>
        </div>
      )}

      {visitedWorkspaces.has('playlist_creator') && (
        <div className={workspaceMode === 'playlist_creator' ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'hidden'}>
          <AppErrorBoundary name="Playlist Creator">
            <PlaylistCreatorWorkspace
              lib={lib}
              rows={rows}
              playlists={playlists}
              currentList={currentList}
              externalSelectedIds={selectedTracks}
              cfg={cfg}
              audioSources={{ getAudioForTrack, resolveAudioForTrack }}
              playingTrackId={playingTrackId}
              showDualDeck={showDualDeck}
              onLoadDeckTrack={handleStageDualDeck}
              onUpdateMixSettings={handleUpdatePlaylistCreatorSettings}
              onOpenSettings={() => setShowSettings(true)}
              onPlayTrack={(t) => {
                setSelectedTracks(new Set([t.id]));
                void playTrackAt(t);
              }}
              onStageDualDeckTransition={handleStageDualDeckTransition}
              onCommitPlaylist={handleCommitMixPlaylist}
              onClearMixMarks={handleClearMixMarks}
              onExportDb={() => handleExportDb()}
              onStatus={setStatus}
            />
          </AppErrorBoundary>
        </div>
      )}

      {visitedWorkspaces.has('mix_blueprint') && (
        <div className={workspaceMode === 'mix_blueprint' ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'hidden'}>
          <AppErrorBoundary name="Mix Blueprint">
            <MixBlueprintWorkspace
              lib={lib}
              rows={rows}
              playlists={playlists}
              currentList={currentList}
              cfg={cfg}
              audioSources={{ getAudioForTrack, resolveAudioForTrack }}
              playingTrackId={playingTrackId}
              isPlaying={isPlaying}
              playPosMs={playPosMs}
              previewEndedNonce={previewEndedNonce}
              externalActiveTransitionIdx={blueprintActiveTransIdx}
              dualDeckPos={dualDeckPos}
              onPlayTrack={(t, seekSec) => {
                setSelectedTracks(new Set([t.id]));
                void playTrackAt(t, seekSec);
              }}
              onStageBlueprintDualDeck={handleStageBlueprintDualDeck}
              onWriteMixCues={handleWriteMixBlueprintCues}
              onUpdateTrackMetadata={handleUpdateBlueprintTrackMetadata}
              onOpenTrackInCueEditor={(track) => {
                setSelectedTracks(new Set([track.id]));
                setWorkspaceMode('cue_gen');
                setStatus(`Opened "${track.title || track.filename}" in Cue Generator.`);
              }}
              onSaveMixOrderPlaylist={(payload) =>
                handleCommitMixPlaylist({
                  title: payload.title,
                  parentFolderId: payload.parentFolderId,
                  overwritePlaylistId: payload.overwritePlaylistId,
                  saveMode: payload.saveMode,
                  markMixOrderInDb: false,
                  orderedTrackIds: payload.orderedTrackIds,
                  updates: payload.updates ?? new Map(),
                  loopUpdates: payload.loopUpdates,
                  beatUpdates: new Map(),
                  writeCuesAndBeatgrids: Boolean(payload.writeCuesAndBeatgrids),
                })
              }
              onStatus={setStatus}
              onAlert={showAlert}
            />
          </AppErrorBoundary>
        </div>
      )}

      {visitedWorkspaces.has('beatgrid_audit') && (
        <div className={workspaceMode === 'beatgrid_audit' ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'hidden'}>
          <AppErrorBoundary name="Beatgrid & Waveform Audit">
            <BeatgridWaveformAuditWorkspace
              isActive={workspaceMode === 'beatgrid_audit'}
              lib={lib}
              rows={rows}
              playlists={playlists}
              currentList={currentList}
              cfg={cfg}
              audioSources={{ getAudioForTrack, resolveAudioForTrack }}
              audioRevision={bandVersion}
              playingTrackId={playingTrackId}
              playPosMs={workspaceMode === 'beatgrid_audit' ? playPosMs : 0}
              onPlayTrack={(t, seekSec) => void playTrackAt(t, seekSec)}
              onUnlockTrackGrid={handleUnlockTrackGrid}
              onUnlockTrackGrids={handleUnlockTrackGrids}
              onBindAudioFiles={handleBindAuditAudioFiles}
              onFixesApplied={handleAuditFixesApplied}
              onStatus={setStatus}
              onAlert={showAlert}
              onConfirm={askConfirm}
            />
          </AppErrorBoundary>
        </div>
      )}

      <div className={workspaceMode === 'cue_gen' ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'hidden'}>
      {/* Unified Cue Generator Options Toolbar */}
      <div className="mx-4 mt-1.5 mb-1.5 px-3 py-1.5 rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 shrink-0 text-[12.5px] shadow-2xs">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          {/* Group 1: Target Cue Type */}
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#4b586e] dark:text-slate-400 whitespace-nowrap">
              Generate
            </span>
            <div
              role="group"
              aria-label="Cue generation target"
              className="inline-flex items-center rounded border border-[#cbd5e1] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-800/80 p-0.5"
            >
              {(
                [
                  {
                    id: 'hot_cues' as const,
                    label: 'Hot Cues',
                    tip: 'Writes beat-locked Hot Cues (Pads 1–8) + Main Load Cue into Engine DJ m.db.',
                  },
                  {
                    id: 'memory_cues' as const,
                    label: 'Memory Cues',
                    tip: 'Writes Rekordbox/CDJ Memory Cues (up to 10) + aligns Engine DJ Main Load Cue while keeping existing Hot Cue pads untouched.',
                  },
                  {
                    id: 'both' as const,
                    label: 'Both',
                    tip: 'Writes Engine DJ Hot Cues (Pads 1–8) into m.db AND mirrors them to Rekordbox/CDJ Memory Cues.',
                  },
                ]
              ).map((opt) => {
                const active = (cfg.cue_target || 'hot_cues') === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      persistConfig({
                        cue_target: opt.id,
                        auto_memory_cues: opt.id !== 'hot_cues',
                      });
                      setStatus(
                        opt.id === 'memory_cues'
                          ? 'Cue Generator set to Memory Cues (writes Memory Cues + Main Load Cue, preserves Hot Pads).'
                          : opt.id === 'both'
                          ? 'Cue Generator set to Hot Cues + Memory Cues (writes both).'
                          : 'Cue Generator set to Hot Cues (writes Engine DJ Hot Cue pads 1–8).'
                      );
                    }}
                    {...infoTip(`Generate ${opt.label}`, opt.tip)}
                    className={`px-2 py-0.5 rounded text-[12px] font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? opt.id === 'memory_cues'
                          ? 'bg-[#e11d48] text-white'
                          : 'bg-[#0891b2] text-white'
                        : 'text-[#334155] dark:text-slate-300 hover:bg-[#e2e8f0]/70 dark:hover:bg-slate-700/70'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="h-4 w-px bg-[#e2e8f0] dark:bg-slate-700 hidden md:block" />

          {/* Group 2: Placement Strategy */}
          <div className="flex items-center gap-1.5">
            <label className="text-[#4b586e] dark:text-slate-400 whitespace-nowrap">Mode:</label>
            <select
              value={currentModeLabel}
              onChange={(e) => handleModeChange(e.target.value)}
              {...infoTip('Cue Generation Mode', 'Selects how cues are placed (DJ Arrangement, djay Pro 6 TrackSense, Mixed In Key 11, rekordbox, Serato, or Custom Template).')}
              className="bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 rounded px-2 py-0.5 text-[12.5px] text-[#141b26] dark:text-slate-100 focus:outline-none focus:border-[#0891b2] dark:focus:border-cyan-400"
            >
              {MODE_LABELS.map((lbl) => (
                <option key={lbl} value={lbl}>
                  {lbl}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <label className="text-[#4b586e] dark:text-slate-400 whitespace-nowrap">Bars:</label>
            <input
              type="number"
              min={1}
              max={64}
              value={phraseBars}
              onChange={(e) => {
                const v = Math.max(1, Math.min(64, parseInt(e.target.value || '8', 10)));
                setPhraseBars(v);
                persistConfig({ phrase_bars: v });
              }}
              {...infoTip('Phrase Length (Bars)', 'Number of musical bars per phrase step (typically 8 or 16 bars for dance/club tracks).')}
              className="w-12 bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 rounded px-1.5 py-0.5 text-[12.5px] text-[#141b26] dark:text-slate-100 font-mono-num focus:outline-none focus:border-[#0891b2] dark:focus:border-cyan-400"
            />
          </div>

          <label
            {...infoTip('Genre-Aware Auto-Cue Profiles', GENRE_CUE_PROFILE_SUMMARY)}
            className="flex items-center gap-1.5 cursor-pointer whitespace-nowrap text-[#141b26] dark:text-slate-200"
          >
            <input
              type="checkbox"
              checked={Boolean(cfg.genre_auto_profiles)}
              onChange={(e) => {
                persistConfig({ genre_auto_profiles: e.target.checked });
                setStatus(
                  e.target.checked
                    ? 'Genre-Aware Auto-Cue Profiles enabled (DnB 16b Double-Drop, House/Techno 16b Club, Hip-Hop/Pop 8b, Disco/Funk 8b).'
                    : 'Genre-Aware Auto-Cue Profiles disabled (using selected manual preset).'
                );
              }}
              className="accent-[#0891b2]"
            />
            <span>Genre-Aware</span>
          </label>

          <label
            {...infoTip('Overwrite Existing Cues', 'When ticked, replaces existing cues on tracks. Leave off to skip tracks that already have cues.')}
            className="flex items-center gap-1.5 cursor-pointer whitespace-nowrap text-[#141b26] dark:text-slate-200"
          >
            <input
              type="checkbox"
              checked={overwrite}
              onChange={(e) => {
                setOverwrite(e.target.checked);
                persistConfig({ overwrite: e.target.checked });
              }}
              className="accent-[#0891b2]"
            />
            <span>Overwrite</span>
          </label>

          {cfg.use_style && cfg.learned_style?.pads?.length && (
            <button
              type="button"
              onClick={() => setShowSettings(true)}
              className="text-[12px] font-medium text-[#0891b2] dark:text-cyan-400 hover:underline whitespace-nowrap cursor-pointer"
              {...infoTip('Using Learned Cue Style', 'Custom personal pad positions learned from your hand-cued tracks. Click to inspect or disable in Settings.')}
            >
              My style ({cfg.learned_style.pads.length})
            </button>
          )}
        </div>

        {/* Group 3: Quick Track Filter */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="relative flex items-center">
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              {...infoTip('Track List Filter', 'Filter visible tracks by title, artist, genre, BPM range (124-128), Camelot key (8A), or "no cues".')}
              placeholder='Filter title, 124-128, 8A, no cues...'
              className="w-56 bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 rounded pl-2.5 pr-6 py-0.5 text-[12.5px] text-[#141b26] dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0891b2] dark:focus:border-cyan-400"
            />
            {filterText && (
              <button
                type="button"
                onClick={() => setFilterText('')}
                title="Clear filter"
                className="absolute right-1.5 text-[#64748b] hover:text-[#141b26] dark:hover:text-slate-200 cursor-pointer"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Split Panes */}
      <div className="flex-1 min-h-0 px-4 pb-1.5 flex overflow-hidden">
        {/* Left: Playlists */}
        <div
          className="flex flex-col min-w-[200px] h-full overflow-hidden"
          style={{ width: `${leftWidthPct}%` }}
        >
          <div className="flex items-center justify-between pb-1 gap-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[11px] font-semibold tracking-wider text-[#0891b2] dark:text-cyan-400 whitespace-nowrap">
                PLAYLISTS
              </span>
              <span className="text-[11px] text-[#4b586e] dark:text-slate-400 truncate">
                {plTicks.size > 0 ? `${plTicks.size} ticked` : 'Ctrl+click to tick'}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0 text-[12px]">
              {cueCheckedCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    clearCheckedPlaylists('cue_gen', lib?.dbPath);
                    setCueCheckedPlaylists({});
                  }}
                  {...infoTip(
                    'Clear Checked Highlights',
                    `${cueCheckedCount} playlist(s) highlighted as checked in Cue Generator. Click to reset highlights.`
                  )}
                  className="px-1.5 py-0.5 rounded bg-[#ecfdf5] dark:bg-emerald-950/50 hover:bg-[#d1fae5] dark:hover:bg-emerald-900/60 border border-[#6ee7b7] dark:border-emerald-700 text-[#065f46] dark:text-emerald-300 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <CheckCircle2 size={10} />
                  {cueCheckedCount} done · Clear
                </button>
              )}
              <button
                type="button"
                {...infoTip('Untick All Playlists', 'Clears all playlist [x] ticks on the left.')}
                onClick={() => setPlTicks(new Set())}
                className="px-2 py-0.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer"
              >
                None
              </button>
              <button
                type="button"
                {...infoTip('Tick All Playlists', 'Ticks every Engine DJ playlist for batch Cue Ticked generation or cleanup.')}
                onClick={() => setPlTicks(new Set(playlists.map((p) => p.id)))}
                className="px-2 py-0.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer"
              >
                All
              </button>
              <button
                type="button"
                {...infoTip('Find Playlist Duplicates', 'Scans ticked playlists (or all playlists) for repeated tracks and lets you clean extra entries safely.')}
                onClick={() => handleFindDuplicates()}
                className="px-2 py-0.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer"
              >
                Duplicates
              </button>
            </div>
          </div>

          <div
            tabIndex={0}
            onDragOver={(e) => {
              const peek = peekRcgDrag(e);
              if (peek?.kind === 'playlist') {
                e.preventDefault();
                if (dndCueOver?.kind !== 'pl-root') setDndCueOver({ kind: 'pl-root' });
              }
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target && dndCueOver?.kind === 'pl-root') {
                setDndCueOver(null);
              }
            }}
            onDrop={(e) => {
              const peek = peekRcgDrag(e);
              if (peek?.kind === 'playlist') {
                void handleCueGenDropOnPlaylist(e, null, 'root');
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Delete') {
                e.preventDefault();
                handleDeletePlaylists();
              }
            }}
            className={`flex-1 min-h-0 bg-[#ffffff] dark:bg-slate-900 border rounded-md overflow-y-auto focus:outline-none focus:border-[#0891b2] dark:focus:border-cyan-400 shadow-2xs transition-colors ${
              dndCueOver?.kind === 'pl-root'
                ? 'border-[#0891b2] dark:border-cyan-400 ring-2 ring-[#0891b2]/25'
                : 'border-[#d6deea] dark:border-slate-700'
            }`}
          >
            {playlists.length === 0 ? (
              <div className="p-4 text-[12px] text-[#4b586e] dark:text-slate-400 space-y-2.5">
                {!lib ? (
                  <>
                    <div>
                      No synced Engine DJ library connected. Locate your Engine Library folder or select{' '}
                      <span className="font-mono-num text-[#141b26] dark:text-slate-200">m.db</span> to load its playlists.
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {pendingReconnect && (
                        <button
                          type="button"
                          onClick={() => void pendingReconnect.reconnect()}
                          className="px-2.5 py-1 rounded bg-[#059669] hover:bg-[#047857] text-white font-medium cursor-pointer whitespace-nowrap"
                        >
                          Reconnect saved library
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleFindMyLibrary}
                        className="px-2.5 py-1 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white font-medium cursor-pointer whitespace-nowrap"
                      >
                        Auto-locate library...
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!isDesktopApp() && window.self !== window.top) {
                            dbInputRef.current?.click();
                          } else {
                            void handleBrowseDb();
                          }
                        }}
                        className="px-2.5 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer whitespace-nowrap"
                      >
                        Browse m.db...
                      </button>
                    </div>
                  </>
                ) : (
                  <div>No synced Engine DJ playlists found in this library.</div>
                )}
              </div>
            ) : (
              <>
                {favoritePlaylistRows.length > 0 && (
                  <div
                    onDragOver={(e) => {
                      const peek = peekRcgDrag(e);
                      if (peek?.kind === 'playlist') {
                        e.preventDefault();
                        e.stopPropagation();
                        if (dndCueOver?.kind !== 'pl-fav') setDndCueOver({ kind: 'pl-fav' });
                      }
                    }}
                    onDragLeave={() => {
                      if (dndCueOver?.kind === 'pl-fav') setDndCueOver(null);
                    }}
                    onDrop={(e) => void handleCueGenDropOnPlaylist(e, null, 'fav')}
                    className={`border-b border-[#e2e8f0] dark:border-slate-800 pb-1 mb-1 transition-colors ${
                      dndCueOver?.kind === 'pl-fav' ? 'bg-[#fef3c7]/60 dark:bg-amber-950/40' : ''
                    }`}
                  >
                    <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#b45309] dark:text-amber-400 flex items-center gap-1">
                      <Pin size={10} />
                      Favorites
                    </div>
                    {favoritePlaylistRows.map((fp) => {
                      const iid = `pl${fp.id}`;
                      const isSel = selectedPlNode === iid;
                      const cHex = playlistColors[String(fp.id)];
                      const favChecked = cueCheckedPlaylists[String(fp.id)];
                      return (
                        <div
                          key={`cue-fav-${fp.id}`}
                          draggable
                          onDragStart={(e) =>
                            startRcgDrag(
                              e,
                              { kind: 'playlist', playlistId: fp.id, source: 'cue_gen' },
                              fp.title
                            )
                          }
                          onDragEnd={() => {
                            endRcgDrag();
                            setDndCueOver(null);
                          }}
                          onDragOver={(e) => {
                            const peek = peekRcgDrag(e);
                            if (peek?.kind === 'tracks') {
                              e.preventDefault();
                              e.stopPropagation();
                            }
                          }}
                          onDrop={(e) => void handleCueGenDropOnPlaylist(e, fp.id, 'into')}
                          onClick={() => selectPlaylistNode(iid)}
                          className={`flex items-center justify-between px-2.5 py-1 text-[12.5px] cursor-pointer transition-colors ${
                            isSel
                              ? `bg-[#e0f2fe] dark:bg-cyan-950/70 text-[#0c2432] dark:text-cyan-200 font-medium${
                                  favChecked ? ' border-l-2 border-[#10b981]' : ''
                                }`
                              : favChecked
                              ? 'bg-[#ecfdf5]/85 dark:bg-emerald-950/35 hover:bg-[#d1fae5]/85 dark:hover:bg-emerald-950/55 border-l-2 border-[#10b981] text-[#065f46] dark:text-emerald-200'
                              : 'hover:bg-[#f1f5f9] dark:hover:bg-slate-800/80 text-[#141b26] dark:text-slate-200'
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
                            {favChecked && (
                              <CheckCircle2
                                size={11}
                                className="text-[#059669] dark:text-emerald-400 shrink-0"
                              />
                            )}
                          </div>
                          <span className="font-mono-num text-[11px] text-[#4b586e] dark:text-slate-400 shrink-0">
                            {fp.count}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
                {renderPlaylistNodes(null, 0)}
              </>
            )}
          </div>
        </div>

        {/* Sash */}
        <div
          onMouseDown={() => {
            draggingSplitRef.current = true;
          }}
          className="w-2.5 cursor-col-resize flex items-center justify-center group shrink-0"
          {...infoTip('Resize Panes', 'Drag left or right to resize the Playlists sidebar and Track list.')}
        >
          <div className="w-px h-10 bg-[#cbd5e1] dark:bg-slate-700 group-hover:bg-[#0891b2] dark:group-hover:bg-cyan-400 transition-colors" />
        </div>

        {/* Right: Tracks */}
        <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
          <div className="flex items-center justify-between pb-1 gap-2">
            <span className="text-[11px] font-semibold tracking-wider text-[#4b586e] dark:text-slate-400 truncate">
              {tracksHeader}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {selectedTrackKey !== null && (
                <span className="text-[11px] text-[#64748b] dark:text-slate-400 hidden sm:inline whitespace-nowrap">
                  Camelot matches ({keyName(selectedTrackKey)})
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowMemoryCuesDrawer((v) => {
                    const next = !v;
                    if (next) setShowRadarDrawer(false);
                    return next;
                  });
                }}
                {...infoTip(
                  'Memory Cues & Engine DJ Sync',
                  'Opens the Memory Cues panel to edit Rekordbox/CDJ Memory Cues and write them into Engine DJ m.db (Hot Cue pads 1–8 + Main Load Cue).'
                )}
                className={`px-2 py-0.5 rounded text-[11px] border flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                  showMemoryCuesDrawer
                    ? 'bg-[#e11d48] border-[#e11d48] text-white font-medium'
                    : 'bg-[#ffffff] dark:bg-slate-800 hover:bg-[#fff1f2] dark:hover:bg-rose-950/50 border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200'
                }`}
              >
                <Bookmark size={11} />
                Memory Cues
                {selectedTrackCuePreview.memoryCues.length > 0
                  ? ` (${selectedTrackCuePreview.memoryCues.length})`
                  : ''}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowRadarDrawer((v) => {
                    const next = !v;
                    if (next) setShowMemoryCuesDrawer(false);
                    return next;
                  });
                }}
                {...infoTip('Collection Radar Drawer', 'Shows compatible harmonic/tempo matches across your collection and which playlists contain the selected track.')}
                className={`px-2 py-0.5 rounded text-[11px] border flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                  showRadarDrawer
                    ? 'bg-[#0891b2] border-[#0891b2] text-white font-medium'
                    : 'bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200'
                }`}
              >
                <Compass size={11} />
                Radar
              </button>
              {cfg.phrase_sync !== false && (
                <button
                  type="button"
                  onClick={() => {
                    if (phraseSyncDeckId !== null) {
                      setPhraseSyncDeckId(null);
                      setStatus('Phrase Sync reference deck cleared.');
                    } else {
                      const firstId = Array.from(selectedTracks)[0];
                      if (!firstId) {
                        setStatus('Select a track first to lock as Phrase Sync reference Deck A.');
                        return;
                      }
                      const refTrack = rows.find((r) => r.id === firstId);
                      setPhraseSyncDeckId(firstId);
                      setStatus(
                        `Phrase Sync locked Deck A: ${refTrack?.title || firstId} — select any other track to view bar-locked Mix-In alignment.`
                      );
                    }
                  }}
                  {...infoTip('Phrase Sync Reference', 'Locks the selected track as Reference Deck A so you can preview bar-locked Mix-In alignment against any other track.')}
                  className={`px-2 py-0.5 rounded text-[11px] border flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                    phraseSyncDeckId !== null
                      ? 'bg-[#e0f2fe] dark:bg-cyan-950/70 border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-300 font-medium'
                      : 'bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200'
                  }`}
                >
                  {phraseSyncDeckId !== null ? <Unlock size={11} /> : <Lock size={11} />}
                  {phraseSyncDeckId !== null
                    ? `Clear Ref: ${rows.find((r) => r.id === phraseSyncDeckId)?.title || 'Deck A'}`
                    : 'Phrase Sync Ref'}
                </button>
              )}
            </div>
          </div>

          <div
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === ' ') {
                e.preventDefault();
                togglePlay();
              } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                if (!visibleTracks.length) return;
                e.preventDefault();
                const firstSel = Array.from(selectedTracks)[0];
                const curIdx = visibleTracks.findIndex((t) => t.id === firstSel);
                const nextIdx =
                  e.key === 'ArrowDown'
                    ? Math.min(visibleTracks.length - 1, curIdx + 1)
                    : Math.max(0, curIdx <= 0 ? 0 : curIdx - 1);
                const nextTrack = visibleTracks[nextIdx];
                if (nextTrack) {
                  setSelectedTracks(new Set([nextTrack.id]));
                  cueTrackVirtualizer.scrollToIndex(nextIdx, { align: 'auto' });
                  if (playingTrackId !== null) {
                    playTrackAt(nextTrack);
                  }
                }
              }
            }}
            className="flex-1 min-h-0 bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 rounded-md flex flex-col overflow-hidden focus:outline-none focus:border-[#0891b2] dark:focus:border-cyan-400 shadow-2xs"
          >
            {/* Headings */}
            <div className="grid grid-cols-[46px_1.4fr_1fr_64px_52px_50px_180px] bg-[#eef2f7] dark:bg-slate-950 text-[#4b586e] dark:text-slate-400 text-[12px] font-semibold border-b border-[#d6deea] dark:border-slate-800 px-2 py-1.5 shrink-0">
              <div>ID</div>
              <div>Title</div>
              <div>Artist</div>
              <div className="text-right pr-2">BPM</div>
              <div className="text-center">Key</div>
              <div className="text-center">Cues</div>
              <div>Status</div>
            </div>

            {/* Virtualized Rows */}
            <div
              ref={cueTableScrollRef}
              onMouseDown={(e) => {
                const rowEl = (e.target as HTMLElement).closest('[data-cue-selected="true"]');
                if (rowEl && !e.ctrlKey && !e.metaKey && !e.shiftKey) return;
                cueTrackMarquee.startMarquee(e, 'marquee');
              }}
              onDragOver={(e) => {
                if (hasExternalFiles(e)) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'copy';
                  if (dndCueOver?.kind !== 'track-box') {
                    setDndCueOver({ kind: 'track-box' });
                  }
                }
              }}
              onDragLeave={(e) => {
                if (e.currentTarget === e.target && dndCueOver?.kind === 'track-box') {
                  setDndCueOver(null);
                }
              }}
              onDrop={(e) => {
                setDndCueOver(null);
                if (hasExternalFiles(e)) {
                  e.preventDefault();
                  void handleImportFiles(e.dataTransfer.files);
                }
              }}
              className={`flex-1 overflow-y-auto select-none transition-colors ${
                dndCueOver?.kind === 'track-box'
                  ? 'bg-[#e0f2fe]/40 dark:bg-cyan-950/40 ring-2 ring-inset ring-[#0891b2] dark:ring-cyan-400'
                  : ''
              }`}
            >
              {visibleTracks.length === 0 ? (
                <div className="p-6 text-[13px] text-[#4b586e] dark:text-slate-400">
                  {!lib
                    ? 'Connect your synced Engine DJ library to view its playlist tracks.'
                    : visibleIds.size === 0
                    ? 'Pick a playlist on the left to list its tracks (or drop audio files here to import).'
                    : 'No tracks match the filter.'}
                </div>
              ) : (
                <div
                  className="relative w-full"
                  style={{ height: `${cueTrackVirtualizer.getTotalSize()}px` }}
                >
                  {cueTrackVirtualizer.getVirtualItems().map((vRow) => {
                    const idx = vRow.index;
                    const t = visibleTracks[idx];
                    if (!t) return null;
                    const isSelected = selectedTracks.has(t.id);
                    const view = trackViewMap.get(t.id);
                    const dbCueCnt = lib ? existingCueCount(lib.performanceData(t.id)) : 0;
                    const memCueCnt = (memoryCuesMap[String(t.id)] || []).length;
                    const cueCol = view?.cueCount ?? (dbCueCnt > 0 ? dbCueCnt : '');
                    const statusCol = view?.status || '';
                    const bpmVal = t.bpmAnalyzed ? Math.round(t.bpmAnalyzed * 10) / 10 : '';
                    const keyLabel = keyName(t.key);
                    const rel =
                      !isSelected && selectedTrackKey !== null
                        ? camelotRelation(selectedTrackKey, t.key)
                        : null;
                    const keyColorClass = isSelected
                      ? 'text-[#0c4a6e] dark:text-cyan-200 font-semibold'
                      : rel === 'exact'
                      ? 'text-[#059669] dark:text-emerald-400 font-bold'
                      : rel === 'harmonic'
                      ? 'text-[#0891b2] dark:text-cyan-400 font-semibold'
                      : rel === 'relative'
                      ? 'text-[#7c3aed] dark:text-violet-400 font-semibold'
                      : 'text-[#4b586e] dark:text-slate-400';
                    const statusColorClass = statusCol.startsWith('queued')
                      ? 'text-[#059669] dark:text-emerald-400'
                      : statusCol.startsWith('skipped')
                      ? 'text-[#b45309] dark:text-amber-400'
                      : statusCol
                      ? 'text-[#dc2626] dark:text-red-400'
                      : 'text-[#4b586e] dark:text-slate-400';
                    const isTrackDrop =
                      dndCueOver?.kind === 'track' && dndCueOver.id === t.id;

                    return (
                      <div
                        key={t.id}
                        data-cue-selected={isSelected ? 'true' : undefined}
                        draggable={isSelected}
                        onDragStart={(e) => {
                          const dragIds =
                            selectedTracks.has(t.id) && selectedTracks.size > 1
                              ? Array.from(selectedTracks)
                              : [t.id];
                          startRcgDrag(
                            e,
                            {
                              kind: 'tracks',
                              trackIds: dragIds,
                              sourcePlaylistId: currentList,
                              source: 'cue_gen',
                            },
                            dragIds.length > 1
                              ? `${dragIds.length} tracks`
                              : t.title || t.filename
                          );
                        }}
                        onDragEnd={() => {
                          endRcgDrag();
                          setDndCueOver(null);
                        }}
                        onDragOver={(e) => {
                          const peek = peekRcgDrag(e);
                          if (peek?.kind === 'tracks' && currentList !== null) {
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                            if (dndCueOver?.kind !== 'track' || dndCueOver.id !== t.id) {
                              setDndCueOver({ kind: 'track', id: t.id });
                            }
                          }
                        }}
                        onDragLeave={() => {
                          if (dndCueOver?.kind === 'track' && dndCueOver.id === t.id) {
                            setDndCueOver(null);
                          }
                        }}
                        onDrop={async (e) => {
                          setDndCueOver(null);
                          if (hasExternalFiles(e)) {
                            e.preventDefault();
                            e.stopPropagation();
                            void handleImportFiles(e.dataTransfer.files);
                            return;
                          }
                          const payload = readRcgDrop(e);
                          if (!payload || payload.kind !== 'tracks' || currentList === null || !lib) {
                            return;
                          }
                          e.preventDefault();
                          e.stopPropagation();
                          const currentOrder = visibleTracks.map((tr) => tr.id);
                          const nextOrder = moveIdsInOrder(currentOrder, payload.trackIds, t.id);
                          if (!nextOrder) return;
                          const { backup } = lib.reorderPlaylistTracks(currentList, nextOrder);
                          refreshLibraryState(lib, currentList);
                          setVisibleIds(new Set(lib.playlistTracks(currentList)));
                          await persistDbChanges(backup, {
                            quiet: true,
                            downloadFallbackOnReadonly: false,
                          });
                          setStatus('Reordered track position in Engine DJ playlist.');
                        }}
                        onClick={(e) => {
                          if (cueTrackMarquee.consumeJustDragged()) return;
                          handleRowClick(t.id, idx, e);
                        }}
                        onDoubleClick={() => playTrackAt(t)}
                        className={`absolute top-0 left-0 w-full grid grid-cols-[46px_1.4fr_1fr_64px_52px_50px_180px] items-center px-2 text-[13px] border-b border-[#e2e8f0] dark:border-slate-800 cursor-pointer transition-colors ${
                          isTrackDrop ? 'border-t-2 border-t-[#0891b2] dark:border-t-cyan-400' : ''
                        } ${
                          isSelected
                            ? 'bg-[#e0f2fe] dark:bg-cyan-950/70 text-[#0c2432] dark:text-cyan-100 font-medium'
                            : idx % 2 === 1
                            ? 'bg-[#f8fafc] dark:bg-slate-900/50 hover:bg-[#f1f5f9] dark:hover:bg-slate-800 text-[#141b26] dark:text-slate-200'
                            : 'bg-[#ffffff] dark:bg-slate-900 hover:bg-[#f1f5f9] dark:hover:bg-slate-800 text-[#141b26] dark:text-slate-200'
                        }`}
                        style={{
                          fontSize: listFontSize,
                          height: `${vRow.size}px`,
                          transform: `translateY(${vRow.start}px)`,
                        }}
                      >
                        <div className="font-mono-num text-[#64748b] dark:text-slate-400 text-[12px]">
                          {t.id}
                        </div>
                        <div className="truncate pr-2 font-medium flex items-center gap-1">
                          {t.isBeatGridLocked && (
                            <span {...infoTip('Beatgrid Locked', 'Beatgrid lock is active on this track in Engine DJ m.db.')}>
                              <Lock size={10} className="text-[#0891b2] dark:text-cyan-400 shrink-0" />
                            </span>
                          )}
                          <span className="truncate">{t.title}</span>
                        </div>
                        <div className="truncate pr-2 text-[#4b586e] dark:text-slate-400">{t.artist}</div>
                        <div className="text-right pr-2 font-mono-num">{bpmVal}</div>
                        <div
                          className={`text-center font-mono-num ${keyColorClass}`}
                          {...(rel && keyLabel
                            ? infoTip(`Harmonic Match: ${keyLabel}`, `Camelot ${rel} compatibility with ${keyName(selectedTrackKey)}.`)
                            : {})}
                        >
                          {keyLabel}
                        </div>
                        <div
                          className={`text-center font-mono-num ${
                            Number(cueCol) > 0
                              ? 'text-[#059669] dark:text-emerald-400 font-semibold'
                              : memCueCnt > 0
                              ? 'text-[#e11d48] dark:text-rose-400 font-semibold'
                              : 'text-[#64748b] dark:text-slate-500'
                          }`}
                          title={
                            memCueCnt > 0
                              ? `${Number(cueCol) || 0} Engine DJ Hot Cue(s) · ${memCueCnt} Memory Cue(s)`
                              : undefined
                          }
                        >
                          {Number(cueCol) > 0 && memCueCnt > 0
                            ? `${cueCol}/${memCueCnt}M`
                            : memCueCnt > 0
                            ? `${memCueCnt}M`
                            : cueCol}
                        </div>
                        <div className={`truncate text-[12px] ${statusColorClass}`}>
                          {statusCol}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Optional Collection Radar + Show in Playlists Side Panel */}
        {showRadarDrawer && (
          <aside className="ml-2.5 w-[285px] shrink-0 bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 rounded-md flex flex-col h-full overflow-hidden shadow-2xs">
            <div className="px-2.5 py-1.5 bg-[#eef2f7] dark:bg-slate-950 border-b border-[#d6deea] dark:border-slate-800 flex items-center justify-between shrink-0">
              <span className="text-[11px] font-semibold tracking-wider text-[#0891b2] dark:text-cyan-400 uppercase flex items-center gap-1">
                <Compass size={12} />
                Collection Radar
              </span>
              <button
                type="button"
                onClick={() => setShowRadarDrawer(false)}
                className="p-0.5 text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-100 cursor-pointer"
                {...infoTip('Close Radar', 'Closes the Collection Radar panel.')}
              >
                <X size={13} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5 text-[12px]">
              {!primarySelectedTrack ? (
                <div className="py-8 text-center text-[#4b586e] dark:text-slate-400">
                  Select any track to find harmonically &amp; tempo-compatible tracks across your Engine DJ library.
                </div>
              ) : (
                <>
                  <div className="p-2 rounded bg-[#f8fafc] dark:bg-slate-800/70 border border-[#e2e8f0] dark:border-slate-700">
                    <div className="font-semibold text-[#141b26] dark:text-slate-100 truncate">
                      {primarySelectedTrack.title || primarySelectedTrack.filename}
                    </div>
                    <div className="font-mono-num text-[11px] text-[#4b586e] dark:text-slate-400">
                      {primarySelectedTrack.bpmAnalyzed
                        ? `${primarySelectedTrack.bpmAnalyzed.toFixed(1)} BPM`
                        : 'No BPM'}
                      {keyName(primarySelectedTrack.key)
                        ? ` · ${keyName(primarySelectedTrack.key)}`
                        : ''}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleStageDualDeck('A', primarySelectedTrack)}
                        className="px-2 py-0.5 rounded bg-[#e0f2fe] dark:bg-cyan-950/70 hover:bg-[#bae6fd] dark:hover:bg-cyan-900 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-300 text-[10.5px] font-semibold cursor-pointer"
                      >
                        Load Deck A
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStageDualDeck('B', primarySelectedTrack)}
                        className="px-2 py-0.5 rounded bg-[#d1fae5] dark:bg-emerald-950/70 hover:bg-[#a7f3d0] dark:hover:bg-emerald-900 border border-[#6ee7b7] dark:border-emerald-700 text-[#065f46] dark:text-emerald-300 text-[10.5px] font-semibold cursor-pointer"
                      >
                        Load Deck B
                      </button>
                    </div>
                  </div>

                  {/* Serato Show in Playlists */}
                  <div className="space-y-1">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#4b586e] dark:text-slate-400">
                      Show in Playlists ({(trackPlaylistsIndex.get(primarySelectedTrack.id) || []).length})
                    </div>
                    {(trackPlaylistsIndex.get(primarySelectedTrack.id) || []).length === 0 ? (
                      <div className="text-[11px] text-[#64748b] dark:text-slate-500">Not in any playlist.</div>
                    ) : (
                      <div className="flex flex-col gap-1 max-h-24 overflow-y-auto">
                        {(trackPlaylistsIndex.get(primarySelectedTrack.id) || []).map((pl) => (
                          <button
                            key={pl.id}
                            type="button"
                            onClick={() => {
                              selectPlaylistNode(`pl${pl.id}`);
                              setSelectedTracks(new Set([primarySelectedTrack.id]));
                            }}
                            className="text-left px-2 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 border border-[#cbd5e1] dark:border-slate-700 text-[11px] text-[#141b26] dark:text-slate-200 flex items-center justify-between gap-2 cursor-pointer"
                          >
                            <span className="truncate">{pl.title}</span>
                            <span className="font-mono-num text-[10px] text-[#64748b] dark:text-slate-400 shrink-0">
                              Open
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Related Tracks */}
                  <div className="space-y-1.5 border-t border-[#e2e8f0] dark:border-slate-800 pt-2">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#0891b2] dark:text-cyan-400">
                      Related Tracks ({cueGenRadarMatches.length})
                    </div>
                    {cueGenRadarMatches.length === 0 ? (
                      <div className="text-[11px] text-[#64748b] dark:text-slate-500">
                        No close key/BPM matches found across library.
                      </div>
                    ) : (
                      cueGenRadarMatches.map((m) => (
                        <div
                          key={m.track.id}
                          className="p-1.5 rounded bg-[#f8fafc] dark:bg-slate-800/80 border border-[#e2e8f0] dark:border-slate-700 space-y-1"
                        >
                          <div className="flex items-start justify-between gap-1.5">
                            <div className="min-w-0">
                              <div className="font-semibold text-[11.5px] text-[#141b26] dark:text-slate-100 truncate">
                                {m.track.title || m.track.filename}
                              </div>
                              <div className="text-[10.5px] text-[#4b586e] dark:text-slate-400 truncate">
                                {m.track.artist}
                              </div>
                            </div>
                            <span
                              className={`font-mono-num text-[11px] font-bold shrink-0 ${
                                m.score >= 80
                                  ? 'text-[#059669] dark:text-emerald-400'
                                  : 'text-[#0891b2] dark:text-cyan-400'
                              }`}
                            >
                              {m.score}%
                            </span>
                          </div>
                          <div className="font-mono-num text-[10px] text-[#4b586e] dark:text-slate-400 flex flex-wrap gap-x-1.5">
                            <span>{m.track.bpmAnalyzed ? m.track.bpmAnalyzed.toFixed(1) : '—'} BPM</span>
                            {keyName(m.track.key) && (
                              <span className="text-[#0891b2] dark:text-cyan-400 font-semibold">
                                {keyName(m.track.key)}
                              </span>
                            )}
                            {m.keyMatchLabel && (
                              <span className="text-[#059669] dark:text-emerald-400">{m.keyMatchLabel}</span>
                            )}
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void playTrackAt(m.track)}
                              className="px-1.5 py-0.5 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[10px] text-[#141b26] dark:text-slate-200 cursor-pointer"
                            >
                              Play
                            </button>
                            <button
                              type="button"
                              onClick={() => handleStageDualDeck('B', m.track)}
                              className="px-1.5 py-0.5 rounded bg-[#d1fae5] dark:bg-emerald-950/70 hover:bg-[#a7f3d0] dark:hover:bg-emerald-900 border border-[#6ee7b7] dark:border-emerald-700 text-[#065f46] dark:text-emerald-300 text-[10px] font-semibold cursor-pointer"
                            >
                              Deck B
                            </button>
                            {currentList !== null && lib && (
                              <button
                                type="button"
                                {...infoTip('Add to Active Playlist', 'Appends this compatible match to the current Engine DJ playlist and saves m.db.')}
                                onClick={async () => {
                                  const { added, backup } = lib.addTracksToPlaylist(
                                    currentList,
                                    [m.track.id],
                                    true
                                  );
                                  refreshLibraryState(lib, currentList);
                                  setVisibleIds(new Set(lib.playlistTracks(currentList)));
                                  if (added) {
                                    await persistDbChanges(backup, {
                                      quiet: true,
                                      downloadFallbackOnReadonly: false,
                                    });
                                  }
                                  setStatus(
                                    added
                                      ? `Added "${m.track.title}" to active playlist and saved to m.db.`
                                      : `"${m.track.title}" is already in this playlist.`
                                  );
                                }}
                                className="ml-auto px-1.5 py-0.5 rounded bg-[#e0f2fe] dark:bg-cyan-950/70 hover:bg-[#bae6fd] dark:hover:bg-cyan-900 text-[#0c4a6e] dark:text-cyan-300 text-[10px] font-medium cursor-pointer"
                              >
                                + Playlist
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          </aside>
        )}

        {/* Memory Cues & Engine DJ m.db Sync Side Panel */}
        {showMemoryCuesDrawer && (
          <aside className="ml-2.5 w-[315px] shrink-0 bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 rounded-md flex flex-col h-full overflow-hidden shadow-2xs">
            <div className="px-2.5 py-1.5 bg-[#eef2f7] dark:bg-slate-950 border-b border-[#d6deea] dark:border-slate-800 flex items-center justify-between shrink-0">
              <span className="text-[11px] font-semibold tracking-wider text-[#e11d48] dark:text-rose-400 uppercase flex items-center gap-1">
                <Bookmark size={12} />
                Memory Cues
              </span>
              <button
                type="button"
                onClick={() => setShowMemoryCuesDrawer(false)}
                className="p-0.5 text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-100 cursor-pointer"
                {...infoTip('Close Memory Cues', 'Closes the Memory Cues workspace panel.')}
              >
                <X size={13} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2.5 space-y-3 text-[12px]">
              {/* Engine DJ m.db Compatibility & Direct Sync Controls */}
              <div className="p-2 rounded bg-[#f8fafc] dark:bg-slate-800/70 border border-[#e2e8f0] dark:border-slate-700 space-y-2">
                <div className="flex items-center gap-1.5 font-semibold text-[#141b26] dark:text-slate-100 text-[11.5px]">
                  <Database size={12} className="text-[#0891b2] dark:text-cyan-400 shrink-0" />
                  <span>Write Memory Cues to Engine DJ m.db</span>
                </div>
                <p className="text-[11px] leading-snug text-[#4b586e] dark:text-slate-400">
                  Engine DJ <span className="font-mono-num">m.db</span> stores 8 Hot Cue pads, 1 Main Load Cue, and 8 Loops (no separate Memory Cue layer). Sync writes your Memory Cues into Engine DJ&rsquo;s native database while preserving up to 10 Memory Cues for Rekordbox XML &amp; CDJ countdowns.
                </p>
                <div className="space-y-1">
                  <label className="text-[10.5px] font-semibold text-[#4b586e] dark:text-slate-400 block">
                    Engine DJ m.db write mode
                  </label>
                  <select
                    value={memoryDbSyncMode}
                    onChange={(e) => setMemoryDbSyncMode(e.target.value as MemoryCueDbSyncMode)}
                    className="w-full rounded border border-[#cbd5e1] dark:border-slate-600 bg-[#ffffff] dark:bg-slate-900 px-2 py-1 text-[11.5px] text-[#141b26] dark:text-slate-100"
                  >
                    <option value="fill_empty">Fill empty Hot Pads + set Main Load Cue</option>
                    <option value="replace_all">Replace Hot Pads 1–8 + set Main Load Cue</option>
                    <option value="main_cue_only">Set Engine DJ Main Load Cue only</option>
                  </select>
                </div>
                <div className="flex flex-col gap-1.5 pt-0.5">
                  <button
                    type="button"
                    disabled={!lib || !primarySelectedTrack || selectedTrackCuePreview.memoryCues.length === 0}
                    onClick={() => {
                      if (primarySelectedTrack) {
                        void handleSyncMemoryCuesToEngineDb(
                          [primarySelectedTrack],
                          primarySelectedTrack.title || primarySelectedTrack.filename || 'selected track'
                        );
                      }
                    }}
                    className="w-full px-2.5 py-1 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:opacity-40 text-white text-[11.5px] font-semibold cursor-pointer transition-colors"
                  >
                    Write Selected Track to m.db
                  </button>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={!lib || (selectedTracks.size === 0 && visibleTracks.length === 0)}
                      onClick={() => {
                        const batch =
                          selectedTracks.size > 0
                            ? visibleTracks.filter((tr) => selectedTracks.has(tr.id))
                            : visibleTracks;
                        const label =
                          selectedTracks.size > 0
                            ? `${batch.length} selected track(s)`
                            : `${batch.length} playlist track(s)`;
                        void handleSyncMemoryCuesToEngineDb(batch, label);
                      }}
                      className="px-2 py-1 rounded border border-[#7dd3fc] dark:border-cyan-700 bg-[#e0f2fe] dark:bg-cyan-950/60 hover:bg-[#bae6fd] dark:hover:bg-cyan-900/70 disabled:opacity-40 text-[#0c4a6e] dark:text-cyan-200 text-[11px] font-medium cursor-pointer"
                    >
                      Write {selectedTracks.size > 0 ? `Selected (${selectedTracks.size})` : 'Playlist'}
                    </button>
                    <button
                      type="button"
                      disabled={!lib || (selectedTracks.size === 0 && visibleTracks.length === 0)}
                      onClick={() => {
                        const batch =
                          selectedTracks.size > 0
                            ? visibleTracks.filter((tr) => selectedTracks.has(tr.id))
                            : visibleTracks;
                        const label =
                          selectedTracks.size > 0
                            ? `${batch.length} selected track(s)`
                            : `${batch.length} playlist track(s)`;
                        handleBatchMirrorHotToMemory(batch, label);
                      }}
                      className="px-2 py-1 rounded border border-[#cbd5e1] dark:border-slate-700 bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 disabled:opacity-40 text-[#141b26] dark:text-slate-200 text-[11px] font-medium cursor-pointer"
                    >
                      Hot &rarr; Memory Batch
                    </button>
                  </div>
                </div>
              </div>

              {/* Selected Track Memory Cues List */}
              {!primarySelectedTrack ? (
                <div className="py-6 text-center text-[#4b586e] dark:text-slate-400 text-[11.5px]">
                  Select any track to view, add, or edit its Memory Cues and Main Load Cue.
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#141b26] dark:text-slate-100 truncate">
                        {primarySelectedTrack.title || primarySelectedTrack.filename}
                      </div>
                      <div className="text-[11px] font-mono-num text-[#4b586e] dark:text-slate-400">
                        {selectedTrackCuePreview.memoryCues.length}/{MAX_MEMORY_CUES} Memory Cues
                        {selectedTrackCuePreview.mainCueSec !== null
                          ? ` · Main ${fmtTime(selectedTrackCuePreview.mainCueSec * 1000)}`
                          : ''}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={selectedTrackCuePreview.memoryCues.length >= MAX_MEMORY_CUES}
                      onClick={() => {
                        const posSec =
                          playingTrackId === primarySelectedTrack.id && playPosMs > 0
                            ? playPosMs / 1000
                            : 0;
                        const next: MemoryCueItem[] = [
                          ...selectedTrackCuePreview.memoryCues,
                          {
                            id: makeMemoryCueId(),
                            label: `Memory ${selectedTrackCuePreview.memoryCues.length + 1}`,
                            posSec,
                            colour: '#ef4444',
                          },
                        ];
                        handleUpdateSelectedMemoryCues(next);
                      }}
                      className="px-2 py-1 rounded border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:brightness-95 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <Plus size={11} />
                      Add at Playhead
                    </button>
                    <button
                      type="button"
                      disabled={!selectedTrackCuePreview.rawCueSlots.some((s) => s.pos >= 0)}
                      onClick={() => {
                        const res = mergeHotCuesIntoMemoryCues(
                          selectedTrackCuePreview.rawCueSlots,
                          selectedTrackCuePreview.sampleRate || 44100,
                          selectedTrackCuePreview.memoryCues
                        );
                        if (res.added > 0) {
                          handleUpdateSelectedMemoryCues(res.next);
                        } else {
                          setStatus('All active Hot Cues on this track are already in Memory Cues.');
                        }
                      }}
                      className="px-2 py-1 rounded border border-[#cbd5e1] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 text-[#141b26] dark:text-slate-200 text-[11px] font-medium cursor-pointer disabled:opacity-40"
                    >
                      Hot &rarr; Memory
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const sec =
                          playingTrackId === primarySelectedTrack.id && playPosMs > 0
                            ? playPosMs / 1000
                            : selectedTrackCuePreview.memoryCues[0]?.posSec ?? 0;
                        handleSetSelectedMainCue(sec);
                      }}
                      className="px-2 py-1 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 hover:brightness-95 text-[11px] font-medium cursor-pointer"
                    >
                      Set Main Cue
                    </button>
                  </div>

                  {selectedTrackCuePreview.memoryCues.length === 0 ? (
                    <div className="p-2.5 rounded border border-dashed border-[#cbd5e1] dark:border-slate-700 text-[11px] text-[#64748b] dark:text-slate-400">
                      No Memory Cues yet. Click <strong>Hot &rarr; Memory</strong> to copy this track&rsquo;s Hot Cues or <strong>Add at Playhead</strong> to mark a phrase point.
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {selectedTrackCuePreview.memoryCues.map((mc, idx) => (
                        <div
                          key={mc.id}
                          className="flex items-center gap-1.5 px-1.5 py-1 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-800/60"
                        >
                          <input
                            type="color"
                            value={mc.colour || '#ef4444'}
                            onChange={(e) => {
                              const next = selectedTrackCuePreview.memoryCues.map((item) =>
                                item.id === mc.id ? { ...item, colour: e.target.value } : item
                              );
                              handleUpdateSelectedMemoryCues(next);
                            }}
                            className="w-4 h-4 rounded border-0 bg-transparent cursor-pointer shrink-0 p-0"
                            title="Memory Cue color"
                          />
                          <span className="font-mono-num text-[10.5px] text-[#64748b] dark:text-slate-400 w-4 text-center shrink-0">
                            {idx + 1}
                          </span>
                          <input
                            type="text"
                            value={mc.label}
                            onChange={(e) => {
                              const next = selectedTrackCuePreview.memoryCues.map((item) =>
                                item.id === mc.id ? { ...item, label: e.target.value } : item
                              );
                              handleUpdateSelectedMemoryCues(next);
                            }}
                            placeholder={`Memory ${idx + 1}`}
                            className="flex-1 min-w-0 bg-transparent text-[11.5px] text-[#141b26] dark:text-slate-100 focus:outline-none focus:bg-white dark:focus:bg-slate-900 rounded px-1"
                          />
                          <button
                            type="button"
                            onClick={() => playTrackAt(primarySelectedTrack, mc.posSec)}
                            className="font-mono-num text-[10.5px] text-[#0891b2] dark:text-cyan-400 hover:underline cursor-pointer shrink-0"
                            title="Jump to Memory Cue"
                          >
                            {fmtTime(mc.posSec * 1000)}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const next = selectedTrackCuePreview.memoryCues.filter(
                                (item) => item.id !== mc.id
                              );
                              handleUpdateSelectedMemoryCues(next);
                            }}
                            className="p-0.5 text-[#64748b] hover:text-[#dc2626] dark:hover:text-red-400 cursor-pointer shrink-0"
                            title="Delete Memory Cue"
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Action Buttons Row */}
      <div className="mx-4 mb-1.5 px-3 py-1.5 rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 shrink-0 text-[12.5px] shadow-2xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Selection group */}
          <button
            type="button"
            {...infoTip('Select All', 'Selects all visible tracks in the current playlist table.')}
            onClick={selectAll}
            className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer whitespace-nowrap shrink-0"
          >
            All
          </button>
          <button
            type="button"
            {...infoTip('Select None', 'Clears track selection.')}
            onClick={selectNone}
            className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer whitespace-nowrap shrink-0"
          >
            None
          </button>
          <button
            type="button"
            {...infoTip(
              cfg.cue_target === 'memory_cues'
                ? 'Select Without Memory Cues'
                : 'Select Without Hot Cues',
              cfg.cue_target === 'memory_cues'
                ? 'Selects only visible tracks that currently have 0 Memory Cues.'
                : 'Selects only visible tracks that currently have 0 Engine DJ Hot Cues.'
            )}
            onClick={selectWithoutCues}
            className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer whitespace-nowrap shrink-0"
          >
            Without cues
          </button>
          <button
            type="button"
            {...infoTip('Select Whole Playlist', 'Selects all tracks inside the active playlist (including nested sub-playlists).')}
            onClick={selectWholePlaylist}
            className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer whitespace-nowrap shrink-0"
          >
            Whole playlist
          </button>

          <div className="h-4 w-px bg-[#e2e8f0] dark:bg-slate-700 mx-0.5 hidden sm:block" />

          {/* Import & Audio Link group */}
          <button
            type="button"
            {...infoTip('Add Audio Files...', 'Imports individual audio tracks into your Engine DJ library and current playlist.')}
            onClick={() => addFilesInputRef.current?.click()}
            className="px-2.5 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer whitespace-nowrap shrink-0"
          >
            Add files...
          </button>
          <button
            type="button"
            {...infoTip('Add Folder...', 'Imports an entire folder of audio tracks (and creates mirrored playlists unless "No subfolders" is ticked).')}
            onClick={() => addFolderInputRef.current?.click()}
            className="px-2.5 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
          >
            <FolderOpen size={13} className="text-[#0891b2] dark:text-cyan-400" />
            Add folder...
          </button>
          <label
            {...infoTip('Flat Folder Import (No Subfolders)', 'When ticked, "Add folder..." imports only audio files directly inside the chosen folder and skips subfolders.')}
            className="flex items-center gap-1 cursor-pointer text-[12px] text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-200 whitespace-nowrap shrink-0 px-1"
          >
            <input
              type="checkbox"
              checked={flatImport}
              onChange={(e) => {
                setFlatImport(e.target.checked);
                persistConfig({ flat_import: e.target.checked });
              }}
              className="accent-[#0891b2]"
            />
            <span>No subfolders</span>
          </label>
          <button
            type="button"
            onClick={() => attachAudioInputRef.current?.click()}
            className="px-2 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#4b586e] dark:text-slate-300 hover:text-[#0891b2] dark:hover:text-cyan-400 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            {...infoTip('Attach Local Audio Files', 'Links audio files from your computer to tracks in an external m.db so full Web Audio analysis and playback work in browser.')}
          >
            <Music2 size={12} />
            Attach audio...
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Cleanup group */}
          <button
            type="button"
            {...infoTip('Remove Playlists...', 'Removes ticked (or active) playlists from m.db while leaving tracks and files safe unless chosen.')}
            onClick={() => handleDeletePlaylists()}
            className="px-2.5 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer whitespace-nowrap shrink-0"
          >
            Remove playlists...
          </button>
          <button
            type="button"
            {...infoTip('Delete Selected Tracks...', 'Removes selected tracks from Engine DJ m.db (and optionally deletes/trashes disk audio files).')}
            onClick={() => void handleDeleteTracks()}
            className="px-2.5 py-1 rounded bg-[#fee2e2] dark:bg-red-950/60 hover:bg-[#fecaca] dark:hover:bg-red-900/70 border border-[#fca5a5] dark:border-red-700 text-[#b91c1c] dark:text-red-300 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Trash2 size={13} />
            Delete...
          </button>

          <div className="h-4 w-px bg-[#e2e8f0] dark:bg-slate-700 mx-0.5 hidden sm:block" />

          {/* Analyze & Generate group */}
          <button
            type="button"
            disabled={busy}
            onClick={handleAnalyzeFluidBeatgrid}
            {...infoTip('Fluid Beatgrid Analysis', 'Detects multi-segment tempo shifts across selected tracks and writes Fluid Beatgrid anchors to m.db.')}
            className="px-2.5 py-1 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-300 font-medium flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Waves size={13} className="text-[#0891b2] dark:text-cyan-400" />
            Fluid Beatgrid
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleGenerateTickedPlaylists()}
            {...infoTip('Cue Ticked Playlists', 'Generates cues across every unique track inside all ticked [x] playlists on the left using the selected Generate target (Hot Cues, Memory Cues, or Both).')}
            className={`px-2.5 py-1 rounded border font-medium flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
              plTicks.size > 0
                ? 'bg-[#e0f2fe] dark:bg-cyan-950/70 hover:bg-[#bae6fd] dark:hover:bg-cyan-900 border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-300'
                : 'bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200'
            }`}
          >
            <ListMusic size={13} className="text-[#0891b2] dark:text-cyan-400" />
            {plTicks.size > 0
              ? `Cue ${plTicks.size} Ticked (${tickedPlaylistSummary.tracks.length})`
              : 'Cue Ticked'}
          </button>
          <button
            type="button"
            disabled={busy}
            {...infoTip(
              cfg.cue_target === 'memory_cues'
                ? 'Generate Memory Cues'
                : cfg.cue_target === 'both'
                ? 'Generate Hot + Memory Cues'
                : 'Generate Hot Cues',
              cfg.cue_target === 'memory_cues'
                ? 'Analyses selected tracks (or active playlist) and writes Rekordbox/CDJ Memory Cues + Main Load Cue while keeping existing Hot Cue pads intact.'
                : cfg.cue_target === 'both'
                ? 'Analyses selected tracks (or active playlist) and writes both Engine DJ Hot Cues and Rekordbox/CDJ Memory Cues.'
                : 'Analyses selected tracks (or active playlist) and writes beat-locked hot cues, loops, and Fluid Beatgrids into m.db.'
            )}
            onClick={handleGenerate}
            className={`px-3.5 py-1 rounded disabled:bg-[#cbd5e1] dark:disabled:bg-slate-700 disabled:text-[#64748b] dark:disabled:text-slate-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs transition-colors whitespace-nowrap shrink-0 ${
              cfg.cue_target === 'memory_cues'
                ? 'bg-[#e11d48] hover:bg-[#be123c]'
                : 'bg-[#0891b2] hover:bg-[#0e7490]'
            }`}
          >
            <Sparkles size={14} />
            {cfg.cue_target === 'memory_cues'
              ? 'Generate Memory Cues'
              : cfg.cue_target === 'both'
              ? 'Generate Hot + Memory'
              : 'Generate Hot Cues'}
          </button>
        </div>
      </div>
      </div>

      {/* Preview Player Bar OR Rekordbox 7 Dual Deck A/B Transition Audition */}
      {showDualDeck ? (
        <DualDeckPlayer
          lib={lib}
          deckATrack={deckATrack}
          deckBTrack={deckBTrack}
          deckASeekSec={deckASeekSec}
          deckBSeekSec={deckBSeekSec}
          deckSeekNonce={deckSeekNonce}
          blueprintQueue={blueprintDualQueue}
          onBlueprintStepChange={(idx) => setBlueprintActiveTransIdx(idx)}
          onDeckPlaybackTick={
            workspaceMode === 'mix_blueprint' ? setDualDeckPos : undefined
          }
          selectedTrack={primarySelectedTrack}
          onAssignDeckA={(t) => setDeckATrackId(t.id)}
          onAssignDeckB={(t) => setDeckBTrackId(t.id)}
          resolveAudioForTrack={resolveAudioForTrack}
          onStatus={setStatus}
          onClose={() => setShowDualDeck(false)}
          keyboardDisabled={Boolean(
            previewModal || showSettings || dialog || libraryPickerModal || pendingReconnect || showShortcutsModal
          )}
        />
      ) : (
        <div
          onDragOver={(e) => {
            const peek = peekRcgDrag(e);
            if (peek?.kind === 'tracks') {
              e.preventDefault();
              if (dndCueOver?.kind !== 'preview') setDndCueOver({ kind: 'preview' });
            }
          }}
          onDragLeave={() => {
            if (dndCueOver?.kind === 'preview') setDndCueOver(null);
          }}
          onDrop={(e) => {
            setDndCueOver(null);
            const payload = readRcgDrop(e);
            if (!payload || payload.kind !== 'tracks' || !payload.trackIds.length) return;
            const tr = rows.find((r) => r.id === payload.trackIds[0]);
            if (tr) {
              e.preventDefault();
              void playTrackAt(tr);
            }
          }}
          className={`mx-4 px-3 py-1.5 rounded-md bg-[#ffffff] dark:bg-slate-900 border flex items-center gap-2.5 shrink-0 text-[13px] shadow-2xs transition-colors ${
            dndCueOver?.kind === 'preview'
              ? 'border-[#0891b2] dark:border-cyan-400 ring-2 ring-[#0891b2]/30 bg-[#f0f9ff] dark:bg-cyan-950/40'
              : 'border-[#d6deea] dark:border-slate-700'
          }`}
        >
          <button
            type="button"
            onClick={togglePlay}
            {...infoTip(isPlaying ? 'Pause Playback (Space)' : 'Play Selected Track (Space)', 'Plays or pauses preview audio for the selected track.')}
            className={`px-3 py-1 rounded font-semibold flex items-center gap-1.5 cursor-pointer w-[84px] justify-center shrink-0 transition-colors ${
              isPlaying
                ? 'bg-[#059669] hover:bg-[#047857] text-white'
                : 'bg-[#0891b2] hover:bg-[#0e7490] text-white'
            }`}
          >
            {isPlaying ? <Pause size={13} /> : <Play size={13} />}
            {isPlaying ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            onClick={stopPlay}
            {...infoTip('Stop Playback', 'Stops preview playback and clears active playhead.')}
            className="px-3 py-1 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Square size={12} />
            Stop
          </button>

          <input
            type="range"
            min={0}
            max={Math.max(1, playLenMs)}
            value={Math.min(playPosMs, Math.max(1, playLenMs))}
            onMouseDown={() => {
              seekDraggingRef.current = true;
            }}
            onMouseUp={() => {
              seekDraggingRef.current = false;
              if (audioElRef.current && playingTrackId !== null) {
                audioElRef.current.currentTime = playPosMs / 1000;
              }
            }}
            onChange={(e) => {
              const v = Number(e.target.value);
              setPlayPosMs(v);
              if (!seekDraggingRef.current && audioElRef.current && playingTrackId !== null) {
                audioElRef.current.currentTime = v / 1000;
              }
            }}
            className="rcg-slider flex-1"
          />

          <span className="font-mono-num text-[12px] text-[#4b586e] dark:text-slate-400 w-[96px] text-center shrink-0">
            {fmtTime(playPosMs)} / {fmtTime(playLenMs)}
          </span>
          <span className="text-[12px] text-[#4b586e] dark:text-slate-400 truncate max-w-[260px]">
            {nowPlayingText}
          </span>
          <button
            type="button"
            onDragOver={(e) => {
              const peek = peekRcgDrag(e);
              if (peek?.kind === 'tracks') {
                e.preventDefault();
                e.stopPropagation();
                if (dndCueOver?.kind !== 'dual-btn') setDndCueOver({ kind: 'dual-btn' });
              }
            }}
            onDragLeave={() => {
              if (dndCueOver?.kind === 'dual-btn') setDndCueOver(null);
            }}
            onDrop={(e) => {
              setDndCueOver(null);
              const payload = readRcgDrop(e);
              if (!payload || payload.kind !== 'tracks' || !payload.trackIds.length) return;
              const trA = rows.find((r) => r.id === payload.trackIds[0]);
              const trB =
                payload.trackIds.length > 1
                  ? rows.find((r) => r.id === payload.trackIds[1])
                  : undefined;
              if (trA) {
                e.preventDefault();
                e.stopPropagation();
                setDeckATrackId(trA.id);
                if (trB) setDeckBTrackId(trB.id);
                setShowDualDeck(true);
              }
            }}
            onClick={() => {
              if (!deckATrack && primarySelectedTrack) {
                setDeckATrackId(primarySelectedTrack.id);
              }
              setShowDualDeck(true);
            }}
            {...infoTip('Dual Deck A/B Audition', 'Opens Rekordbox-style Dual Deck A/B with crossfader, auto-beatmatch, key lock, and hot-cue triggering (also accepts dropped tracks).')}
            className={`px-2.5 py-1 rounded border text-[#0c4a6e] dark:text-cyan-300 text-[12px] font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              dndCueOver?.kind === 'dual-btn'
                ? 'bg-[#bae6fd] dark:bg-cyan-900 border-[#0891b2] dark:border-cyan-400 ring-2 ring-[#0891b2]'
                : 'bg-[#e0f2fe] dark:bg-cyan-950/70 hover:bg-[#bae6fd] dark:hover:bg-cyan-900 border-[#7dd3fc] dark:border-cyan-700'
            }`}
          >
            <Disc3 size={12} />
            Dual Deck A/B
          </button>
        </div>
      )}

      {/* Cue Points Strip (hidden in Beatgrid Audit; collapsible when Dual Deck A/B is active) */}
      {workspaceMode !== 'beatgrid_audit' && (
        showDualDeck && !showCueStripWithDualDeck ? (
          <div className="mx-4 my-1 px-3 py-1 rounded bg-[#ffffff] dark:bg-[#0d1522] border border-[#d6deea] dark:border-slate-700 flex items-center justify-between gap-2 text-[11.5px] shrink-0">
            <span className="text-[#4b586e] dark:text-slate-400 truncate">
              <strong className="text-[#0891b2] dark:text-cyan-400 uppercase tracking-wider text-[10.5px] mr-1.5">
                Cue Strip
              </strong>
              Collapsed while Dual Deck A/B is open to keep workspace buttons visible.
            </span>
            <button
              type="button"
              onClick={() => setShowCueStripWithDualDeck(true)}
              className="px-2 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#0c4a6e] dark:text-cyan-300 font-medium cursor-pointer whitespace-nowrap shrink-0"
            >
              Show Cue Strip
            </button>
          </div>
        ) : (
          <div className="px-4 py-1.5 shrink-0 space-y-1">
            {showDualDeck && (
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => setShowCueStripWithDualDeck(false)}
                  className="px-2 py-0.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[11px] text-[#4b586e] dark:text-slate-300 cursor-pointer whitespace-nowrap"
                >
                  Collapse Cue Strip
                </button>
              </div>
            )}
            <CueCanvas
              cues={selectedTrackCuePreview.cues}
              total={selectedTrackCuePreview.total}
              bars={selectedTrackCuePreview.bars}
              beat={selectedTrackCuePreview.beat}
              bands={selectedTrackCuePreview.bands}
              energyRating={selectedTrackCuePreview.energyRating}
              sections={selectedTrackCuePreview.sections}
              fluidInfo={selectedTrackCuePreview.fluidInfo}
              trackSense={selectedTrackCuePreview.trackSense}
              phraseSyncMatch={selectedTrackCuePreview.phraseSyncMatch}
              loops={selectedTrackCuePreview.loops}
              memoryCues={selectedTrackCuePreview.memoryCues}
              mainCueSec={selectedTrackCuePreview.mainCueSec}
              rawCueSlots={selectedTrackCuePreview.rawCueSlots}
              rawLoopSlots={selectedTrackCuePreview.rawLoopSlots}
              sampleRate={selectedTrackCuePreview.sampleRate}
              message={selectedTrackCuePreview.message}
              bgClass="bg-[#ffffff] dark:bg-[#0d1522]"
              fontSize={cfg.cue_font_size}
              activeCueIdx={activeCueIdx}
              waveformTheme={cfg.waveform_theme}
              showCueBars={cfg.show_cue_bars !== false}
              gridLocked={Boolean(primarySelectedTrack?.isBeatGridLocked)}
              playheadSec={
                playingTrackId !== null && activePreviewTrackId === playingTrackId
                  ? playPosMs / 1000
                  : null
              }
              onCueClick={(_secs, idx) => {
                triggerCuePreviewPad(idx);
              }}
              onSeek={(secs) => {
                if (primarySelectedTrack) playTrackAt(primarySelectedTrack, secs);
              }}
              onMoveCue={primarySelectedTrack ? handleMoveSelectedCue : undefined}
              onAdjustBeatgrid={primarySelectedTrack ? handleAdjustSelectedBeatgrid : undefined}
              onUpdateCues={primarySelectedTrack ? handleUpdateSelectedCues : undefined}
              onUpdateLoops={primarySelectedTrack ? handleUpdateSelectedLoops : undefined}
              onUpdateMemoryCues={primarySelectedTrack ? handleUpdateSelectedMemoryCues : undefined}
              onSetMainCue={primarySelectedTrack ? handleSetSelectedMainCue : undefined}
            />
          </div>
        )
      )}

      {/* Progress Row */}
      {progressState.active && (
        <div className="px-4 py-1 shrink-0">
          <WorkspaceProgressBar
            tone="cyan"
            label={progressState.label}
            done={progressState.done}
            total={progressState.total}
            detail={progressState.detail}
            onCancel={() => {
              cancelFlagRef.current = true;
              setStatus('Cancelling ...');
            }}
          />
        </div>
      )}

      {/* Status Bar */}
      <footer className="px-4 pb-2 pt-0.5 text-[12px] text-[#4b586e] dark:text-slate-400 flex items-center justify-between gap-3 shrink-0">
        <span className="truncate min-w-0">{status}</span>
        <OfflineIndicator />
      </footer>

      {/* Playlist Context Menu */}
      {plContextMenu && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            left: Math.max(
              8,
              Math.min(
                plContextMenu.x,
                (typeof window !== 'undefined' ? window.innerWidth : 1280) - 270
              )
            ),
            top: Math.max(
              8,
              Math.min(
                plContextMenu.y,
                (typeof window !== 'undefined' ? window.innerHeight : 800) - 310
              )
            ),
          }}
          className="fixed z-50 w-64 max-h-[calc(100vh-16px)] overflow-y-auto bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 text-[#141b26] dark:text-slate-100 rounded shadow-lg py-1 text-[13px]"
        >
          <button
            type="button"
            onClick={() => {
              const lid = plContextMenu.lid;
              setPlContextMenu(null);
              void handleGenerateTickedPlaylists([lid]);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 font-medium cursor-pointer"
          >
            Generate hot cues for this playlist...
          </button>
          {plTicks.size > 0 && (
            <button
              type="button"
              onClick={() => {
                setPlContextMenu(null);
                void handleGenerateTickedPlaylists(Array.from(plTicks));
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 font-medium text-[#0c4a6e] dark:text-cyan-300 cursor-pointer"
            >
              Generate hot cues for {plTicks.size} ticked playlist(s) ({tickedPlaylistSummary.tracks.length} tracks)...
            </button>
          )}
          <div className="my-1 h-px bg-[#e2e8f0] dark:bg-slate-800" />
          <button
            type="button"
            onClick={() => {
              const lid = plContextMenu.lid;
              setPlContextMenu(null);
              handleFindDuplicates([lid]);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 cursor-pointer"
          >
            Remove duplicates in this playlist...
          </button>
          <div className="my-1 h-px bg-[#e2e8f0] dark:bg-slate-800" />
          <button
            type="button"
            onClick={() => {
              togglePlTick(plContextMenu.lid);
              setPlContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 cursor-pointer"
          >
            {plTicks.has(plContextMenu.lid) ? 'Untick this playlist' : 'Tick this playlist'}
          </button>
          <button
            type="button"
            onClick={() => {
              toggleFavoritePlaylist(plContextMenu.lid);
              setPlContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 cursor-pointer"
          >
            {favPlaylistSet.has(plContextMenu.lid)
              ? 'Unpin from Favorites'
              : 'Pin to Favorites'}
          </button>
          <div className="px-3 py-1.5 flex items-center justify-between gap-2">
            <span className="text-[11.5px] text-[#4b586e] dark:text-slate-400">Color:</span>
            <div className="flex items-center gap-1">
              {PLAYLIST_COLOR_SWATCHES.map((sw) => (
                <button
                  key={sw.id}
                  type="button"
                  {...infoTip(`Color: ${sw.label}`, `Sets ${sw.label} swatch color on this playlist.`)}
                  onClick={() => {
                    const current = playlistColors[String(plContextMenu.lid)];
                    setPlaylistColor(
                      plContextMenu.lid,
                      current === sw.hex ? null : sw.hex
                    );
                    setPlContextMenu(null);
                  }}
                  className="w-3.5 h-3.5 rounded-full border border-black/15 dark:border-white/25 cursor-pointer hover:scale-110 transition-transform"
                  style={{ backgroundColor: sw.hex }}
                />
              ))}
            </div>
          </div>
          <div className="my-1 h-px bg-[#e2e8f0] dark:bg-slate-800" />
          <button
            type="button"
            onClick={() => {
              const lid = plContextMenu.lid;
              setPlContextMenu(null);
              handleDeletePlaylists([lid]);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 cursor-pointer"
          >
            Remove this playlist...
          </button>
          {plTicks.size > 0 && (
            <button
              type="button"
              onClick={() => {
                setPlContextMenu(null);
                handleDeletePlaylists(Array.from(plTicks));
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 hover:text-[#0c4a6e] dark:hover:text-cyan-300 cursor-pointer"
            >
              Remove the {plTicks.size} ticked playlist(s)...
            </button>
          )}
        </div>
      )}

      {/* Modals */}
      {previewModal && (
        <CuePreviewDialog
          updates={previewModal.updates}
          previews={previewModal.previews}
          skipped={previewModal.skipped}
          isPlayingTrackId={playingTrackId}
          waveformTheme={cfg.waveform_theme}
          showCueBars={cfg.show_cue_bars !== false}
          cueFontSize={cfg.cue_font_size}
          onPlayCue={async (tid, secs) => {
            const t = rows.find((r) => r.id === tid);
            if (!t) return false;
            return await playTrackAt(t, secs);
          }}
          onStopPlay={stopPlay}
          onApprove={(ids) => previewModal.resolve(ids)}
          onCancel={() => previewModal.resolve(null)}
        />
      )}

      {showSettings && (
        <SettingsModal
          onClose={() => setShowSettings(false)}
          onBrowseDb={() => {
            setShowSettings(false);
            handleBrowseDb();
          }}
          onBrowseUpdateFolder={handleBrowseUpdateFolder}
          onCreateUpdateFolder={handleCreateUpdateFolder}
          onOpenUpdateFolder={(p) => {
            void handleOpenUpdateFolderLocation(p);
          }}
          savedBrowserUpdateName={savedBrowserUpdateName}
          onLearnStyle={handleLearnMyStyle}
          onUsbUpdate={handleUpdateFromFolder}
          onNotify={(title, message, tone, opts) => showAlert(title, message, tone, opts)}
          onAskConfirm={askConfirm}
          onSaved={(newCfg) => {
            setCfg(newCfg);
            if (newCfg.db_path) setDbPath(newCfg.db_path);
            setModeKey(newCfg.mode || 'arrangement');
            setPhraseBars(Number(newCfg.phrase_bars || 8));
            setOverwrite(Boolean(newCfg.overwrite));
            setStatus(
              newCfg.use_style && newCfg.learned_style?.pads?.length
                ? `Settings saved (Use my style active: ${newCfg.learned_style.pads.length} pads).`
                : 'Settings saved.'
            );
          }}
        />
      )}

      <MidiMapperModal
        open={showMidiMapper}
        onClose={() => setShowMidiMapper(false)}
        connected={midiConnected}
        devices={midiDevices}
        midiError={midiError}
        bindings={midiBindings}
        learningAction={midiLearningAction}
        lastTrigger={lastMidiTrigger}
        onConnect={() => void handleConnectMidi()}
        onStartLearn={(actionId) => setMidiLearningAction(actionId)}
        onClearBinding={(actionId) => {
          setMidiBindings((prev) => {
            const next = { ...prev };
            delete next[actionId];
            saveMidiBindings(next);
            return next;
          });
        }}
        onResetAll={() => {
          clearMidiBindings();
          setMidiBindings({});
          setMidiLearningAction(null);
          setStatus('Cleared all USB MIDI mappings.');
        }}
        onTestAction={(actionId) => executeMidiAction(actionId)}
      />

      {libraryPickerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 dark:bg-slate-950/75 backdrop-blur-[1px] p-4">
          <div className="w-full max-w-lg max-h-[90vh] rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 shadow-xl flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#e2e8f0] dark:border-slate-800 shrink-0">
              <h2 className="text-[15px] font-semibold text-[#141b26] dark:text-slate-100">
                {libraryPickerModal.title}
              </h2>
              <p className="text-[12px] text-[#4b586e] dark:text-slate-400 mt-0.5">
                {libraryPickerModal.subtitle}
              </p>
            </div>
            <div className="flex-1 min-h-0 max-h-[320px] overflow-y-auto divide-y divide-[#e2e8f0] dark:divide-slate-800">
              {libraryPickerModal.items.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={async () => {
                    const pick = item.onPick;
                    setLibraryPickerModal(null);
                    await pick();
                  }}
                  className="w-full text-left px-5 py-2.5 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 flex items-center justify-between gap-3 cursor-pointer"
                >
                  <span className="text-[13px] text-[#141b26] dark:text-slate-100 truncate font-mono-num">
                    {item.label}
                  </span>
                  <span className="text-[11px] text-[#4b586e] dark:text-slate-400 shrink-0 font-mono-num">
                    {item.detail}
                  </span>
                </button>
              ))}
            </div>
            <div className="px-5 py-3 bg-[#f4f6fa] dark:bg-slate-950 border-t border-[#e2e8f0] dark:border-slate-800 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setLibraryPickerModal(null)}
                className="px-4 py-1.5 rounded text-[13px] font-medium bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {showFolderUpdateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 dark:bg-slate-950/75 backdrop-blur-[1px] p-4">
          <div className="w-full max-w-lg max-h-[90vh] rounded-lg bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 shadow-xl flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#e2e8f0] dark:border-slate-800 flex items-center justify-between shrink-0">
              <div>
                <h2 className="text-[15px] font-semibold text-[#141b26] dark:text-slate-100">
                  Update from folder or file
                </h2>
                <p className="text-[12px] text-[#4b586e] dark:text-slate-400 mt-0.5">
                  Install from an update folder, USB stick, or an update file (.exe, .msi, .zip, or update.json).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowFolderUpdateModal(false)}
                className="text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-200 text-sm px-2 py-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-3 text-[13px] text-[#141b26] dark:text-slate-200">
              <div className="rounded bg-[#f8fafc] dark:bg-slate-800/80 border border-[#d6deea] dark:border-slate-700 px-3 py-2 text-[12px] text-[#4b586e] dark:text-slate-400">
                <div>
                  Configured path:{' '}
                  <span className="font-mono-num text-[#141b26] dark:text-slate-200 font-medium">
                    {cfg.update_folder || DEFAULTS.update_folder}
                  </span>
                </div>
                {!isDesktopApp() && savedBrowserUpdateName && (
                  <div className="mt-1">
                    Saved browser folder:{' '}
                    <span className="font-mono-num text-[#0891b2] dark:text-cyan-400 font-medium">
                      {savedBrowserUpdateName}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2">
                {!isDesktopApp() && savedBrowserUpdateName && (
                  <button
                    type="button"
                    onClick={async () => {
                      setShowFolderUpdateModal(false);
                      await handleScanSavedBrowserFolder();
                    }}
                    className="w-full text-left px-3.5 py-2.5 rounded bg-[#e0f2fe] dark:bg-cyan-950/70 hover:bg-[#bae6fd] dark:hover:bg-cyan-900 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-300 font-semibold cursor-pointer transition-colors"
                  >
                    Scan saved folder ({savedBrowserUpdateName})
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setShowFolderUpdateModal(false);
                    if (isDesktopApp()) {
                      handleDesktopBrowseAndScanFolder();
                    } else {
                      handleBrowserPickFolderSync();
                    }
                  }}
                  className="w-full text-left px-3.5 py-2.5 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white font-semibold cursor-pointer transition-colors"
                >
                  Choose update folder...
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowFolderUpdateModal(false);
                    if (isDesktopApp()) {
                      handleDesktopPickUpdateFile();
                    } else {
                      usbUpdateInputRef.current?.click();
                    }
                  }}
                  className="w-full text-left px-3.5 py-2.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-100 font-medium cursor-pointer transition-colors"
                >
                  Select update file in folder (.exe, .msi, .zip, update.json)...
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowFolderUpdateModal(false);
                    void handleSaveUpdateFilesToFolder();
                  }}
                  className="w-full text-left px-3.5 py-2.5 rounded bg-[#f8fafc] dark:bg-slate-800/80 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 border border-[#cbd5e1] dark:border-slate-700 text-[#0c4a6e] dark:text-cyan-300 font-medium cursor-pointer transition-colors"
                >
                  Download / put v{APP_VERSION} update files into update folder...
                </button>
              </div>
            </div>

            <div className="px-5 py-3 bg-[#f4f6fa] dark:bg-slate-950 border-t border-[#e2e8f0] dark:border-slate-800 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setShowFolderUpdateModal(false)}
                className="px-4 py-1.5 rounded text-[13px] font-medium bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {showShortcutsModal && (
        <div
          onClick={() => setShowShortcutsModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 dark:bg-slate-950/75 backdrop-blur-[1px] p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md max-h-[90vh] rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 shadow-xl flex flex-col overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[#e2e8f0] dark:border-slate-800 flex items-center justify-between shrink-0">
              <h2 className="text-[15px] font-semibold text-[#141b26] dark:text-slate-100 flex items-center gap-2">
                <HelpCircle size={16} className="text-[#0891b2] dark:text-cyan-400" />
                DJ Deck &amp; Cue Keyboard Shortcuts
              </h2>
              <button
                type="button"
                onClick={() => setShowShortcutsModal(false)}
                className="text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-200 px-1.5 py-0.5 cursor-pointer"
              >
                ✕
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-2.5 text-[12.5px] text-[#141b26] dark:text-slate-200">
              {[
                ['1 – 8', 'Trigger & preview Hot Cue pad 1–8'],
                ['Space / K', 'Play / Pause active track'],
                ['J / L', 'Seek backward / forward 10 seconds'],
                ['Left / Right', 'Seek backward / forward 5 seconds'],
                ['[  /  ]', 'Jump backward / forward 8 bars (1 phrase)'],
                ['Shift + Left / Right', 'Jump backward / forward 4 bars'],
                ['M', 'Audition Mix-In cue (or open Dual Deck A/B)'],
                ['Up / Down', 'Select previous / next track in list'],
                ['F11', 'Toggle full screen window (keeps top bar)'],
                ['?', 'Open or close this shortcuts guide'],
              ].map(([keys, desc]) => (
                <div
                  key={keys}
                  className="flex items-center justify-between gap-3 py-1 border-b border-[#eef2f7] dark:border-slate-800 last:border-b-0"
                >
                  <span className="text-[#4b586e] dark:text-slate-400">{desc}</span>
                  <kbd className="px-2 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 font-mono-num text-[11px] font-semibold text-[#0c4a6e] dark:text-cyan-300 shrink-0">
                    {keys}
                  </kbd>
                </div>
              ))}
            </div>
            <div className="px-5 py-3 bg-[#f4f6fa] dark:bg-slate-950 border-t border-[#e2e8f0] dark:border-slate-800 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setShowShortcutsModal(false)}
                className="px-4 py-1.5 rounded text-[13px] font-medium bg-[#0891b2] hover:bg-[#0e7490] text-white cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {updateDownloadProgress && (
        <div className="fixed bottom-9 right-4 z-[55] w-[360px] max-w-[calc(100vw-2rem)] rounded-lg bg-[#ffffff] dark:bg-[#161f2e] border border-[#0891b2]/50 dark:border-cyan-700 shadow-2xl p-3">
          <WorkspaceProgressBar
            compact
            tone="emerald"
            label={`Downloading Update v${updateDownloadProgress.version}`}
            done={
              updateDownloadProgress.percent >= 0
                ? updateDownloadProgress.percent
                : Math.min(95, Math.max(10, Math.round((updateDownloadProgress.receivedBytes / (90 * 1024 * 1024)) * 100)))
            }
            total={100}
            detail={`${
              updateDownloadProgress.filename || `v${updateDownloadProgress.version}`
            } (${(updateDownloadProgress.receivedBytes / (1024 * 1024)).toFixed(1)}${
              updateDownloadProgress.totalBytes > 0
                ? ` / ${(updateDownloadProgress.totalBytes / (1024 * 1024)).toFixed(1)} MB`
                : ' MB'
            })`}
          />
        </div>
      )}

      <ConfirmModal dialog={dialog} onClose={() => setDialog(null)} />
      <InfoTooltipLayer />
      <MarqueeSelectionBox rect={cueTrackMarquee.marqueeRect} tone="cyan" />
    </div>
  );
}
