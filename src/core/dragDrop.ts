export const RCG_DND_MIME = 'application/x-rcg-dnd';

export type RcgDragPayload =
  | {
      kind: 'tracks';
      trackIds: number[];
      sourcePlaylistId?: number | null;
      source?: 'cue_gen' | 'dexicon' | 'playlist_creator' | 'modal';
    }
  | {
      kind: 'playlist';
      playlistId: number;
      source?: 'cue_gen' | 'dexicon' | 'modal';
    };

let activeDragPayload: RcgDragPayload | null = null;

export function startRcgDrag(
  e: React.DragEvent,
  payload: RcgDragPayload,
  label?: string
): void {
  activeDragPayload = payload;
  try {
    e.dataTransfer.effectAllowed = 'copyMove';
    e.dataTransfer.setData(RCG_DND_MIME, JSON.stringify(payload));
    e.dataTransfer.setData(
      'text/plain',
      label ||
        (payload.kind === 'tracks'
          ? `${payload.trackIds.length} track(s)`
          : `Playlist #${payload.playlistId}`)
    );
  } catch {
    // Ignore restricted dataTransfer environments
  }
}

export function endRcgDrag(): void {
  activeDragPayload = null;
}

export function peekRcgDrag(e?: React.DragEvent): RcgDragPayload | null {
  if (activeDragPayload) return activeDragPayload;
  if (!e) return null;
  try {
    const raw = e.dataTransfer?.getData(RCG_DND_MIME);
    if (raw) return JSON.parse(raw) as RcgDragPayload;
  } catch {
    // getData may be blocked until drop
  }
  return null;
}

export function readRcgDrop(e: React.DragEvent): RcgDragPayload | null {
  try {
    const raw = e.dataTransfer?.getData(RCG_DND_MIME);
    if (raw) {
      const parsed = JSON.parse(raw) as RcgDragPayload;
      activeDragPayload = null;
      return parsed;
    }
  } catch {
    // Fall back to module ref
  }
  const fallback = activeDragPayload;
  activeDragPayload = null;
  return fallback;
}

export function hasExternalFiles(e: React.DragEvent): boolean {
  try {
    const types = Array.from(e.dataTransfer?.types || []);
    return types.includes('Files');
  } catch {
    return false;
  }
}

/**
 * Reorder an ID list cleanly so draggedIds are moved directly before targetId (or after if insertAfter).
 */
export function moveIdsInOrder(
  currentOrder: number[],
  draggedIds: number[],
  targetId: number,
  insertAfter = false
): number[] | null {
  const dragSet = new Set(draggedIds);
  if (dragSet.has(targetId) || draggedIds.length === 0) return null;

  const moving = currentOrder.filter((id) => dragSet.has(id));
  if (moving.length === 0) return null;

  const rest = currentOrder.filter((id) => !dragSet.has(id));
  const targetIdx = rest.indexOf(targetId);
  if (targetIdx < 0) return null;

  const insertIdx = insertAfter ? targetIdx + 1 : targetIdx;
  const next = rest.slice();
  next.splice(insertIdx, 0, ...moving);

  const unchanged =
    next.length === currentOrder.length &&
    next.every((v, i) => v === currentOrder[i]);
  return unchanged ? null : next;
}
