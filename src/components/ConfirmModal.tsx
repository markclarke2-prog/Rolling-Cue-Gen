import React, { useEffect } from 'react';

export interface DialogState {
  title: string;
  message: string;
  kind: 'info' | 'warning' | 'error' | 'confirm';
  confirmLabel?: string;
  cancelLabel?: string;
  actionHref?: string;
  actionLabel?: string;
  danger?: boolean;
  onConfirm?: () => void;
  onCancel?: () => void;
}

interface ConfirmModalProps {
  dialog: DialogState | null;
  onClose: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({ dialog, onClose }) => {
  useEffect(() => {
    if (!dialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      const fn = dialog.kind === 'confirm' ? dialog.onCancel : dialog.onConfirm;
      onClose();
      if (fn) fn();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dialog, onClose]);

  if (!dialog) return null;

  const isConfirm = dialog.kind === 'confirm';
  const accentText =
    dialog.kind === 'error'
      ? 'text-[#dc2626] dark:text-red-400'
      : dialog.kind === 'warning'
      ? 'text-[#b45309] dark:text-amber-400'
      : 'text-[#0891b2] dark:text-cyan-400';

  const handleCancel = () => {
    const fn = dialog.onCancel;
    onClose();
    if (fn) fn();
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/55 backdrop-blur-[1px] p-4">
      <div className="w-full max-w-[540px] max-h-[90vh] bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 rounded-lg shadow-xl flex flex-col overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#e2e8f0] dark:border-slate-700 shrink-0">
          <h3 className={`text-[15px] font-semibold ${accentText}`}>{dialog.title}</h3>
        </div>
        <div className="flex-1 min-h-0 px-5 py-4 text-[13px] text-[#141b26] dark:text-slate-200 whitespace-pre-wrap leading-relaxed overflow-y-auto">
          {dialog.message}
        </div>
        <div className="px-5 py-3 bg-[#f4f6fa] dark:bg-[#111827] border-t border-[#e2e8f0] dark:border-slate-700 flex flex-wrap justify-end gap-2 shrink-0">
          {isConfirm && (
            <button
              type="button"
              onClick={handleCancel}
              className="px-4 py-1.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[13px] text-[#141b26] dark:text-slate-100 cursor-pointer transition-colors"
            >
              {dialog.cancelLabel || 'Cancel'}
            </button>
          )}
          {dialog.actionHref && (
            <a
              href={dialog.actionHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                onClose();
              }}
              className="inline-flex items-center px-4 py-1.5 rounded bg-[#0284c7] hover:bg-[#0369a1] text-white text-[13px] font-semibold cursor-pointer transition-colors no-underline"
            >
              {dialog.actionLabel || 'Direct Download'}
            </a>
          )}
          <button
            type="button"
            onClick={() => {
              const fn = dialog.onConfirm;
              onClose();
              if (fn) fn();
            }}
            className={`px-4 py-1.5 rounded text-[13px] font-semibold cursor-pointer transition-colors ${
              dialog.danger
                ? 'bg-[#fee2e2] hover:bg-[#fecaca] dark:bg-red-950/60 dark:hover:bg-red-900/70 border border-[#fca5a5] dark:border-red-700 text-[#b91c1c] dark:text-red-300'
                : dialog.actionHref && !isConfirm
                ? 'bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100'
                : 'bg-[#0891b2] hover:bg-[#0e7490] text-white'
            }`}
          >
            {isConfirm ? dialog.confirmLabel || 'Yes' : dialog.actionHref ? 'Close' : 'OK'}
          </button>
        </div>
      </div>
    </div>
  );
};
