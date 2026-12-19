import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
  count: number;
  mode: 'marquee' | 'paint';
  paintChecked?: boolean;
}

interface UseVirtualizedMarqueeSelectOptions {
  containerRef: React.RefObject<HTMLDivElement | null>;
  orderedIds: number[];
  rowHeight: number;
  selectedIds: Set<number>;
  onChange: (next: Set<number>) => void;
  disabled?: boolean;
  /** Optional predicate to filter which ids can be selected (e.g. only fixable rows in Fix column) */
  canSelectId?: (id: number) => boolean;
}

function isInteractiveTarget(target: EventTarget | null, allowCheckbox: boolean): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    if (allowCheckbox && type === 'checkbox') return false;
    return true;
  }
  const closestInteractive = target.closest('button, a, select, textarea');
  return Boolean(closestInteractive);
}

/**
 * Mouse marquee (rubber-band box) & checkbox drag-paint bulk selection hook
 * designed for virtualized lists (supports edge auto-scrolling across off-screen rows).
 */
export function useVirtualizedMarqueeSelect({
  containerRef,
  orderedIds,
  rowHeight,
  selectedIds,
  onChange,
  disabled = false,
  canSelectId,
}: UseVirtualizedMarqueeSelectOptions) {
  const [marqueeRect, setMarqueeRect] = useState<MarqueeRect | null>(null);

  const orderedIdsRef = useRef(orderedIds);
  orderedIdsRef.current = orderedIds;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const canSelectIdRef = useRef(canSelectId);
  canSelectIdRef.current = canSelectId;
  const rowHeightRef = useRef(rowHeight);
  rowHeightRef.current = rowHeight;

  const justDraggedRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const consumeJustDragged = useCallback((): boolean => {
    if (justDraggedRef.current) {
      justDraggedRef.current = false;
      return true;
    }
    return false;
  }, []);

  const startMarquee = useCallback(
    (
      e: React.MouseEvent,
      mode: 'marquee' | 'paint' = 'marquee',
      paintRowId?: number
    ) => {
      if (disabled || e.button !== 0) return;
      const container = containerRef.current;
      if (!container || orderedIdsRef.current.length === 0) return;
      if (isInteractiveTarget(e.target, mode === 'paint')) return;

      // Clean up any stale listener session
      cleanupRef.current?.();

      const startRect = container.getBoundingClientRect();
      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const startContentY = e.clientY - startRect.top + container.scrollTop;
      const additive = e.ctrlKey || e.metaKey || e.shiftKey;
      const baseSelected = new Set(selectedIdsRef.current);
      const paintChecked =
        paintRowId !== undefined ? !baseSelected.has(paintRowId) : true;

      let active = false;
      let curClientX = startClientX;
      let curClientY = startClientY;
      let rafId: number | null = null;
      let lastAppliedKey = '';

      const applyRange = () => {
        const ids = orderedIdsRef.current;
        if (!ids.length) return;
        const rect = container.getBoundingClientRect();
        const clampedClientY = Math.max(rect.top, Math.min(rect.bottom, curClientY));
        const curContentY = clampedClientY - rect.top + container.scrollTop;

        const minY = Math.max(0, Math.min(startContentY, curContentY));
        const maxY = Math.max(0, Math.max(startContentY, curContentY));
        const rh = Math.max(16, rowHeightRef.current);

        const firstIdx = Math.max(0, Math.min(ids.length - 1, Math.floor(minY / rh)));
        const lastIdx = Math.max(0, Math.min(ids.length - 1, Math.floor(maxY / rh)));

        const key = `${mode}:${firstIdx}:${lastIdx}:${paintChecked}:${additive}`;
        let selectedCount = 0;

        if (key !== lastAppliedKey) {
          lastAppliedKey = key;
          const allow = canSelectIdRef.current;
          const next =
            mode === 'paint' || additive ? new Set(baseSelected) : new Set<number>();

          for (let i = firstIdx; i <= lastIdx; i++) {
            const id = ids[i];
            if (allow && !allow(id)) continue;
            if (mode === 'paint') {
              if (paintChecked) next.add(id);
              else next.delete(id);
            } else {
              next.add(id);
            }
          }
          selectedCount = next.size;
          onChangeRef.current(next);
        } else {
          selectedCount = selectedIdsRef.current.size;
        }

        const clampedStartX = Math.max(rect.left, Math.min(rect.right, startClientX));
        const clampedCurX = Math.max(rect.left, Math.min(rect.right, curClientX));
        const anchorClientY = Math.max(
          rect.top,
          Math.min(rect.bottom, rect.top + (startContentY - container.scrollTop))
        );

        setMarqueeRect({
          left: Math.min(clampedStartX, clampedCurX),
          top: Math.min(anchorClientY, clampedClientY),
          width: Math.max(4, Math.abs(clampedCurX - clampedStartX)),
          height: Math.max(4, Math.abs(clampedClientY - anchorClientY)),
          count: selectedCount,
          mode,
          paintChecked,
        });
      };

      const stepAutoScroll = () => {
        if (!active) {
          rafId = null;
          return;
        }
        const rect = container.getBoundingClientRect();
        const edgeZone = 34;
        let delta = 0;
        if (curClientY < rect.top + edgeZone) {
          delta = -Math.ceil(((rect.top + edgeZone - curClientY) / edgeZone) * 14);
        } else if (curClientY > rect.bottom - edgeZone) {
          delta = Math.ceil(((curClientY - (rect.bottom - edgeZone)) / edgeZone) * 14);
        }

        if (delta !== 0) {
          const prevScroll = container.scrollTop;
          container.scrollTop += delta;
          if (container.scrollTop !== prevScroll) {
            applyRange();
          }
        }
        rafId = window.requestAnimationFrame(stepAutoScroll);
      };

      const onMouseMove = (ev: MouseEvent) => {
        curClientX = ev.clientX;
        curClientY = ev.clientY;
        const dist = Math.hypot(curClientX - startClientX, curClientY - startClientY);
        if (!active && dist >= 5) {
          active = true;
          document.body.style.userSelect = 'none';
          window.getSelection()?.removeAllRanges();
          if (rafId === null) {
            rafId = window.requestAnimationFrame(stepAutoScroll);
          }
        }
        if (active) {
          applyRange();
        }
      };

      const finish = () => {
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', finish);
        window.removeEventListener('blur', finish);
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        document.body.style.userSelect = '';
        setMarqueeRect(null);
        cleanupRef.current = null;
        if (active) {
          justDraggedRef.current = true;
          window.setTimeout(() => {
            justDraggedRef.current = false;
          }, 40);
        }
      };

      cleanupRef.current = finish;
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', finish);
      window.addEventListener('blur', finish);
    },
    [containerRef, disabled]
  );

  return {
    marqueeRect,
    startMarquee,
    consumeJustDragged,
  };
}

interface UseDragSweepListOptions {
  orderedIds: number[];
  selectedIds: Set<number>;
  onChange: (next: Set<number>) => void;
  expandIds?: (id: number) => number[];
  disabled?: boolean;
}

/**
 * Mouse press-and-sweep bulk toggle for non-virtualized lists (such as Playlist sidebars).
 */
export function useDragSweepList({
  orderedIds,
  selectedIds,
  onChange,
  expandIds,
  disabled = false,
}: UseDragSweepListOptions) {
  const orderedIdsRef = useRef(orderedIds);
  orderedIdsRef.current = orderedIds;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const expandIdsRef = useRef(expandIds);
  expandIdsRef.current = expandIds;

  const sweepStateRef = useRef<{
    anchorId: number;
    targetChecked: boolean;
    baseSelected: Set<number>;
    moved: boolean;
  } | null>(null);
  const justSweptRef = useRef(false);

  const finishSweep = useCallback(() => {
    const st = sweepStateRef.current;
    sweepStateRef.current = null;
    document.body.style.userSelect = '';
    window.removeEventListener('mouseup', finishSweep);
    window.removeEventListener('blur', finishSweep);
    if (st?.moved) {
      justSweptRef.current = true;
      window.setTimeout(() => {
        justSweptRef.current = false;
      }, 40);
    }
  }, []);

  useEffect(() => {
    return () => {
      window.removeEventListener('mouseup', finishSweep);
      window.removeEventListener('blur', finishSweep);
      document.body.style.userSelect = '';
    };
  }, [finishSweep]);

  const startSweep = useCallback(
    (itemId: number, currentlyChecked: boolean, e: React.MouseEvent) => {
      if (disabled || e.button !== 0) return;
      sweepStateRef.current = {
        anchorId: itemId,
        targetChecked: !currentlyChecked,
        baseSelected: new Set(selectedIdsRef.current),
        moved: false,
      };
      document.body.style.userSelect = 'none';
      window.addEventListener('mouseup', finishSweep);
      window.addEventListener('blur', finishSweep);
    },
    [disabled, finishSweep]
  );

  const enterSweep = useCallback((itemId: number) => {
    const st = sweepStateRef.current;
    if (!st) return;
    const ids = orderedIdsRef.current;
    const i0 = ids.indexOf(st.anchorId);
    const i1 = ids.indexOf(itemId);
    if (i0 < 0 || i1 < 0) return;
    if (itemId !== st.anchorId) {
      st.moved = true;
    }
    const lo = Math.min(i0, i1);
    const hi = Math.max(i0, i1);
    const next = new Set(st.baseSelected);
    const expand = expandIdsRef.current;
    for (let i = lo; i <= hi; i++) {
      const targets = expand ? expand(ids[i]) : [ids[i]];
      for (const tid of targets) {
        if (st.targetChecked) next.add(tid);
        else next.delete(tid);
      }
    }
    onChangeRef.current(next);
  }, []);

  const consumeJustSwept = useCallback((): boolean => {
    if (justSweptRef.current) {
      justSweptRef.current = false;
      return true;
    }
    return false;
  }, []);

  return {
    startSweep,
    enterSweep,
    consumeJustSwept,
  };
}
