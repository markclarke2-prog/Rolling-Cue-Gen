import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

interface TrackLookupRequest {
  id: number;
  title?: string;
  artist?: string;
  remixer?: string;
  album?: string;
  filename?: string;
  currentBpm?: number;
}

interface WebBpmSource {
  title: string;
  url: string;
}

interface WebBpmLookupResult {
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

type CacheableWebBpm = Omit<WebBpmLookupResult, 'trackId' | 'cached'>;

// Server-side in-memory cache so repeat checks across playlists return instantly
const lookupCache = new Map<string, { expiresAt: number; data: CacheableWebBpm }>();
const CACHE_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .trim();
}

function cleanTrackString(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/\.(mp3|wav|flac|aiff|aif|m4a|ogg|aac|alac|opus|wma)$/i, '')
    .replace(/\[(?:320\s*kbps|256\s*kbps|128\s*kbps|flac|wav|mp3|clean|dirty|intro|outro|extended|radio|master)\]/gi, ' ')
    .replace(/^\s*\d{1,3}\s*[-._)]\s+/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function deriveTrackQuery(req: TrackLookupRequest): {
  artist: string;
  title: string;
  remixer: string;
  displayQuery: string;
  cacheKey: string;
} {
  let artist = cleanTrackString(req.artist);
  let title = cleanTrackString(req.title);
  const remixer = cleanTrackString(req.remixer);

  if ((!artist || !title) && req.filename) {
    const cleanedFile = cleanTrackString(req.filename);
    const sepMatch = cleanedFile.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (sepMatch) {
      if (!artist) artist = sepMatch[1].trim();
      if (!title) title = sepMatch[2].trim();
    } else if (!title) {
      title = cleanedFile;
    }
  }

  const parts = [artist, title].filter(Boolean);
  let displayQuery = parts.join(' - ');
  if (remixer && !displayQuery.toLowerCase().includes(remixer.toLowerCase())) {
    displayQuery = `${displayQuery} (${remixer} Remix)`;
  }

  const cacheKey = `${artist.toLowerCase()}||${title.toLowerCase()}||${remixer.toLowerCase()}`;
  return { artist, title, remixer, displayQuery, cacheKey };
}

function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w.length > 0 && !['feat', 'ft', 'featuring', 'the', 'and', 'a', 'an', 'of'].includes(w));
}

function tokenOverlapScore(target: string, candidate: string): number {
  const a = tokenize(target);
  const b = tokenize(candidate);
  if (!a.length || !b.length) return 0;
  const setB = new Set(b);
  let hits = 0;
  for (const w of a) {
    if (setB.has(w)) hits++;
  }
  const recall = hits / a.length;
  const precision = hits / b.length;
  return recall * 0.72 + precision * 0.28;
}

function scoreTrackCandidate(
  queryArtist: string,
  queryTitle: string,
  queryRemixer: string,
  candArtist: string,
  candTitle: string
): number {
  const stripMixSuffix = (s: string) =>
    s
      .replace(/\((?:original|extended|club|radio|clean|dirty|intro|outro)\s*(?:mix|edit|version)?\)/gi, '')
      .replace(/\s*[-–—]\s*(?:original|extended|club|radio)\s*(?:mix|edit|version)\s*$/i, '')
      .trim();
  const stripFeat = (s: string) =>
    s
      .replace(/\((?:feat\.?|ft\.?|featuring|with)\s+[^)]+\)/gi, '')
      .replace(/\b(?:feat\.?|ft\.?|featuring)\s+.+$/i, '')
      .trim();

  const normQueryTitle = stripFeat(stripMixSuffix(queryTitle));
  const normCandTitle = stripFeat(stripMixSuffix(candTitle));

  const titleScore = Math.max(
    tokenOverlapScore(queryTitle, candTitle),
    normQueryTitle ? tokenOverlapScore(normQueryTitle, candTitle) : 0,
    normQueryTitle && normCandTitle ? tokenOverlapScore(normQueryTitle, normCandTitle) : 0
  );
  const artistScore = queryArtist
    ? Math.max(
        tokenOverlapScore(queryArtist, candArtist),
        tokenOverlapScore(queryArtist, `${candArtist} ${candTitle}`) * 0.9
      )
    : 0.7;

  let score = queryArtist ? titleScore * 0.62 + artistScore * 0.38 : titleScore;

  // Prefer matching remix vs original version accurately
  const wantsRemix = Boolean(queryRemixer) || /\b(remix|vip|bootleg|rework|flip)\b/i.test(queryTitle);
  const candIsRemix = /\b(remix|vip|bootleg|rework|flip|sped up|slowed|nightcore|acoustic|karaoke|tribute|cover|instrumental)\b/i.test(
    candTitle
  );
  if (wantsRemix && queryRemixer) {
    if (candTitle.toLowerCase().includes(queryRemixer.toLowerCase())) score += 0.12;
  } else if (!wantsRemix && candIsRemix) {
    score -= 0.22;
  }

  // Strongly penalize cover/karaoke/tribute bands if artist doesn't match
  if (/\b(karaoke|tribute|cover|made famous|piano version|8-bit|lullaby)\b/i.test(`${candArtist} ${candTitle}`)) {
    score -= 0.4;
  }

  return Math.max(0, Math.min(1, score));
}

function normalizeBpm(val: unknown): number | null {
  const num =
    typeof val === 'number'
      ? val
      : typeof val === 'string'
      ? Number(val.replace(/[^\d.]/g, ''))
      : NaN;
  if (!Number.isFinite(num) || num < 40 || num > 250) return null;
  return Math.round(num * 100) / 100;
}

interface SongBpmCard {
  href: string;
  artist: string;
  title: string;
  bpm: number;
  key?: string;
  duration?: string;
}

function parseSongBpmSearchCards(html: string): SongBpmCard[] {
  const cards: SongBpmCard[] = [];
  const anchorRe = /<a\b[^>]*href="(\/@[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;

  while ((m = anchorRe.exec(html)) !== null) {
    const href = m[1];
    const body = m[2];
    const bpmMatch = body.match(/<span[^>]*>\s*BPM\s*<\/span>\s*<span[^>]*>\s*(\d{2,3}(?:\.\d+)?)\s*<\/span>/i);
    if (!bpmMatch) continue;
    const bpm = normalizeBpm(bpmMatch[1]);
    if (!bpm) continue;

    const pMatches = [...body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((pm) =>
      decodeHtmlEntities(pm[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '))
    );
    const artist = pMatches[0] || '';
    const title = pMatches[1] || '';
    if (!title) continue;

    const keyMatch = body.match(/<span[^>]*>\s*Key\s*<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/i);
    const durMatch = body.match(/<span[^>]*>\s*Duration\s*<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/i);

    cards.push({
      href,
      artist,
      title,
      bpm,
      key: keyMatch ? decodeHtmlEntities(keyMatch[1].replace(/<[^>]+>/g, '')) : undefined,
      duration: durMatch ? decodeHtmlEntities(durMatch[1].replace(/<[^>]+>/g, '')) : undefined,
    });
  }

  return cards;
}

async function lookupViaSongBpm(
  artist: string,
  title: string,
  remixer: string
): Promise<CacheableWebBpm | null> {
  try {
    const searchQuery = [artist, title, remixer].filter(Boolean).join(' ').trim();
    if (!searchQuery) return null;

    const resp = await fetch('https://songbpm.com/searches', {
      method: 'POST',
      headers: {
        'User-Agent': BROWSER_UA,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html,application/xhtml+xml',
      },
      body: `query=${encodeURIComponent(searchQuery)}`,
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });

    if (!resp.ok) return null;
    const html = await resp.text();
    const cards = parseSongBpmSearchCards(html);
    if (!cards.length) return null;

    let bestCard: SongBpmCard | null = null;
    let bestScore = 0;

    for (const card of cards) {
      const score = scoreTrackCandidate(artist, title, remixer, card.artist, card.title);
      if (score > bestScore) {
        bestScore = score;
        bestCard = card;
      }
    }

    const minScore = artist ? 0.56 : 0.65;
    if (!bestCard || bestScore < minScore) return null;

    const confidence: 'high' | 'medium' | 'low' =
      bestScore >= 0.82 ? 'high' : bestScore >= 0.66 ? 'medium' : 'low';
    const noteParts = [
      bestCard.key ? `Key ${bestCard.key}` : null,
      bestCard.duration ? `Duration ${bestCard.duration}` : null,
      'Verified via SongBPM database',
    ].filter(Boolean);

    return {
      found: true,
      bpm: bestCard.bpm,
      confidence,
      matchedArtist: bestCard.artist,
      matchedTitle: bestCard.title,
      note: noteParts.join(' · '),
      sources: [
        {
          title: 'SongBPM',
          url: `https://songbpm.com${bestCard.href}`,
        },
      ],
    };
  } catch {
    return null;
  }
}

function parseJsonFromModelText(text: string): Record<string, unknown> | null {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text.trim();
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) return null;
  try {
    return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function extractSourcesFromInteraction(interaction: {
  steps?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      annotations?: Array<{ type?: string; url?: string; title?: string }>;
    }>;
  }>;
}): WebBpmSource[] {
  const seen = new Set<string>();
  const sources: WebBpmSource[] = [];

  for (const step of interaction.steps ?? []) {
    if (step.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block.type === 'text') {
          for (const ann of block.annotations ?? []) {
            if (ann.type === 'url_citation' && ann.url && !seen.has(ann.url)) {
              seen.add(ann.url);
              let fallbackTitle = ann.title?.trim() || '';
              if (!fallbackTitle) {
                try {
                  fallbackTitle = new URL(ann.url).hostname.replace(/^www\./, '');
                } catch {
                  fallbackTitle = ann.url;
                }
              }
              sources.push({ url: ann.url, title: fallbackTitle });
            }
          }
        }
      }
    }
  }
  return sources.slice(0, 5);
}

async function lookupViaGeminiSearch(
  ai: GoogleGenAI,
  req: TrackLookupRequest,
  artist: string,
  title: string,
  remixer: string
): Promise<{ result: CacheableWebBpm | null; error?: string }> {
  try {
    const prompt = [
      'Search the web for the official original BPM (tempo in beats per minute) of this music track:',
      artist ? `Artist: ${artist}` : null,
      title ? `Title: ${title}` : null,
      remixer ? `Remix / Version: ${remixer}` : null,
      req.album ? `Album / Release: ${cleanTrackString(req.album)}` : null,
      '',
      'Instructions:',
      '- Check trusted music/DJ databases in web search results (such as Beatport, Tunebat, SongBPM, GetSongBPM, Musicstax, Chosic, Discogs, or Wikipedia).',
      '- Return the TRUE standard DJ BPM (for example, House/Dance/Techno/Pop tracks are typically 95–150 BPM, Drum & Bass ~170–176 BPM, Hip-Hop/R&B 70–115 BPM). Do NOT return a halved value (like 64 BPM for a 128 BPM house track) unless that slow tempo is genuinely the song’s official tempo.',
      '- If the track cannot be reliably identified in web results, set "found": false and "bpm": null. Never guess or fabricate a BPM.',
      '- Reply ONLY with a single JSON object in this exact shape:',
      '{"found": true, "bpm": 128, "confidence": "high", "matchedArtist": "Artist", "matchedTitle": "Title", "genre": "House", "note": "Short 1-sentence verification note"}',
    ]
      .filter((line) => line !== null)
      .join('\n');

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      tools: [{ type: 'google_search' }],
      store: false,
    });

    const parsed = parseJsonFromModelText(interaction.output_text || '');
    const sources = extractSourcesFromInteraction(
      interaction as Parameters<typeof extractSourcesFromInteraction>[0]
    );

    if (parsed && parsed.found === true) {
      const bpm = normalizeBpm(parsed.bpm);
      if (bpm !== null) {
        const confRaw = String(parsed.confidence || 'medium').toLowerCase();
        const confidence: 'high' | 'medium' | 'low' =
          confRaw === 'high' ? 'high' : confRaw === 'low' ? 'low' : 'medium';

        return {
          result: {
            found: true,
            bpm,
            confidence,
            matchedArtist: typeof parsed.matchedArtist === 'string' ? parsed.matchedArtist : artist,
            matchedTitle: typeof parsed.matchedTitle === 'string' ? parsed.matchedTitle : title,
            genre: typeof parsed.genre === 'string' ? parsed.genre : undefined,
            note: typeof parsed.note === 'string' ? parsed.note : 'Verified via Google Search',
            sources,
          },
        };
      }
    }

    return {
      result: {
        found: false,
        bpm: null,
        confidence: 'low',
        sources,
        note:
          typeof parsed?.note === 'string' && parsed.note
            ? parsed.note
            : 'No verified BPM listing found on the web for this track',
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Google Search BPM lookup failed';
    return { result: null, error: message };
  }
}

async function lookupViaDeezerFallback(
  artist: string,
  title: string,
  remixer: string
): Promise<CacheableWebBpm | null> {
  try {
    const q = [artist, title].filter(Boolean).join(' ').trim();
    if (!q) return null;
    const searchUrl = `https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=8`;
    const sr = await fetch(searchUrl, { signal: AbortSignal.timeout(6000) });
    if (!sr.ok) return null;
    const searchData = (await sr.json()) as {
      data?: Array<{ id?: number; title?: string; artist?: { name?: string }; link?: string }>;
    };
    const items = (searchData.data ?? [])
      .map((item) => ({
        item,
        score: scoreTrackCandidate(
          artist,
          title,
          remixer,
          item.artist?.name || '',
          item.title || ''
        ),
      }))
      .filter((x) => x.item.id && x.score >= (artist ? 0.52 : 0.62))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    for (const { item, score } of items) {
      const tr = await fetch(`https://api.deezer.com/track/${item.id}`, {
        signal: AbortSignal.timeout(6000),
      });
      if (!tr.ok) continue;
      const trackData = (await tr.json()) as {
        bpm?: number;
        title?: string;
        artist?: { name?: string };
        link?: string;
      };
      const bpm = normalizeBpm(trackData.bpm);
      if (bpm) {
        return {
          found: true,
          bpm,
          confidence: score >= 0.8 ? 'high' : 'medium',
          matchedArtist: trackData.artist?.name || artist,
          matchedTitle: trackData.title || title,
          note: 'Retrieved from Deezer track catalog',
          sources: trackData.link
            ? [{ title: 'Deezer', url: trackData.link }]
            : [{ title: 'Deezer Catalog', url: 'https://www.deezer.com' }],
        };
      }
    }
  } catch {
    // ignore fallback errors
  }
  return null;
}

async function lookupSingleTrackBpm(
  ai: GoogleGenAI | null,
  req: TrackLookupRequest
): Promise<WebBpmLookupResult> {
  const { artist, title, remixer, displayQuery, cacheKey } = deriveTrackQuery(req);

  if (!displayQuery || displayQuery.length < 2) {
    return {
      trackId: req.id,
      found: false,
      bpm: null,
      confidence: 'low',
      sources: [],
      note: 'Missing track title and artist metadata',
    };
  }

  const cached = lookupCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      trackId: req.id,
      ...cached.data,
      cached: true,
    };
  }

  // Tier 1: SongBPM live web database (fast, exact Spotify/DJ catalog BPMs, zero quota limit)
  const songBpmHit = await lookupViaSongBpm(artist, title, remixer);
  if (songBpmHit?.found && songBpmHit.bpm) {
    lookupCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, data: songBpmHit });
    return { trackId: req.id, ...songBpmHit, cached: false };
  }

  // Tier 2: Deezer public catalog check (fast, good coverage for radio/club edits)
  const deezerHit = await lookupViaDeezerFallback(artist, title, remixer);
  if (deezerHit?.found && deezerHit.bpm) {
    lookupCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, data: deezerHit });
    return { trackId: req.id, ...deezerHit, cached: false };
  }

  // Tier 3: Gemini Google Search Grounding for underground/Beatport/remix tracks not in SongBPM/Deezer
  if (ai) {
    const geminiOut = await lookupViaGeminiSearch(ai, req, artist, title, remixer);
    if (geminiOut.result?.found && geminiOut.result.bpm) {
      lookupCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, data: geminiOut.result });
      return { trackId: req.id, ...geminiOut.result, cached: false };
    }
    if (geminiOut.result && !geminiOut.result.found) {
      lookupCache.set(cacheKey, {
        expiresAt: Date.now() + 1000 * 60 * 15,
        data: geminiOut.result,
      });
      return { trackId: req.id, ...geminiOut.result, cached: false };
    }
    if (geminiOut.error) {
      return {
        trackId: req.id,
        found: false,
        bpm: null,
        confidence: 'low',
        sources: [],
        note: 'Not found in SongBPM or Deezer; web search fallback rate-limited',
      };
    }
  }

  const missPayload: CacheableWebBpm = {
    found: false,
    bpm: null,
    confidence: 'low',
    sources: [],
    note: 'No verified BPM listing found on the web for this track',
  };
  lookupCache.set(cacheKey, { expiresAt: Date.now() + 1000 * 60 * 15, data: missPayload });
  return { trackId: req.id, ...missPayload, cached: false };
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function next(): Promise<void> {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx]);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(workers);
  return results;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      webBpmSearchConfigured: true,
      geminiSearchEnabled: Boolean(getGeminiClient()),
    });
  });

  app.post('/api/bpm-lookup', async (req, res) => {
    try {
      const body = req.body as { tracks?: unknown };
      if (!body || !Array.isArray(body.tracks) || body.tracks.length === 0) {
        res.status(400).json({ error: 'Request body must include a non-empty tracks array.' });
        return;
      }

      const sanitized: TrackLookupRequest[] = body.tracks.slice(0, 20).map((item) => {
        const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        return {
          id: typeof obj.id === 'number' ? obj.id : Number(obj.id) || 0,
          title: typeof obj.title === 'string' ? obj.title.slice(0, 220) : '',
          artist: typeof obj.artist === 'string' ? obj.artist.slice(0, 220) : '',
          remixer: typeof obj.remixer === 'string' ? obj.remixer.slice(0, 160) : '',
          album: typeof obj.album === 'string' ? obj.album.slice(0, 220) : '',
          filename: typeof obj.filename === 'string' ? obj.filename.slice(0, 260) : '',
          currentBpm: typeof obj.currentBpm === 'number' ? obj.currentBpm : undefined,
        };
      });

      const ai = getGeminiClient();
      const results = await runWithConcurrency(sanitized, 3, (track) =>
        lookupSingleTrackBpm(ai, track)
      );

      res.json({ results });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unexpected server error during web BPM lookup.';
      res.status(500).json({ error: msg });
    }
  });

  const httpServer = http.createServer(app);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Rollin Cue Generator server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
