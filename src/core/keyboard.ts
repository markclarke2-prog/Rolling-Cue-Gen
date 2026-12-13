/**
 * Shared keyboard helpers for global DJ cue-preview shortcuts (keys 1-8).
 */

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'submit',
  'reset',
  'checkbox',
  'radio',
  'file',
  'range',
  'color',
]);

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  if (tag === 'INPUT') {
    const inputType = ((target as HTMLInputElement).type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  return false;
}

/**
 * Returns zero-based cue pad index (0..7) for keyboard number keys 1-8
 * (both top-row Digit1..8 and Numpad1..8), or null if ignored / editable focus / modified.
 */
export function getCuePadNumberFromKeyEvent(e: KeyboardEvent): number | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  if (isEditableKeyboardTarget(e.target)) return null;

  if (e.key >= '1' && e.key <= '8') {
    return parseInt(e.key, 10) - 1;
  }

  const codeMatch = /^(?:Digit|Numpad)([1-8])$/.exec(e.code || '');
  if (codeMatch) {
    return parseInt(codeMatch[1], 10) - 1;
  }

  return null;
}

export type TransportShortcut =
  | 'prev_phrase'
  | 'next_phrase'
  | 'back_4_bars'
  | 'fwd_4_bars'
  | 'audition_mix';

/**
 * Returns transport / mix-audition action for DJ deck shortcuts:
 * - `[` / `]`: jump backward/forward 8 bars (phrase)
 * - `Shift + ArrowLeft` / `Shift + ArrowRight`: jump backward/forward 4 bars
 * - `M`: audition active cue / mix transition preview
 */
export function getTransportShortcutFromKeyEvent(
  e: KeyboardEvent
): TransportShortcut | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (isEditableKeyboardTarget(e.target)) return null;

  if (e.shiftKey) {
    if (e.key === 'ArrowLeft') return 'back_4_bars';
    if (e.key === 'ArrowRight') return 'fwd_4_bars';
    return null;
  }

  if (e.key === '[' || e.code === 'BracketLeft') return 'prev_phrase';
  if (e.key === ']' || e.code === 'BracketRight') return 'next_phrase';
  if (e.key === 'm' || e.key === 'M' || e.code === 'KeyM') return 'audition_mix';

  return null;
}

