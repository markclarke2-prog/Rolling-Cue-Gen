import React from 'react';
import type { MarqueeRect } from '../core/useMouseBulkSelect';

interface MarqueeSelectionBoxProps {
  rect: MarqueeRect | null;
  tone?: 'cyan' | 'emerald';
}

export const MarqueeSelectionBox: React.FC<MarqueeSelectionBoxProps> = ({
  rect,
  tone = 'cyan',
}) => {
  if (!rect) return null;

  const isEmerald = tone === 'emerald';
  const boxClasses = isEmerald
    ? 'border-[#059669] bg-[#10b981]/15'
    : 'border-[#0891b2] bg-[#0891b2]/15';
  const badgeClasses = isEmerald
    ? 'bg-[#059669] text-white'
    : 'bg-[#0891b2] text-white';

  return (
    <div
      style={{
        position: 'fixed',
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        zIndex: 9999,
      }}
      className={`pointer-events-none border-[1.5px] rounded-[3px] ${boxClasses}`}
    >
      <div
        className={`absolute -bottom-6 right-0 px-1.5 py-0.5 rounded text-[10.5px] font-semibold font-mono-num shadow-sm whitespace-nowrap ${badgeClasses}`}
      >
        {rect.mode === 'paint'
          ? `${rect.paintChecked ? 'Selected' : 'Unselected'} · ${rect.count}`
          : `${rect.count} selected`}
      </div>
    </div>
  );
};
