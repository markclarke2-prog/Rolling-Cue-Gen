import type { TrackRow } from './engineLib';

export interface WebBpmSource {
  title: string;
  url: string;
}

export interface WebBpmResult {
  trackId: number;
  found: boolean;
  bpm: number | null;
  confidence: 'high' | 'medium' | 'low';
  matchedArtist?: string;
  matchedTitle?: string;
  genre?: string;
  note?: string;
  sources: WebBpmSource[];
  cached?: boolean;
  error?: string;
}

interface CacheEntry {
  expiresAt: number;
  data: Omit<WebBpmResult, 'trackId' | 'cached'>;
}

const STORAGE_KEY = 'rcg_web_bpm_cache_v2';
const FOUND_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days
const MISS_TTL_MS = 1000 * 60 * 20; // 20 minutes
const MAX_CACHE_ENTRIES = 500;

let memoryCache: Map<string, CacheEntry> | null = null;

function cleanPart(raw?: string): string {
  if (!raw) return '';
  let s = raw
    .replace(/\.(mp3|wav|flac|aiff|aif|m4a|ogg|aac|alac|opus|wma)$/i, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (let i = 0; i < 3; i++) {
    const prev = s;
    s = s
      .replace(/^\s*(?:\[[^\]]{1,24}\]|\(\d{2,3}(?:\.\d+)?\s*(?:bpm)?\)|\(\d{1,2}[ABmd]\))\s*[-–—._)]*\s*/i, '')
      .replace(/^\s*(?:\d{1,3}(?:\.\d+)?\s*(?:bpm)?|\d{1,2}[ABmd])\s*[-–—._)]\s+/i, '');
    if (s === prev) break;
  }
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function trackWebCacheKey(track: TrackRow): string {
  const artist = cleanPart(track.artist);
  const title = cleanPart(track.title);
  const remixer = cleanPart(track.remixer);
  if (artist || title) {
    return `${artist}||${title}||${remixer}`;
  }
  return `file||${cleanPart(track.filename || track.path)}`;
}

function loadCache(): Map<string, CacheEntry> {
  if (memoryCache) return memoryCache;
  memoryCache = new Map();
  try {
    if (typeof window === 'undefined' || !window.localStorage) return memoryCache;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return memoryCache;
    const parsed = JSON.parse(raw) as Record<string, CacheEntry>;
    const now = Date.now();
    for (const [k, entry] of Object.entries(parsed)) {
      if (entry && typeof entry.expiresAt === 'number' && entry.expiresAt > now && entry.data) {
        memoryCache.set(k, entry);
      }
    }
  } catch {
    // ignore storage errors
  }
  return memoryCache;
}

function persistCache(cache: Map<string, CacheEntry>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const now = Date.now();
    const entries = Array.from(cache.entries()).filter(([, v]) => v.expiresAt > now);
    const trimmed = entries.slice(-MAX_CACHE_ENTRIES);
    const obj: Record<string, CacheEntry> = {};
    for (const [k, v] of trimmed) {
      obj[k] = v;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // ignore quota errors
  }
}

export function getCachedWebBpm(track: TrackRow): WebBpmResult | null {
  const cache = loadCache();
  const key = trackWebCacheKey(track);
  const entry = cache.get(key);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  return {
    trackId: track.id,
    ...entry.data,
    cached: true,
  };
}

export async function lookupWebBpmsBatch(
  tracks: TrackRow[],
  options?: {
    forceRefresh?: boolean;
    shouldStop?: () => boolean;
    onProgress?: (done: number, total: number, detail: string) => void;
  }
): Promise<Map<number, WebBpmResult>> {
  const out = new Map<number, WebBpmResult>();
  if (!tracks.length) return out;

  const cache = loadCache();
  const uncached: TrackRow[] = [];

  for (const t of tracks) {
    if (!options?.forceRefresh) {
      const hit = getCachedWebBpm(t);
      if (hit) {
        out.set(t.id, hit);
        continue;
      }
    }
    uncached.push(t);
  }

  let completed = out.size;
  const total = tracks.length;
  if (uncached.length === 0) {
    options?.onProgress?.(total, total, 'Loaded original BPMs from cache');
    return out;
  }

  const chunkSize = 3;
  let dirtyCache = false;
  const desktopLookup =
    typeof window !== 'undefined' && typeof window.electronAPI?.lookupWebBpm === 'function'
      ? window.electronAPI.lookupWebBpm
      : null;

  for (let i = 0; i < uncached.length; i += chunkSize) {
    if (options?.shouldStop?.()) break;
    const chunk = uncached.slice(i, i + chunkSize);
    const lead = chunk[0];
    const leadLabel = [lead.artist, lead.title].filter(Boolean).join(' - ') || lead.filename || `Track #${lead.id}`;
    options?.onProgress?.(
      completed,
      total,
      `Searching web original BPM (${completed + 1}/${total}): ${leadLabel}`
    );

    const payloadTracks = chunk.map((t) => ({
      id: t.id,
      title: t.title || '',
      artist: t.artist || '',
      remixer: t.remixer || '',
      album: t.album || '',
      filename: t.filename || '',
      currentBpm: t.bpmAnalyzed || 0,
    }));

    try {
      let data: { results?: WebBpmResult[]; error?: string } | null = null;
      let errMsg: string | null = null;

      if (desktopLookup) {
        data = await desktopLookup(payloadTracks);
        if (data?.error && !data.results?.length) {
          errMsg = data.error;
        }
      } else {
        const resp = await fetch('/api/bpm-lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tracks: payloadTracks }),
        });
        const contentType = resp.headers.get('content-type') || '';

        if (!resp.ok) {
          const errPayload = contentType.includes('application/json')
            ? ((await resp.json().catch(() => ({}))) as { error?: string })
            : {};
          errMsg =
            errPayload.error ||
            (resp.status === 404
              ? 'Web BPM search endpoint is unavailable in offline/static mode.'
              : `Web BPM search failed (HTTP ${resp.status}).`);
        } else if (!contentType.includes('application/json')) {
          errMsg = 'Web BPM search server endpoint is not active in this build.';
        } else {
          data = (await resp.json()) as { results?: WebBpmResult[] };
        }
      }

      if (errMsg || !data) {
        const msg = errMsg || 'Web BPM search returned an empty response.';
        for (const t of chunk) {
          out.set(t.id, {
            trackId: t.id,
            found: false,
            bpm: null,
            confidence: 'low',
            sources: [],
            error: msg,
          });
        }
      } else {
        const byId = new Map<number, WebBpmResult>();
        for (const r of data.results ?? []) {
          byId.set(r.trackId, r);
        }

        for (const t of chunk) {
          const res: WebBpmResult = byId.get(t.id) || {
            trackId: t.id,
            found: false,
            bpm: null,
            confidence: 'low',
            sources: [],
            note: 'No response returned for track',
          };
          out.set(t.id, res);

          if (!res.error) {
            const key = trackWebCacheKey(t);
            const { trackId: _tid, cached: _c, ...cacheable } = res;
            cache.set(key, {
              expiresAt: Date.now() + (res.found ? FOUND_TTL_MS : MISS_TTL_MS),
              data: cacheable,
            });
            dirtyCache = true;
          }
        }
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Could not reach web BPM search service.';
      for (const t of chunk) {
        out.set(t.id, {
          trackId: t.id,
          found: false,
          bpm: null,
          confidence: 'low',
          sources: [],
          error: msg,
        });
      }
    }

    completed += chunk.length;
  }

  if (dirtyCache) {
    persistCache(cache);
  }

  return out;
}
