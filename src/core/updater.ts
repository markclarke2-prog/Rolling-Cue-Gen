/**
 * Port of updater.py: version comparisons, update.json parsing, and online/USB file checking.
 */

import { APP_VERSION } from './settingsStore';

export { APP_VERSION };

export interface UpdateCheckResult {
  ok: boolean;
  error?: string;
  newer?: boolean;
  version?: string;
  notes?: string;
  url?: string;
  sha256?: string;
  size?: number;
  local?: string;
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
  const a = versionTuple(candidate);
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
    return {
      ok: true,
      newer: isNewer(String(data.version)),
      version: String(data.version),
      notes: String(notes),
      url: String(data.url || ''),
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

export async function checkUpdatesOnline(url: string): Promise<UpdateCheckResult> {
  if (!url.trim()) {
    return { ok: false, error: 'No update address is set.' };
  }
  try {
    const resp = await fetch(url.trim(), { cache: 'no-store' });
    if (!resp.ok) {
      return { ok: false, error: `The update server answered ${resp.status}.` };
    }
    const text = await resp.text();
    return parseUpdateJson(text);
  } catch (e) {
    return {
      ok: false,
      error: `Could not reach the update server (${e instanceof Error ? e.message : String(e)}).`,
    };
  }
}
