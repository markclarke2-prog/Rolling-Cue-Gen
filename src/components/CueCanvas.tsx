import React, { useMemo } from 'react';
import { argbHex } from '../core/autocue';
import type { BandCurves } from '../core/energy';
import { CuePreviewTuple, fmtTime } from '../core/planRunner';

interface CueCanvasProps {
  cues: CuePreviewTuple[];
  total: number;
  message?: string;
  bgClass?: string;
  fontSize?: number;
  playheadSec?: number | null;
  bars?: (number | null)[];
  bands?: BandCurves | null;
  energyRating?: number | null;
  onCueClick?: (seconds: number, index: number) => void;
  onSeek?: (seconds: number) => void;
}

function padTextInk(hex: string): string {
  const h = hex.replace('#', '');
  if (h.length !== 6) return '#10141c';
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const lum = (r * 299 + g * 587 + b * 114) / 1000;
  return lum > 152 ? '#10141c' : '#ffffff';
}

export const CueCanvas: React.FC<CueCanvasProps> = ({
  cues,
  total,
  message = 'Select a track to see its cue points',
  bgClass = 'bg-[#ffffff]',
  fontSize = 0,
  playheadSec = null,
  bars,
  bands = null,
  energyRating = null,
  onCueClick,
  onSeek,
}) => {
  const ts = Math.max(10, fontSize || 11);
  const shown = cues.slice(0, 8);
  const leftCol = shown.slice(0, 4);
  const rightCol = shown.slice(4, 8);

  // Downsample 3-band energy into high-contrast tri-band waveform columns for Light UI
  const waveBars = useMemo(() => {
    if (!bands || !bands.full.length) return [];
    const cols = 128;
    const n = bands.full.length;
    const maxFull = Math.max(1e-6, ...bands.full);
    const maxLow = Math.max(1e-6, ...bands.low);
    const maxHigh = Math.max(1e-6, ...bands.high);
    const out: { x: number; h: number; color: string }[] = [];
    for (let i = 0; i < cols; i++) {
      const i0 = Math.floor((i / cols) * n);
      const i1 = Math.max(i0 + 1, Math.floor(((i + 1) / cols) * n));
      let f = 0;
      let l = 0;
      let hi = 0;
      for (let j = i0; j < i1 && j < n; j++) {
        if (bands.full[j] > f) f = bands.full[j];
        if ((bands.low[j] ?? 0) > l) l = bands.low[j];
        if ((bands.high[j] ?? 0) > hi) hi = bands.high[j];
      }
      const nf = Math.min(1, f / maxFull);
      const nl = Math.min(1, l / maxLow);
      const nh = Math.min(1, hi / maxHigh);
      // Rich saturated pigments readable on light waveform well
      const r = Math.min(230, Math.round(25 + nl * 200));
      const g = Math.min(185, Math.round(45 + nf * 130 + nh * 15));
      const b = Math.min(235, Math.round(55 + nh * 175 + (1 - nl) * 35));
      out.push({
        x: i,
        h: Math.max(0.14, nf),
        color: `rgb(${r}, ${g}, ${b})`,
      });
    }
    return out;
  }, [bands]);

  return (
    <div
      className={`${bgClass} border border-[#d6deea] rounded-md px-3.5 py-2.5 flex flex-col justify-between select-none shadow-xs`}
      style={{ minHeight: 156 }}
    >
      {/* Top ruler header */}
      <div className="flex items-center gap-3">
        <span className="text-[11px] font-semibold tracking-wider text-[#0891b2] whitespace-nowrap shrink-0">
          CUE POINTS
        </span>
        <div className="flex-1 h-px bg-gradient-to-r from-[#cbd5e1] via-[#e2e8f0] to-transparent" />
        {energyRating !== null && energyRating > 0 && (
          <span
            title="Track energy level (1-10) calculated from bass, mid, and high frequency dynamics"
            className="text-[11px] font-mono-num text-[#059669] font-semibold whitespace-nowrap shrink-0"
          >
            E{energyRating}/10
          </span>
        )}
        {total > 0 && (
          <span className="text-[11px] font-mono-num text-[#4b586e] whitespace-nowrap shrink-0">
            {fmtTime(total * 1000)}
          </span>
        )}
      </div>

      {/* Empty state or RGB waveform + proportional pad timeline */}
      {!cues.length || total <= 0 ? (
        <div className="flex-1 flex items-center text-[13px] text-[#5c687d] py-3">
          {message || 'No cue points'}
        </div>
      ) : (
        <>
          <div
            onClick={(e) => {
              if (!onSeek || total <= 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
              onSeek(pct * total);
            }}
            title={onSeek ? 'Click waveform to audition from any position, or click pads 1-8' : undefined}
            className={`relative h-10 mt-1.5 mb-2.5 flex items-center ${onSeek ? 'cursor-pointer' : ''}`}
          >
            {/* Background RGB tri-band waveform or cue segment track */}
            <div className="absolute inset-x-0 top-1 bottom-1 bg-[#eef2f7] border border-[#cbd5e1] rounded overflow-hidden flex items-center">
              {waveBars.length > 0 ? (
                <svg
                  viewBox="0 0 128 32"
                  preserveAspectRatio="none"
                  className="w-full h-full opacity-95 pointer-events-none"
                >
                  {waveBars.map((wb) => {
                    const barH = Math.max(2, wb.h * 28);
                    const y = (32 - barH) / 2;
                    return (
                      <rect
                        key={wb.x}
                        x={wb.x + 0.15}
                        y={y}
                        width={0.7}
                        height={barH}
                        fill={wb.color}
                        rx={0.2}
                      />
                    );
                  })}
                </svg>
              ) : (
                shown.map(([, seconds, rgba], idx) => {
                  const startPct = Math.min(100, Math.max(0, (seconds / total) * 100));
                  const nextSec = idx + 1 < shown.length ? shown[idx + 1][1] : total;
                  const endPct = Math.min(100, Math.max(startPct, (nextSec / total) * 100));
                  const widthPct = Math.max(0.8, endPct - startPct);
                  return (
                    <div
                      key={`seg-${idx}`}
                      className="absolute top-1/2 -translate-y-1/2 h-2.5 opacity-80"
                      style={{
                        left: `${startPct}%`,
                        width: `${widthPct}%`,
                        backgroundColor: argbHex(rgba),
                      }}
                    />
                  );
                })
              )}
            </div>
            {playheadSec !== null && playheadSec >= 0 && total > 0 && (
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-[#0f172a] shadow-[0_0_4px_rgba(8,145,178,0.6)] z-20 pointer-events-none"
                style={{
                  left: `${Math.min(100, Math.max(0, (playheadSec / total) * 100))}%`,
                }}
              >
                <div className="w-2 h-2 -ml-[3px] -mt-0.5 rotate-45 bg-[#0891b2] border border-white" />
              </div>
            )}
            {shown.map(([label, seconds, rgba], idx) => {
              const pct = Math.min(97.5, Math.max(0, (seconds / total) * 100));
              const colour = argbHex(rgba);
              const ink = padTextInk(colour);
              const barNum = bars && idx < bars.length ? bars[idx] : null;
              return (
                <button
                  key={`${idx}-${label}`}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCueClick && onCueClick(seconds, idx);
                  }}
                  title={`${idx + 1}: ${label} (${fmtTime(seconds * 1000)}${barNum ? ` · Bar ${barNum}` : ''})`}
                  className="absolute top-1/2 -translate-y-1/2 w-[21px] h-[21px] flex items-center justify-center text-[11px] font-bold border border-[#0f172a]/35 rounded-[4px] shadow-sm hover:scale-115 transition-transform z-10 cursor-pointer"
                  style={{
                    left: `${pct}%`,
                    backgroundColor: colour,
                    color: ink,
                  }}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          {/* 2-column legend */}
          <div className="grid grid-cols-2 gap-x-6 gap-y-1">
            {[leftCol, rightCol].map((col, colIdx) => (
              <div key={colIdx} className="flex flex-col gap-1 min-w-0">
                {col.map(([label, seconds, rgba], rowIdx) => {
                  const padNum = colIdx * 4 + rowIdx;
                  const colour = argbHex(rgba);
                  const ink = padTextInk(colour);
                  const barNum = bars && padNum < bars.length ? bars[padNum] : null;
                  return (
                    <button
                      key={padNum}
                      type="button"
                      onClick={() => onCueClick && onCueClick(seconds, padNum)}
                      className="flex items-center gap-2 text-left hover:bg-[#eef2f7] rounded px-1.5 py-0.5 transition-colors cursor-pointer min-w-0"
                    >
                      <span
                        className="w-[15px] h-[15px] flex items-center justify-center text-[9px] font-bold border border-[#0f172a]/30 shrink-0 rounded-[3px] shadow-2xs"
                        style={{ backgroundColor: colour, color: ink }}
                      >
                        {padNum + 1}
                      </span>
                      <span
                        className="font-semibold text-[#141b26] truncate flex-1"
                        style={{ fontSize: `${ts}px` }}
                      >
                        {label}
                      </span>
                      {barNum !== null && barNum > 0 && (
                        <span className="font-mono-num text-[10px] text-[#64748b] shrink-0">
                          B{barNum}
                        </span>
                      )}
                      <span
                        className="font-mono-num text-[#4b586e] shrink-0"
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
