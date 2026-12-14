import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  Download,
  FolderSearch,
  HardDrive,
  History,
  Link2,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import { BackupEntry, EngineLibrary, TrackRow } from '../core/engineLib';
import { exportM3u8 } from '../core/lexiconEngine';
import {
  applyPathRelinksToSession,
  FolderRelinkScanResult,
  PathRelinkCandidate,
  previewPrefixRelink,
  scanBrokenPathsAgainstFiles,
} from '../core/pathRelocator';
import {
  buildSyncedUsbDbBytes,
  compareDesktopAndUsbLibrary,
  UsbDiffReport,
} from '../core/usbSyncDiff';
import { infoTip } from './InfoTooltip';

function triggerBlobDownload(filename: string, data: Uint8Array | string, mime: string) {
  const blob =
    typeof data === 'string'
      ? new Blob([data], { type: mime })
      : new Blob([new Uint8Array(data)], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ============================================================================
// 1. Broken-Path Relocator Modal (Engine DJ m.db Only)
// ============================================================================

interface PathRelocatorModalProps {
  lib: EngineLibrary;
  tracks: TrackRow[];
  onClose: () => void;
  onApplied: (updated: number, backup: string | null) => void;
  onConfirm: (
    title: string,
    message: string,
    opts?: { confirmLabel?: string; danger?: boolean }
  ) => Promise<boolean>;
}

export const PathRelocatorModal: React.FC<PathRelocatorModalProps> = ({
  lib,
  tracks,
  onClose,
  onApplied,
  onConfirm,
}) => {
  const [tab, setTab] = useState<'folder' | 'prefix'>('folder');
  const [folderPrefix, setFolderPrefix] = useState('');
  const [folderScan, setFolderScan] = useState<FolderRelinkScanResult | null>(null);

  const [findPrefix, setFindPrefix] = useState('');
  const [replacePrefix, setReplacePrefix] = useState('');
  const [prefixMatches, setPrefixMatches] = useState<PathRelinkCandidate[]>([]);

  const [checkedIds, setCheckedIds] = useState<Set<number>>(() => new Set());
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const activeCandidates = tab === 'folder' ? folderScan?.matchedRelinks ?? [] : prefixMatches;

  const selectedCandidates = useMemo(
    () => activeCandidates.filter((c) => checkedIds.has(c.trackId)),
    [activeCandidates, checkedIds]
  );

  const handleFolderPicked = (fileList: FileList | null) => {
    if (!fileList || !fileList.length) return;
    const files = Array.from(fileList);
    const res = scanBrokenPathsAgainstFiles(tracks, files, folderPrefix);
    setFolderScan(res);
    setCheckedIds(new Set(res.matchedRelinks.map((c) => c.trackId)));
  };

  const handlePreviewPrefix = () => {
    const matches = previewPrefixRelink(tracks, findPrefix, replacePrefix);
    setPrefixMatches(matches);
    setCheckedIds(new Set(matches.map((c) => c.trackId)));
  };

  const handleStageRelinks = async () => {
    if (!selectedCandidates.length) return;
    const ok = await onConfirm(
      'Stage Relinked Paths in Engine DJ Session?',
      `Update Track.path for ${selectedCandidates.length} track(s) inside your Engine DJ m.db session?\n\nLocal files and folders on disk are NEVER modified or deleted, and m.db on disk will not update until you click Save changes to m.db.`,
      { confirmLabel: `Stage ${selectedCandidates.length} Relink(s)` }
    );
    if (!ok) return;
    const { updated, backup } = applyPathRelinksToSession(lib, selectedCandidates);
    onApplied(updated, backup);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 dark:bg-slate-950/75 backdrop-blur-[1px] p-4">
      <div className="w-full max-w-3xl max-h-[90vh] rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 shadow-xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div>
            <div className="font-semibold text-[14px] text-[#141b26] dark:text-slate-100 flex items-center gap-2">
              <Link2 size={15} className="text-[#0891b2] dark:text-cyan-400" />
              Broken-Path Relocator (Engine DJ m.db Only)
            </div>
            <div className="text-[11.5px] text-[#4b586e] dark:text-slate-400 mt-0.5">
              Re-links moved music folders or changed drive letters inside <span className="font-mono-num">m.db</span> — never moves, renames, or deletes files on disk.
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-white cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* Tabs */}
        <div className="grid grid-cols-2 bg-[#eef2f7] dark:bg-slate-950 border-b border-[#d6deea] dark:border-slate-800 text-[12px] font-semibold shrink-0">
          <button
            type="button"
            {...infoTip('Match Against Local Folder', 'Scans a local music folder read-only and matches tracks in m.db by exact filename or normalized stem.')}
            onClick={() => {
              setTab('folder');
              setCheckedIds(new Set((folderScan?.matchedRelinks ?? []).map((c) => c.trackId)));
            }}
            className={`py-2 px-3 border-b-2 cursor-pointer transition-colors ${
              tab === 'folder'
                ? 'bg-[#ffffff] dark:bg-slate-900 border-[#0891b2] dark:border-cyan-400 text-[#0c4a6e] dark:text-cyan-300'
                : 'border-transparent text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-100'
            }`}
          >
            Match Against Local Folder
          </button>
          <button
            type="button"
            {...infoTip('Batch Path Prefix Rewrite', 'Replaces a drive letter or root folder prefix (e.g. D:/OldMusic/ -> E:/DJMusic/) across all matching m.db paths.')}
            onClick={() => {
              setTab('prefix');
              setCheckedIds(new Set(prefixMatches.map((c) => c.trackId)));
            }}
            className={`py-2 px-3 border-b-2 cursor-pointer transition-colors ${
              tab === 'prefix'
                ? 'bg-[#ffffff] dark:bg-slate-900 border-[#0891b2] dark:border-cyan-400 text-[#0c4a6e] dark:text-cyan-300'
                : 'border-transparent text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-100'
            }`}
          >
            Batch Path Prefix Rewrite
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3 text-[12.5px]">
          <input
            ref={folderInputRef}
            type="file"
            multiple
            webkitdirectory=""
            className="hidden"
            onChange={(e) => {
              handleFolderPicked(e.target.files);
              e.target.value = '';
            }}
          />

          {tab === 'folder' ? (
            <div className="p-3 rounded bg-[#f8fafc] dark:bg-slate-800/70 border border-[#e2e8f0] dark:border-slate-700 space-y-2">
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex-1 min-w-[200px] space-y-1">
                  <label className="text-[11px] font-medium text-[#4b586e] dark:text-slate-400">
                    Optional Engine DJ Target Root Prefix (e.g. <span className="font-mono-num">..</span> or <span className="font-mono-num">E:/DJMusic</span>)
                  </label>
                  <input
                    type="text"
                    value={folderPrefix}
                    onChange={(e) => setFolderPrefix(e.target.value)}
                    placeholder="Leave blank to use folder-relative path"
                    className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-[#cbd5e1] dark:border-slate-700 font-mono-num text-[12px] text-[#141b26] dark:text-slate-100"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  className="px-3 py-1.5 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <FolderSearch size={14} />
                  Select Music Folder...
                </button>
              </div>
              {folderScan && (
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] font-mono-num text-[#4b586e] dark:text-slate-300 pt-1">
                  <span>Audio files scanned: <strong>{folderScan.scannedFilesCount}</strong></span>
                  <span className="text-[#059669] dark:text-emerald-400">
                    Relink candidates: <strong>{folderScan.matchedRelinks.length}</strong>
                  </span>
                  <span>Already aligned: <strong>{folderScan.alreadyAlignedCount}</strong></span>
                  <span className="text-[#b45309] dark:text-amber-400">
                    Not in folder: <strong>{folderScan.missingFromFolder.length}</strong>
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div className="p-3 rounded bg-[#f8fafc] dark:bg-slate-800/70 border border-[#e2e8f0] dark:border-slate-700 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[#4b586e] dark:text-slate-400">
                    Find Path Prefix (case-insensitive)
                  </label>
                  <input
                    type="text"
                    value={findPrefix}
                    onChange={(e) => setFindPrefix(e.target.value)}
                    placeholder="e.g. D:/OldMusic/"
                    className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-[#cbd5e1] dark:border-slate-700 font-mono-num text-[12px] text-[#141b26] dark:text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[#4b586e] dark:text-slate-400">
                    Replace With Prefix
                  </label>
                  <input
                    type="text"
                    value={replacePrefix}
                    onChange={(e) => setReplacePrefix(e.target.value)}
                    placeholder="e.g. E:/Music/"
                    className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-[#cbd5e1] dark:border-slate-700 font-mono-num text-[12px] text-[#141b26] dark:text-slate-100"
                  />
                </div>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#64748b] dark:text-slate-400">
                  Tip: Sample path in m.db: <span className="font-mono-num">{tracks[0]?.path || '(none)'}</span>
                </span>
                <button
                  type="button"
                  disabled={!findPrefix.trim()}
                  onClick={handlePreviewPrefix}
                  className="px-3 py-1 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:opacity-45 text-white font-semibold cursor-pointer whitespace-nowrap"
                >
                  Preview Prefix Relink
                </button>
              </div>
            </div>
          )}

          {/* Candidates Preview List */}
          {activeCandidates.length > 0 ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="font-semibold text-[#141b26] dark:text-slate-100">
                  Proposed Path Relinks ({selectedCandidates.length}/{activeCandidates.length} checked)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCheckedIds(new Set(activeCandidates.map((c) => c.trackId)))}
                    className="text-[#0891b2] dark:text-cyan-400 hover:underline cursor-pointer"
                  >
                    Check all
                  </button>
                  <button
                    type="button"
                    onClick={() => setCheckedIds(new Set())}
                    className="text-[#4b586e] dark:text-slate-400 hover:underline cursor-pointer"
                  >
                    Uncheck all
                  </button>
                </div>
              </div>
              <div className="space-y-1.5 max-h-[320px] overflow-y-auto pr-1">
                {activeCandidates.slice(0, 250).map((c) => {
                  const checked = checkedIds.has(c.trackId);
                  return (
                    <div
                      key={c.trackId}
                      onClick={() =>
                        setCheckedIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(c.trackId)) next.delete(c.trackId);
                          else next.add(c.trackId);
                          return next;
                        })
                      }
                      className={`p-2 rounded border cursor-pointer transition-colors ${
                        checked
                          ? 'bg-[#f0f9ff] dark:bg-cyan-950/35 border-[#7dd3fc] dark:border-cyan-700'
                          : 'bg-[#ffffff] dark:bg-slate-900 border-[#e2e8f0] dark:border-slate-700 opacity-75'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {checked ? (
                            <CheckSquare size={14} className="text-[#0891b2] dark:text-cyan-400 shrink-0" />
                          ) : (
                            <Square size={14} className="text-[#94a3b8] shrink-0" />
                          )}
                          <span className="font-semibold text-[#141b26] dark:text-slate-100 truncate">
                            {c.artist ? `${c.artist} – ${c.title}` : c.title}
                          </span>
                        </div>
                        <span className="text-[10.5px] font-mono-num text-[#0891b2] dark:text-cyan-400 shrink-0">
                          {c.matchKind === 'exact_filename'
                            ? 'Exact filename'
                            : c.matchKind === 'stem_match'
                            ? 'Title/stem match'
                            : 'Prefix rewrite'}
                        </span>
                      </div>
                      <div className="mt-1 pl-6 text-[11px] font-mono-num space-y-0.5 break-all">
                        <div className="text-[#dc2626] dark:text-red-400 line-through">{c.oldPath || '(empty)'}</div>
                        <div className="text-[#059669] dark:text-emerald-400">→ {c.newPath}</div>
                      </div>
                    </div>
                  );
                })}
                {activeCandidates.length > 250 && (
                  <div className="text-center text-[11px] text-[#64748b] dark:text-slate-400">
                    Showing first 250 of {activeCandidates.length} relink candidates (all checked items will apply).
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="py-8 text-center text-[#64748b] dark:text-slate-400 text-[12px]">
              {tab === 'folder'
                ? 'Choose a local music folder above to scan for moved tracks in your Engine DJ m.db.'
                : 'Enter a path prefix to find and preview batch relinks across m.db.'}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 bg-[#f4f6fa] dark:bg-slate-950 border-t border-[#e2e8f0] dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] text-[#4b586e] dark:text-slate-400">
            Stages in session only — click Save changes to m.db afterwards.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded text-[12.5px] bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={selectedCandidates.length === 0}
              onClick={() => void handleStageRelinks()}
              className="px-3.5 py-1.5 rounded text-[12.5px] font-semibold bg-[#0891b2] hover:bg-[#0e7490] disabled:opacity-45 text-white cursor-pointer"
            >
              Stage {selectedCandidates.length} Relink(s) in Session
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 2. Session Backup History & Rollback Modal
// ============================================================================

interface BackupHistoryModalProps {
  lib: EngineLibrary;
  currentTrackCount: number;
  currentPlaylistCount: number;
  onClose: () => void;
  onRestored: (entry: BackupEntry) => void;
  onConfirm: (
    title: string,
    message: string,
    opts?: { confirmLabel?: string; danger?: boolean }
  ) => Promise<boolean>;
}

export const BackupHistoryModal: React.FC<BackupHistoryModalProps> = ({
  lib,
  currentTrackCount,
  currentPlaylistCount,
  onClose,
  onRestored,
  onConfirm,
}) => {
  const [restoringIdx, setRestoringIdx] = useState<number | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleRestore = async (entry: BackupEntry, idx: number) => {
    const ok = await onConfirm(
      'Restore Session Backup Snapshot?',
      `Restore in-memory Engine DJ database to snapshot:\n\n• File: ${entry.filename}\n• Taken: ${entry.timestamp}${entry.reason ? `\n• Action: ${entry.reason}` : ''}\n\nYour current state will be saved as a new snapshot before restoring, and m.db on disk will NOT be overwritten until you click Save changes to m.db.`,
      { confirmLabel: 'Restore Snapshot', danger: true }
    );
    if (!ok) return;
    setRestoringIdx(idx);
    try {
      // Save current state first so the restore itself is undoable
      lib.backup('Before rollback restore');
      await lib.restoreBackupBytes(entry.bytes);
      onRestored(entry);
      onClose();
    } finally {
      setRestoringIdx(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 dark:bg-slate-950/75 backdrop-blur-[1px] p-4">
      <div className="w-full max-w-2xl max-h-[90vh] rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 shadow-xl flex flex-col overflow-hidden">
        <div className="px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div>
            <div className="font-semibold text-[14px] text-[#141b26] dark:text-slate-100 flex items-center gap-2">
              <History size={15} className="text-[#0891b2] dark:text-cyan-400" />
              Session Backup History & Rollback ({lib.backups.length})
            </div>
            <div className="text-[11.5px] text-[#4b586e] dark:text-slate-400 mt-0.5">
              Every major edit automatically captures a full <span className="font-mono-num">.bak</span> snapshot of <span className="font-mono-num">m.db</span> (up to 20 snapshots).
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-white cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-2 text-[12.5px]">
          {lib.backups.length === 0 ? (
            <div className="py-10 text-center text-[#64748b] dark:text-slate-400">
              No session snapshots recorded yet. Snapshots are created automatically before edits, imports, cue generation, or audit fixes.
            </div>
          ) : (
            lib.backups.map((b, idx) => {
              const trackDelta =
                b.trackCount !== undefined ? currentTrackCount - b.trackCount : null;
              const plDelta =
                b.playlistCount !== undefined ? currentPlaylistCount - b.playlistCount : null;
              const kb = Math.max(1, Math.round(b.bytes.byteLength / 1024));
              return (
                <div
                  key={`${b.filename}-${idx}`}
                  className="p-3 rounded border border-[#d6deea] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-800/70 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#141b26] dark:text-slate-100 truncate">
                        {b.reason || 'Automatic session snapshot'}
                      </span>
                      {idx === 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-[#e0f2fe] dark:bg-cyan-950 text-[#0c4a6e] dark:text-cyan-300 text-[10px] font-semibold">
                          Latest
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono-num text-[#4b586e] dark:text-slate-400">
                      {b.filename} · {b.timestamp} · {kb.toLocaleString()} KB
                    </div>
                    {(b.trackCount !== undefined || b.playlistCount !== undefined) && (
                      <div className="text-[11px] font-mono-num text-[#4b586e] dark:text-slate-300">
                        Snapshot: {b.trackCount ?? '?'} tracks, {b.playlistCount ?? '?'} playlists
                        {trackDelta !== null && trackDelta !== 0 && (
                          <span className="ml-2 text-[#0891b2] dark:text-cyan-400">
                            (Now {trackDelta > 0 ? `+${trackDelta}` : trackDelta} tracks)
                          </span>
                        )}
                        {plDelta !== null && plDelta !== 0 && (
                          <span className="ml-2 text-[#0891b2] dark:text-cyan-400">
                            (Now {plDelta > 0 ? `+${plDelta}` : plDelta} playlists)
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        triggerBlobDownload(b.filename, b.bytes, 'application/octet-stream')
                      }
                      className="px-2.5 py-1 rounded bg-[#ffffff] dark:bg-slate-900 hover:bg-[#eef2f7] dark:hover:bg-slate-800 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 text-[11.5px] flex items-center gap-1 cursor-pointer"
                    >
                      <Download size={12} />
                      .bak
                    </button>
                    <button
                      type="button"
                      disabled={restoringIdx !== null}
                      onClick={() => void handleRestore(b, idx)}
                      className="px-2.5 py-1 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:opacity-50 text-white text-[11.5px] font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw size={12} />
                      {restoringIdx === idx ? 'Restoring...' : 'Restore'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="px-4 py-2.5 bg-[#f4f6fa] dark:bg-slate-950 border-t border-[#e2e8f0] dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] text-[#4b586e] dark:text-slate-400">
            Restoring updates your active session only — click Save changes to m.db to write to disk.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded text-[12.5px] font-medium bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 3. USB / Performance Drive Diff & Sync Modal
// ============================================================================

interface UsbDiffSyncModalProps {
  lib: EngineLibrary;
  tracks: TrackRow[];
  onClose: () => void;
  onStatus: (msg: string) => void;
  onAlert: (title: string, message: string, kind?: 'info' | 'warning' | 'error') => void;
  onConfirm: (
    title: string,
    message: string,
    opts?: { confirmLabel?: string; danger?: boolean }
  ) => Promise<boolean>;
}

type UsbDiffTab = 'playlists' | 'missing' | 'cues' | 'loops' | 'beatgrids' | 'tags';

export const UsbDiffSyncModal: React.FC<UsbDiffSyncModalProps> = ({
  lib,
  tracks,
  onClose,
  onStatus,
  onAlert,
  onConfirm,
}) => {
  const [usbBytes, setUsbBytes] = useState<Uint8Array | null>(null);
  const [usbName, setUsbName] = useState<string>('');
  const [report, setReport] = useState<UsbDiffReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [building, setBuilding] = useState(false);
  const [activeTab, setActiveTab] = useState<UsbDiffTab>('playlists');
  const [syncCues, setSyncCues] = useState(true);
  const [syncLoops, setSyncLoops] = useState(true);
  const [syncBeatgrids, setSyncBeatgrids] = useState(true);
  const [syncTags, setSyncTags] = useState(true);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handlePickUsbDb = async (file: File | undefined) => {
    if (!file) return;
    setLoading(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const diff = await compareDesktopAndUsbLibrary(lib, buf, file.name);
      setUsbBytes(buf);
      setUsbName(file.name);
      setReport(diff);
      onStatus(`Compared desktop m.db against USB "${file.name}" (${diff.matchedTrackCount} matched track(s)).`);
    } catch (err) {
      onAlert(
        'USB m.db Compare Failed',
        err instanceof Error ? err.message : 'Could not open selected USB m.db file.',
        'error'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleBuildSyncedUsb = async () => {
    if (!usbBytes || !report) return;
    if (!syncCues && !syncLoops && !syncBeatgrids && !syncTags) {
      onAlert('Select Sync Categories', 'Enable at least one category (Cues, Loops, Beatgrids, or Tags) to sync.', 'warning');
      return;
    }
    const ok = await onConfirm(
      'Build Synced USB m.db Download?',
      `Create a synced copy of "${usbName}" with selected desktop updates:\n\n• Hot Cues: ${syncCues ? `${report.outdatedCues.length} track(s)` : 'Skipped'}\n• Saved Loops: ${syncLoops ? `${report.outdatedLoops.length} track(s)` : 'Skipped'}\n• Beatgrids: ${syncBeatgrids ? `${report.outdatedBeatgrids.length} track(s) (locked grids skipped)` : 'Skipped'}\n• Tags & Keys: ${syncTags ? `${report.outdatedTags.length} track(s)` : 'Skipped'}\n\nYour original USB drive is NEVER modified directly — the updated m.db is downloaded so you can inspect and copy it safely.`,
      { confirmLabel: 'Build Synced USB m.db' }
    );
    if (!ok) return;

    setBuilding(true);
    try {
      const res = await buildSyncedUsbDbBytes(lib, usbBytes, usbName, {
        syncCues,
        syncLoops,
        syncBeatgrids,
        syncTags,
      });
      triggerBlobDownload('m_usb_synced.db', res.bytes, 'application/octet-stream');
      onStatus(
        `Downloaded synced USB m.db (${res.updatedTracks} track(s): ${res.cuesSynced} cues, ${res.loopsSynced} loops, ${res.gridsSynced} beatgrids, ${res.tagsSynced} tags).`
      );
    } catch (err) {
      onAlert('USB Sync Build Failed', err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBuilding(false);
    }
  };

  const handleExportMissingM3u = () => {
    if (!report || !report.missingTracksOnUsb.length) return;
    const m3u = exportM3u8('Missing_On_USB', report.missingTracksOnUsb);
    triggerBlobDownload('missing-on-usb.m3u8', m3u, 'audio/x-mpegurl');
    onStatus(`Exported ${report.missingTracksOnUsb.length} missing track(s) to missing-on-usb.m3u8.`);
  };

  const trackById = useMemo(() => new Map(tracks.map((t) => [t.id, t])), [tracks]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 dark:bg-slate-950/75 backdrop-blur-[1px] p-4">
      <div className="w-full max-w-4xl max-h-[90vh] rounded-md bg-[#ffffff] dark:bg-slate-900 border border-[#d6deea] dark:border-slate-700 shadow-xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div>
            <div className="font-semibold text-[14px] text-[#141b26] dark:text-slate-100 flex items-center gap-2">
              <HardDrive size={15} className="text-[#0891b2] dark:text-cyan-400" />
              USB / Performance Drive Diff & Sync (Read-Only Scan)
            </div>
            <div className="text-[11.5px] text-[#4b586e] dark:text-slate-400 mt-0.5">
              Compare your open desktop <span className="font-mono-num">m.db</span> against a second USB drive <span className="font-mono-num">m.db</span> to catch outdated cues, loops, beatgrids, tags, or playlists before a gig.
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-white cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* Picker Bar */}
        <div className="px-4 py-2.5 bg-[#f8fafc] dark:bg-slate-950 border-b border-[#e2e8f0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0 text-[12px]">
          <input
            ref={fileInputRef}
            type="file"
            accept=".db,.sqlite,.sqlite3"
            className="hidden"
            onChange={(e) => {
              void handlePickUsbDb(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1.5 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <HardDrive size={13} />
              {loading ? 'Scanning USB m.db...' : report ? 'Pick Different USB m.db...' : 'Load USB Drive m.db...'}
            </button>
            {report && (
              <span className="font-mono-num text-[11.5px] text-[#4b586e] dark:text-slate-300">
                USB: <strong>{report.usbFileName}</strong> ({report.usbTrackCount} tracks · {report.matchedTrackCount} matched)
              </span>
            )}
          </div>
          {report && report.missingTracksOnUsb.length > 0 && (
            <button
              type="button"
              onClick={handleExportMissingM3u}
              className="px-2.5 py-1 rounded bg-white dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[11.5px] text-[#141b26] dark:text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <Download size={12} />
              Export Missing (.m3u8)
            </button>
          )}
        </div>

        {/* Category Tabs */}
        {report && (
          <div className="grid grid-cols-6 bg-[#eef2f7] dark:bg-slate-950 border-b border-[#d6deea] dark:border-slate-800 text-[11px] font-semibold shrink-0">
            {(
              [
                ['playlists', `Playlists (${report.playlistDiffs.length})`],
                ['missing', `Missing (${report.missingTracksOnUsb.length})`],
                ['cues', `Cues (${report.outdatedCues.length})`],
                ['loops', `Loops (${report.outdatedLoops.length})`],
                ['beatgrids', `Grids (${report.outdatedBeatgrids.length})`],
                ['tags', `Tags (${report.outdatedTags.length})`],
              ] as [UsbDiffTab, string][]
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setActiveTab(k)}
                className={`py-2 px-1 text-center border-b-2 cursor-pointer transition-colors truncate ${
                  activeTab === k
                    ? 'bg-[#ffffff] dark:bg-slate-900 border-[#0891b2] dark:border-cyan-400 text-[#0c4a6e] dark:text-cyan-300'
                    : 'border-transparent text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-100'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-2 text-[12px]">
          {!report ? (
            <div className="py-12 text-center text-[#64748b] dark:text-slate-400 space-y-1">
              <p>Select the <span className="font-mono-num">Engine Library/Database2/m.db</span> from your performance USB drive.</p>
              <p className="text-[11.5px]">Your USB drive is read safely without writing anything until you explicitly build & download a synced copy.</p>
            </div>
          ) : activeTab === 'playlists' ? (
            report.playlistDiffs.length === 0 ? (
              <div className="py-8 text-center text-[#059669] dark:text-emerald-400 font-medium">
                All playlists match between Desktop and USB!
              </div>
            ) : (
              report.playlistDiffs.map((pd, i) => (
                <div
                  key={`${pd.title}-${i}`}
                  className="p-2.5 rounded border border-[#d6deea] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-800/70 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-semibold text-[#141b26] dark:text-slate-100">{pd.title}</div>
                    <div className="text-[11px] font-mono-num text-[#4b586e] dark:text-slate-400">
                      Desktop: {pd.desktopCount} track(s) · USB: {pd.usbCount} track(s)
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded text-[10.5px] font-semibold ${
                        pd.status === 'missing_on_usb'
                          ? 'bg-[#fee2e2] dark:bg-red-950 text-[#b91c1c] dark:text-red-300'
                          : pd.status === 'count_mismatch'
                          ? 'bg-[#fef3c7] dark:bg-amber-950 text-[#b45309] dark:text-amber-300'
                          : 'bg-[#e0f2fe] dark:bg-cyan-950 text-[#0c4a6e] dark:text-cyan-300'
                      }`}
                    >
                      {pd.status === 'missing_on_usb'
                        ? 'Missing on USB'
                        : pd.status === 'count_mismatch'
                        ? 'Out of date'
                        : 'USB Only'}
                    </span>
                    {pd.desktopPlaylistId !== null && (
                      <button
                        type="button"
                        onClick={() => {
                          const ids = lib.playlistTracks(pd.desktopPlaylistId!);
                          const listTracks = ids
                            .map((id) => trackById.get(id))
                            .filter((t): t is TrackRow => Boolean(t));
                          const m3u = exportM3u8(pd.title, listTracks);
                          const safe = pd.title.replace(/[^a-z0-9_-]+/gi, '_').toLowerCase();
                          triggerBlobDownload(`${safe}.m3u8`, m3u, 'audio/x-mpegurl');
                          onStatus(`Exported playlist "${pd.title}" (${listTracks.length} tracks) as M3U8.`);
                        }}
                        className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-[#cbd5e1] dark:border-slate-700 text-[11px] hover:bg-[#eef2f7] dark:hover:bg-slate-800 cursor-pointer"
                      >
                        .m3u8
                      </button>
                    )}
                  </div>
                </div>
              ))
            )
          ) : activeTab === 'missing' ? (
            report.missingTracksOnUsb.length === 0 ? (
              <div className="py-8 text-center text-[#059669] dark:text-emerald-400 font-medium">
                Every desktop track is present on the USB drive!
              </div>
            ) : (
              report.missingTracksOnUsb.slice(0, 200).map((t) => (
                <div
                  key={t.id}
                  className="px-2.5 py-1.5 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-800/70 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[#141b26] dark:text-slate-100 truncate">
                      {t.artist ? `${t.artist} – ${t.title}` : t.title || t.filename}
                    </div>
                    <div className="text-[10.5px] font-mono-num text-[#64748b] dark:text-slate-400 truncate">
                      {t.filename || t.path}
                    </div>
                  </div>
                  <span className="font-mono-num text-[11px] text-[#4b586e] dark:text-slate-400 shrink-0">
                    {t.bpmAnalyzed ? `${t.bpmAnalyzed.toFixed(1)} BPM` : '—'}
                  </span>
                </div>
              ))
            )
          ) : (
            (() => {
              const list =
                activeTab === 'cues'
                  ? report.outdatedCues
                  : activeTab === 'loops'
                  ? report.outdatedLoops
                  : activeTab === 'beatgrids'
                  ? report.outdatedBeatgrids
                  : report.outdatedTags;
              if (!list.length) {
                return (
                  <div className="py-8 text-center text-[#059669] dark:text-emerald-400 font-medium">
                    No differences in this category — Desktop and USB are in sync!
                  </div>
                );
              }
              return list.slice(0, 200).map((d) => (
                <div
                  key={d.desktopTrack.id}
                  className="px-2.5 py-1.5 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-800/70 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[#141b26] dark:text-slate-100 truncate">
                      {d.desktopTrack.artist
                        ? `${d.desktopTrack.artist} – ${d.desktopTrack.title}`
                        : d.desktopTrack.title || d.desktopTrack.filename}
                    </div>
                    <div className="text-[11px] text-[#0891b2] dark:text-cyan-400">{d.reason}</div>
                  </div>
                  <span className="text-[10.5px] font-mono-num text-[#64748b] dark:text-slate-400">
                    USB #{d.usbTrack.id}
                  </span>
                </div>
              ));
            })()
          )}
        </div>

        {/* Footer with Sync Build Controls */}
        <div className="px-4 py-2.5 bg-[#f4f6fa] dark:bg-slate-950 border-t border-[#e2e8f0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0 text-[11.5px]">
          {report ? (
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1 cursor-pointer text-[#141b26] dark:text-slate-200">
                <input type="checkbox" checked={syncCues} onChange={(e) => setSyncCues(e.target.checked)} className="accent-[#0891b2]" />
                Cues ({report.outdatedCues.length})
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer text-[#141b26] dark:text-slate-200">
                <input type="checkbox" checked={syncLoops} onChange={(e) => setSyncLoops(e.target.checked)} className="accent-[#0891b2]" />
                Loops ({report.outdatedLoops.length})
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer text-[#141b26] dark:text-slate-200">
                <input type="checkbox" checked={syncBeatgrids} onChange={(e) => setSyncBeatgrids(e.target.checked)} className="accent-[#0891b2]" />
                Beatgrids ({report.outdatedBeatgrids.length})
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer text-[#141b26] dark:text-slate-200">
                <input type="checkbox" checked={syncTags} onChange={(e) => setSyncTags(e.target.checked)} className="accent-[#0891b2]" />
                Tags ({report.outdatedTags.length})
              </label>
            </div>
          ) : (
            <span className="text-[#4b586e] dark:text-slate-400">Read-only comparison until you build a download.</span>
          )}
          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded text-[12.5px] bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-700 text-[#141b26] dark:text-slate-200 cursor-pointer"
            >
              Close
            </button>
            {report && (
              <button
                type="button"
                disabled={building}
                onClick={() => void handleBuildSyncedUsb()}
                className="px-3.5 py-1.5 rounded text-[12.5px] font-semibold bg-[#059669] hover:bg-[#047857] disabled:opacity-50 text-white flex items-center gap-1.5 cursor-pointer"
              >
                <Download size={13} />
                {building ? 'Building...' : 'Build Synced USB m.db...'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
