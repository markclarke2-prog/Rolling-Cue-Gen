/**
 * Web MIDI USB DJ Controller Mapping & MIDI Learn Engine:
 * - Connects to USB MIDI controllers / pad surfaces via navigator.requestMIDIAccess
 * - Persists custom bindings in localStorage (RollinCue_midi_map_v1)
 * - Maps Note On / CC (>0) messages to Rollin Cue Generator deck & hot-cue actions
 */

export type MidiActionId =
  | 'cue_1'
  | 'cue_2'
  | 'cue_3'
  | 'cue_4'
  | 'cue_5'
  | 'cue_6'
  | 'cue_7'
  | 'cue_8'
  | 'play_pause'
  | 'stop'
  | 'phrase_prev'
  | 'phrase_next'
  | 'grid_minus_10'
  | 'grid_plus_10'
  | 'grid_beat1'
  | 'toggle_dual_deck';

export interface MidiBinding {
  channel: number; // 1..16
  kind: 'note' | 'cc';
  code: number; // 0..127
  label: string;
}

export type MidiBindingMap = Partial<Record<MidiActionId, MidiBinding>>;

export interface MidiActionDescriptor {
  id: MidiActionId;
  label: string;
  group: 'Hot Cues' | 'Transport & Phrase' | 'Beatgrid & Decks';
  description: string;
}

export interface MidiInputInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: string;
}

export interface IncomingMidiTrigger {
  channel: number; // 1..16
  kind: 'note' | 'cc';
  code: number;
  value: number;
  deviceName: string;
  label: string;
  timestamp: number;
}

export const MIDI_ACTIONS: MidiActionDescriptor[] = [
  { id: 'cue_1', label: 'Hot Cue 1', group: 'Hot Cues', description: 'Jump to Hot Cue pad 1' },
  { id: 'cue_2', label: 'Hot Cue 2', group: 'Hot Cues', description: 'Jump to Hot Cue pad 2' },
  { id: 'cue_3', label: 'Hot Cue 3', group: 'Hot Cues', description: 'Jump to Hot Cue pad 3' },
  { id: 'cue_4', label: 'Hot Cue 4', group: 'Hot Cues', description: 'Jump to Hot Cue pad 4' },
  { id: 'cue_5', label: 'Hot Cue 5', group: 'Hot Cues', description: 'Jump to Hot Cue pad 5' },
  { id: 'cue_6', label: 'Hot Cue 6', group: 'Hot Cues', description: 'Jump to Hot Cue pad 6' },
  { id: 'cue_7', label: 'Hot Cue 7', group: 'Hot Cues', description: 'Jump to Hot Cue pad 7' },
  { id: 'cue_8', label: 'Hot Cue 8', group: 'Hot Cues', description: 'Jump to Hot Cue pad 8' },
  { id: 'play_pause', label: 'Play / Pause', group: 'Transport & Phrase', description: 'Toggle playback on the preview deck' },
  { id: 'stop', label: 'Stop / Cue Return', group: 'Transport & Phrase', description: 'Stop audio preview playback' },
  { id: 'phrase_prev', label: 'Previous Cue / Phrase', group: 'Transport & Phrase', description: 'Jump back to previous cue or phrase' },
  { id: 'phrase_next', label: 'Next Cue / Phrase', group: 'Transport & Phrase', description: 'Jump forward to next cue or phrase' },
  { id: 'grid_minus_10', label: 'Beatgrid Nudge -10 ms', group: 'Beatgrid & Decks', description: 'Shift beatgrid earlier by 10 ms' },
  { id: 'grid_plus_10', label: 'Beatgrid Nudge +10 ms', group: 'Beatgrid & Decks', description: 'Shift beatgrid later by 10 ms' },
  { id: 'grid_beat1', label: 'Set Beat 1 Here', group: 'Beatgrid & Decks', description: 'Anchor downbeat 1 at current playhead position' },
  { id: 'toggle_dual_deck', label: 'Toggle Dual Deck', group: 'Beatgrid & Decks', description: 'Open or close the Dual Deck DJ player' },
];

const STORAGE_KEY = 'RollinCue_midi_map_v1';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiNoteName(note: number): string {
  const n = Math.max(0, Math.min(127, Math.trunc(note)));
  const octave = Math.floor(n / 12) - 1;
  return `${NOTE_NAMES[n % 12]}${octave}`;
}

export function formatMidiBindingLabel(
  channel: number,
  kind: 'note' | 'cc',
  code: number
): string {
  if (kind === 'note') {
    return `Ch ${channel} · Note ${midiNoteName(code)} (#${code})`;
  }
  return `Ch ${channel} · CC ${code}`;
}

export function loadMidiBindings(): MidiBindingMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as MidiBindingMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveMidiBindings(map: MidiBindingMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function clearMidiBindings(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function findActionForTrigger(
  bindings: MidiBindingMap,
  trigger: Pick<IncomingMidiTrigger, 'channel' | 'kind' | 'code'>
): MidiActionId | null {
  for (const [actionId, b] of Object.entries(bindings)) {
    if (!b) continue;
    if (
      b.channel === trigger.channel &&
      b.kind === trigger.kind &&
      b.code === trigger.code
    ) {
      return actionId as MidiActionId;
    }
  }
  return null;
}

export function parseMidiMessage(
  data: Uint8Array | null,
  deviceName: string
): IncomingMidiTrigger | null {
  if (!data || data.length < 3) return null;
  const status = data[0];
  const command = status & 0xf0;
  const channel = (status & 0x0f) + 1;
  const code = data[1] & 0x7f;
  const value = data[2] & 0x7f;

  // Note On with velocity > 0
  if (command === 0x90 && value > 0) {
    return {
      channel,
      kind: 'note',
      code,
      value,
      deviceName,
      label: formatMidiBindingLabel(channel, 'note', code),
      timestamp: Date.now(),
    };
  }
  // Control Change button press (value >= 64)
  if (command === 0xb0 && value >= 64) {
    return {
      channel,
      kind: 'cc',
      code,
      value,
      deviceName,
      label: formatMidiBindingLabel(channel, 'cc', code),
      timestamp: Date.now(),
    };
  }
  return null;
}

export function isWebMidiSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof (navigator as Navigator & { requestMIDIAccess?: unknown }).requestMIDIAccess ===
      'function'
  );
}

interface WebMidiPortLike {
  id: string;
  name?: string;
  manufacturer?: string;
  state?: string;
  onmidimessage: ((event: { data: Uint8Array | null }) => void) | null;
}

interface WebMidiAccessLike {
  inputs: Map<string, WebMidiPortLike>;
  onstatechange: (() => void) | null;
}

export interface MidiConnectionHandle {
  supported: boolean;
  devices: MidiInputInfo[];
  error?: string;
  disconnect: () => void;
}

export async function connectWebMidi(
  onTrigger: (trigger: IncomingMidiTrigger) => void,
  onDevicesChange: (devices: MidiInputInfo[]) => void
): Promise<MidiConnectionHandle> {
  if (!isWebMidiSupported()) {
    return {
      supported: false,
      devices: [],
      error: 'Web MIDI API is not supported in this browser (use Chrome, Edge, or Electron desktop app).',
      disconnect: () => {},
    };
  }

  try {
    const nav = navigator as Navigator & {
      requestMIDIAccess: (opts?: { sysex?: boolean }) => Promise<WebMidiAccessLike>;
    };
    const access = await nav.requestMIDIAccess({ sysex: false });

    const bindInputs = (): MidiInputInfo[] => {
      const list: MidiInputInfo[] = [];
      access.inputs.forEach((input) => {
        const name = input.name || 'USB MIDI Device';
        list.push({
          id: input.id,
          name,
          manufacturer: input.manufacturer || '',
          state: input.state || 'connected',
        });
        input.onmidimessage = (ev) => {
          const parsed = parseMidiMessage(ev.data, name);
          if (parsed) onTrigger(parsed);
        };
      });
      return list;
    };

    const initialDevices = bindInputs();
    onDevicesChange(initialDevices);

    access.onstatechange = () => {
      const next = bindInputs();
      onDevicesChange(next);
    };

    return {
      supported: true,
      devices: initialDevices,
      disconnect: () => {
        access.onstatechange = null;
        access.inputs.forEach((input) => {
          input.onmidimessage = null;
        });
      },
    };
  } catch (err) {
    return {
      supported: true,
      devices: [],
      error: err instanceof Error ? err.message : 'MIDI permission was denied.',
      disconnect: () => {},
    };
  }
}
