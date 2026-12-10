import React, { useState } from 'react';
import { Download, WifiOff } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="flex items-center gap-1.5 rounded bg-[#37d0e0] hover:bg-[#1d9aa8] px-3 py-1 text-[12px] font-semibold text-[#06232a] transition-colors cursor-pointer whitespace-nowrap shrink-0"
      >
        <Download size={13} />
        Install App
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="flex items-center gap-1.5 rounded border border-[#2a3140] bg-[#222836] hover:bg-[#2c3444] px-2.5 py-1 text-[12px] font-medium text-[#e8ecf4] transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Download size={13} />
          Install on iOS
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4">
            <div className="w-full max-w-sm rounded-lg bg-[#1a1f29] border border-[#2a3140] p-5 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#e8ecf4]">
                Install on iPhone / iPad
              </h3>
              <p className="mt-2 text-[13px] text-[#8b96a8] leading-relaxed">
                1. Tap the <strong className="text-[#e8ecf4]">Share</strong> button in Safari&apos;s toolbar.
                <br />
                2. Scroll down and tap <strong className="text-[#e8ecf4]">Add to Home Screen</strong>.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full rounded bg-[#37d0e0] hover:bg-[#1d9aa8] py-1.5 text-[13px] font-semibold text-[#06232a] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="fixed bottom-3 right-4 z-50 flex items-center gap-2 rounded bg-[#222836] border border-[#eac532]/50 px-3 py-1.5 text-[12px] font-medium text-[#eac532] shadow-lg">
      <WifiOff size={13} />
      Offline Mode — Running from cached local assets
    </div>
  );
};
