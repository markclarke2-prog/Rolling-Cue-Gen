import React from 'react';

export interface DialogState {
  title: string;
  message: string;
  kind: 'info' | 'warning' | 'error' | 'confirm';
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm?: () => void;
  onCancel?: () => void;
}

interface ConfirmModalProps {
  dialog: DialogState | null;
  onClose: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({ dialog, onClose }) => {
  if (!dialog) return null;

  const isConfirm = dialog.kind === 'confirm';
  const accentText =
    dialog.kind === 'error'
      ? 'text-[#ff8f8f]'
      : dialog.kind === 'warning'
      ? 'text-[#eac532]'
      : 'text-[#37d0e0]';

  const handleCancel = () => {
    const fn = dialog.onCancel;
    onClose();
    if (fn) fn();
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4">
      <div className="w-full max-w-[540px] bg-[#1a1f29] border border-[#2a3140] rounded-lg shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#222836]">
          <h3 className={`text-[15px] font-semibold ${accentText}`}>{dialog.title}</h3>
        </div>
        <div className="px-5 py-4 text-[13px] text-[#e8ecf4] whitespace-pre-wrap leading-relaxed max-h-[58vh] overflow-y-auto">
          {dialog.message}
        </div>
        <div className="px-5 py-3 bg-[#12151c] border-t border-[#222836] flex justify-end gap-2">
          {isConfirm && (
            <button
              type="button"
              onClick={handleCancel}
              className="px-4 py-1.5 rounded bg-[#222836] hover:bg-[#2c3444] text-[13px] text-[#e8ecf4] cursor-pointer"
            >
              {dialog.cancelLabel || 'Cancel'}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const fn = dialog.onConfirm;
              onClose();
              if (fn) fn();
            }}
            className={`px-4 py-1.5 rounded text-[13px] font-semibold cursor-pointer ${
              dialog.danger
                ? 'bg-[#3a2a2e] hover:bg-[#4e353b] text-[#ff8f8f]'
                : 'bg-[#37d0e0] hover:bg-[#1d9aa8] text-[#06232a]'
            }`}
          >
            {isConfirm ? dialog.confirmLabel || 'Yes' : 'OK'}
          </button>
        </div>
      </div>
    </div>
  );
};
