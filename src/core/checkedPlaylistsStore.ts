export type WorkspaceId = 'audit' | 'cue_gen' | 'dexicon' | 'mix_blueprint';

export type CheckedPlaylistStatus = 'ok' | 'issues' | 'fixed';

export interface CheckedPlaylistRecord {
  checkedAt: number;
  status: CheckedPlaylistStatus;
  issueCount?: number;
  trackCount?: number;
  mode?: string;
}

export type CheckedPlaylistMap = Record<string, CheckedPlaylistRecord>;

const CHECKED_STORAGE_KEY = 'rcg_checked_playlists_v1';
const WEB_BPM_PREF_KEY = 'rcg_web_bpm_search_enabled_v1';

interface StoredAllWorkspaces {
  [libraryScope: string]: {
    [workspace in WorkspaceId]?: CheckedPlaylistMap;
  };
}

export function getLibraryScopeKey(dbPath?: string | null): string {
  const raw = (dbPath || '').trim().toLowerCase();
  return raw || '__default_library__';
}

function readAllStored(): StoredAllWorkspaces {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(CHECKED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as StoredAllWorkspaces) : {};
  } catch {
    return {};
  }
}

function writeAllStored(data: StoredAllWorkspaces): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(CHECKED_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // ignore quota errors
  }
}

export function loadCheckedPlaylists(
  workspace: WorkspaceId,
  dbPath?: string | null
): CheckedPlaylistMap {
  const all = readAllStored();
  const scope = getLibraryScopeKey(dbPath);
  const wsMap = all[scope]?.[workspace];
  return wsMap && typeof wsMap === 'object' ? { ...wsMap } : {};
}

export function saveCheckedPlaylists(
  workspace: WorkspaceId,
  dbPath: string | null | undefined,
  nextMap: CheckedPlaylistMap
): void {
  const all = readAllStored();
  const scope = getLibraryScopeKey(dbPath);
  if (!all[scope]) all[scope] = {};
  all[scope][workspace] = nextMap;
  writeAllStored(all);
}

export function clearCheckedPlaylists(
  workspace: WorkspaceId,
  dbPath?: string | null
): CheckedPlaylistMap {
  saveCheckedPlaylists(workspace, dbPath, {});
  return {};
}

export function loadWebBpmSearchEnabled(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return true;
    const raw = window.localStorage.getItem(WEB_BPM_PREF_KEY);
    if (raw === 'false' || raw === '0') return false;
    if (raw === 'true' || raw === '1') return true;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function saveWebBpmSearchEnabled(enabled: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(WEB_BPM_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
}
