/**
 * Faithful TypeScript port of structure.py:
 * Foote's novelty, beat-synchronous 3-band features, phrase phase detection,
 * salience check, kick presence, and structural DJ switch points.
 */

import type { BandCurves } from './energy';

export const BEATS_PER_BAR = 4;

function mean(v: number[]): number {
  if (!v.length) return 0.0;
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i];
  return sum / v.length;
}

function median(v: number[]): number {
  if (!v.length) return 0.0;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2.0;
}

export function perBar(
  curve: number[],
  hop: number,
  sr: number,
  origin: number,
  bar: number,
  nBars: number,
  barBoundariesSec?: number[]
): number[] {
  const out: number[] = [];
  if (!curve.length) return out;
  const perS = 1.0 / hop;
  for (let b = 0; b < nBars; b++) {
    const lo =
      barBoundariesSec && b < barBoundariesSec.length
        ? barBoundariesSec[b]
        : (origin + b * bar) / sr;
    const hi =
      barBoundariesSec && b + 1 < barBoundariesSec.length
        ? barBoundariesSec[b + 1]
        : (origin + (b + 1) * bar) / sr;
    const i0 = Math.max(0, Math.floor(lo * perS));
    const i1 = Math.min(curve.length, Math.max(i0 + 1, Math.floor(hi * perS)));
    out.push(mean(curve.slice(i0, i1)));
  }
  return out;
}

function normVec(v: number[]): number[] {
  const top = v.length ? Math.max(...v) : 0.0;
  return top > 0 ? v.map((x) => x / top) : v.map(() => 0.0);
}

export function novelty(features: number[][], half = 4): number[] {
  const n = features.length;
  if (n < 2) return new Array(n).fill(0.0);
  const dims = features[0].length;

  const means: number[] = [];
  const sds: number[] = [];
  for (let d = 0; d < dims; d++) {
    const col = features.map((f) => f[d]);
    const m = mean(col);
    means.push(m);
    const variance = mean(col.map((x) => (x - m) ** 2));
    sds.push(Math.sqrt(variance) || 1.0);
  }

  const z = features.map((f) =>
    f.map((val, d) => (val - means[d]) / sds[d])
  );

  const at = (i: number) => z[Math.min(n - 1, Math.max(0, i))];
  const dist = (a: number[], b: number[]) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) {
      const d = a[i] - b[i];
      s += d * d;
    }
    return Math.sqrt(s);
  };

  const out: number[] = [];
  for (let b = 0; b < n; b++) {
    const before: number[][] = [];
    const after: number[][] = [];
    for (let k = 1; k <= half; k++) before.push(at(b - k));
    for (let k = 0; k < half; k++) after.push(at(b + k));

    let crossSum = 0;
    let crossCount = 0;
    for (const x of before) {
      for (const y of after) {
        crossSum += dist(x, y);
        crossCount++;
      }
    }
    const cross = crossCount ? crossSum / crossCount : 0;

    let withinSum = 0;
    let withinCount = 0;
    for (const grp of [before, after]) {
      for (let i = 0; i < grp.length; i++) {
        for (let j = i + 1; j < grp.length; j++) {
          withinSum += dist(grp[i], grp[j]);
          withinCount++;
        }
      }
    }
    const within = withinCount ? withinSum / withinCount : 0;
    out.push(Math.max(0.0, cross - within));
  }
  return out;
}

export function peaks(curve: number[], radius = 4, floor = 0.3): number[] {
  if (!curve.length) return [];
  const top = Math.max(...curve);
  if (top <= 0) return [];
  const out: number[] = [];
  const n = curve.length;
  for (let i = 0; i < n; i++) {
    const v = curve[i];
    if (v < floor * top) continue;
    const win = curve.slice(Math.max(0, i - radius), Math.min(n, i + radius + 1));
    if (v >= Math.max(...win) && (!out.length || i - out[out.length - 1] > Math.floor(radius / 2))) {
      out.push(i);
    }
  }
  return out;
}

export function phrasePhase(nov: number[], phrase = 8): number {
  if (nov.length < phrase * 4) return 0;
  const scores: number[] = [];
  for (let off = 0; off < phrase; off++) {
    const vals: number[] = [];
    for (let i = off; i < nov.length; i += phrase) {
      vals.push(nov[i]);
    }
    scores.push(Math.sqrt(mean(vals.map((v) => v * v))));
  }
  let best = 0;
  for (let k = 1; k < phrase; k++) {
    if (scores[k] > scores[best]) best = k;
  }
  if (best !== 0 && scores[best] < 1.25 * scores[0]) return 0;
  return best;
}

export interface StructureAnalysis {
  phase: number;
  first_bar: number;
  full: number[];
  low: number[];
  high: number[];
  kick: boolean[];
  nov: number[];
  bounds: number[];
  drop: number | null;
  breakdown: number | null;
  rebuild: number | null;
  last_drop: number | null;
  build: number | null;
  intro: number | null;
  outro: number | null;
}

export function analyseStructure(
  bands: BandCurves,
  sr: number,
  origin: number,
  bar: number,
  nBars: number,
  barBoundariesSec?: number[]
): StructureAnalysis {
  const hop = bands.hop;
  const full = normVec(perBar(bands.full, hop, sr, origin, bar, nBars, barBoundariesSec));
  let low = normVec(perBar(bands.low || [], hop, sr, origin, bar, nBars, barBoundariesSec));
  let high = normVec(perBar(bands.high || [], hop, sr, origin, bar, nBars, barBoundariesSec));
  const haveBands = low.length > 0 && high.length > 0;
  if (!haveBands) {
    low = full;
    high = full;
  }
  const n = full.length;
  const res: StructureAnalysis = {
    phase: 0,
    first_bar: 0,
    full,
    low,
    high,
    kick: [],
    nov: [],
    bounds: [],
    drop: null,
    breakdown: null,
    rebuild: null,
    last_drop: null,
    build: null,
    intro: null,
    outro: null,
  };
  if (n < 16) return res;

  res.first_bar = Math.max(
    0,
    Math.min(n - 1, Math.floor(((bands.first || 0) * sr - origin) / bar))
  );

  const loudLow = [...low].sort((a, b) => a - b).slice(Math.floor(n / 2));
  const ref = median(loudLow) || 1.0;
  const kick = low.map((v) => v >= 0.55 * ref);
  for (let i = 1; i < n - 1; i++) {
    if (kick[i - 1] === kick[i + 1] && kick[i] !== kick[i - 1]) {
      kick[i] = kick[i - 1];
    }
  }
  res.kick = kick;

  const feats = full.map((_, i) => [full[i], low[i], high[i]]);
  const nov = novelty(feats, 4);
  res.nov = nov;
  const phrase = n >= 80 ? 8 : 4;
  const phase = phrasePhase(nov, phrase);
  res.phase = phase;

  const raw = peaks(nov, 4, 0.3);
  const bounds: number[] = [];
  for (const p of raw) {
    const k = Math.round((p - phase) / phrase);
    const line = phase + k * phrase;
    if (Math.abs(p - line) <= 1 && line > 0 && line < n && !bounds.includes(line)) {
      bounds.push(line);
    }
  }

  for (let line = phase; line < n; line += phrase) {
    if (line > 0 && line < n - 1) {
      const before = kick.slice(Math.max(0, line - 2), line);
      const after = kick.slice(line, line + 4);
      if (
        before.length &&
        after.length &&
        before.every(Boolean) !== after.every(Boolean) &&
        (after.every(Boolean) || !after.some(Boolean)) &&
        !bounds.includes(line)
      ) {
        bounds.push(line);
      }
    }
  }
  bounds.sort((a, b) => a - b);
  res.bounds = bounds;

  const segMean = (v: number[], a: number, b: number) =>
    mean(v.slice(Math.max(0, a), Math.max(a + 1, Math.min(n, b))));

  const salient = (b: number) => segMean(full, b, b + 4) >= 0.4;

  const kickShare = (a: number, b: number) => {
    const part = kick.slice(Math.max(0, a), Math.max(a + 1, Math.min(n, b)));
    if (!part.length) return 0.0;
    return part.filter(Boolean).length / part.length;
  };

  const loudLevel = median([...full].sort((a, b) => a - b).slice(Math.floor(n / 2)));

  const isDrop = (b: number) => {
    if (b < 8 || b > n - 8) return false;
    const afterE = segMean(full, b, b + 8);
    const beforeE = segMean(full, b - 8, b);
    return (
      kickShare(b, b + 8) >= 0.75 &&
      afterE >= 0.9 * loudLevel &&
      (kickShare(b - 8, b) <= 0.5 || afterE - beforeE >= 0.12) &&
      salient(b)
    );
  };

  const snap = (x: number) => phase + Math.round((x - phase) / phrase) * phrase;

  const gaps: [number, number][] = [];
  let idx = res.first_bar + 1;
  while (idx < n - 4) {
    if (!kick[idx]) {
      let j = idx;
      while (j < n && !kick[j]) j++;
      if (j - idx >= 4 && j < n - 4) {
        gaps.push([idx, j]);
      }
      idx = j;
    } else {
      idx++;
    }
  }

  const drops = bounds.filter(isDrop);
  for (const [, g1] of gaps) {
    const line = snap(g1);
    if (
      line >= 8 &&
      line < n - 8 &&
      !drops.includes(line) &&
      segMean(full, line, line + 8) >= 0.9 * loudLevel
    ) {
      drops.push(line);
    }
  }
  drops.sort((a, b) => a - b);
  res.drop = drops.length ? drops[0] : null;

  let gapEnd: number | null = null;
  if (res.drop !== null) {
    const cands: [number, number, number, number | null][] = [];
    for (const [g0, g1] of gaps) {
      const line = snap(g0);
      if (line > res.drop + 4 && line <= n - 16) {
        cands.push([g1 - g0, -line, line, snap(g1)]);
      }
    }
    for (const b of bounds) {
      if (
        b > res.drop + 8 &&
        b <= n - 16 &&
        segMean(full, b, b + 8) <= 0.7 * loudLevel &&
        segMean(full, b - 8, b) > segMean(full, b, b + 8)
      ) {
        let run = 0;
        while (b + run < n && full[b + run] <= 0.8 * loudLevel) run++;
        cands.push([run, -b, b, null]);
      }
    }
    if (cands.length) {
      cands.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
      res.breakdown = cands[0][2];
      gapEnd = cands[0][3];
    }
  }

  if (res.breakdown !== null) {
    const later = drops.filter((b) => b > res.breakdown! && b <= n - 24);
    if (
      gapEnd !== null &&
      gapEnd > res.breakdown &&
      gapEnd <= n - 24 &&
      !later.includes(gapEnd)
    ) {
      later.push(gapEnd);
      later.sort((a, b) => a - b);
    }
    if (later.length) {
      res.last_drop = later[0];
    }
  }

  if (res.breakdown !== null && res.last_drop !== null) {
    const mid = bounds.filter((b) => b > res.breakdown! && b < res.last_drop!);
    const rising = mid.filter(
      (b) => segMean(high, b, b + 4) > segMean(high, b - 4, b)
    );
    if (rising.length) {
      res.rebuild = rising[rising.length - 1];
    } else if (res.last_drop - phrase > res.breakdown) {
      res.rebuild = res.last_drop - phrase;
    }
  }

  if (res.drop !== null) {
    const pre = bounds.filter(
      (b) => b >= Math.max(8, res.drop! - 32) && b < res.drop!
    );
    const rising = pre.filter(
      (b) => segMean(high, b, b + 4) >= segMean(high, b - 4, b)
    );
    if (rising.length) {
      res.build = rising[rising.length - 1];
    } else if (res.drop - 16 >= 8) {
      res.build = res.drop - 16;
    } else if (res.drop - phrase >= 4) {
      res.build = res.drop - phrase;
    }
  }

  for (let line = phase; line < n; line += phrase) {
    if (line > res.first_bar && kickShare(line, line + 8) >= 0.9) {
      res.intro = line;
      break;
    }
  }

  const tail = bounds.filter((b) => b >= n * 0.6 && b <= n - 16);
  for (const b of tail) {
    if (res.last_drop !== null && b <= res.last_drop) continue;
    if (
      segMean(full, b, n) < segMean(full, b - 16, b) - 0.04 &&
      kickShare(b, Math.min(n, b + 16)) >= 0.6
    ) {
      res.outro = b;
      break;
    }
  }

  return res;
}
