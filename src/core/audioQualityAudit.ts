/**
 * Audio Quality & Bitrate Audit for Engine DJ libraries.
 * - Detects lossless vs lossy codecs from file extensions
 * - Uses Engine DJ Track.bitrate with safe fileBytes/length fallback estimation
 * - Flags low-bitrate (<256 kbps warning, <192 kbps critical), zero-length, or suspect files
 * - Read-only analysis; never modifies or deletes any files on disk
 */

import { TrackRow } from './engineLib';

export type AudioQualityTier =
  | 'lossless'
  | 'high_320'
  | 'medium_256'
  | 'low_warn'
  | 'critical_low'
  | 'unknown';

export interface AudioQualityItem {
  track: TrackRow;
  ext: string;
  isLossless: boolean;
  bitrateKbps: number;
  bitrateSource: 'db' | 'estimated' | 'none';
  sampleRate: number;
  tier: AudioQualityTier;
  tierLabel: string;
  flags: string[];
  needsUpgrade: boolean;
}

export interface AudioQualitySummary {
  total: number;
  losslessCount: number;
  high320Count: number;
  medium256Count: number;
  lowWarnCount: number;
  criticalLowCount: number;
  unknownCount: number;
  upgradeCandidateCount: number;
  avgLossyBitrate: number;
  formatCounts: Record<string, number>;
}

export interface AudioQualityReport {
  summary: AudioQualitySummary;
  items: AudioQualityItem[];
}

const LOSSLESS_EXTS = new Set([
  'flac',
  'wav',
  'aif',
  'aiff',
  'alac',
  'ape',
  'wv',
  'dsf',
  'dff',
]);

const HIGH_EFFICIENCY_LOSSY_EXTS = new Set(['m4a', 'aac', 'opus', 'ogg']);

function extractExt(track: TrackRow): string {
  const source = track.filename || track.path || track.full_path || '';
  const clean = source.split(/[?#]/)[0];
  const dot = clean.lastIndexOf('.');
  if (dot < 0 || dot === clean.length - 1) return '';
  return clean.slice(dot + 1).toLowerCase().trim();
}

export function normalizeBitrateKbps(rawBitrate?: number | null): number {
  const v = Number(rawBitrate || 0);
  if (!Number.isFinite(v) || v <= 0) return 0;
  return v > 10000 ? Math.round(v / 1000) : Math.round(v);
}

export function auditAudioQuality(tracks: TrackRow[]): AudioQualityReport {
  const items: AudioQualityItem[] = [];
  const formatCounts: Record<string, number> = {};

  let losslessCount = 0;
  let high320Count = 0;
  let medium256Count = 0;
  let lowWarnCount = 0;
  let criticalLowCount = 0;
  let unknownCount = 0;
  let lossySum = 0;
  let lossyN = 0;

  for (const track of tracks) {
    const ext = extractExt(track);
    const fmtKey = ext ? ext.toUpperCase() : 'UNKNOWN';
    formatCounts[fmtKey] = (formatCounts[fmtKey] || 0) + 1;

    const isLossless = LOSSLESS_EXTS.has(ext);
    const sampleRate = Number(track.sample_rate || 0);
    const durationSec = Number(track.length || 0);
    const fileBytes = Number(track.fileBytes || 0);

    let bitrateKbps = normalizeBitrateKbps(track.bitrate);
    let bitrateSource: AudioQualityItem['bitrateSource'] =
      bitrateKbps > 0 ? 'db' : 'none';

    if (bitrateKbps <= 0 && fileBytes > 0 && durationSec > 5) {
      const audioBytes = Math.max(fileBytes * 0.85, fileBytes - 65536);
      const est = Math.round((audioBytes * 8) / durationSec / 1000);
      if (est >= 32 && est <= 5000) {
        bitrateKbps = est;
        bitrateSource = 'estimated';
      }
    }

    const flags: string[] = [];
    if (durationSec <= 0) {
      flags.push('Zero / missing duration');
    }
    if (sampleRate > 0 && sampleRate < 44100) {
      flags.push(`Low sample rate (${sampleRate} Hz)`);
    }
    if (fileBytes > 0 && durationSec > 60 && fileBytes < 1_000_000) {
      flags.push('Unusually small file size');
    }

    let tier: AudioQualityTier = 'unknown';
    let tierLabel = 'Unknown';
    let needsUpgrade = false;

    if (isLossless) {
      tier = 'lossless';
      tierLabel = `Lossless ${ext.toUpperCase()}`;
      losslessCount++;
    } else if (bitrateKbps > 0) {
      lossySum += bitrateKbps;
      lossyN++;
      const effKbps = HIGH_EFFICIENCY_LOSSY_EXTS.has(ext)
        ? Math.round(bitrateKbps * 1.18)
        : bitrateKbps;

      if (effKbps >= 300) {
        tier = 'high_320';
        tierLabel = 'Club Ready (320k)';
        high320Count++;
      } else if (effKbps >= 250) {
        tier = 'medium_256';
        tierLabel = 'Good (256k)';
        medium256Count++;
      } else if (effKbps >= 192) {
        tier = 'low_warn';
        tierLabel = 'Low (<256k)';
        flags.push(`Sub-club bitrate (${bitrateKbps} kbps ${fmtKey})`);
        needsUpgrade = true;
        lowWarnCount++;
      } else {
        tier = 'critical_low';
        tierLabel = 'Critical (<192k)';
        flags.push(`Very low bitrate (${bitrateKbps} kbps ${fmtKey}) — replace before club play`);
        needsUpgrade = true;
        criticalLowCount++;
      }
    } else {
      tier = 'unknown';
      tierLabel = 'Bitrate Unknown';
      unknownCount++;
    }

    items.push({
      track,
      ext: fmtKey,
      isLossless,
      bitrateKbps,
      bitrateSource,
      sampleRate,
      tier,
      tierLabel,
      flags,
      needsUpgrade,
    });
  }

  const tierRank: Record<AudioQualityTier, number> = {
    critical_low: 0,
    low_warn: 1,
    unknown: 2,
    medium_256: 3,
    high_320: 4,
    lossless: 5,
  };
  items.sort((a, b) => {
    const r = tierRank[a.tier] - tierRank[b.tier];
    if (r !== 0) return r;
    return a.bitrateKbps - b.bitrateKbps;
  });

  return {
    summary: {
      total: tracks.length,
      losslessCount,
      high320Count,
      medium256Count,
      lowWarnCount,
      criticalLowCount,
      unknownCount,
      upgradeCandidateCount: criticalLowCount + lowWarnCount,
      avgLossyBitrate: lossyN > 0 ? Math.round(lossySum / lossyN) : 0,
      formatCounts,
    },
    items,
  };
}
