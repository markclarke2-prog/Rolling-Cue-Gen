/**
 * Cross-platform DJ workflow discovery & smart filtering engines inspired by:
 * - Rekordbox 7: Collection Radar / Related Tracks compatibility scoring
 * - Traktor Pro 4 & VirtualDJ: Rule-based Smartlists & Natural-Language library filter
 * - Serato DJ Pro 4: Show-in-Playlists membership index & Playlist Color Tags
 */

import { EngineLibrary, PlaylistRow, TrackRow } from './engineLib';
import { parseKeyToEngineIndex } from './lexiconEngine';
import {
  CamelotMatchKind,
  KEY_NAMES,
  camelotRelation,
  existingCueCount,
  keyName,
} from './planRunner';
import { SmartlistDefinition } from './settingsStore';

export const PLAYLIST_COLOR_SWATCHES: { id: string; label: string; hex: string }[] = [
  { id: 'cyan', label: 'Cyan', hex: '#0891b2' },
  { id: 'emerald', label: 'Emerald', hex: '#059669' },
  { id: 'amber', label: 'Amber', hex: '#d97706' },
  { id: 'rose', label: 'Rose', hex: '#e11d48' },
  { id: 'violet', label: 'Violet', hex: '#7c3aed' },
  { id: 'blue', label: 'Blue', hex: '#2563eb' },
];

export interface RelatedTrackMatch {
  track: TrackRow;
  score: number;
  keyRelation: CamelotMatchKind | 'energy_boost' | null;
  keyMatchLabel: string;
  bpmDeltaPct: number | null;
  bpmMultiplier: 0.5 | 1 | 2;
  cueCount: number;
  reasons: string[];
}

export interface RelatedTrackOptions {
  maxBpmPctDiff?: number;
  includeHalfDouble?: boolean;
  limit?: number;
}

function camelotDistance(keyA: number | null | undefined, keyB: number | null | undefined): {
  kind: CamelotMatchKind | 'energy_boost' | null;
  label: string;
  points: number;
} {
  const rel = camelotRelation(keyA, keyB);
  if (rel === 'exact') return { kind: 'exact', label: 'Exact Key', points: 40 };
  if (rel === 'harmonic') return { kind: 'harmonic', label: 'Camelot ±1', points: 32 };
  if (rel === 'relative') return { kind: 'relative', label: 'Relative Maj/Min', points: 26 };

  if (
    keyA === null ||
    keyA === undefined ||
    keyB === null ||
    keyB === undefined ||
    Number.isNaN(Number(keyA)) ||
    Number.isNaN(Number(keyB))
  ) {
    return { kind: null, label: '', points: 0 };
  }

  const a = Math.trunc(Number(keyA));
  const b = Math.trunc(Number(keyB));
  if (a < 0 || a >= 24 || b < 0 || b >= 24) {
    return { kind: null, label: '', points: 0 };
  }

  const numA = Math.floor(a / 2) + 1;
  const letA = a % 2;
  const numB = Math.floor(b / 2) + 1;
  const letB = b % 2;

  // Classic Rekordbox / Mixed In Key +2 (Energy boost) or +7 Semitone step
  if (letA === letB) {
    const forward = (numB - numA + 12) % 12;
    if (forward === 2) {
      return { kind: 'energy_boost', label: 'Energy +2', points: 20 };
    }
    if (forward === 7) {
      return { kind: 'energy_boost', label: 'Energy +7', points: 16 };
    }
  }
  return { kind: null, label: '', points: 0 };
}

function genreTokens(genre: string): string[] {
  return (genre || '')
    .toLowerCase()
    .split(/[\s/,&-]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);
}

/**
 * Compute Rekordbox 7 "Collection Radar / Related Tracks" compatibility ranking
 * for a seed track across the entire Engine DJ library.
 */
export function findRelatedTracks(
  seed: TrackRow,
  allTracks: TrackRow[],
  lib: EngineLibrary,
  opts?: RelatedTrackOptions
): RelatedTrackMatch[] {
  const maxBpmPct = opts?.maxBpmPctDiff ?? 6.5;
  const includeHalfDouble = opts?.includeHalfDouble ?? true;
  const limit = opts?.limit ?? 30;

  const seedBpm = seed.bpmAnalyzed || 0;
  const seedGenreNorm = (seed.genre || '').toLowerCase().trim();
  const seedTokens = new Set(genreTokens(seed.genre || ''));
  const seedLabel = (seed.label || '').toLowerCase().trim();

  const scored: RelatedTrackMatch[] = [];

  for (const cand of allTracks) {
    if (cand.id === seed.id) continue;

    let score = 0;
    const reasons: string[] = [];

    // 1. Key harmonic compatibility (up to 40 pts)
    const keyRes = camelotDistance(seed.key, cand.key);
    if (keyRes.points > 0) {
      score += keyRes.points;
      const kStr = keyName(cand.key);
      reasons.push(kStr ? `${keyRes.label} (${kStr})` : keyRes.label);
    }

    // 2. BPM compatibility incl. half-time / double-time (up to 35 pts)
    let bestPct: number | null = null;
    let bestMult: 0.5 | 1 | 2 = 1;
    const candBpm = cand.bpmAnalyzed || 0;

    if (seedBpm > 0 && candBpm > 0) {
      const mults: (0.5 | 1 | 2)[] = includeHalfDouble ? [1, 2, 0.5] : [1];
      for (const m of mults) {
        const effBpm = candBpm * m;
        const pct = ((effBpm - seedBpm) / seedBpm) * 100;
        if (bestPct === null || Math.abs(pct) < Math.abs(bestPct)) {
          bestPct = pct;
          bestMult = m;
        }
      }

      const absPct = Math.abs(bestPct ?? 999);
      if (absPct <= maxBpmPct) {
        const ratio = 1 - absPct / maxBpmPct;
        const bpmPts = Math.round(12 + ratio * 23);
        score += bpmPts;
        const sign = (bestPct ?? 0) >= 0 ? '+' : '';
        const multNote = bestMult !== 1 ? ` ${bestMult}x` : '';
        reasons.push(`${sign}${(bestPct ?? 0).toFixed(1)}% BPM${multNote}`);
      } else {
        // Penalize distant tempo unless caller only wants near matches
        continue;
      }
    }

    // Require at least harmonic OR BPM match to qualify as a related track
    if (keyRes.points === 0 && (bestPct === null || Math.abs(bestPct) > 4.5)) {
      continue;
    }

    // 3. Genre / Label sonic context (up to 20 pts)
    const candGenreRaw = (cand.genre || '').trim();
    const candGenre = candGenreRaw.toLowerCase();
    if (seedGenreNorm && candGenre) {
      if (candGenre === seedGenreNorm) {
        score += 15;
        reasons.push(candGenreRaw);
      } else {
        const candTok = genreTokens(candGenreRaw);
        const shared = candTok.find((tok) => seedTokens.has(tok));
        if (shared) {
          score += 9;
          reasons.push(candGenreRaw);
        }
      }
    }
    if (seedLabel && (cand.label || '').toLowerCase().trim() === seedLabel) {
      score += 5;
      reasons.push(`Label: ${cand.label}`);
    }

    // 4. Cue & Metadata readiness (up to 5 pts)
    const cueCount = existingCueCount(lib.performanceData(cand.id));
    if (cueCount > 0) {
      score += 5;
    }

    const clampedScore = Math.min(100, Math.max(10, score));
    if (clampedScore < 28) continue;

    scored.push({
      track: cand,
      score: clampedScore,
      keyRelation: keyRes.kind,
      keyMatchLabel: keyRes.label,
      bpmDeltaPct: bestPct,
      bpmMultiplier: bestMult,
      cueCount,
      reasons,
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const da = Math.abs(a.bpmDeltaPct ?? 99);
    const db = Math.abs(b.bpmDeltaPct ?? 99);
    if (da !== db) return da - db;
    return b.cueCount - a.cueCount;
  });

  return scored.slice(0, limit);
}

/**
 * Serato DJ Pro 4 "Show in Playlists": reverse index mapping Track ID -> PlaylistRow[].
 */
export function buildTrackPlaylistsIndex(
  lib: EngineLibrary | null,
  playlists: PlaylistRow[]
): Map<number, PlaylistRow[]> {
  const out = new Map<number, PlaylistRow[]>();
  if (!lib) return out;
  for (const pl of playlists) {
    const tids = lib.playlistTracks(pl.id);
    for (const tid of tids) {
      const list = out.get(tid);
      if (list) list.push(pl);
      else out.set(tid, [pl]);
    }
  }
  return out;
}

export interface ParsedNaturalQuery {
  minBpm: number | null;
  maxBpm: number | null;
  minRating: number | null;
  unratedOnly: boolean;
  camelotKeys: string[];
  requireCues: 'any' | 'cued' | 'uncued';
  textTerms: string[];
  tokensSummary: string[];
}

/**
 * VirtualDJ / Traktor-inspired natural-language query parser.
 * Parses phrases like:
 *   "deep house 122-128 8A 4+ stars no cues"
 *   ">130 bpm uncued"
 *   "techno 128bpm unrated"
 */
export function parseNaturalLibraryQuery(rawQuery: string): ParsedNaturalQuery {
  const result: ParsedNaturalQuery = {
    minBpm: null,
    maxBpm: null,
    minRating: null,
    unratedOnly: false,
    camelotKeys: [],
    requireCues: 'any',
    textTerms: [],
    tokensSummary: [],
  };

  let working = ` ${rawQuery || ''} `.trim();
  if (!working) return result;

  // 1. Cue status filters ("no cues", "missing cues", "without cues", "uncued", "has cues", "cued")
  working = working.replace(
    /\b(?:no\s+cues?|missing\s+cues?|without\s+cues?|uncued)\b/gi,
    () => {
      result.requireCues = 'uncued';
      return ' ';
    }
  );
  working = working.replace(/\b(?:has\s+cues?|with\s+cues?|cued)\b/gi, () => {
    result.requireCues = 'cued';
    return ' ';
  });

  // 2. Rating filters ("4+ stars", ">=4 stars", "5 star", "5*", "unrated")
  working = working.replace(/\bunrated\b/gi, () => {
    result.unratedOnly = true;
    return ' ';
  });
  working = working.replace(
    /(?:>=?\s*)?([1-5])\s*\+?\s*(?:stars?|★|\*)/gi,
    (_, digit: string) => {
      result.minRating = parseInt(digit, 10);
      return ' ';
    }
  );

  // 3. BPM range: "122-128", "122-128 bpm", "122..128"
  working = working.replace(
    /\b(\d{2,3}(?:\.\d+)?)\s*(?:-|–|to|\.\.)\s*(\d{2,3}(?:\.\d+)?)\s*(?:bpm)?\b/gi,
    (full, a: string, b: string) => {
      const n1 = parseFloat(a);
      const n2 = parseFloat(b);
      if (n1 >= 40 && n2 <= 250 && n1 <= n2) {
        result.minBpm = n1;
        result.maxBpm = n2;
        return ' ';
      }
      return full;
    }
  );

  // 4. Comparative BPM: ">=128 bpm", "> 130bpm", "<118 bpm"
  working = working.replace(
    /(>=|<=|>|<)\s*(\d{2,3}(?:\.\d+)?)\s*(?:bpm)?\b/gi,
    (full, op: string, val: string) => {
      const n = parseFloat(val);
      if (n < 40 || n > 250) return full;
      if (op === '>' || op === '>=') result.minBpm = n;
      else result.maxBpm = n;
      return ' ';
    }
  );

  // 5. Explicit single BPM token ("128bpm", "128 bpm") -> ±3 BPM window
  working = working.replace(/\b(\d{2,3}(?:\.\d+)?)\s*bpm\b/gi, (full, val: string) => {
    const n = parseFloat(val);
    if (n >= 40 && n <= 250) {
      result.minBpm = Math.max(40, Math.round((n - 3) * 10) / 10);
      result.maxBpm = Math.min(250, Math.round((n + 3) * 10) / 10);
      return ' ';
    }
    return full;
  });

  // 6. Camelot key tokens ("8A", "11B", "08A")
  const tokens = working
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);

  for (const tok of tokens) {
    const camMatch = tok.toUpperCase().match(/^0?([1-9]|1[0-2])([AB])$/);
    if (camMatch) {
      const normalized = `${camMatch[1]}${camMatch[2]}`;
      if (!result.camelotKeys.includes(normalized)) {
        result.camelotKeys.push(normalized);
      }
      continue;
    }
    // Musical key shorthand only when explicitly written as key token like "key:Am"
    if (/^key:/i.test(tok)) {
      const idx = parseKeyToEngineIndex(tok.slice(4));
      if (idx !== null) {
        const kn = KEY_NAMES[idx];
        if (!result.camelotKeys.includes(kn)) result.camelotKeys.push(kn);
        continue;
      }
    }
    result.textTerms.push(tok.toLowerCase());
  }

  if (result.minBpm !== null || result.maxBpm !== null) {
    if (result.minBpm !== null && result.maxBpm !== null) {
      result.tokensSummary.push(`${result.minBpm}–${result.maxBpm} BPM`);
    } else if (result.minBpm !== null) {
      result.tokensSummary.push(`≥${result.minBpm} BPM`);
    } else if (result.maxBpm !== null) {
      result.tokensSummary.push(`≤${result.maxBpm} BPM`);
    }
  }
  if (result.camelotKeys.length > 0) {
    result.tokensSummary.push(`Key ${result.camelotKeys.join('/')}`);
  }
  if (result.unratedOnly) {
    result.tokensSummary.push('Unrated');
  } else if (result.minRating !== null) {
    result.tokensSummary.push(`${result.minRating}+★`);
  }
  if (result.requireCues === 'uncued') result.tokensSummary.push('No cues');
  else if (result.requireCues === 'cued') result.tokensSummary.push('Has cues');
  if (result.textTerms.length > 0) {
    result.tokensSummary.push(`"${result.textTerms.join(' ')}"`);
  }

  return result;
}

export function matchesParsedQuery(
  track: TrackRow,
  parsed: ParsedNaturalQuery,
  lib: EngineLibrary | null,
  explicitMinBpm?: number,
  explicitMaxBpm?: number
): boolean {
  const minBpm =
    explicitMinBpm !== undefined && Number.isFinite(explicitMinBpm)
      ? explicitMinBpm
      : parsed.minBpm;
  const maxBpm =
    explicitMaxBpm !== undefined && Number.isFinite(explicitMaxBpm)
      ? explicitMaxBpm
      : parsed.maxBpm;

  if (minBpm !== null && (track.bpmAnalyzed || 0) < minBpm) return false;
  if (maxBpm !== null && (track.bpmAnalyzed || 0) > maxBpm) return false;

  if (parsed.unratedOnly && (track.rating || 0) > 0) return false;
  if (parsed.minRating !== null && (track.rating || 0) < parsed.minRating) return false;

  if (parsed.camelotKeys.length > 0) {
    const kn = keyName(track.key);
    if (!kn || !parsed.camelotKeys.includes(kn)) return false;
  }

  if (parsed.requireCues !== 'any' && lib) {
    const cnt = existingCueCount(lib.performanceData(track.id));
    if (parsed.requireCues === 'uncued' && cnt > 0) return false;
    if (parsed.requireCues === 'cued' && cnt === 0) return false;
  }

  if (parsed.textTerms.length > 0) {
    const hay = [
      track.id,
      track.title,
      track.artist,
      track.album,
      track.genre,
      track.label,
      track.comment,
      track.remixer,
      keyName(track.key),
      track.filename,
      track.path,
    ]
      .join(' ')
      .toLowerCase();

    for (const term of parsed.textTerms) {
      if (!hay.includes(term)) return false;
    }
  }

  return true;
}

/**
 * Evaluate a Traktor Pro 4-style Smartlist definition against the Engine DJ collection.
 */
export function evaluateSmartlist(
  lib: EngineLibrary | null,
  tracks: TrackRow[],
  def: SmartlistDefinition
): TrackRow[] {
  const parsed = parseNaturalLibraryQuery(def.query || '');
  if (def.minBpm !== undefined && def.minBpm !== null) parsed.minBpm = def.minBpm;
  if (def.maxBpm !== undefined && def.maxBpm !== null) parsed.maxBpm = def.maxBpm;
  if (def.minRating !== undefined && def.minRating !== null) parsed.minRating = def.minRating;
  if (def.camelotKeys && def.camelotKeys.length > 0) parsed.camelotKeys = def.camelotKeys;
  if (def.requireCues) parsed.requireCues = def.requireCues;

  const genreNeedles = (def.genreContains || '')
    .split(/[,|/]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const commentNeedle = (def.commentContains || '').trim().toLowerCase();
  const minBr = def.minBitrate && def.minBitrate > 0 ? def.minBitrate : null;
  const cutoffSec =
    def.addedWithinDays && def.addedWithinDays > 0
      ? Math.floor(Date.now() / 1000) - def.addedWithinDays * 86400
      : null;

  return tracks.filter((t) => {
    if (!matchesParsedQuery(t, parsed, lib)) return false;
    if (genreNeedles.length > 0) {
      const g = (t.genre || '').toLowerCase();
      if (!genreNeedles.some((needle) => g.includes(needle))) return false;
    }
    if (commentNeedle) {
      const c = (t.comment || '').toLowerCase();
      if (!c.includes(commentNeedle)) return false;
    }
    if (minBr !== null) {
      const ext = (t.filename || t.path || '').split('.').pop()?.toLowerCase() || '';
      const isLossless = ['flac', 'wav', 'aif', 'aiff', 'alac'].includes(ext);
      if (!isLossless) {
        const raw = Number(t.bitrate || 0);
        const kbps = raw > 10000 ? Math.round(raw / 1000) : Math.round(raw);
        if (kbps < minBr) return false;
      }
    }
    if (cutoffSec !== null) {
      const added = Number(t.dateAdded || 0);
      const addedSec = added > 1e12 ? Math.floor(added / 1000) : added;
      if (!addedSec || addedSec < cutoffSec) return false;
    }
    return true;
  });
}
