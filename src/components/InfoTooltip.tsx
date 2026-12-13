import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

export interface InfoTipAttributes {
  'data-info-title': string;
  'data-info-desc': string;
  'data-info-hint'?: string;
}

/**
 * Spread onto any tab, button, setting label, or control to show a small
 * floating info window when the user hovers or focuses it.
 * Zero DOM wrapper overhead — safe inside flex/grid/overflow-hidden layouts.
 */
export function infoTip(
  title: string,
  description: string,
  hint?: string
): InfoTipAttributes {
  return hint
    ? {
        'data-info-title': title,
        'data-info-desc': description,
        'data-info-hint': hint,
      }
    : {
        'data-info-title': title,
        'data-info-desc': description,
      };
}

interface ActiveTipState {
  title: string;
  desc: string;
  hint?: string;
  rect: DOMRect;
}

export const InfoTooltipLayer: React.FC = () => {
  const [tip, setTip] = useState<ActiveTipState | null>(null);
  const [visible, setVisible] = useState(false);
  const visibleRef = useRef(false);
  const activeElRef = useRef<HTMLElement | null>(null);
  const showTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearTimers = () => {
      if (showTimerRef.current !== null) {
        window.clearTimeout(showTimerRef.current);
        showTimerRef.current = null;
      }
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };

    const setShown = (next: boolean) => {
      visibleRef.current = next;
      setVisible(next);
    };

    const scheduleShow = (el: HTMLElement, immediate = false) => {
      const title = el.getAttribute('data-info-title');
      const desc = el.getAttribute('data-info-desc');
      if (!title || !desc) return;
      const hint = el.getAttribute('data-info-hint') || undefined;

      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }

      if (activeElRef.current === el && visibleRef.current) {
        setTip({ title, desc, hint, rect: el.getBoundingClientRect() });
        return;
      }

      if (showTimerRef.current !== null) {
        window.clearTimeout(showTimerRef.current);
        showTimerRef.current = null;
      }

      activeElRef.current = el;
      const delay = immediate || visibleRef.current ? 60 : 180;
      showTimerRef.current = window.setTimeout(() => {
        if (!document.body.contains(el)) return;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return;
        setTip({ title, desc, hint, rect });
        setShown(true);
      }, delay);
    };

    const scheduleHide = () => {
      if (showTimerRef.current !== null) {
        window.clearTimeout(showTimerRef.current);
        showTimerRef.current = null;
      }
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
      hideTimerRef.current = window.setTimeout(() => {
        activeElRef.current = null;
        setShown(false);
      }, 80);
    };

    const onMouseOver = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const el = target?.closest?.('[data-info-title]') as HTMLElement | null;
      if (el) {
        scheduleShow(el);
      } else if (activeElRef.current) {
        scheduleHide();
      }
    };

    const onMouseDown = () => {
      clearTimers();
      activeElRef.current = null;
      setShown(false);
    };

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      const el = target?.closest?.('[data-info-title]') as HTMLElement | null;
      if (el && el.matches?.(':focus-visible')) {
        scheduleShow(el, true);
      }
    };

    const onFocusOut = () => {
      scheduleHide();
    };

    const onScrollOrResize = () => {
      if (activeElRef.current && visibleRef.current) {
        if (!document.body.contains(activeElRef.current)) {
          activeElRef.current = null;
          setShown(false);
          return;
        }
        const rect = activeElRef.current.getBoundingClientRect();
        setTip((prev) => (prev ? { ...prev, rect } : null));
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearTimers();
        activeElRef.current = null;
        setShown(false);
      }
    };

    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);

    return () => {
      clearTimers();
      document.removeEventListener('mouseover', onMouseOver, true);
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, []);

  if (!tip || !visible) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const cardWidth = Math.min(288, vw - 24);
  const estHeight = tip.hint ? 108 : 88;
  const margin = 10;

  let left = tip.rect.left + tip.rect.width / 2 - cardWidth / 2;
  left = Math.max(margin, Math.min(vw - cardWidth - margin, left));

  const spaceBelow = vh - tip.rect.bottom;
  const placeBelow = spaceBelow >= estHeight + 14 || tip.rect.top < estHeight + 14;
  let top = placeBelow ? tip.rect.bottom + 8 : tip.rect.top - estHeight - 8;
  top = Math.max(margin, Math.min(vh - estHeight - margin, top));

  return createPortal(
    <div
      role="tooltip"
      style={{
        position: 'fixed',
        left: `${Math.round(left)}px`,
        top: `${Math.round(top)}px`,
        width: `${cardWidth}px`,
      }}
      className="z-[9999] pointer-events-none rounded-md bg-[#ffffff] dark:bg-[#0f172a] border border-[#cbd5e1] dark:border-slate-600 shadow-lg px-3 py-2 text-left transition-opacity duration-100"
    >
      <div className="flex items-start gap-2">
        <Info
          size={13}
          className="text-[#0891b2] dark:text-cyan-400 shrink-0 mt-[2px]"
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="text-[12px] font-semibold text-[#0c4a6e] dark:text-cyan-300 leading-tight">
            {tip.title}
          </div>
          <p className="text-[11.5px] leading-snug text-[#334155] dark:text-slate-300">
            {tip.desc}
          </p>
          {tip.hint && (
            <div className="text-[10.5px] font-mono-num text-[#64748b] dark:text-slate-400 pt-0.5">
              {tip.hint}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
