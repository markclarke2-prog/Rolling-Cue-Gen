import React, { useEffect } from 'react';
import {
  IncomingMidiTrigger,
  MIDI_ACTIONS,
  MidiActionId,
  MidiBindingMap,
  MidiInputInfo,
  isWebMidiSupported,
} from '../core/midiController';
import { infoTip } from './InfoTooltip';

export interface MidiMapperModalProps {
  open: boolean;
  onClose: () => void;
  connected: boolean;
  devices: MidiInputInfo[];
  midiError: string | null;
  bindings: MidiBindingMap;
  learningAction: MidiActionId | null;
  lastTrigger: IncomingMidiTrigger | null;
  onConnect: () => void;
  onStartLearn: (actionId: MidiActionId | null) => void;
  onClearBinding: (actionId: MidiActionId) => void;
  onResetAll: () => void;
  onTestAction: (actionId: MidiActionId) => void;
}

export const MidiMapperModal: React.FC<MidiMapperModalProps> = ({
  open,
  onClose,
  connected,
  devices,
  midiError,
  bindings,
  learningAction,
  lastTrigger,
  onConnect,
  onStartLearn,
  onClearBinding,
  onResetAll,
  onTestAction,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (learningAction) {
          onStartLearn(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, learningAction, onStartLearn, onClose]);

  if (!open) return null;

  const supported = isWebMidiSupported();
  const groups: Array<'Hot Cues' | 'Transport & Phrase' | 'Beatgrid & Decks'> = [
    'Hot Cues',
    'Transport & Phrase',
    'Beatgrid & Decks',
  ];
  const mappedCount = Object.values(bindings).filter(Boolean).length;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={() => {
        onStartLearn(null);
        onClose();
      }}
    >
      <div
        className="w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden bg-white dark:bg-[#111827] border border-[#cbd5e1] dark:border-slate-700 rounded-md shadow-2xl text-[#0f172a] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold">
              USB MIDI Controller Mapping (Web MIDI)
            </h2>
            <p className="text-[11px] text-[#475569] dark:text-slate-400">
              Map pads &amp; buttons from any USB DJ controller or pad surface to trigger Hot Cues, Transport, and Beatgrid nudges.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              onStartLearn(null);
              onClose();
            }}
            className="px-2.5 py-1 text-[12px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700"
          >
            Close
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {/* Connection bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/70">
            <div className="space-y-1 text-[12px]">
              <div className="flex items-center gap-2 font-semibold">
                <span
                  className={`inline-block w-2.5 h-2.5 rounded-full ${
                    connected && devices.length > 0
                      ? 'bg-emerald-500'
                      : connected
                        ? 'bg-amber-400'
                        : 'bg-slate-400'
                  }`}
                />
                {!supported
                  ? 'Web MIDI unavailable in this browser'
                  : connected
                    ? devices.length > 0
                      ? `${devices.length} MIDI Controller${devices.length === 1 ? '' : 's'} Connected`
                      : 'MIDI Active — No USB Controller Detected'
                    : 'MIDI Not Connected Yet'}
              </div>
              {devices.length > 0 && (
                <div className="text-[11px] text-[#475569] dark:text-slate-400">
                  {devices.map((d) => d.name).join(' · ')}
                </div>
              )}
              {midiError && (
                <div className="text-[11px] text-rose-600 dark:text-rose-400">
                  {midiError}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!supported}
                onClick={onConnect}
                className="px-3 py-1.5 text-[12px] font-semibold rounded bg-[#0284c7] text-white hover:bg-[#0369a1] disabled:opacity-40"
                {...infoTip(
                  'Connect / Rescan USB MIDI',
                  'Requests Web MIDI access and binds all plugged-in USB DJ controllers and pad grids.'
                )}
              >
                {connected ? 'Rescan MIDI Devices' : 'Connect USB MIDI'}
              </button>
            </div>
          </div>

          {/* Live MIDI monitor & Learn banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded bg-[#0f172a] text-slate-200 text-[11px] font-mono">
            <div>
              {learningAction ? (
                <span className="text-amber-300 font-semibold animate-pulse">
                  ● MIDI LEARN ACTIVE for &ldquo;
                  {MIDI_ACTIONS.find((a) => a.id === learningAction)?.label}
                  &rdquo; — press a pad or button on your controller (Esc to cancel)...
                </span>
              ) : lastTrigger ? (
                <span>
                  Last MIDI: <strong className="text-cyan-300">{lastTrigger.label}</strong>{' '}
                  (val {lastTrigger.value}) from {lastTrigger.deviceName}
                </span>
              ) : (
                <span className="text-slate-400">
                  Waiting for MIDI input… click &ldquo;Learn&rdquo; on any action below, or click &ldquo;Test&rdquo; to trigger without hardware.
                </span>
              )}
            </div>
            <span className="text-slate-400">{mappedCount}/16 mapped</span>
          </div>

          {/* Action groups */}
          {groups.map((grp) => (
            <div
              key={grp}
              className="border border-[#e2e8f0] dark:border-slate-700 rounded overflow-hidden"
            >
              <div className="px-3 py-1.5 bg-[#f1f5f9] dark:bg-slate-800/90 text-[11px] font-bold uppercase tracking-wide text-[#475569] dark:text-slate-300">
                {grp}
              </div>
              <div className="divide-y divide-[#e2e8f0] dark:divide-slate-800">
                {MIDI_ACTIONS.filter((a) => a.group === grp).map((act) => {
                  const binding = bindings[act.id];
                  const isLearning = learningAction === act.id;
                  return (
                    <div
                      key={act.id}
                      className={`px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px] ${
                        isLearning ? 'bg-amber-50 dark:bg-amber-950/30' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold">{act.label}</div>
                        <div className="text-[11px] text-[#64748b] dark:text-slate-400">
                          {act.description}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded font-mono text-[11px] border ${
                            binding
                              ? 'border-cyan-300 dark:border-cyan-700 bg-cyan-50 dark:bg-cyan-950/40 text-cyan-900 dark:text-cyan-200'
                              : 'border-[#e2e8f0] dark:border-slate-700 text-[#94a3b8] dark:text-slate-500'
                          }`}
                        >
                          {binding ? binding.label : 'Unmapped'}
                        </span>
                        <button
                          type="button"
                          onClick={() => onStartLearn(isLearning ? null : act.id)}
                          className={`px-2.5 py-1 text-[11px] font-semibold rounded ${
                            isLearning
                              ? 'bg-amber-500 text-white'
                              : 'bg-[#0284c7] text-white hover:bg-[#0369a1]'
                          }`}
                        >
                          {isLearning ? 'Cancel' : 'Learn'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onTestAction(act.id)}
                          className="px-2 py-1 text-[11px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700"
                          title="Trigger this action immediately to test"
                        >
                          Test
                        </button>
                        {binding && (
                          <button
                            type="button"
                            onClick={() => onClearBinding(act.id)}
                            className="px-1.5 py-1 text-[11px] text-rose-500 hover:text-rose-700"
                            title="Clear mapping"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="shrink-0 px-4 py-3 border-t border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={mappedCount === 0}
            onClick={onResetAll}
            className="px-3 py-1.5 text-[12px] rounded border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-40"
          >
            Clear All Mappings
          </button>
          <span className="text-[11px] text-[#64748b] dark:text-slate-400">
            Mappings auto-save to this browser / desktop app.
          </span>
        </div>
      </div>
    </div>
  );
};
