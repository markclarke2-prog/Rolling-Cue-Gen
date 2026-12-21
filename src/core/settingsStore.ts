/**
 * Settings persistence matching settings_store.py.
 * Stored in localStorage under AutoCueEngineDJ_settings_v1 so all settings
 * persist across sessions, with JSON export/import support.
 */

export const APP_NAME = 'Rollin Cue Generator';
export const APP_VERSION =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '3.3.10';
export const APP_BUILD_TIME =
  typeof __APP_BUILD_TIME__ !== 'undefined' ? __APP_BUILD_TIME__ : '';
export const SETTINGS_KEY = 'AutoCueEngineDJ_settings_v1';

export interface TemplateItem {
  label: string;
  anchor: 'start' | 'drop' | 'breakdown' | 'drop2' | 'fade';
  beats: number;
}

export interface LearnedStylePad {
  pad: number;
  frac: number;
  label: string;
  colour: string;
  samples: number;
}

export interface LearnedStyleProfile {
  tracksUsed: number;
  totalTracksScanned: number;
  learnedAt: string;
  pads: LearnedStylePad[];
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

export interface SmartlistDefinition {
  id: string;
  name: string;
  query: string;
  minBpm?: number | null;
  maxBpm?: number | null;
  minRating?: number | null;
  camelotKeys?: string[];
  requireCues?: 'any' | 'cued' | 'uncued';
  genreContains?: string;
  commentContains?: string;
  minBitrate?: number | null;
  addedWithinDays?: number | null;
  isDefault?: boolean;
}

export interface PlaylistCreatorSettings {
  curve: 'warm_peak_cool' | 'ramp_up' | 'harmonic_flow' | 'peak_first';
  harmonicRule: 'strict' | 'energy_boost' | 'flexible';
  maxBpmJumpPct: number;
  maxEnergyStep: number;
  allowHalfDoubleTime: boolean;
  writeCuesWithPlaylist: boolean;
  markMixOrderInDb: boolean;
}

export const DEFAULT_PLAYLIST_CREATOR_SETTINGS: PlaylistCreatorSettings = {
  curve: 'warm_peak_cool',
  harmonicRule: 'energy_boost',
  maxBpmJumpPct: 5,
  maxEnergyStep: 2,
  allowHalfDoubleTime: true,
  writeCuesWithPlaylist: true,
  markMixOrderInDb: true,
};

export type AppTheme = 'light' | 'dark';
export type WaveformTheme = 'club_rgb' | 'rekordbox_blue' | 'serato_rgb' | 'monochrome';
export type CueTargetMode = 'hot_cues' | 'memory_cues' | 'both';

export interface AppSettings {
  db_path: string;
  mode: string;
  phrase_bars: number;
  overwrite: boolean;
  remember_db: boolean;
  use_style: boolean;
  learned_style: LearnedStyleProfile | null;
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
  fluid_beatgrid: boolean;
  phrase_sync: boolean;
  tracksense_auto: boolean;
  theme: AppTheme;
  waveform_theme: WaveformTheme;
  show_cue_bars: boolean;
  respect_beatgrid_lock: boolean;
  auto_loops: boolean;
  auto_memory_cues: boolean;
  cue_target: CueTargetMode;
  genre_auto_profiles: boolean;
  watch_folder: string;
  favorite_playlists: number[];
  playlist_colors: Record<string, string>;
  smartlists: SmartlistDefinition[];
  playlist_creator: PlaylistCreatorSettings;
  update_url: string;
  update_folder: string;
  check_updates: boolean;
  last_update_check: number;
  last_dir: string;
  last_playlist: number | null;
  recent_locations: string[];
  window: string;
}

export const GITHUB_REPO = 'markclarke2-prog/Rolling-Cue-Gen';
export const GITHUB_URL = `https://github.com/${GITHUB_REPO}`;
export const GITHUB_RELEASES_URL = `${GITHUB_URL}/releases`;
export const DEFAULT_UPDATE_URL = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/updates/update.json`;
const UPDATE_URL_WIRED_KEY = 'RollinCue_github_wired_v3';

export const DEFAULT_SMARTLISTS: SmartlistDefinition[] = [
  {
    id: 'sl_peak_time',
    name: 'Peak Time Drivers',
    query: '124-134 bpm 4+ stars',
    minBpm: 124,
    maxBpm: 134,
    minRating: 4,
    isDefault: true,
  },
  {
    id: 'sl_warmup',
    name: 'Warm-Up & Deep',
    query: '112-123 bpm',
    minBpm: 112,
    maxBpm: 123,
    isDefault: true,
  },
  {
    id: 'sl_five_star',
    name: '5-Star Weapons',
    query: '5 stars',
    minRating: 5,
    isDefault: true,
  },
];

export const DEFAULTS: AppSettings = {
  db_path: '',
  mode: 'arrangement',
  phrase_bars: 8,
  overwrite: false,
  remember_db: true,
  use_style: false,
  learned_style: null,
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
  fluid_beatgrid: true,
  phrase_sync: true,
  tracksense_auto: true,
  theme: 'light',
  waveform_theme: 'club_rgb',
  show_cue_bars: true,
  respect_beatgrid_lock: true,
  auto_loops: true,
  auto_memory_cues: true,
  cue_target: 'hot_cues',
  genre_auto_profiles: false,
  watch_folder: '',
  favorite_playlists: [],
  playlist_colors: {},
  smartlists: DEFAULT_SMARTLISTS,
  playlist_creator: { ...DEFAULT_PLAYLIST_CREATOR_SETTINGS },
  update_url: DEFAULT_UPDATE_URL,
  update_folder: 'Rollin Cue Generator Updates',
  check_updates: true,
  last_update_check: 0,
  last_dir: '',
  last_playlist: null,
  recent_locations: [],
  window: '',
};

const KNOWN_MODES = new Set([
  'arrangement',
  'structure',
  'mik',
  'rekordbox',
  'serato',
  'djay',
  'djay_tracksense',
  'engine',
  'template',
  'phrases',
  'thirds',
  'intro_outro',
  'custom',
]);

const KNOWN_WAVEFORM_THEMES = new Set<WaveformTheme>([
  'club_rgb',
  'rekordbox_blue',
  'serato_rgb',
  'monochrome',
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
    const curUrl = String(data.update_url || '').trim();
    const isBrokenSavedUrl =
      !curUrl ||
      curUrl.includes('markclarke2-prog/Rollout-Cue-Generator-') ||
      /^(?:app|file):\/\//i.test(curUrl) ||
      /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\//i.test(curUrl);
    if (isBrokenSavedUrl || !localStorage.getItem(UPDATE_URL_WIRED_KEY)) {
      if (isBrokenSavedUrl) {
        data.update_url = DEFAULT_UPDATE_URL;
      }
      localStorage.setItem(UPDATE_URL_WIRED_KEY, '1');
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
  if (data.theme !== 'light' && data.theme !== 'dark') {
    data.theme = 'light';
  }
  if (!KNOWN_WAVEFORM_THEMES.has(data.waveform_theme)) {
    data.waveform_theme = 'club_rgb';
  }
  const pb = Number(data.phrase_bars);
  data.phrase_bars = Number.isFinite(pb) ? Math.max(1, Math.min(64, Math.round(pb))) : DEFAULTS.phrase_bars;
  const dbpm = Number(data.default_bpm);
  data.default_bpm = Number.isFinite(dbpm) ? Math.max(40, Math.min(250, Math.round(dbpm))) : DEFAULTS.default_bpm;
  const cfs = Number(data.cue_font_size);
  data.cue_font_size = Number.isFinite(cfs) ? Math.max(0, Math.min(18, Math.round(cfs))) : 0;

  if (!data.mik || typeof data.mik !== 'object' || Array.isArray(data.mik)) {
    data.mik = { ...DEFAULTS.mik };
  } else {
    data.mik = { ...DEFAULTS.mik, ...data.mik };
  }
  data.import_exts = Array.isArray(data.import_exts) && data.import_exts.length ? data.import_exts : [];
  data.cue_labels = Array.isArray(data.cue_labels) ? data.cue_labels : [];
  data.cue_colours = Array.isArray(data.cue_colours) ? data.cue_colours : [];
  data.favorite_playlists = Array.isArray(data.favorite_playlists) ? data.favorite_playlists : [];
  data.smartlists = Array.isArray(data.smartlists) ? data.smartlists : [];
  data.recent_locations = Array.isArray(data.recent_locations) ? data.recent_locations : [];
  data.playlist_colors =
    data.playlist_colors && typeof data.playlist_colors === 'object' && !Array.isArray(data.playlist_colors)
      ? data.playlist_colors
      : {};

  data.show_cue_bars = data.show_cue_bars !== false;
  data.respect_beatgrid_lock = data.respect_beatgrid_lock !== false;
  data.auto_loops = data.auto_loops !== false;
  data.auto_memory_cues = data.auto_memory_cues !== false;
  if (
    data.cue_target !== 'hot_cues' &&
    data.cue_target !== 'memory_cues' &&
    data.cue_target !== 'both'
  ) {
    data.cue_target = 'hot_cues';
  }
  data.watch_folder = typeof data.watch_folder === 'string' ? data.watch_folder : '';
  if (!data.learned_style || !Array.isArray(data.learned_style.pads) || !data.learned_style.pads.length) {
    data.use_style = false;
  }
  const rawMix =
    data.playlist_creator && typeof data.playlist_creator === 'object' && !Array.isArray(data.playlist_creator)
      ? data.playlist_creator
      : {};
  const mergedMix: PlaylistCreatorSettings = {
    ...DEFAULT_PLAYLIST_CREATOR_SETTINGS,
    ...rawMix,
  };
  mergedMix.maxBpmJumpPct = Number.isFinite(Number(mergedMix.maxBpmJumpPct))
    ? Math.max(1.5, Math.min(20, Number(mergedMix.maxBpmJumpPct)))
    : DEFAULT_PLAYLIST_CREATOR_SETTINGS.maxBpmJumpPct;
  mergedMix.maxEnergyStep = Number.isFinite(Number(mergedMix.maxEnergyStep))
    ? Math.max(1, Math.min(9, Math.round(Number(mergedMix.maxEnergyStep))))
    : DEFAULT_PLAYLIST_CREATOR_SETTINGS.maxEnergyStep;
  mergedMix.markMixOrderInDb = mergedMix.markMixOrderInDb !== false;
  data.playlist_creator = mergedMix;
  return data;
}

export function saveSettings(data: AppSettings): boolean {
  try {
    const clean: Record<string, unknown> = {};
    for (const k of Object.keys(DEFAULTS) as (keyof AppSettings)[]) {
      clean[k] = data[k] !== undefined ? data[k] : DEFAULTS[k];
    }
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(clean, null, 2));
    localStorage.setItem(UPDATE_URL_WIRED_KEY, '1');
    return true;
  } catch {
    return false;
  }
}
