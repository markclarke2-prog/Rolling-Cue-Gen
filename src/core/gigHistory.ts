/**
 * Gig History, Most-Played & "Unplayed Gems" Analytics for Engine DJ libraries.
 * - Safely inspects Engine DJ History / Historylist / HistorylistEntity tables when present
 * - Falls back cleanly when a library has no history tables yet
 * - Surfaces Recent Gig Sessions (with Mixcloud/YouTube .txt & .csv recap export),
 *   Most-Played tracks, and Unplayed Gems (4-5 star or cued tracks never played in History)
 */

import { EngineLibrary, TrackRow, decodeQuickCues } from './engineLib';
import { fmtTime, keyName } from './planRunner';

export interface GigSessionTrack {
  position: number;
  trackId: number;
  track: TrackRow | null;
  title: string;
  artist: string;
  bpm: number;
  keyLabel: string;
  playedAt: string | null;
}

export interface GigSession {
  id: number;
  title: string;
  dateLabel: string;
  sortTimestamp: number;
  trackCount: number;
  tracks: GigSessionTrack[];
}

export interface PlayedTrackStat {
  track: TrackRow;
  playCount: number;
  lastPlayedLabel: string;
  lastPlayedTs: number;
}

export interface UnplayedGemItem {
  track: TrackRow;
  cueCount: number;
  rating: number;
  reason: string;
}

export interface GigHistoryReport {
  sessions: GigSession[];
  mostPlayed: PlayedTrackStat[];
  unplayedGems: UnplayedGemItem[];
  totalHistoryPlays: number;
  uniquePlayedTracks: number;
  hasHistoryTables: boolean;
  schemaNote: string;
}

function formatEpoch(raw: unknown): { label: string; ts: number } {
  if (raw === null || raw === undefined || raw === '') {
    return { label: 'Unknown date', ts: 0 };
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime()) && d.getFullYear() >= 2000 && d.getFullYear() <= 2100) {
      return {
        label: d.toLocaleDateString(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        }),
        ts: ms,
      };
    }
  }
  const s = String(raw).trim();
  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed)) {
    const d = new Date(parsed);
    return {
      label: d.toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }),
      ts: parsed,
    };
  }
  return { label: s || 'Session', ts: 0 };
}

function getTableColumns(lib: EngineLibrary, tableName: string): Set<string> {
  try {
    const res = lib.db.exec(`PRAGMA table_info("${tableName}")`);
    if (!res.length) return new Set();
    return new Set(res[0].values.map((r) => String(r[1])));
  } catch {
    return new Set();
  }
}

function getExistingTables(lib: EngineLibrary): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const res = lib.db.exec(
      `SELECT name FROM sqlite_master WHERE type='table'`
    );
    if (res.length) {
      for (const row of res[0].values) {
        const name = String(row[0]);
        map.set(name.toLowerCase(), name);
      }
    }
  } catch {
    // ignore
  }
  return map;
}

export function analyzeGigHistory(
  lib: EngineLibrary,
  tracks: TrackRow[]
): GigHistoryReport {
  const trackMap = new Map<number, TrackRow>();
  for (const t of tracks) {
    trackMap.set(t.id, t);
  }

  const tables = getExistingTables(lib);
  const sessions: GigSession[] = [];
  const playCounts = new Map<number, { count: number; lastTs: number; lastLabel: string }>();

  const recordPlay = (trackId: number, ts: number, label: string) => {
    const cur = playCounts.get(trackId);
    if (!cur) {
      playCounts.set(trackId, { count: 1, lastTs: ts, lastLabel: label });
    } else {
      cur.count += 1;
      if (ts >= cur.lastTs) {
        cur.lastTs = ts;
        cur.lastLabel = label;
      }
    }
  };

  let hasHistoryTables = false;
  let schemaNote = '';

  const histTable =
    tables.get('historylist') ||
    tables.get('history') ||
    null;
  const histEntityTable =
    tables.get('historylistentity') ||
    tables.get('historylisttracklist') ||
    tables.get('historyentity') ||
    null;

  if (histTable && histEntityTable) {
    hasHistoryTables = true;
    const hCols = getTableColumns(lib, histTable);
    const eCols = getTableColumns(lib, histEntityTable);

    const hIdCol = hCols.has('id') ? 'id' : 'rowid';
    const hTitleCol = hCols.has('title')
      ? 'title'
      : hCols.has('name')
        ? 'name'
        : null;
    const hDateCol = hCols.has('startTime')
      ? 'startTime'
      : hCols.has('dateCreated')
        ? 'dateCreated'
        : hCols.has('lastEditTime')
          ? 'lastEditTime'
          : null;

    const eListCol = eCols.has('listId')
      ? 'listId'
      : eCols.has('historylistId')
        ? 'historylistId'
        : eCols.has('historyId')
          ? 'historyId'
          : null;
    const eTrackCol = eCols.has('trackId') ? 'trackId' : null;
    const eStartCol = eCols.has('startTime')
      ? 'startTime'
      : eCols.has('playTime')
        ? 'playTime'
        : null;

    if (eListCol && eTrackCol) {
      try {
        const listRes = lib.db.exec(
          `SELECT "${hIdCol}", ${hTitleCol ? `"${hTitleCol}"` : "''"}, ${
            hDateCol ? `"${hDateCol}"` : 'NULL'
          } FROM "${histTable}" ORDER BY "${hIdCol}" DESC`
        );
        const rawLists = listRes.length ? listRes[0].values : [];

        for (const row of rawLists) {
          const listId = Number(row[0]);
          const rawTitle = String(row[1] || '').trim();
          const dateInfo = formatEpoch(row[2]);

          const entRes = lib.db.exec(
            `SELECT "${eTrackCol}", ${
              eStartCol ? `"${eStartCol}"` : 'NULL'
            } FROM "${histEntityTable}" WHERE "${eListCol}" = ${Math.trunc(listId)} ORDER BY rowid ASC`
          );
          const entRows = entRes.length ? entRes[0].values : [];
          if (entRows.length === 0) continue;

          const sessionTracks: GigSessionTrack[] = [];
          let sessionTs = dateInfo.ts;
          let sessionDateLabel = dateInfo.label;

          entRows.forEach((er, idx) => {
            const trackId = Number(er[0]);
            const playedInfo = formatEpoch(er[1]);
            if (playedInfo.ts > 0 && sessionTs === 0) {
              sessionTs = playedInfo.ts;
              sessionDateLabel = playedInfo.label;
            }
            const t = trackMap.get(trackId) ?? null;
            sessionTracks.push({
              position: idx + 1,
              trackId,
              track: t,
              title: t?.title || t?.filename || `Track #${trackId}`,
              artist: t?.artist || 'Unknown Artist',
              bpm: Number(t?.bpmAnalyzed || 0),
              keyLabel: keyName(t?.key),
              playedAt: playedInfo.ts > 0 ? playedInfo.label : null,
            });
            recordPlay(
              trackId,
              playedInfo.ts || sessionTs,
              playedInfo.ts > 0 ? playedInfo.label : sessionDateLabel
            );
          });

          sessions.push({
            id: listId,
            title: rawTitle || `Gig Session #${listId}`,
            dateLabel: sessionDateLabel,
            sortTimestamp: sessionTs || listId,
            trackCount: sessionTracks.length,
            tracks: sessionTracks,
          });
        }
        schemaNote = `Read from Engine DJ ${histTable} / ${histEntityTable} tables.`;
      } catch {
        schemaNote = 'Engine DJ history table schema could not be read cleanly.';
      }
    }
  }

  if (sessions.length === 0) {
    const trackCols = getTableColumns(lib, 'Track');
    const hasLastPlayed = trackCols.has('timeLastPlayed');
    const hasIsPlayed = trackCols.has('isPlayed');
    if (hasLastPlayed || hasIsPlayed) {
      try {
        const res = lib.db.exec(
          `SELECT id, ${hasIsPlayed ? 'isPlayed' : '0'}, ${
            hasLastPlayed ? 'timeLastPlayed' : 'NULL'
          } FROM Track WHERE ${
            hasIsPlayed ? 'isPlayed > 0' : 'timeLastPlayed IS NOT NULL AND timeLastPlayed > 0'
          }`
        );
        if (res.length && res[0].values.length > 0) {
          const fallbackTracks: GigSessionTrack[] = [];
          res[0].values.forEach((r, idx) => {
            const trackId = Number(r[0]);
            const lp = formatEpoch(r[2]);
            const t = trackMap.get(trackId) ?? null;
            recordPlay(trackId, lp.ts, lp.label);
            fallbackTracks.push({
              position: idx + 1,
              trackId,
              track: t,
              title: t?.title || t?.filename || `Track #${trackId}`,
              artist: t?.artist || 'Unknown Artist',
              bpm: Number(t?.bpmAnalyzed || 0),
              keyLabel: keyName(t?.key),
              playedAt: lp.ts > 0 ? lp.label : null,
            });
          });
          if (fallbackTracks.length > 0) {
            sessions.push({
              id: 1,
              title: 'Played Tracks (Track.isPlayed)',
              dateLabel: 'Library History',
              sortTimestamp: Date.now(),
              trackCount: fallbackTracks.length,
              tracks: fallbackTracks,
            });
            schemaNote =
              'No separate Historylist sessions in this m.db — built from Engine DJ Track played flags.';
          }
        }
      } catch {
        // ignore
      }
    }
    if (!schemaNote) {
      schemaNote = hasHistoryTables
        ? 'History tables exist in m.db, but no played sessions have been recorded yet.'
        : 'This m.db has no Engine DJ History sessions yet (Engine OS records sessions in hm.db / Historylist on Prime hardware).';
    }
  }

  sessions.sort((a, b) => b.sortTimestamp - a.sortTimestamp);

  const mostPlayed: PlayedTrackStat[] = [];
  let totalHistoryPlays = 0;
  for (const [tid, stat] of playCounts.entries()) {
    totalHistoryPlays += stat.count;
    const t = trackMap.get(tid);
    if (!t) continue;
    mostPlayed.push({
      track: t,
      playCount: stat.count,
      lastPlayedLabel: stat.lastLabel,
      lastPlayedTs: stat.lastTs,
    });
  }
  mostPlayed.sort((a, b) => {
    if (b.playCount !== a.playCount) return b.playCount - a.playCount;
    return b.lastPlayedTs - a.lastPlayedTs;
  });

  const unplayedGems: UnplayedGemItem[] = [];
  for (const t of tracks) {
    if (playCounts.has(t.id)) continue;
    const rating = Number(t.rating || 0);
    let cueCount = Number(t.cue_count ?? -1);
    if (cueCount < 0) {
      if (t.quickCues) {
        const dec = decodeQuickCues(t.quickCues);
        cueCount = dec.cues.filter((c) => c.pos >= 0).length;
      } else {
        cueCount = 0;
      }
    }
    if (rating >= 4 || cueCount >= 3) {
      const reasons: string[] = [];
      if (rating >= 4) reasons.push(`${rating}★ rated`);
      if (cueCount >= 3) reasons.push(`${cueCount} hot cues prepped`);
      unplayedGems.push({
        track: t,
        cueCount,
        rating,
        reason: reasons.join(' · '),
      });
    }
  }

  unplayedGems.sort((a, b) => {
    if (b.rating !== a.rating) return b.rating - a.rating;
    return b.cueCount - a.cueCount;
  });

  return {
    sessions,
    mostPlayed,
    unplayedGems,
    totalHistoryPlays,
    uniquePlayedTracks: playCounts.size,
    hasHistoryTables,
    schemaNote,
  };
}

export function formatSetlistRecapText(session: GigSession): string {
  const header = [
    `${session.title} — ${session.dateLabel}`,
    `${session.trackCount} tracks`,
    '------------------------------------------------------------',
  ];
  const rows = session.tracks.map((st) => {
    const num = String(st.position).padStart(2, '0');
    const meta: string[] = [];
    if (st.bpm > 0) meta.push(`${st.bpm.toFixed(1)} BPM`);
    if (st.keyLabel) meta.push(st.keyLabel);
    if (st.track?.length) meta.push(fmtTime(st.track.length * 1000));
    const suffix = meta.length ? ` [${meta.join(' | ')}]` : '';
    return `${num}. ${st.artist} - ${st.title}${suffix}`;
  });
  return [...header, ...rows, ''].join('\n');
}

function csvCell(val: string | number): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function formatSetlistRecapCsv(session: GigSession): string {
  const lines = ['Position,Artist,Title,BPM,Key,Duration,Genre,PlayedAt'];
  for (const st of session.tracks) {
    lines.push(
      [
        st.position,
        st.artist,
        st.title,
        st.bpm > 0 ? st.bpm.toFixed(1) : '',
        st.keyLabel,
        st.track?.length ? fmtTime(st.track.length * 1000) : '',
        st.track?.genre || '',
        st.playedAt || session.dateLabel,
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return lines.join('\n') + '\n';
}
