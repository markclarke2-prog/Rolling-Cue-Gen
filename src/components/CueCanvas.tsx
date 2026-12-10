import React from 'react';
import { argbHex } from '../core/autocue';
import { CuePreviewTuple, fmtTime } from '../core/planRunner';

interface CueCanvasProps {
  cues: CuePreviewTuple[];
  total: number;
  message?: string;
  bgClass?: string;
  fontSize?: number;
  playheadSec?: number | null;
  onCueClick?: (seconds: number, index: number) => void;
}

export const CueCanvas: React.FC<CueCanvasProps> = ({
  cues,
  total,
  message = 'Select a track to see its cue points',
  bgClass = 'bg-[#222836]',
  fontSize = 0,
  playheadSec = null,
  onCueClick,
}) => {
  const ts = Math.max(10, (fontSize || 11));
  const shown = cues.slice(0, 8);
  const leftCol = shown.slice(0, 4);
  const rightCol = shown.slice(4, 8);

  return (
    <div
      className={`${bgClass} border border-[#2a3140] rounded px-3 py-2 flex flex-col justify-between select-none`}
      style={{ minHeight: 152 }}
    >
      {/* Top ruler header */}
      <div className="flex items-center gap-3">
        <span className="text-[11px] font-semibold tracking-wider text-[#8b96a8] whitespace-nowrap shrink-0">
          CUE POINTS
        </span>
        <div className="flex-1 h-px bg-[#2a3140]" />
        {total > 0 && (
          <span className="text-[11px] font-mono-num text-[#8b96a8] whitespace-nowrap shrink-0">
            {fmtTime(total * 1000)}
          </span>
        )}
      </div>

      {/* Empty state or proportional pad timeline */}
      {!cues.length || total <= 0 ? (
        <div className="flex-1 flex items-center text-[13px] text-[#8b96a8] py-3">
          {message || 'No cue points'}
        </div>
      ) : (
        <>
          <div className="relative h-7 mt-1.5 mb-2.5 flex items-center">
            <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-1 bg-[#161b24] rounded-full" />
            {playheadSec !== null && playheadSec >= 0 && total > 0 && (
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-[#37d0e0] z-20 pointer-events-none"
                style={{
                  left: `${Math.min(100, Math.max(0, (playheadSec / total) * 100))}%`,
                }}
              />
            )}
            {shown.map(([label, seconds, rgba], idx) => {
              const pct = Math.min(97.5, Math.max(0, (seconds / total) * 100));
              const colour = argbHex(rgba);
              return (
                <button
                  key={`${idx}-${label}`}
                  type="button"
                  onClick={() => onCueClick && onCueClick(seconds, idx)}
                  title={`${idx + 1}: ${label} (${fmtTime(seconds * 1000)})`}
                  className="absolute top-1/2 -translate-y-1/2 w-[20px] h-[20px] flex items-center justify-center text-[11px] font-bold text-[#0d1017] border-2 border-[#0d1017] rounded-[2px] shadow-sm hover:scale-110 transition-transform z-10 cursor-pointer"
                  style={{
                    left: `${pct}%`,
                    backgroundColor: colour,
                  }}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          {/* 2-column legend matching CueCanvas.redraw() */}
          <div className="grid grid-cols-2 gap-x-6 gap-y-1">
            {[leftCol, rightCol].map((col, colIdx) => (
              <div key={colIdx} className="flex flex-col gap-1 min-w-0">
                {col.map(([label, seconds, rgba], rowIdx) => {
                  const padNum = colIdx * 4 + rowIdx;
                  const colour = argbHex(rgba);
                  return (
                    <button
                      key={padNum}
                      type="button"
                      onClick={() => onCueClick && onCueClick(seconds, padNum)}
                      className="flex items-center gap-2 text-left hover:bg-[#1a1f29]/70 rounded px-1 py-0.5 transition-colors cursor-pointer min-w-0"
                    >
                      <span
                        className="w-[14px] h-[14px] flex items-center justify-center text-[9px] font-bold text-[#0d1017] border border-[#0d1017] shrink-0 rounded-[2px]"
                        style={{ backgroundColor: colour }}
                      >
                        {padNum + 1}
                      </span>
                      <span
                        className="font-semibold text-[#e8ecf4] truncate flex-1"
                        style={{ fontSize: `${ts}px` }}
                      >
                        {label}
                      </span>
                      <span
                        className="font-mono-num text-[#8b96a8] shrink-0"
                        style={{ fontSize: `${Math.max(10, ts - 1)}px` }}
                      >
                        {fmtTime(seconds * 1000)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
};
