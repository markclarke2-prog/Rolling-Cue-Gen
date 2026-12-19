import {
  analyzeBeatgridExactOnCurves,
  extractFullRateOnsetCurves,
  fluidBeatToSample,
  inspectBeatgrid,
  phaseLockTargetBpmToAudio,
  rescaleBeatDataOctave,
} from '../src/core/djayPro';
import {
  buildBeatData,
  decodeBeatData,
  encodeBeatData,
  type BeatData,
} from '../src/core/engineLib';

// Lightweight AudioBuffer shim for Node/tsx DSP testing
function makeAudioBuffer(samples: Float32Array, sampleRate = 44100): AudioBuffer {
  return {
    sampleRate,
    length: samples.length,
    duration: samples.length / sampleRate,
    numberOfChannels: 1,
    getChannelData: () => samples,
    copyFromChannel: () => {},
    copyToChannel: () => {},
  } as unknown as AudioBuffer;
}

// Deterministic PRNG so tests are 100% reproducible
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Realistic TR-909 style pitch-swept kick drum (starts at exact sample `startIdx`)
function addKick(buf: Float32Array, sr: number, startSec: number, amp = 0.85, attackMs = 2.0) {
  const start = Math.round(startSec * sr);
  const dur = Math.round(0.18 * sr);
  const attackSamples = Math.max(1, Math.round((attackMs / 1000) * sr));
  let phase = 0;
  for (let i = 0; i < dur; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= buf.length) continue;
    const t = i / sr;
    // Pitch sweep 150Hz -> 48Hz over 45ms + brief click transient
    const freq = 48 + 115 * Math.exp(-t / 0.025);
    phase += (2 * Math.PI * freq) / sr;
    const atk = i < attackSamples ? i / attackSamples : 1;
    const env = Math.exp(-t / 0.075) * atk;
    const click = Math.exp(-t / 0.003) * Math.sin(2 * Math.PI * 1600 * t) * 0.25;
    buf[idx] += amp * (Math.sin(phase) * env + click * atk);
  }
}

// Snare/clap (band-limited noise burst + 190Hz body)
function addSnare(
  buf: Float32Array,
  sr: number,
  startSec: number,
  amp = 0.55,
  rng = mulberry32(7)
) {
  const start = Math.round(startSec * sr);
  const dur = Math.round(0.11 * sr);
  for (let i = 0; i < dur; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= buf.length) continue;
    const t = i / sr;
    const env = Math.exp(-t / 0.035);
    const noise = (rng() * 2 - 1) * 0.65;
    const body = Math.sin(2 * Math.PI * 195 * t) * Math.exp(-t / 0.025) * 0.55;
    buf[idx] += amp * (noise * env + body);
  }
}

// Closed hi-hat (high-frequency noise)
function addHiHat(
  buf: Float32Array,
  sr: number,
  startSec: number,
  amp = 0.25,
  rng = mulberry32(13)
) {
  const start = Math.round(startSec * sr);
  const dur = Math.round(0.035 * sr);
  let prev = 0;
  for (let i = 0; i < dur; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= buf.length) continue;
    const t = i / sr;
    const white = rng() * 2 - 1;
    const hp = white - prev;
    prev = white;
    buf[idx] += amp * hp * 0.5 * Math.exp(-t / 0.012);
  }
}

// Sidechained booming off-beat sub-bass note (55Hz)
function addSubBass(buf: Float32Array, sr: number, startSec: number, durSec: number, amp = 0.72) {
  const start = Math.round(startSec * sr);
  const dur = Math.round(durSec * sr);
  const attack = Math.max(1, Math.round(0.015 * sr));
  const release = Math.max(1, Math.round(0.02 * sr));
  for (let i = 0; i < dur; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= buf.length) continue;
    const t = i / sr;
    let env = 1;
    if (i < attack) env = i / attack;
    else if (i > dur - release) env = (dur - i) / release;
    buf[idx] += amp * env * (Math.sin(2 * Math.PI * 55 * t) * 0.8 + Math.sin(2 * Math.PI * 110 * t) * 0.2);
  }
}

// Ambient pad
function addPad(buf: Float32Array, sr: number, startSec: number, endSec: number, amp = 0.22) {
  const s0 = Math.max(0, Math.round(startSec * sr));
  const s1 = Math.min(buf.length, Math.round(endSec * sr));
  for (let i = s0; i < s1; i++) {
    const t = i / sr;
    buf[i] += amp * (0.5 * Math.sin(2 * Math.PI * 220 * t) + 0.5 * Math.sin(2 * Math.PI * 330 * t));
  }
}

function softClip(buf: Float32Array) {
  for (let i = 0; i < buf.length; i++) {
    buf[i] = Math.tanh(buf[i]);
  }
}

function makeExistingDbGrid(sr: number, len: number, bpm: number, originSec: number): BeatData {
  const blob = buildBeatData(sr, len, bpm, originSec * sr);
  return decodeBeatData(blob);
}

function phaseErrorMs(measuredOriginSec: number, trueOriginSec: number, bpm: number): number {
  const spb = 60 / bpm;
  let d = (((measuredOriginSec - trueOriginSec) % spb) + spb) % spb;
  if (d > spb / 2) d -= spb;
  return d * 1000;
}

interface TestCase {
  name: string;
  expectedBpm: number;
  bpmTol: number;
  expectedOriginSec: number;
  phaseTolMs: number;
  expectFluid?: boolean;
  expectHalfError?: boolean;
  expectDoubleError?: boolean;
  expectHalfBeatOff?: boolean;
  run: () => {
    buf: Float32Array;
    sr: number;
    dbBeat: BeatData;
    hintBpm: number;
    webReferenceBpm?: number;
  };
}

const SR = 44100;

const TESTS: TestCase[] = [
  {
    name: '1. Clean 128 BPM House with halved DB (64 BPM)',
    expectedBpm: 128,
    bpmTol: 0.02,
    expectedOriginSec: 0.02,
    phaseTolMs: 4,
    expectHalfError: true,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 128;
      const rng = mulberry32(1);
      for (let k = 0; 0.02 + k * spb < dur - 0.5; k++) {
        const t = 0.02 + k * spb;
        addKick(buf, SR, t, 0.85);
        addHiHat(buf, SR, t + spb * 0.5, 0.25, rng);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.45, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 64, 0.02), hintBpm: 64 };
    },
  },
  {
    name: '2. Kick-only 128 BPM 4-on-the-floor (no hi-hats, no DB grid)',
    expectedBpm: 128,
    bpmTol: 0.02,
    expectedOriginSec: 0.1,
    phaseTolMs: 4,
    run: () => {
      const dur = 75;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 128;
      for (let k = 0; 0.1 + k * spb < dur - 0.5; k++) {
        addKick(buf, SR, 0.1 + k * spb, 0.85);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: { sample_rate: SR, length: buf.length, grid: [] }, hintBpm: 0 };
    },
  },
  {
    name: '3. 7-minute (420s) Extended Club Mix at 124.025 BPM',
    expectedBpm: 124.025,
    bpmTol: 0.015,
    expectedOriginSec: 0.04,
    phaseTolMs: 5,
    run: () => {
      const dur = 420;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 124.025;
      const rng = mulberry32(3);
      for (let k = 0; 0.04 + k * spb < dur - 1; k++) {
        const t = 0.04 + k * spb;
        addKick(buf, SR, t, 0.82);
        addHiHat(buf, SR, t + spb * 0.5, 0.2, rng);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.4, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: { sample_rate: SR, length: buf.length, grid: [] }, hintBpm: 0 };
    },
  },
  {
    name: '4. Tech House 126 BPM with booming off-beat sidechained sub-bass',
    expectedBpm: 126,
    bpmTol: 0.02,
    expectedOriginSec: 0.05,
    phaseTolMs: 4,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 126;
      const rng = mulberry32(4);
      for (let k = 0; 0.05 + k * spb < dur - 0.5; k++) {
        const t = 0.05 + k * spb;
        addKick(buf, SR, t, 0.85);
        addSubBass(buf, SR, t + spb * 0.5, spb * 0.45, 0.85);
        addHiHat(buf, SR, t + spb * 0.5, 0.22, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: { sample_rate: SR, length: buf.length, grid: [] }, hintBpm: 0 };
    },
  },
  {
    name: '5. Loud Drop + Quiet 16-beat Hi-Hat Intro at 125 BPM',
    expectedBpm: 125,
    bpmTol: 0.02,
    expectedOriginSec: 0.03,
    phaseTolMs: 4,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 125;
      const rng = mulberry32(5);
      // Quiet intro: off-beat hi-hats only for 16 beats
      for (let k = 0; k < 16; k++) {
        const t = 0.03 + k * spb;
        addHiHat(buf, SR, t + spb * 0.5, 0.08, rng);
      }
      // Heavy drop with loud continuous bass/pad + kicks
      addPad(buf, SR, 0.03 + 16 * spb, dur - 2, 0.3);
      for (let k = 16; 0.03 + k * spb < dur - 1; k++) {
        const t = 0.03 + k * spb;
        addKick(buf, SR, t, 0.9);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.5, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: { sample_rate: SR, length: buf.length, grid: [] }, hintBpm: 0 };
    },
  },
  {
    name: '6. MP3 26ms padding offset at 128 BPM (DB grid at 0ms)',
    expectedBpm: 128,
    bpmTol: 0.02,
    expectedOriginSec: 0.026,
    phaseTolMs: 4,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 128;
      const rng = mulberry32(6);
      for (let k = 0; 0.026 + k * spb < dur - 0.5; k++) {
        const t = 0.026 + k * spb;
        addKick(buf, SR, t, 0.88);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.42, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 128, 0.0), hintBpm: 128 };
    },
  },
  {
    name: '7. Off-Beat DB Grid (+0.5 beat shifted) at 128 BPM',
    expectedBpm: 128,
    bpmTol: 0.02,
    expectedOriginSec: 0.02,
    phaseTolMs: 4,
    expectHalfBeatOff: true,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 128;
      const rng = mulberry32(7);
      for (let k = 0; 0.02 + k * spb < dur - 0.5; k++) {
        const t = 0.02 + k * spb;
        addKick(buf, SR, t, 0.88);
        addHiHat(buf, SR, t + spb * 0.5, 0.2, rng);
      }
      softClip(buf);
      return {
        buf,
        sr: SR,
        dbBeat: makeExistingDbGrid(SR, buf.length, 128, 0.02 + spb * 0.5),
        hintBpm: 128,
      };
    },
  },
  {
    name: '8. Drum & Bass 174 BPM (kick 1 & 2.5, snare 2 & 4) with halved DB (87 BPM)',
    expectedBpm: 174,
    bpmTol: 0.03,
    expectedOriginSec: 0.015,
    phaseTolMs: 4,
    expectHalfError: true,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 174;
      const rng = mulberry32(8);
      for (let bar = 0; 0.015 + (bar * 4 + 4) * spb < dur - 0.5; bar++) {
        const b0 = 0.015 + bar * 4 * spb;
        addKick(buf, SR, b0, 0.9);
        addSnare(buf, SR, b0 + spb, 0.72, rng);
        addKick(buf, SR, b0 + 2.5 * spb, 0.85);
        addSnare(buf, SR, b0 + 3 * spb, 0.72, rng);
        for (let h = 0; h < 8; h++) {
          addHiHat(buf, SR, b0 + h * 0.5 * spb, 0.16, rng);
        }
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 87, 0.015), hintBpm: 87 };
    },
  },
  {
    name: '9. True Slow R&B / Half-time 72 BPM (must NOT double to 144 BPM)',
    expectedBpm: 72,
    bpmTol: 0.02,
    expectedOriginSec: 0.05,
    phaseTolMs: 5,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 72;
      const rng = mulberry32(9);
      for (let bar = 0; 0.05 + (bar * 4 + 4) * spb < dur - 0.5; bar++) {
        const b0 = 0.05 + bar * 4 * spb;
        addKick(buf, SR, b0, 0.9);
        addSnare(buf, SR, b0 + spb, 0.65, rng);
        addKick(buf, SR, b0 + 2 * spb, 0.85);
        addSnare(buf, SR, b0 + 3 * spb, 0.65, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 72, 0.05), hintBpm: 72 };
    },
  },
  {
    name: '10. Boom-Bap Hip-Hop 90 BPM (must stay 90 BPM)',
    expectedBpm: 90,
    bpmTol: 0.02,
    expectedOriginSec: 0.04,
    phaseTolMs: 5,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 90;
      const rng = mulberry32(10);
      for (let bar = 0; 0.04 + (bar * 4 + 4) * spb < dur - 0.5; bar++) {
        const b0 = 0.04 + bar * 4 * spb;
        addKick(buf, SR, b0, 0.9);
        addSnare(buf, SR, b0 + spb, 0.7, rng);
        addKick(buf, SR, b0 + 2 * spb, 0.85);
        addSnare(buf, SR, b0 + 3 * spb, 0.7, rng);
        for (let h = 0; h < 8; h++) addHiHat(buf, SR, b0 + h * 0.5 * spb, 0.14, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 90, 0.04), hintBpm: 90 };
    },
  },
  {
    name: '11. Techno 140 BPM with halved DB (70 BPM)',
    expectedBpm: 140,
    bpmTol: 0.02,
    expectedOriginSec: 0.03,
    phaseTolMs: 4,
    expectHalfError: true,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 140;
      const rng = mulberry32(11);
      for (let k = 0; 0.03 + k * spb < dur - 0.5; k++) {
        const t = 0.03 + k * spb;
        addKick(buf, SR, t, 0.92);
        addHiHat(buf, SR, t + spb * 0.5, 0.25, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 70, 0.03), hintBpm: 70 };
    },
  },
  {
    name: '12. UK Garage / 2-Step 132 BPM with halved DB (66 BPM)',
    expectedBpm: 132,
    bpmTol: 0.03,
    expectedOriginSec: 0.02,
    phaseTolMs: 5,
    expectHalfError: true,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 132;
      const rng = mulberry32(12);
      for (let bar = 0; 0.02 + (bar * 4 + 4) * spb < dur - 0.5; bar++) {
        const b0 = 0.02 + bar * 4 * spb;
        addKick(buf, SR, b0, 0.88);
        addSnare(buf, SR, b0 + spb, 0.68, rng);
        addKick(buf, SR, b0 + 2.75 * spb, 0.82);
        addSnare(buf, SR, b0 + 3 * spb, 0.68, rng);
        for (let h = 0; h < 4; h++) addHiHat(buf, SR, b0 + (h + 0.5) * spb, 0.2, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 66, 0.02), hintBpm: 66 };
    },
  },
  {
    name: '13. Double-BPM DB Error (True 98 BPM, DB stored as 196 BPM)',
    expectedBpm: 98,
    bpmTol: 0.03,
    expectedOriginSec: 0.04,
    phaseTolMs: 5,
    expectDoubleError: true,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 98;
      const rng = mulberry32(13);
      for (let k = 0; 0.04 + k * spb < dur - 0.5; k++) {
        const t = 0.04 + k * spb;
        addKick(buf, SR, t, 0.88);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.55, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 196, 0.04), hintBpm: 196 };
    },
  },
  {
    name: '14. Triplet-hat 120 BPM House (must NOT pick 90 or 160 BPM)',
    expectedBpm: 120,
    bpmTol: 0.02,
    expectedOriginSec: 0.03,
    phaseTolMs: 4,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 120;
      const rng = mulberry32(14);
      for (let k = 0; 0.03 + k * spb < dur - 0.5; k++) {
        const t = 0.03 + k * spb;
        addKick(buf, SR, t, 0.88);
        addHiHat(buf, SR, t + spb / 3, 0.22, rng);
        addHiHat(buf, SR, t + (2 * spb) / 3, 0.22, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: { sample_rate: SR, length: buf.length, grid: [] }, hintBpm: 0 };
    },
  },
  {
    name: '15. Hardstyle 150 BPM with halved DB (75 BPM)',
    expectedBpm: 150,
    bpmTol: 0.02,
    expectedOriginSec: 0.02,
    phaseTolMs: 4,
    expectHalfError: true,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 150;
      for (let k = 0; 0.02 + k * spb < dur - 0.5; k++) {
        addKick(buf, SR, 0.02 + k * spb, 0.95);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 75, 0.02), hintBpm: 75 };
    },
  },
  {
    name: '16. Track with 16-bar beatless ambient breakdown at 128 BPM',
    expectedBpm: 128,
    bpmTol: 0.02,
    expectedOriginSec: 0.03,
    phaseTolMs: 4,
    run: () => {
      const dur = 120;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 128;
      const rng = mulberry32(16);
      for (let k = 0; 0.03 + k * spb < dur - 0.5; k++) {
        const t = 0.03 + k * spb;
        // Beats 64..127 are pure ambient breakdown
        if (k >= 64 && k < 128) continue;
        addKick(buf, SR, t, 0.88);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.45, rng);
      }
      addPad(buf, SR, 0.03 + 64 * spb, 0.03 + 128 * spb, 0.25);
      softClip(buf);
      return { buf, sr: SR, dbBeat: { sample_rate: SR, length: buf.length, grid: [] }, hintBpm: 0 };
    },
  },
  {
    name: '17. Live drummer / Vinyl drift (120.0 -> 122.5 BPM over 120s)',
    expectedBpm: 121.25,
    bpmTol: 1.5,
    expectedOriginSec: 0.05,
    phaseTolMs: 25,
    expectFluid: true,
    run: () => {
      const dur = 120;
      const buf = new Float32Array(dur * SR);
      const rng = mulberry32(17);
      let t = 0.05;
      let k = 0;
      while (t < dur - 0.5) {
        const frac = t / dur;
        const instBpm = 120 + 2.5 * frac;
        addKick(buf, SR, t, 0.88);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.45, rng);
        t += 60 / instBpm;
        k++;
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 120, 0.05), hintBpm: 120 };
    },
  },
  {
    name: '18. Micro-BPM drift error (DB 128.00 vs true 128.18 BPM over 240s)',
    expectedBpm: 128.18,
    bpmTol: 0.015,
    expectedOriginSec: 0.03,
    phaseTolMs: 4,
    run: () => {
      const dur = 240;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 128.18;
      const rng = mulberry32(18);
      for (let k = 0; 0.03 + k * spb < dur - 0.5; k++) {
        const t = 0.03 + k * spb;
        addKick(buf, SR, t, 0.86);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.42, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 128.0, 0.03), hintBpm: 128.0 };
    },
  },
  {
    name: '19. Non-integer fractional BPM (123.45 BPM, must NOT wrongly snap to 123.5)',
    expectedBpm: 123.45,
    bpmTol: 0.015,
    expectedOriginSec: 0.025,
    phaseTolMs: 4,
    run: () => {
      const dur = 180;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 123.45;
      const rng = mulberry32(19);
      for (let k = 0; 0.025 + k * spb < dur - 0.5; k++) {
        const t = 0.025 + k * spb;
        addKick(buf, SR, t, 0.85);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.42, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: { sample_rate: SR, length: buf.length, grid: [] }, hintBpm: 0 };
    },
  },
  {
    name: '20. Slow-attack 808 sub-kick (10ms soft ramp) at 122 BPM',
    expectedBpm: 122,
    bpmTol: 0.02,
    expectedOriginSec: 0.035,
    phaseTolMs: 5,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 122;
      const rng = mulberry32(20);
      for (let k = 0; 0.035 + k * spb < dur - 0.5; k++) {
        const t = 0.035 + k * spb;
        addKick(buf, SR, t, 0.85, 10.0);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.48, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: { sample_rate: SR, length: buf.length, grid: [] }, hintBpm: 0 };
    },
  },
  {
    name: '22. 95 BPM Reggaeton / Dancehall with 8th-note hi-hats (must NOT double to 190)',
    expectedBpm: 95,
    bpmTol: 0.03,
    expectedOriginSec: 0.03,
    phaseTolMs: 5,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 95;
      const rng = mulberry32(22);
      for (let bar = 0; 0.03 + (bar * 4 + 4) * spb < dur - 0.5; bar++) {
        const b0 = 0.03 + bar * 4 * spb;
        // Dembow pattern: kick on 1,2,3,4; snare on 1.75, 2.5, 3.75, 4.5 + 8th hats
        for (let b = 0; b < 4; b++) {
          addKick(buf, SR, b0 + b * spb, 0.9);
          addHiHat(buf, SR, b0 + (b + 0.5) * spb, 0.18, rng);
        }
        addSnare(buf, SR, b0 + 0.75 * spb, 0.55, rng);
        addSnare(buf, SR, b0 + 1.5 * spb, 0.5, rng);
        addSnare(buf, SR, b0 + 2.75 * spb, 0.55, rng);
        addSnare(buf, SR, b0 + 3.5 * spb, 0.5, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 95, 0.03), hintBpm: 95 };
    },
  },
  {
    name: '23. 68 BPM Slow R&B with 8th-note hi-hats (must NOT double to 136)',
    expectedBpm: 68,
    bpmTol: 0.03,
    expectedOriginSec: 0.04,
    phaseTolMs: 5,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 68;
      const rng = mulberry32(23);
      for (let bar = 0; 0.04 + (bar * 4 + 4) * spb < dur - 0.5; bar++) {
        const b0 = 0.04 + bar * 4 * spb;
        addKick(buf, SR, b0, 0.9);
        addSnare(buf, SR, b0 + spb, 0.65, rng);
        addKick(buf, SR, b0 + 2 * spb, 0.85);
        addSnare(buf, SR, b0 + 3 * spb, 0.65, rng);
        for (let h = 0; h < 8; h++) addHiHat(buf, SR, b0 + h * 0.5 * spb, 0.16, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 68, 0.04), hintBpm: 68 };
    },
  },
  {
    name: '24. 30-second ambient beatless intro then 128 BPM House drop',
    expectedBpm: 128,
    bpmTol: 0.02,
    expectedOriginSec: 30.0,
    phaseTolMs: 4,
    run: () => {
      const dur = 120;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 128;
      const rng = mulberry32(24);
      addPad(buf, SR, 0.2, 30.0, 0.2);
      for (let k = 0; 30.0 + k * spb < dur - 0.5; k++) {
        const t = 30.0 + k * spb;
        addKick(buf, SR, t, 0.9);
        addHiHat(buf, SR, t + spb * 0.5, 0.22, rng);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.45, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: { sample_rate: SR, length: buf.length, grid: [] }, hintBpm: 0 };
    },
  },
  {
    name: '25. 48kHz AudioBuffer vs 44.1kHz Engine DJ DB at 126 BPM',
    expectedBpm: 126,
    bpmTol: 0.02,
    expectedOriginSec: 0.045,
    phaseTolMs: 4,
    run: () => {
      const audioSr = 48000;
      const dur = 90;
      const buf = new Float32Array(dur * audioSr);
      const spb = 60 / 126;
      const rng = mulberry32(25);
      for (let k = 0; 0.045 + k * spb < dur - 0.5; k++) {
        const t = 0.045 + k * spb;
        addKick(buf, audioSr, t, 0.88);
        if (k % 2 === 1) addSnare(buf, audioSr, t, 0.45, rng);
      }
      softClip(buf);
      const dbLen441 = Math.round(dur * 44100);
      return {
        buf,
        sr: audioSr,
        dbBeat: makeExistingDbGrid(44100, dbLen441, 126, 0.0),
        hintBpm: 126,
      };
    },
  },
  {
    name: '26. Subtle +16ms DB phase error at 128 BPM (must detect and snap to <4ms)',
    expectedBpm: 128,
    bpmTol: 0.02,
    expectedOriginSec: 0.036,
    phaseTolMs: 4,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 128;
      const rng = mulberry32(26);
      for (let k = 0; 0.036 + k * spb < dur - 0.5; k++) {
        const t = 0.036 + k * spb;
        addKick(buf, SR, t, 0.88);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.45, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 128, 0.02), hintBpm: 128 };
    },
  },
  {
    name: '27. Micro-BPM error (DB 128.00 vs true 128.06 BPM over 240s)',
    expectedBpm: 128.06,
    bpmTol: 0.015,
    expectedOriginSec: 0.02,
    phaseTolMs: 4,
    run: () => {
      const dur = 240;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 128.06;
      const rng = mulberry32(27);
      for (let k = 0; 0.02 + k * spb < dur - 0.5; k++) {
        const t = 0.02 + k * spb;
        addKick(buf, SR, t, 0.88);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.44, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 128.0, 0.02), hintBpm: 128.0 };
    },
  },
  {
    name: '28. 7-minute (420s) Vinyl Rip at weird fractional 127.63 BPM (no DB hint)',
    expectedBpm: 127.63,
    bpmTol: 0.015,
    expectedOriginSec: 0.075,
    phaseTolMs: 5,
    run: () => {
      const dur = 420;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 127.63;
      const rng = mulberry32(28);
      for (let k = 0; 0.075 + k * spb < dur - 1; k++) {
        const t = 0.075 + k * spb;
        addKick(buf, SR, t, 0.85);
        addHiHat(buf, SR, t + spb * 0.5, 0.24, rng);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.42, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: { sample_rate: SR, length: buf.length, grid: [] }, hintBpm: 0 };
    },
  },
  {
    name: '29. 128 BPM House with loud 16th-note shakers + swung off-beats (must NOT trigger Fluid)',
    expectedBpm: 128,
    bpmTol: 0.02,
    expectedOriginSec: 0.02,
    phaseTolMs: 4,
    run: () => {
      const dur = 120;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 128;
      const rng = mulberry32(29);
      for (let k = 0; 0.02 + k * spb < dur - 0.5; k++) {
        const t = 0.02 + k * spb;
        addKick(buf, SR, t, 0.9);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.48, rng);
        // 16th-note swung shakers
        addHiHat(buf, SR, t + spb * 0.26, 0.28, rng);
        addHiHat(buf, SR, t + spb * 0.51, 0.34, rng);
        addHiHat(buf, SR, t + spb * 0.77, 0.28, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: { sample_rate: SR, length: buf.length, grid: [] }, hintBpm: 0 };
    },
  },
  {
    name: '30. 102 BPM Disco/Funk with strong 8th-note hats (DB=102, must stay 102)',
    expectedBpm: 102,
    bpmTol: 0.02,
    expectedOriginSec: 0.03,
    phaseTolMs: 4,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 102;
      const rng = mulberry32(30);
      for (let k = 0; 0.03 + k * spb < dur - 0.5; k++) {
        const t = 0.03 + k * spb;
        addKick(buf, SR, t, 0.88);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.55, rng);
        addHiHat(buf, SR, t + spb * 0.5, 0.28, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 102, 0.03), hintBpm: 102 };
    },
  },
  {
    name: '31. Syncopated 130 BPM Breakbeat (DB=65) + Web Reference 130 BPM',
    expectedBpm: 130,
    bpmTol: 0.03,
    expectedOriginSec: 0.025,
    phaseTolMs: 5,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 130;
      const rng = mulberry32(31);
      for (let bar = 0; 0.025 + (bar * 4 + 4) * spb < dur - 0.5; bar++) {
        const b0 = 0.025 + bar * 4 * spb;
        addKick(buf, SR, b0, 0.9);
        addSnare(buf, SR, b0 + spb, 0.42, rng);
        addKick(buf, SR, b0 + 2.5 * spb, 0.78);
        addSnare(buf, SR, b0 + 3 * spb, 0.42, rng);
        for (let h = 0; h < 8; h++) addHiHat(buf, SR, b0 + h * 0.5 * spb, 0.16, rng);
      }
      softClip(buf);
      return {
        buf,
        sr: SR,
        dbBeat: makeExistingDbGrid(SR, buf.length, 65, 0.025),
        hintBpm: 65,
        webReferenceBpm: 130,
      };
    },
  },
  {
    name: '32. Pitched DJ Edit (audio 128 BPM vs Web Original 124 BPM -> MUST stay 128)',
    expectedBpm: 128,
    bpmTol: 0.02,
    expectedOriginSec: 0.02,
    phaseTolMs: 4,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 128;
      const rng = mulberry32(32);
      for (let k = 0; 0.02 + k * spb < dur - 0.5; k++) {
        const t = 0.02 + k * spb;
        addKick(buf, SR, t, 0.9);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.5, rng);
        addHiHat(buf, SR, t + spb * 0.5, 0.22, rng);
      }
      softClip(buf);
      return {
        buf,
        sr: SR,
        dbBeat: makeExistingDbGrid(SR, buf.length, 128, 0.02),
        hintBpm: 128,
        webReferenceBpm: 124,
      };
    },
  },
  {
    name: '33. 115 BPM Afrobeats / Nu-Disco with syncopated kicks + shakers',
    expectedBpm: 115,
    bpmTol: 0.03,
    expectedOriginSec: 0.03,
    phaseTolMs: 5,
    run: () => {
      const dur = 90;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 115;
      const rng = mulberry32(33);
      for (let bar = 0; 0.03 + (bar * 4 + 4) * spb < dur - 0.5; bar++) {
        const b0 = 0.03 + bar * 4 * spb;
        addKick(buf, SR, b0, 0.9);
        addKick(buf, SR, b0 + 1 * spb, 0.85);
        addSnare(buf, SR, b0 + 1 * spb, 0.45, rng);
        addKick(buf, SR, b0 + 2 * spb, 0.88);
        addKick(buf, SR, b0 + 3 * spb, 0.85);
        addSnare(buf, SR, b0 + 3 * spb, 0.45, rng);
        addSnare(buf, SR, b0 + 2.75 * spb, 0.32, rng);
        for (let s = 0; s < 16; s++) addHiHat(buf, SR, b0 + s * 0.25 * spb, 0.14, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 115, 0.03), hintBpm: 115 };
    },
  },
  {
    name: '34. 138 BPM Trance with 16-beat ambient pad intro & halved DB (69 BPM)',
    expectedBpm: 138,
    bpmTol: 0.03,
    expectedOriginSec: 7.0,
    phaseTolMs: 4,
    expectHalfError: true,
    run: () => {
      const dur = 110;
      const buf = new Float32Array(dur * SR);
      const spb = 60 / 138;
      const rng = mulberry32(34);
      addPad(buf, SR, 0.1, 7.0, 0.18);
      for (let k = 0; 7.0 + k * spb < dur - 0.5; k++) {
        const t = 7.0 + k * spb;
        addKick(buf, SR, t, 0.92);
        addHiHat(buf, SR, t + spb * 0.5, 0.24, rng);
        if (k % 2 === 1) addSnare(buf, SR, t, 0.42, rng);
      }
      softClip(buf);
      return { buf, sr: SR, dbBeat: makeExistingDbGrid(SR, buf.length, 69, 7.0), hintBpm: 69 };
    },
  },
];

let passed = 0;
let failed = 0;

for (const tc of TESTS) {
  const { buf, sr, dbBeat, hintBpm, webReferenceBpm } = tc.run();
  const ab = makeAudioBuffer(buf, sr);
  const curves = extractFullRateOnsetCurves(ab);
  const res = analyzeBeatgridExactOnCurves(curves, dbBeat, hintBpm, {
    strictAudit: true,
    webReferenceBpm,
  });

  const gotBpm = res.info.exactAvgBpm || res.info.avgBpm;
  const gridSr = res.beatData.sample_rate || sr;
  const gotOriginSec = res.beatData.grid.length >= 2 ? fluidBeatToSample(res.beatData, 0) / gridSr : 0;
  const phErr = phaseErrorMs(gotOriginSec, tc.expectedOriginSec, tc.expectedBpm);
  const bpmDiff = Math.abs(gotBpm - tc.expectedBpm);

  const errs: string[] = [];
  if (bpmDiff > tc.bpmTol) {
    errs.push(`BPM got ${gotBpm.toFixed(3)} vs expected ${tc.expectedBpm} (diff ${bpmDiff.toFixed(3)} > ${tc.bpmTol})`);
  }
  if (!tc.expectFluid && Math.abs(phErr) > tc.phaseTolMs) {
    errs.push(`Phase err ${phErr.toFixed(2)}ms > ${tc.phaseTolMs}ms (got origin ${(gotOriginSec * 1000).toFixed(1)}ms)`);
  }
  if (tc.expectFluid && !res.info.isFluid) {
    errs.push(`Expected Fluid beatgrid, got steady ${gotBpm.toFixed(2)} BPM (MAD ${(res.proposedMetrics.madSec * 1000).toFixed(1)}ms)`);
  }
  if (!tc.expectFluid && res.info.isFluid) {
    errs.push(`Unexpected Fluid beatgrid on steady track (${res.info.minBpm}-${res.info.maxBpm} BPM)`);
  }
  if (tc.expectHalfError && !res.reasons.octaveHalfError) {
    errs.push(`Expected octaveHalfError=true, got reasons=${JSON.stringify(res.reasons)}`);
  }
  if (tc.expectDoubleError && !res.reasons.octaveDoubleError) {
    errs.push(`Expected octaveDoubleError=true, got reasons=${JSON.stringify(res.reasons)}`);
  }
  if (tc.expectHalfBeatOff && !res.reasons.halfBeatOff) {
    errs.push(`Expected halfBeatOff=true, got reasons=${JSON.stringify(res.reasons)}`);
  }

  if (errs.length === 0) {
    passed++;
    console.log(
      `PASS | ${tc.name} -> ${gotBpm.toFixed(3)} BPM, phase=${phErr.toFixed(2)}ms, MAD=${(res.proposedMetrics.madSec * 1000).toFixed(2)}ms, hitRate=${(res.proposedMetrics.hitRate * 100).toFixed(0)}%`
    );
  } else {
    failed++;
    console.log(
      `FAIL | ${tc.name}\n       ${errs.join(' | ')}\n       [got ${gotBpm.toFixed(3)} BPM, phase=${phErr.toFixed(2)}ms, MAD=${(res.proposedMetrics.madSec * 1000).toFixed(2)}ms, hitRate=${(res.proposedMetrics.hitRate * 100).toFixed(0)}%, changed=${res.changed}]`
    );
  }
}

// Round-trip & sample-lock octave tests
{
  const origBlob = buildBeatData(SR, 180 * SR, 128.0, 0.026 * SR);
  const orig = decodeBeatData(origBlob);
  const b0Orig = fluidBeatToSample(orig, 0);
  const halved = rescaleBeatDataOctave(orig, 0.5);
  const doubled = rescaleBeatDataOctave(halved, 2);
  const roundTrip = decodeBeatData(encodeBeatData(doubled));
  const b0Rt = fluidBeatToSample(roundTrip, 0);
  const rtBpm = inspectBeatgrid(roundTrip).exactAvgBpm;
  if (Math.abs(b0Rt - b0Orig) < 0.05 && Math.abs(rtBpm - 128.0) < 0.001) {
    passed++;
    console.log(`PASS | 21. Engine DJ encode/decode + octave ×2/÷2 sample-lock invariance -> ${rtBpm.toFixed(4)} BPM, Beat0 delta=${(b0Rt - b0Orig).toFixed(4)} samples`);
  } else {
    failed++;
    console.log(`FAIL | 21. Round-trip invariance -> bpm=${rtBpm}, b0Orig=${b0Orig}, b0Rt=${b0Rt}`);
  }
}

// Test 35: phaseLockTargetBpmToAudio when applying Web BPM to an off-phase DB grid
{
  const dur = 60;
  const buf = new Float32Array(dur * SR);
  const spb = 60 / 128;
  const rng = mulberry32(35);
  for (let k = 0; 0.032 + k * spb < dur - 0.5; k++) {
    const t = 0.032 + k * spb;
    addKick(buf, SR, t, 0.9);
    if (k % 2 === 1) addSnare(buf, SR, t, 0.48, rng);
  }
  softClip(buf);
  const ab = makeAudioBuffer(buf, SR);
  // Existing DB is off by +190ms AND halved (64 BPM)
  const badDb = makeExistingDbGrid(SR, buf.length, 64, 0.222);
  const lockedBeat = phaseLockTargetBpmToAudio(ab, badDb, 128);
  const lockedInfo = inspectBeatgrid(lockedBeat);
  const lockedOriginSec = fluidBeatToSample(lockedBeat, 0) / SR;
  const errMs = phaseErrorMs(lockedOriginSec, 0.032, 128);
  if (Math.abs(lockedInfo.exactAvgBpm - 128) < 0.01 && Math.abs(errMs) < 4) {
    passed++;
    console.log(`PASS | 35. phaseLockTargetBpmToAudio (Web BPM 128 on off-phase 64 BPM DB) -> ${lockedInfo.exactAvgBpm.toFixed(3)} BPM, phase=${errMs.toFixed(2)}ms`);
  } else {
    failed++;
    console.log(`FAIL | 35. phaseLockTargetBpmToAudio -> bpm=${lockedInfo.exactAvgBpm}, phase=${errMs.toFixed(2)}ms`);
  }
}

console.log(`\nSummary: ${passed}/${passed + failed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
