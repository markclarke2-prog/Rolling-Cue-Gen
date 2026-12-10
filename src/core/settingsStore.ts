/**
 * Settings persistence matching settings_store.py.
 * Stored in localStorage under AutoCueEngineDJ_settings_v1 so all settings
 * persist across sessions, with JSON export/import support.
 */

export const APP_NAME = 'Rollin Cue Generator';
export const APP_VERSION = '1.7.1';
export const SETTINGS_KEY = 'AutoCueEngineDJ_settings_v1';

export interface TemplateItem {
  label: string;
  anchor: 'start' | 'drop' | 'breakdown' | 'drop2' | 'fade';
  beats: number;
}

export interface MikOptions {
  mode: string;
  phrase_bars: number;
  max_cues: number;
  first_cue_on: 'bar' | 'beat';
  start_bar: number;
  snap: 'bar' | 'beat';
  naming: 'energy' | 'cue' | 'labels';
  colour_by: 'energy' | 'cue' | 'section' | 'group' | 'fixed';
  min_gap_bars: number;
  energy_weighted: boolean;
  main_cue: 'first' | 'start';
  breakdown_min_bars?: number;
  structure_min_bars?: number;
  structure_max_bars?: number;
  template?: TemplateItem[];
  preset?: string;
}

export interface AppSettings {
  db_path: string;
  mode: string;
  phrase_bars: number;
  overwrite: boolean;
  remember_db: boolean;
  default_bpm: number;
  import_exts: string[];
  flat_import: boolean;
  mik: Partial<MikOptions>;
  read_audio: boolean;
  preview_before_write: boolean;
  preset: string;
  cue_prefix: string;
  cue_labels: string[];
  cue_colours: string[];
  cue_font_size: number;
  update_url: string;
  check_updates: boolean;
  last_update_check: number;
  last_dir: string;
  last_playlist: number | null;
  window: string;
}

export const DEFAULTS: AppSettings = {
  db_path: 'Engine Library/Database2/m.db (Demo Library)',
  mode: 'arrangement',
  phrase_bars: 8,
  overwrite: false,
  remember_db: true,
  default_bpm: 128,
  import_exts: [],
  flat_import: false,
  mik: {},
  read_audio: true,
  preview_before_write: true,
  preset: 'arrangement',
  cue_prefix: 'Energy',
  cue_labels: [],
  cue_colours: [],
  cue_font_size: 0,
  update_url: '',
  check_updates: true,
  last_update_check: 0,
  last_dir: '',
  last_playlist: null,
  window: '',
};

const KNOWN_MODES = new Set([
  'arrangement',
  'structure',
  'mik',
  'rekordbox',
  'serato',
  'djay',
  'engine',
  'template',
  'phrases',
  'thirds',
  'intro_outro',
  'custom',
]);

export function loadSettings(): AppSettings {
  const data: AppSettings = { ...DEFAULTS, mik: { ...DEFAULTS.mik } };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const stored = JSON.parse(raw);
      if (stored && typeof stored === 'object') {
        for (const k of Object.keys(DEFAULTS) as (keyof AppSettings)[]) {
          if (k in stored && stored[k] !== undefined) {
            (data as unknown as Record<string, unknown>)[k] = stored[k];
          }
        }
      }
    }
  } catch {
    // ignore corrupted storage
  }
  if (!KNOWN_MODES.has(data.mode)) {
    data.mode = DEFAULTS.mode;
  }
  if (!KNOWN_MODES.has(data.preset)) {
    data.preset = DEFAULTS.preset;
  }
  return data;
}

export function saveSettings(data: AppSettings): boolean {
  try {
    const clean: Record<string, unknown> = {};
    for (const k of Object.keys(DEFAULTS) as (keyof AppSettings)[]) {
      clean[k] = data[k] !== undefined ? data[k] : DEFAULTS[k];
    }
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(clean, null, 2));
    return true;
  } catch {
    return false;
  }
}
