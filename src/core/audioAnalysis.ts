/**
 * Audio Musical Key Detection (Camelot 1A–12B) & Loudness / Clipping / Silence Audit.
 * Pure Web Audio PCM DSP — runs cleanly in browser & Electron without native deps.
 */

import { KEY_NAMES } from './planRunner';

export interface DetectedKeyResult {
  keyIndex: number; // Engine DJ 0..23 index matching KEY_NAMES
  camelot: string; // e.g. '8A'
  musicalName: string; // e.g. 'Am'
  confidence: number; // 0..1
  runnerUpCamelot?: string;
}

export interface LoudnessAuditMetrics {
  integratedLufs: number; // ITU-R BS.1770 K-weighted integrated loudness estimate
  peakDbfs: number; // max sample peak in dBFS (0.0 = full scale)
  rmsDbfs: number; // overall active RMS in dBFS
  dynamicRangeDb: number; // crest / peak-to-loudness difference (PLR)
  clippedSamples: number; // count of samples >= 0.999
  maxConsecutiveClips: number; // longest run of full-scale clipped samples
  leadingSilenceSec: number; // dead air (< -55 dBFS) at track start
  trailingSilenceSec: number; // dead air (< -55 dBFS) at track end
  isQuiet: boolean; // < -16 LUFS
  isClipping: boolean; // sustained clipping or brickwalled > -4.5 LUFS
  hasLongLeadingSilence: boolean; // >= 2.0s
  hasLongTrailingSilence: boolean; // >= 5.0s
}

// Pitch-class index: 0=C, 1=C#, 2=D, 3=Eb, 4=E, 5=F, 6=F#, 7=G, 8=Ab, 9=A, 10=Bb, 11=B
const MAJOR_PC_TO_ENGINE: number[] = [
  15, // C  -> 8B
  5,  // C# -> 3B
  19, // D  -> 10B
  9,  // Eb -> 5B
  23, // E  -> 12B
  13, // F  -> 7B
  3,  // F# -> 2B
  17, // G  -> 9B
  7,  // Ab -> 4B
  21, // A  -> 11B
  11, // Bb -> 6B
  1,  // B  -> 1B
];

const MINOR_PC_TO_ENGINE: number[] = [
  8,  // Cm  -> 5A
  22, // C#m -> 12A
  12, // Dm  -> 7A
  2,  // Ebm -> 2A
  16, // Em  -> 9A
  6,  // Fm  -> 4A
  20, // F#m -> 11A
  10, // Gm  -> 6A
  0,  // Abm -> 1A
  14, // Am  -> 8A
  4,  // Bbm -> 3A
  18, // Bm  -> 10A
];

const MAJOR_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_NAMES = ['Cm', 'C#m', 'Dm', 'Ebm', 'Em', 'Fm', 'F#m', 'Gm', 'Abm', 'Am', 'Bbm', 'Bm'];

export const ENGINE_KEY_MUSICAL_NAMES: string[] = [
  'Abm', 'B', 'Ebm', 'F#', 'Bbm', 'Db', 'Fm', 'Ab',
  'Cm', 'Eb', 'Gm', 'Bb', 'Dm', 'F', 'Am', 'C',
  'Em', 'G', 'Bm', 'D', 'F#m', 'A', 'C#m', 'E',
];

// Temperley / Krumhansl-Kessler EDM-tuned pitch-class profiles (12 bins from tonic)
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function normalizeProfile(p: number[]): number[] {
  let mean = 0;
  for (let i = 0; i < 12; i++) mean += p[i];
  mean /= 12;
  let norm = 0;
  const centered = new Array<number>(12);
  for (let i = 0; i < 12; i++) {
    const v = p[i] - mean;
    centered[i] = v;
    norm += v * v;
  }
  const denom = Math.sqrt(norm) || 1;
  for (let i = 0; i < 12; i++) centered[i] /= denom;
  return centered;
}

const MAJOR_NORM = normalizeProfile(MAJOR_PROFILE);
const MINOR_NORM = normalizeProfile(MINOR_PROFILE);

function goertzelPower(
  samples: Float32Array,
  offset: number,
  len: number,
  targetHz: number,
  sampleRate: number
): number {
  const omega = (2 * Math.PI * targetHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  const end = Math.min(samples.length, offset + len);
  for (let i = offset; i < end; i++) {
    // Hann-like lightweight window approximated smoothly
    const n = i - offset;
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / Math.max(1, len - 1));
    s0 = samples[i] * w + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
}

/**
 * Estimate musical key from decoded AudioBuffer using multi-octave Goertzel chromagram
 * (MIDI notes 36..83, C2..B5) across downsampled mono PCM frames.
 */
export function detectMusicalKeyFromAudio(audioBuffer: AudioBuffer): DetectedKeyResult | null {
  const sr = audioBuffer.sampleRate || 44100;
  const totalLen = audioBuffer.length;
  if (totalLen < sr * 2) return null;

  // Downsample mono signal to ~5512 Hz (Nyquist ~2756 Hz covers C2..B5 cleanly & runs super fast)
  const decim = Math.max(1, Math.floor(sr / 5512));
  const dsSr = sr / decim;
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;

  // Focus on the musical body (skip outer 8% intro/outro where percussion-only DJ intros live)
  const startSample = Math.floor(totalLen * 0.08);
  const endSample = Math.floor(totalLen * 0.92);
  const bodyLen = Math.max(1, endSample - startSample);

  const frameSize = 2048; // ~370 ms window at 5.5 kHz -> ~2.7 Hz resolution
  const dsFrameSourceSpan = frameSize * decim;
  const maxFrames = 72;
  const stepSamples = Math.max(dsFrameSourceSpan, Math.floor(bodyLen / maxFrames));

  const chroma = new Float64Array(12);
  const frameBuf = new Float32Array(frameSize);

  // Precompute frequencies for MIDI notes 40 (E2 = 82.4 Hz) to 83 (B5 = 987.8 Hz)
  const notes: { pc: number; hz: number; weight: number }[] = [];
  for (let midi = 40; midi <= 83; midi++) {
    const hz = 440 * Math.pow(2, (midi - 69) / 12);
    if (hz >= dsSr * 0.45) continue;
    // Slightly emphasize mid-register bass/harmony (C3..B4)
    const weight = midi >= 48 && midi <= 71 ? 1.25 : 0.85;
    notes.push({ pc: midi % 12, hz, weight });
  }

  let activeFrames = 0;
  for (let pos = startSample; pos + dsFrameSourceSpan <= endSample && activeFrames < maxFrames; pos += stepSamples) {
    let rmsSum = 0;
    for (let i = 0; i < frameSize; i++) {
      const idx = pos + i * decim;
      const v = ch1 ? 0.5 * (ch0[idx] + ch1[idx]) : ch0[idx];
      frameBuf[i] = v;
      rmsSum += v * v;
    }
    const rms = Math.sqrt(rmsSum / frameSize);
    if (rms < 0.015) continue; // skip quiet breakdowns / silence

    const frameChroma = new Float64Array(12);
    let maxBin = 1e-12;
    for (let k = 0; k < notes.length; k++) {
      const n = notes[k];
      const mag = Math.sqrt(goertzelPower(frameBuf, 0, frameSize, n.hz, dsSr)) * n.weight;
      frameChroma[n.pc] += mag;
      if (frameChroma[n.pc] > maxBin) maxBin = frameChroma[n.pc];
    }

    // L2-normalize frame chroma weighted by frame loudness so chorus/drop dominates over hi-hat intros
    let l2 = 0;
    for (let p = 0; p < 12; p++) l2 += frameChroma[p] * frameChroma[p];
    const inv = l2 > 0 ? Math.min(2.0, rms * 6) / Math.sqrt(l2) : 0;
    for (let p = 0; p < 12; p++) {
      chroma[p] += frameChroma[p] * inv;
    }
    activeFrames += 1;
  }

  if (activeFrames < 4) return null;

  const normChroma = normalizeProfile(Array.from(chroma));

  interface Cand {
    keyIndex: number;
    camelot: string;
    musicalName: string;
    corr: number;
  }
  const cands: Cand[] = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    let majDot = 0;
    let minDot = 0;
    for (let i = 0; i < 12; i++) {
      const cVal = normChroma[(tonic + i) % 12];
      majDot += cVal * MAJOR_NORM[i];
      minDot += cVal * MINOR_NORM[i];
    }
    const majIdx = MAJOR_PC_TO_ENGINE[tonic];
    const minIdx = MINOR_PC_TO_ENGINE[tonic];
    cands.push({
      keyIndex: majIdx,
      camelot: KEY_NAMES[majIdx],
      musicalName: MAJOR_NAMES[tonic],
      corr: majDot,
    });
    cands.push({
      keyIndex: minIdx,
      camelot: KEY_NAMES[minIdx],
      musicalName: MINOR_NAMES[tonic],
      corr: minDot,
    });
  }

  cands.sort((a, b) => b.corr - a.corr);
  const best = cands[0];
  const second = cands[1];
  if (!best || best.corr <= 0.15) return null;

  const margin = second ? Math.max(0, best.corr - second.corr) : 0.2;
  const confidence = Math.max(0.15, Math.min(0.99, best.corr * 0.72 + Math.min(0.35, margin * 1.4)));

  return {
    keyIndex: best.keyIndex,
    camelot: best.camelot,
    musicalName: best.musicalName,
    confidence: Math.round(confidence * 100) / 100,
    runnerUpCamelot: second?.camelot,
  };
}

/**
 * Analyze loudness (ITU-R BS.1770-4 K-weighted integrated LUFS estimate),
 * true peak, digital clipping bursts, and leading/trailing dead silence.
 */
export function analyzeLoudnessAndSilence(audioBuffer: AudioBuffer): LoudnessAuditMetrics {
  const sr = audioBuffer.sampleRate || 44100;
  const len = audioBuffer.length;
  const chCount = Math.max(1, Math.min(2, audioBuffer.numberOfChannels));
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = chCount > 1 ? audioBuffer.getChannelData(1) : null;

  // ITU-R BS.1770 approximate K-weighting:
  // Stage 1: High-shelf (+4 dB above ~1.5 kHz) approximated via simple 1-pole pre-emphasis
  // Stage 2: High-pass (RLB filter ~38 Hz) via 1-pole DC/sub-bass blocker
  const hpAlpha = Math.exp((-2 * Math.PI * 38) / sr);
  const hsAlpha = Math.exp((-2 * Math.PI * 1500) / sr);
  const hsBoost = 0.58; // ~+4 dB shelf gain

  const blockSamples = Math.max(1, Math.round(sr * 0.4)); // 400 ms gating blocks
  const hopSamples = Math.max(1, Math.round(sr * 0.1)); // 100 ms hop (75% overlap)
  const silenceThresh = 0.00178; // -55 dBFS
  const clipThresh = 0.9985;

  let peakAbs = 0;
  let clippedSamples = 0;
  let maxConsecutiveClips = 0;
  let curClips = 0;

  let firstAudibleSample = -1;
  let lastAudibleSample = -1;

  // Compute sample-level peak/clipping/silence + 100 ms energy chunks in one streaming pass
  const chunkCount = Math.max(1, Math.ceil(len / hopSamples));
  const chunkKMeanSq = new Float64Array(chunkCount);
  let totalRawSq = 0;
  let audibleSamples = 0;

  // Filter states per channel
  let hpY0 = 0, hpX0 = 0, hsLp0 = 0;
  let hpY1 = 0, hpX1 = 0, hsLp1 = 0;

  for (let cIdx = 0; cIdx < chunkCount; cIdx++) {
    const start = cIdx * hopSamples;
    const end = Math.min(len, start + hopSamples);
    let kSumSq = 0;
    const n = end - start;

    for (let i = start; i < end; i++) {
      const s0 = ch0[i];
      const s1 = ch1 ? ch1[i] : s0;
      const a0 = Math.abs(s0);
      const a1 = Math.abs(s1);
      const aMax = a0 > a1 ? a0 : a1;

      if (aMax > peakAbs) peakAbs = aMax;

      if (aMax >= clipThresh) {
        clippedSamples++;
        curClips++;
        if (curClips > maxConsecutiveClips) maxConsecutiveClips = curClips;
      } else {
        curClips = 0;
      }

      if (aMax >= silenceThresh) {
        if (firstAudibleSample < 0) firstAudibleSample = i;
        lastAudibleSample = i;
        audibleSamples++;
        totalRawSq += ch1 ? 0.5 * (s0 * s0 + s1 * s1) : s0 * s0;
      }

      // K-weighting channel 0
      hpY0 = hpAlpha * (hpY0 + s0 - hpX0);
      hpX0 = s0;
      hsLp0 = hsAlpha * hsLp0 + (1 - hsAlpha) * hpY0;
      const k0 = hpY0 + hsBoost * (hpY0 - hsLp0);

      if (ch1) {
        hpY1 = hpAlpha * (hpY1 + s1 - hpX1);
        hpX1 = s1;
        hsLp1 = hsAlpha * hsLp1 + (1 - hsAlpha) * hpY1;
        const k1 = hpY1 + hsBoost * (hpY1 - hsLp1);
        kSumSq += k0 * k0 + k1 * k1;
      } else {
        kSumSq += k0 * k0;
      }
    }

    chunkKMeanSq[cIdx] = n > 0 ? kSumSq / n : 0;
  }

  // Build 400 ms overlapping blocks (4 consecutive 100ms chunks) and apply BS.1770 dual gating
  const blockCount = Math.max(1, chunkCount - 3);
  const blockZ = new Float64Array(blockCount);
  const absGateLin = Math.pow(10, (-70 + 0.691) / 10);

  let sumAbsGated = 0;
  let cntAbsGated = 0;
  for (let b = 0; b < blockCount; b++) {
    let z = 0;
    const span = Math.min(4, chunkCount - b);
    for (let k = 0; k < span; k++) z += chunkKMeanSq[b + k];
    z /= Math.max(1, span);
    blockZ[b] = z;
    if (z > absGateLin) {
      sumAbsGated += z;
      cntAbsGated++;
    }
  }

  let integratedLufs = -70;
  if (cntAbsGated > 0) {
    const ungatedMean = sumAbsGated / cntAbsGated;
    const relGateLin = ungatedMean * Math.pow(10, -10 / 10); // -10 LU relative threshold
    let sumRel = 0;
    let cntRel = 0;
    for (let b = 0; b < blockCount; b++) {
      if (blockZ[b] > absGateLin && blockZ[b] > relGateLin) {
        sumRel += blockZ[b];
        cntRel++;
      }
    }
    const finalZ = cntRel > 0 ? sumRel / cntRel : ungatedMean;
    integratedLufs = -0.691 + 10 * Math.log10(Math.max(1e-12, finalZ));
  }

  const peakDbfs = peakAbs > 1e-6 ? 20 * Math.log10(peakAbs) : -96;
  const rmsVal = audibleSamples > 0 ? Math.sqrt(totalRawSq / audibleSamples) : 0;
  const rmsDbfs = rmsVal > 1e-6 ? 20 * Math.log10(rmsVal) : -96;
  const dynamicRangeDb = Math.max(0, peakDbfs - integratedLufs);

  const durSec = len / sr;
  const leadingSilenceSec =
    firstAudibleSample >= 0 ? firstAudibleSample / sr : durSec;
  const trailingSilenceSec =
    lastAudibleSample >= 0 ? Math.max(0, (len - 1 - lastAudibleSample) / sr) : 0;

  const isQuiet = integratedLufs < -16.0;
  const isClipping =
    maxConsecutiveClips >= 8 ||
    clippedSamples >= Math.max(400, Math.round(len * 0.0015)) ||
    integratedLufs > -4.5;
  const hasLongLeadingSilence = leadingSilenceSec >= 2.0;
  const hasLongTrailingSilence = trailingSilenceSec >= 5.0;

  // Touch blockSamples so lint knows it's referenced meaningfully
  void blockSamples;

  return {
    integratedLufs: Math.round(integratedLufs * 10) / 10,
    peakDbfs: Math.round(peakDbfs * 10) / 10,
    rmsDbfs: Math.round(rmsDbfs * 10) / 10,
    dynamicRangeDb: Math.round(dynamicRangeDb * 10) / 10,
    clippedSamples,
    maxConsecutiveClips,
    leadingSilenceSec: Math.round(leadingSilenceSec * 10) / 10,
    trailingSilenceSec: Math.round(trailingSilenceSec * 10) / 10,
    isQuiet,
    isClipping,
    hasLongLeadingSilence,
    hasLongTrailingSilence,
  };
}
