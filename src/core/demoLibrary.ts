/**
 * Creates a realistic Engine DJ 5.x SQLite database (m.db) on startup
 * with nested playlists, beat grids, existing cues on select tracks,
 * duplicate playlist entries (for testing Duplicates removal), and
 * synthesized multi-section dance audio so Web Audio analysis & preview
 * playback work out of the box alongside user-uploaded m.db and audio files.
 */

import {
  EngineLibrary,
  buildBeatData,
  buildTrackData,
  emptyCues,
  encodeBeatData,
  encodeQuickCues,
  getSqlJs,
} from './engineLib';
import { GROUP_COLOURS } from './autocue';

export interface DemoTrackSpec {
  id: number;
  title: string;
  artist: string;
  bpm: number;
  bpmEnd?: number;
  key: number; // Camelot 0..23
  bars: number;
  rootHz: number;
  hasPreCues: boolean;
  hasHandCues?: boolean;
  path: string;
}

export const DEMO_TRACKS: DemoTrackSpec[] = [
  {
    id: 1,
    title: 'Neon Horizon (Extended Mix)',
    artist: 'Klara & Volt',
    bpm: 126,
    key: 14, // 8A
    bars: 128,
    rootHz: 55.0,
    hasPreCues: false,
    path: 'Music/Club Sets/Neon Horizon (Extended Mix).wav',
  },
  {
    id: 2,
    title: 'Submerged Bassline',
    artist: 'Marco DeLuca',
    bpm: 128,
    key: 10, // 6A
    bars: 112,
    rootHz: 49.0,
    hasPreCues: true,
    path: 'Music/Club Sets/Submerged Bassline.wav',
  },
  {
    id: 3,
    title: 'Midnight Strobe',
    artist: 'Roxy & The Machine',
    bpm: 130,
    key: 18, // 10A
    bars: 128,
    rootHz: 61.74,
    hasPreCues: false,
    path: 'Music/Club Sets/Midnight Strobe.wav',
  },
  {
    id: 4,
    title: 'Velvet Acid',
    artist: 'Sasha V',
    bpm: 124,
    key: 6, // 4A
    bars: 96,
    rootHz: 58.27,
    hasPreCues: false,
    path: 'Music/Club Sets/Velvet Acid.wav',
  },
  {
    id: 5,
    title: 'Solaris Drift (Club Dub)',
    artist: 'Nadia Vance',
    bpm: 122,
    key: 15, // 8B
    bars: 112,
    rootHz: 65.41,
    hasPreCues: false,
    path: 'Music/Progressive/Solaris Drift (Club Dub).wav',
  },
  {
    id: 6,
    title: 'Afterhours Telemetry',
    artist: 'Juno & Rex',
    bpm: 125,
    key: 20, // 11A
    bars: 128,
    rootHz: 51.91,
    hasPreCues: false,
    hasHandCues: true,
    path: 'Music/Progressive/Afterhours Telemetry.wav',
  },
  {
    id: 7,
    title: 'Warehouse Echoes',
    artist: 'Derrick Vance',
    bpm: 132,
    key: 2, // 2A
    bars: 112,
    rootHz: 46.25,
    hasPreCues: true,
    path: 'Music/Peak Hour/Warehouse Echoes.wav',
  },
  {
    id: 8,
    title: 'Glass Skyline',
    artist: 'Mira K',
    bpm: 128,
    key: 12, // 7A
    bars: 96,
    rootHz: 55.0,
    hasPreCues: false,
    path: 'Music/Peak Hour/Glass Skyline.wav',
  },
  {
    id: 9,
    title: 'Warmup Pulse (Tools)',
    artist: 'Studio 808',
    bpm: 120,
    key: 8, // 5A
    bars: 96,
    rootHz: 51.91,
    hasPreCues: false,
    path: 'Music/Warmup/Warmup Pulse (Tools).wav',
  },
  {
    id: 10,
    title: 'Unsorted Crate Track',
    artist: 'Unknown Artist',
    bpm: 126,
    key: 16, // 9A
    bars: 80,
    rootHz: 55.0,
    hasPreCues: false,
    path: 'Music/Unsorted Crate Track.wav',
  },
  {
    id: 11,
    title: 'Elastic Horizon (122-128 Transition)',
    artist: 'Klara & Volt',
    bpm: 122,
    bpmEnd: 128,
    key: 14, // 8A
    bars: 96,
    rootHz: 55.0,
    hasPreCues: false,
    path: 'Music/Club Sets/Elastic Horizon.wav',
  },
];

/**
 * Synthesizes a multi-section dance track AudioBuffer whose structure genuinely
 * mirrors a real DJ track (including optional variable tempo shift for Fluid Beatgrid).
 */
export function synthesizeDemoAudio(spec: DemoTrackSpec, sampleRate = 22050): AudioBuffer {
  const splitBar = Math.floor(spec.bars / 2);
  const spb1 = 60.0 / spec.bpm;
  const spb2 = 60.0 / (spec.bpmEnd || spec.bpm);
  const dur1 = splitBar * 4 * spb1;
  const dur2 = (spec.bars - splitBar) * 4 * spb2;
  const duration = spec.bpmEnd ? dur1 + dur2 : spec.bars * 4 * spb1;
  const totalSamples = Math.floor(duration * sampleRate);
  const ctx = new OfflineAudioContext(1, totalSamples, sampleRate);
  const buf = ctx.createBuffer(1, totalSamples, sampleRate);
  const ch = buf.getChannelData(0);

  const drop1 = 32;
  const brk = Math.min(spec.bars - 32, 56);
  const rebuild = brk + 16;
  const drop2 = rebuild + 8;
  const outro = Math.max(drop2 + 8, spec.bars - 16);

  // Deterministic PRNG for hi-hats & risers
  let seed = spec.id * 977 + 13;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const spb = spec.bpmEnd && t >= dur1 ? spb2 : spb1;
    const beatPos = spec.bpmEnd && t >= dur1
      ? splitBar * 4 + (t - dur1) / spb2
      : t / spb1;
    const bar = Math.floor(beatPos / 4);
    const beatInBar = beatPos - bar * 4;
    const fracBeat = beatPos - Math.floor(beatPos);
    const beatTime = fracBeat * spb;

    const inIntro = bar < 16;
    const inBuild1 = bar >= 16 && bar < drop1;
    const inDrop1 = bar >= drop1 && bar < brk;
    const inBrk = bar >= brk && bar < rebuild;
    const inRebuild = bar >= rebuild && bar < drop2;
    const inDrop2 = bar >= drop2 && bar < outro;
    const inOutro = bar >= outro;

    let sample = 0;

    // 1. Kick drum (4-on-the-floor): active from bar 8..15, drops, and outro
    const kickActive =
      (bar >= 8 && inIntro) || inDrop1 || inDrop2 || inOutro;
    if (kickActive && beatTime < 0.22) {
      const env = Math.exp(-beatTime * 18);
      const pitch = 46 + 115 * Math.exp(-beatTime * 36);
      const kickAmp = inOutro ? 0.52 : inIntro ? 0.48 : 0.65;
      sample += Math.sin(2 * Math.PI * pitch * beatTime) * env * kickAmp;
    }

    // 2. Sub/Rolling bassline (offbeat 8th notes during drops)
    if (inDrop1 || inDrop2) {
      const subBeat = (beatPos * 2) % 1;
      const bassEnv = subBeat > 0.35 ? Math.exp(-(subBeat - 0.35) * 6) : 0.15;
      const bassAmp = 0.28;
      sample += Math.sin(2 * Math.PI * spec.rootHz * t) * bassEnv * bassAmp;
    }

    // 3. Pad / Chord drone (gives harmonic texture in intro, breakdown & drops)
    const padAmp = inBrk ? 0.22 : inIntro ? 0.12 : inOutro ? 0.08 : 0.15;
    sample +=
      (Math.sin(2 * Math.PI * spec.rootHz * 2 * t) * 0.6 +
        Math.sin(2 * Math.PI * spec.rootHz * 3 * t) * 0.4) *
      padAmp;

    // 4. High-frequency hats & risers (> 3000 Hz energy for structure.ts)
    const noise = rand();
    const eighth = (beatPos * 2) % 1;
    if (inBuild1 || inRebuild) {
      const progress = inBuild1
        ? (bar - 16) / Math.max(1, drop1 - 16)
        : (bar - rebuild) / Math.max(1, drop2 - rebuild);
      const rollRate = progress > 0.65 ? 4 : 2;
      const rollPhase = (beatPos * rollRate) % 1;
      const hatEnv = Math.exp(-rollPhase * 14);
      sample += noise * (0.12 + 0.32 * progress) * hatEnv;
    } else if (inDrop1 || inDrop2) {
      const hatEnv = eighth > 0.45 ? Math.exp(-(eighth - 0.45) * 20) : 0.04;
      sample += noise * 0.22 * hatEnv;
    } else if (inOutro && beatInBar < 4) {
      const hatEnv = eighth > 0.5 ? Math.exp(-(eighth - 0.5) * 24) : 0.02;
      sample += noise * 0.12 * hatEnv;
    }

    ch[i] = Math.max(-0.98, Math.min(0.98, sample));
  }

  return buf;
}

export function audioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const bytesPerSample = 2;
  const dataSize = length * numChannels * bytesPerSample;
  const wav = new ArrayBuffer(44 + dataSize);
  const dv = new DataView(wav);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      dv.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  dv.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, numChannels, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  dv.setUint16(32, numChannels * bytesPerSample, true);
  dv.setUint16(34, 16, true);
  writeStr(36, 'data');
  dv.setUint32(40, dataSize, true);

  let offset = 44;
  const chData = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    const s = Math.max(-1, Math.min(1, chData[i]));
    dv.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Blob([wav], { type: 'audio/wav' });
}

export async function createDemoLibrary(): Promise<{
  lib: EngineLibrary;
  demoBuffers: Map<number, { buffer: AudioBuffer; wavUrl: string; blob: Blob }>;
}> {
  const SQL = await getSqlJs();
  const db = new SQL.Database();

  db.run(`
    CREATE TABLE Track (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      playOrder INTEGER,
      length INTEGER,
      bpm INTEGER,
      year INTEGER,
      path TEXT,
      filename TEXT,
      bitrate INTEGER,
      bpmAnalyzed REAL,
      albumArtId INTEGER,
      fileBytes INTEGER,
      title TEXT,
      artist TEXT,
      album TEXT,
      genre TEXT,
      key INTEGER,
      fileType TEXT,
      isAnalyzed INTEGER,
      dateCreated INTEGER,
      dateAdded INTEGER
    );
    CREATE TABLE PerformanceData (
      trackId INTEGER PRIMARY KEY,
      trackData BLOB,
      overviewWaveFormData BLOB,
      beatData BLOB,
      quickCues BLOB,
      loops BLOB,
      thirdPartySourceId INTEGER,
      activeOnLoadLoops INTEGER
    );
    CREATE TABLE Playlist (
      id INTEGER PRIMARY KEY,
      title TEXT,
      parentListId INTEGER,
      nextListId INTEGER
    );
    CREATE TABLE PlaylistEntity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      listId INTEGER,
      trackId INTEGER,
      databaseUuid TEXT,
      nextEntityId INTEGER,
      membershipReference INTEGER
    );
    CREATE TABLE PreparelistEntity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trackId INTEGER
    );
  `);

  const sampleRate = 44100;
  const demoBuffers = new Map<
    number,
    { buffer: AudioBuffer; wavUrl: string; blob: Blob }
  >();

  for (const t of DEMO_TRACKS) {
    const splitBar = Math.floor(t.bars / 2);
    const spb1 = 60 / t.bpm;
    const spb2 = 60 / (t.bpmEnd || t.bpm);
    const duration = t.bpmEnd
      ? splitBar * 4 * spb1 + (t.bars - splitBar) * 4 * spb2
      : (t.bars * 4 * 60) / t.bpm;
    const lengthSamples = Math.round(duration * sampleRate);

    db.run(
      `INSERT INTO Track (id, length, bpm, path, filename, bitrate, bpmAnalyzed, title, artist, genre, key, fileType, isAnalyzed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        t.id,
        Math.round(duration),
        t.bpm,
        t.path,
        t.path.split('/').pop() || 'track.wav',
        1411,
        t.bpm,
        t.title,
        t.artist,
        'Electronic / Club',
        t.key,
        'wav',
      ]
    );

    const spb = (sampleRate * 60) / t.bpm;
    const barSamples = spb * 4;
    const beatDataBlob = t.bpmEnd
      ? encodeBeatData({
          sample_rate: sampleRate,
          length: lengthSamples,
          grid: [
            { pos: -4 * spb1 * sampleRate, beat: -4 },
            { pos: 0, beat: 0 },
            { pos: splitBar * 4 * spb1 * sampleRate, beat: splitBar * 4 },
            { pos: lengthSamples, beat: t.bars * 4 },
          ],
        })
      : buildBeatData(sampleRate, lengthSamples, t.bpm);
    let quickCuesBlob: Uint8Array;
    if (t.hasPreCues) {
      const preCues = [
        { label: 'TRACK START', pos: 0, colour: new Uint8Array(GROUP_COLOURS.green) },
        { label: 'DJ FRIENDLY INTRO', pos: Math.round(8 * barSamples), colour: new Uint8Array(GROUP_COLOURS.green) },
        { label: 'BUILD-UP START', pos: Math.round(16 * barSamples), colour: new Uint8Array(GROUP_COLOURS.yellow) },
        { label: 'DROP 1', pos: Math.round(32 * barSamples), colour: new Uint8Array(GROUP_COLOURS.red) },
        { label: 'BREAKDOWN START', pos: Math.round(56 * barSamples), colour: new Uint8Array(GROUP_COLOURS.orange) },
        { label: 'REBUILD SECTION', pos: Math.round(72 * barSamples), colour: new Uint8Array(GROUP_COLOURS.orange) },
        { label: 'LAST DROP', pos: Math.round(80 * barSamples), colour: new Uint8Array(GROUP_COLOURS.purple) },
        { label: 'MIX-OUT START', pos: Math.round((t.bars - 16) * barSamples), colour: new Uint8Array(GROUP_COLOURS.purple) },
      ];
      quickCuesBlob = encodeQuickCues(preCues, 0, 0);
    } else if (t.hasHandCues) {
      const handCues = [
        { label: 'Cue 1', pos: 0, colour: new Uint8Array([0xff, 0xea, 0xc5, 0x32]) },
        { label: 'Cue 2', pos: Math.round(0.05 * lengthSamples), colour: new Uint8Array([0xff, 0xea, 0x8f, 0x32]) },
        { label: 'Cue 3', pos: Math.round(0.11 * lengthSamples), colour: new Uint8Array([0xff, 0xb8, 0x55, 0xbf]) },
        { label: 'Cue 4', pos: Math.round(0.16 * lengthSamples), colour: new Uint8Array([0xff, 0xba, 0x2a, 0x41]) },
        { label: 'Cue 5', pos: Math.round(0.22 * lengthSamples), colour: new Uint8Array([0xff, 0x86, 0xc6, 0x4b]) },
        { label: 'Cue 6', pos: Math.round(0.29 * lengthSamples), colour: new Uint8Array([0xff, 0x20, 0xc6, 0x7c]) },
        { label: 'Cue 7', pos: Math.round(0.33 * lengthSamples), colour: new Uint8Array([0xff, 0x00, 0xa8, 0xb1]) },
        { label: 'Cue 8', pos: Math.round(0.39 * lengthSamples), colour: new Uint8Array([0xff, 0x15, 0x8e, 0xe2]) },
      ];
      quickCuesBlob = encodeQuickCues(handCues, 0, 0);
    } else {
      quickCuesBlob = encodeQuickCues(emptyCues(), -1.0, 0);
    }

    db.run(
      `INSERT INTO PerformanceData (trackId, trackData, beatData, quickCues, loops)
       VALUES (?, ?, ?, ?, ?)`,
      [
        t.id,
        buildTrackData(sampleRate, lengthSamples),
        beatDataBlob,
        quickCuesBlob,
        new Uint8Array(0),
      ]
    );

    // Synthesize real playable audio + analyzable buffer for this track
    const synthBuf = synthesizeDemoAudio(t, 22050);
    const wavBlob = audioBufferToWavBlob(synthBuf);
    const wavUrl = URL.createObjectURL(wavBlob);
    demoBuffers.set(t.id, { buffer: synthBuf, wavUrl, blob: wavBlob });
  }

  // Nested Engine DJ playlist tree:
  // 1: Club Sets (folder) -> nextListId: 4
  //   2: Peak Hour Tech House (parent: 1) -> nextListId: 3
  //   3: Progressive Melodic (parent: 1) -> nextListId: 0
  // 4: Warmup & Deep -> nextListId: 5
  // 5: Weekend Festival Crate (with 1 intentional duplicate track for testing!) -> nextListId: 0
  db.run(`INSERT INTO Playlist (id, title, parentListId, nextListId) VALUES
    (1, 'Club Sets', NULL, 4),
    (2, 'Peak Hour Tech House', 1, 3),
    (3, 'Progressive Melodic', 1, 0),
    (4, 'Warmup & Deep', NULL, 5),
    (5, 'Weekend Festival Crate', NULL, 0)
  `);

  // PlaylistEntity chains
  const entities: [number, number, number, number][] = [
    // Club Sets (folder direct items)
    [1, 1, 1, 2],
    [2, 1, 2, 0],
    // Peak Hour Tech House
    [3, 2, 1, 4],
    [4, 2, 2, 5],
    [5, 2, 3, 6],
    [6, 2, 7, 7],
    [7, 2, 8, 0],
    // Progressive Melodic
    [8, 3, 4, 9],
    [9, 3, 5, 10],
    [10, 3, 6, 0],
    // Warmup & Deep
    [11, 4, 9, 12],
    [12, 4, 5, 0],
    // Weekend Festival Crate (track 1 & 3 duplicated!)
    [13, 5, 1, 14],
    [14, 5, 3, 15],
    [15, 5, 7, 16],
    [16, 5, 1, 17],
    [17, 5, 8, 18],
    [18, 5, 3, 0],
    // Elastic Horizon track in Club Sets & Progressive Melodic
    [19, 1, 11, 0],
    [20, 3, 11, 0],
  ];
  for (const [id, listId, trackId, nextId] of entities) {
    db.run(
      `INSERT INTO PlaylistEntity (id, listId, trackId, nextEntityId) VALUES (?, ?, ?, ?)`,
      [id, listId, trackId, nextId]
    );
  }

  const lib = new EngineLibrary(
    db,
    'Engine Library/Database2/m.db (Demo Library)'
  );
  return { lib, demoBuffers };
}
