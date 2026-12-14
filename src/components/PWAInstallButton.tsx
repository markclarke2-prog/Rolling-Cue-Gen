import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOutput,
  MonitorDown,
  WifiOff,
  X,
} from 'lucide-react';
import {
  downloadInstallerZip,
  placeInstallerFolderOnDesktop,
} from '../core/installerExport';
import { isDesktopApp } from '../core/libraryLocator';
import { APP_VERSION } from '../core/settingsStore';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [open, setOpen] = useState(false);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  // Already running inside the installed Windows .exe Electron desktop app
  if (isDesktopApp()) {
    return null;
  }

  const inIframe =
    typeof window !== 'undefined' &&
    (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();

  const supportsDirPicker =
    typeof window !== 'undefined' &&
    'showDirectoryPicker' in window &&
    !inIframe;

  const handleWebInstall = async () => {
    setErrMsg(null);
    if (isInstallable) {
      const ok = await install();
      if (ok) {
        setDoneMsg('Installed as a standalone desktop/web app.');
      }
    }
  };

  const handlePlaceOnDesktop = async () => {
    setErrMsg(null);
    setDoneMsg(null);
    setBusyMsg('Preparing installer folder...');
    try {
      const res = await placeInstallerFolderOnDesktop((done, total, file) => {
        setBusyMsg(`Writing ${done}/${total}: ${file}`);
      });
      setBusyMsg(null);
      setDoneMsg(
        `Placed "${res.folderName}" (${res.fileCount} files) inside "${res.targetName}". Open it and double-click build-installer.bat to build Rollin Cue Generator Setup ${APP_VERSION}.exe.`
      );
    } catch (e) {
      setBusyMsg(null);
      const err = e as Error;
      if (err?.name === 'AbortError') return;
      if (err?.message === 'UNSUPPORTED_DIRECTORY_PICKER' || err?.name === 'SecurityError') {
        setErrMsg(
          'Direct Desktop folder placement is blocked in this preview frame or browser. Downloading Rollin-Cue-Generator-Installer.zip instead — extract it to your Desktop and run build-installer.bat.'
        );
        try {
          await downloadInstallerZip();
        } catch (dlErr) {
          setErrMsg(
            dlErr instanceof Error ? dlErr.message : 'Could not download installer package.'
          );
        }
        return;
      }
      setErrMsg(err?.message || 'Could not place installer folder.');
    }
  };

  const handleDownloadZip = async () => {
    setErrMsg(null);
    setDoneMsg(null);
    setBusyMsg('Downloading Rollin-Cue-Generator-Installer.zip...');
    try {
      await downloadInstallerZip();
      setBusyMsg(null);
      setDoneMsg(
        'Downloaded Rollin-Cue-Generator-Installer.zip. Extract the "Rollin Cue Generator Installer" folder to your Desktop and double-click build-installer.bat to build the .exe.'
      );
    } catch (e) {
      setBusyMsg(null);
      setErrMsg(e instanceof Error ? e.message : 'Download failed.');
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setErrMsg(null);
          setDoneMsg(null);
          setOpen(true);
        }}
        className={`flex items-center gap-1.5 rounded px-3 py-1 text-[12px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          isInstallable
            ? 'bg-[#0891b2] hover:bg-[#0e7490] text-white'
            : 'border border-[#cbd5e1] dark:border-slate-600 bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 text-[#141b26] dark:text-slate-100'
        }`}
      >
        <Download size={13} />
        {isInstalled ? 'Desktop .exe' : 'Web & Desktop Install'}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/55 backdrop-blur-[1px] p-4"
          onClick={() => setOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[90vh] rounded-md bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 shadow-xl flex flex-col overflow-hidden text-[13px]"
          >
            <div className="px-5 py-3.5 border-b border-[#e2e8f0] dark:border-slate-700 flex items-center justify-between shrink-0">
              <div className="font-semibold text-[15px] text-[#141b26] dark:text-slate-100">
                Install Rollin Cue Generator
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1 text-[#4b586e] dark:text-slate-400 hover:text-[#141b26] dark:hover:text-slate-100 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
              {/* Option 1: Web Install (Standalone PWA) */}
              <div className="rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-[#0d1522] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-[#141b26] dark:text-slate-100">
                    <MonitorDown size={15} className="text-[#0891b2] dark:text-cyan-400" />
                    Web Install (Standalone App)
                  </div>
                  {isInstalled && (
                    <span className="flex items-center gap-1 text-[11px] font-medium text-[#059669] dark:text-emerald-400">
                      <CheckCircle2 size={13} />
                      Installed
                    </span>
                  )}
                </div>
                <p className="text-[12px] text-[#4b586e] dark:text-slate-400 leading-relaxed">
                  Install directly in Chrome or Edge to launch Rollin Cue Generator in its own
                  standalone window with Start Menu and Desktop shortcuts, plus full offline support.
                </p>

                {isInstalled ? (
                  <div className="text-[12px] text-[#059669] dark:text-emerald-400">
                    Currently running as an installed standalone app.
                  </div>
                ) : isInstallable ? (
                  <button
                    type="button"
                    onClick={handleWebInstall}
                    className="inline-flex items-center gap-1.5 rounded bg-[#0891b2] hover:bg-[#0e7490] px-3.5 py-1.5 text-[12px] font-semibold text-white cursor-pointer"
                  >
                    <Download size={13} />
                    Install Web App Now
                  </button>
                ) : inIframe ? (
                  <div className="space-y-2">
                    <div className="text-[12px] text-[#b45309] dark:text-amber-400">
                      Browsers block web-app installation inside an embedded preview frame. Open
                      in a standalone browser tab to install:
                    </div>
                    <a
                      href={window.location.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded bg-[#0891b2] hover:bg-[#0e7490] px-3.5 py-1.5 text-[12px] font-semibold text-white"
                    >
                      <ExternalLink size={13} />
                      Open Standalone Tab to Install
                    </a>
                  </div>
                ) : isIOS ? (
                  <div className="text-[12px] text-[#141b26] dark:text-slate-200">
                    In Safari, tap <strong>Share</strong> and choose{' '}
                    <strong>Add to Home Screen</strong>.
                  </div>
                ) : (
                  <div className="text-[12px] text-[#4b586e] dark:text-slate-400">
                    Click the <strong className="text-[#141b26] dark:text-slate-100">Install</strong> icon in the
                    right side of your Chrome/Edge address bar (or open browser menu{' '}
                    <strong className="text-[#141b26] dark:text-slate-100">Apps → Install this site as an app</strong>).
                  </div>
                )}
              </div>

              {/* Option 2: Place Windows .exe Installer Folder on Desktop */}
              <div className="rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-[#0d1522] p-4 space-y-2.5">
                <div className="flex items-center gap-2 font-semibold text-[#141b26] dark:text-slate-100">
                  <FolderOutput size={15} className="text-[#0891b2] dark:text-cyan-400" />
                  Place Windows .exe Installer Folder on Desktop
                </div>
                <p className="text-[12px] text-[#4b586e] dark:text-slate-400 leading-relaxed">
                  Saves the complete self-contained{' '}
                  <strong className="text-[#141b26] dark:text-slate-100">Rollin Cue Generator Installer</strong>{' '}
                  folder (with Electron + NSIS setup builder and pre-built app) straight onto your
                  Windows Desktop. Open it and double-click{' '}
                  <strong className="text-[#141b26] dark:text-slate-100">build-installer.bat</strong> to create{' '}
                  <span className="font-mono-num text-[#141b26] dark:text-slate-100">
                    Rollin Cue Generator Setup {APP_VERSION}.exe
                  </span>
                  .
                </p>

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {supportsDirPicker && (
                    <button
                      type="button"
                      disabled={Boolean(busyMsg)}
                      onClick={handlePlaceOnDesktop}
                      className="inline-flex items-center gap-1.5 rounded bg-[#0891b2] hover:bg-[#0e7490] disabled:bg-[#cbd5e1] dark:disabled:bg-slate-700 disabled:text-[#64748b] dark:disabled:text-slate-400 px-3.5 py-1.5 text-[12px] font-semibold text-white cursor-pointer"
                    >
                      <FolderOutput size={13} />
                      Place Folder on Desktop...
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={Boolean(busyMsg)}
                    onClick={handleDownloadZip}
                    className={`inline-flex items-center gap-1.5 rounded px-3.5 py-1.5 text-[12px] font-semibold cursor-pointer ${
                      supportsDirPicker
                        ? 'bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 text-[#141b26] dark:text-slate-100 border border-[#cbd5e1] dark:border-slate-600'
                        : 'bg-[#0891b2] hover:bg-[#0e7490] text-white'
                    }`}
                  >
                    <Download size={13} />
                    Download Installer Folder (.zip)
                  </button>
                </div>

                {busyMsg && (
                  <div className="text-[12px] text-[#0891b2] dark:text-cyan-400 font-mono-num">{busyMsg}</div>
                )}
                {doneMsg && (
                  <div className="rounded bg-[#ecfdf5] dark:bg-emerald-950/60 border border-[#a7f3d0] dark:border-emerald-800 px-3 py-2 text-[12px] text-[#065f46] dark:text-emerald-300">
                    {doneMsg}
                  </div>
                )}
                {errMsg && (
                  <div className="rounded bg-[#fffbeb] dark:bg-amber-950/60 border border-[#fde68a] dark:border-amber-800 px-3 py-2 text-[12px] text-[#92400e] dark:text-amber-300">
                    {errMsg}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="inline-flex items-center gap-1.5 rounded bg-[#fffbeb] dark:bg-amber-950/90 border border-[#f59e0b]/60 dark:border-amber-700 px-2.5 py-0.5 text-[11px] font-medium text-[#92400e] dark:text-amber-200 shrink-0 whitespace-nowrap">
      <WifiOff size={12} />
      Offline Mode — Cached local assets
    </div>
  );
};
