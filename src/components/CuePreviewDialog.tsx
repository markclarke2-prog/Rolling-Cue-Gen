import React, { useEffect, useState } from 'react';
import { argbHex } from '../core/autocue';
import { PreviewPlanItem, fmtTime } from '../core/planRunner';
import { CueCanvas } from './CueCanvas';

interface CuePreviewDialogProps {
  updates: Map<number, Uint8Array>;
  previews: Map<number, PreviewPlanItem>;
  skipped: number;
  isPlayingTrackId: number | null;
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
      if (e.key >= '1' && e.key <= '8') {
        const idx = parseInt(e.key, 10) - 1;
        if (currentPreview && idx < currentPreview.cues.length) {
          e.preventDefault();
          setSelectedCueIdx(idx);
          handlePlayCue(idx);
        }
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="w-full max-w-[1160px] h-[660px] max-h-[92vh] bg-[#12151c] border border-[#2a3140] rounded-lg shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 pt-4 pb-2 border-b border-[#222836]">
          <h2 className="text-[18px] font-bold text-[#e8ecf4]">Preview cues before writing</h2>
          <p className="text-[12px] text-[#8b96a8] mt-0.5">
            {summary}. Nothing is written until you press Write - a backup of m.db is made first; close Engine DJ.
          </p>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 flex gap-4 px-5 py-3 overflow-hidden">
          {/* Left: Track checklist */}
          <div className="w-[46%] min-w-[320px] bg-[#1a1f29] border border-[#2a3140] rounded flex flex-col overflow-hidden">
            <div className="grid grid-cols-[54px_1fr_155px] bg-[#222836] text-[#8b96a8] text-[12px] font-semibold border-b border-[#2a3140] px-2 py-1.5 select-none">
              <div className="text-center">Write</div>
              <div>Track</div>
              <div>Analysed</div>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#222836]/60">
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
                      isSelected ? 'bg-[#2b4a55] text-white' : 'hover:bg-[#1e2430] text-[#e8ecf4]'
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
                            ? 'bg-[#37d0e0] border-[#37d0e0] text-[#06232a]'
                            : 'bg-[#222836] border-[#8b96a8] text-transparent'
                        }`}
                      >
                        ✓
                      </button>
                    </div>
                    <div className="truncate pr-2 font-medium">{p.title}</div>
                    <div className="truncate text-[12px] text-[#8b96a8] font-mono-num">{p.audio}</div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Selected track cue strip & table */}
          <div className="flex-1 min-w-0 flex flex-col gap-2.5 overflow-hidden">
            <div className="text-[15px] font-bold text-[#e8ecf4] truncate">
              {currentPreview
                ? `${currentPreview.title}${currentPreview.artist ? `  -  ${currentPreview.artist}` : ''}`
                : 'Select a track'}
            </div>

            <CueCanvas
              cues={currentPreview?.cues || []}
              total={currentPreview?.length || 0}
              bgClass="bg-[#1a1f29]"
              onCueClick={(secs, idx) => {
                setSelectedCueIdx(idx);
                handlePlayCue(idx);
              }}
            />

            {/* Cue table */}
            <div className="flex-1 min-h-0 bg-[#1a1f29] border border-[#2a3140] rounded flex flex-col overflow-hidden">
              <div className="grid grid-cols-[64px_1fr_80px_80px] bg-[#222836] text-[#8b96a8] text-[12px] font-semibold border-b border-[#2a3140] px-2 py-1.5">
                <div className="text-center">Pad</div>
                <div>Cue</div>
                <div className="text-center">Time</div>
                <div className="text-center">Bar</div>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-[#222836]/60">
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
                        active ? 'bg-[#2b4a55]' : 'hover:bg-[#1e2430]'
                      }`}
                    >
                      <div className="flex items-center justify-center gap-1.5 font-mono-num font-bold" style={{ color: colour }}>
                        <span
                          className="inline-block w-3 h-3 rounded-[2px]"
                          style={{ backgroundColor: colour }}
                        />
                        {idx + 1}
                      </div>
                      <div className="font-semibold truncate pr-2" style={{ color: colour }}>
                        {label}
                      </div>
                      <div className="text-center font-mono-num text-[#e8ecf4]">
                        {fmtTime(secs * 1000)}
                      </div>
                      <div className="text-center font-mono-num text-[#8b96a8]">
                        {barVal}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Cue audition controls */}
            <div className="flex items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => handlePlayCue(selectedCueIdx)}
                className="px-3.5 py-1.5 rounded bg-[#37d0e0] hover:bg-[#1d9aa8] text-[#06232a] text-[13px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                ▶ Play cue
              </button>
              <button
                type="button"
                onClick={handleStop}
                className="px-3 py-1.5 rounded bg-[#222836] hover:bg-[#2c3444] text-[#e8ecf4] text-[13px] cursor-pointer whitespace-nowrap shrink-0"
              >
                ■ Stop
              </button>
              <span className="text-[12px] text-[#8b96a8] truncate ml-1">{playNote}</span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[#222836] flex items-center justify-between bg-[#12151c]">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => tickAll(true)}
              className="px-3 py-1.5 rounded bg-[#222836] hover:bg-[#2c3444] text-[#e8ecf4] text-[13px] cursor-pointer"
            >
              Tick all
            </button>
            <button
              type="button"
              onClick={() => tickAll(false)}
              className="px-3 py-1.5 rounded bg-[#222836] hover:bg-[#2c3444] text-[#e8ecf4] text-[13px] cursor-pointer"
            >
              Untick all
            </button>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-[13px] text-[#8b96a8] font-mono-num">
              {ticked.size} of {ids.length} ticked
            </span>
            <button
              type="button"
              onClick={() => {
                handleStop();
                onCancel();
              }}
              className="px-4 py-1.5 rounded bg-[#222836] hover:bg-[#2c3444] text-[#e8ecf4] text-[13px] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                handleStop();
                onApprove(ticked);
              }}
              className="px-4 py-1.5 rounded bg-[#37d0e0] hover:bg-[#1d9aa8] text-[#06232a] text-[13px] font-semibold cursor-pointer"
            >
              Write to Engine DJ
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
