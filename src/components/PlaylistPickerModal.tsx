import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  ListMusic,
  Square,
  X,
} from 'lucide-react';
import {
  endRcgDrag,
  peekRcgDrag,
  readRcgDrop,
  startRcgDrag,
} from '../core/dragDrop';
import { EngineLibrary, PlaylistRow, TrackRow } from '../core/engineLib';
import { existingCueCount, fmtTime, keyName } from '../core/planRunner';
import { infoTip } from './InfoTooltip';

interface PlaylistPickerModalProps {
  lib: EngineLibrary;
  playlists: PlaylistRow[];
  rows: TrackRow[];
  initialPlaylistId?: number | null;
  initialTickedPlaylistIds?: number[];
  onApplyTracks: (
    trackIds: number[],
    mode: 'replace' | 'merge',
    suggestedTitle: string | undefined,
    selectedPlaylistIds: number[]
  ) => void;
  onClose: () => void;
}

export const PlaylistPickerModal: React.FC<PlaylistPickerModalProps> = ({
  lib,
  playlists,
  rows,
  initialPlaylistId,
  initialTickedPlaylistIds,
  onApplyTracks,
  onClose,
}) => {
  const [search, setSearch] = useState<string>('');
  const [tickedPlaylists, setTickedPlaylists] = useState<Set<number>>(() => {
    if (initialTickedPlaylistIds && initialTickedPlaylistIds.length > 0) {
      return new Set(initialTickedPlaylistIds);
    }
    if (initialPlaylistId !== null && initialPlaylistId !== undefined) {
      return new Set([initialPlaylistId]);
    }
    return new Set();
  });
  const [focusedPlId, setFocusedPlId] = useState<number | null>(() => {
    if (initialTickedPlaylistIds && initialTickedPlaylistIds.length > 0) {
      return initialTickedPlaylistIds[0];
    }
    if (initialPlaylistId !== null && initialPlaylistId !== undefined) return initialPlaylistId;
    return playlists[0]?.id ?? null;
  });
  const [expandedFolders, setExpandedFolders] = useState<Set<number>>(() => {
    const parents = new Set<number>();
    for (const p of playlists) {
      if (p.parent !== null) parents.add(p.parent);
    }
    return parents;
  });
  // Optional per-track overrides when user unticks specific tracks in preview pane
  const [excludedTrackIds, setExcludedTrackIds] = useState<Set<number>>(new Set());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const rowById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  const byParent = useMemo(() => {
    const map = new Map<number | null, PlaylistRow[]>();
    for (const p of playlists) {
      const list = map.get(p.parent) || [];
      list.push(p);
      map.set(p.parent, list);
    }
    return map;
  }, [playlists]);

  const getDescendantIds = (rootId: number): number[] => {
    const out = [rootId];
    const stack = [rootId];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const child of byParent.get(cur) || []) {
        out.push(child.id);
        stack.push(child.id);
      }
    }
    return out;
  };

  const toggleTickPlaylist = (plId: number) => {
    const branch = getDescendantIds(plId);
    setTickedPlaylists((prev) => {
      const next = new Set(prev);
      const willCheck = !next.has(plId);
      for (const id of branch) {
        if (willCheck) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const toggleExpandFolder = (plId: number) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(plId)) next.delete(plId);
      else next.add(plId);
      return next;
    });
  };

  // Unique tracks collected across all ticked playlists
  const collectedTrackIds = useMemo(() => {
    const set = new Set<number>();
    for (const lid of tickedPlaylists) {
      for (const tid of lib.playlistTracks(lid)) {
        if (!excludedTrackIds.has(tid)) {
          set.add(tid);
        }
      }
    }
    return Array.from(set);
  }, [lib, tickedPlaylists, excludedTrackIds]);

  const focusedPlaylist = useMemo(
    () => playlists.find((p) => p.id === focusedPlId) || null,
    [playlists, focusedPlId]
  );

  const focusedTracks = useMemo(() => {
    if (!focusedPlId) return [];
    const seen = new Set<number>();
    const out: TrackRow[] = [];
    for (const tid of lib.playlistTracks(focusedPlId)) {
      if (seen.has(tid)) continue;
      seen.add(tid);
      const tr = rowById.get(tid);
      if (tr) out.push(tr);
    }
    return out;
  }, [lib, focusedPlId, rowById]);

  const filteredPlaylists = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return null;
    return playlists.filter((p) => p.title.toLowerCase().includes(q));
  }, [playlists, search]);

  const suggestedName = useMemo(() => {
    const names = Array.from(tickedPlaylists)
      .map((id) => playlists.find((p) => p.id === id)?.title?.trim())
      .filter((n): n is string => Boolean(n));
    if (names.length === 1) return names[0];
    if (names.length > 1) {
      return names.length <= 3
        ? names.join(' + ')
        : `${names.slice(0, 2).join(' + ')} + ${names.length - 2} more`;
    }
    return undefined;
  }, [tickedPlaylists, playlists]);

  const renderTreeNodes = (parentId: number | null, depth = 0): React.ReactNode => {
    const children = byParent.get(parentId) || [];
    return children.map((pl) => {
      const sub = byParent.get(pl.id) || [];
      const hasKids = sub.length > 0;
      const isExpanded = expandedFolders.has(pl.id);
      const isTicked = tickedPlaylists.has(pl.id);
      const isFocused = focusedPlId === pl.id;

      return (
        <React.Fragment key={pl.id}>
          <div
            draggable
            onDragStart={(e) =>
              startRcgDrag(e, { kind: 'playlist', playlistId: pl.id, source: 'modal' }, pl.title)
            }
            onDragEnd={endRcgDrag}
            onClick={() => setFocusedPlId(pl.id)}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            className={`flex items-center gap-1.5 pr-2.5 py-1.5 text-[12.5px] cursor-pointer border-b border-[#f1f5f9] dark:border-slate-800 transition-colors ${
              isFocused
                ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100 font-medium'
                : 'hover:bg-[#f8fafc] dark:hover:bg-slate-800/60 text-[#141b26] dark:text-slate-200'
            }`}
          >
            {hasKids ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleExpandFolder(pl.id);
                }}
                className="w-4 h-4 flex items-center justify-center text-[#64748b] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-100 shrink-0 cursor-pointer"
                aria-label={isExpanded ? 'Collapse folder' : 'Expand folder'}
              >
                {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
            ) : (
              <span className="w-4 shrink-0" />
            )}

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleTickPlaylist(pl.id);
                setFocusedPlId(pl.id);
              }}
              className="text-[#0891b2] dark:text-cyan-400 shrink-0 cursor-pointer flex items-center"
              {...infoTip(
                isTicked ? 'Unselect Playlist' : 'Select Playlist',
                'Include or exclude this playlist (and nested sub-playlists) in your Playlist Creator pool.'
              )}
            >
              {isTicked ? (
                <CheckSquare size={15} />
              ) : (
                <Square size={15} className="text-[#94a3b8] dark:text-slate-500" />
              )}
            </button>

            <span className="text-[#64748b] dark:text-slate-400 shrink-0">
              {hasKids ? (
                isExpanded ? (
                  <FolderOpen size={13} />
                ) : (
                  <Folder size={13} />
                )
              ) : (
                <ListMusic size={13} />
              )}
            </span>

            <span className="flex-1 truncate">{pl.title}</span>

            <span className="font-mono-num text-[11px] text-[#64748b] dark:text-slate-400 shrink-0">
              {pl.count}
            </span>
          </div>

          {hasKids && isExpanded && renderTreeNodes(pl.id, depth + 1)}
        </React.Fragment>
      );
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-[1px] p-4">
      <div className="w-full max-w-[1040px] h-[640px] max-h-[92vh] bg-[#f4f6fa] dark:bg-[#111827] border border-[#d6deea] dark:border-slate-700 rounded-lg shadow-xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3 bg-[#ffffff] dark:bg-[#161f2e] border-b border-[#e2e8f0] dark:border-slate-700 flex items-center justify-between gap-3 shrink-0">
          <div>
            <h2 className="text-[16px] font-bold text-[#141b26] dark:text-slate-100">
              Choose Playlists to Mix
            </h2>
            <p className="text-[12px] text-[#4b586e] dark:text-slate-400">
              Tick one or more Engine DJ playlists on the left, inspect their tracks on the right, then send them to Playlist Creator.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-100 hover:bg-[#eef2f7] dark:hover:bg-slate-800 cursor-pointer shrink-0"
            aria-label="Close playlists window"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-3 p-4 overflow-y-auto md:overflow-hidden">
          {/* Left Pane: Playlists Tree */}
          <div className="w-full md:w-[44%] md:min-w-[290px] min-h-[160px] max-h-[260px] md:max-h-none shrink-0 md:shrink bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded flex flex-col overflow-hidden">
            <div className="p-2 border-b border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-[#0d1522] space-y-1.5">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search playlists..."
                autoFocus
                className="w-full px-2.5 py-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-[#ffffff] dark:bg-[#111827] text-[12.5px] text-[#141b26] dark:text-slate-100 focus:outline-none focus:border-[#0891b2]"
              />
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    {...infoTip('Tick All Playlists', 'Selects every Engine DJ playlist in the tree.')}
                    onClick={() => setTickedPlaylists(new Set(playlists.map((p) => p.id)))}
                    className="px-2 py-0.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 cursor-pointer whitespace-nowrap"
                  >
                    Tick all
                  </button>
                  <button
                    type="button"
                    {...infoTip('Untick All Playlists', 'Clears all ticked playlists and track exclusions.')}
                    onClick={() => {
                      setTickedPlaylists(new Set());
                      setExcludedTrackIds(new Set());
                    }}
                    className="px-2 py-0.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 cursor-pointer whitespace-nowrap"
                  >
                    Untick all
                  </button>
                </div>
                <span className="font-mono-num text-[#0891b2] dark:text-cyan-400 font-semibold">
                  {tickedPlaylists.size} ticked
                </span>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto">
              {playlists.length === 0 ? (
                <div className="p-4 text-center text-[12px] text-[#64748b] dark:text-slate-400">
                  No synced Engine DJ playlists found.
                </div>
              ) : filteredPlaylists !== null ? (
                filteredPlaylists.length === 0 ? (
                  <div className="p-4 text-center text-[12px] text-[#64748b] dark:text-slate-400">
                    No playlists match &quot;{search}&quot;.
                  </div>
                ) : (
                  filteredPlaylists.map((pl) => {
                    const isTicked = tickedPlaylists.has(pl.id);
                    const isFocused = focusedPlId === pl.id;
                    return (
                      <div
                        key={pl.id}
                        onClick={() => setFocusedPlId(pl.id)}
                        className={`flex items-center gap-2 px-3 py-1.5 text-[12.5px] cursor-pointer border-b border-[#f1f5f9] dark:border-slate-800 ${
                          isFocused
                            ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100 font-medium'
                            : 'hover:bg-[#f8fafc] dark:hover:bg-slate-800/60 text-[#141b26] dark:text-slate-200'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleTickPlaylist(pl.id);
                            setFocusedPlId(pl.id);
                          }}
                          className="text-[#0891b2] dark:text-cyan-400 shrink-0 cursor-pointer flex items-center"
                        >
                          {isTicked ? (
                            <CheckSquare size={15} />
                          ) : (
                            <Square size={15} className="text-[#94a3b8] dark:text-slate-500" />
                          )}
                        </button>
                        <ListMusic size={13} className="text-[#64748b] dark:text-slate-400 shrink-0" />
                        <span className="flex-1 truncate">{pl.title}</span>
                        <span className="font-mono-num text-[11px] text-[#64748b] dark:text-slate-400 shrink-0">
                          {pl.count}
                        </span>
                      </div>
                    );
                  })
                )
              ) : (
                renderTreeNodes(null, 0)
              )}
            </div>
          </div>

          {/* Right Pane: Highlighted Playlist Track Preview */}
          <div
            onDragOver={(e) => {
              const peek = peekRcgDrag(e);
              if (peek?.kind === 'playlist') {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
              }
            }}
            onDrop={(e) => {
              const payload = readRcgDrop(e);
              if (payload?.kind === 'playlist') {
                e.preventDefault();
                setFocusedPlId(payload.playlistId);
                const branch = getDescendantIds(payload.playlistId);
                setTickedPlaylists((prev) => {
                  const next = new Set(prev);
                  for (const id of branch) next.add(id);
                  return next;
                });
              }
            }}
            className="flex-1 min-w-0 min-h-[220px] md:min-h-0 bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded flex flex-col overflow-hidden"
          >
            <div className="px-3 py-2 bg-[#f8fafc] dark:bg-[#0d1522] border-b border-[#e2e8f0] dark:border-slate-700 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[#141b26] dark:text-slate-100 truncate">
                  {focusedPlaylist ? focusedPlaylist.title : 'Select a playlist to preview'}
                </div>
                <div className="text-[11px] text-[#4b586e] dark:text-slate-400 font-mono-num">
                  {focusedPlaylist
                    ? `${focusedTracks.length} track(s) in this playlist`
                    : 'Click any playlist on the left'}
                </div>
              </div>

              {focusedPlaylist && focusedTracks.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (!tickedPlaylists.has(focusedPlaylist.id)) {
                      const branch = getDescendantIds(focusedPlaylist.id);
                      setTickedPlaylists((prev) => {
                        const next = new Set(prev);
                        for (const id of branch) next.add(id);
                        return next;
                      });
                    }
                  }}
                  className="px-2.5 py-1 rounded bg-[#e0f2fe] hover:bg-[#bae6fd] dark:bg-cyan-950/60 dark:hover:bg-cyan-900/70 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200 text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                >
                  {tickedPlaylists.has(focusedPlaylist.id) ? 'Playlist Selected ✓' : '+ Tick This Playlist'}
                </button>
              )}
            </div>

            <div className="grid grid-cols-[36px_1fr_66px_54px_60px] bg-[#eef2f7] dark:bg-[#1e293b] text-[#4b586e] dark:text-slate-300 text-[11px] font-semibold border-b border-[#d6deea] dark:border-slate-700 px-2 py-1 select-none">
              <div className="text-center">Use</div>
              <div>Track</div>
              <div className="text-right pr-2">BPM</div>
              <div className="text-center">Key</div>
              <div className="text-right">Len</div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#eef2f7] dark:divide-slate-800">
              {focusedTracks.length === 0 ? (
                <div className="p-6 text-center text-[12px] text-[#64748b] dark:text-slate-400">
                  {focusedPlaylist
                    ? 'This playlist folder or list has no tracks.'
                    : 'Click a playlist on the left to inspect its tracks.'}
                </div>
              ) : (
                focusedTracks.map((t) => {
                  const isIncluded = !excludedTrackIds.has(t.id);
                  const cueCnt = existingCueCount(lib.performanceData(t.id));
                  const durMs = (t.length > 1e5 ? t.length / 1e7 : t.length || 0) * 1000;
                  return (
                    <label
                      key={t.id}
                      className="grid grid-cols-[36px_1fr_66px_54px_60px] items-center px-2 py-1.5 text-[12px] hover:bg-[#f8fafc] dark:hover:bg-slate-800/60 cursor-pointer"
                    >
                      <div className="flex justify-center">
                        <input
                          type="checkbox"
                          checked={isIncluded}
                          onChange={() => {
                            setExcludedTrackIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(t.id)) next.delete(t.id);
                              else next.add(t.id);
                              return next;
                            });
                          }}
                          className="accent-[#0891b2]"
                        />
                      </div>
                      <div className="min-w-0 pr-2">
                        <div className="font-medium text-[#141b26] dark:text-slate-100 truncate">
                          {t.title || t.filename}
                        </div>
                        <div className="text-[11px] text-[#4b586e] dark:text-slate-400 truncate">
                          {t.artist || 'Unknown artist'}
                          {cueCnt > 0 ? ` · ${cueCnt} cues` : ''}
                        </div>
                      </div>
                      <div className="text-right pr-2 font-mono-num text-[#141b26] dark:text-slate-200">
                        {t.bpmAnalyzed ? t.bpmAnalyzed.toFixed(1) : '—'}
                      </div>
                      <div className="text-center font-mono-num text-[#0891b2] dark:text-cyan-400 font-semibold">
                        {keyName(t.key) || '—'}
                      </div>
                      <div className="text-right font-mono-num text-[#4b586e] dark:text-slate-400">
                        {fmtTime(durMs)}
                      </div>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-[#ffffff] dark:bg-[#161f2e] border-t border-[#e2e8f0] dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="text-[12.5px] font-mono-num text-[#4b586e] dark:text-slate-400">
            Selected: <strong className="text-[#141b26] dark:text-slate-100">{tickedPlaylists.size}</strong> playlist(s) ·{' '}
            <strong className="text-[#0891b2] dark:text-cyan-400">{collectedTrackIds.length}</strong> unique track(s)
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[13px] cursor-pointer whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={collectedTrackIds.length === 0}
              onClick={() => {
                onApplyTracks(
                  collectedTrackIds,
                  'merge',
                  suggestedName,
                  Array.from(tickedPlaylists)
                );
                onClose();
              }}
              className="px-3.5 py-1.5 rounded bg-[#e0f2fe] hover:bg-[#bae6fd] dark:bg-cyan-950/60 dark:hover:bg-cyan-900/70 disabled:opacity-45 border border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200 text-[13px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              Add to Selection ({collectedTrackIds.length})
            </button>
            <button
              type="button"
              disabled={collectedTrackIds.length === 0}
              onClick={() => {
                onApplyTracks(
                  collectedTrackIds,
                  'replace',
                  suggestedName,
                  Array.from(tickedPlaylists)
                );
                onClose();
              }}
              className="px-4 py-1.5 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:bg-[#cbd5e1] disabled:text-[#64748b] dark:disabled:bg-slate-700 dark:disabled:text-slate-500 text-white text-[13px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              Use Selected Playlists ({collectedTrackIds.length})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
