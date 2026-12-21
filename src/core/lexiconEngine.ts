/**
 * Dexicon DJ-compatible Engine DJ library management engine:
 * - Tag cleanup & formatting recipes with dry-run diff previews
 * - Multi-field Find & Replace (literal or regex)
 * - Smart Library Audit (missing tags, uncued, missing BPM/key, duplicates)
 * - Camelot <-> Musical Key parsing & mapping
 * - Rekordbox XML, Dexicon JSON, M3U8, and CSV import/export
 */

import {
  BeatMarker,
  DEFAULT_COLOURS,
  EngineLibrary,
  LoopSlot,
  PlaylistRow,
  QuickCueSlot,
  TrackRow,
  buildBeatData,
  decodeBeatData,
  decodeLoops,
  decodeQuickCues,
  encodeBeatData,
  encodeLoops,
  encodeQuickCues,
} from './engineLib';
import { KEY_NAMES, existingCueCount, keyName } from './planRunner';
import { APP_VERSION } from './settingsStore';
import {
  MAX_MEMORY_CUES,
  MemoryCueItem,
  batchUpdateMemoryCues,
  hexToRgbTuple,
  loadMemoryCuesMap,
  makeMemoryCueId,
  promoteMemoryCuesToHotSlots,
} from './memoryCuesStore';

export type EditableTagField =
  | 'title'
  | 'artist'
  | 'album'
  | 'genre'
  | 'label'
  | 'comment'
  | 'composer'
  | 'remixer';

export type DexiconRecipeId =
  | 'clean_whitespace'
  | 'title_case'
  | 'fix_all_caps'
  | 'parse_filename'
  | 'extract_remixer'
  | 'swap_artist_title'
  | 'strip_promo_junk'
  | 'strip_bitrate_clutter'
  | 'normalize_genres'
  | 'extract_year'
  | 'stamp_key_bpm_comment';

export interface DexiconRecipeInfo {
  id: DexiconRecipeId;
  label: string;
  description: string;
}

export const DEXICON_RECIPES: DexiconRecipeInfo[] = [
  {
    id: 'clean_whitespace',
    label: 'Clean whitespace & underscores',
    description: 'Replace underscores with spaces, collapse repeated spaces, trim text.',
  },
  {
    id: 'title_case',
    label: 'Format Title Case',
    description: 'Normalize Title, Artist, Album, and Genre capitalization while keeping DJ terms like VIP, UK, EP, DJ, BPM uppercase.',
  },
  {
    id: 'fix_all_caps',
    label: 'Fix ALL CAPS / lowercase tags',
    description: 'Targets tracks stuck in ALL CAPS or all lowercase and converts them to clean DJ Title Case without altering properly cased tracks.',
  },
  {
    id: 'parse_filename',
    label: 'Extract Artist & Title from filename',
    description: 'Split "01 - Artist - Title [128 BPM].mp3" into clean Artist & Title tags.',
  },
  {
    id: 'extract_remixer',
    label: 'Extract Remixer into Remixer tag',
    description: 'Parses "(XYZ Remix)", "[ABC Bootleg]", or "(Foo VIP Edit)" from Title into the dedicated Remixer field.',
  },
  {
    id: 'swap_artist_title',
    label: 'Swap Artist & Title',
    description: 'Exchange Artist and Title fields for selected tracks.',
  },
  {
    id: 'strip_promo_junk',
    label: 'Strip URLs & promo watermarks',
    description: 'Remove www.* links, Promo Only, [Clean]/[Dirty] clutter, and rip tags from Title & Comment.',
  },
  {
    id: 'strip_bitrate_clutter',
    label: 'Strip [320kbps] / [FLAC] / BPM junk',
    description: 'Removes [320kbps], (320), [FLAC], [WAV], (HQ), [128 BPM], and download-site clutter from Title, Artist, Album & Comment.',
  },
  {
    id: 'normalize_genres',
    label: 'Standardize DJ genres',
    description: 'Normalize common genre variations (e.g., dnb -> Drum & Bass, techhouse -> Tech House, hiphop -> Hip-Hop).',
  },
  {
    id: 'extract_year',
    label: 'Fill missing Year from Album / Title',
    description: 'Detects 4-digit release years like (2024) or [1998] in Album, Title, or Comment when Year is empty.',
  },
  {
    id: 'stamp_key_bpm_comment',
    label: 'Stamp Camelot Key & BPM into Comment',
    description: 'Mixed In Key style: prepends [8A · 128 BPM] into Comment (without duplicating) so CDJs and Engine OS show key & tempo in every browser column.',
  },
];

export interface TagPatchPreview {
  trackId: number;
  title: string;
  changes: {
    field: EditableTagField | 'year';
    before: string;
    after: string;
  }[];
  patch: Partial<TrackRow>;
}

const UPPER_TOKENS = new Set(['DJ', 'VIP', 'EP', 'LP', 'UK', 'US', 'NYC', 'LA', 'BPM', 'RMX', 'ID', 'MC', 'TV']);
const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'nor', 'of', 'on', 'or', 'the', 'to', 'vs', 'feat', 'ft']);

function toSmartTitleCase(input: string): string {
  const s = (input || '').trim();
  if (!s) return '';
  const words = s.split(/\s+/);
  return words
    .map((word, idx) => {
      const stripped = word.replace(/^[\(\["']+|[\)\]"',.!?]+$/g, '');
      const upper = stripped.toUpperCase();
      if (UPPER_TOKENS.has(upper)) {
        return word.replace(stripped, upper);
      }
      const lower = word.toLowerCase();
      if (idx > 0 && idx < words.length - 1 && SMALL_WORDS.has(lower)) {
        return lower;
      }
      return lower.replace(/^([(\["']*)([a-z\u00C0-\u024F])/, (_, pfx: string, ch: string) => {
        return pfx + ch.toUpperCase();
      });
    })
    .join(' ');
}

function cleanSpacesAndUnderscores(input: string): string {
  return (input || '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripPromoText(input: string): string {
  return (input || '')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '')
    .replace(/\[(clean|dirty|explicit|intro|short edit|quick hit|extended|promo|rip)\]/gi, '')
    .replace(/\((promo only|club killaz|dms|zipdj|bmp|my12inch|320kbps)\)/gi, '')
    .replace(/\s*-\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const GENRE_MAP: Record<string, string> = {
  dnb: 'Drum & Bass',
  'drum and bass': 'Drum & Bass',
  'drum & bass': 'Drum & Bass',
  'drum n bass': 'Drum & Bass',
  techhouse: 'Tech House',
  'tech house': 'Tech House',
  deephouse: 'Deep House',
  'deep house': 'Deep House',
  hiphop: 'Hip-Hop',
  'hip hop': 'Hip-Hop',
  'hip-hop': 'Hip-Hop',
  rnb: 'R&B',
  'r&b': 'R&B',
  edm: 'EDM',
  ukg: 'UK Garage',
  'uk garage': 'UK Garage',
  afrobeats: 'Afrobeats',
  reggaeton: 'Reggaeton',
  techno: 'Techno',
  house: 'House',
  trance: 'Trance',
  dubstep: 'Dubstep',
  amapiano: 'Amapiano',
  disco: 'Disco',
  funk: 'Funk',
  soul: 'Soul',
  pop: 'Pop',
};

function normalizeGenre(raw: string): string {
  const s = cleanSpacesAndUnderscores(raw);
  if (!s) return '';
  const hit = GENRE_MAP[s.toLowerCase()];
  return hit || toSmartTitleCase(s);
}

function parseFilenameToArtistTitle(track: TrackRow): { artist: string; title: string } | null {
  const rawName = (track.filename || track.path.split(/[\\/]/).pop() || '').trim();
  if (!rawName) return null;
  let base = rawName.replace(/\.[a-z0-9]{2,5}$/i, '');
  base = cleanSpacesAndUnderscores(base);
  // Strip leading track numbers like "01 - ", "04. ", "12 "
  base = base.replace(/^\d{1,3}\s*[-._)]\s*/, '');
  // Strip trailing bitrate/bpm tags like "[128]" or "(128 BPM)"
  base = base.replace(/\s*[\[(]\s*\d{2,3}(?:\.\d+)?\s*(?:bpm|kbps)?\s*[\])]\s*$/i, '').trim();

  const sepIdx = base.indexOf(' - ');
  if (sepIdx > 0) {
    const artist = base.slice(0, sepIdx).trim();
    const title = base.slice(sepIdx + 3).trim();
    if (artist && title) return { artist, title };
  }
  const dashIdx = base.indexOf(' — ');
  if (dashIdx > 0) {
    const artist = base.slice(0, dashIdx).trim();
    const title = base.slice(dashIdx + 3).trim();
    if (artist && title) return { artist, title };
  }
  return { artist: track.artist || '', title: base };
}

function stripBitrateClutter(input: string): string {
  return (input || '')
    .replace(/[\[(]\s*(?:320\s*kbps|256\s*kbps|192\s*kbps|128\s*kbps|320|flac|wav|aiff|mp3|hq|mastered|unmastered|free download|free dl|beatport|traxsource|junodownload|\d{2,3}(?:\.\d+)?\s*bpm)\s*[\])]/gi, '')
    .replace(/\b(?:320kbps|free\s*download|beatport\.com|zippyshare|mp3juices)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isAllCapsOrAllLower(s: string): boolean {
  const letters = (s || '').replace(/[^A-Za-z\u00C0-\u024F]/g, '');
  if (letters.length < 3) return false;
  return letters === letters.toUpperCase() || letters === letters.toLowerCase();
}

function extractRemixerFromTitle(title: string): string | null {
  const m = (title || '').match(
    /[\[(]\s*([^\]()]{2,48}?)\s+(?:remix|rmx|bootleg|rework|refix|vip\s*edit|club\s*mix|dub\s*mix|edit)\s*[\])]/i
  );
  if (!m) return null;
  const cand = m[1].trim();
  if (!cand || /^(original|extended|radio|club|short|clean|dirty|intro|outro|instrumental|acapella|vip)$/i.test(cand)) {
    return null;
  }
  return cand;
}

function extractReleaseYear(track: TrackRow): number | null {
  if (track.year && track.year >= 1950 && track.year <= 2099) return null;
  const hay = `${track.album || ''} ${track.title || ''} ${track.comment || ''}`;
  const m = hay.match(/(?:[\[(]|\b)((?:19[5-9]\d|20[0-3]\d))(?:[\])]|\b)/);
  if (!m) return null;
  const yr = parseInt(m[1], 10);
  return yr >= 1950 && yr <= 2035 ? yr : null;
}

function applySingleRecipeToTrack(
  t: TrackRow,
  recipe: DexiconRecipeId
): Partial<TrackRow> {
  const patch: Partial<TrackRow> = {};
  const setIfDiff = <K extends EditableTagField>(field: K, nextVal: string) => {
    const before = String(t[field] ?? '');
    if (nextVal !== before) {
      patch[field] = nextVal;
    }
  };

  if (recipe === 'clean_whitespace') {
    for (const f of ['title', 'artist', 'album', 'genre', 'label', 'comment', 'remixer', 'composer'] as EditableTagField[]) {
      setIfDiff(f, cleanSpacesAndUnderscores(String(t[f] ?? '')));
    }
  } else if (recipe === 'title_case') {
    for (const f of ['title', 'artist', 'album', 'genre'] as EditableTagField[]) {
      setIfDiff(f, toSmartTitleCase(String(t[f] ?? '')));
    }
  } else if (recipe === 'fix_all_caps') {
    for (const f of ['title', 'artist', 'album', 'genre'] as EditableTagField[]) {
      const val = String(t[f] ?? '');
      if (isAllCapsOrAllLower(val)) {
        setIfDiff(f, toSmartTitleCase(val));
      }
    }
  } else if (recipe === 'parse_filename') {
    const parsed = parseFilenameToArtistTitle(t);
    if (parsed) {
      if (parsed.artist) setIfDiff('artist', parsed.artist);
      if (parsed.title) setIfDiff('title', parsed.title);
    }
  } else if (recipe === 'extract_remixer') {
    if (!t.remixer?.trim()) {
      const remixer = extractRemixerFromTitle(t.title || '');
      if (remixer) setIfDiff('remixer', remixer);
    }
  } else if (recipe === 'swap_artist_title') {
    setIfDiff('title', t.artist || '');
    setIfDiff('artist', t.title || '');
  } else if (recipe === 'strip_promo_junk') {
    setIfDiff('title', stripPromoText(t.title || ''));
    setIfDiff('comment', stripPromoText(t.comment || ''));
  } else if (recipe === 'strip_bitrate_clutter') {
    for (const f of ['title', 'artist', 'album', 'comment'] as EditableTagField[]) {
      setIfDiff(f, stripBitrateClutter(String(t[f] ?? '')));
    }
  } else if (recipe === 'normalize_genres') {
    setIfDiff('genre', normalizeGenre(t.genre || ''));
  } else if (recipe === 'extract_year') {
    const yr = extractReleaseYear(t);
    if (yr !== null) {
      patch.year = yr;
    }
  } else if (recipe === 'stamp_key_bpm_comment') {
    const k = keyName(t.key);
    const bpm = t.bpmAnalyzed > 30 && t.bpmAnalyzed < 280 ? Math.round(t.bpmAnalyzed) : 0;
    const parts: string[] = [];
    if (k) parts.push(k);
    if (bpm > 0) parts.push(`${bpm} BPM`);
    if (parts.length > 0) {
      const badge = `[${parts.join(' · ')}]`;
      const existing = String(t.comment ?? '').trim();
      const cleaned = existing
        .replace(/^\[[0-9]{1,2}[AB](?:\s*[·/-]\s*\d+\s*BPM)?\]\s*/i, '')
        .replace(/^\[\d+\s*BPM\]\s*/i, '')
        .trim();
      const nextComment = cleaned ? `${badge} ${cleaned}` : badge;
      setIfDiff('comment', nextComment);
    }
  }

  return patch;
}

export function previewDexiconRecipe(
  tracks: TrackRow[],
  recipe: DexiconRecipeId
): TagPatchPreview[] {
  return previewSmartCleanupBundle(tracks, [recipe]);
}

export function previewSmartCleanupBundle(
  tracks: TrackRow[],
  recipes: DexiconRecipeId[]
): TagPatchPreview[] {
  if (!recipes.length) return [];
  const previews: TagPatchPreview[] = [];

  for (const orig of tracks) {
    let working: TrackRow = { ...orig };
    for (const recipe of recipes) {
      const stepPatch = applySingleRecipeToTrack(working, recipe);
      if (Object.keys(stepPatch).length > 0) {
        working = { ...working, ...stepPatch };
      }
    }

    const patch: Partial<TrackRow> = {};
    const changes: TagPatchPreview['changes'] = [];
    for (const f of ['title', 'artist', 'album', 'genre', 'label', 'comment', 'remixer', 'composer'] as EditableTagField[]) {
      const before = String(orig[f] ?? '');
      const after = String(working[f] ?? '');
      if (after !== before) {
        patch[f] = after;
        changes.push({ field: f, before, after });
      }
    }
    if ((working.year ?? null) !== (orig.year ?? null)) {
      patch.year = working.year ?? null;
      changes.push({
        field: 'year',
        before: orig.year ? String(orig.year) : '',
        after: working.year ? String(working.year) : '',
      });
    }

    if (changes.length > 0) {
      previews.push({
        trackId: orig.id,
        title: orig.title || orig.filename || `Track #${orig.id}`,
        changes,
        patch,
      });
    }
  }

  return previews;
}

export function previewFindAndReplace(
  tracks: TrackRow[],
  fields: EditableTagField[],
  findText: string,
  replaceText: string,
  options?: { caseSensitive?: boolean; useRegex?: boolean }
): { previews: TagPatchPreview[]; regexError?: string } {
  if (!findText || !fields.length) return { previews: [] };

  let regex: RegExp;
  try {
    const flags = options?.caseSensitive ? 'g' : 'gi';
    if (options?.useRegex) {
      regex = new RegExp(findText, flags);
    } else {
      const escaped = findText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      regex = new RegExp(escaped, flags);
    }
  } catch (e) {
    return {
      previews: [],
      regexError: e instanceof Error ? e.message : 'Invalid regular expression',
    };
  }

  const previews: TagPatchPreview[] = [];
  for (const t of tracks) {
    const patch: Partial<TrackRow> = {};
    const changes: TagPatchPreview['changes'] = [];

    for (const f of fields) {
      const before = String(t[f] ?? '');
      if (!before) continue;
      regex.lastIndex = 0;
      if (!regex.test(before)) continue;
      regex.lastIndex = 0;
      const after = before.replace(regex, replaceText);
      if (after !== before) {
        patch[f] = after;
        changes.push({ field: f, before, after });
      }
    }

    if (changes.length > 0) {
      previews.push({
        trackId: t.id,
        title: t.title || t.filename || `Track #${t.id}`,
        changes,
        patch,
      });
    }
  }

  return { previews };
}

// ---------------------------------------------------------------- Camelot / Musical Key helper

const MUSICAL_TO_CAMELOT: Record<string, string> = {
  'abm': '1A', 'g#m': '1A', 'b': '1B', 'bmaj': '1B',
  'ebm': '2A', 'd#m': '2A', 'f#': '2B', 'gb': '2B', 'f#maj': '2B', 'gbmaj': '2B',
  'bbm': '3A', 'a#m': '3A', 'db': '3B', 'c#': '3B', 'dbmaj': '3B', 'c#maj': '3B',
  'fm': '4A', 'ab': '4B', 'abmaj': '4B', 'g#': '4B',
  'cm': '5A', 'eb': '5B', 'ebmaj': '5B', 'd#': '5B',
  'gm': '6A', 'bb': '6B', 'bbmaj': '6B', 'a#': '6B',
  'dm': '7A', 'f': '7B', 'fmaj': '7B',
  'am': '8A', 'c': '8B', 'cmaj': '8B',
  'em': '9A', 'g': '9B', 'gmaj': '9B',
  'bm': '10A', 'd': '10B', 'dmaj': '10B',
  'f#m': '11A', 'gbm': '11A', 'a': '11B', 'amaj': '11B',
  'c#m': '12A', 'dbm': '12A', 'e': '12B', 'emaj': '12B',
};

export function parseKeyToEngineIndex(input: string): number | null {
  const s = (input || '').trim();
  if (!s) return null;

  // Camelot 1A..12B (0-padded OK like 08A)
  const camMatch = s.toUpperCase().match(/^0?([1-9]|1[0-2])\s*([AB])$/);
  if (camMatch) {
    const idx = KEY_NAMES.indexOf(`${camMatch[1]}${camMatch[2]}`);
    return idx >= 0 ? idx : null;
  }

  // Open Key notation 1m..12d (Traktor compatible: 1d=8B Cmaj, etc.)
  const compact = s.toLowerCase().replace(/\s+/g, '').replace(/minor$/, 'm').replace(/major$/, '');
  const camelotFromMusical = MUSICAL_TO_CAMELOT[compact];
  if (camelotFromMusical) {
    const idx = KEY_NAMES.indexOf(camelotFromMusical);
    return idx >= 0 ? idx : null;
  }

  const num = Number(s);
  if (Number.isInteger(num) && num >= 0 && num < KEY_NAMES.length) {
    return num;
  }
  return null;
}

export type AuditBucket =
  | 'all'
  | 'playlist'
  | 'missing_tags'
  | 'uncued'
  | 'missing_bpm'
  | 'missing_key'
  | 'duplicates'
  | 'unrated';

export function filterByAuditBucket(
  lib: EngineLibrary,
  tracks: TrackRow[],
  bucket: AuditBucket,
  duplicateIds?: Set<number>
): TrackRow[] {
  if (bucket === 'all' || bucket === 'playlist') return tracks;
  if (bucket === 'missing_tags') {
    return tracks.filter(
      (t) => !t.title?.trim() || !t.artist?.trim() || !t.genre?.trim()
    );
  }
  if (bucket === 'uncued') {
    return tracks.filter((t) => existingCueCount(lib.performanceData(t.id)) === 0);
  }
  if (bucket === 'missing_bpm') {
    return tracks.filter((t) => !t.bpmAnalyzed || t.bpmAnalyzed <= 0);
  }
  if (bucket === 'missing_key') {
    return tracks.filter((t) => t.key === null || t.key === undefined);
  }
  if (bucket === 'unrated') {
    return tracks.filter((t) => !t.rating || t.rating <= 0);
  }
  if (bucket === 'duplicates') {
    if (!duplicateIds) return [];
    return tracks.filter((t) => duplicateIds.has(t.id));
  }
  return tracks;
}

// ---------------------------------------------------------------- Rekordbox XML / Dexicon JSON / M3U8 / CSV Export & Import

function escapeXml(str: string): string {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function filePathToFileUri(rawPath: string): string {
  const clean = (rawPath || '').replace(/\\/g, '/');
  if (!clean) return 'file://localhost/';
  if (/^file:\/\//i.test(clean)) return clean;
  const normalized = clean.startsWith('/') ? clean : `/${clean}`;
  return `file://localhost${encodeURI(normalized)}`;
}

function fileUriToPath(uri: string): string {
  let out = uri || '';
  out = out.replace(/^file:\/\/localhost/i, '').replace(/^file:\/\//i, '');
  try {
    out = decodeURIComponent(out);
  } catch {
    // keep raw
  }
  // Windows drive letter "/C:/..." -> "C:/..."
  if (/^\/[A-Za-z]:\//.test(out)) {
    out = out.slice(1);
  }
  return out;
}

export interface RekordboxXmlExportOptions {
  /** Also write Memory Cues (Num="-1") mirrored from Hot Cues for Pioneer CDJ bar countdowns (default true). */
  mirrorHotCuesToMemoryCues?: boolean;
  /** Export Engine DJ Active-on-Load loops as Rekordbox Active Memory Loops (Type="4" Num="-1", default true). */
  exportActiveLoopsAsMemory?: boolean;
}

export function exportRekordboxXml(
  lib: EngineLibrary,
  tracks: TrackRow[],
  playlists: PlaylistRow[],
  opts: RekordboxXmlExportOptions = {}
): string {
  const mirrorHotToMemory = opts.mirrorHotCuesToMemoryCues !== false;
  const exportActiveMemoryLoops = opts.exportActiveLoopsAsMemory !== false;
  const memoryCuesByTrack = loadMemoryCuesMap(lib.dbPath);
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<DJ_PLAYLISTS Version="1.0.0">',
    `  <PRODUCT Name="Rollin Cue Generator (Dexicon Library)" Version="${APP_VERSION}" Company="RollinCueGen"/>`,
    `  <COLLECTION Entries="${tracks.length}">`,
  ];

  for (const t of tracks) {
    const pd = lib.performanceData(t.id);
    const beat = pd?.beatData ? decodeBeatData(pd.beatData) : null;
    const sr = beat?.sample_rate || t.sample_rate || 44100;
    const qc = pd?.quickCues ? decodeQuickCues(pd.quickCues) : null;
    const loops = pd?.loops ? decodeLoops(pd.loops, pd.activeOnLoadLoops ?? 0) : null;
    const tonality = keyName(t.key);
    const bpmStr = t.bpmAnalyzed ? (Math.round(t.bpmAnalyzed * 100) / 100).toFixed(2) : '0.00';

    const attrs = [
      `TrackID="${t.id}"`,
      `Name="${escapeXml(t.title || t.filename || `Track ${t.id}`)}"`,
      `Artist="${escapeXml(t.artist || '')}"`,
      `Composer="${escapeXml(t.composer || '')}"`,
      `Album="${escapeXml(t.album || '')}"`,
      `Grouping="${escapeXml(t.label || '')}"`,
      `Genre="${escapeXml(t.genre || '')}"`,
      `Kind="Audio File"`,
      `Size="${t.fileBytes || 0}"`,
      `TotalTime="${Math.max(0, Math.round(t.length || 0))}"`,
      `Year="${t.year || 0}"`,
      `AverageBpm="${bpmStr}"`,
      `BitRate="${t.bitrate || 320}"`,
      `SampleRate="${Math.round(sr)}"`,
      `Comments="${escapeXml(t.comment || '')}"`,
      `Remixer="${escapeXml(t.remixer || '')}"`,
      `Tonality="${escapeXml(tonality)}"`,
      `Rating="${Math.max(0, Math.min(255, Math.round((t.rating || 0) * 51)))}"`,
      `Location="${escapeXml(filePathToFileUri(t.path || t.filename || ''))}"`,
    ];

    lines.push(`    <TRACK ${attrs.join(' ')}>`);
    // Export full beatgrid anchors (supports multi-tempo Fluid Beatgrids as well as steady grids)
    if (beat && beat.grid && beat.grid.length >= 2) {
      let emittedTempo = false;
      for (let gi = 0; gi < beat.grid.length - 1; gi++) {
        const m0 = beat.grid[gi];
        const m1 = beat.grid[gi + 1];
        const dBeats = m1.beat - m0.beat;
        const dSec = (m1.pos - m0.pos) / sr;
        if (dBeats <= 0 || dSec <= 0) continue;
        const segBpm = (dBeats / dSec) * 60;
        if (!Number.isFinite(segBpm) || segBpm < 30 || segBpm > 300) continue;
        // Shift negative pre-roll anchor forward to first non-negative downbeat
        let anchorPos = m0.pos;
        let anchorBeat = m0.beat;
        const spb = (sr * 60) / segBpm;
        if (anchorPos < 0 && spb > 0) {
          const skipBeats = Math.ceil(-anchorPos / spb);
          anchorPos += skipBeats * spb;
          anchorBeat += skipBeats;
        }
        const battito = (((Math.round(anchorBeat) % 4) + 4) % 4) + 1;
        lines.push(
          `      <TEMPO Inizio="${Math.max(0, anchorPos / sr).toFixed(3)}" Bpm="${segBpm.toFixed(2)}" Metro="4/4" Battito="${battito}"/>`
        );
        emittedTempo = true;
      }
      if (!emittedTempo && Number(bpmStr) > 0) {
        lines.push(`      <TEMPO Inizio="0.000" Bpm="${bpmStr}" Metro="4/4" Battito="1"/>`);
      }
    } else if (Number(bpmStr) > 0) {
      lines.push(`      <TEMPO Inizio="0.000" Bpm="${bpmStr}" Metro="4/4" Battito="1"/>`);
    }

    // Export Hot Cues (Type="0", Num 0..7)
    const emittedMemoryPositions: number[] = [];
    const storedMem = memoryCuesByTrack[String(t.id)] || [];

    // Export stored Memory Cues (Num="-1") first so Pioneer CDJs get exact Memory Call & Bar Countdown markers
    for (const mc of storedMem) {
      if (!Number.isFinite(mc.posSec) || mc.posSec < 0) continue;
      const [r, g, b] = hexToRgbTuple(mc.colour);
      const startSec = Math.max(0, mc.posSec).toFixed(3);
      if (mc.endSec !== undefined && mc.endSec > mc.posSec) {
        const endSec = Math.max(0, mc.endSec).toFixed(3);
        lines.push(
          `      <POSITION_MARK Name="${escapeXml(mc.label || 'Memory Loop')}" Type="4" Start="${startSec}" End="${endSec}" Num="-1" Red="${r}" Green="${g}" Blue="${b}"/>`
        );
      } else {
        lines.push(
          `      <POSITION_MARK Name="${escapeXml(mc.label || 'Memory Cue')}" Type="0" Start="${startSec}" Num="-1" Red="${r}" Green="${g}" Blue="${b}"/>`
        );
      }
      emittedMemoryPositions.push(mc.posSec);
    }

    if (qc) {
      qc.cues.forEach((c, idx) => {
        if (c.pos < 0 || Number.isNaN(c.pos)) return;
        const posSecNum = Math.max(0, c.pos / sr);
        const sec = posSecNum.toFixed(3);
        const r = c.colour?.[1] ?? DEFAULT_COLOURS[idx][1];
        const g = c.colour?.[2] ?? DEFAULT_COLOURS[idx][2];
        const b = c.colour?.[3] ?? DEFAULT_COLOURS[idx][3];
        const label = c.label || `Cue ${idx + 1}`;
        lines.push(
          `      <POSITION_MARK Name="${escapeXml(label)}" Type="0" Start="${sec}" Num="${idx}" Red="${r}" Green="${g}" Blue="${b}"/>`
        );
        // Lexicon/DJCU-style mirror: also emit as Rekordbox Memory Cue (Num="-1") for CDJ phrase countdown
        if (
          mirrorHotToMemory &&
          emittedMemoryPositions.length < MAX_MEMORY_CUES &&
          !emittedMemoryPositions.some((p) => Math.abs(p - posSecNum) < 0.25)
        ) {
          lines.push(
            `      <POSITION_MARK Name="${escapeXml(label)}" Type="0" Start="${sec}" Num="-1" Red="${r}" Green="${g}" Blue="${b}"/>`
          );
          emittedMemoryPositions.push(posSecNum);
        }
      });
    }

    // Export Saved Loops (Type="4" with Start & End)
    if (loops) {
      loops.forEach((lp, idx) => {
        if (!lp.isStartSet || !lp.isEndSet || lp.startPos < 0 || lp.endPos <= lp.startPos) return;
        const startSec = Math.max(0, lp.startPos / sr).toFixed(3);
        const endSec = Math.max(0, lp.endPos / sr).toFixed(3);
        const r = lp.colour?.[1] ?? DEFAULT_COLOURS[idx % DEFAULT_COLOURS.length][1];
        const g = lp.colour?.[2] ?? DEFAULT_COLOURS[idx % DEFAULT_COLOURS.length][2];
        const b = lp.colour?.[3] ?? DEFAULT_COLOURS[idx % DEFAULT_COLOURS.length][3];
        const label = lp.label || `Loop ${idx + 1}`;
        lines.push(
          `      <POSITION_MARK Name="${escapeXml(label)}" Type="4" Start="${startSec}" End="${endSec}" Num="${idx}" Red="${r}" Green="${g}" Blue="${b}"/>`
        );
        if (
          exportActiveMemoryLoops &&
          lp.isActiveOnLoad &&
          !storedMem.some(
            (m) =>
              m.endSec !== undefined &&
              Math.abs(m.posSec - lp.startPos / sr) < 0.15 &&
              Math.abs(m.endSec - lp.endPos / sr) < 0.15
          )
        ) {
          lines.push(
            `      <POSITION_MARK Name="${escapeXml(label)}" Type="4" Start="${startSec}" End="${endSec}" Num="-1" Red="${r}" Green="${g}" Blue="${b}"/>`
          );
        }
      });
    }
    lines.push('    </TRACK>');
  }

  lines.push('  </COLLECTION>');
  lines.push('  <PLAYLISTS>');
  lines.push('    <NODE Type="0" Name="ROOT" Count="' + playlists.filter((p) => p.parent === null).length + '">');

  const kidsByParent = new Map<number | null, PlaylistRow[]>();
  for (const p of playlists) {
    const arr = kidsByParent.get(p.parent) || [];
    arr.push(p);
    kidsByParent.set(p.parent, arr);
  }

  const writePlNode = (p: PlaylistRow, indent: string) => {
    const children = kidsByParent.get(p.id) || [];
    const trackIds = lib.playlistTracks(p.id);
    if (children.length > 0 && trackIds.length === 0) {
      lines.push(`${indent}<NODE Name="${escapeXml(p.title)}" Type="0" Count="${children.length}">`);
      for (const ch of children) writePlNode(ch, indent + '  ');
      lines.push(`${indent}</NODE>`);
    } else {
      lines.push(
        `${indent}<NODE Name="${escapeXml(p.title)}" Type="1" KeyType="0" Entries="${trackIds.length}">`
      );
      for (const tid of trackIds) {
        lines.push(`${indent}  <TRACK Key="${tid}"/>`);
      }
      lines.push(`${indent}</NODE>`);
    }
  };

  for (const rootPl of kidsByParent.get(null) || []) {
    writePlNode(rootPl, '      ');
  }

  lines.push('    </NODE>');
  lines.push('  </PLAYLISTS>');
  lines.push('</DJ_PLAYLISTS>');
  return lines.join('\n');
}

export interface RekordboxXmlImportPlan {
  totalXmlTracks: number;
  matchedTracks: number;
  unmatchedTracks: number;
  metadataTracks: number;
  cueTracks: number;
  memoryCueTracks: number;
  memoryCuesTotal: number;
  loopTracks: number;
  beatgridTracks: number;
  playlistCount: number;
}

export interface RekordboxXmlImportOptions {
  /** Also fill empty Engine DJ Hot Cue pads (1–8) from imported Rekordbox Memory Cues (Num="-1", default true). */
  fillHotCuesFromMemoryCues?: boolean;
}

interface ParsedXmlTrack {
  xmlId: string;
  name: string;
  artist: string;
  album: string;
  genre: string;
  label: string;
  comments: string;
  composer: string;
  remixer: string;
  yearStr: string;
  bpmStr: string;
  tonality: string;
  ratingStr: string;
  location: string;
  tempos: { inizio: number; bpm: number; battito: number }[];
  marks: {
    name: string;
    type: number;
    start: number;
    end: number;
    num: number;
    r: number;
    g: number;
    b: number;
  }[];
}

interface ParsedXmlPlaylistNode {
  name: string;
  type: '0' | '1';
  trackKeys: string[];
  children: ParsedXmlPlaylistNode[];
}

function parseRekordboxXmlDom(xmlText: string): {
  tracks: ParsedXmlTrack[];
  playlists: ParsedXmlPlaylistNode[];
} {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    throw new Error('Invalid Rekordbox XML file (XML parse error).');
  }

  const tracks: ParsedXmlTrack[] = [];
  const colTrackNodes = doc.querySelectorAll('COLLECTION > TRACK');
  colTrackNodes.forEach((el) => {
    const tempos: ParsedXmlTrack['tempos'] = [];
    el.querySelectorAll('TEMPO').forEach((tEl) => {
      const inizio = parseFloat(tEl.getAttribute('Inizio') || '0');
      const bpm = parseFloat(tEl.getAttribute('Bpm') || '0');
      const battito = parseInt(tEl.getAttribute('Battito') || '1', 10);
      if (Number.isFinite(inizio) && Number.isFinite(bpm) && bpm > 20 && bpm < 300) {
        tempos.push({
          inizio: Math.max(0, inizio),
          bpm,
          battito: Number.isFinite(battito) ? battito : 1,
        });
      }
    });

    const marks: ParsedXmlTrack['marks'] = [];
    el.querySelectorAll('POSITION_MARK').forEach((pEl) => {
      const type = parseInt(pEl.getAttribute('Type') || '0', 10);
      const start = parseFloat(pEl.getAttribute('Start') || '-1');
      const end = parseFloat(pEl.getAttribute('End') || '-1');
      const num = parseInt(pEl.getAttribute('Num') || '-1', 10);
      const r = parseInt(pEl.getAttribute('Red') || 'NaN', 10);
      const g = parseInt(pEl.getAttribute('Green') || 'NaN', 10);
      const b = parseInt(pEl.getAttribute('Blue') || 'NaN', 10);
      marks.push({
        name: pEl.getAttribute('Name') || '',
        type: Number.isFinite(type) ? type : 0,
        start,
        end,
        num,
        r,
        g,
        b,
      });
    });

    tracks.push({
      xmlId: el.getAttribute('TrackID') || '',
      name: el.getAttribute('Name') || '',
      artist: el.getAttribute('Artist') || '',
      album: el.getAttribute('Album') || '',
      genre: el.getAttribute('Genre') || '',
      label: el.getAttribute('Grouping') || '',
      comments: el.getAttribute('Comments') || '',
      composer: el.getAttribute('Composer') || '',
      remixer: el.getAttribute('Remixer') || '',
      yearStr: el.getAttribute('Year') || '',
      bpmStr: el.getAttribute('AverageBpm') || '',
      tonality: el.getAttribute('Tonality') || '',
      ratingStr: el.getAttribute('Rating') || '',
      location: el.getAttribute('Location') || '',
      tempos,
      marks,
    });
  });

  const parseNode = (el: Element): ParsedXmlPlaylistNode => {
    const type = el.getAttribute('Type') === '0' ? '0' : '1';
    const name = el.getAttribute('Name') || 'Imported Playlist';
    const trackKeys: string[] = [];
    const children: ParsedXmlPlaylistNode[] = [];
    for (const child of Array.from(el.children)) {
      if (child.tagName.toUpperCase() === 'TRACK') {
        const key = child.getAttribute('Key');
        if (key) trackKeys.push(key);
      } else if (child.tagName.toUpperCase() === 'NODE') {
        children.push(parseNode(child));
      }
    }
    return { name, type, trackKeys, children };
  };

  const playlists: ParsedXmlPlaylistNode[] = [];
  const rootNode = doc.querySelector('PLAYLISTS > NODE');
  if (rootNode) {
    if (rootNode.getAttribute('Name') === 'ROOT') {
      for (const ch of Array.from(rootNode.children)) {
        if (ch.tagName.toUpperCase() === 'NODE') {
          playlists.push(parseNode(ch));
        }
      }
    } else {
      playlists.push(parseNode(rootNode));
    }
  }

  return { tracks, playlists };
}

function buildBeatDataFromXmlTempos(
  tempos: ParsedXmlTrack['tempos'],
  sr: number,
  durationSec: number
): Uint8Array | null {
  if (!tempos.length) return null;
  const sorted = tempos.slice().sort((a, b) => a.inizio - b.inizio);
  const lengthSamples = Math.max(0, Math.round(durationSec * sr));
  if (sorted.length === 1) {
    const t0 = sorted[0];
    const spb = (sr * 60) / t0.bpm;
    const beatShift = ((t0.battito - 1) % 4 + 4) % 4;
    const originSamples = t0.inizio * sr - beatShift * spb;
    return buildBeatData(sr, lengthSamples || Math.round(180 * sr), t0.bpm, originSamples);
  }

  // Multi-anchor Fluid Beatgrid
  const markers: BeatMarker[] = [];
  let beatCursor = 0;
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const posSamples = cur.inizio * sr;
    if (i === 0) {
      const spb0 = (sr * 60) / cur.bpm;
      const beatShift = ((cur.battito - 1) % 4 + 4) % 4;
      markers.push({ pos: posSamples - (beatShift + 4) * spb0, beat: -4 });
      beatCursor = beatShift;
      if (beatShift === 0) {
        markers.push({ pos: posSamples, beat: 0 });
      }
    } else {
      const prev = sorted[i - 1];
      const spbPrev = (sr * 60) / prev.bpm;
      const dBeats = Math.max(1, Math.round(((cur.inizio - prev.inizio) * sr) / spbPrev));
      beatCursor += dBeats;
      markers.push({ pos: posSamples, beat: beatCursor });
    }
  }
  const last = sorted[sorted.length - 1];
  const spbLast = (sr * 60) / last.bpm;
  const endSamples = Math.max(lengthSamples, last.inizio * sr + 8 * spbLast);
  const remBeats = Math.max(4, Math.ceil((endSamples - last.inizio * sr) / spbLast));
  markers.push({ pos: last.inizio * sr + remBeats * spbLast, beat: beatCursor + remBeats });

  return encodeBeatData({
    sample_rate: sr,
    length: lengthSamples > 0 ? lengthSamples : endSamples,
    grid: markers,
  });
}

function buildTrackMatchers(existingTracks: TrackRow[]) {
  const byTitleArtist = new Map<string, TrackRow>();
  const byFilename = new Map<string, TrackRow>();
  const byId = new Map<number, TrackRow>();
  for (const t of existingTracks) {
    byId.set(t.id, t);
    const ta = `${(t.artist || '').toLowerCase().trim()}::${(t.title || '').toLowerCase().trim()}`;
    if (t.title) byTitleArtist.set(ta, t);
    const fn = (t.filename || t.path.split(/[\\/]/).pop() || '').toLowerCase().trim();
    if (fn) byFilename.set(fn, t);
  }
  return { byTitleArtist, byFilename, byId };
}

export function previewRekordboxXmlImport(
  lib: EngineLibrary,
  xmlText: string
): RekordboxXmlImportPlan {
  const { tracks, playlists } = parseRekordboxXmlDom(xmlText);
  const { byTitleArtist, byFilename, byId } = buildTrackMatchers(lib.tracks());

  let matchedTracks = 0;
  let metadataTracks = 0;
  let cueTracks = 0;
  let memoryCueTracks = 0;
  let memoryCuesTotal = 0;
  let loopTracks = 0;
  let beatgridTracks = 0;

  for (const row of tracks) {
    const loc = fileUriToPath(row.location);
    const fn = loc.split(/[\\/]/).pop()?.toLowerCase().trim() || '';
    const taKey = `${row.artist.toLowerCase().trim()}::${row.name.toLowerCase().trim()}`;
    const matched =
      (fn ? byFilename.get(fn) : undefined) ||
      (row.name ? byTitleArtist.get(taKey) : undefined) ||
      (row.xmlId && /^\d+$/.test(row.xmlId) ? byId.get(Number(row.xmlId)) : undefined);
    if (!matched) continue;
    matchedTracks++;
    if (row.name || row.artist || row.genre || row.bpmStr || row.tonality || row.ratingStr) {
      metadataTracks++;
    }
    if (row.marks.some((mk) => mk.type !== 4 && mk.num >= 0 && mk.num <= 7 && mk.start >= 0)) {
      cueTracks++;
    }
    const memCount = row.marks.filter((mk) => mk.num === -1 && mk.start >= 0).length;
    if (memCount > 0) {
      memoryCueTracks++;
      memoryCuesTotal += memCount;
    }
    if (row.marks.some((mk) => mk.type === 4 && mk.start >= 0 && mk.end > mk.start)) {
      loopTracks++;
    }
    if (row.tempos.length > 0 && !matched.isBeatGridLocked) {
      beatgridTracks++;
    }
  }

  const countLeafPlaylists = (nodes: ParsedXmlPlaylistNode[]): number =>
    nodes.reduce((sum, n) => sum + (n.type === '1' ? 1 : 0) + countLeafPlaylists(n.children), 0);

  return {
    totalXmlTracks: tracks.length,
    matchedTracks,
    unmatchedTracks: Math.max(0, tracks.length - matchedTracks),
    metadataTracks,
    cueTracks,
    memoryCueTracks,
    memoryCuesTotal,
    loopTracks,
    beatgridTracks,
    playlistCount: countLeafPlaylists(playlists),
  };
}

export function importRekordboxXmlIntoLibrary(
  lib: EngineLibrary,
  xmlText: string,
  opts: RekordboxXmlImportOptions = {}
): {
  matchedTracks: number;
  updatedMetadata: number;
  updatedCues: number;
  updatedMemoryCueTracks: number;
  updatedLoops: number;
  updatedBeatgrids: number;
  createdPlaylists: number;
  backup: string | null;
} {
  const fillHotFromMemory = opts.fillHotCuesFromMemoryCues !== false;
  const { tracks, playlists } = parseRekordboxXmlDom(xmlText);
  const { byTitleArtist, byFilename, byId } = buildTrackMatchers(lib.tracks());

  const metaUpdates = new Map<number, Partial<TrackRow>>();
  const cueUpdates = new Map<number, Uint8Array>();
  const memoryUpdates = new Map<number, MemoryCueItem[]>();
  const loopUpdates = new Map<number, { loops: Uint8Array; activeOnLoadMask: number }>();
  const beatUpdates = new Map<number, { beatData: Uint8Array; bpm?: number }>();
  const xmlTrackIdToEngineId = new Map<string, number>();

  for (const row of tracks) {
    const loc = fileUriToPath(row.location);
    const fn = loc.split(/[\\/]/).pop()?.toLowerCase().trim() || '';
    const taKey = `${row.artist.toLowerCase().trim()}::${row.name.toLowerCase().trim()}`;

    const matched =
      (fn ? byFilename.get(fn) : undefined) ||
      (row.name ? byTitleArtist.get(taKey) : undefined) ||
      (row.xmlId && /^\d+$/.test(row.xmlId) ? byId.get(Number(row.xmlId)) : undefined);

    if (!matched) continue;
    if (row.xmlId) xmlTrackIdToEngineId.set(row.xmlId, matched.id);

    const patch: Partial<TrackRow> = {};
    if (row.name) patch.title = row.name;
    if (row.artist) patch.artist = row.artist;
    if (row.album) patch.album = row.album;
    if (row.genre) patch.genre = row.genre;
    if (row.label) patch.label = row.label;
    if (row.comments) patch.comment = row.comments;
    if (row.composer) patch.composer = row.composer;
    if (row.remixer) patch.remixer = row.remixer;
    const yr = parseInt(row.yearStr, 10);
    if (Number.isFinite(yr) && yr > 1900 && yr < 2100) patch.year = yr;
    const bpmNum = parseFloat(row.bpmStr);
    if (Number.isFinite(bpmNum) && bpmNum > 20 && bpmNum < 300) patch.bpmAnalyzed = bpmNum;
    const keyIdx = parseKeyToEngineIndex(row.tonality);
    if (keyIdx !== null) patch.key = keyIdx;
    const rawRating = parseInt(row.ratingStr, 10);
    if (Number.isFinite(rawRating) && rawRating > 0) {
      patch.rating = Math.min(5, Math.max(0, Math.round(rawRating / 51)));
    }
    if (Object.keys(patch).length > 0) {
      metaUpdates.set(matched.id, patch);
    }

    const pd = lib.performanceData(matched.id);
    const existingBeat = pd?.beatData ? decodeBeatData(pd.beatData) : null;
    const sr = existingBeat?.sample_rate || matched.sample_rate || 44100;

    // Import Beatgrid (<TEMPO>) if present & track beatgrid is not locked
    if (row.tempos.length > 0 && !matched.isBeatGridLocked) {
      const durSec = matched.length > 1e5 ? matched.length / 1e7 : matched.length || 0;
      const beatBlob = buildBeatDataFromXmlTempos(row.tempos, sr, durSec);
      if (beatBlob) {
        beatUpdates.set(matched.id, {
          beatData: beatBlob,
          bpm: Number.isFinite(bpmNum) && bpmNum > 20 ? bpmNum : row.tempos[0].bpm,
        });
      }
    }

    // Extract Hot Cues (Type != 4, Num 0..7), Rekordbox Memory Cues (Num == -1), AND Saved/Active Loops (Type == 4)
    const cueSlots: QuickCueSlot[] = Array.from({ length: 8 }, (_, idx) => ({
      label: '',
      pos: -1,
      colour: new Uint8Array(DEFAULT_COLOURS[idx]),
    }));
    const loopSlots: LoopSlot[] = Array.from({ length: 8 }, (_, idx) => ({
      label: '',
      startPos: -1,
      endPos: -1,
      isStartSet: false,
      isEndSet: false,
      isActiveOnLoad: false,
      colour: new Uint8Array(DEFAULT_COLOURS[idx]),
    }));
    const importedMemCues: MemoryCueItem[] = [];
    let hasAnyCue = false;
    let hasAnyLoop = false;
    let nextFreeLoopSlot = 0;

    for (const mk of row.marks) {
      const hasRgb = Number.isFinite(mk.r) && Number.isFinite(mk.g) && Number.isFinite(mk.b);
      const col = hasRgb
        ? new Uint8Array([0xff, mk.r & 0xff, mk.g & 0xff, mk.b & 0xff])
        : new Uint8Array(DEFAULT_COLOURS[Math.max(0, mk.num) % DEFAULT_COLOURS.length]);
      const hexColour = hasRgb
        ? `#${(mk.r & 0xff).toString(16).padStart(2, '0')}${(mk.g & 0xff).toString(16).padStart(2, '0')}${(mk.b & 0xff).toString(16).padStart(2, '0')}`
        : '#ef4444';

      if (mk.type === 4 && Number.isFinite(mk.start) && Number.isFinite(mk.end) && mk.start >= 0 && mk.end > mk.start) {
        const isMemoryLoop = mk.num === -1;
        const matchIdx = loopSlots.findIndex(
          (lp) =>
            lp.isStartSet &&
            lp.isEndSet &&
            Math.abs(lp.startPos / sr - mk.start) < 0.15 &&
            Math.abs(lp.endPos / sr - mk.end) < 0.15
        );
        if (isMemoryLoop) {
          if (matchIdx >= 0) {
            loopSlots[matchIdx] = {
              ...loopSlots[matchIdx],
              isActiveOnLoad: true,
              label: loopSlots[matchIdx].label || mk.name || `Active Loop ${matchIdx + 1}`,
            };
            hasAnyLoop = true;
          } else {
            const emptySlot = loopSlots.findIndex((lp) => !lp.isStartSet || !lp.isEndSet);
            const targetIdx = emptySlot >= 0 ? emptySlot : nextFreeLoopSlot;
            if (targetIdx >= 0 && targetIdx < 8) {
              loopSlots[targetIdx] = {
                label: mk.name || `Active Loop ${targetIdx + 1}`,
                startPos: mk.start * sr,
                endPos: mk.end * sr,
                isStartSet: true,
                isEndSet: true,
                isActiveOnLoad: true,
                colour: col,
              };
              hasAnyLoop = true;
              nextFreeLoopSlot = Math.max(nextFreeLoopSlot, targetIdx + 1);
            }
          }
          if (
            importedMemCues.length < MAX_MEMORY_CUES &&
            !importedMemCues.some(
              (m) =>
                m.endSec !== undefined &&
                Math.abs(m.posSec - mk.start) < 0.15 &&
                Math.abs(m.endSec - mk.end) < 0.15
            )
          ) {
            importedMemCues.push({
              id: makeMemoryCueId(),
              label: mk.name || 'Active Loop',
              posSec: mk.start,
              endSec: mk.end,
              isActiveLoop: true,
              colour: hexColour,
            });
          }
        } else if (mk.num >= 0 && mk.num < 8) {
          const prevActive = matchIdx >= 0 ? loopSlots[matchIdx].isActiveOnLoad : false;
          if (matchIdx >= 0 && matchIdx !== mk.num) {
            loopSlots[matchIdx] = {
              label: '',
              startPos: -1,
              endPos: -1,
              isStartSet: false,
              isEndSet: false,
              isActiveOnLoad: false,
              colour: new Uint8Array(DEFAULT_COLOURS[matchIdx]),
            };
          }
          loopSlots[mk.num] = {
            label: mk.name || `Loop ${mk.num + 1}`,
            startPos: mk.start * sr,
            endPos: mk.end * sr,
            isStartSet: true,
            isEndSet: true,
            isActiveOnLoad: prevActive,
            colour: col,
          };
          hasAnyLoop = true;
          nextFreeLoopSlot = Math.max(nextFreeLoopSlot, mk.num + 1);
        }
      } else if (mk.num === -1 && Number.isFinite(mk.start) && mk.start >= 0) {
        if (
          importedMemCues.length < MAX_MEMORY_CUES &&
          !importedMemCues.some((m) => Math.abs(m.posSec - mk.start) < 0.15)
        ) {
          importedMemCues.push({
            id: makeMemoryCueId(),
            label: mk.name || `Memory ${importedMemCues.length + 1}`,
            posSec: mk.start,
            colour: hexColour,
          });
        }
      } else if (mk.type !== 4 && Number.isInteger(mk.num) && mk.num >= 0 && mk.num < 8 && Number.isFinite(mk.start) && mk.start >= 0) {
        cueSlots[mk.num] = {
          label: mk.name || `Cue ${mk.num + 1}`,
          pos: mk.start * sr,
          colour: col,
        };
        hasAnyCue = true;
      }
    }

    if (importedMemCues.length > 0) {
      importedMemCues.sort((a, b) => a.posSec - b.posSec);
      memoryUpdates.set(matched.id, importedMemCues);
      if (fillHotFromMemory) {
        const { nextSlots, promoted } = promoteMemoryCuesToHotSlots(importedMemCues, cueSlots, sr);
        if (promoted > 0) {
          for (let i = 0; i < 8; i++) cueSlots[i] = nextSlots[i];
          hasAnyCue = true;
        }
      }
    }

    if (hasAnyCue) {
      const firstMemPos = importedMemCues.length > 0 ? importedMemCues[0].posSec * sr : -1;
      const firstHotPos = cueSlots.find((c) => c.pos >= 0)?.pos ?? -1;
      const mainPos = firstMemPos >= 0 ? firstMemPos : firstHotPos;
      cueUpdates.set(matched.id, encodeQuickCues(cueSlots, mainPos, firstMemPos >= 0 ? 1 : 0));
    } else if (importedMemCues.length > 0) {
      // Preserve existing Engine DJ hot cues while setting Main Load Cue from Memory Cue #1
      const existingQc = decodeQuickCues(lib.performanceData(matched.id)?.quickCues);
      const firstMemPos = importedMemCues[0].posSec * sr;
      cueUpdates.set(matched.id, encodeQuickCues(existingQc.cues, firstMemPos, 1));
    }
    if (hasAnyLoop) {
      const enc = encodeLoops(loopSlots);
      loopUpdates.set(matched.id, {
        loops: enc.blob,
        activeOnLoadMask: enc.activeOnLoadMask,
      });
    }
  }

  let backup: string | null = null;
  const ensureBackup = () => {
    if (!backup) backup = lib.backup('Rekordbox XML Import');
  };

  let updatedMetadata = 0;
  if (metaUpdates.size > 0) {
    ensureBackup();
    const res = lib.updateTracksMetadata(metaUpdates, { skipBackup: true });
    updatedMetadata = res.updated;
  }

  let updatedCues = 0;
  if (cueUpdates.size > 0) {
    ensureBackup();
    updatedCues = lib.writeQuickCues(cueUpdates);
  }

  let updatedLoops = 0;
  if (loopUpdates.size > 0) {
    ensureBackup();
    updatedLoops = lib.writeLoops(loopUpdates);
  }

  let updatedBeatgrids = 0;
  if (beatUpdates.size > 0) {
    ensureBackup();
    updatedBeatgrids = lib.writeBeatGrids(beatUpdates);
  }

  // Import nested folder & playlist hierarchy
  let createdPlaylists = 0;
  const existingByKey = new Map<string, number>();
  for (const p of lib.playlists()) {
    existingByKey.set(`${p.parent ?? 'root'}::${p.title.toLowerCase().trim()}`, p.id);
  }

  const importNodes = (nodes: ParsedXmlPlaylistNode[], parentId: number | null) => {
    for (const node of nodes) {
      const cleanName = node.name.trim();
      if (!cleanName || cleanName === 'ROOT') continue;
      const mapKey = `${parentId ?? 'root'}::${cleanName.toLowerCase()}`;

      if (node.type === '0') {
        // Folder node: create only if subtree has at least one matched track
        const hasMatchedDescendant = (n: ParsedXmlPlaylistNode): boolean =>
          n.trackKeys.some((k) => xmlTrackIdToEngineId.has(k)) ||
          n.children.some(hasMatchedDescendant);
        if (!hasMatchedDescendant(node)) continue;

        let folderId = existingByKey.get(mapKey);
        if (!folderId) {
          ensureBackup();
          const created = lib.createPlaylist(cleanName, parentId);
          folderId = created.id;
          existingByKey.set(mapKey, folderId);
          createdPlaylists++;
        }
        importNodes(node.children, folderId);
      } else {
        const tids = node.trackKeys
          .map((k) => xmlTrackIdToEngineId.get(k))
          .filter((x): x is number => Boolean(x));
        if (!tids.length) continue;

        let listId = existingByKey.get(mapKey);
        if (!listId) {
          ensureBackup();
          const created = lib.createPlaylist(cleanName, parentId);
          listId = created.id;
          existingByKey.set(mapKey, listId);
          createdPlaylists++;
        }
        lib.addTracksToPlaylist(listId, tids, true);
      }
    }
  };
  importNodes(playlists, null);

  const updatedMemoryCueTracks = batchUpdateMemoryCues(lib.dbPath, memoryUpdates);

  return {
    matchedTracks: xmlTrackIdToEngineId.size,
    updatedMetadata,
    updatedCues,
    updatedMemoryCueTracks,
    updatedLoops,
    updatedBeatgrids,
    createdPlaylists,
    backup,
  };
}

export interface DexiconJsonSnapshot {
  format: 'rollin-dexicon-library';
  version: number;
  exportedAt: string;
  tracks: {
    id: number;
    title: string;
    artist: string;
    album: string;
    genre: string;
    label: string;
    comment: string;
    composer: string;
    remixer: string;
    year: number | null;
    rating: number;
    bpm: number;
    key: string;
    length: number;
    path: string;
    cues: { pad: number; label: string; seconds: number }[];
    memoryCues?: MemoryCueItem[];
  }[];
  playlists: {
    id: number;
    title: string;
    parent: number | null;
    trackIds: number[];
  }[];
}

export function exportDexiconJson(
  lib: EngineLibrary,
  tracks: TrackRow[],
  playlists: PlaylistRow[]
): string {
  const memMap = loadMemoryCuesMap(lib.dbPath);
  const payload: DexiconJsonSnapshot = {
    format: 'rollin-dexicon-library',
    version: 2,
    exportedAt: new Date().toISOString(),
    tracks: tracks.map((t) => {
      const pd = lib.performanceData(t.id);
      const sr = (pd?.beatData ? decodeBeatData(pd.beatData).sample_rate : 0) || t.sample_rate || 44100;
      const qc = pd?.quickCues ? decodeQuickCues(pd.quickCues) : null;
      const cues = (qc?.cues || [])
        .map((c, idx) => ({
          pad: idx + 1,
          label: c.label || `Cue ${idx + 1}`,
          seconds: c.pos >= 0 ? Math.round((c.pos / sr) * 1000) / 1000 : -1,
        }))
        .filter((c) => c.seconds >= 0);
      const memoryCues = memMap[String(t.id)];

      return {
        id: t.id,
        title: t.title || '',
        artist: t.artist || '',
        album: t.album || '',
        genre: t.genre || '',
        label: t.label || '',
        comment: t.comment || '',
        composer: t.composer || '',
        remixer: t.remixer || '',
        year: t.year ?? null,
        rating: t.rating || 0,
        bpm: t.bpmAnalyzed || 0,
        key: keyName(t.key),
        length: t.length || 0,
        path: t.path || '',
        cues,
        ...(memoryCues && memoryCues.length > 0 ? { memoryCues } : {}),
      };
    }),
    playlists: playlists.map((p) => ({
      id: p.id,
      title: p.title,
      parent: p.parent,
      trackIds: lib.playlistTracks(p.id),
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function importDexiconJsonIntoLibrary(
  lib: EngineLibrary,
  jsonText: string
): {
  updatedMetadata: number;
  updatedCues: number;
  updatedMemoryCues: number;
  createdPlaylists: number;
  backup: string | null;
} {
  const parsed = JSON.parse(jsonText) as DexiconJsonSnapshot;
  if (!parsed || !Array.isArray(parsed.tracks)) {
    throw new Error('Invalid Dexicon JSON library snapshot.');
  }
  const existing = lib.tracks();
  const byId = new Map(existing.map((t) => [t.id, t]));
  const byFilename = new Map<string, TrackRow>();
  for (const t of existing) {
    const fn = (t.filename || t.path.split(/[\\/]/).pop() || '').toLowerCase().trim();
    if (fn) byFilename.set(fn, t);
  }

  const metaUpdates = new Map<number, Partial<TrackRow>>();
  const cueUpdates = new Map<number, Uint8Array>();
  const memoryUpdates = new Map<number, MemoryCueItem[]>();
  const oldToNewId = new Map<number, number>();

  for (const row of parsed.tracks) {
    const fn = (row.path || '').split(/[\\/]/).pop()?.toLowerCase().trim() || '';
    const hit = byId.get(row.id) || (fn ? byFilename.get(fn) : undefined);
    if (!hit) continue;
    oldToNewId.set(row.id, hit.id);

    const patch: Partial<TrackRow> = {
      title: row.title,
      artist: row.artist,
      album: row.album,
      genre: row.genre,
      label: row.label,
      comment: row.comment,
      composer: row.composer,
      remixer: row.remixer,
      year: row.year,
      rating: row.rating,
      bpmAnalyzed: row.bpm,
    };
    const keyIdx = parseKeyToEngineIndex(row.key || '');
    if (keyIdx !== null) patch.key = keyIdx;
    metaUpdates.set(hit.id, patch);

    if (Array.isArray(row.cues) && row.cues.length > 0) {
      const sr = hit.sample_rate || 44100;
      const slots: QuickCueSlot[] = Array.from({ length: 8 }, (_, idx) => ({
        label: '',
        pos: -1,
        colour: new Uint8Array(DEFAULT_COLOURS[idx]),
      }));
      for (const c of row.cues) {
        const idx = c.pad - 1;
        if (idx >= 0 && idx < 8 && c.seconds >= 0) {
          slots[idx] = {
            label: c.label || `Cue ${c.pad}`,
            pos: c.seconds * sr,
            colour: new Uint8Array(DEFAULT_COLOURS[idx]),
          };
        }
      }
      const firstPos = slots.find((s) => s.pos >= 0)?.pos ?? -1;
      if (firstPos >= 0) {
        cueUpdates.set(hit.id, encodeQuickCues(slots, firstPos));
      }
    }
    if (Array.isArray(row.memoryCues) && row.memoryCues.length > 0) {
      memoryUpdates.set(hit.id, row.memoryCues);
    }
  }

  let backup: string | null = null;
  let updatedMetadata = 0;
  if (metaUpdates.size > 0) {
    const res = lib.updateTracksMetadata(metaUpdates);
    updatedMetadata = res.updated;
    backup = res.backup;
  }

  let updatedCues = 0;
  if (cueUpdates.size > 0) {
    if (!backup) backup = lib.backup();
    updatedCues = lib.writeQuickCues(cueUpdates);
  }
  let updatedMemoryCues = 0;
  if (memoryUpdates.size > 0) {
    updatedMemoryCues = batchUpdateMemoryCues(lib.dbPath, memoryUpdates);
  }

  let createdPlaylists = 0;
  if (Array.isArray(parsed.playlists)) {
    const existingPl = new Map(
      lib.playlists().map((p) => [p.title.toLowerCase().trim(), p.id])
    );
    for (const pl of parsed.playlists) {
      const tids = (pl.trackIds || [])
        .map((id) => oldToNewId.get(id))
        .filter((x): x is number => Boolean(x));
      if (!tids.length) continue;
      let lid = existingPl.get((pl.title || '').toLowerCase().trim());
      if (!lid) {
        const c = lib.createPlaylist(pl.title || 'Imported Playlist', null);
        lid = c.id;
        existingPl.set(pl.title.toLowerCase().trim(), lid);
        createdPlaylists++;
        if (!backup) backup = c.backup;
      }
      lib.addTracksToPlaylist(lid, tids, true);
    }
  }

  return { updatedMetadata, updatedCues, updatedMemoryCues, createdPlaylists, backup };
}

export function exportM3u8(playlistName: string, tracks: TrackRow[]): string {
  const lines: string[] = ['#EXTM3U', `#PLAYLIST:${playlistName || 'Playlist'}`];
  for (const t of tracks) {
    const secs = Math.max(-1, Math.round(t.length || 0));
    const display = t.artist ? `${t.artist} - ${t.title}` : t.title || t.filename || '';
    lines.push(`#EXTINF:${secs},${display}`);
    lines.push(t.path || t.filename || '');
  }
  return lines.join('\n');
}

function csvCell(val: string | number | null | undefined): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportLibraryCsv(lib: EngineLibrary, tracks: TrackRow[]): string {
  const header = [
    'ID',
    'Title',
    'Artist',
    'Album',
    'Genre',
    'Label',
    'Year',
    'BPM',
    'Key',
    'Rating',
    'LengthSec',
    'Cues',
    'Comment',
    'Remixer',
    'Composer',
    'Path',
  ];
  const lines: string[] = [header.join(',')];
  for (const t of tracks) {
    const cues = existingCueCount(lib.performanceData(t.id));
    lines.push(
      [
        t.id,
        t.title,
        t.artist,
        t.album || '',
        t.genre || '',
        t.label || '',
        t.year || '',
        t.bpmAnalyzed ? (Math.round(t.bpmAnalyzed * 100) / 100).toFixed(2) : '',
        keyName(t.key),
        t.rating || 0,
        Math.round(t.length || 0),
        cues,
        t.comment || '',
        t.remixer || '',
        t.composer || '',
        t.path || '',
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return lines.join('\n');
}
