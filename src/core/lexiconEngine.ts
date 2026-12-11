/**
 * Dexicon DJ-compatible Engine DJ library management engine:
 * - Tag cleanup & formatting recipes with dry-run diff previews
 * - Multi-field Find & Replace (literal or regex)
 * - Smart Library Audit (missing tags, uncued, missing BPM/key, duplicates)
 * - Camelot <-> Musical Key parsing & mapping
 * - Rekordbox XML, Dexicon JSON, M3U8, and CSV import/export
 */

import {
  DEFAULT_COLOURS,
  EngineLibrary,
  PlaylistRow,
  QuickCueSlot,
  TrackRow,
  decodeBeatData,
  decodeQuickCues,
  encodeQuickCues,
} from './engineLib';
import { KEY_NAMES, existingCueCount, keyName } from './planRunner';
import { APP_VERSION } from './settingsStore';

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
  | 'parse_filename'
  | 'swap_artist_title'
  | 'strip_promo_junk'
  | 'normalize_genres';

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
    id: 'parse_filename',
    label: 'Extract Artist & Title from filename',
    description: 'Split "01 - Artist - Title [128 BPM].mp3" into clean Artist & Title tags.',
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
    id: 'normalize_genres',
    label: 'Standardize DJ genres',
    description: 'Normalize common genre variations (e.g., dnb -> Drum & Bass, techhouse -> Tech House, hiphop -> Hip-Hop).',
  },
];

export interface TagPatchPreview {
  trackId: number;
  title: string;
  changes: {
    field: EditableTagField;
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

export function previewDexiconRecipe(
  tracks: TrackRow[],
  recipe: DexiconRecipeId
): TagPatchPreview[] {
  const previews: TagPatchPreview[] = [];

  for (const t of tracks) {
    const patch: Partial<TrackRow> = {};
    const changes: TagPatchPreview['changes'] = [];

    const checkField = (field: EditableTagField, nextVal: string) => {
      const before = String(t[field] ?? '');
      if (nextVal !== before) {
        patch[field] = nextVal;
        changes.push({ field, before, after: nextVal });
      }
    };

    if (recipe === 'clean_whitespace') {
      for (const f of ['title', 'artist', 'album', 'genre', 'label', 'comment', 'remixer', 'composer'] as EditableTagField[]) {
        checkField(f, cleanSpacesAndUnderscores(String(t[f] ?? '')));
      }
    } else if (recipe === 'title_case') {
      for (const f of ['title', 'artist', 'album', 'genre'] as EditableTagField[]) {
        checkField(f, toSmartTitleCase(String(t[f] ?? '')));
      }
    } else if (recipe === 'parse_filename') {
      const parsed = parseFilenameToArtistTitle(t);
      if (parsed) {
        if (parsed.artist) checkField('artist', parsed.artist);
        if (parsed.title) checkField('title', parsed.title);
      }
    } else if (recipe === 'swap_artist_title') {
      const nextTitle = t.artist || '';
      const nextArtist = t.title || '';
      checkField('title', nextTitle);
      checkField('artist', nextArtist);
    } else if (recipe === 'strip_promo_junk') {
      checkField('title', stripPromoText(t.title || ''));
      checkField('comment', stripPromoText(t.comment || ''));
    } else if (recipe === 'normalize_genres') {
      checkField('genre', normalizeGenre(t.genre || ''));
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

function unescapeXml(str: string): string {
  return (str || '')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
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

export function exportRekordboxXml(
  lib: EngineLibrary,
  tracks: TrackRow[],
  playlists: PlaylistRow[]
): string {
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
    if (Number(bpmStr) > 0) {
      const inizio = beat?.grid?.length ? Math.max(0, beat.grid[0].pos / sr).toFixed(3) : '0.000';
      lines.push(`      <TEMPO Inizio="${inizio}" Bpm="${bpmStr}" Metro="4/4" Battito="1"/>`);
    }
    if (qc) {
      qc.cues.forEach((c, idx) => {
        if (c.pos < 0 || Number.isNaN(c.pos)) return;
        const sec = Math.max(0, c.pos / sr).toFixed(3);
        const r = c.colour?.[1] ?? DEFAULT_COLOURS[idx][1];
        const g = c.colour?.[2] ?? DEFAULT_COLOURS[idx][2];
        const b = c.colour?.[3] ?? DEFAULT_COLOURS[idx][3];
        lines.push(
          `      <POSITION_MARK Name="${escapeXml(c.label || `Cue ${idx + 1}`)}" Type="0" Start="${sec}" Num="${idx}" Red="${r}" Green="${g}" Blue="${b}"/>`
        );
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

function getXmlAttr(tagText: string, attrName: string): string {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`, 'i');
  const m = tagText.match(re);
  return m ? unescapeXml(m[1]) : '';
}

export function importRekordboxXmlIntoLibrary(
  lib: EngineLibrary,
  xmlText: string
): {
  matchedTracks: number;
  updatedMetadata: number;
  updatedCues: number;
  createdPlaylists: number;
  backup: string | null;
} {
  const existingTracks = lib.tracks();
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

  const metaUpdates = new Map<number, Partial<TrackRow>>();
  const cueUpdates = new Map<number, Uint8Array>();
  const xmlTrackIdToEngineId = new Map<string, number>();

  const trackBlockRe = /<TRACK\b([^>]*?)(?:\/>|>([\s\S]*?)<\/TRACK>)/gi;
  let m: RegExpExecArray | null;
  while ((m = trackBlockRe.exec(xmlText)) !== null) {
    const attrs = m[1];
    const inner = m[2] || '';
    const xmlId = getXmlAttr(attrs, 'TrackID');
    const name = getXmlAttr(attrs, 'Name');
    const artist = getXmlAttr(attrs, 'Artist');
    const album = getXmlAttr(attrs, 'Album');
    const genre = getXmlAttr(attrs, 'Genre');
    const label = getXmlAttr(attrs, 'Grouping');
    const comments = getXmlAttr(attrs, 'Comments');
    const composer = getXmlAttr(attrs, 'Composer');
    const remixer = getXmlAttr(attrs, 'Remixer');
    const yearStr = getXmlAttr(attrs, 'Year');
    const bpmStr = getXmlAttr(attrs, 'AverageBpm');
    const tonality = getXmlAttr(attrs, 'Tonality');
    const ratingStr = getXmlAttr(attrs, 'Rating');
    const loc = fileUriToPath(getXmlAttr(attrs, 'Location'));
    const fn = loc.split(/[\\/]/).pop()?.toLowerCase().trim() || '';
    const taKey = `${artist.toLowerCase().trim()}::${name.toLowerCase().trim()}`;

    const matched =
      (fn ? byFilename.get(fn) : undefined) ||
      (name ? byTitleArtist.get(taKey) : undefined) ||
      (xmlId && /^\d+$/.test(xmlId) ? byId.get(Number(xmlId)) : undefined);

    if (!matched) continue;
    if (xmlId) xmlTrackIdToEngineId.set(xmlId, matched.id);

    const patch: Partial<TrackRow> = {};
    if (name) patch.title = name;
    if (artist) patch.artist = artist;
    if (album) patch.album = album;
    if (genre) patch.genre = genre;
    if (label) patch.label = label;
    if (comments) patch.comment = comments;
    if (composer) patch.composer = composer;
    if (remixer) patch.remixer = remixer;
    const yr = parseInt(yearStr, 10);
    if (Number.isFinite(yr) && yr > 1900 && yr < 2100) patch.year = yr;
    const bpmNum = parseFloat(bpmStr);
    if (Number.isFinite(bpmNum) && bpmNum > 20 && bpmNum < 300) patch.bpmAnalyzed = bpmNum;
    const keyIdx = parseKeyToEngineIndex(tonality);
    if (keyIdx !== null) patch.key = keyIdx;
    const rawRating = parseInt(ratingStr, 10);
    if (Number.isFinite(rawRating) && rawRating > 0) {
      patch.rating = Math.min(5, Math.max(0, Math.round(rawRating / 51)));
    }
    if (Object.keys(patch).length > 0) {
      metaUpdates.set(matched.id, patch);
    }

    // Extract hot cues (Num 0..7)
    const pmRe = /<POSITION_MARK\b([^>]*?)\/>/gi;
    let pm: RegExpExecArray | null;
    const cueSlots: QuickCueSlot[] = Array.from({ length: 8 }, (_, idx) => ({
      label: '',
      pos: -1,
      colour: new Uint8Array(DEFAULT_COLOURS[idx]),
    }));
    let hasAnyCue = false;
    const sr = matched.sample_rate || 44100;
    while ((pm = pmRe.exec(inner)) !== null) {
      const pAttrs = pm[1];
      const num = parseInt(getXmlAttr(pAttrs, 'Num'), 10);
      const start = parseFloat(getXmlAttr(pAttrs, 'Start'));
      if (!Number.isInteger(num) || num < 0 || num > 7 || !Number.isFinite(start) || start < 0) {
        continue;
      }
      const cName = getXmlAttr(pAttrs, 'Name') || `Cue ${num + 1}`;
      const r = parseInt(getXmlAttr(pAttrs, 'Red'), 10);
      const g = parseInt(getXmlAttr(pAttrs, 'Green'), 10);
      const b = parseInt(getXmlAttr(pAttrs, 'Blue'), 10);
      const col =
        Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)
          ? new Uint8Array([0xff, r & 0xff, g & 0xff, b & 0xff])
          : new Uint8Array(DEFAULT_COLOURS[num]);
      cueSlots[num] = {
        label: cName,
        pos: start * sr,
        colour: col,
      };
      hasAnyCue = true;
    }
    if (hasAnyCue) {
      const firstPos = cueSlots.find((c) => c.pos >= 0)?.pos ?? -1;
      cueUpdates.set(matched.id, encodeQuickCues(cueSlots, firstPos));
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

  // Import leaf playlists if matched tracks exist
  let createdPlaylists = 0;
  const existingPlByTitle = new Map(
    lib.playlists().map((p) => [p.title.toLowerCase().trim(), p.id])
  );
  const plNodeRe = /<NODE\b([^>]*?\bType="1"[^>]*)>([\s\S]*?)<\/NODE>/gi;
  let plMatch: RegExpExecArray | null;
  while ((plMatch = plNodeRe.exec(xmlText)) !== null) {
    const plName = getXmlAttr(plMatch[1], 'Name');
    if (!plName || plName === 'ROOT') continue;
    const inner = plMatch[2] || '';
    const keyRe = /<TRACK\b[^>]*?\bKey="([^"]+)"[^>]*\/>/gi;
    const tids: number[] = [];
    let km: RegExpExecArray | null;
    while ((km = keyRe.exec(inner)) !== null) {
      const mapped = xmlTrackIdToEngineId.get(km[1]);
      if (mapped) tids.push(mapped);
    }
    if (!tids.length) continue;

    let listId = existingPlByTitle.get(plName.toLowerCase().trim());
    if (!listId) {
      const created = lib.createPlaylist(plName, null);
      listId = created.id;
      existingPlByTitle.set(plName.toLowerCase().trim(), listId);
      createdPlaylists++;
      if (!backup) backup = created.backup;
    }
    lib.addTracksToPlaylist(listId, tids, true);
  }

  return {
    matchedTracks: xmlTrackIdToEngineId.size,
    updatedMetadata,
    updatedCues,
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
  const payload: DexiconJsonSnapshot = {
    format: 'rollin-dexicon-library',
    version: 1,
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

  return { updatedMetadata, updatedCues, createdPlaylists, backup };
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
