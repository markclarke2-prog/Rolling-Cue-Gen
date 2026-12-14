/**
 * genreCueProfiles.ts
 *
 * Automatically selects optimal DJ hot-cue generation mode, phrase length, and cue labels
 * per track based on its Engine DJ genre tag (with BPM fallback).
 */

import type { TrackRow } from './engineLib';

export interface ResolvedGenreCueProfile {
  profileId: string;
  profileLabel: string;
  mode: string;
  phraseBars: number;
  cueLabels?: string[];
}

interface GenreRule {
  id: string;
  label: string;
  genrePattern: RegExp;
  mode: string;
  phraseBars: number;
  cueLabels?: string[];
}

const GENRE_RULES: GenreRule[] = [
  {
    id: 'dnb_bass',
    label: 'DnB / Bass (16b Double-Drop)',
    genrePattern: /(drum\s*&?\s*bass|dnb|d&b|jungle|neuro|liquid|jump\s*up|dubstep|riddim|halftime|bassline|garage|ukg|breaks|breakbeat)/i,
    mode: 'structure',
    phraseBars: 16,
    cueLabels: ['Intro 16', 'Pre-Drop', 'Drop 1', 'Double-Drop', 'Breakdown', 'Build 2', 'Drop 2', 'Outro 16'],
  },
  {
    id: 'house_techno',
    label: 'Club / House / Techno (16b)',
    genrePattern: /(house|techno|trance|progressive|melodic|minimal|electro|edm|big\s*room|psy|hardstyle|hardcore|acid|indie\s*dance|afro\s*house|tech\s*house|deep\s*house)/i,
    mode: 'arrangement',
    phraseBars: 16,
    cueLabels: ['Intro 16', 'Mix In', 'Build 1', 'Drop 1', 'Breakdown', 'Build 2', 'Drop 2', 'Outro 16'],
  },
  {
    id: 'hiphop_openformat',
    label: 'Hip-Hop / Pop / Open-Format (8b)',
    genrePattern: /(hip[\s-]*hop|rap|trap|r&b|rnb|pop|dancehall|reggaeton|latin|afrobeat|amapiano|moombahton|top\s*40|urban|drill|grime|open\s*format)/i,
    mode: 'djay_tracksense',
    phraseBars: 8,
    cueLabels: ['Intro 8', 'Verse 1', 'Hook 1', 'Verse 2', 'Hook 2', 'Bridge', 'Final Hook', 'Outro'],
  },
  {
    id: 'disco_funk_classic',
    label: 'Disco / Funk / Classic (8b)',
    genrePattern: /(disco|funk|soul|motown|classic|80s|90s|rock|indie|nu[\s-]*disco|boogie|synthwave)/i,
    mode: 'arrangement',
    phraseBars: 8,
    cueLabels: ['Intro', 'Groove In', 'Vocal 1', 'Chorus 1', 'Break', 'Chorus 2', 'Peak', 'Outro'],
  },
];

export const GENRE_CUE_PROFILE_SUMMARY =
  'Auto-switches cue templates per track: 16-bar intro/outro + double-drop markers for DnB/Bass, 16-bar club arrangement for House/Techno/Trance, and 8-bar verse/hook phrasing for Hip-Hop/Pop/Open-Format.';

export function resolveGenreCueProfile(
  track: TrackRow,
  fallbackMode: string,
  fallbackPhraseBars: number
): ResolvedGenreCueProfile {
  const genreText = `${track.genre || ''} ${track.comment || ''}`.trim();
  for (const rule of GENRE_RULES) {
    if (rule.genrePattern.test(genreText)) {
      return {
        profileId: rule.id,
        profileLabel: rule.label,
        mode: rule.mode,
        phraseBars: rule.phraseBars,
        cueLabels: rule.cueLabels,
      };
    }
  }

  // Tempo heuristic fallback when genre tag is empty
  const bpm = track.bpmAnalyzed || 0;
  if (bpm >= 158 && bpm <= 185) {
    return {
      profileId: 'dnb_tempo',
      profileLabel: 'Fast Tempo / DnB (16b)',
      mode: 'structure',
      phraseBars: 16,
      cueLabels: ['Intro 16', 'Pre-Drop', 'Drop 1', 'Double-Drop', 'Breakdown', 'Build 2', 'Drop 2', 'Outro 16'],
    };
  }
  if (bpm >= 118 && bpm <= 148) {
    return {
      profileId: 'club_tempo',
      profileLabel: 'Club Tempo (16b)',
      mode: 'arrangement',
      phraseBars: 16,
    };
  }
  if (bpm >= 72 && bpm <= 112) {
    return {
      profileId: 'openformat_tempo',
      profileLabel: 'Open-Format Tempo (8b)',
      mode: 'djay_tracksense',
      phraseBars: 8,
    };
  }

  return {
    profileId: 'default',
    profileLabel: 'Default Mode',
    mode: fallbackMode,
    phraseBars: fallbackPhraseBars,
  };
}
