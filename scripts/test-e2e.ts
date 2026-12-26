/**
 * End-to-end verification suite for Engine DJ m.db read/write, Memory Cues,
 * Main Load Cue, Rekordbox XML round-trip, Dexicon JSON/recipes, and Cue Normalizer.
 *
 * Run with: npx tsx scripts/test-e2e.ts
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import initSqlJs from 'sql.js';

// Lightweight in-memory localStorage + minimal DOMParser polyfill for Node E2E tests
const storageBacking = new Map<string, string>();
(globalThis as unknown as Record<string, unknown>).localStorage = {
  getItem: (k: string) => (storageBacking.has(k) ? storageBacking.get(k)! : null),
  setItem: (k: string, v: string) => {
    storageBacking.set(k, String(v));
  },
  removeItem: (k: string) => {
    storageBacking.delete(k);
  },
  clear: () => {
    storageBacking.clear();
  },
  get length() {
    return storageBacking.size;
  },
  key: (i: number) => Array.from(storageBacking.keys())[i] ?? null,
};

interface MiniXmlEl {
  tagName: string;
  attrs: Record<string, string>;
  children: MiniXmlEl[];
  getAttribute(name: string): string | null;
  querySelector(sel: string): MiniXmlEl | null;
  querySelectorAll(sel: string): MiniXmlEl[];
}

function unescapeXmlAttr(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function makeXmlEl(tagName: string, attrs: Record<string, string>): MiniXmlEl {
  const el: MiniXmlEl = {
    tagName,
    attrs,
    children: [],
    getAttribute(name: string) {
      return name in this.attrs ? this.attrs[name] : null;
    },
    querySelector(sel: string) {
      return this.querySelectorAll(sel)[0] ?? null;
    },
    querySelectorAll(sel: string) {
      const parts = sel.split('>').map((p) => p.trim().toUpperCase());
      const out: MiniXmlEl[] = [];
      const walk = (node: MiniXmlEl) => {
        for (const ch of node.children) {
          if (parts.length === 1) {
            if (ch.tagName.toUpperCase() === parts[0]) out.push(ch);
            walk(ch);
          } else if (parts.length === 2) {
            if (ch.tagName.toUpperCase() === parts[0]) {
              for (const grand of ch.children) {
                if (grand.tagName.toUpperCase() === parts[1]) out.push(grand);
              }
            }
            walk(ch);
          }
        }
      };
      walk(this);
      return out;
    },
  };
  return el;
}

(globalThis as unknown as Record<string, unknown>).DOMParser = class MiniDomParser {
  parseFromString(xml: string): MiniXmlEl {
    const root = makeXmlEl('#document', {});
    const stack: MiniXmlEl[] = [root];
    const tagRe = /<(\/)?([A-Za-z0-9_:-]+)([^>]*?)(\/)?>/g;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(xml)) !== null) {
      const isClose = Boolean(m[1]);
      const tag = m[2];
      const attrStr = m[3] || '';
      const isSelfClose = Boolean(m[4]);
      if (isClose) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const attrs: Record<string, string> = {};
      const attrRe = /([A-Za-z0-9_:-]+)="([^"]*)"/g;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrStr)) !== null) {
        attrs[am[1]] = unescapeXmlAttr(am[2]);
      }
      const el = makeXmlEl(tag, attrs);
      stack[stack.length - 1].children.push(el);
      if (!isSelfClose) stack.push(el);
    }
    return root;
  }
};

import {
  EngineLibrary,
  QuickCueSlot,
  buildBeatData,
  buildTrackData,
  decodeBeatData,
  decodeLoops,
  decodeQuickCues,
  encodeLoops,
  encodeQuickCues,
  isLegacyBigEndianLoopsBlob,
} from '../src/core/engineLib';
import {
  MAX_MEMORY_CUES,
  MemoryCueItem,
  computeNextCueCountdown,
  getTrackMemoryCues,
  makeMemoryCueId,
  mergeHotCuesIntoMemoryCues,
  mirrorTracksHotCuesToMemoryCues,
  promoteMemoryCuesToHotSlots,
  setTrackMemoryCues,
  syncMemoryCuesToEngineDb,
} from '../src/core/memoryCuesStore';
import {
  exportDexiconJson,
  exportRekordboxXml,
  importDexiconJsonIntoLibrary,
  importRekordboxXmlIntoLibrary,
  previewDexiconRecipe,
  previewRekordboxXmlImport,
} from '../src/core/lexiconEngine';
import {
  CueNormalizeOptions,
  applyCueNormalization,
  previewCueNormalization,
} from '../src/core/cueNormalizer';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(err);
    failed += 1;
  }
}

async function createTestLibrary(): Promise<EngineLibrary> {
  const SQL = await initSqlJs({
    locateFile: (file) => path.resolve('node_modules/sql.js/dist', file),
  });
  const db = new SQL.Database();
  db.run(`
    CREATE TABLE Information (id INTEGER PRIMARY KEY, uuid TEXT, schemaVersionMajor INTEGER, schemaVersionMinor INTEGER, schemaVersionPatch INTEGER);
    INSERT INTO Information VALUES (1, '11111111-2222-3333-4444-555555555555', 2, 20, 3);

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
      title TEXT,
      artist TEXT,
      album TEXT,
      genre TEXT,
      comment TEXT,
      label TEXT,
      composer TEXT,
      remixer TEXT,
      key INTEGER,
      rating INTEGER,
      fileBytes INTEGER,
      dateAdded INTEGER,
      isBeatGridLocked INTEGER,
      isAnalyzed INTEGER,
      lastEditTime INTEGER
    );

    CREATE TABLE PerformanceData (
      trackId INTEGER PRIMARY KEY,
      trackData BLOB,
      beatData BLOB,
      quickCues BLOB,
      overviewWaveFormData BLOB,
      loops BLOB,
      activeOnLoadLoops INTEGER
    );

    CREATE TABLE Playlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT,
      parentListId INTEGER,
      isPersisted INTEGER,
      nextListId INTEGER,
      lastEditTime DATETIME,
      isExplicitlyExported INTEGER
    );

    CREATE TABLE PlaylistEntity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      listId INTEGER,
      trackId INTEGER,
      databaseUuid TEXT,
      nextEntityId INTEGER,
      membershipReference INTEGER
    );
  `);

  const sr = 44100;
  const lenSec = 240;
  const lenSamples = sr * lenSec;
  const bpm = 128;

  // Track 1: full PerformanceData with 3 hot cues + 1 active outro loop
  db.run(
    `INSERT INTO Track (id, length, bpm, year, path, filename, bitrate, bpmAnalyzed, title, artist, genre, comment, key, rating, isBeatGridLocked, isAnalyzed)
     VALUES (1, ?, ?, 2024, 'Music/Alpha_Track.mp3', 'Alpha_Track.mp3', 320, ?, 'Alpha Track', 'DJ Nova', 'Tech House', 'Warmup', 14, 100, 0, 1)`,
    [lenSec, bpm, bpm]
  );
  const t1Cues: QuickCueSlot[] = [
    { label: 'Cue 1', pos: 0, colour: new Uint8Array([0xff, 0xea, 0xc5, 0x32]) },
    { label: 'Drop 1', pos: 30 * sr, colour: new Uint8Array([0xff, 0xba, 0x2a, 0x41]) },
    { label: 'Scratch Test', pos: 60 * sr, colour: new Uint8Array([0xff, 0x20, 0xc6, 0x7c]) },
  ];
  const t1Loop = encodeLoops([
    {
      label: 'Outro Safety (8b)',
      startPos: 210 * sr,
      endPos: 225 * sr,
      isStartSet: true,
      isEndSet: true,
      isActiveOnLoad: true,
      colour: new Uint8Array([0xff, 0xdc, 0x26, 0x26]),
    },
  ]);
  db.run(
    `INSERT INTO PerformanceData (trackId, trackData, beatData, quickCues, loops, activeOnLoadLoops) VALUES (1, ?, ?, ?, ?, ?)`,
    [
      buildTrackData(sr, lenSamples),
      buildBeatData(sr, lenSamples, bpm),
      encodeQuickCues(t1Cues, 0, 0),
      t1Loop.blob,
      t1Loop.activeOnLoadMask,
    ]
  );

  // Track 2: UNANALYZED track with NO PerformanceData row (tests upsert fix!)
  db.run(
    `INSERT INTO Track (id, length, bpm, year, path, filename, bitrate, bpmAnalyzed, title, artist, genre, comment, key, rating, isBeatGridLocked, isAnalyzed)
     VALUES (2, ?, ?, 2025, 'Music/Beta_Unanalyzed.mp3', 'Beta_Unanalyzed.mp3', 320, ?, 'Beta Track', 'Studio Pulse', 'House', '', 8, 80, 0, 0)`,
    [lenSec, 124, 124]
  );

  // Track 3: Analyzed track with empty cues (for Memory-Cue-only XML / DB sync)
  db.run(
    `INSERT INTO Track (id, length, bpm, year, path, filename, bitrate, bpmAnalyzed, title, artist, genre, comment, key, rating, isBeatGridLocked, isAnalyzed)
     VALUES (3, ?, ?, 2025, 'Music/Gamma_MemOnly.mp3', 'Gamma_MemOnly.mp3', 320, ?, 'Gamma Track', 'Sub Logic', 'DnB', '', 2, 60, 0, 1)`,
    [lenSec, 174, 174]
  );
  db.run(
    `INSERT INTO PerformanceData (trackId, trackData, beatData, quickCues, loops, activeOnLoadLoops) VALUES (3, ?, ?, ?, ?, 0)`,
    [
      buildTrackData(sr, lenSamples),
      buildBeatData(sr, lenSamples, 174),
      encodeQuickCues([], -1, 0),
      new Uint8Array(0),
    ]
  );

  // Playlist 1 containing tracks 1, 2, 3
  db.run(
    `INSERT INTO Playlist (id, title, parentListId, isPersisted, nextListId, isExplicitlyExported) VALUES (1, 'Club Test Set', 0, 1, 0, 1)`
  );
  db.run(
    `INSERT INTO PlaylistEntity (id, listId, trackId, databaseUuid, nextEntityId, membershipReference) VALUES
     (1, 1, 1, '11111111-2222-3333-4444-555555555555', 2, 0),
     (2, 1, 2, '11111111-2222-3333-4444-555555555555', 3, 0),
     (3, 1, 3, '11111111-2222-3333-4444-555555555555', 0, 0)`
  );

  return new EngineLibrary(db, '/test/Engine Library/Database2/m.db');
}

async function main() {
  console.log('\nRunning Rollin Cue Generator End-to-End Verification Suite...\n');

  const lib = await createTestLibrary();
  storageBacking.clear();

  test('1. writeQuickCues & writeLoops upsert missing PerformanceData rows', () => {
    assert.equal(lib.performanceData(2), null, 'Track 2 should initially lack PerformanceData');
    const sr = 44100;
    const blob = encodeQuickCues(
      [{ label: 'Intro', pos: 4 * sr, colour: new Uint8Array([0xff, 0x08, 0x91, 0xb2]) }],
      4 * sr,
      1
    );
    const written = lib.writeQuickCues(new Map([[2, blob]]));
    assert.equal(written, 1);

    const pdAfter = lib.performanceData(2);
    assert.ok(pdAfter && pdAfter.quickCues, 'Track 2 PerformanceData row should be created');
    const decoded = decodeQuickCues(pdAfter!.quickCues);
    assert.equal(decoded.cues[0].label, 'Intro');
    assert.equal(Math.round(decoded.cues[0].pos), 4 * sr);
    assert.equal(Math.round(decoded.main), 4 * sr);

    const loopEnc = encodeLoops([
      {
        label: 'Loop 1',
        startPos: 16 * sr,
        endPos: 32 * sr,
        isStartSet: true,
        isEndSet: true,
        isActiveOnLoad: true,
        colour: new Uint8Array([0xff, 0x10, 0xb9, 0x81]),
      },
    ]);
    const loopsWritten = lib.writeLoops(
      new Map([[2, { loops: loopEnc.blob, activeOnLoadMask: loopEnc.activeOnLoadMask }]])
    );
    assert.equal(loopsWritten, 1);
    const pdLoop = lib.performanceData(2)!;
    const decLoops = decodeLoops(pdLoop.loops, pdLoop.activeOnLoadLoops);
    assert.equal(decLoops[0].label, 'Loop 1');
    assert.equal(decLoops[0].isActiveOnLoad, true);
  });

  test('2. Memory Cues store CRUD, Hot -> Memory merge, and Memory -> Hot promotion', () => {
    const sr = 44100;
    const pd1 = lib.performanceData(1)!;
    const qc1 = decodeQuickCues(pd1.quickCues);
    const merged = mergeHotCuesIntoMemoryCues(qc1.cues, sr, []);
    assert.equal(merged.added, 3);
    assert.equal(merged.next.length, 3);

    setTrackMemoryCues(lib.dbPath, 1, merged.next);
    const loaded = getTrackMemoryCues(lib.dbPath, 1);
    assert.equal(loaded.length, 3);
    assert.equal(loaded[1].label, 'Drop 1');

    // Enforce MAX_MEMORY_CUES cap
    const many: MemoryCueItem[] = Array.from({ length: 14 }, (_, i) => ({
      id: makeMemoryCueId(),
      label: `M${i + 1}`,
      posSec: i * 10,
      colour: '#ef4444',
    }));
    setTrackMemoryCues(lib.dbPath, 3, many);
    assert.equal(getTrackMemoryCues(lib.dbPath, 3).length, MAX_MEMORY_CUES);

    // Promote Memory Cues into empty Hot Cue slots on Track 3
    const pd3 = lib.performanceData(3)!;
    const qc3 = decodeQuickCues(pd3.quickCues);
    const prom = promoteMemoryCuesToHotSlots(getTrackMemoryCues(lib.dbPath, 3), qc3.cues, sr);
    assert.equal(prom.promoted, 8, 'Should fill all 8 Engine DJ Hot Cue pads');
  });

  test('3. Live CDJ Bar Countdown uses Fluid Beatgrid accurately', () => {
    const pd1 = lib.performanceData(1)!;
    const beat = decodeBeatData(pd1.beatData);
    const mems: MemoryCueItem[] = [
      { id: 'm1', label: 'Drop 1', posSec: 15, colour: '#ef4444' },
    ];
    // At 128 BPM: 1 bar = 1.875s -> 15s - 7.5s = 7.5s = 4.0 bars = 16 beats
    const cd = computeNextCueCountdown(7.5, mems, [], beat, 128);
    assert.ok(cd, 'Countdown should be returned');
    assert.equal(cd!.source, 'memory');
    assert.equal(cd!.label, 'Drop 1');
    assert.ok(Math.abs(cd!.remainingBars - 4.0) < 0.05, `Expected ~4.0 bars, got ${cd!.remainingBars}`);
  });

  test('4. syncMemoryCuesToEngineDb writes Memory Cues & Active Loops directly to Engine DJ m.db', () => {
    const tracks = lib.tracks();
    const track3 = tracks.find((t) => t.id === 3)!;
    // Give Track 3 two Memory Cues + 1 Active Memory Loop
    setTrackMemoryCues(lib.dbPath, 3, [
      { id: 't3_1', label: 'Intro Cue', posSec: 8, colour: '#ef4444' },
      { id: 't3_2', label: 'Drop', posSec: 32, colour: '#f97316' },
      {
        id: 't3_loop',
        label: 'Outro Active',
        posSec: 180,
        endSec: 196,
        isActiveLoop: true,
        colour: '#dc2626',
      },
    ]);

    const resFill = syncMemoryCuesToEngineDb(lib, [track3], 'fill_empty');
    assert.equal(resFill.tracksUpdated, 1);
    assert.equal(resFill.padsWritten, 3);
    assert.equal(resFill.mainCuesSet, 1);
    assert.equal(resFill.loopsWritten, 1);

    const pd3 = lib.performanceData(3)!;
    const qc3 = decodeQuickCues(pd3.quickCues);
    assert.equal(qc3.cues[0].label, 'Intro Cue');
    assert.equal(qc3.cues[1].label, 'Drop');
    assert.ok(Math.abs(qc3.main / 44100 - 8) < 0.01, 'Main Load Cue should be 8s');
    const loops3 = decodeLoops(pd3.loops, pd3.activeOnLoadLoops);
    assert.equal(loops3[0].label, 'Outro Active');
    assert.equal(loops3[0].isActiveOnLoad, true);

    // Test replace_all mode
    setTrackMemoryCues(lib.dbPath, 3, [
      { id: 't3_r1', label: 'New Start', posSec: 12, colour: '#0891b2' },
    ]);
    const resRep = syncMemoryCuesToEngineDb(lib, [track3], 'replace_all');
    assert.equal(resRep.tracksUpdated, 1);
    assert.equal(resRep.padsWritten, 1);
    const qc3After = decodeQuickCues(lib.performanceData(3)!.quickCues);
    assert.equal(qc3After.cues[0].label, 'New Start');
    assert.equal(qc3After.cues[1].pos, -1, 'Old pad 2 should be cleared on replace_all');
    assert.ok(Math.abs(qc3After.main / 44100 - 12) < 0.01);

    // Test main_cue_only mode
    setTrackMemoryCues(lib.dbPath, 3, [
      { id: 't3_m1', label: 'Load Point', posSec: 20, colour: '#f59e0b' },
    ]);
    const resMain = syncMemoryCuesToEngineDb(lib, [track3], 'main_cue_only');
    assert.equal(resMain.mainCuesSet, 1);
    assert.equal(resMain.padsWritten, 0);
    const qc3Main = decodeQuickCues(lib.performanceData(3)!.quickCues);
    assert.equal(qc3Main.cues[0].label, 'New Start', 'Hot Cue pad 1 must remain untouched');
    assert.ok(Math.abs(qc3Main.main / 44100 - 20) < 0.01);
  });

  test('5. Rekordbox XML Export -> Preview -> Import preserves Memory Cues & Active Loops without duplication', () => {
    const tracks = lib.tracks();
    const playlists = lib.playlists();

    // Ensure Track 1 has Memory Cues + 1 Active-on-Load loop
    const mirror = mirrorTracksHotCuesToMemoryCues(lib, tracks);
    assert.ok(mirror.tracksUpdated >= 1);

    const xml = exportRekordboxXml(lib, tracks, playlists, {
      mirrorHotCuesToMemoryCues: true,
      exportActiveLoopsAsMemory: true,
    });
    assert.ok(xml.includes('Num="-1"'), 'XML must contain Rekordbox Memory Cues (Num="-1")');
    assert.ok(
      xml.includes('Type="4"') && xml.includes('Num="-1"'),
      'XML must contain Active Memory Loop (Type="4" Num="-1")'
    );

    const preview = previewRekordboxXmlImport(lib, xml);
    assert.equal(preview.matchedTracks, 3);
    assert.ok(preview.memoryCueTracks >= 2, 'Preview should count Memory Cue tracks');
    assert.ok(preview.memoryCuesTotal >= 4, 'Preview should count total Memory Cues');

    // Clear Track 1 Memory Cues & loops then re-import from XML
    setTrackMemoryCues(lib.dbPath, 1, []);
    const res = importRekordboxXmlIntoLibrary(lib, xml, { fillHotCuesFromMemoryCues: true });
    assert.equal(res.matchedTracks, 3);
    assert.ok(res.updatedMemoryCueTracks >= 2);

    // Verify Track 1 active loop was NOT duplicated across slots 0 & 1 and kept isActiveOnLoad!
    const pd1After = lib.performanceData(1)!;
    const loops1 = decodeLoops(pd1After.loops, pd1After.activeOnLoadLoops);
    const activeSlots = loops1.filter((l) => l.isStartSet && l.isEndSet);
    assert.equal(activeSlots.length, 1, `Expected 1 deduplicated loop slot, got ${activeSlots.length}`);
    assert.equal(activeSlots[0].isActiveOnLoad, true, 'Active Memory Loop flag must round-trip');

    const mems1After = getTrackMemoryCues(lib.dbPath, 1);
    assert.ok(mems1After.length >= 3, 'Memory cues must round-trip from XML');
  });

  test('6. Dexicon JSON v2 round-trip preserves Memory Cues', () => {
    const tracks = lib.tracks();
    const playlists = lib.playlists();
    const json = exportDexiconJson(lib, tracks, playlists);
    const parsed = JSON.parse(json);
    assert.equal(parsed.version, 2);
    assert.ok(Array.isArray(parsed.tracks[0].memoryCues) && parsed.tracks[0].memoryCues.length > 0);

    setTrackMemoryCues(lib.dbPath, 1, []);
    assert.equal(getTrackMemoryCues(lib.dbPath, 1).length, 0);

    const imp = importDexiconJsonIntoLibrary(lib, json);
    assert.ok(imp.updatedMemoryCues >= 1);
    assert.ok(getTrackMemoryCues(lib.dbPath, 1).length > 0);
  });

  test('7. Mixed In Key-style stamp_key_bpm_comment recipe is idempotent', () => {
    const tracks = lib.tracks();
    const t1 = tracks.find((t) => t.id === 1)!;
    const r1 = previewDexiconRecipe([t1], 'stamp_key_bpm_comment');
    assert.equal(r1.length, 1);
    const comment1 = r1[0].patch.comment || '';
    assert.ok(comment1.includes('[8A · 128 BPM]'), `Expected [8A · 128 BPM], got "${comment1}"`);
    assert.ok(comment1.includes('Warmup'), 'Must preserve existing user comment');

    // Run a second time on already-stamped track -> should produce 0 changes!
    const r2 = previewDexiconRecipe([{ ...t1, comment: comment1 }], 'stamp_key_bpm_comment');
    assert.equal(r2.length, 0, 'Running stamp_key_bpm_comment twice must be idempotent');
  });

  test('8. Cue Normalizer removes cues by label, aligns Main Cue, adds Mix-In + Outro loops, and copies Hot -> Memory', () => {
    const t1 = lib.tracks().find((t) => t.id === 1)!;
    const opts: CueNormalizeOptions = {
      sortChronological: true,
      dedupeWithinBeat: true,
      standardizeGenericLabels: true,
      palette: 'keep',
      removeLabelPattern: 'scratch, test',
      mainCueMode: 'beat_one',
      copyHotToMemory: true,
      promoteMemoryToHot: false,
      addMixInLoop: true,
      mixInLoopBars: 8,
      addOutroSafetyLoop: true,
      outroLoopBars: 8,
      outroLoopActiveOnLoad: true,
    };

    const prev = previewCueNormalization(lib, [t1], opts);
    assert.equal(prev.removedByLabelCount, 1, 'Should detect "Scratch Test" cue for removal');
    assert.equal(prev.mixInLoopsAdded, 1, 'Should plan 1 Mix-In intro loop');

    const applied = applyCueNormalization(lib, [t1], opts);
    assert.equal(applied.removedByLabelCount, 1);
    assert.equal(applied.mixInLoopsAdded, 1);

    const qc1 = decodeQuickCues(lib.performanceData(1)!.quickCues);
    const remainingLabels = qc1.cues.filter((c) => c.pos >= 0).map((c) => c.label);
    assert.ok(
      !remainingLabels.some((l) => /scratch/i.test(l)),
      'Scratch Test cue must be removed from Engine DJ m.db'
    );

    const loops1 = decodeLoops(
      lib.performanceData(1)!.loops,
      lib.performanceData(1)!.activeOnLoadLoops
    );
    assert.ok(
      loops1.some((l) => l.isStartSet && /mix-in/i.test(l.label)),
      'Mix-In intro loop must be written to Engine DJ m.db'
    );
  });

  test('9. encodeLoops writes true Engine DJ little-endian layout & detects legacy big-endian blobs', () => {
    const sr = 44100;
    const { blob, activeOnLoadMask } = encodeLoops([
      {
        label: 'Mix',
        startPos: 10 * sr,
        endPos: 20 * sr,
        isStartSet: true,
        isEndSet: true,
        isActiveOnLoad: true,
        colour: new Uint8Array([0xff, 0x10, 0x20, 0x30]),
      },
    ]);
    assert.equal(activeOnLoadMask, 1);
    const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    // 8-byte uint64 LE count = 8 -> [08 00 00 00 00 00 00 00]
    assert.equal(dv.getUint32(0, true), 8, 'Loop count low uint32 LE must be 8');
    assert.equal(dv.getUint32(4, true), 0, 'Loop count high uint32 LE must be 0');
    assert.equal(isLegacyBigEndianLoopsBlob(blob), false, 'New LE blob must not be flagged as legacy BE');
    // Slot 0: [1B len=3]['Mix'][f64 LE start][f64 LE end][1B startSet=1][1B endSet=1][4B ARGB]
    assert.equal(blob[8], 3);
    assert.equal(dv.getFloat64(12, true), 10 * sr);
    assert.equal(dv.getFloat64(20, true), 20 * sr);
    assert.equal(blob[28], 1);
    assert.equal(blob[29], 1);
    assert.deepEqual(Array.from(blob.slice(30, 34)), [0xff, 0x10, 0x20, 0x30]);

    // Build a legacy big-endian flag-first blob (the pre-fix bug) and verify detection + decode
    const legacy = new Uint8Array(8 + 8 * 23);
    const ldv = new DataView(legacy.buffer);
    ldv.setUint32(0, 0, false);
    ldv.setUint32(4, 8, false); // big-endian 8!
    let p = 8;
    // Slot 0: len=0, startSet=1, endSet=1, startPos BE, endPos BE, ARGB
    legacy[p++] = 0;
    legacy[p++] = 1;
    legacy[p++] = 1;
    ldv.setFloat64(p, 5 * sr, false);
    p += 8;
    ldv.setFloat64(p, 15 * sr, false);
    p += 8;
    legacy.set([0xff, 0xaa, 0xbb, 0xcc], p);
    p += 4;
    for (let i = 1; i < 8; i++) {
      legacy[p++] = 0;
      legacy[p++] = 0;
      legacy[p++] = 0;
      ldv.setFloat64(p, -1, false);
      p += 8;
      ldv.setFloat64(p, -1, false);
      p += 8;
      legacy.set([0xff, 0, 0, 0], p);
      p += 4;
    }
    assert.equal(isLegacyBigEndianLoopsBlob(legacy), true, 'Legacy BE blob must be detected');
    const decLegacy = decodeLoops(legacy, 0);
    assert.equal(decLegacy[0].isStartSet, true);
    assert.equal(Math.round(decLegacy[0].startPos), 5 * sr);
    assert.equal(Math.round(decLegacy[0].endPos), 15 * sr);
  });

  // Strict Engine DJ schema with real UNIQUE constraints & triggers
  const SQL = await initSqlJs({
    locateFile: (file) => path.resolve('node_modules/sql.js/dist', file),
  });

  test('10. Two-phase relinking survives Engine DJ UNIQUE(listId, nextEntityId) & triggers', () => {
    const sdb = new SQL.Database();
    sdb.run(`
      CREATE TABLE Information (id INTEGER PRIMARY KEY, uuid TEXT, schemaVersionMajor INTEGER, schemaVersionMinor INTEGER, schemaVersionPatch INTEGER);
      INSERT INTO Information VALUES (1, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 2, 20, 3);
      CREATE TABLE Track (id INTEGER PRIMARY KEY AUTOINCREMENT, length INTEGER, bpm INTEGER, path TEXT, filename TEXT, title TEXT, artist TEXT, lastEditTime INTEGER);
      CREATE TABLE PerformanceData (trackId INTEGER PRIMARY KEY, trackData BLOB, beatData BLOB, quickCues BLOB, overviewWaveFormData BLOB, loops BLOB, activeOnLoadLoops INTEGER);
      CREATE TABLE Playlist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT,
        parentListId INTEGER,
        isPersisted INTEGER,
        nextListId INTEGER,
        lastEditTime DATETIME,
        isExplicitlyExported INTEGER,
        UNIQUE(parentListId, nextListId)
      );
      CREATE TABLE PlaylistEntity (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        listId INTEGER,
        trackId INTEGER,
        databaseUuid TEXT,
        nextEntityId INTEGER,
        membershipReference INTEGER,
        UNIQUE(listId, nextEntityId)
      );
      CREATE TRIGGER trigger_after_delete_PlaylistEntity AFTER DELETE ON PlaylistEntity
      BEGIN
        UPDATE PlaylistEntity SET nextEntityId = OLD.nextEntityId WHERE listId = OLD.listId AND nextEntityId = OLD.id;
      END;
      INSERT INTO Track (id, length, bpm, path, filename, title, artist) VALUES
        (1, 200, 128, 'a.mp3', 'a.mp3', 'A', 'Art'),
        (2, 200, 128, 'b.mp3', 'b.mp3', 'B', 'Art'),
        (3, 200, 128, 'c.mp3', 'c.mp3', 'C', 'Art'),
        (4, 200, 128, 'd.mp3', 'd.mp3', 'D', 'Art');
      INSERT INTO Playlist (id, title, parentListId, isPersisted, nextListId, isExplicitlyExported) VALUES
        (1, 'Set 1', 0, 1, 2, 1),
        (2, 'Set 2', 0, 1, 3, 1),
        (3, 'Folder', 0, 1, 0, 1);
      INSERT INTO PlaylistEntity (id, listId, trackId, databaseUuid, nextEntityId, membershipReference) VALUES
        (10, 1, 1, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 11, 0),
        (11, 1, 2, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 12, 0),
        (12, 1, 3, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 13, 0),
        (13, 1, 4, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 0, 0);
    `);

    const slib = new EngineLibrary(sdb, '/strict/m.db');
    assert.deepEqual(slib.playlistTracks(1), [1, 2, 3, 4]);

    // Reorder [1,2,3,4] -> [4,2,1,3] under UNIQUE(listId, nextEntityId)
    slib.reorderPlaylistTracks(1, [4, 2, 1, 3]);
    assert.deepEqual(slib.playlistTracks(1), [4, 2, 1, 3]);
    assert.equal(slib.diagnoseDatabase().ok, true, 'Reorder must leave valid linked list');

    // Remove track 2 from playlist under UNIQUE + AFTER DELETE trigger
    slib.removeTracksFromPlaylist(1, [2]);
    assert.deepEqual(slib.playlistTracks(1), [4, 1, 3]);
    assert.equal(slib.diagnoseDatabase().ok, true, 'removeTracksFromPlaylist must leave valid linked list');

    // Delete track 1 from library completely under UNIQUE + trigger
    slib.deleteTracks([1]);
    assert.deepEqual(slib.playlistTracks(1), [4, 3]);
    assert.equal(slib.diagnoseDatabase().ok, true, 'deleteTracks must leave valid linked list');

    // Move playlist 2 into folder 3, then delete playlist 1 under UNIQUE(parentListId, nextListId)
    slib.movePlaylist(2, 3);
    assert.equal(slib.diagnoseDatabase().ok, true, 'movePlaylist must leave valid folder chains');
    slib.deletePlaylists([1]);
    assert.equal(slib.diagnoseDatabase().ok, true, 'deletePlaylists must leave valid folder chains');
    assert.equal(slib.validateBeforeExport().ok, true);
  });

  test('11. diagnoseDatabase & repairDatabase heal broken chains, orphans, 0-byte blobs, and legacy BE loops', () => {
    const bdb = new SQL.Database();
    bdb.run(`
      CREATE TABLE Information (id INTEGER PRIMARY KEY, uuid TEXT, schemaVersionMajor INTEGER, schemaVersionMinor INTEGER, schemaVersionPatch INTEGER);
      INSERT INTO Information VALUES (1, '11111111-2222-3333-4444-555555555555', 2, 20, 3);
      CREATE TABLE Track (id INTEGER PRIMARY KEY AUTOINCREMENT, length INTEGER, bpm INTEGER, path TEXT, filename TEXT, title TEXT, artist TEXT, lastEditTime INTEGER);
      CREATE TABLE PerformanceData (trackId INTEGER PRIMARY KEY, trackData BLOB, beatData BLOB, quickCues BLOB, overviewWaveFormData BLOB, loops BLOB, activeOnLoadLoops INTEGER);
      CREATE TABLE Playlist (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, parentListId INTEGER, isPersisted INTEGER, nextListId INTEGER, lastEditTime DATETIME, isExplicitlyExported INTEGER);
      CREATE TABLE PlaylistEntity (id INTEGER PRIMARY KEY AUTOINCREMENT, listId INTEGER, trackId INTEGER, databaseUuid TEXT, nextEntityId INTEGER, membershipReference INTEGER);
      INSERT INTO Track (id, length, bpm, path, filename, title, artist) VALUES (1, 180, 126, 't1.mp3', 't1.mp3', 'T1', 'A1');
      INSERT INTO Playlist (id, title, parentListId, isPersisted, nextListId, isExplicitlyExported) VALUES
        (1, 'Broken Pl', 0, 1, 999, 1);
      INSERT INTO PlaylistEntity (id, listId, trackId, databaseUuid, nextEntityId, membershipReference) VALUES
        (1, 1, 1, '11111111-2222-3333-4444-555555555555', 777, 0),
        (2, 1, 999, '11111111-2222-3333-4444-555555555555', 0, 0);
    `);

    // Legacy big-endian loops blob + 0-byte beatData on track 1 + orphan PerformanceData for track 999
    const legacy = new Uint8Array(8 + 8 * 23);
    const ldv = new DataView(legacy.buffer);
    ldv.setUint32(4, 8, false);
    let p = 8;
    legacy[p++] = 0;
    legacy[p++] = 1;
    legacy[p++] = 1;
    ldv.setFloat64(p, 44100 * 12, false);
    p += 8;
    ldv.setFloat64(p, 44100 * 24, false);
    p += 8;
    legacy.set([0xff, 0x11, 0x22, 0x33], p);
    p += 4;
    for (let i = 1; i < 8; i++) {
      legacy[p++] = 0;
      legacy[p++] = 0;
      legacy[p++] = 0;
      ldv.setFloat64(p, -1, false);
      p += 8;
      ldv.setFloat64(p, -1, false);
      p += 8;
      legacy.set([0xff, 0, 0, 0], p);
      p += 4;
    }

    bdb.run(
      `INSERT INTO PerformanceData (trackId, trackData, beatData, quickCues, loops, activeOnLoadLoops) VALUES (1, ?, ?, ?, ?, 1)`,
      [buildTrackData(44100, 180 * 44100), new Uint8Array(0), encodeQuickCues([], -1, 0), legacy]
    );
    bdb.run(
      `INSERT INTO PerformanceData (trackId, trackData, beatData, quickCues, loops, activeOnLoadLoops) VALUES (999, ?, NULL, NULL, NULL, 0)`,
      [buildTrackData(44100, 180 * 44100)]
    );

    const blib = new EngineLibrary(bdb, '/broken/m.db');
    const before = blib.diagnoseDatabase();
    assert.equal(before.ok, false, 'Broken DB must fail health check');
    assert.equal(before.orphanedEntities, 1);
    assert.equal(before.orphanedPerformanceRows, 1);
    assert.equal(before.brokenEntityChains, 1);
    assert.equal(before.brokenPlaylistChains, 1);
    assert.equal(before.zeroByteBlobs, 1);
    assert.equal(before.legacyBigEndianLoops, 1);

    const rep = blib.repairDatabase();
    assert.equal(rep.repaired, true, 'repairDatabase should report repaired=true');
    assert.ok(rep.summary.length >= 4, `Expected >=4 repair actions, got: ${rep.summary.join('; ')}`);
    assert.equal(rep.after.ok, true, `Repaired DB must pass health check: ${rep.after.issues.join('; ')}`);

    // Verify repaired track 1 loop is now true LE and preserved start/end positions!
    const pd1 = blib.performanceData(1)!;
    assert.equal(pd1.beatData, null, '0-byte beatData should be normalized to NULL');
    assert.equal(isLegacyBigEndianLoopsBlob(pd1.loops), false, 'Loops blob should now be true LE');
    const dec = decodeLoops(pd1.loops, pd1.activeOnLoadLoops);
    assert.equal(Math.round(dec[0].startPos), 44100 * 12);
    assert.equal(Math.round(dec[0].endPos), 44100 * 24);
    assert.equal(dec[0].isActiveOnLoad, true);

    // Verify exportBytes passes SQLite header + quick_check validation
    const outBytes = blib.exportBytes();
    assert.ok(outBytes.length >= 4096);
    assert.equal(new TextDecoder().decode(outBytes.slice(0, 15)), 'SQLite format 3');
  });

  console.log(`\nE2E Summary: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
