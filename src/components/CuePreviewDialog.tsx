import React, { useEffect, useState } from 'react';
import { Play, Square } from 'lucide-react';
import { argbHex } from '../core/autocue';
import { inspectBeatgrid } from '../core/djayPro';
import { getCuePadNumberFromKeyEvent } from '../core/keyboard';
import { PreviewPlanItem, fmtTime } from '../core/planRunner';
import { WaveformTheme } from '../core/settingsStore';
import { CueCanvas } from './CueCanvas';
import { infoTip } from './InfoTooltip';

interface CuePreviewDialogProps {
  updates: Map<number, Uint8Array>;
  previews: Map<number, PreviewPlanItem>;
  skipped: number;
  isPlayingTrackId: number | null;
  waveformTheme?: WaveformTheme;
  showCueBars?: boolean;
  cueFontSize?: number;
  onPlayCue: (trackId: number, seconds: number, label: string) => boolean | Promise<boolean>;
  onStopPlay: () => void;
  onApprove: (approvedIds: Set<number>) => void;
  onCancel: () => void;
}

export const CuePreviewDialog: React.FC<CuePreviewDialogProps> = ({
  updates,
  previews,
  skipped,
  isPlayingTrackId,
  waveformTheme = 'club_rgb',
  showCueBars = true,
  cueFontSize = 0,
  onPlayCue,
  onStopPlay,
  onApprove,
  onCancel,
}) => {
  const ids = Array.from(updates.keys()).filter((tid) => previews.has(tid));
  const [ticked, setTicked] = useState<Set<number>>(() => new Set(ids));
  const [selectedId, setSelectedId] = useState<number | null>(ids.length ? ids[0] : null);
  const [selectedCueIdx, setSelectedCueIdx] = useState<number>(0);
  const [playNote, setPlayNote] = useState<string>(
    'Double-click a cue or press 1-8 to hear it - while playing, click a cue to jump'
  );

  const currentPreview = selectedId !== null ? previews.get(selectedId) : undefined;
  const heard = ids.filter((t) => (previews.get(t)?.cover ?? 0) >= 0.98).length;

  const toggleTick = (tid: number) => {
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(tid)) next.delete(tid);
      else next.add(tid);
      return next;
    });
  };

  const tickAll = (on: boolean) => {
    setTicked(on ? new Set(ids) : new Set());
  };

  const handlePlayCue = async (cueIndex = selectedCueIdx) => {
    if (selectedId === null || !currentPreview || !currentPreview.cues.length) return;
    const idx = Math.max(0, Math.min(currentPreview.cues.length - 1, cueIndex));
    const [label, secs] = currentPreview.cues[idx];
    const ok = await onPlayCue(selectedId, secs, label);
    if (ok) {
      setPlayNote(`Playing from ${label} (${fmtTime(secs * 1000)})`);
    } else {
      setPlayNote('Audio file not attached for this track');
    }
  };

  const handleStop = () => {
    onStopPlay();
    setPlayNote('Double-click a cue or press 1-8 to hear it - while playing, click a cue to jump');
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleStop();
        onCancel();
        return;
      }
      const padIdx = getCuePadNumberFromKeyEvent(e);
      if (padIdx !== null && currentPreview && padIdx < currentPreview.cues.length) {
        e.preventDefault();
        setSelectedCueIdx(padIdx);
        void handlePlayCue(padIdx);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  let summary = `${ids.length} track(s) ready.  ${heard} analysed from start to finish from the audio`;
  if (heard < ids.length) {
    summary += `, ${ids.length - heard} from the beat grid only`;
  }
  if (skipped) {
    summary += `.  ${skipped} skipped (already have cues)`;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-[1px] p-4">
      <div className="w-full max-w-[1160px] h-[660px] max-h-[92vh] bg-[#f4f6fa] dark:bg-[#111827] border border-[#d6deea] dark:border-slate-700 rounded-lg shadow-xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 pt-4 pb-2.5 bg-[#ffffff] dark:bg-[#161f2e] border-b border-[#e2e8f0] dark:border-slate-700 shrink-0">
          <h2 className="text-[18px] font-bold text-[#141b26] dark:text-slate-100">Preview cues before writing</h2>
          <p className="text-[12px] text-[#4b586e] dark:text-slate-400 mt-0.5">
            {summary}. Nothing is written until you press Write - a backup of m.db is made first; close Engine DJ.
          </p>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-4 px-5 py-3 overflow-y-auto md:overflow-hidden">
          {/* Left: Track checklist */}
          <div className="w-full md:w-[46%] md:min-w-[300px] min-h-[160px] max-h-[240px] md:max-h-none shrink-0 md:shrink bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded flex flex-col overflow-hidden">
            <div className="grid grid-cols-[54px_1fr_155px] bg-[#eef2f7] dark:bg-[#1e293b] text-[#4b586e] dark:text-slate-300 text-[12px] font-semibold border-b border-[#d6deea] dark:border-slate-700 px-2 py-1.5 select-none items-center">
              <button
                type="button"
                onClick={() => tickAll(ticked.size < ids.length)}
                {...infoTip('Write Column', 'Click to toggle ticking or unticking all previewed tracks for writing to m.db.')}
                className="text-center hover:text-[#0891b2] dark:hover:text-cyan-400 cursor-pointer"
              >
                Write
              </button>
              <div>Track</div>
              <div>Analysed</div>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#e2e8f0] dark:divide-slate-700/80">
              {ids.map((tid) => {
                const p = previews.get(tid)!;
                const isSelected = tid === selectedId;
                const isTicked = ticked.has(tid);
                return (
                  <div
                    key={tid}
                    onClick={() => {
                      setSelectedId(tid);
                      setSelectedCueIdx(0);
                    }}
                    className={`grid grid-cols-[54px_1fr_155px] items-center px-2 py-1.5 text-[13px] cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-[#e0f2fe] dark:bg-cyan-950/60 text-[#0c2432] dark:text-cyan-100 font-medium'
                        : 'hover:bg-[#f8fafc] dark:hover:bg-slate-800/60 text-[#141b26] dark:text-slate-200'
                    }`}
                  >
                    <div
                      className="flex justify-center"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleTick(tid);
                      }}
                    >
                      <button
                        type="button"
                        className={`w-4 h-4 rounded-[3px] border flex items-center justify-center text-[11px] font-bold cursor-pointer ${
                          isTicked
                            ? 'bg-[#0891b2] border-[#0891b2] text-white'
                            : 'bg-[#ffffff] dark:bg-slate-800 border-[#94a3b8] dark:border-slate-600 text-transparent'
                        }`}
                      >
                        ✓
                      </button>
                    </div>
                    <div className="truncate pr-2 font-medium">{p.title}</div>
                    <div className="truncate text-[12px] text-[#4b586e] dark:text-slate-400 font-mono-num">{p.audio}</div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Selected track cue strip & table */}
          <div className="flex-1 min-w-0 min-h-[240px] md:min-h-0 flex flex-col gap-2.5 overflow-hidden">
            <div className="text-[15px] font-bold text-[#141b26] dark:text-slate-100 truncate">
              {currentPreview
                ? `${currentPreview.title}${currentPreview.artist ? `  -  ${currentPreview.artist}` : ''}`
                : 'Select a track'}
            </div>

            <CueCanvas
              cues={currentPreview?.cues || []}
              total={currentPreview?.length || 0}
              bars={currentPreview?.bars}
              beat={currentPreview?.beat || null}
              bands={currentPreview?.bands || null}
              fluidInfo={currentPreview?.beat ? inspectBeatgrid(currentPreview.beat) : null}
              fontSize={cueFontSize}
              waveformTheme={waveformTheme}
              showCueBars={showCueBars}
              loops={currentPreview?.loops}
              bgClass="bg-[#ffffff] dark:bg-[#0d1522]"
              onCueClick={(_secs, idx) => {
                setSelectedCueIdx(idx);
                handlePlayCue(idx);
              }}
            />

            {/* Cue table */}
            <div className="flex-1 min-h-[100px] bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded flex flex-col overflow-hidden">
              <div className="grid grid-cols-[64px_1fr_80px_80px] bg-[#eef2f7] dark:bg-[#1e293b] text-[#4b586e] dark:text-slate-300 text-[12px] font-semibold border-b border-[#d6deea] dark:border-slate-700 px-2 py-1.5">
                <div className="text-center">Pad 1-8</div>
                <div>Cue</div>
                <div className="text-center">Time</div>
                <div className="text-center">Bar</div>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-[#e2e8f0] dark:divide-slate-700/80">
                {(currentPreview?.cues || []).map(([label, secs, rgba], idx) => {
                  const colour = argbHex(rgba);
                  const barVal =
                    currentPreview?.bars &&
                    idx < currentPreview.bars.length &&
                    currentPreview.bars[idx] !== null
                      ? String(currentPreview.bars[idx])
                      : '';
                  const active = idx === selectedCueIdx;
                  return (
                    <div
                      key={idx}
                      onClick={() => {
                        setSelectedCueIdx(idx);
                        if (selectedId !== null && isPlayingTrackId === selectedId) {
                          handlePlayCue(idx);
                        }
                      }}
                      onDoubleClick={() => {
                        setSelectedCueIdx(idx);
                        handlePlayCue(idx);
                      }}
                      className={`grid grid-cols-[64px_1fr_80px_80px] items-center px-2 py-1.5 text-[13px] cursor-pointer ${
                        active ? 'bg-[#e0f2fe] dark:bg-cyan-950/60' : 'hover:bg-[#f8fafc] dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <div className="flex items-center justify-center gap-1.5 font-mono-num font-bold text-[#141b26] dark:text-slate-100">
                        <span
                          className="inline-block w-3 h-3 rounded-[2px] border border-slate-900/20"
                          style={{ backgroundColor: colour }}
                        />
                        {idx + 1}
                      </div>
                      <div className="font-semibold truncate pr-2 text-[#141b26] dark:text-slate-100">
                        {label}
                      </div>
                      <div className="text-center font-mono-num text-[#141b26] dark:text-slate-200">
                        {fmtTime(secs * 1000)}
                      </div>
                      <div className="text-center font-mono-num text-[#4b586e] dark:text-slate-400">
                        {barVal}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Cue audition controls */}
            <div className="flex items-center gap-2 pt-0.5 shrink-0">
              <button
                type="button"
                disabled={!currentPreview || !currentPreview.cues.length}
                {...infoTip('Play Cue', 'Auditions the selected hot cue marker from its exact bar position.')}
                onClick={() => handlePlayCue(selectedCueIdx)}
                className="px-3.5 py-1.5 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:opacity-45 text-white text-[13px] font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Play size={12} />
                Play cue
              </button>
              <button
                type="button"
                {...infoTip('Stop Playback', 'Stops cue audition playback.')}
                onClick={handleStop}
                className="px-3 py-1.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[13px] flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Square size={11} />
                Stop
              </button>
              <span className="text-[12px] text-[#4b586e] dark:text-slate-400 truncate ml-1">{playNote}</span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[#e2e8f0] dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 bg-[#ffffff] dark:bg-[#161f2e] shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              {...infoTip('Tick All Tracks', 'Includes every analysed track in this write batch.')}
              onClick={() => tickAll(true)}
              className="px-3 py-1.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[13px] cursor-pointer whitespace-nowrap shrink-0"
            >
              Tick all
            </button>
            <button
              type="button"
              {...infoTip('Untick All Tracks', 'Clears all track ticks so you can choose specific tracks manually.')}
              onClick={() => tickAll(false)}
              className="px-3 py-1.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[13px] cursor-pointer whitespace-nowrap shrink-0"
            >
              Untick all
            </button>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-[13px] text-[#4b586e] dark:text-slate-400 font-mono-num whitespace-nowrap">
              {ticked.size} of {ids.length} ticked
            </span>
            <button
              type="button"
              onClick={() => {
                handleStop();
                onCancel();
              }}
              className="px-4 py-1.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 text-[13px] cursor-pointer whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={ticked.size === 0}
              {...infoTip('Write Approved Cues', 'Creates an automatic m.db backup and writes hot cues for all ticked tracks.')}
              onClick={() => {
                handleStop();
                onApprove(ticked);
              }}
              className="px-4 py-1.5 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:bg-[#cbd5e1] disabled:text-[#64748b] dark:disabled:bg-slate-700 dark:disabled:text-slate-500 text-white text-[13px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              Write to Engine DJ ({ticked.size})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
