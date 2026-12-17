/**
 * Port of updater.py: version comparisons, update.json parsing,
 * online checking, and folder / USB stick update locating.
 * Supports both update.json manifests and standalone installer/package files
 * (.exe, .msi, .zip, .json) placed inside an update folder.
 */

import { DirHandleWithPerm, FileHandleWithPerm, isDesktopApp } from './libraryLocator';
import {
  APP_BUILD_TIME,
  APP_VERSION,
  DEFAULT_UPDATE_URL,
  GITHUB_RELEASES_URL,
} from './settingsStore';

export { APP_VERSION };

export interface UpdateDownloadProgress {
  filename: string;
  receivedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface UpdateCheckResult {
  ok: boolean;
  error?: string;
  newer?: boolean;
  sameVersionRefresh?: boolean;
  version?: string;
  buildTime?: string;
  notes?: string;
  url?: string;
  releasePage?: string;
  sha256?: string;
  size?: number;
  local?: string;
  sourceLabel?: string;
  resolvedDownloadUrl?: string;
  fallbackUrls?: string[];
  downloadVerified?: boolean;
  webReloadAvailable?: boolean;
}

export interface FolderUpdateCandidate {
  relativePath: string;
  folderLabel: string;
  result: UpdateCheckResult;
  installerName: string;
  installerFile?: File;
  installerHandle?: FileHandleWithPerm;
  sha256Match?: boolean;
  standaloneFile?: boolean;
}

export interface DesktopUpdateCandidate {
  localPath: string;
  folderPath: string;
  result: UpdateCheckResult;
  installerPath: string;
  installerName: string;
  installerSha256: string;
  sha256Match?: boolean;
  standaloneFile?: boolean;
}

const INSTALLER_EXTS = ['.exe', '.msi', '.zip'];

export function isUpdatePackageFilename(name: string): boolean {
  const low = String(name || '').toLowerCase().trim();
  if (!low || low.startsWith('._')) return false;
  return INSTALLER_EXTS.some((ext) => low.endsWith(ext));
}

export function extractVersionFromFilename(filename: string): string {
  const base = String(filename || '').replace(/\.[^.]+$/, '');
  const m = base.match(/(?:^|[^0-9])v?(\d+\.\d+(?:\.\d+){0,2})(?:$|[^0-9])/i);
  return m ? m[1] : '';
}

export function versionTuple(text: string): number[] {
  const parts: number[] = [];
  for (const piece of String(text || '').trim().replace(/^[vV]/, '').split('.')) {
    const digits = piece.replace(/\D/g, '');
    if (!digits) break;
    parts.push(parseInt(digits, 10));
  }
  return parts.length ? parts : [0];
}

export function isNewer(candidate: string, current = APP_VERSION): boolean {
  const c = String(candidate || '').trim();
  if (!c) return false;
  const a = versionTuple(c);
  const b = versionTuple(current);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    if (va > vb) return true;
    if (va < vb) return false;
  }
  return false;
}

export function isSameVersion(candidate: string, current = APP_VERSION): boolean {
  const c = String(candidate || '').trim();
  if (!c) return false;
  const a = versionTuple(c);
  const b = versionTuple(current);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return false;
  }
  return true;
}

export function isSameVersionBuildNewer(
  candidateVersion: string,
  candidateBuildTime?: string,
  localBuildTime = APP_BUILD_TIME
): boolean {
  if (!candidateBuildTime || !localBuildTime) return false;
  if (!isSameVersion(candidateVersion, APP_VERSION)) return false;
  const remoteMs = Date.parse(candidateBuildTime);
  const localMs = Date.parse(localBuildTime);
  if (!Number.isFinite(remoteMs) || !Number.isFinite(localMs)) return false;
  // Require at least 10 minutes difference so a CI build duration never causes a false self-update loop
  return remoteMs > localMs + 10 * 60 * 1000;
}

export function parseUpdateJson(raw: string, localName?: string): UpdateCheckResult {
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || !data.version) {
      return {
        ok: false,
        error: localName
          ? `${localName} has no version in it.`
          : 'The update file has no version in it.',
      };
    }
    let notes = data.notes || '';
    if (Array.isArray(notes)) {
      notes = notes
        .filter(Boolean)
        .map((line: string) => `- ${line}`)
        .join('\n');
    }
    const version = String(data.version);
    const buildTime = String(data.buildTime || data.publishedAt || '').trim();
    const versionNewer = isNewer(version);
    const sameVersionRefresh =
      !versionNewer && !localName && isSameVersionBuildNewer(version, buildTime);
    return {
      ok: true,
      newer: versionNewer || sameVersionRefresh,
      sameVersionRefresh,
      version,
      buildTime: buildTime || undefined,
      notes: String(notes),
      url: String(data.url || ''),
      releasePage: String(data.releasePage || ''),
      sha256: String(data.sha256 || '').toLowerCase(),
      size: Number(data.size || 0),
      local: localName,
    };
  } catch {
    return {
      ok: false,
      error: 'The update file is not valid JSON.',
    };
  }
}

function isLikelyUpdateManifestObject(raw: string): boolean {
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    if ('dependencies' in data || 'devDependencies' in data || 'scripts' in data) return false;
    return typeof data.version === 'string' && ('url' in data || 'notes' in data || 'sha256' in data);
  } catch {
    return false;
  }
}

export function normalizeUpdateManifestUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';

  // Allow pasting a GitHub repository URL directly (e.g. https://github.com/owner/repo)
  const repoRoot = trimmed.match(
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i
  );
  if (repoRoot) {
    return `https://raw.githubusercontent.com/${repoRoot[1]}/${repoRoot[2]}/main/updates/update.json`;
  }

  // Convert GitHub /blob/<branch>/... URLs to raw.githubusercontent.com
  const blobMatch = trimmed.match(
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/i
  );
  if (blobMatch) {
    return `https://raw.githubusercontent.com/${blobMatch[1]}/${blobMatch[2]}/${blobMatch[3]}`;
  }

  return trimmed;
}

export function extractGitHubRepoFromUrl(
  url: string
): { owner: string; repo: string } | null {
  const m = String(url || '').match(
    /^https?:\/\/(?:raw\.githubusercontent\.com|github\.com|api\.github\.com\/repos)\/([^/]+)\/([^/]+)/i
  );
  if (!m) return null;
  return { owner: m[1], repo: m[2].replace(/\.git$/i, '') };
}

export function getSameOriginUpdateManifestUrl(): string {
  if (typeof window === 'undefined' || !window.location) return '';
  if (!/^https?:$/i.test(window.location.protocol)) return '';
  return `${window.location.origin}/updates/update.json`;
}

async function fetchOnlineText(
  url: string,
  accept?: string
): Promise<{ ok: boolean; status: number; text: string; error?: string }> {
  if (typeof window !== 'undefined' && window.electronAPI?.fetchOnlineText) {
    try {
      return await window.electronAPI.fetchOnlineText(url, accept);
    } catch (e) {
      return {
        ok: false,
        status: 0,
        text: '',
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;
  try {
    const resp = await fetch(url, {
      cache: 'no-store',
      headers: accept ? { Accept: accept } : undefined,
      signal: controller?.signal,
    });
    const text = await resp.text();
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        text,
        error: `The update server answered ${resp.status}.`,
      };
    }
    return { ok: true, status: resp.status, text };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      text: '',
      error: e instanceof Error ? e.message : String(e),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchGitHubLatestRelease(
  owner: string,
  repo: string
): Promise<UpdateCheckResult | null> {
  try {
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;
    const resp = await fetchOnlineText(apiUrl, 'application/vnd.github+json');
    if (!resp.ok || !resp.text) return null;
    const data = JSON.parse(resp.text);
    const rawTag = String(data?.tag_name || data?.name || '').trim();
    const version = rawTag.replace(/^[vV]/, '');
    if (!version || !/\d+\.\d+/.test(version)) return null;

    const assets: Array<{
      name?: string;
      browser_download_url?: string;
      size?: number;
      updated_at?: string;
    }> = Array.isArray(data?.assets) ? data.assets : [];
    const pickAsset = (ext: string) =>
      assets.find(
        (a) =>
          typeof a?.name === 'string' &&
          a.name.toLowerCase().endsWith(ext) &&
          typeof a?.browser_download_url === 'string'
      );
    const exeAsset = pickAsset('.exe');
    const msiAsset = pickAsset('.msi');
    const zipAsset = pickAsset('.zip');
    const preferred = exeAsset || msiAsset || zipAsset;
    const secondaryUrls = [exeAsset, msiAsset, zipAsset]
      .filter((a): a is NonNullable<typeof a> => Boolean(a && a.browser_download_url))
      .map((a) => a.browser_download_url!)
      .filter((u) => u !== preferred?.browser_download_url);

    const buildTime = String(
      preferred?.updated_at || data?.published_at || data?.created_at || ''
    ).trim();
    const versionNewer = isNewer(version);
    const sameVersionRefresh =
      !versionNewer && isSameVersionBuildNewer(version, buildTime);

    return {
      ok: true,
      newer: versionNewer || sameVersionRefresh,
      sameVersionRefresh,
      version,
      buildTime: buildTime || undefined,
      notes: String(data?.body || `GitHub Release ${rawTag}`).trim(),
      url: preferred?.browser_download_url || '',
      fallbackUrls: secondaryUrls,
      releasePage:
        String(data?.html_url || '') || `https://github.com/${owner}/${repo}/releases`,
      size: Number(preferred?.size || 0),
      sourceLabel: 'GitHub Releases',
    };
  } catch {
    return null;
  }
}

async function probeDownloadUrlReachable(url: string): Promise<boolean> {
  const clean = String(url || '').trim();
  if (!/^https?:\/\//i.test(clean)) return false;
  // GitHub Release asset URLs redirect to Azure Blob Storage without CORS headers on browser fetch,
  // so treat github.com/.../releases/download/... as reachable when discovered via API or manifest.
  if (/^https?:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//i.test(clean)) {
    return true;
  }
  // On Desktop, avoid renderer CORS/app:// HEAD failures; main process handles downloads with fallbacks.
  if (isDesktopApp()) {
    return true;
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
  try {
    const probeUrl = `${clean}${clean.includes('?') ? '&' : '?'}t=${Date.now()}`;
    const resp = await fetch(probeUrl, {
      method: 'HEAD',
      cache: 'no-store',
      signal: controller?.signal,
    });
    return resp.ok;
  } catch {
    // If CORS blocked HEAD on a non-same-origin host, don't assume 404 unless it's raw.githubusercontent.com
    if (/raw\.githubusercontent\.com/i.test(clean)) return false;
    return true;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function checkForWaitingWebAppUpdate(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    for (const reg of regs) {
      try {
        await reg.update();
      } catch {
        // ignore offline SW update error
      }
      if (reg.waiting || reg.installing) {
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

export async function applyWebAppReloadUpdate(): Promise<void> {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const reg of regs) {
        if (reg.waiting) {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
      }
    } catch {
      // ignore
    }
  }
  if (typeof window !== 'undefined' && window.location) {
    window.location.reload();
  }
}

export function resolveOnlineDownloadCandidates(
  info: UpdateCheckResult,
  manifestUrl?: string,
  extraCandidates: string[] = []
): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  const pushUnique = (candidate?: string) => {
    const c = String(candidate || '').trim();
    if (!c || !/^https?:\/\//i.test(c) || seen.has(c)) return;
    seen.add(c);
    list.push(c);
  };

  const direct = (info.url || '').trim();
  const src = normalizeUpdateManifestUrl(manifestUrl || '');
  if (/^https?:\/\//i.test(direct)) {
    pushUnique(direct);
  } else if (direct && /^https?:\/\//i.test(src)) {
    try {
      pushUnique(new URL(direct, src).href);
    } catch {
      // ignore invalid URL
    }
  }

  for (const extra of extraCandidates) {
    pushUnique(extra);
  }

  // If manifest pointed to a .exe (or missing file) in an updates/ folder, also check sibling .zip
  if (info.version && /^https?:\/\//i.test(src)) {
    try {
      pushUnique(new URL(`Rollin-Cue-Generator-${info.version}.zip`, src).href);
    } catch {
      // ignore
    }
  }

  // Same-origin hosted update archive fallback (works immediately when served by the hosted web app)
  const sameOriginManifest = getSameOriginUpdateManifestUrl();
  if (sameOriginManifest && info.version) {
    try {
      pushUnique(
        new URL(`Rollin-Cue-Generator-${info.version}.zip`, sameOriginManifest).href
      );
    } catch {
      // ignore
    }
  }

  return list;
}

export async function checkUpdatesOnline(url: string): Promise<UpdateCheckResult> {
  const normalized = normalizeUpdateManifestUrl(url);
  const officialDefault = normalizeUpdateManifestUrl(DEFAULT_UPDATE_URL);
  const sameOriginManifest = getSameOriginUpdateManifestUrl();
  const effectiveManifest = normalized || officialDefault;

  if (!effectiveManifest && !sameOriginManifest) {
    return { ok: false, error: 'No update address is set.' };
  }

  const gh =
    extractGitHubRepoFromUrl(normalized) || extractGitHubRepoFromUrl(officialDefault);

  const fetchManifest = async (
    targetUrl: string,
    label: string
  ): Promise<UpdateCheckResult> => {
    const fetchUrl = `${targetUrl}${targetUrl.includes('?') ? '&' : '?'}t=${Date.now()}`;
    const resp = await fetchOnlineText(fetchUrl, 'application/json, text/plain, */*');
    if (!resp.ok) {
      return {
        ok: false,
        error: resp.error || `Could not reach the update server (${resp.status || 'network error'}).`,
      };
    }
    const parsed = parseUpdateJson(resp.text);
    if (parsed.ok) parsed.sourceLabel = label;
    return parsed;
  };

  const shouldQueryOfficialFallback = Boolean(
    officialDefault && officialDefault !== normalized
  );

  const [primaryRes, officialRes, ghReleaseRes, localServerRes, swWaiting] =
    await Promise.all([
      normalized
        ? fetchManifest(normalized, gh ? 'GitHub update.json' : 'Online update.json')
        : Promise.resolve<UpdateCheckResult>({
            ok: false,
            error: 'No custom update address is set.',
          }),
      shouldQueryOfficialFallback
        ? fetchManifest(officialDefault, 'GitHub update.json')
        : Promise.resolve<UpdateCheckResult | null>(null),
      gh ? fetchGitHubLatestRelease(gh.owner, gh.repo) : Promise.resolve(null),
      sameOriginManifest && sameOriginManifest !== normalized && sameOriginManifest !== officialDefault
        ? fetchManifest(sameOriginManifest, 'Live App Server')
        : Promise.resolve<UpdateCheckResult | null>(null),
      checkForWaitingWebAppUpdate(),
    ]);

  // Collect all reachable manifests & GitHub Releases
  const validResults: { res: UpdateCheckResult; manifestBase: string; priority: number }[] = [];
  if (primaryRes.ok) validResults.push({ res: primaryRes, manifestBase: normalized, priority: 3 });
  if (officialRes?.ok) {
    validResults.push({ res: officialRes, manifestBase: officialDefault, priority: 2 });
  }
  if (ghReleaseRes?.ok) {
    validResults.push({
      res: ghReleaseRes,
      manifestBase: normalized || officialDefault,
      priority: isDesktopApp() ? 4 : 2,
    });
  }
  if (localServerRes?.ok) {
    validResults.push({ res: localServerRes, manifestBase: sameOriginManifest, priority: 1 });
  }

  if (validResults.length === 0) {
    return officialRes && !officialRes.ok && !normalized ? officialRes : primaryRes;
  }

  const desktopMode = isDesktopApp();
  validResults.sort((a, b) => {
    const va = a.res.version || '0.0.0';
    const vb = b.res.version || '0.0.0';
    if (isNewer(va, vb)) return -1;
    if (isNewer(vb, va)) return 1;
    // On Desktop, always prefer sources that provide a Windows .exe/.msi installer over a .zip
    if (desktopMode) {
      const aExe = /\.(exe|msi)(\?|$)/i.test(a.res.url || '') ? 1 : 0;
      const bExe = /\.(exe|msi)(\?|$)/i.test(b.res.url || '') ? 1 : 0;
      if (aExe !== bExe) return bExe - aExe;
    }
    // Same version & package type: prefer newer buildTime timestamp
    const ta = a.res.buildTime ? Date.parse(a.res.buildTime) : 0;
    const tb = b.res.buildTime ? Date.parse(b.res.buildTime) : 0;
    if (Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(ta - tb) > 5000) {
      return tb - ta;
    }
    return b.priority - a.priority;
  });

  const bestEntry = validResults[0];
  const best: UpdateCheckResult = { ...bestEntry.res };

  // Gather extra direct download URLs & metadata from secondary sources matching this version
  const extraUrls: string[] = [...(best.fallbackUrls || [])];
  for (const entry of validResults.slice(1)) {
    if (isSameVersion(entry.res.version || '', best.version || '')) {
      if (entry.res.url) {
        const candidate = /^https?:\/\//i.test(entry.res.url)
          ? entry.res.url
          : (() => {
              try {
                return new URL(entry.res.url, entry.manifestBase).href;
              } catch {
                return '';
              }
            })();
        if (candidate) extraUrls.push(candidate);
      }
      if (entry.res.fallbackUrls?.length) {
        extraUrls.push(...entry.res.fallbackUrls);
      }
      if (!best.notes && entry.res.notes) best.notes = entry.res.notes;
      if (!best.sha256 && entry.res.sha256 && entry.res.url === best.url) {
        best.sha256 = entry.res.sha256;
      }
      if (entry.res.sameVersionRefresh && !best.newer) {
        best.sameVersionRefresh = true;
        best.newer = true;
      }
      if (entry.res.buildTime && !best.buildTime) {
        best.buildTime = entry.res.buildTime;
      }
    }
  }

  const allCandidates = resolveOnlineDownloadCandidates(
    best,
    bestEntry.manifestBase,
    extraUrls
  );

  let verifiedUrl = '';
  const remainingFallbacks: string[] = [];
  for (const cand of allCandidates) {
    if (!verifiedUrl) {
      const ok = await probeDownloadUrlReachable(cand);
      if (ok) {
        verifiedUrl = cand;
        continue;
      }
    }
    remainingFallbacks.push(cand);
  }

  const releasePageFallback =
    (best.releasePage || '').trim() ||
    (gh ? `https://github.com/${gh.owner}/${gh.repo}/releases` : GITHUB_RELEASES_URL);

  best.downloadVerified = Boolean(verifiedUrl);
  best.resolvedDownloadUrl = verifiedUrl || allCandidates[0] || releasePageFallback;
  best.fallbackUrls = [
    ...remainingFallbacks.filter((u) => u !== best.resolvedDownloadUrl),
    ...(releasePageFallback !== best.resolvedDownloadUrl ? [releasePageFallback] : []),
  ];
  best.webReloadAvailable = swWaiting;

  // If the manifest's primary URL was unreachable and we switched to a verified fallback package,
  // clear the stale primary SHA-256 so the fallback package doesn't fail checksum mismatch.
  if (verifiedUrl && allCandidates[0] && verifiedUrl !== allCandidates[0]) {
    const matchingSource = validResults.find((e) => {
      if (!e.res.url) return false;
      try {
        const resolved = /^https?:\/\//i.test(e.res.url)
          ? e.res.url
          : new URL(e.res.url, e.manifestBase).href;
        return resolved === verifiedUrl;
      } catch {
        return false;
      }
    });
    best.sha256 = matchingSource?.res.sha256 || '';
    if (matchingSource?.res.sourceLabel) {
      best.sourceLabel = `${best.sourceLabel || 'Online'} (package via ${matchingSource.res.sourceLabel})`;
    }
  }

  return best;
}

export async function computeSha256Hex(blob: Blob): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return '';
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function resolveOnlineDownloadUrl(
  info: UpdateCheckResult,
  manifestUrl?: string
): string {
  if (info.resolvedDownloadUrl && /^https?:\/\//i.test(info.resolvedDownloadUrl)) {
    return info.resolvedDownloadUrl;
  }

  const direct = (info.url || '').trim();
  if (/^https?:\/\//i.test(direct)) return direct;

  const src = normalizeUpdateManifestUrl(manifestUrl || '');
  if (direct && /^https?:\/\//i.test(src)) {
    try {
      return new URL(direct, src).href;
    } catch {
      // ignore invalid URL
    }
  }

  const relPage = (info.releasePage || '').trim();
  if (/^https?:\/\//i.test(relPage)) return relPage;

  const ghMatch = src.match(
    /^https?:\/\/(?:raw\.githubusercontent\.com|github\.com)\/([^/]+)\/([^/]+)/i
  );
  if (ghMatch) {
    const [, owner, repo] = ghMatch;
    return `https://github.com/${owner}/${repo}/releases`;
  }
  return GITHUB_RELEASES_URL;
}

export async function triggerOnlinePackageDownload(
  dlUrl: string,
  expectedFilename?: string,
  fallbackUrls: string[] = []
): Promise<'downloaded' | 'opened'> {
  const candidates = Array.from(
    new Set([dlUrl, ...fallbackUrls].map((u) => String(u || '').trim()).filter(Boolean))
  );

  // GitHub Release download URLs redirect to Azure Blob Storage (no CORS for fetch)
  // and serve Content-Disposition: attachment. Use target="_blank" so embedded iframes
  // never hit X-Frame-Options: deny and the running SPA is never unloaded.
  const firstUrl = candidates[0] || '';
  if (isDesktopApp() && firstUrl && window.electronAPI?.openExternalUrl) {
    try {
      const opened = await window.electronAPI.openExternalUrl(firstUrl);
      if (opened?.ok) return 'opened';
    } catch {
      // Fall through to anchor fallback
    }
  }
  if (/^https?:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//i.test(firstUrl)) {
    const cleanName =
      expectedFilename || safeUrlTail(firstUrl) || 'Rollin-Cue-Generator-Setup.exe';
    const a = document.createElement('a');
    a.href = firstUrl;
    a.download = cleanName;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return 'downloaded';
  }

  for (const candidateUrl of candidates) {
    const cleanUrlPath = candidateUrl.split('?')[0];
    const isDirectPackage =
      /\.(zip|exe|msi|json)$/i.test(cleanUrlPath) &&
      /^https?:\/\//i.test(candidateUrl);
    if (!isDirectPackage) continue;
    if (/^https?:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//i.test(candidateUrl)) {
      continue;
    }

    const cleanName =
      expectedFilename ||
      safeUrlTail(candidateUrl) ||
      'Rollin-Cue-Generator-update.zip';

    try {
      const fetchUrl = `${candidateUrl}${candidateUrl.includes('?') ? '&' : '?'}t=${Date.now()}`;
      const resp = await fetch(fetchUrl, { cache: 'no-store' });
      if (!resp.ok) continue;
      const blob = await resp.blob();
      const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
      if (/\.zip$/i.test(cleanUrlPath)) {
        if (blob.size < 64 || head[0] !== 0x50 || head[1] !== 0x4b) {
          continue;
        }
      } else if (/\.exe$/i.test(cleanUrlPath)) {
        if (blob.size < 1024 || head[0] !== 0x4d || head[1] !== 0x5a) {
          continue;
        }
      }
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = cleanName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
      return 'downloaded';
    } catch {
      // Try next candidate
    }
  }

  // Fallback: open first valid candidate (e.g. GitHub Release download or Releases page)
  const openUrl = candidates[0] || dlUrl;
  const openCleanPath = openUrl.split('?')[0];
  const openIsPkg = /\.(zip|exe|msi|json)$/i.test(openCleanPath);
  const a = document.createElement('a');
  a.href = openUrl;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  if (openIsPkg) {
    a.download =
      expectedFilename || safeUrlTail(openUrl) || 'Rollin-Cue-Generator-update.zip';
  }
  document.body.appendChild(a);
  a.click();
  a.remove();
  return 'opened';
}

function safeUrlTail(url: string): string {
  const raw = url.split('?')[0].split('/').pop() || '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function pickInstallerNameCandidates(info: UpdateCheckResult): string[] {
  const out: string[] = [];
  if (info.url) {
    const tail = safeUrlTail(info.url);
    if (tail) out.push(tail.toLowerCase());
  }
  if (info.version) {
    out.push(`rollin cue generator setup ${info.version}.exe`.toLowerCase());
    out.push(`rollin-cue-generator-setup-${info.version}.exe`.toLowerCase());
    out.push(`rollin.cue.generator.setup.${info.version}.exe`.toLowerCase());
    out.push(`autocue-enginedj-setup-${info.version}.exe`.toLowerCase());
    out.push(`rollin cue generator setup ${info.version}.msi`.toLowerCase());
    out.push(`rollin-cue-generator-${info.version}.zip`.toLowerCase());
  }
  out.push('autocueenginedj.exe');
  return out;
}

function installerMatchesManifestVersion(
  installerFilename: string,
  manifest: UpdateCheckResult
): boolean {
  if (!manifest.version) return true;
  if (manifest.url) {
    const tail = safeUrlTail(manifest.url).toLowerCase();
    if (tail && tail === installerFilename.toLowerCase()) return true;
  }
  const fileVer = extractVersionFromFilename(installerFilename);
  if (!fileVer) return true;
  return versionTuple(fileVer).join('.') === versionTuple(manifest.version).join('.');
}

function sortUpdateCandidates<
  T extends { result: UpdateCheckResult; installerName: string; standaloneFile?: boolean }
>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const aHasInst = a.installerName ? 1 : 0;
    const bHasInst = b.installerName ? 1 : 0;
    if (aHasInst !== bHasInst) return bHasInst - aHasInst;
    const aNew = a.result.newer ? 1 : 0;
    const bNew = b.result.newer ? 1 : 0;
    if (aNew !== bNew) return bNew - aNew;
    const aVer = versionTuple(a.result.version || '0');
    const bVer = versionTuple(b.result.version || '0');
    const len = Math.max(aVer.length, bVer.length);
    for (let i = 0; i < len; i++) {
      const diff = (bVer[i] ?? 0) - (aVer[i] ?? 0);
      if (diff !== 0) return diff;
    }
    return (a.standaloneFile ? 1 : 0) - (b.standaloneFile ? 1 : 0);
  });
}

export function candidateFromStandaloneFile(
  file: File,
  folderLabel = '(Selected file)',
  relativePath?: string
): FolderUpdateCandidate {
  const version = extractVersionFromFilename(file.name);
  const newer = version ? isNewer(version) : undefined;
  return {
    relativePath: relativePath || file.webkitRelativePath || file.name,
    folderLabel,
    result: {
      ok: true,
      newer,
      version: version || 'Setup file',
      notes: version
        ? `Standalone update package (${(file.size / (1024 * 1024)).toFixed(2)} MB).`
        : `Update installer file found in folder (${(file.size / (1024 * 1024)).toFixed(2)} MB).`,
      local: relativePath || file.name,
    },
    installerName: file.name,
    installerFile: file,
    standaloneFile: true,
  };
}

export async function scanDirectoryForUpdates(
  rootDir: DirHandleWithPerm,
  maxDepth = 3
): Promise<FolderUpdateCandidate[]> {
  const results: FolderUpdateCandidate[] = [];
  const seen = new Set<string>();

  const walk = async (dir: DirHandleWithPerm, prefix: string, depth: number) => {
    if (depth > maxDepth) return;

    const filesInDir = new Map<string, FileHandleWithPerm>();
    const subDirs: [string, DirHandleWithPerm][] = [];

    try {
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind === 'file') {
          filesInDir.set(name.toLowerCase(), handle as FileHandleWithPerm);
        } else if (handle.kind === 'directory') {
          const low = name.toLowerCase();
          if (low === 'node_modules' || low === '.git' || low === '$recycle.bin') continue;
          subDirs.push([name, handle as DirHandleWithPerm]);
        }
      }
    } catch {
      return;
    }

    const folderLabel = prefix || rootDir.name;
    const pairedInstallers = new Set<string>();

    // 1. Check update.json (or any update manifest .json with version + url/notes/sha256)
    const jsonEntries: [string, FileHandleWithPerm][] = [];
    const updateHandle = filesInDir.get('update.json');
    if (updateHandle) jsonEntries.push(['update.json', updateHandle]);
    for (const [low, fh] of filesInDir.entries()) {
      if (low !== 'update.json' && low.endsWith('.json')) {
        jsonEntries.push([low, fh]);
      }
    }

    let hadManifestWithInstaller = false;
    for (const [lowJson, jh] of jsonEntries) {
      const rel = prefix ? `${prefix}/${jh.name}` : jh.name;
      const key = rel.toLowerCase();
      if (seen.has(key)) continue;
      try {
        const file = await jh.getFile();
        const rawText = await file.text();
        if (lowJson !== 'update.json' && !isLikelyUpdateManifestObject(rawText)) {
          continue;
        }
        seen.add(key);
        const parsed = parseUpdateJson(rawText, rel);

        let installerHandle: FileHandleWithPerm | undefined;
        let installerName = '';
        for (const want of pickInstallerNameCandidates(parsed)) {
          const match = filesInDir.get(want);
          if (match) {
            installerHandle = match;
            installerName = match.name;
            break;
          }
        }
        if (!installerHandle) {
          for (const [, fh] of filesInDir.entries()) {
            if (
              isUpdatePackageFilename(fh.name) &&
              installerMatchesManifestVersion(fh.name, parsed)
            ) {
              installerHandle = fh;
              installerName = fh.name;
              break;
            }
          }
        }

        let sha256Match: boolean | undefined;
        if (installerHandle && parsed.sha256) {
          try {
            const instFile = await installerHandle.getFile();
            const got = await computeSha256Hex(instFile);
            if (got) sha256Match = got === parsed.sha256;
          } catch {
            // ignore checksum error
          }
        }

        if (installerHandle) {
          pairedInstallers.add(installerHandle.name.toLowerCase());
          hadManifestWithInstaller = true;
        }

        // Skip stale empty manifest if it's not newer, has no remote URL, and has no installer
        const isStaleSeed =
          !installerHandle &&
          !parsed.newer &&
          !(parsed.url && /^https?:\/\//i.test(parsed.url));

        if (!isStaleSeed) {
          results.push({
            relativePath: rel,
            folderLabel,
            result: parsed,
            installerName,
            installerHandle,
            sha256Match,
          });
        }
      } catch {
        // ignore unreadable json
      }
    }

    // 2. Also detect any standalone update file (.exe, .msi, .zip) in this folder
    for (const [low, fh] of filesInDir.entries()) {
      if (pairedInstallers.has(low)) continue;
      if (!isUpdatePackageFilename(fh.name)) continue;

      const rel = prefix ? `${prefix}/${fh.name}` : fh.name;
      const key = rel.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      try {
        const instFile = await fh.getFile();
        const cand = candidateFromStandaloneFile(instFile, folderLabel, rel);
        cand.installerHandle = fh;
        results.push(cand);
      } catch {
        const version = extractVersionFromFilename(fh.name);
        results.push({
          relativePath: rel,
          folderLabel,
          result: {
            ok: true,
            newer: version ? isNewer(version) : undefined,
            version: version || 'Setup file',
            notes: 'Update installer file found in folder.',
            local: rel,
          },
          installerName: fh.name,
          installerHandle: fh,
          standaloneFile: true,
        });
      }
    }

    void hadManifestWithInstaller;

    if (depth < maxDepth) {
      for (const [subName, subDir] of subDirs) {
        await walk(subDir, prefix ? `${prefix}/${subName}` : subName, depth + 1);
      }
    }
  };

  await walk(rootDir, rootDir.name, 0);
  return sortUpdateCandidates(results);
}

export async function scanFileListForUpdates(
  files: FileList
): Promise<FolderUpdateCandidate[]> {
  const arr = Array.from(files);
  const byDir = new Map<string, File[]>();

  for (const f of arr) {
    const rel = f.webkitRelativePath || f.name;
    const parts = rel.split('/');
    parts.pop();
    const dir = parts.join('/') || '(Selected folder)';
    const list = byDir.get(dir) || [];
    list.push(f);
    byDir.set(dir, list);
  }

  const out: FolderUpdateCandidate[] = [];
  for (const [dir, list] of byDir.entries()) {
    const pairedNames = new Set<string>();
    const jsonFiles = list.filter((f) => f.name.toLowerCase().endsWith('.json'));
    jsonFiles.sort((a, b) => {
      const aIs = a.name.toLowerCase() === 'update.json' ? 0 : 1;
      const bIs = b.name.toLowerCase() === 'update.json' ? 0 : 1;
      return aIs - bIs;
    });

    for (const jf of jsonFiles) {
      const raw = await jf.text();
      if (jf.name.toLowerCase() !== 'update.json' && !isLikelyUpdateManifestObject(raw)) {
        continue;
      }
      const relPath = jf.webkitRelativePath || jf.name;
      const parsed = parseUpdateJson(raw, relPath);

      let installerFile: File | undefined;
      for (const want of pickInstallerNameCandidates(parsed)) {
        const m = list.find((f) => f.name.toLowerCase() === want);
        if (m) {
          installerFile = m;
          break;
        }
      }
      if (!installerFile) {
        installerFile = list.find(
          (f) => isUpdatePackageFilename(f.name) && installerMatchesManifestVersion(f.name, parsed)
        );
      }

      let sha256Match: boolean | undefined;
      if (installerFile && parsed.sha256) {
        try {
          const got = await computeSha256Hex(installerFile);
          if (got) sha256Match = got === parsed.sha256;
        } catch {
          // ignore
        }
      }

      if (installerFile) {
        pairedNames.add(installerFile.name.toLowerCase());
      }

      const isStaleSeed =
        !installerFile &&
        !parsed.newer &&
        !(parsed.url && /^https?:\/\//i.test(parsed.url));

      if (!isStaleSeed) {
        out.push({
          relativePath: relPath,
          folderLabel: dir,
          result: parsed,
          installerName: installerFile?.name || '',
          installerFile,
          sha256Match,
        });
      }
    }

    // Also include any standalone installer files (.exe, .msi, .zip) in this folder
    for (const f of list) {
      const low = f.name.toLowerCase();
      if (pairedNames.has(low)) continue;
      if (!isUpdatePackageFilename(f.name)) continue;
      out.push(candidateFromStandaloneFile(f, dir, f.webkitRelativePath || f.name));
    }
  }

  return sortUpdateCandidates(out);
}

export async function browseDesktopUpdateFolder(
  defaultPath?: string
): Promise<string | null> {
  if (!window.electronAPI?.browseUpdateFolder) return null;
  return window.electronAPI.browseUpdateFolder(defaultPath);
}

export async function browseDesktopUpdateFile(
  defaultPath?: string
): Promise<DesktopUpdateCandidate | null> {
  if (!window.electronAPI?.browseUpdateFile) return null;
  const raw = await window.electronAPI.browseUpdateFile(defaultPath);
  if (!raw) return null;
  const result = raw.rawJson
    ? parseUpdateJson(raw.rawJson, raw.localPath)
    : {
        ok: true,
        newer: raw.extractedVersion ? isNewer(raw.extractedVersion) : undefined,
        version: raw.extractedVersion || 'Setup file',
        notes: 'Selected update installer file.',
        local: raw.localPath,
      };
  const sha256Match =
    raw.installerSha256 && result.sha256
      ? raw.installerSha256 === result.sha256
      : undefined;
  return {
    localPath: raw.localPath,
    folderPath: raw.folderPath,
    result,
    installerPath: raw.installerPath,
    installerName: raw.installerName,
    installerSha256: raw.installerSha256,
    sha256Match,
    standaloneFile: raw.standaloneFile,
  };
}

export async function ensureDesktopDefaultUpdateFolder(): Promise<{
  folderPath: string;
  created: boolean;
} | null> {
  if (!window.electronAPI?.ensureDefaultUpdateFolder) return null;
  return window.electronAPI.ensureDefaultUpdateFolder();
}

export async function createDesktopUpdateFolder(targetPath?: string): Promise<{
  folderPath: string;
  created: boolean;
} | null> {
  if (!window.electronAPI?.createUpdateFolder) return null;
  return window.electronAPI.createUpdateFolder(targetPath);
}

export function buildSeedUpdateManifest(version = APP_VERSION): string {
  return (
    JSON.stringify(
      {
        version,
        url: `Rollin Cue Generator Setup ${version}.exe`,
        notes: `Rollin Cue Generator v${version} update folder.`,
      },
      null,
      2
    ) + '\n'
  );
}

export function buildUpdateFolderReadme(version = APP_VERSION): string {
  return [
    'Rollin Cue Generator — Local / USB Update Folder',
    '================================================',
    '',
    'Place any update package in this folder:',
    `  - Rollin Cue Generator Setup ${version}.exe (or a newer setup .exe / .msi / .zip)`,
    '  - Optionally include update.json alongside the setup file',
    '',
    'Choose "Update > Update from a USB stick / folder..." in Rollin Cue Generator',
    'or configure this path under "Settings > Updates > Update folder path".',
    '',
  ].join('\n');
}

export async function findDesktopUpdatesInFolder(folderPath?: string): Promise<{
  checkedFolder: string;
  candidates: DesktopUpdateCandidate[];
}> {
  if (!window.electronAPI?.findUpdateInFolder) {
    return { checkedFolder: folderPath || '', candidates: [] };
  }
  const raw = await window.electronAPI.findUpdateInFolder(folderPath);
  const candidates: DesktopUpdateCandidate[] = raw.candidates.map((c) => {
    const result = c.rawJson
      ? parseUpdateJson(c.rawJson, c.localPath)
      : {
          ok: true,
          newer: c.extractedVersion ? isNewer(c.extractedVersion) : undefined,
          version: c.extractedVersion || 'Setup file',
          notes: 'Update installer file found in folder.',
          local: c.localPath,
        };
    const sha256Match =
      c.installerSha256 && result.sha256
        ? c.installerSha256 === result.sha256
        : undefined;
    return {
      localPath: c.localPath,
      folderPath: c.folderPath,
      result,
      installerPath: c.installerPath,
      installerName: c.installerName,
      installerSha256: c.installerSha256,
      sha256Match,
      standaloneFile: c.standaloneFile,
    };
  });
  return {
    checkedFolder: raw.checkedFolder,
    candidates: sortUpdateCandidates(candidates),
  };
}

export async function openDesktopExternalUrl(url: string): Promise<boolean> {
  if (!window.electronAPI?.openExternalUrl) return false;
  try {
    const res = await window.electronAPI.openExternalUrl(url);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function runDesktopUpdateInstaller(
  installerPath: string
): Promise<{ ok: boolean; launched: boolean; error?: string }> {
  if (!window.electronAPI?.runUpdateInstaller) {
    return { ok: false, launched: false };
  }
  try {
    return await window.electronAPI.runUpdateInstaller(installerPath);
  } catch (e) {
    return {
      ok: false,
      launched: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function openDesktopUpdateFolder(
  folderPath?: string
): Promise<{ folderPath: string; opened: boolean } | null> {
  if (!window.electronAPI?.openUpdateFolder) return null;
  try {
    return await window.electronAPI.openUpdateFolder(folderPath);
  } catch {
    return null;
  }
}

export async function downloadDesktopUpdateToFolder(
  downloadUrl: string,
  folderPath?: string,
  expectedSha256?: string,
  fallbackUrls?: string[]
) {
  if (!window.electronAPI?.downloadUpdateToFolder) {
    return null;
  }
  try {
    return await window.electronAPI.downloadUpdateToFolder(
      downloadUrl,
      folderPath,
      expectedSha256,
      fallbackUrls
    );
  } catch (e) {
    return {
      ok: false,
      folderPath: folderPath || '',
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export function subscribeDesktopUpdateDownloadProgress(
  cb: (progress: UpdateDownloadProgress) => void
): () => void {
  if (!window.electronAPI?.onUpdateDownloadProgress) return () => {};
  return window.electronAPI.onUpdateDownloadProgress(cb);
}
