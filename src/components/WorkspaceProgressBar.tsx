import React from 'react';

interface WorkspaceProgressBarProps {
  label: string;
  done: number;
  total: number;
  detail?: string;
  tone?: 'cyan' | 'emerald';
  compact?: boolean;
  onCancel?: () => void;
  cancelLabel?: string;
}

export const WorkspaceProgressBar: React.FC<WorkspaceProgressBarProps> = ({
  label,
  done,
  total,
  detail,
  tone = 'cyan',
  compact = false,
  onCancel,
  cancelLabel = 'Cancel',
}) => {
  const safeTotal = Math.max(1, total);
  const clampedDone = Math.max(0, Math.min(safeTotal, done));
  const pct = Math.min(100, Math.round((clampedDone / safeTotal) * 100));

  const barColor =
    tone === 'emerald'
      ? 'bg-[#059669] dark:bg-emerald-500'
      : 'bg-[#0891b2] dark:bg-cyan-500';
  const boxTone =
    tone === 'emerald'
      ? 'bg-[#ecfdf5] dark:bg-emerald-950/35 border-[#a7f3d0] dark:border-emerald-800/80 text-[#065f46] dark:text-emerald-300'
      : 'bg-[#f0f9ff] dark:bg-cyan-950/35 border-[#bae6fd] dark:border-cyan-800/80 text-[#0c4a6e] dark:text-cyan-300';

  return (
    <div
      className={`rounded-md border ${boxTone} ${
        compact ? 'px-2.5 py-1.5 space-y-1' : 'px-3 py-2 space-y-1.5'
      } shrink-0`}
    >
      <div className="flex items-center justify-between gap-2 text-[11.5px] font-mono-num">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-semibold whitespace-nowrap">{label}</span>
          {detail && (
            <span className="truncate opacity-85 font-sans text-[11.5px]">{detail}</span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span>
            {clampedDone}/{safeTotal} ({pct}%)
          </span>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="px-2 py-0.5 rounded bg-[#fee2e2] hover:bg-[#fecaca] dark:bg-red-950/70 dark:hover:bg-red-900/70 border border-[#fca5a5] dark:border-red-700 text-[#991b1b] dark:text-red-300 text-[11px] font-semibold cursor-pointer font-sans"
            >
              {cancelLabel}
            </button>
          )}
        </div>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={safeTotal}
        aria-valuenow={clampedDone}
        className="w-full h-2 bg-[#e2e8f0] dark:bg-slate-800 rounded overflow-hidden border border-black/5 dark:border-white/10"
      >
        <div
          className={`h-full ${barColor} transition-all duration-100`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
};
