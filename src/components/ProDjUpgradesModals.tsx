import React, { useEffect, useMemo, useState } from 'react';
import {
  CUE_PALETTES,
  CueNormalizeOptions,
  CuePaletteId,
  MainCueAlignMode,
  applyCueNormalization,
  previewCueNormalization,
} from '../core/cueNormalizer';
import { evaluateSmartlist } from '../core/djDiscovery';
import { EngineLibrary, TrackRow } from '../core/engineLib';
import {
  GigPreflightReport,
  PreflightCheckItem,
  runGigPreflightCheck,
} from '../core/gigPreflight';
import {
  LoudnessAuditReport,
  LoudnessTier,
  runLoudnessAudit,
} from '../core/loudnessAudit';
import { KEY_NAMES, keyName } from '../core/planRunner';
import { SmartlistDefinition } from '../core/settingsStore';
import { infoTip } from './InfoTooltip';
import { WorkspaceProgressBar } from './WorkspaceProgressBar';

function argbToCss(argb: [number, number, number, number]): string {
  return `rgb(${argb[1]}, ${argb[2]}, ${argb[3]})`;
}

// ============================================================================
// 1. Cue-Point Normalizer, Colour Palette Remapper & Auto Outro Safety Loop
// ============================================================================

export interface CueNormalizerModalProps {
  open: boolean;
  onClose: () => void;
  lib: EngineLibrary | null;
  tracks: TrackRow[];
  scopeLabel: string;
  onConfirm: (
    title: string,
    body: string,
    opts?: { confirmLabel?: string }
  ) => Promise<boolean>;
  onApplied: (summary: string) => void;
}

export const CueNormalizerModal: React.FC<CueNormalizerModalProps> = ({
  open,
  onClose,
  lib,
  tracks,
  scopeLabel,
  onConfirm,
  onApplied,
}) => {
  const [opts, setOpts] = useState<CueNormalizeOptions>({
    sortChronological: true,
    dedupeWithinBeat: true,
    standardizeGenericLabels: true,
    removeLabelPattern: '',
    mainCueMode: 'keep',
    copyHotToMemory: false,
    promoteMemoryToHot: false,
    palette: 'role_semantic',
    addOutroSafetyLoop: true,
    outroLoopBars: 8,
    outroLoopActiveOnLoad: false,
    addMixInLoop: false,
    mixInLoopBars: 8,
  });

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const preview = useMemo(() => {
    if (!open || !lib) return null;
    return previewCueNormalization(lib, tracks, opts);
  }, [open, lib, tracks, opts]);

  if (!open || !lib || !preview) return null;

  const totalActions =
    preview.cueTracksModified +
    preview.memoryCueTracksSynced +
    preview.outroLoopsAdded +
    preview.mixInLoopsAdded;

  const handleApply = async () => {
    if (totalActions === 0) return;
    const ok = await onConfirm(
      'Stage Cue, Memory Cue & Loop Updates?',
      [
        `Scope: ${scopeLabel} (${preview.totalTracks} tracks)`,
        `• Hot cue sets to update: ${preview.cueTracksModified}`,
        `• Cues reordered chronologically: ${preview.reorderedTracks} track(s)`,
        `• Near-duplicate cues removed: ${preview.dedupedCueCount}`,
        ...(preview.removedByLabelCount > 0
          ? [`• Cues removed by label: ${preview.removedByLabelCount}`]
          : []),
        `• Generic labels cleaned: ${preview.relabeledCueCount}`,
        `• Cue sets recolored: ${preview.recoloredTracks}`,
        ...(preview.mainCueUpdatedTracks > 0
          ? [`• Main Load Cues aligned: ${preview.mainCueUpdatedTracks} track(s)`]
          : []),
        ...(preview.memoryCueTracksSynced > 0
          ? [`• Tracks copied Hot → Memory Cues: ${preview.memoryCueTracksSynced}`]
          : []),
        ...(preview.promotedFromMemoryCount > 0
          ? [`• Memory Cues promoted to free Hot Pads: ${preview.promotedFromMemoryCount}`]
          : []),
        `• Outro safety loops added: ${preview.outroLoopsAdded}`,
        ...(preview.mixInLoopsAdded > 0
          ? [`• Mix-In intro loops added: ${preview.mixInLoopsAdded}`]
          : []),
        '',
        'All Engine DJ edits stage in your Dexicon session first — m.db on disk is NOT overwritten until you click Save changes to m.db.',
      ].join('\n'),
      { confirmLabel: `Stage ${totalActions} Update(s)` }
    );
    if (!ok) return;
    const res = applyCueNormalization(lib, tracks, opts);
    const parts: string[] = [];
    if (res.cueTracksModified > 0) parts.push(`${res.cueTracksModified} cue set(s)`);
    if (res.memoryCueTracksSynced > 0) parts.push(`${res.memoryCueTracksSynced} track(s) synced to Memory Cues`);
    if (res.outroLoopsAdded > 0) parts.push(`${res.outroLoopsAdded} Outro loop(s)`);
    if (res.mixInLoopsAdded > 0) parts.push(`${res.mixInLoopsAdded} Mix-In loop(s)`);
    onApplied(`Updated ${parts.join(', ') || 'cues'} in session.`);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden bg-white dark:bg-[#111827] border border-[#cbd5e1] dark:border-slate-700 rounded-md shadow-2xl text-[#0f172a] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold">
              Cue-Point Normalizer, Colour Remapper &amp; Outro Safety Loop
            </h2>
            <p className="text-[11px] text-[#475569] dark:text-slate-400">
              Scope: <span className="font-semibold">{scopeLabel}</span> ({tracks.length} tracks) · Stages in session only.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 text-[12px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700"
          >
            Close
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4 text-[12px]">
          {/* Cue Cleanup Checkboxes */}
          <div className="space-y-2 p-3 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#0891b2] dark:text-cyan-400">
              Hot-Cue Cleanup Rules
            </div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={opts.sortChronological}
                onChange={(e) =>
                  setOpts((p) => ({ ...p, sortChronological: e.target.checked }))
                }
                className="accent-[#0891b2]"
              />
              <span>
                <strong>Sort chronologically into Pads 1–8</strong> (pack active cues in timeline order)
              </span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={opts.dedupeWithinBeat}
                onChange={(e) =>
                  setOpts((p) => ({ ...p, dedupeWithinBeat: e.target.checked }))
                }
                className="accent-[#0891b2]"
              />
              <span>
                <strong>Remove duplicate hot cues</strong> within 1 beat of an earlier cue
              </span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={opts.standardizeGenericLabels}
                onChange={(e) =>
                  setOpts((p) => ({ ...p, standardizeGenericLabels: e.target.checked }))
                }
                className="accent-[#0891b2]"
              />
              <span>
                <strong>Standardize generic labels</strong> (replaces blank / &ldquo;HOT CUE 1&rdquo; / &ldquo;Cue A&rdquo; with Intro / Build / Drop / Break / Mix Out)
              </span>
            </label>
            <div className="pt-1 flex flex-wrap items-center gap-2">
              <label className="text-[11.5px] font-medium text-[#334155] dark:text-slate-300 shrink-0">
                Remove cues matching label:
              </label>
              <input
                type="text"
                value={opts.removeLabelPattern || ''}
                onChange={(e) =>
                  setOpts((p) => ({ ...p, removeLabelPattern: e.target.value }))
                }
                placeholder="e.g. Scratch, Test, Old Cue (comma-separated)"
                className="flex-1 min-w-[200px] px-2 py-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 text-[11.5px] text-[#0f172a] dark:text-slate-100"
              />
            </div>
          </div>

          {/* Memory Cues <-> Hot Cues Converter & Main Load Cue */}
          <div className="space-y-2.5 p-3 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60">
            <div className="text-[11px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-400">
              Memory Cues &amp; Main Load Cue (Rekordbox / CDJ / Engine OS)
            </div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(opts.copyHotToMemory)}
                onChange={(e) =>
                  setOpts((p) => ({ ...p, copyHotToMemory: e.target.checked }))
                }
                className="accent-rose-600"
              />
              <span>
                <strong>Copy Hot Cues &rarr; Memory Cues</strong> (up to 10 markers per track for live CDJ bar countdowns &amp; Rekordbox XML export)
              </span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(opts.promoteMemoryToHot)}
                onChange={(e) =>
                  setOpts((p) => ({ ...p, promoteMemoryToHot: e.target.checked }))
                }
                className="accent-rose-600"
              />
              <span>
                <strong>Promote Memory Cues &rarr; free Hot Cue pads (1–8)</strong> so imported Rekordbox Memory Cues play on Denon Prime hardware
              </span>
            </label>
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span className="text-[11.5px] font-medium text-[#334155] dark:text-slate-300">
                Engine DJ Main Load Cue:
              </span>
              {(
                [
                  { id: 'keep', label: 'Keep Existing' },
                  { id: 'first_cue', label: 'First Hot Cue' },
                  { id: 'beat_one', label: 'Beatgrid Beat 1' },
                ] as { id: MainCueAlignMode; label: string }[]
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setOpts((p) => ({ ...p, mainCueMode: m.id }))}
                  className={`px-2 py-0.5 rounded border text-[11px] font-medium cursor-pointer ${
                    (opts.mainCueMode || 'keep') === m.id
                      ? 'bg-[#0891b2] text-white border-[#0891b2]'
                      : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#334155] dark:text-slate-300'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Cue Colour Palette Selector */}
          <div className="space-y-2 p-3 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#0891b2] dark:text-cyan-400">
              Hot-Cue Colour Palette Remapper
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setOpts((p) => ({ ...p, palette: 'keep' }))}
                className={`p-2 rounded border text-left cursor-pointer ${
                  opts.palette === 'keep'
                    ? 'border-[#0891b2] bg-sky-50 dark:bg-cyan-950/40'
                    : 'border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="font-semibold">Keep Existing Colours</div>
                <div className="text-[10.5px] text-[#64748b] dark:text-slate-400">
                  Leave each pad&rsquo;s current Engine DJ colour untouched.
                </div>
              </button>
              {(Object.keys(CUE_PALETTES) as Array<Exclude<CuePaletteId, 'keep'>>).map(
                (pid) => {
                  const pal = CUE_PALETTES[pid];
                  return (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => setOpts((p) => ({ ...p, palette: pid }))}
                      className={`p-2 rounded border text-left cursor-pointer ${
                        opts.palette === pid
                          ? 'border-[#0891b2] bg-sky-50 dark:bg-cyan-950/40'
                          : 'border-[#cbd5e1] dark:border-slate-700 bg-white dark:bg-slate-900'
                      }`}
                    >
                      <div className="font-semibold">{pal.name}</div>
                      <div className="flex items-center gap-1 my-1">
                        {pal.argb.map((c, idx) => (
                          <span
                            key={idx}
                            className="w-4 h-2.5 rounded-[2px] border border-black/15"
                            style={{ backgroundColor: argbToCss(c) }}
                          />
                        ))}
                      </div>
                      <div className="text-[10px] text-[#64748b] dark:text-slate-400 leading-snug">
                        {pal.description}
                      </div>
                    </button>
                  );
                }
              )}
            </div>
          </div>

          {/* Auto Outro Safety Loop */}
          <div className="space-y-2 p-3 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60">
            <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
              Auto Outro Safety Loop (Never Run Out of Track Live)
            </div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={opts.addOutroSafetyLoop}
                onChange={(e) =>
                  setOpts((p) => ({ ...p, addOutroSafetyLoop: e.target.checked }))
                }
                className="accent-emerald-600"
              />
              <span>
                <strong>Write Saved Outro Safety Loop</strong> snapped to each track&rsquo;s beatgrid (skips tracks that already have an Outro/Safety loop)
              </span>
            </label>
            {opts.addOutroSafetyLoop && (
              <div className="flex flex-wrap items-center gap-4 pl-5 pt-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[#475569] dark:text-slate-400">Loop length:</span>
                  {([4, 8, 16] as const).map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setOpts((p) => ({ ...p, outroLoopBars: b }))}
                      className={`px-2 py-0.5 rounded border text-[11px] font-semibold cursor-pointer ${
                        opts.outroLoopBars === b
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600'
                      }`}
                    >
                      {b} bars
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={opts.outroLoopActiveOnLoad}
                    onChange={(e) =>
                      setOpts((p) => ({
                        ...p,
                        outroLoopActiveOnLoad: e.target.checked,
                      }))
                    }
                    className="accent-emerald-600"
                  />
                  <span>Auto-arm Active on Load (Engine OS &amp; Rekordbox)</span>
                </label>
              </div>
            )}

            <label className="flex items-center gap-2 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={Boolean(opts.addMixInLoop)}
                onChange={(e) =>
                  setOpts((p) => ({ ...p, addMixInLoop: e.target.checked }))
                }
                className="accent-[#0891b2]"
              />
              <span>
                <strong>Write Saved Mix-In Intro Loop</strong> starting at Beat 1 (skips tracks that already have a Mix-In/Intro loop)
              </span>
            </label>
            {opts.addMixInLoop && (
              <div className="flex items-center gap-1.5 pl-5">
                <span className="text-[#475569] dark:text-slate-400">Mix-In length:</span>
                {([4, 8, 16] as const).map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setOpts((p) => ({ ...p, mixInLoopBars: b }))}
                    className={`px-2 py-0.5 rounded border text-[11px] font-semibold cursor-pointer ${
                      (opts.mixInLoopBars || 8) === b
                        ? 'bg-[#0891b2] text-white border-[#0891b2]'
                        : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600'
                    }`}
                  >
                    {b} bars
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Live Dry-Run Preview Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center font-mono-num">
            <div className="p-2 rounded border border-[#e2e8f0] dark:border-slate-700 bg-white dark:bg-slate-900">
              <div className="text-[10px] font-sans text-[#64748b] dark:text-slate-400">
                Hot Cue Sets
              </div>
              <div className="text-[16px] font-bold text-[#0891b2] dark:text-cyan-400">
                {preview.cueTracksModified}
              </div>
            </div>
            <div className="p-2 rounded border border-rose-200 dark:border-rose-900/70 bg-rose-50/40 dark:bg-rose-950/25">
              <div className="text-[10px] font-sans text-rose-700 dark:text-rose-400">
                Memory Synced
              </div>
              <div className="text-[16px] font-bold text-rose-700 dark:text-rose-300">
                {preview.memoryCueTracksSynced}
              </div>
            </div>
            <div className="p-2 rounded border border-[#e2e8f0] dark:border-slate-700 bg-white dark:bg-slate-900">
              <div className="text-[10px] font-sans text-[#64748b] dark:text-slate-400">
                Cleaned / Stripped
              </div>
              <div className="text-[16px] font-bold">
                {preview.relabeledCueCount} / {preview.dedupedCueCount + preview.removedByLabelCount}
              </div>
            </div>
            <div className="p-2 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30">
              <div className="text-[10px] font-sans text-emerald-700 dark:text-emerald-400">
                Loops Added
              </div>
              <div className="text-[16px] font-bold text-emerald-700 dark:text-emerald-300">
                {preview.outroLoopsAdded + preview.mixInLoopsAdded}
              </div>
            </div>
          </div>
        </div>

        <div className="shrink-0 px-4 py-3 border-t border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex items-center justify-between gap-2">
          <span className="text-[11px] text-[#64748b] dark:text-slate-400">
            Creates an automatic session backup before staging changes.
          </span>
          <button
            type="button"
            disabled={totalActions === 0}
            onClick={() => void handleApply()}
            className="px-3.5 py-1.5 text-[12px] font-semibold rounded bg-[#0891b2] hover:bg-[#0e7490] text-white disabled:opacity-40 cursor-pointer"
          >
            Stage {totalActions} Update(s) in Session
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 2. Pre-Gig Crate Preflight Checklist Modal
// ============================================================================

export interface GigPreflightModalProps {
  open: boolean;
  onClose: () => void;
  lib: EngineLibrary | null;
  tracks: TrackRow[];
  crateName: string;
  onSelectTrackIds: (ids: number[], label: string) => void;
  onOpenTool: (tool: 'audio_quality' | 'setlist_flow' | 'duplicates' | 'relocator') => void;
}

export const GigPreflightModal: React.FC<GigPreflightModalProps> = ({
  open,
  onClose,
  lib,
  tracks,
  crateName,
  onSelectTrackIds,
  onOpenTool,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const report: GigPreflightReport | null = useMemo(() => {
    if (!open || !lib) return null;
    return runGigPreflightCheck(lib, tracks, crateName);
  }, [open, lib, tracks, crateName]);

  if (!open || !report) return null;

  const badgeFor = (sev: PreflightCheckItem['severity']) => {
    if (sev === 'pass') {
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800';
    }
    if (sev === 'warn') {
      return 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border-amber-300 dark:border-amber-800';
    }
    return 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border-rose-300 dark:border-rose-800';
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden bg-white dark:bg-[#111827] border border-[#cbd5e1] dark:border-slate-700 rounded-md shadow-2xl text-[#0f172a] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold">
              Pre-Gig Crate Preflight Checklist
            </h2>
            <p className="text-[11px] text-[#475569] dark:text-slate-400">
              Crate: <span className="font-semibold">{report.crateName}</span> ({report.trackCount} tracks) · Verify USB &amp; club readiness before exporting.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 text-[12px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700"
          >
            Close
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
          {/* Top Readiness Banner */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/70">
            <div className="flex items-center gap-3">
              <div
                className={`w-14 h-14 rounded-full flex items-center justify-center text-[18px] font-extrabold border-2 ${
                  report.readinessScore >= 85
                    ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40'
                    : report.readinessScore >= 65
                      ? 'border-amber-500 text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40'
                      : 'border-rose-500 text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40'
                }`}
              >
                {report.readinessScore}%
              </div>
              <div>
                <div className="text-[14px] font-bold">
                  {report.status === 'pass'
                    ? 'USB Ready for the Booth!'
                    : report.status === 'warn'
                      ? 'Almost Ready — Minor Warnings Found'
                      : 'Action Needed Before Club Play'}
                </div>
                <div className="text-[11.5px] text-[#475569] dark:text-slate-400">
                  {report.passCount} passed · {report.warnCount} warning(s) · {report.failCount} critical
                </div>
              </div>
            </div>
          </div>

          {/* 7 Check Rows */}
          <div className="space-y-2">
            {report.checks.map((chk) => (
              <div
                key={chk.id}
                className="p-3 rounded border border-[#e2e8f0] dark:border-slate-700 bg-white dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-bold uppercase ${badgeFor(
                        chk.severity
                      )}`}
                    >
                      {chk.severity}
                    </span>
                    <span className="text-[12.5px] font-semibold">{chk.title}</span>
                  </div>
                  <div className="text-[12px] text-[#0f172a] dark:text-slate-200">
                    {chk.summary}
                  </div>
                  <div className="text-[11px] text-[#64748b] dark:text-slate-400">
                    {chk.detail}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {chk.affectedTrackIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectTrackIds(chk.affectedTrackIds, chk.title);
                        onClose();
                      }}
                      className="px-2.5 py-1 text-[11px] font-semibold rounded border border-[#cbd5e1] dark:border-slate-600 bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/50 cursor-pointer"
                    >
                      Select {chk.affectedTrackIds.length} Track(s)
                    </button>
                  )}
                  {chk.id === 'bitrate_quality' && chk.severity !== 'pass' && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenTool('audio_quality');
                      }}
                      className="px-2.5 py-1 text-[11px] font-semibold rounded bg-amber-600 text-white hover:bg-amber-700 cursor-pointer"
                    >
                      Open Bitrate Audit
                    </button>
                  )}
                  {chk.id === 'transition_flow' && chk.severity !== 'pass' && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenTool('setlist_flow');
                      }}
                      className="px-2.5 py-1 text-[11px] font-semibold rounded bg-[#0284c7] text-white hover:bg-[#0369a1] cursor-pointer"
                    >
                      Fix Flow
                    </button>
                  )}
                  {chk.id === 'duplicates' && chk.severity !== 'pass' && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenTool('duplicates');
                      }}
                      className="px-2.5 py-1 text-[11px] font-semibold rounded bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
                    >
                      Scan Dupes
                    </button>
                  )}
                  {chk.id === 'path_integrity' && chk.severity !== 'pass' && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenTool('relocator');
                      }}
                      className="px-2.5 py-1 text-[11px] font-semibold rounded bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
                    >
                      Relocate Paths
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="shrink-0 px-4 py-2.5 border-t border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 text-[11px] text-[#64748b] dark:text-slate-400">
          Read-only diagnostic — clicking &ldquo;Select Track(s)&rdquo; highlights affected tracks in Dexicon for batch fixing.
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 3. Loudness (LUFS) & True-Peak Clipping Audit Modal
// ============================================================================

export interface LoudnessAuditModalProps {
  open: boolean;
  onClose: () => void;
  lib: EngineLibrary | null;
  tracks: TrackRow[];
  scopeLabel: string;
  resolveAudioForTrack?: (
    track: TrackRow
  ) => Promise<{ blob: Blob; url: string; buffer?: AudioBuffer } | null>;
  onCreateLevelCheckPlaylist: (trackIds: number[]) => void;
  onTagLoudnessComment: (entries: { trackId: number; tag: string }[]) => void;
}

export const LoudnessAuditModal: React.FC<LoudnessAuditModalProps> = ({
  open,
  onClose,
  lib,
  tracks,
  scopeLabel,
  resolveAudioForTrack,
  onCreateLevelCheckPlaylist,
  onTagLoudnessComment,
}) => {
  const [scanning, setScanning] = useState(false);
  const [prog, setProg] = useState<{ done: number; total: number; detail: string } | null>(
    null
  );
  const [report, setReport] = useState<LoudnessAuditReport | null>(null);
  const [filterTier, setFilterTier] = useState<'all' | 'flagged' | LoudnessTier>('all');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !scanning) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, scanning, onClose]);

  const startScan = async () => {
    if (scanning || tracks.length === 0) return;
    setScanning(true);
    setReport(null);
    const slice = tracks.slice(0, 120);
    setProg({ done: 0, total: slice.length, detail: 'Starting loudness scan...' });
    try {
      const res = await runLoudnessAudit(
        lib,
        slice,
        resolveAudioForTrack,
        (done, total, detail) => setProg({ done, total, detail })
      );
      setReport(res);
      setFilterTier(res.quietCount + res.clippingCount > 0 ? 'flagged' : 'all');
    } finally {
      setScanning(false);
      setProg(null);
    }
  };

  useEffect(() => {
    if (open) {
      void startScan();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const flaggedItems = (report?.items || []).filter(
    (it) => it.tier === 'hot_clipping' || it.tier === 'quiet_rip'
  );
  const visibleItems = (report?.items || []).filter((it) => {
    if (filterTier === 'all') return true;
    if (filterTier === 'flagged') {
      return it.tier === 'hot_clipping' || it.tier === 'quiet_rip';
    }
    return it.tier === filterTier;
  });

  const badgeCls = (tier: LoudnessTier) => {
    if (tier === 'club_optimal')
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300';
    if (tier === 'hot_clipping')
      return 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300';
    if (tier === 'quiet_rip')
      return 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300';
    if (tier === 'moderate')
      return 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300';
    return 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400';
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={() => !scanning && onClose()}
    >
      <div
        className="w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden bg-white dark:bg-[#111827] border border-[#cbd5e1] dark:border-slate-700 rounded-md shadow-2xl text-[#0f172a] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold">
              Loudness (LUFS) &amp; True-Peak Clipping Audit
            </h2>
            <p className="text-[11px] text-[#475569] dark:text-slate-400">
              Scope: <span className="font-semibold">{scopeLabel}</span> (up to 120 tracks per pass) · Club target: -8.0 LUFS.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={scanning}
              onClick={() => void startScan()}
              className="px-2.5 py-1 text-[12px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
            >
              Rescan
            </button>
            <button
              type="button"
              disabled={scanning}
              onClick={onClose}
              className="px-2.5 py-1 text-[12px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {scanning && prog && (
            <WorkspaceProgressBar
              tone="cyan"
              label="Measuring LUFS & Peak Clipping"
              done={prog.done}
              total={prog.total}
              detail={prog.detail}
            />
          )}

          {report && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                <div className="p-2.5 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60">
                  <div className="text-[10px] uppercase text-[#64748b] dark:text-slate-400">
                    Avg Loudness
                  </div>
                  <div className="text-[17px] font-bold font-mono-num">
                    {report.avgLufs !== null ? `${report.avgLufs.toFixed(1)} LUFS` : '—'}
                  </div>
                </div>
                <div className="p-2.5 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30">
                  <div className="text-[10px] uppercase text-emerald-700 dark:text-emerald-400">
                    Club Optimal
                  </div>
                  <div className="text-[17px] font-bold">{report.optimalCount}</div>
                </div>
                <div className="p-2.5 rounded border border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/30">
                  <div className="text-[10px] uppercase text-amber-700 dark:text-amber-400">
                    Quiet Masters
                  </div>
                  <div className="text-[17px] font-bold">{report.quietCount}</div>
                </div>
                <div className="p-2.5 rounded border border-rose-300 dark:border-rose-800 bg-rose-50/50 dark:bg-rose-950/30">
                  <div className="text-[10px] uppercase text-rose-700 dark:text-rose-400">
                    Hot / Clipping
                  </div>
                  <div className="text-[17px] font-bold">{report.clippingCount}</div>
                </div>
                <div className="p-2.5 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60">
                  <div className="text-[10px] uppercase text-[#64748b] dark:text-slate-400">
                    Measurement Source
                  </div>
                  <div className="text-[11.5px] font-semibold mt-0.5">
                    {report.pcmCount} PCM · {report.overviewCount} Overview~
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setFilterTier('flagged')}
                  className={`px-2.5 py-1 rounded border font-semibold cursor-pointer ${
                    filterTier === 'flagged'
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600'
                  }`}
                >
                  Flagged ({flaggedItems.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterTier('all')}
                  className={`px-2.5 py-1 rounded border font-semibold cursor-pointer ${
                    filterTier === 'all'
                      ? 'bg-[#0284c7] text-white border-[#0284c7]'
                      : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600'
                  }`}
                >
                  All Scanned ({report.scannedCount})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterTier('club_optimal')}
                  className={`px-2.5 py-1 rounded border font-semibold cursor-pointer ${
                    filterTier === 'club_optimal'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600'
                  }`}
                >
                  Club Optimal ({report.optimalCount})
                </button>
              </div>

              <div className="border border-[#e2e8f0] dark:border-slate-700 rounded overflow-hidden">
                <table className="w-full text-left border-collapse text-[12px]">
                  <thead className="bg-[#f1f5f9] dark:bg-slate-800/90 text-[11px] text-[#475569] dark:text-slate-300">
                    <tr>
                      <th className="py-1.5 px-2.5">Track</th>
                      <th className="py-1.5 px-2 w-24 text-right">LUFS</th>
                      <th className="py-1.5 px-2 w-24 text-right">Peak dBFS</th>
                      <th className="py-1.5 px-2 w-24 text-right">Trim to -8</th>
                      <th className="py-1.5 px-2 w-32 text-center">Status</th>
                      <th className="py-1.5 px-2">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e2e8f0] dark:divide-slate-800">
                    {visibleItems.map((it) => (
                      <tr key={it.track.id}>
                        <td className="py-1.5 px-2.5 max-w-[240px]">
                          <div className="font-medium truncate">
                            {it.track.title || it.track.filename}
                          </div>
                          <div className="text-[10px] text-[#64748b] dark:text-slate-400 truncate">
                            {it.track.artist || 'Unknown Artist'}
                          </div>
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono-num text-[11px]">
                          {it.lufs !== null ? `${it.lufs.toFixed(1)}` : '—'}
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono-num text-[11px]">
                          {it.peakDbfs !== null ? `${it.peakDbfs.toFixed(1)}` : '—'}
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono-num text-[11px] font-semibold">
                          {it.recommendedGainDb !== null
                            ? `${it.recommendedGainDb >= 0 ? '+' : ''}${it.recommendedGainDb.toFixed(1)} dB`
                            : '—'}
                        </td>
                        <td className="py-1.5 px-2 text-center">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${badgeCls(
                              it.tier
                            )}`}
                          >
                            {it.tierLabel}
                          </span>
                        </td>
                        <td className="py-1.5 px-2 text-[11px] text-[#475569] dark:text-slate-300">
                          {it.note}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <div className="shrink-0 px-4 py-3 border-t border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-[#64748b] dark:text-slate-400">
            Attach local music folders for exact PCM true-peak clipping; otherwise estimates from Engine DJ overview waveform.
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!report || flaggedItems.length === 0}
              onClick={() => {
                onTagLoudnessComment(
                  flaggedItems
                    .filter((it) => it.lufs !== null)
                    .map((it) => ({
                      trackId: it.track.id,
                      tag: `[${it.lufs!.toFixed(1)} LUFS | Trim ${
                        it.recommendedGainDb! >= 0 ? '+' : ''
                      }${it.recommendedGainDb!.toFixed(1)}dB]`,
                    }))
                );
                onClose();
              }}
              className="px-3 py-1.5 text-[12px] font-semibold rounded border border-amber-600 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 disabled:opacity-40 cursor-pointer"
            >
              Tag LUFS/Trim in Comment ({flaggedItems.length})
            </button>
            <button
              type="button"
              disabled={!report || flaggedItems.length === 0}
              onClick={() => {
                onCreateLevelCheckPlaylist(flaggedItems.map((it) => it.track.id));
                onClose();
              }}
              className="px-3 py-1.5 text-[12px] font-semibold rounded bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-40 cursor-pointer"
            >
              Create &ldquo;Level Check&rdquo; Playlist ({flaggedItems.length})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 4. Visual Multi-Rule Smart Crate Builder Modal
// ============================================================================

export interface SmartCrateBuilderModalProps {
  open: boolean;
  onClose: () => void;
  lib: EngineLibrary | null;
  tracks: TrackRow[];
  smartlists: SmartlistDefinition[];
  onSaveSmartlist: (def: SmartlistDefinition) => void;
  onDeleteSmartlist: (id: string) => void;
  onSyncAllToPlaylists: (defs: SmartlistDefinition[]) => void;
}

export const SmartCrateBuilderModal: React.FC<SmartCrateBuilderModalProps> = ({
  open,
  onClose,
  lib,
  tracks,
  smartlists,
  onSaveSmartlist,
  onDeleteSmartlist,
  onSyncAllToPlaylists,
}) => {
  const [editingId, setEditingId] = useState<string>('');
  const [name, setName] = useState<string>('Peak Hour Tech House');
  const [genreContains, setGenreContains] = useState<string>('');
  const [minBpm, setMinBpm] = useState<string>('122');
  const [maxBpm, setMaxBpm] = useState<string>('130');
  const [camelotInput, setCamelotInput] = useState<string>('');
  const [minRating, setMinRating] = useState<string>('0');
  const [minBitrate, setMinBitrate] = useState<string>('0');
  const [requireCues, setRequireCues] = useState<'any' | 'cued' | 'uncued'>('any');
  const [commentContains, setCommentContains] = useState<string>('');
  const [addedWithinDays, setAddedWithinDays] = useState<string>('');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const draftDef: SmartlistDefinition = useMemo(() => {
    const keys = camelotInput
      .split(/[\s,]+/)
      .map((s) => s.trim().toUpperCase())
      .filter((k) => KEY_NAMES.includes(k));
    const parsedMinBpm = minBpm.trim() ? Number(minBpm) : null;
    const parsedMaxBpm = maxBpm.trim() ? Number(maxBpm) : null;
    const parsedRating = Number(minRating) > 0 ? Number(minRating) : null;
    const parsedBitrate = Number(minBitrate) > 0 ? Number(minBitrate) : null;
    const parsedDays = addedWithinDays.trim() && Number(addedWithinDays) > 0
      ? Number(addedWithinDays)
      : null;

    return {
      id: editingId || `smart_${Date.now()}`,
      name: name.trim() || 'Custom Smart Crate',
      query: '',
      minBpm: parsedMinBpm && Number.isFinite(parsedMinBpm) ? parsedMinBpm : null,
      maxBpm: parsedMaxBpm && Number.isFinite(parsedMaxBpm) ? parsedMaxBpm : null,
      minRating: parsedRating,
      camelotKeys: keys.length > 0 ? keys : undefined,
      requireCues,
      genreContains: genreContains.trim() || undefined,
      commentContains: commentContains.trim() || undefined,
      minBitrate: parsedBitrate,
      addedWithinDays: parsedDays,
    };
  }, [
    editingId,
    name,
    genreContains,
    minBpm,
    maxBpm,
    camelotInput,
    minRating,
    minBitrate,
    requireCues,
    commentContains,
    addedWithinDays,
  ]);

  const matchedTracks = useMemo(() => {
    if (!open) return [];
    return evaluateSmartlist(lib, tracks, draftDef);
  }, [open, lib, tracks, draftDef]);

  if (!open) return null;

  const loadExistingIntoForm = (def: SmartlistDefinition) => {
    setEditingId(def.id);
    setName(def.name);
    setGenreContains(def.genreContains || '');
    setMinBpm(def.minBpm ? String(def.minBpm) : '');
    setMaxBpm(def.maxBpm ? String(def.maxBpm) : '');
    setCamelotInput((def.camelotKeys || []).join(', '));
    setMinRating(def.minRating ? String(def.minRating) : '0');
    setMinBitrate(def.minBitrate ? String(def.minBitrate) : '0');
    setRequireCues(def.requireCues || 'any');
    setCommentContains(def.commentContains || '');
    setAddedWithinDays(def.addedWithinDays ? String(def.addedWithinDays) : '');
  };

  const resetNew = () => {
    setEditingId('');
    setName('New Smart Crate');
    setGenreContains('');
    setMinBpm('');
    setMaxBpm('');
    setCamelotInput('');
    setMinRating('0');
    setMinBitrate('0');
    setRequireCues('any');
    setCommentContains('');
    setAddedWithinDays('');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden bg-white dark:bg-[#111827] border border-[#cbd5e1] dark:border-slate-700 rounded-md shadow-2xl text-[#0f172a] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-4 py-3 border-b border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold">
              Visual Multi-Rule Smart Crate Builder
            </h2>
            <p className="text-[11px] text-[#475569] dark:text-slate-400">
              Combine Genre, BPM, Camelot Keys, Rating, Bitrate, Hot Cues, Comment &amp; Recency rules—then sync all Smart Crates into Engine DJ playlists in one click.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 text-[12px] rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700"
          >
            Close
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-[12px]">
          {/* Left: Existing Smart Crates list */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#0891b2] dark:text-cyan-400">
                Saved Smart Crates ({smartlists.length})
              </span>
              <button
                type="button"
                onClick={resetNew}
                className="px-2 py-0.5 text-[11px] font-semibold rounded bg-[#0891b2] text-white hover:bg-[#0e7490] cursor-pointer"
              >
                + New
              </button>
            </div>
            <div className="border border-[#e2e8f0] dark:border-slate-700 rounded divide-y divide-[#e2e8f0] dark:divide-slate-800 max-h-[380px] overflow-y-auto">
              {smartlists.map((sl) => {
                const cnt = evaluateSmartlist(lib, tracks, sl).length;
                return (
                  <div
                    key={sl.id}
                    className={`px-2.5 py-2 flex items-center justify-between gap-2 cursor-pointer ${
                      editingId === sl.id
                        ? 'bg-sky-50 dark:bg-cyan-950/40'
                        : 'hover:bg-[#f8fafc] dark:hover:bg-slate-800/40'
                    }`}
                    onClick={() => loadExistingIntoForm(sl)}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold truncate">{sl.name}</div>
                      <div className="text-[10.5px] text-[#64748b] dark:text-slate-400">
                        {cnt} matching track(s)
                      </div>
                    </div>
                    {!sl.isDefault && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteSmartlist(sl.id);
                          if (editingId === sl.id) resetNew();
                        }}
                        className="text-rose-500 hover:text-rose-700 text-[11px] px-1 cursor-pointer"
                        title="Delete Smart Crate"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right 2 cols: Visual Rule Editor + Live Preview */}
          <div className="md:col-span-2 space-y-3">
            <div className="p-3 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/60 space-y-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-[#475569] dark:text-slate-400 mb-1">
                  Smart Crate Name
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-900"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-[#475569] dark:text-slate-400 mb-1">
                    Genre contains (comma separated)
                  </label>
                  <input
                    type="text"
                    value={genreContains}
                    onChange={(e) => setGenreContains(e.target.value)}
                    placeholder="e.g. Tech House, Deep House"
                    className="w-full px-2.5 py-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#475569] dark:text-slate-400 mb-1">
                    Camelot Keys (space/comma separated)
                  </label>
                  <input
                    type="text"
                    value={camelotInput}
                    onChange={(e) => setCamelotInput(e.target.value)}
                    placeholder="e.g. 8A, 9A, 8B"
                    className="w-full px-2.5 py-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-900"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex-1">
                    <label className="block text-[11px] font-semibold text-[#475569] dark:text-slate-400 mb-1">
                      Min BPM
                    </label>
                    <input
                      type="number"
                      value={minBpm}
                      onChange={(e) => setMinBpm(e.target.value)}
                      placeholder="Any"
                      className="w-full px-2 py-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <div className="flex-1">
                    <label className="block text-[11px] font-semibold text-[#475569] dark:text-slate-400 mb-1">
                      Max BPM
                    </label>
                    <input
                      type="number"
                      value={maxBpm}
                      onChange={(e) => setMaxBpm(e.target.value)}
                      placeholder="Any"
                      className="w-full px-2 py-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-900"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex-1">
                    <label className="block text-[11px] font-semibold text-[#475569] dark:text-slate-400 mb-1">
                      Min Rating
                    </label>
                    <select
                      value={minRating}
                      onChange={(e) => setMinRating(e.target.value)}
                      className="w-full px-2 py-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-900"
                    >
                      <option value="0">Any rating</option>
                      <option value="3">3★+</option>
                      <option value="4">4★+</option>
                      <option value="5">5★ only</option>
                    </select>
                  </div>
                  <div className="flex-1">
                    <label className="block text-[11px] font-semibold text-[#475569] dark:text-slate-400 mb-1">
                      Min Bitrate
                    </label>
                    <select
                      value={minBitrate}
                      onChange={(e) => setMinBitrate(e.target.value)}
                      className="w-full px-2 py-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-900"
                    >
                      <option value="0">Any</option>
                      <option value="256">256k+ / Lossless</option>
                      <option value="320">320k / Lossless</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#475569] dark:text-slate-400 mb-1">
                    Hot Cue Requirement
                  </label>
                  <select
                    value={requireCues}
                    onChange={(e) =>
                      setRequireCues(e.target.value as 'any' | 'cued' | 'uncued')
                    }
                    className="w-full px-2 py-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-900"
                  >
                    <option value="any">Any (cued or uncued)</option>
                    <option value="cued">Must have Hot Cues</option>
                    <option value="uncued">Un-cued tracks only</option>
                  </select>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex-1">
                    <label className="block text-[11px] font-semibold text-[#475569] dark:text-slate-400 mb-1">
                      Comment contains
                    </label>
                    <input
                      type="text"
                      value={commentContains}
                      onChange={(e) => setCommentContains(e.target.value)}
                      placeholder="e.g. opener, vocal"
                      className="w-full px-2 py-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <div className="w-28">
                    <label className="block text-[11px] font-semibold text-[#475569] dark:text-slate-400 mb-1">
                      Added (days)
                    </label>
                    <input
                      type="number"
                      value={addedWithinDays}
                      onChange={(e) => setAddedWithinDays(e.target.value)}
                      placeholder="Any"
                      className="w-full px-2 py-1 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-900"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-[11.5px] font-semibold text-emerald-700 dark:text-emerald-400">
                  Live Match: {matchedTracks.length} track(s) in library
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onSaveSmartlist(draftDef);
                    setEditingId(draftDef.id);
                  }}
                  className="px-3 py-1.5 text-[12px] font-semibold rounded bg-[#0891b2] hover:bg-[#0e7490] text-white cursor-pointer"
                >
                  Save Smart Crate
                </button>
              </div>
            </div>

            {/* Sample matching preview */}
            <div className="border border-[#e2e8f0] dark:border-slate-700 rounded overflow-hidden">
              <div className="px-2.5 py-1.5 bg-[#f1f5f9] dark:bg-slate-800/90 text-[11px] font-semibold text-[#475569] dark:text-slate-300">
                Matching Track Preview (first {Math.min(12, matchedTracks.length)} of{' '}
                {matchedTracks.length})
              </div>
              <div className="max-h-[160px] overflow-y-auto divide-y divide-[#e2e8f0] dark:divide-slate-800">
                {matchedTracks.length === 0 ? (
                  <div className="py-4 text-center text-[#64748b] dark:text-slate-400 text-[11.5px]">
                    No tracks currently match these rules.
                  </div>
                ) : (
                  matchedTracks.slice(0, 12).map((t) => (
                    <div
                      key={t.id}
                      className="px-2.5 py-1 flex items-center justify-between gap-2 text-[11.5px]"
                    >
                      <span className="truncate">
                        <strong>{t.title || t.filename}</strong>{' '}
                        <span className="text-[#64748b] dark:text-slate-400">
                          — {t.artist || 'Unknown'}
                        </span>
                      </span>
                      <span className="font-mono-num text-[10.5px] text-[#475569] dark:text-slate-400 shrink-0">
                        {t.bpmAnalyzed > 0 ? `${t.bpmAnalyzed.toFixed(1)} BPM` : '—'} ·{' '}
                        {keyName(t.key) || '—'} · {t.genre || '—'}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="shrink-0 px-4 py-3 border-t border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-slate-900/90 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-[#64748b] dark:text-slate-400">
            Syncing stages playlists under a &ldquo;Smart Crates&rdquo; folder in your Engine DJ session.
          </span>
          <button
            type="button"
            disabled={!lib || smartlists.length === 0}
            onClick={() => {
              onSyncAllToPlaylists(smartlists);
              onClose();
            }}
            {...infoTip(
              'Sync All Smart Crates to Engine DJ Playlists',
              'Creates or refreshes Engine DJ playlists inside a "Smart Crates" folder in your current session for every saved Smart Crate.'
            )}
            className="px-3.5 py-1.5 text-[12px] font-semibold rounded bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40 cursor-pointer"
          >
            Sync All {smartlists.length} Smart Crates → Engine DJ Playlists (Session)
          </button>
        </div>
      </div>
    </div>
  );
};
