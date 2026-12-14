/**
 * traktorVdjImport.ts
 *
 * Safe DOMParser importer for Traktor Pro (collection.nml) and VirtualDJ (database.xml)
 * into the in-memory Engine DJ m.db session.
 *
 * Imports metadata, ratings, Camelot keys, hot cues, saved loops, beatgrids (respecting
 * beatgrid locks), and Traktor nested playlist folders.
 *
 * SAFETY GUARANTEE: Never touches or deletes local audio files and never auto-writes m.db.
 */

import {
  buildBeatData,
  DEFAULT_COLOURS,
  encodeLoops,
  encodeQuickCues,
  EngineLibrary,
  LoopSlot,
  QuickCueSlot,
  TrackRow,
} from './engineLib';
import { parseKeyToEngineIndex } from './lexiconEngine';

export type ThirdPartyLibraryFormat = 'traktor_nml' | 'virtualdj_xml' | 'unknown';

export interface ThirdPartyImportPlan {
  format: ThirdPartyLibraryFormat;
  formatLabel: string;
  totalSourceTracks: number;
  matchedTracks: number;
  metadataTracks: number;
  cueTracks: number;
  loopTracks: number;
  beatgridTracks: number;
  playlistCount: number;
}

export interface ThirdPartyImportResult {
  format: ThirdPartyLibraryFormat;
  matchedTracks: number;
  updatedMetadata: number;
  updatedCues: number;
  updatedLoops: number;
  updatedBeatgrids: number;
  createdPlaylists: number;
  backup: string | null;
}

interface ParsedThirdPartyTrack {
  sourceKey: string;
  filename: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  label: string;
  comment: string;
  remixer: string;
  year: number | null;
  rating: number | null;
  bpm: number | null;
  keyIndex: number | null;
  cues: { slot: number; label: string; sec: number }[];
  loops: { slot: number; label: string; startSec: number; endSec: number }[];
  beatgridOriginSec: number | null;
}

interface ParsedPlaylistNode {
  name: string;
  isFolder: boolean;
  trackKeys: string[];
  children: ParsedPlaylistNode[];
}

// Traktor MUSICAL_KEY VALUE (0..23):
// 0..11 = Major (C, Db, D, Eb, E, F, F#, G, Ab, A, Bb, B)
// 12..23 = Minor (Cm, Dbm, Dm, Ebm, Em, Fm, F#m, Gm, Abm, Am, Bbm, Bm)
const TRAKTOR_KEY_TO_CAMELOT: string[] = [
  '8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B',
  '5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A',
];

function normText(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function baseFileName(p: string): string {
  const clean = String(p || '').replace(/\\/g, '/').replace(/\/:/g, '/');
  const idx = clean.lastIndexOf('/');
  return (idx >= 0 ? clean.slice(idx + 1) : clean).trim();
}

function parseTraktorNml(doc: Document): {
  tracks: ParsedThirdPartyTrack[];
  playlists: ParsedPlaylistNode[];
} {
  const tracks: ParsedThirdPartyTrack[] = [];
  const entries = Array.from(doc.querySelectorAll('COLLECTION > ENTRY'));

  for (const el of entries) {
    const title = (el.getAttribute('TITLE') || '').trim();
    const artist = (el.getAttribute('ARTIST') || '').trim();
    const loc = el.querySelector('LOCATION');
    const dir = loc?.getAttribute('DIR') || '';
    const file = loc?.getAttribute('FILE') || '';
    const volume = loc?.getAttribute('VOLUME') || '';
    const sourceKey = `${volume}${dir}${file}`.trim().toLowerCase();
    const filename = (file || baseFileName(dir)).trim();

    const album = (el.querySelector('ALBUM')?.getAttribute('TITLE') || '').trim();
    const info = el.querySelector('INFO');
    const genre = (info?.getAttribute('GENRE') || '').trim();
    const comment = (info?.getAttribute('COMMENT') || '').trim();
    const label = (info?.getAttribute('LABEL') || '').trim();
    const remixer = (info?.getAttribute('REMIXER') || '').trim();
    const relDate = info?.getAttribute('RELEASE_DATE') || '';
    const yrMatch = relDate.match(/(19|20)\d{2}/);
    const year = yrMatch ? parseInt(yrMatch[0], 10) : null;

    const rawRating = parseInt(info?.getAttribute('RATING') || '', 10);
    const rating =
      Number.isFinite(rawRating) && rawRating > 0
        ? Math.min(5, Math.max(1, Math.round(rawRating / 51)))
        : null;

    const rawBpm = parseFloat(el.querySelector('TEMPO')?.getAttribute('BPM') || '');
    const bpm = Number.isFinite(rawBpm) && rawBpm > 20 && rawBpm < 300 ? rawBpm : null;

    let keyIndex: number | null = null;
    const mkVal = parseInt(el.querySelector('MUSICAL_KEY')?.getAttribute('VALUE') || '', 10);
    if (Number.isFinite(mkVal) && mkVal >= 0 && mkVal < TRAKTOR_KEY_TO_CAMELOT.length) {
      keyIndex = parseKeyToEngineIndex(TRAKTOR_KEY_TO_CAMELOT[mkVal]);
    } else {
      const infoKey = info?.getAttribute('KEY') || '';
      if (infoKey) keyIndex = parseKeyToEngineIndex(infoKey);
    }

    const cues: ParsedThirdPartyTrack['cues'] = [];
    const loops: ParsedThirdPartyTrack['loops'] = [];
    let beatgridOriginSec: number | null = null;

    const cueEls = Array.from(el.querySelectorAll('CUE_V2'));
    for (const ce of cueEls) {
      const cType = parseInt(ce.getAttribute('TYPE') || '0', 10);
      const startMs = parseFloat(ce.getAttribute('START') || '-1');
      const lenMs = parseFloat(ce.getAttribute('LEN') || '0');
      const hotcue = parseInt(ce.getAttribute('HOTCUE') || '-1', 10);
      const name = (ce.getAttribute('NAME') || '').trim();

      if (!Number.isFinite(startMs) || startMs < 0) continue;
      const startSec = startMs / 1000;

      if (cType === 4 && beatgridOriginSec === null) {
        beatgridOriginSec = startSec;
      } else if (cType === 5 && lenMs > 50) {
        const slot = hotcue >= 0 && hotcue < 8 ? hotcue : loops.length;
        if (slot < 8) {
          loops.push({
            slot,
            label: name || `Loop ${slot + 1}`,
            startSec,
            endSec: (startMs + lenMs) / 1000,
          });
        }
      } else if (cType === 0 || (cType >= 0 && cType <= 3 && hotcue >= 0)) {
        const slot = hotcue >= 0 && hotcue < 8 ? hotcue : cues.length;
        if (slot < 8) {
          cues.push({
            slot,
            label: name || `Cue ${slot + 1}`,
            sec: startSec,
          });
        }
      }
    }

    tracks.push({
      sourceKey,
      filename,
      title,
      artist,
      album,
      genre,
      label,
      comment,
      remixer,
      year,
      rating,
      bpm,
      keyIndex,
      cues,
      loops,
      beatgridOriginSec,
    });
  }

  const walkNode = (nodeEl: Element): ParsedPlaylistNode | null => {
    const type = (nodeEl.getAttribute('TYPE') || '').toUpperCase();
    const name = (nodeEl.getAttribute('NAME') || '').trim();
    if (!name || name === '$ROOT') {
      return null;
    }
    if (type === 'FOLDER') {
      const subNodes = nodeEl.querySelector(':scope > SUBNODES');
      const children: ParsedPlaylistNode[] = [];
      if (subNodes) {
        for (const ch of Array.from(subNodes.children)) {
          if (ch.tagName.toUpperCase() === 'NODE') {
            const parsed = walkNode(ch);
            if (parsed) children.push(parsed);
          }
        }
      }
      return { name, isFolder: true, trackKeys: [], children };
    }
    if (type === 'PLAYLIST') {
      const pks = Array.from(nodeEl.querySelectorAll('PLAYLIST > ENTRY > PRIMARYKEY'));
      const trackKeys = pks
        .map((pk) => (pk.getAttribute('KEY') || '').trim().toLowerCase())
        .filter(Boolean);
      return { name, isFolder: false, trackKeys, children: [] };
    }
    return null;
  };

  const playlists: ParsedPlaylistNode[] = [];
  const rootSubnodes = doc.querySelector('PLAYLISTS > NODE[NAME="$ROOT"] > SUBNODES');
  if (rootSubnodes) {
    for (const ch of Array.from(rootSubnodes.children)) {
      if (ch.tagName.toUpperCase() === 'NODE') {
        const parsed = walkNode(ch);
        if (parsed) playlists.push(parsed);
      }
    }
  }

  return { tracks, playlists };
}

function parseVirtualDjXml(doc: Document): {
  tracks: ParsedThirdPartyTrack[];
  playlists: ParsedPlaylistNode[];
} {
  const tracks: ParsedThirdPartyTrack[] = [];
  const songs = Array.from(doc.querySelectorAll('VirtualDJ_Database > Song'));

  for (const song of songs) {
    const filePath = (song.getAttribute('FilePath') || '').trim();
    const filename = baseFileName(filePath);
    const tags = song.querySelector('Tags');
    const scan = song.querySelector('Scan');

    const title = (tags?.getAttribute('Title') || '').trim();
    const artist = (tags?.getAttribute('Author') || '').trim();
    const album = (tags?.getAttribute('Album') || '').trim();
    const genre = (tags?.getAttribute('Genre') || '').trim();
    const label = (tags?.getAttribute('Label') || '').trim();
    const comment = (tags?.getAttribute('Comment') || '').trim();
    const remixer = (tags?.getAttribute('Remixer') || '').trim();
    const yrRaw = parseInt(tags?.getAttribute('Year') || '', 10);
    const year = Number.isFinite(yrRaw) && yrRaw > 1900 && yrRaw <= 2100 ? yrRaw : null;
    const starsRaw = parseInt(tags?.getAttribute('Stars') || '', 10);
    const rating =
      Number.isFinite(starsRaw) && starsRaw > 0
        ? Math.min(5, Math.max(1, starsRaw))
        : null;

    // VirtualDJ Scan Bpm is usually seconds-per-beat (e.g. 0.46875 -> 128 BPM)
    let bpm: number | null = null;
    const rawScanBpm = parseFloat(scan?.getAttribute('Bpm') || tags?.getAttribute('Bpm') || '');
    if (Number.isFinite(rawScanBpm) && rawScanBpm > 0) {
      const converted = rawScanBpm < 5 ? 60 / rawScanBpm : rawScanBpm;
      if (converted > 30 && converted < 300) {
        bpm = Math.round(converted * 100) / 100;
      }
    }

    const rawKey = (scan?.getAttribute('Key') || tags?.getAttribute('Key') || '').trim();
    const keyIndex = rawKey ? parseKeyToEngineIndex(rawKey) : null;

    const cues: ParsedThirdPartyTrack['cues'] = [];
    const loops: ParsedThirdPartyTrack['loops'] = [];
    let beatgridOriginSec: number | null = null;

    const pois = Array.from(song.querySelectorAll('Poi'));
    for (const poi of pois) {
      const pType = (poi.getAttribute('Type') || '').toLowerCase();
      const pos = parseFloat(poi.getAttribute('Pos') || '-1');
      if (!Number.isFinite(pos) || pos < 0) continue;
      const name = (poi.getAttribute('Name') || '').trim();
      const numRaw = parseInt(poi.getAttribute('Num') || '', 10);
      const slot = Number.isFinite(numRaw) && numRaw >= 1 && numRaw <= 8 ? numRaw - 1 : -1;

      if (pType === 'beatgrid' && beatgridOriginSec === null) {
        beatgridOriginSec = pos;
      } else if (pType === 'loop') {
        const sizeBeats = parseFloat(poi.getAttribute('Size') || '16');
        const spb = bpm && bpm > 30 ? 60 / bpm : 60 / 128;
        const durSec = Math.max(0.25, (Number.isFinite(sizeBeats) && sizeBeats > 0 ? sizeBeats : 16) * spb);
        const loopSlot = slot >= 0 ? slot : loops.length;
        if (loopSlot < 8) {
          loops.push({
            slot: loopSlot,
            label: name || `Loop ${loopSlot + 1}`,
            startSec: pos,
            endSec: pos + durSec,
          });
        }
      } else if (pType === 'cue') {
        const cueSlot = slot >= 0 ? slot : cues.length;
        if (cueSlot < 8) {
          cues.push({
            slot: cueSlot,
            label: name || `Cue ${cueSlot + 1}`,
            sec: pos,
          });
        }
      }
    }

    tracks.push({
      sourceKey: filePath.toLowerCase(),
      filename,
      title,
      artist,
      album,
      genre,
      label,
      comment,
      remixer,
      year,
      rating,
      bpm,
      keyIndex,
      cues,
      loops,
      beatgridOriginSec,
    });
  }

  return { tracks, playlists: [] };
}

function parseThirdPartyDocument(xmlText: string): {
  format: ThirdPartyLibraryFormat;
  tracks: ParsedThirdPartyTrack[];
  playlists: ParsedPlaylistNode[];
} {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Selected file is not valid XML / NML.');
  }
  const rootTag = doc.documentElement?.tagName?.toUpperCase() || '';
  if (rootTag === 'NML') {
    const parsed = parseTraktorNml(doc);
    return { format: 'traktor_nml', ...parsed };
  }
  if (rootTag === 'VIRTUALDJ_DATABASE') {
    const parsed = parseVirtualDjXml(doc);
    return { format: 'virtualdj_xml', ...parsed };
  }
  return { format: 'unknown', tracks: [], playlists: [] };
}

function buildEngineTrackMatcher(libTracks: TrackRow[]) {
  const byFile = new Map<string, TrackRow>();
  const byArtistTitle = new Map<string, TrackRow>();
  for (const t of libTracks) {
    const fn = (t.filename || baseFileName(t.path)).toLowerCase();
    if (fn && !byFile.has(fn)) byFile.set(fn, t);
    const at = `${normText(t.artist)}|${normText(t.title)}`;
    if (at.length > 3 && !byArtistTitle.has(at)) byArtistTitle.set(at, t);
  }
  return (src: ParsedThirdPartyTrack): TrackRow | null => {
    const fn = src.filename.toLowerCase();
    if (fn && byFile.has(fn)) return byFile.get(fn)!;
    const at = `${normText(src.artist)}|${normText(src.title)}`;
    if (at.length > 3 && byArtistTitle.has(at)) return byArtistTitle.get(at)!;
    return null;
  };
}

function countPlaylists(nodes: ParsedPlaylistNode[]): number {
  let n = 0;
  for (const node of nodes) {
    n += 1 + countPlaylists(node.children);
  }
  return n;
}

export function previewThirdPartyImport(
  lib: EngineLibrary,
  xmlText: string
): ThirdPartyImportPlan {
  const { format, tracks, playlists } = parseThirdPartyDocument(xmlText);
  if (format === 'unknown') {
    throw new Error(
      'Unrecognized file format. Please choose a Traktor Pro collection.nml or VirtualDJ database.xml file.'
    );
  }
  const matchTrack = buildEngineTrackMatcher(lib.tracks());
  let matchedTracks = 0;
  let metadataTracks = 0;
  let cueTracks = 0;
  let loopTracks = 0;
  let beatgridTracks = 0;

  for (const src of tracks) {
    const matched = matchTrack(src);
    if (!matched) continue;
    matchedTracks += 1;
    if (
      src.title ||
      src.artist ||
      src.genre ||
      src.album ||
      src.label ||
      src.comment ||
      src.keyIndex !== null ||
      src.rating !== null
    ) {
      metadataTracks += 1;
    }
    if (src.cues.length > 0) cueTracks += 1;
    if (src.loops.length > 0) loopTracks += 1;
    if (!matched.isBeatGridLocked && src.bpm && src.beatgridOriginSec !== null) {
      beatgridTracks += 1;
    }
  }

  return {
    format,
    formatLabel: format === 'traktor_nml' ? 'Traktor Pro (collection.nml)' : 'VirtualDJ (database.xml)',
    totalSourceTracks: tracks.length,
    matchedTracks,
    metadataTracks,
    cueTracks,
    loopTracks,
    beatgridTracks,
    playlistCount: countPlaylists(playlists),
  };
}

export function importThirdPartyIntoLibrary(
  lib: EngineLibrary,
  xmlText: string
): ThirdPartyImportResult {
  const { format, tracks, playlists } = parseThirdPartyDocument(xmlText);
  if (format === 'unknown') {
    throw new Error('Unsupported format. Expected Traktor collection.nml or VirtualDJ database.xml.');
  }

  const libTracks = lib.tracks();
  const matchTrack = buildEngineTrackMatcher(libTracks);

  let backup: string | null = null;
  const ensureBackup = () => {
    if (!backup) {
      backup = lib.backup(
        format === 'traktor_nml' ? 'Import Traktor NML' : 'Import VirtualDJ XML'
      );
    }
  };

  const sourceKeyToEngineId = new Map<string, number>();
  const metaUpdates = new Map<number, Partial<TrackRow>>();
  const cueUpdates = new Map<number, Uint8Array>();
  const loopUpdates = new Map<number, { loops: Uint8Array; activeOnLoadMask: number }>();
  const beatUpdates = new Map<number, { beatData: Uint8Array; bpm?: number }>();

  for (const src of tracks) {
    const matched = matchTrack(src);
    if (!matched) continue;
    if (src.sourceKey) sourceKeyToEngineId.set(src.sourceKey, matched.id);

    const patch: Partial<TrackRow> = {};
    if (src.title) patch.title = src.title;
    if (src.artist) patch.artist = src.artist;
    if (src.album) patch.album = src.album;
    if (src.genre) patch.genre = src.genre;
    if (src.label) patch.label = src.label;
    if (src.comment) patch.comment = src.comment;
    if (src.remixer) patch.remixer = src.remixer;
    if (src.year !== null) patch.year = src.year;
    if (src.rating !== null) patch.rating = src.rating;
    if (src.bpm !== null) patch.bpmAnalyzed = src.bpm;
    if (src.keyIndex !== null) patch.key = src.keyIndex;

    if (Object.keys(patch).length > 0) {
      metaUpdates.set(matched.id, patch);
    }

    const sr = matched.sample_rate || 44100;

    if (src.cues.length > 0) {
      const slots: QuickCueSlot[] = Array.from({ length: 8 }, (_, i) => ({
        label: '',
        pos: -1,
        colour: new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]),
      }));
      let firstPos = -1;
      for (const c of src.cues) {
        if (c.slot < 0 || c.slot >= 8) continue;
        const posSamples = Math.max(0, c.sec) * sr;
        slots[c.slot] = {
          label: c.label,
          pos: posSamples,
          colour: new Uint8Array(DEFAULT_COLOURS[c.slot % DEFAULT_COLOURS.length]),
        };
        if (firstPos < 0 || posSamples < firstPos) firstPos = posSamples;
      }
      cueUpdates.set(matched.id, encodeQuickCues(slots, firstPos));
    }

    if (src.loops.length > 0) {
      const slots: LoopSlot[] = Array.from({ length: 8 }, (_, i) => ({
        label: '',
        startPos: -1,
        endPos: -1,
        isStartSet: false,
        isEndSet: false,
        isActiveOnLoad: false,
        colour: new Uint8Array(DEFAULT_COLOURS[i % DEFAULT_COLOURS.length]),
      }));
      for (const lp of src.loops) {
        if (lp.slot < 0 || lp.slot >= 8 || lp.endSec <= lp.startSec) continue;
        slots[lp.slot] = {
          label: lp.label,
          startPos: Math.max(0, lp.startSec) * sr,
          endPos: lp.endSec * sr,
          isStartSet: true,
          isEndSet: true,
          isActiveOnLoad: false,
          colour: new Uint8Array(DEFAULT_COLOURS[lp.slot % DEFAULT_COLOURS.length]),
        };
      }
      const enc = encodeLoops(slots);
      loopUpdates.set(matched.id, {
        loops: enc.blob,
        activeOnLoadMask: enc.activeOnLoadMask,
      });
    }

    if (!matched.isBeatGridLocked && src.bpm && src.beatgridOriginSec !== null) {
      const lenSec = matched.length > 1e5 ? matched.length / 1e7 : matched.length || 240;
      const lenSamples = Math.max(sr * 30, Math.round(lenSec * sr));
      const beatBlob = buildBeatData(sr, lenSamples, src.bpm, src.beatgridOriginSec * sr);
      beatUpdates.set(matched.id, { beatData: beatBlob, bpm: src.bpm });
    }
  }

  let updatedMetadata = 0;
  let updatedCues = 0;
  let updatedLoops = 0;
  let updatedBeatgrids = 0;
  let createdPlaylists = 0;

  if (metaUpdates.size > 0) {
    ensureBackup();
    updatedMetadata = lib.updateTracksMetadata(metaUpdates, { skipBackup: true }).updated;
  }
  if (cueUpdates.size > 0) {
    ensureBackup();
    updatedCues = lib.writeQuickCues(cueUpdates);
  }
  if (loopUpdates.size > 0) {
    ensureBackup();
    updatedLoops = lib.writeLoops(loopUpdates);
  }
  if (beatUpdates.size > 0) {
    ensureBackup();
    updatedBeatgrids = lib.writeBeatGrids(beatUpdates);
  }

  if (playlists.length > 0) {
    const existingPl = lib.playlists();
    const existingByKey = new Map<string, number>();
    for (const p of existingPl) {
      existingByKey.set(`${p.parent ?? 0}:${p.title.trim().toLowerCase()}`, p.id);
    }

    const walkImport = (nodes: ParsedPlaylistNode[], parentId: number | null) => {
      for (const node of nodes) {
        const cleanName = node.name.trim();
        if (!cleanName) continue;
        const mapKey = `${parentId ?? 0}:${cleanName.toLowerCase()}`;

        if (node.isFolder) {
          let folderId = existingByKey.get(mapKey);
          if (!folderId) {
            ensureBackup();
            folderId = lib.createPlaylist(cleanName, parentId).id;
            existingByKey.set(mapKey, folderId);
            createdPlaylists += 1;
          }
          walkImport(node.children, folderId);
        } else {
          const tids = node.trackKeys
            .map((k) => sourceKeyToEngineId.get(k))
            .filter((x): x is number => Boolean(x));
          if (!tids.length) continue;
          let listId = existingByKey.get(mapKey);
          if (!listId) {
            ensureBackup();
            listId = lib.createPlaylist(cleanName, parentId).id;
            existingByKey.set(mapKey, listId);
            createdPlaylists += 1;
          }
          lib.addTracksToPlaylist(listId, tids, true);
        }
      }
    };
    walkImport(playlists, null);
  }

  return {
    format,
    matchedTracks: sourceKeyToEngineId.size,
    updatedMetadata,
    updatedCues,
    updatedLoops,
    updatedBeatgrids,
    createdPlaylists,
    backup,
  };
}
