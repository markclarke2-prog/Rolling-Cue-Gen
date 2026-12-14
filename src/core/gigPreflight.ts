/**
 * Pre-Gig Crate Preflight Checklist
 * - Runs a comprehensive 7-point readiness scan on any gig playlist or track selection
 * - Checks Beatgrids, Hot Cues, Camelot Keys, Bitrate Quality, In-Crate Duplicates,
 *   Path/Duration Integrity, and Transition Flow (Key/BPM clashes)
 * - Read-only diagnostic; pairs with direct action buttons in UI
 */

import { EngineLibrary, TrackRow, decodeBeatData, decodeQuickCues } from './engineLib';
import { auditAudioQuality } from './audioQualityAudit';
import { analyzeSetlistFlow } from './setlistFlow';
import { keyName } from './planRunner';

export type PreflightSeverity = 'pass' | 'warn' | 'fail';

export interface PreflightCheckItem {
  id:
    | 'beatgrids'
    | 'hot_cues'
    | 'camelot_keys'
    | 'bitrate_quality'
    | 'duplicates'
    | 'path_integrity'
    | 'transition_flow';
  title: string;
  severity: PreflightSeverity;
  summary: string;
  detail: string;
  affectedTrackIds: number[];
}

export interface GigPreflightReport {
  crateName: string;
  trackCount: number;
  readinessScore: number; // 0..100
  status: PreflightSeverity;
  checks: PreflightCheckItem[];
  passCount: number;
  warnCount: number;
  failCount: number;
}

export function runGigPreflightCheck(
  lib: EngineLibrary,
  tracks: TrackRow[],
  crateName: string
): GigPreflightReport {
  const missingGridIds: number[] = [];
  const uncuedIds: number[] = [];
  const missingKeyIds: number[] = [];
  const pathIssueIds: number[] = [];
  const duplicateIds: number[] = [];

  const seenTrackIds = new Set<number>();
  const seenFileKeys = new Set<string>();

  for (const t of tracks) {
    // 1. Beatgrid / BPM check
    const pd = lib.performanceData(t.id);
    const bd = pd?.beatData ? decodeBeatData(pd.beatData) : null;
    const hasGrid = Boolean(bd && bd.grid && bd.grid.length >= 2) && (t.bpmAnalyzed || 0) > 0;
    if (!hasGrid) {
      missingGridIds.push(t.id);
    }

    // 2. Hot cues check
    let cueCount = Number(t.cue_count ?? -1);
    if (cueCount < 0) {
      cueCount = decodeQuickCues(t.quickCues).cues.filter((c) => c.pos >= 0).length;
    }
    if (cueCount === 0) {
      uncuedIds.push(t.id);
    }

    // 3. Camelot key check
    if (!keyName(t.key)) {
      missingKeyIds.push(t.id);
    }

    // 4. Path & duration integrity
    const pathStr = (t.path || t.full_path || '').trim();
    if (!pathStr || Number(t.length || 0) <= 0) {
      pathIssueIds.push(t.id);
    }

    // 5. Duplicate check inside crate
    const fileKey = (t.filename || pathStr).toLowerCase();
    if (seenTrackIds.has(t.id) || (fileKey && seenFileKeys.has(fileKey))) {
      duplicateIds.push(t.id);
    } else {
      seenTrackIds.add(t.id);
      if (fileKey) seenFileKeys.add(fileKey);
    }
  }

  // 6. Audio quality / bitrate check
  const quality = auditAudioQuality(tracks);
  const lowBitrateIds = quality.items
    .filter((i) => i.needsUpgrade)
    .map((i) => i.track.id);
  const criticalBitrateCount = quality.summary.criticalLowCount;

  // 7. Setlist flow check
  const flow = analyzeSetlistFlow(lib, tracks);
  const clashTrackIds = Array.from(
    new Set(
      flow.transitions
        .filter((tr) => tr.severity === 'clash')
        .flatMap((tr) => [
          flow.nodes[tr.fromIdx]?.track.id,
          flow.nodes[tr.toIdx]?.track.id,
        ])
        .filter((x): x is number => typeof x === 'number')
    )
  );

  const checks: PreflightCheckItem[] = [
    {
      id: 'beatgrids',
      title: 'Beatgrids & BPM Analyzed',
      severity:
        missingGridIds.length === 0
          ? 'pass'
          : missingGridIds.length > Math.max(2, tracks.length * 0.2)
            ? 'fail'
            : 'warn',
      summary:
        missingGridIds.length === 0
          ? '100% of tracks have valid beatgrids & BPM'
          : `${missingGridIds.length} track(s) missing beatgrid or BPM`,
      detail:
        missingGridIds.length === 0
          ? 'All tracks are ready for Sync, Loops, and Quantize on Engine OS hardware.'
          : 'Run Beatgrid & Waveform Audit or Engine DJ analysis before exporting to USB.',
      affectedTrackIds: missingGridIds,
    },
    {
      id: 'hot_cues',
      title: 'Hot Cues Prepared',
      severity:
        uncuedIds.length === 0
          ? 'pass'
          : uncuedIds.length > tracks.length * 0.35
            ? 'fail'
            : 'warn',
      summary:
        uncuedIds.length === 0
          ? 'Every track has hot cues set'
          : `${uncuedIds.length} track(s) have 0 hot cues`,
      detail:
        uncuedIds.length === 0
          ? 'Ready for instant cue jumping and phrase mixing.'
          : 'Select these tracks in Cue Generator to batch-create Mix-In / Drop / Mix-Out cues.',
      affectedTrackIds: uncuedIds,
    },
    {
      id: 'camelot_keys',
      title: 'Camelot Keys Populated',
      severity:
        missingKeyIds.length === 0
          ? 'pass'
          : missingKeyIds.length > tracks.length * 0.3
            ? 'warn'
            : 'warn',
      summary:
        missingKeyIds.length === 0
          ? 'All tracks tagged with Camelot key'
          : `${missingKeyIds.length} track(s) missing key metadata`,
      detail:
        missingKeyIds.length === 0
          ? 'Harmonic mixing & key matching indicators will work across the whole crate.'
          : 'Use Dexicon Audio Key Detection or Beatgrid Audit to fill missing Camelot keys.',
      affectedTrackIds: missingKeyIds,
    },
    {
      id: 'bitrate_quality',
      title: 'Club Audio Quality (≥256 kbps / Lossless)',
      severity:
        lowBitrateIds.length === 0
          ? 'pass'
          : criticalBitrateCount > 0
            ? 'fail'
            : 'warn',
      summary:
        lowBitrateIds.length === 0
          ? `All tracks club-ready (${quality.summary.losslessCount} lossless, ${quality.summary.high320Count} 320k)`
          : `${lowBitrateIds.length} low-bitrate track(s) (${criticalBitrateCount} critical <192k)`,
      detail:
        lowBitrateIds.length === 0
          ? 'No sub-256 kbps compressed files detected in this crate.'
          : 'Open Audio Quality Audit to build a "Low-Bitrate Replace" playlist before club play.',
      affectedTrackIds: lowBitrateIds,
    },
    {
      id: 'duplicates',
      title: 'No Duplicate Entries in Crate',
      severity: duplicateIds.length === 0 ? 'pass' : 'warn',
      summary:
        duplicateIds.length === 0
          ? 'Zero duplicate entries found'
          : `${duplicateIds.length} duplicate entry/entries in crate`,
      detail:
        duplicateIds.length === 0
          ? 'Clean tracklist with unique songs.'
          : 'Use the Dexicon Duplicate Scanner (m.db only) to clean up repeated entries.',
      affectedTrackIds: duplicateIds,
    },
    {
      id: 'path_integrity',
      title: 'Database Path & Duration Integrity',
      severity: pathIssueIds.length === 0 ? 'pass' : 'fail',
      summary:
        pathIssueIds.length === 0
          ? 'All tracks have valid m.db paths & durations'
          : `${pathIssueIds.length} track(s) missing path or duration`,
      detail:
        pathIssueIds.length === 0
          ? 'No corrupt or zero-length metadata entries detected.'
          : 'Run Broken-Path Relocator in Dexicon to fix missing file paths in m.db.',
      affectedTrackIds: pathIssueIds,
    },
    {
      id: 'transition_flow',
      title: 'Harmonic & BPM Flow Continuity',
      severity:
        tracks.length < 2 || flow.clashCount === 0
          ? 'pass'
          : flow.clashCount > Math.max(2, tracks.length * 0.25)
            ? 'fail'
            : 'warn',
      summary:
        tracks.length < 2
          ? 'Add 2+ tracks to score transition flow'
          : `Flow score ${flow.overallScore}/100 (${flow.smoothCount} smooth, ${flow.cautionCount} caution, ${flow.clashCount} clash)`,
      detail:
        flow.clashCount === 0
          ? 'Smooth BPM & Camelot progression across adjacent tracks.'
          : 'Open Setlist Flow Planner to Auto-Flow order or insert harmonic Bridge Tracks.',
      affectedTrackIds: clashTrackIds,
    },
  ];

  const passCount = checks.filter((c) => c.severity === 'pass').length;
  const warnCount = checks.filter((c) => c.severity === 'warn').length;
  const failCount = checks.filter((c) => c.severity === 'fail').length;

  const weightScore = checks.reduce(
    (acc, c) => acc + (c.severity === 'pass' ? 100 : c.severity === 'warn' ? 62 : 20),
    0
  );
  const readinessScore =
    tracks.length === 0 ? 0 : Math.round(weightScore / checks.length);
  const status: PreflightSeverity =
    failCount > 0 ? 'fail' : warnCount > 0 ? 'warn' : 'pass';

  return {
    crateName,
    trackCount: tracks.length,
    readinessScore,
    status,
    checks,
    passCount,
    warnCount,
    failCount,
  };
}
