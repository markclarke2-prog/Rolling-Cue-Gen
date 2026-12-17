import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  Disc3,
  Download,
  FileText,
  Link2,
  Lock,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import { argbHex } from '../core/autocue';
import {
  DeckBeatModel,
  PlaybackRatePlan,
  buildDeckBeatModel,
  computePhaseAlignedTime,
  computePhaseDeltaMs,
  computePhaseLockCorrection,
  computePlaybackRatePlan,
  currentBarBeat,
} from '../core/autoBeatmatch';
import {
  endRcgDrag,
  peekRcgDrag,
  readRcgDrop,
  startRcgDrag,
} from '../core/dragDrop';
import { EngineLibrary, TrackRow } from '../core/engineLib';
import { getCuePadNumberFromKeyEvent } from '../core/keyboard';
import {
  TransitionStyle,
  evaluateTransitionAutomation,
} from '../core/mixBlueprint';
import {
  camelotRelation,
  fmtTime,
  keyName,
  trackCuePreview,
} from '../core/planRunner';
import { infoTip } from './InfoTooltip';
import { WorkspaceProgressBar } from './WorkspaceProgressBar';

interface DeckRuntime {
  track: TrackRow | null;
  playing: boolean;
  loading: boolean;
  posMs: number;
  lenMs: number;
  error: string;
}

export interface BlueprintMixStep {
  track: TrackRow;
  bpm?: number;
  mixInSec: number;
  mixOutSec: number;
  overlapSec: number;
  mixInBar?: number;
  mixOutBar?: number;
  mixInBeat?: number;
  mixOutBeat?: number;
  overlapBars?: number;
  style?: TransitionStyle;
  styleLabel?: string;
  bassSwapAtBar?: number;
  keyShiftSemitones?: -1 | 1;
  recommendedLoopBars?: 4 | 8;
  recommendedLoopStartSec?: number;
  bpmPitchPct?: number | null;
  barSec?: number;
}

export interface BlueprintMixQueue {
  id: number;
  playlistName: string;
  steps: BlueprintMixStep[];
  startIndex: number;
  autoPlay?: boolean;
}

export interface DualDeckPlaybackTick {
  trackAId: number | null;
  posAMs: number;
  trackBId: number | null;
  posBMs: number;
}

interface DualDeckPlayerProps {
  lib: EngineLibrary | null;
  deckATrack: TrackRow | null;
  deckBTrack: TrackRow | null;
  deckASeekSec?: number;
  deckBSeekSec?: number;
  deckSeekNonce?: number;
  blueprintQueue?: BlueprintMixQueue | null;
  onBlueprintStepChange?: (transitionIdx: number) => void;
  onDeckPlaybackTick?: (tick: DualDeckPlaybackTick) => void;
  selectedTrack: TrackRow | null;
  onAssignDeckA: (track: TrackRow) => void;
  onAssignDeckB: (track: TrackRow) => void;
  resolveAudioForTrack: (
    track: TrackRow
  ) => Promise<{ blob: Blob; url: string; buffer?: AudioBuffer } | null>;
  onStatus: (msg: string) => void;
  onClose: () => void;
  keyboardDisabled?: boolean;
}

const EMPTY_RUNTIME: DeckRuntime = {
  track: null,
  playing: false,
  loading: false,
  posMs: 0,
  lenMs: 0,
  error: '',
};

interface DeckEqState {
  lowDb: number;
  midDb: number;
  highDb: number;
  killLow: boolean;
  killMid: boolean;
  killHigh: boolean;
  filter: number; // -100 (LP) .. 0 (OFF) .. +100 (HP)
}

const DEFAULT_EQ: DeckEqState = {
  lowDb: 0,
  midDb: 0,
  highDb: 0,
  killLow: false,
  killMid: false,
  killHigh: false,
  filter: 0,
};

interface DeckAudioDsp {
  source: MediaElementAudioSourceNode;
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  sweep: BiquadFilterNode;
  xfade: GainNode;
}

interface DeckLoopState {
  active: boolean;
  bars: number;
  startSec: number;
  endSec: number;
}

const EMPTY_LOOP: DeckLoopState = {
  active: false,
  bars: 8,
  startSec: 0,
  endSec: 0,
};

interface MixTrackLogEntry {
  elapsedMs: number;
  deck: 'A' | 'B';
  title: string;
  artist: string;
  bpm: number;
  key: string;
}

function applyEqToDsp(dsp: DeckAudioDsp | null, eq: DeckEqState) {
  if (!dsp) return;
  dsp.low.gain.value = eq.killLow ? -42 : eq.lowDb;
  dsp.mid.gain.value = eq.killMid ? -42 : eq.midDb;
  dsp.high.gain.value = eq.killHigh ? -42 : eq.highDb;

  if (Math.abs(eq.filter) < 3) {
    dsp.sweep.type = 'allpass';
    dsp.sweep.frequency.value = 1000;
    dsp.sweep.Q.value = 0.7;
  } else if (eq.filter < 0) {
    // Low-pass sweep: -3 -> 16000 Hz, -100 -> 150 Hz (logarithmic)
    const norm = Math.min(1, Math.max(0, -eq.filter / 100));
    const freq = 16000 * Math.pow(150 / 16000, norm);
    dsp.sweep.type = 'lowpass';
    dsp.sweep.frequency.value = freq;
    dsp.sweep.Q.value = 2.8;
  } else {
    // High-pass sweep: +3 -> 45 Hz, +100 -> 7200 Hz (logarithmic)
    const norm = Math.min(1, Math.max(0, eq.filter / 100));
    const freq = 45 * Math.pow(7200 / 45, norm);
    dsp.sweep.type = 'highpass';
    dsp.sweep.frequency.value = freq;
    dsp.sweep.Q.value = 2.8;
  }
}

function applyPitchLock(el: HTMLAudioElement, enabled: boolean) {
  const anyEl = el as HTMLAudioElement & {
    mozPreservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  anyEl.preservesPitch = enabled;
  anyEl.mozPreservesPitch = enabled;
  anyEl.webkitPreservesPitch = enabled;
}

export const DualDeckPlayer: React.FC<DualDeckPlayerProps> = ({
  lib,
  deckATrack,
  deckBTrack,
  deckASeekSec,
  deckBSeekSec,
  deckSeekNonce = 0,
  blueprintQueue = null,
  onBlueprintStepChange,
  onDeckPlaybackTick,
  selectedTrack,
  onAssignDeckA,
  onAssignDeckB,
  resolveAudioForTrack,
  onStatus,
  onClose,
  keyboardDisabled = false,
}) => {
  const audioARef = useRef<HTMLAudioElement | null>(null);
  const audioBRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const dspARef = useRef<DeckAudioDsp | null>(null);
  const dspBRef = useRef<DeckAudioDsp | null>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recStartMsRef = useRef<number>(0);
  const recLoggedTracksRef = useRef<Set<string>>(new Set());

  const [crossfader, setCrossfader] = useState<number>(50);
  const [deckA, setDeckA] = useState<DeckRuntime>(EMPTY_RUNTIME);
  const [deckB, setDeckB] = useState<DeckRuntime>(EMPTY_RUNTIME);
  const [eqA, setEqA] = useState<DeckEqState>(DEFAULT_EQ);
  const [eqB, setEqB] = useState<DeckEqState>(DEFAULT_EQ);
  const [loopA, setLoopA] = useState<DeckLoopState>(EMPTY_LOOP);
  const [loopB, setLoopB] = useState<DeckLoopState>(EMPTY_LOOP);
  const loopARef = useRef<DeckLoopState>(EMPTY_LOOP);
  const loopBRef = useRef<DeckLoopState>(EMPTY_LOOP);
  const [showEqMixer, setShowEqMixer] = useState<boolean>(true);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recElapsedMs, setRecElapsedMs] = useState<number>(0);
  const [recAudioUrl, setRecAudioUrl] = useState<string | null>(null);
  const [recTrackLog, setRecTrackLog] = useState<MixTrackLogEntry[]>([]);
  const [vuLevel, setVuLevel] = useState<number>(0);

  // Auto-Beatmatch & Mix Blueprint auto-load controls
  const [autoBeatmatch, setAutoBeatmatch] = useState<boolean>(true);
  const [autoLoadNext, setAutoLoadNext] = useState<boolean>(true);
  const [autoEqMix, setAutoEqMix] = useState<boolean>(true);
  const [autoMixActive, setAutoMixActive] = useState<boolean>(false);
  const [queueState, setQueueState] = useState<{
    deckAIdx: number;
    deckBIdx: number;
    nextIdx: number;
  }>({ deckAIdx: 0, deckBIdx: 1, nextIdx: 2 });
  const queueStateRef = useRef(queueState);
  const autoBeatmatchRef = useRef<boolean>(true);
  const keyLockRef = useRef<boolean>(true);
  const masterSlotRef = useRef<'A' | 'B'>('A');
  const autoLoadNextRef = useRef<boolean>(true);
  const autoEqMixRef = useRef<boolean>(true);
  const lastEqUiSyncMsRef = useRef<number>(0);
  const lastSnapMsRef = useRef<number>(0);
  const rateGlideRef = useRef<{ slot: 'A' | 'B' | null; targetRate: number }>({
    slot: null,
    targetRate: 1,
  });
  const pendingAutoPlayQueueIdRef = useRef<number | null>(null);
  const blueprintQueueRef = useRef<BlueprintMixQueue | null>(blueprintQueue);
  const crossfaderRef = useRef<number>(50);
  const pendingSeekRef = useRef<{ A?: number; B?: number }>({});
  const loadSeqRef = useRef<{ A: number; B: number }>({ A: 0, B: 0 });
  const lastHandledSeekNonceRef = useRef<{ A: number; B: number }>({ A: -1, B: -1 });
  const autoMixRef = useRef<{
    active: boolean;
    outSlot: 'A' | 'B';
    inSlot: 'A' | 'B';
    mixOutSec: number;
    mixInSec: number;
    overlapSec: number;
    overlapBars: number;
    inTriggered: boolean;
    triggerWallMs: number;
    settleCheckAtMs: number;
    settleDone: boolean;
    style: TransitionStyle;
    swapFrac: number;
    outModel: DeckBeatModel | null;
    inModel: DeckBeatModel | null;
    outStartBeat: number;
    inStartBeat: number;
    inTargetRate: number;
    inMultiplier: 0.5 | 1 | 2;
    effectiveBpm: number;
    continuous: boolean;
    outLoopBars?: 4 | 8;
    outLoopStartSec?: number;
    outLoopBarSec?: number;
    outLoopTriggered: boolean;
  }>({
    active: false,
    outSlot: 'A',
    inSlot: 'B',
    mixOutSec: 0,
    mixInSec: 0,
    overlapSec: 16,
    overlapBars: 8,
    inTriggered: false,
    triggerWallMs: 0,
    settleCheckAtMs: 0,
    settleDone: false,
    style: 'bass_swap',
    swapFrac: 0.5,
    outModel: null,
    inModel: null,
    outStartBeat: 0,
    inStartBeat: 0,
    inTargetRate: 1,
    inMultiplier: 1,
    effectiveBpm: 128,
    continuous: true,
    outLoopTriggered: false,
  });
  const deckATrackRef = useRef<TrackRow | null>(deckATrack);
  const deckBTrackRef = useRef<TrackRow | null>(deckBTrack);
  const onAssignDeckARef = useRef(onAssignDeckA);
  const onAssignDeckBRef = useRef(onAssignDeckB);
  const onBlueprintStepChangeRef = useRef(onBlueprintStepChange);
  const onDeckPlaybackTickRef = useRef(onDeckPlaybackTick);
  const onStatusRef = useRef(onStatus);
  const lastTickEmitMsRef = useRef<number>(0);
  const [collapsed, setCollapsed] = useState<boolean>(false);
  const [dragOverSlot, setDragOverSlot] = useState<'A' | 'B' | null>(null);
  const [activeCueDeck, setActiveCueDeck] = useState<'A' | 'B'>('A');
  const [lastCueHit, setLastCueHit] = useState<{ slot: 'A' | 'B'; idx: number } | null>(null);

  useEffect(() => {
    queueStateRef.current = queueState;
  }, [queueState]);

  useEffect(() => {
    autoBeatmatchRef.current = autoBeatmatch;
  }, [autoBeatmatch]);

  useEffect(() => {
    autoLoadNextRef.current = autoLoadNext;
  }, [autoLoadNext]);

  useEffect(() => {
    deckATrackRef.current = deckATrack;
  }, [deckATrack]);

  useEffect(() => {
    deckBTrackRef.current = deckBTrack;
  }, [deckBTrack]);

  useEffect(() => {
    blueprintQueueRef.current = blueprintQueue;
    autoMixRef.current.active = false;
    rateGlideRef.current = { slot: null, targetRate: 1 };
    setAutoMixActive(false);
    if (blueprintQueue && blueprintQueue.steps.length >= 2) {
      const start = Math.max(
        0,
        Math.min(blueprintQueue.steps.length - 2, blueprintQueue.startIndex)
      );
      const next = { deckAIdx: start, deckBIdx: start + 1, nextIdx: start + 2 };
      queueStateRef.current = next;
      setQueueState(next);
      setCollapsed(false);
      masterSlotRef.current = 'A';
      setMasterSlot('A');
      autoBeatmatchRef.current = true;
      setAutoBeatmatch(true);
      crossfaderRef.current = 0;
      setCrossfader(0);
      setEqA(DEFAULT_EQ);
      setEqB(DEFAULT_EQ);
      if (audioARef.current && !audioARef.current.paused) {
        audioARef.current.pause();
        setDeckA((p) => ({ ...p, playing: false }));
      }
      if (audioBRef.current && !audioBRef.current.paused) {
        audioBRef.current.pause();
        setDeckB((p) => ({ ...p, playing: false }));
      }
      if (blueprintQueue.autoPlay) {
        pendingAutoPlayQueueIdRef.current = blueprintQueue.id;
      }
    }
  }, [blueprintQueue]);

  useEffect(() => {
    crossfaderRef.current = crossfader;
  }, [crossfader]);

  useEffect(() => {
    onAssignDeckARef.current = onAssignDeckA;
    onAssignDeckBRef.current = onAssignDeckB;
    onBlueprintStepChangeRef.current = onBlueprintStepChange;
    onDeckPlaybackTickRef.current = onDeckPlaybackTick;
    onStatusRef.current = onStatus;
  }, [onAssignDeckA, onAssignDeckB, onBlueprintStepChange, onDeckPlaybackTick, onStatus]);

  useEffect(() => {
    loopARef.current = loopA;
  }, [loopA]);

  useEffect(() => {
    loopBRef.current = loopB;
  }, [loopB]);

  const applyCrossfaderGains = useCallback((xfadeVal: number) => {
    const x = Math.min(1, Math.max(0, xfadeVal / 100));
    const gainA = Math.cos(x * Math.PI * 0.5);
    const gainB = Math.sin(x * Math.PI * 0.5);
    if (dspARef.current && dspBRef.current) {
      dspARef.current.xfade.gain.value = gainA;
      dspBRef.current.xfade.gain.value = gainB;
      if (audioARef.current) audioARef.current.volume = 1;
      if (audioBRef.current) audioBRef.current.volume = 1;
    } else {
      if (audioARef.current) audioARef.current.volume = gainA;
      if (audioBRef.current) audioBRef.current.volume = gainB;
    }
  }, []);

  const ensureEqGraph = useCallback(() => {
    const elA = audioARef.current;
    const elB = audioBRef.current;
    if (!elA || !elB) return;
    try {
      if (!audioCtxRef.current) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      if (!masterGainRef.current) {
        const master = ctx.createGain();
        master.gain.value = 1;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;
        master.connect(analyser);
        analyser.connect(ctx.destination);
        if (typeof ctx.createMediaStreamDestination === 'function') {
          const dest = ctx.createMediaStreamDestination();
          master.connect(dest);
          mediaDestRef.current = dest;
        }
        masterGainRef.current = master;
        analyserRef.current = analyser;
      }
      const masterNode = masterGainRef.current;
      const buildChain = (el: HTMLAudioElement): DeckAudioDsp => {
        const source = ctx.createMediaElementSource(el);
        const low = ctx.createBiquadFilter();
        low.type = 'lowshelf';
        low.frequency.value = 250;
        const mid = ctx.createBiquadFilter();
        mid.type = 'peaking';
        mid.frequency.value = 1100;
        mid.Q.value = 0.9;
        const high = ctx.createBiquadFilter();
        high.type = 'highshelf';
        high.frequency.value = 4200;
        const sweep = ctx.createBiquadFilter();
        sweep.type = 'allpass';
        const xfade = ctx.createGain();
        xfade.gain.value = 1;
        source.connect(low);
        low.connect(mid);
        mid.connect(high);
        high.connect(sweep);
        sweep.connect(xfade);
        xfade.connect(masterNode);
        return { source, low, mid, high, sweep, xfade };
      };
      if (!dspARef.current) {
        dspARef.current = buildChain(elA);
        applyEqToDsp(dspARef.current, eqA);
      }
      if (!dspBRef.current) {
        dspBRef.current = buildChain(elB);
        applyEqToDsp(dspBRef.current, eqB);
      }
      applyCrossfaderGains(crossfader);
    } catch {
      // Fallback gracefully to direct HTMLAudioElement output if Web Audio cannot attach
    }
  }, [eqA, eqB, crossfader, applyCrossfaderGains]);

  useEffect(() => {
    applyEqToDsp(dspARef.current, eqA);
  }, [eqA]);

  useEffect(() => {
    applyEqToDsp(dspBRef.current, eqB);
  }, [eqB]);

  useEffect(() => {
    autoEqMixRef.current = autoEqMix;
  }, [autoEqMix]);

  useEffect(() => {
    return () => {
      if (recAudioUrl) URL.revokeObjectURL(recAudioUrl);
    };
  }, [recAudioUrl]);

  // Log audible playing tracks into timestamped mix tracklist while recording
  useEffect(() => {
    if (!isRecording) return;
    const maybeLog = (slot: 'A' | 'B', rt: DeckRuntime, audible: boolean) => {
      if (!rt.playing || !rt.track || !audible) return;
      const keySig = `${slot}:${rt.track.id}`;
      if (recLoggedTracksRef.current.has(keySig)) return;
      recLoggedTracksRef.current.add(keySig);
      setRecTrackLog((prev) => [
        ...prev,
        {
          elapsedMs: Math.max(0, Date.now() - recStartMsRef.current),
          deck: slot,
          title: rt.track!.title || rt.track!.filename || `Track ${rt.track!.id}`,
          artist: rt.track!.artist || 'Unknown Artist',
          bpm: Number(rt.track!.bpmAnalyzed || 0),
          key: keyName(rt.track!.key),
        },
      ]);
    };
    maybeLog('A', deckA, crossfader < 95);
    maybeLog('B', deckB, crossfader > 5);
  }, [isRecording, deckA, deckB, crossfader]);

  const toggleMixRecording = useCallback(() => {
    if (isRecording) {
      try {
        mediaRecorderRef.current?.stop();
      } catch {
        // ignore
      }
      setIsRecording(false);
      onStatus('Stopped Dual Deck mix recording — ready to download audio & tracklist.');
      return;
    }

    ensureEqGraph();
    const dest = mediaDestRef.current;
    if (!dest || typeof MediaRecorder === 'undefined') {
      onStatus('Mix Recorder requires Web Audio MediaRecorder support in this browser.');
      return;
    }

    if (recAudioUrl) {
      URL.revokeObjectURL(recAudioUrl);
      setRecAudioUrl(null);
    }

    recChunksRef.current = [];
    recLoggedTracksRef.current = new Set();
    setRecTrackLog([]);
    recStartMsRef.current = Date.now();
    setRecElapsedMs(0);

    try {
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';
      const recorder = mimeType
        ? new MediaRecorder(dest.stream, { mimeType, audioBitsPerSecond: 192000 })
        : new MediaRecorder(dest.stream);
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(recChunksRef.current, {
          type: mimeType || 'audio/webm',
        });
        if (blob.size > 0) {
          setRecAudioUrl(URL.createObjectURL(blob));
        }
      };
      recorder.start(500);
      mediaRecorderRef.current = recorder;
      setIsRecording(true);
      onStatus('Recording Dual Deck master mix (including EQ kills, filters & crossfader)...');
    } catch (err) {
      onStatus(
        `Could not start mix recorder: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }, [isRecording, ensureEqGraph, recAudioUrl, onStatus]);

  const downloadMixTracklist = useCallback(() => {
    const lines = [
      `Rollin Cue Generator — Dual Deck Practice Mix Tracklist`,
      `Recorded: ${new Date().toLocaleString()}`,
      '------------------------------------------------------------',
      ...recTrackLog.map((entry, idx) => {
        const ts = fmtTime(entry.elapsedMs);
        const meta: string[] = [];
        if (entry.bpm > 0) meta.push(`${entry.bpm.toFixed(1)} BPM`);
        if (entry.key) meta.push(entry.key);
        const extra = meta.length ? ` [${meta.join(' | ')}]` : '';
        return `${String(idx + 1).padStart(2, '0')}. [${ts}] (Deck ${entry.deck}) ${entry.artist} - ${entry.title}${extra}`;
      }),
      '',
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rollin-mix-tracklist-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [recTrackLog]);

  const handleDropOnDeck = (e: React.DragEvent, slot: 'A' | 'B') => {
    setDragOverSlot(null);
    const payload = readRcgDrop(e);
    if (!payload || !lib) return;
    e.preventDefault();
    let trackId: number | null = null;
    if (payload.kind === 'tracks' && payload.trackIds.length > 0) {
      trackId = payload.trackIds[0];
    } else if (payload.kind === 'playlist') {
      const pids = lib.playlistTracks(payload.playlistId);
      if (pids.length > 0) trackId = pids[0];
    }
    if (trackId === null) return;
    const tr = lib.tracks().find((r) => r.id === trackId);
    if (!tr) return;
    if (slot === 'A') onAssignDeckA(tr);
    else onAssignDeckB(tr);
    onStatus(`Loaded "${tr.title || tr.filename}" onto Deck ${slot}.`);
  };
  const [keyLock, setKeyLock] = useState<boolean>(true);
  const [masterSlot, setMasterSlot] = useState<'A' | 'B'>('A');

  useEffect(() => {
    keyLockRef.current = keyLock;
  }, [keyLock]);

  useEffect(() => {
    masterSlotRef.current = masterSlot;
  }, [masterSlot]);

  const [livePhase, setLivePhase] = useState<{
    barBeatA: number;
    barBeatB: number;
    deltaMs: number;
    locked: boolean;
  }>({
    barBeatA: 1,
    barBeatB: 1,
    deltaMs: 0,
    locked: true,
  });

  // Build Beatgrid models for both decks (passing Mix Blueprint analyzed BPM & cue anchor when available)
  const stepForA = useMemo(() => {
    if (!blueprintQueue || !deckA.track) return null;
    const s = blueprintQueue.steps[queueState.deckAIdx];
    return s && s.track.id === deckA.track.id ? s : null;
  }, [blueprintQueue, queueState.deckAIdx, deckA.track]);

  const stepForB = useMemo(() => {
    if (!blueprintQueue || !deckB.track) return null;
    const s = blueprintQueue.steps[queueState.deckBIdx];
    return s && s.track.id === deckB.track.id ? s : null;
  }, [blueprintQueue, queueState.deckBIdx, deckB.track]);

  const beatModelA = useMemo(
    () =>
      buildDeckBeatModel(
        lib,
        deckA.track,
        stepForA?.bpm,
        stepForA ? (queueState.deckAIdx <= queueState.deckBIdx ? stepForA.mixOutSec : stepForA.mixInSec) : undefined
      ),
    [lib, deckA.track, stepForA, queueState.deckAIdx, queueState.deckBIdx]
  );
  const beatModelB = useMemo(
    () =>
      buildDeckBeatModel(
        lib,
        deckB.track,
        stepForB?.bpm,
        stepForB ? (queueState.deckBIdx < queueState.deckAIdx ? stepForB.mixOutSec : stepForB.mixInSec) : undefined
      ),
    [lib, deckB.track, stepForB, queueState.deckAIdx, queueState.deckBIdx]
  );

  // Compute live playback rate plan for follower deck
  const ratePlan = useMemo<PlaybackRatePlan>(() => {
    if (!autoBeatmatch || !beatModelA || !beatModelB) {
      return {
        targetRate: 1,
        multiplier: 1,
        effectiveBpm:
          masterSlot === 'A'
            ? beatModelB?.bpm || 128
            : beatModelA?.bpm || 128,
        pitchDeltaPct: 0,
      };
    }
    const masterBpm = masterSlot === 'A' ? beatModelA.bpm : beatModelB.bpm;
    const followerBpm = masterSlot === 'A' ? beatModelB.bpm : beatModelA.bpm;
    return computePlaybackRatePlan(masterBpm, 1, followerBpm);
  }, [autoBeatmatch, beatModelA, beatModelB, masterSlot]);

  // Create & clean up isolated dual-deck audio elements
  useEffect(() => {
    const elA = new Audio();
    const elB = new Audio();
    applyPitchLock(elA, true);
    applyPitchLock(elB, true);
    audioARef.current = elA;
    audioBRef.current = elB;

    const autoAdvanceSlot = (finishedSlot: 'A' | 'B', autoStartOtherDeck: boolean) => {
      const bq = blueprintQueueRef.current;
      if (!bq || !autoLoadNextRef.current) return;
      const cur = queueStateRef.current;
      const otherSlot: 'A' | 'B' = finishedSlot === 'A' ? 'B' : 'A';
      const otherEl = otherSlot === 'A' ? audioARef.current : audioBRef.current;
      const otherSetter = otherSlot === 'A' ? setDeckA : setDeckB;
      const otherIdx = otherSlot === 'A' ? cur.deckAIdx : cur.deckBIdx;

      if (autoStartOtherDeck && otherEl && otherEl.src && otherEl.paused) {
        void otherEl
          .play()
          .then(() => {
            otherSetter((prev) => ({
              ...prev,
              playing: true,
              posMs: otherEl.currentTime * 1000,
              error: '',
            }));
          })
          .catch(() => {});
      }

      // Keep the audible incoming deck as Tempo Master so loading the next track never warps live audio
      setMasterSlot(otherSlot);

      if (cur.nextIdx >= bq.steps.length) return;
      const nextStep = bq.steps[cur.nextIdx];
      if (!nextStep) return;

      const updated =
        finishedSlot === 'A'
          ? { deckAIdx: cur.nextIdx, deckBIdx: cur.deckBIdx, nextIdx: cur.nextIdx + 1 }
          : { deckAIdx: cur.deckAIdx, deckBIdx: cur.nextIdx, nextIdx: cur.nextIdx + 1 };
      queueStateRef.current = updated;
      setQueueState(updated);

      if (finishedSlot === 'A') {
        pendingSeekRef.current.A = nextStep.mixInSec;
        if (deckATrackRef.current?.id === nextStep.track.id && audioARef.current) {
          audioARef.current.currentTime = nextStep.mixInSec;
          setDeckA((p) => ({ ...p, playing: false, posMs: nextStep.mixInSec * 1000 }));
          pendingSeekRef.current.A = undefined;
        } else {
          onAssignDeckARef.current(nextStep.track);
        }
      } else {
        pendingSeekRef.current.B = nextStep.mixInSec;
        if (deckBTrackRef.current?.id === nextStep.track.id && audioBRef.current) {
          audioBRef.current.currentTime = nextStep.mixInSec;
          setDeckB((p) => ({ ...p, playing: false, posMs: nextStep.mixInSec * 1000 }));
          pendingSeekRef.current.B = undefined;
        } else {
          onAssignDeckBRef.current(nextStep.track);
        }
      }

      if (otherIdx >= 0 && otherIdx < bq.steps.length - 1) {
        onBlueprintStepChangeRef.current?.(otherIdx);
      }

      const num = String(cur.nextIdx + 1).padStart(2, '0');
      onStatusRef.current(
        `Auto-loaded Mix Blueprint #${num} "${nextStep.track.title || nextStep.track.filename}" on Deck ${finishedSlot} (cued @ Mix-In ${fmtTime(nextStep.mixInSec * 1000)}).`
      );
    };

    const bind = (
      slot: 'A' | 'B',
      el: HTMLAudioElement,
      setter: React.Dispatch<React.SetStateAction<DeckRuntime>>
    ) => {
      const onTime = () =>
        setter((prev) => ({
          ...prev,
          posMs: el.currentTime * 1000,
          lenMs:
            el.duration && !Number.isNaN(el.duration)
              ? el.duration * 1000
              : prev.lenMs,
        }));
      const onMeta = () =>
        setter((prev) => ({
          ...prev,
          lenMs:
            el.duration && !Number.isNaN(el.duration)
              ? el.duration * 1000
              : prev.lenMs,
        }));
      const onEnd = () => {
        setter((prev) => ({ ...prev, playing: false, posMs: 0 }));
        autoAdvanceSlot(slot, true);
      };

      el.addEventListener('timeupdate', onTime);
      el.addEventListener('loadedmetadata', onMeta);
      el.addEventListener('ended', onEnd);
      return () => {
        el.pause();
        el.removeEventListener('timeupdate', onTime);
        el.removeEventListener('loadedmetadata', onMeta);
        el.removeEventListener('ended', onEnd);
      };
    };

    const cleanA = bind('A', elA, setDeckA);
    const cleanB = bind('B', elB, setDeckB);
    return () => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      cleanA();
      cleanB();
      dspARef.current = null;
      dspBRef.current = null;
      masterGainRef.current = null;
      analyserRef.current = null;
      mediaDestRef.current = null;
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  // Apply equal-power crossfader gains whenever slider changes
  useEffect(() => {
    applyCrossfaderGains(crossfader);
  }, [crossfader, applyCrossfaderGains]);

  // Apply keyLock & target playbackRate whenever sync settings change
  useEffect(() => {
    const elA = audioARef.current;
    const elB = audioBRef.current;
    if (!elA || !elB) return;

    applyPitchLock(elA, keyLock);
    applyPitchLock(elB, keyLock);

    if (!autoBeatmatch || !beatModelA || !beatModelB) {
      elA.playbackRate = 1;
      elB.playbackRate = 1;
      return;
    }

    if (masterSlot === 'A') {
      // Do not abruptly snap a deck that is smoothly gliding back to 1.0x after a transition
      if (rateGlideRef.current.slot !== 'A') {
        elA.playbackRate = 1;
      }
      elB.playbackRate = ratePlan.targetRate;
    } else {
      if (rateGlideRef.current.slot !== 'B') {
        elB.playbackRate = 1;
      }
      elA.playbackRate = ratePlan.targetRate;
    }
  }, [autoBeatmatch, keyLock, masterSlot, ratePlan.targetRate, beatModelA, beatModelB]);

  // High-precision 20ms Beat LED + Auto-Beatmatch Phase-Lock Controller + Seamless Auto-Loops + Master VU
  useEffect(() => {
    const vuBuf = new Uint8Array(128);
    const timer = window.setInterval(() => {
      const elA = audioARef.current;
      const elB = audioBRef.current;
      if (!elA || !elB) return;

      // Phase-preserving Seamless Auto-Loop wrap check on both decks
      const lpA = loopARef.current;
      if (
        lpA.active &&
        !elA.paused &&
        lpA.endSec > lpA.startSec + 0.1 &&
        elA.currentTime >= lpA.endSec - 0.015
      ) {
        const overshoot = Math.max(0, elA.currentTime - lpA.endSec);
        elA.currentTime = lpA.startSec + overshoot;
      }
      const lpB = loopBRef.current;
      if (
        lpB.active &&
        !elB.paused &&
        lpB.endSec > lpB.startSec + 0.1 &&
        elB.currentTime >= lpB.endSec - 0.015
      ) {
        const overshoot = Math.max(0, elB.currentTime - lpB.endSec);
        elB.currentTime = lpB.startSec + overshoot;
      }

      // Gentle solo-deck tempo glide back to natural 1.0x after a beatmatched transition completes
      const glide = rateGlideRef.current;
      if (glide.slot) {
        const gEl = glide.slot === 'A' ? elA : elB;
        const otherEl = glide.slot === 'A' ? elB : elA;
        if (!gEl.paused && otherEl.paused) {
          const diff = glide.targetRate - gEl.playbackRate;
          if (Math.abs(diff) <= 0.0025) {
            gEl.playbackRate = glide.targetRate;
            rateGlideRef.current = { slot: null, targetRate: 1 };
          } else {
            gEl.playbackRate = Math.min(
              2.0,
              Math.max(0.5, gEl.playbackRate + Math.sign(diff) * 0.0025)
            );
          }
        } else if (!otherEl.paused) {
          // Stop gliding once a second deck joins so tempo stays rock-solid during the mix
          rateGlideRef.current = { slot: null, targetRate: 1 };
        }
      }

      // Live Master VU meter & Recording timer
      if (analyserRef.current && (!elA.paused || !elB.paused)) {
        analyserRef.current.getByteTimeDomainData(vuBuf);
        let peak = 0;
        for (let i = 0; i < vuBuf.length; i++) {
          const d = Math.abs(vuBuf[i] - 128) / 128;
          if (d > peak) peak = d;
        }
        setVuLevel(Math.min(100, Math.round(peak * 135)));
      } else {
        setVuLevel((v) => (v > 2 ? Math.round(v * 0.5) : 0));
      }

      if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
        setRecElapsedMs(Math.max(0, Date.now() - recStartMsRef.current));
      }

      const secA = elA.currentTime || 0;
      const secB = elB.currentTime || 0;

      // Emit dual-deck playhead telemetry (~10 Hz during auto-mix, ~4.5 Hz otherwise)
      if (onDeckPlaybackTickRef.current && (!elA.paused || !elB.paused)) {
        const now = Date.now();
        const intervalMs = autoMixRef.current.active ? 95 : 220;
        if (now - lastTickEmitMsRef.current >= intervalMs) {
          lastTickEmitMsRef.current = now;
          onDeckPlaybackTickRef.current({
            trackAId: deckATrackRef.current?.id ?? null,
            posAMs: secA * 1000,
            trackBId: deckBTrackRef.current?.id ?? null,
            posBMs: secB * 1000,
          });
        }
      }

      // Automated Beatmatched Blueprint Transition Preview
      const am = autoMixRef.current;
      if (am.active) {
        const outEl = am.outSlot === 'A' ? elA : elB;
        const inEl = am.inSlot === 'A' ? elA : elB;
        const outSetter = am.outSlot === 'A' ? setDeckA : setDeckB;
        const inSetter = am.inSlot === 'A' ? setDeckA : setDeckB;
        const outSec = am.outSlot === 'A' ? secA : secB;

        const computeExpectedInSec = (currentOutSec: number): number => {
          const dur =
            inEl.duration && !Number.isNaN(inEl.duration) ? inEl.duration : undefined;
          let target: number;
          if (am.outModel && am.inModel) {
            const outBeatNow = am.outModel.timeToBeat(currentOutSec);
            const elapsedBeats = Math.max(0, outBeatNow - am.outStartBeat);
            const expectedInBeat = am.inStartBeat + elapsedBeats / am.inMultiplier;
            target = am.inModel.beatToTime(expectedInBeat);
          } else {
            const overshoot = Math.max(0, currentOutSec - am.mixOutSec);
            target = am.mixInSec + overshoot * am.inTargetRate;
          }
          if (dur !== undefined) {
            return Math.min(Math.max(0, dur - 0.25), Math.max(0, target));
          }
          return Math.max(0, target);
        };

        if (outEl.paused && !am.inTriggered) {
          am.active = false;
          setAutoMixActive(false);
        } else if (outSec >= am.mixOutSec - 0.012 || am.inTriggered) {
          if (!am.inTriggered) {
            am.inTriggered = true;
            am.triggerWallMs = Date.now();
            am.settleCheckAtMs = am.triggerWallMs + 130;
            am.settleDone = false;
            rateGlideRef.current = { slot: null, targetRate: 1 };

            // Recompute exact targetRate against outEl's live playbackRate right at drop-in
            if (am.outModel && am.inModel) {
              const liveOutRate = outEl.playbackRate || 1;
              const livePlan = computePlaybackRatePlan(
                am.outModel.bpm,
                liveOutRate,
                am.inModel.bpm
              );
              am.inTargetRate = livePlan.targetRate;
              am.inMultiplier = livePlan.multiplier;
              am.effectiveBpm = livePlan.effectiveBpm;
            }

            if (inEl.src) {
              applyPitchLock(inEl, keyLockRef.current);
              inEl.playbackRate = am.inTargetRate;
              inEl.currentTime = computeExpectedInSec(outEl.currentTime || am.mixOutSec);
              void inEl
                .play()
                .then(() => {
                  // Immediately compensate for async HTMLAudioElement .play() startup latency
                  if (autoMixRef.current.active && !outEl.paused && !inEl.paused) {
                    const expectedNow = computeExpectedInSec(outEl.currentTime || am.mixOutSec);
                    const errSec = expectedNow - (inEl.currentTime || 0);
                    if (Math.abs(errSec) > 0.014) {
                      const dur =
                        inEl.duration && !Number.isNaN(inEl.duration)
                          ? inEl.duration
                          : undefined;
                      const compensated = expectedNow + 0.01;
                      inEl.currentTime =
                        dur !== undefined
                          ? Math.min(Math.max(0, dur - 0.25), Math.max(0, compensated))
                          : Math.max(0, compensated);
                    }
                    inEl.playbackRate = am.inTargetRate;
                  }
                  inSetter((p) => ({
                    ...p,
                    playing: true,
                    posMs: inEl.currentTime * 1000,
                    error: '',
                  }));
                })
                .catch(() => {});
            }
          } else if (
            !am.settleDone &&
            Date.now() >= am.settleCheckAtMs &&
            !outEl.paused &&
            !inEl.paused
          ) {
            // Second post-warmup latency settle verification (~130ms after trigger)
            am.settleDone = true;
            if (!am.outLoopTriggered) {
              const expectedNow = computeExpectedInSec(outEl.currentTime || am.mixOutSec);
              const errSec = expectedNow - (inEl.currentTime || 0);
              if (Math.abs(errSec) > 0.018 && Math.abs(errSec) < 0.6) {
                const dur =
                  inEl.duration && !Number.isNaN(inEl.duration) ? inEl.duration : undefined;
                const compensated = expectedNow + 0.008;
                inEl.currentTime =
                  dur !== undefined
                    ? Math.min(Math.max(0, dur - 0.25), Math.max(0, compensated))
                    : Math.max(0, compensated);
              }
            }
          }

          // Engage short-outro Smart Auto-Loop on outgoing deck snapped to exact beatgrid bars
          if (
            am.outLoopBars &&
            am.outLoopStartSec !== undefined &&
            !am.outLoopTriggered &&
            outSec >= am.outLoopStartSec
          ) {
            am.outLoopTriggered = true;
            let loopEndSec: number;
            if (am.outModel) {
              const startBeat = am.outModel.timeToBeat(am.outLoopStartSec);
              loopEndSec = am.outModel.beatToTime(startBeat + am.outLoopBars * 4);
            } else {
              const barLen = Math.max(1.2, am.outLoopBarSec || 2);
              loopEndSec = am.outLoopStartSec + am.outLoopBars * barLen;
            }
            const nextLoop: DeckLoopState = {
              active: true,
              bars: am.outLoopBars,
              startSec: am.outLoopStartSec,
              endSec: loopEndSec,
            };
            if (am.outSlot === 'A') {
              loopARef.current = nextLoop;
              setLoopA(nextLoop);
            } else {
              loopBRef.current = nextLoop;
              setLoopB(nextLoop);
            }
          }

          // Beat-accurate transition progress so Bass-Swap & Drop-Cut land right on the downbeat
          const totalOverlapBeats = Math.max(4, am.overlapBars * 4);
          let progress: number;
          if (am.outModel && !am.outLoopTriggered) {
            const elapsedBeats = Math.max(
              0,
              am.outModel.timeToBeat(outSec) - am.outStartBeat
            );
            progress = Math.max(0, Math.min(1, elapsedBeats / totalOverlapBeats));
          } else {
            const beatSec = 60 / Math.max(40, am.effectiveBpm || 128);
            const span = Math.max(2, totalOverlapBeats * beatSec);
            const elapsedSec =
              am.triggerWallMs > 0
                ? (Date.now() - am.triggerWallMs) / 1000
                : Math.max(0, outSec - am.mixOutSec);
            progress = Math.max(0, Math.min(1, elapsedSec / span));
          }
          const frame = evaluateTransitionAutomation(am.style, progress, am.swapFrac);

          const targetXf =
            am.outSlot === 'A'
              ? Math.round(frame.xfade * 100)
              : Math.round((1 - frame.xfade) * 100);
          if (Math.abs(targetXf - crossfaderRef.current) >= 1) {
            crossfaderRef.current = targetXf;
            setCrossfader(targetXf);
          }

          if (autoEqMixRef.current) {
            const outEq: DeckEqState = {
              ...DEFAULT_EQ,
              lowDb: frame.outLowDb,
              midDb: frame.outMidDb,
              highDb: frame.outHighDb,
              filter: frame.outFilter,
            };
            const inEq: DeckEqState = {
              ...DEFAULT_EQ,
              lowDb: frame.inLowDb,
              midDb: frame.inMidDb,
              highDb: frame.inHighDb,
              filter: frame.inFilter,
            };
            const eqForA = am.outSlot === 'A' ? outEq : inEq;
            const eqForB = am.outSlot === 'A' ? inEq : outEq;
            applyEqToDsp(dspARef.current, eqForA);
            applyEqToDsp(dspBRef.current, eqForB);

            const nowMs = Date.now();
            if (nowMs - lastEqUiSyncMsRef.current >= 110) {
              lastEqUiSyncMsRef.current = nowMs;
              setEqA(eqForA);
              setEqB(eqForB);
            }
          }

          if (progress >= 1) {
            const finishedOutSlot = am.outSlot;
            const liveInSlot = am.inSlot;
            const keepContinuous = am.continuous && autoLoadNextRef.current;

            am.active = false;
            setAutoMixActive(false);

            // Pause silent outgoing deck cleanly & reset EQ/loop
            if (!outEl.paused) {
              outEl.pause();
              outSetter((p) => ({ ...p, playing: false }));
            }
            if (autoEqMixRef.current) {
              applyEqToDsp(dspARef.current, DEFAULT_EQ);
              applyEqToDsp(dspBRef.current, DEFAULT_EQ);
              setEqA(DEFAULT_EQ);
              setEqB(DEFAULT_EQ);
            }
            if (am.outLoopTriggered) {
              if (finishedOutSlot === 'A') {
                loopARef.current = EMPTY_LOOP;
                setLoopA(EMPTY_LOOP);
              } else {
                loopBRef.current = EMPTY_LOOP;
                setLoopB(EMPTY_LOOP);
              }
            }

            // Transfer Tempo Master to the now-solo incoming deck and glide its tempo gently to 1.0x
            masterSlotRef.current = liveInSlot;
            setMasterSlot(liveInSlot);
            if (Math.abs((inEl.playbackRate || 1) - 1) > 0.003) {
              rateGlideRef.current = { slot: liveInSlot, targetRate: 1 };
            }

            // Auto-load next blueprint track onto the silent outgoing deck & optionally arm next beatmatched mix
            const bqNow = blueprintQueueRef.current;
            const curNow = queueStateRef.current;
            if (bqNow && autoLoadNextRef.current && curNow.nextIdx < bqNow.steps.length) {
              const nextStep = bqNow.steps[curNow.nextIdx];
              const currentLiveStepIdx =
                liveInSlot === 'A' ? curNow.deckAIdx : curNow.deckBIdx;
              const liveStep = bqNow.steps[currentLiveStepIdx];
              if (nextStep) {
                const updated =
                  finishedOutSlot === 'A'
                    ? {
                        deckAIdx: curNow.nextIdx,
                        deckBIdx: curNow.deckBIdx,
                        nextIdx: curNow.nextIdx + 1,
                      }
                    : {
                        deckAIdx: curNow.deckAIdx,
                        deckBIdx: curNow.nextIdx,
                        nextIdx: curNow.nextIdx + 1,
                      };
                queueStateRef.current = updated;
                setQueueState(updated);

                if (finishedOutSlot === 'A') {
                  pendingSeekRef.current.A = nextStep.mixInSec;
                  if (deckATrackRef.current?.id === nextStep.track.id) {
                    elA.currentTime = nextStep.mixInSec;
                    setDeckA((p) => ({
                      ...p,
                      playing: false,
                      posMs: nextStep.mixInSec * 1000,
                    }));
                    pendingSeekRef.current.A = undefined;
                  } else {
                    onAssignDeckARef.current(nextStep.track);
                  }
                } else {
                  pendingSeekRef.current.B = nextStep.mixInSec;
                  if (deckBTrackRef.current?.id === nextStep.track.id) {
                    elB.currentTime = nextStep.mixInSec;
                    setDeckB((p) => ({
                      ...p,
                      playing: false,
                      posMs: nextStep.mixInSec * 1000,
                    }));
                    pendingSeekRef.current.B = undefined;
                  } else {
                    onAssignDeckBRef.current(nextStep.track);
                  }
                }

                if (currentLiveStepIdx >= 0 && currentLiveStepIdx < bqNow.steps.length - 1) {
                  onBlueprintStepChangeRef.current?.(currentLiveStepIdx);
                }

                // Arm next beatmatched transition seamlessly when playing through the blueprint
                if (keepContinuous && liveStep) {
                  const nextOutModel = buildDeckBeatModel(
                    lib,
                    liveStep.track,
                    liveStep.bpm,
                    liveStep.mixOutSec
                  );
                  const nextInModel = buildDeckBeatModel(
                    lib,
                    nextStep.track,
                    nextStep.bpm,
                    nextStep.mixInSec
                  );
                  const nextPlan = computePlaybackRatePlan(
                    nextOutModel?.bpm || liveStep.bpm || 128,
                    inEl.playbackRate || 1,
                    nextInModel?.bpm || nextStep.bpm || 128
                  );
                  const nextSwapFrac =
                    liveStep.overlapBars && liveStep.bassSwapAtBar
                      ? Math.max(
                          0.15,
                          Math.min(0.85, liveStep.bassSwapAtBar / liveStep.overlapBars)
                        )
                      : 0.5;
                  autoMixRef.current = {
                    active: true,
                    outSlot: liveInSlot,
                    inSlot: finishedOutSlot,
                    mixOutSec: liveStep.mixOutSec,
                    mixInSec: nextStep.mixInSec,
                    overlapSec: Math.max(4, liveStep.overlapSec || 16),
                    overlapBars: liveStep.overlapBars || 8,
                    inTriggered: false,
                    triggerWallMs: 0,
                    settleCheckAtMs: 0,
                    settleDone: false,
                    style: liveStep.style || 'bass_swap',
                    swapFrac: nextSwapFrac,
                    outModel: nextOutModel,
                    inModel: nextInModel,
                    outStartBeat: nextOutModel
                      ? nextOutModel.timeToBeat(liveStep.mixOutSec)
                      : 0,
                    inStartBeat: nextInModel
                      ? nextInModel.timeToBeat(nextStep.mixInSec)
                      : 0,
                    inTargetRate: nextPlan.targetRate,
                    inMultiplier: nextPlan.multiplier,
                    effectiveBpm: nextPlan.effectiveBpm,
                    continuous: true,
                    outLoopBars: liveStep.recommendedLoopBars,
                    outLoopStartSec: liveStep.recommendedLoopStartSec,
                    outLoopBarSec: liveStep.barSec,
                    outLoopTriggered: false,
                  };
                  setAutoMixActive(true);
                }

                onStatusRef.current(
                  `Beatmatched transition complete — Deck ${liveInSlot} playing · auto-cued #${String(curNow.nextIdx + 1).padStart(2, '0')} "${nextStep.track.title || nextStep.track.filename}" on Deck ${finishedOutSlot} @ Mix-In ${fmtTime(nextStep.mixInSec * 1000)}.`
                );
              }
            }
          }
        }
      }

      // Manual crossfade Auto-Load Next Blueprint Track onto outgoing deck once faded out past the overlap
      const bq = blueprintQueueRef.current;
      if (bq && autoLoadNextRef.current && !autoMixRef.current.active) {
        const cur = queueStateRef.current;
        if (cur.nextIdx < bq.steps.length) {
          const stepA = bq.steps[cur.deckAIdx];
          const stepB = bq.steps[cur.deckBIdx];
          const xf = crossfaderRef.current;
          if (
            stepA &&
            cur.deckAIdx < cur.deckBIdx &&
            !elB.paused &&
            xf >= 85 &&
            secA >= stepA.mixOutSec + Math.max(4, stepA.overlapSec) + 2
          ) {
            const nextStep = bq.steps[cur.nextIdx];
            if (nextStep) {
              elA.pause();
              setDeckA((p) => ({ ...p, playing: false }));
              masterSlotRef.current = 'B';
              setMasterSlot('B');
              if (Math.abs((elB.playbackRate || 1) - 1) > 0.003) {
                rateGlideRef.current = { slot: 'B', targetRate: 1 };
              }
              const updated = {
                deckAIdx: cur.nextIdx,
                deckBIdx: cur.deckBIdx,
                nextIdx: cur.nextIdx + 1,
              };
              queueStateRef.current = updated;
              setQueueState(updated);
              pendingSeekRef.current.A = nextStep.mixInSec;
              if (deckATrackRef.current?.id === nextStep.track.id) {
                elA.currentTime = nextStep.mixInSec;
                setDeckA((p) => ({ ...p, playing: false, posMs: nextStep.mixInSec * 1000 }));
                pendingSeekRef.current.A = undefined;
              } else {
                onAssignDeckARef.current(nextStep.track);
              }
              if (cur.deckBIdx < bq.steps.length - 1) {
                onBlueprintStepChangeRef.current?.(cur.deckBIdx);
              }
              onStatusRef.current(
                `Crossed to Deck B — auto-loaded #${String(cur.nextIdx + 1).padStart(2, '0')} "${nextStep.track.title || nextStep.track.filename}" on Deck A @ Mix-In ${fmtTime(nextStep.mixInSec * 1000)}.`
              );
            }
          } else if (
            stepB &&
            cur.deckBIdx < cur.deckAIdx &&
            !elA.paused &&
            xf <= 15 &&
            secB >= stepB.mixOutSec + Math.max(4, stepB.overlapSec) + 2
          ) {
            const nextStep = bq.steps[cur.nextIdx];
            if (nextStep) {
              elB.pause();
              setDeckB((p) => ({ ...p, playing: false }));
              masterSlotRef.current = 'A';
              setMasterSlot('A');
              if (Math.abs((elA.playbackRate || 1) - 1) > 0.003) {
                rateGlideRef.current = { slot: 'A', targetRate: 1 };
              }
              const updated = {
                deckAIdx: cur.deckAIdx,
                deckBIdx: cur.nextIdx,
                nextIdx: cur.nextIdx + 1,
              };
              queueStateRef.current = updated;
              setQueueState(updated);
              pendingSeekRef.current.B = nextStep.mixInSec;
              if (deckBTrackRef.current?.id === nextStep.track.id) {
                elB.currentTime = nextStep.mixInSec;
                setDeckB((p) => ({ ...p, playing: false, posMs: nextStep.mixInSec * 1000 }));
                pendingSeekRef.current.B = undefined;
              } else {
                onAssignDeckBRef.current(nextStep.track);
              }
              if (cur.deckAIdx < bq.steps.length - 1) {
                onBlueprintStepChangeRef.current?.(cur.deckAIdx);
              }
              onStatusRef.current(
                `Crossed to Deck A — auto-loaded #${String(cur.nextIdx + 1).padStart(2, '0')} "${nextStep.track.title || nextStep.track.filename}" on Deck B @ Mix-In ${fmtTime(nextStep.mixInSec * 1000)}.`
              );
            }
          }
        }
      }

      // Active beat models (prefer autoMixRef's fresh models during an active automated transition)
      const useAmModels = Boolean(am.active && am.inTriggered && am.outModel && am.inModel);
      const activeMasterSlot = useAmModels ? am.outSlot : masterSlotRef.current;
      const modelA = useAmModels
        ? am.outSlot === 'A'
          ? am.outModel
          : am.inModel
        : beatModelA;
      const modelB = useAmModels
        ? am.outSlot === 'B'
          ? am.outModel
          : am.inModel
        : beatModelB;

      const barA = currentBarBeat(modelA, secA);
      const barB = currentBarBeat(modelB, secB);

      if (!modelA || !modelB) {
        setLivePhase({ barBeatA: barA, barBeatB: barB, deltaMs: 0, locked: false });
        return;
      }

      const masterModel = activeMasterSlot === 'A' ? modelA : modelB;
      const followerModel = activeMasterSlot === 'A' ? modelB : modelA;
      const masterSec = activeMasterSlot === 'A' ? secA : secB;
      const followerSec = activeMasterSlot === 'A' ? secB : secA;
      const followerEl = activeMasterSlot === 'A' ? elB : elA;
      const masterEl = activeMasterSlot === 'A' ? elA : elB;

      const liveMasterRate = masterEl.playbackRate || 1;
      const livePlan = useAmModels
        ? {
            targetRate: am.inTargetRate,
            multiplier: am.inMultiplier,
            effectiveBpm: am.effectiveBpm,
          }
        : computePlaybackRatePlan(masterModel.bpm, liveMasterRate, followerModel.bpm);

      const deltaMs = computePhaseDeltaMs(
        masterModel,
        masterSec,
        followerModel,
        followerSec,
        livePlan.effectiveBpm,
        livePlan.multiplier
      );
      const locked = Math.abs(deltaMs) <= 18;

      if (autoBeatmatchRef.current && !masterEl.paused && !followerEl.paused) {
        const corr = computePhaseLockCorrection(livePlan.targetRate, deltaMs);
        if (corr.mode === 'snap') {
          const nowMs = Date.now();
          if (nowMs - lastSnapMsRef.current >= 600) {
            lastSnapMsRef.current = nowMs;
            const dur =
              followerEl.duration && !Number.isNaN(followerEl.duration)
                ? followerEl.duration
                : undefined;
            const aligned = computePhaseAlignedTime(
              masterModel,
              masterSec,
              followerModel,
              followerSec,
              livePlan.multiplier,
              'beat',
              dur
            );
            followerEl.currentTime = aligned;
            followerEl.playbackRate = livePlan.targetRate;
          }
        } else if (Math.abs(followerEl.playbackRate - corr.rate) > 0.0004) {
          followerEl.playbackRate = corr.rate;
        }
      }

      setLivePhase({
        barBeatA: barA,
        barBeatB: barB,
        deltaMs,
        locked,
      });
    }, 20);

    return () => window.clearInterval(timer);
  }, [lib, autoBeatmatch, beatModelA, beatModelB, masterSlot, ratePlan]);

  // Clear deck loop when track changes
  useEffect(() => {
    setLoopA(EMPTY_LOOP);
  }, [deckATrack?.id]);

  useEffect(() => {
    setLoopB(EMPTY_LOOP);
  }, [deckBTrack?.id]);

  const beatJumpDeck = useCallback(
    (slot: 'A' | 'B', deltaBars: number) => {
      const el = slot === 'A' ? audioARef.current : audioBRef.current;
      const rt = slot === 'A' ? deckA : deckB;
      const bm = slot === 'A' ? beatModelA : beatModelB;
      const setter = slot === 'A' ? setDeckA : setDeckB;
      const setLoop = slot === 'A' ? setLoopA : setLoopB;
      if (!el || !rt.track) return;
      const bpm = bm?.bpm || rt.track.bpmAnalyzed || 128;
      const barSec = (60 / Math.max(40, bpm)) * 4;
      const deltaSec = deltaBars * barSec;
      const maxSec = el.duration && !Number.isNaN(el.duration) ? el.duration : rt.lenMs / 1000;
      const nextSec = Math.max(0, Math.min(Math.max(0, maxSec - 0.1), el.currentTime + deltaSec));
      el.currentTime = nextSec;
      setter((p) => ({ ...p, posMs: nextSec * 1000 }));
      setLoop((lp) =>
        lp.active
          ? {
              ...lp,
              startSec: Math.max(0, lp.startSec + deltaSec),
              endSec: Math.max(0.25, lp.endSec + deltaSec),
            }
          : lp
      );
      onStatus(
        `Deck ${slot} Beat-Jump ${deltaBars > 0 ? `+${deltaBars}` : deltaBars} bars → ${fmtTime(nextSec * 1000)}`
      );
    },
    [deckA, deckB, beatModelA, beatModelB, onStatus]
  );

  const toggleAutoLoopDeck = useCallback(
    (slot: 'A' | 'B', bars: number) => {
      const el = slot === 'A' ? audioARef.current : audioBRef.current;
      const rt = slot === 'A' ? deckA : deckB;
      const bm = slot === 'A' ? beatModelA : beatModelB;
      const curLoop = slot === 'A' ? loopA : loopB;
      const setLoop = slot === 'A' ? setLoopA : setLoopB;
      if (!el || !rt.track) return;

      if (curLoop.active && curLoop.bars === bars) {
        setLoop(EMPTY_LOOP);
        onStatus(`Deck ${slot} Loop OFF.`);
        return;
      }

      const bpm = bm?.bpm || rt.track.bpmAnalyzed || 128;
      const barSec = (60 / Math.max(40, bpm)) * 4;
      const startSec = Math.max(0, el.currentTime || 0);
      const endSec = startSec + bars * barSec;
      setLoop({ active: true, bars, startSec, endSec });
      onStatus(`Deck ${slot} Auto-Loop ${bars} bars active (${fmtTime(startSec * 1000)} – ${fmtTime(endSec * 1000)}).`);
    },
    [deckA, deckB, beatModelA, beatModelB, loopA, loopB, onStatus]
  );

  const scaleLoopDeck = useCallback(
    (slot: 'A' | 'B', factor: 0.5 | 2) => {
      const curLoop = slot === 'A' ? loopA : loopB;
      const setLoop = slot === 'A' ? setLoopA : setLoopB;
      if (!curLoop.active) return;
      const nextBars = Math.max(0.25, Math.min(32, curLoop.bars * factor));
      const len = (curLoop.endSec - curLoop.startSec) * (nextBars / curLoop.bars);
      setLoop({
        ...curLoop,
        bars: nextBars,
        endSec: curLoop.startSec + Math.max(0.15, len),
      });
      onStatus(`Deck ${slot} Loop resized to ${nextBars} bars.`);
    },
    [loopA, loopB, onStatus]
  );

  const loadTrackIntoAudio = useCallback(
    async (
      slot: 'A' | 'B',
      track: TrackRow | null,
      seekSec?: number,
      autoPlay = false
    ) => {
      const el = slot === 'A' ? audioARef.current : audioBRef.current;
      const setter = slot === 'A' ? setDeckA : setDeckB;
      if (!el) return;

      const seq = ++loadSeqRef.current[slot];

      if (!track) {
        el.pause();
        el.removeAttribute('src');
        el.playbackRate = 1;
        setter(EMPTY_RUNTIME);
        return;
      }

      const estLenMs =
        (track.length > 1e5 ? track.length / 1e7 : track.length || 0) * 1000;

      setter((prev) => ({
        ...prev,
        track,
        playing: false,
        loading: true,
        posMs: 0,
        lenMs: estLenMs,
        error: '',
      }));

      const src = await resolveAudioForTrack(track);
      if (seq !== loadSeqRef.current[slot]) return;
      if (!src) {
        el.pause();
        el.removeAttribute('src');
        setter((prev) => ({
          ...prev,
          loading: false,
          error: 'Audio not attached',
        }));
        return;
      }

      if (el.src !== src.url) {
        el.pause();
        el.src = src.url;
        const loadErr = await new Promise<string | null>((resolve) => {
          if (el.readyState >= 1) {
            resolve(null);
            return;
          }
          let done = false;
          const finish = (errMsg: string | null) => {
            if (done) return;
            done = true;
            window.clearTimeout(timer);
            el.removeEventListener('loadedmetadata', onReady);
            el.removeEventListener('error', onError);
            resolve(errMsg);
          };
          const onReady = () => finish(null);
          const onError = () => finish('Audio decode failed');
          const timer = window.setTimeout(() => finish('Audio load timed out'), 10000);
          el.addEventListener('loadedmetadata', onReady);
          el.addEventListener('error', onError);
        });
        if (seq !== loadSeqRef.current[slot]) return;
        if (loadErr) {
          setter((prev) => ({ ...prev, loading: false, error: loadErr }));
          return;
        }
      }

      setter((prev) => ({
        ...prev,
        loading: false,
        lenMs:
          el.duration && !Number.isNaN(el.duration) ? el.duration * 1000 : prev.lenMs,
      }));

      applyPitchLock(el, keyLock);

      // Preserve synced playbackRate cleanly after audio metadata loads
      const isFollower = slot !== masterSlot;
      el.playbackRate =
        autoBeatmatch && isFollower && beatModelA && beatModelB
          ? ratePlan.targetRate
          : 1;

      if (seekSec !== undefined) {
        const clampedSeek = Math.max(
          0,
          el.duration && !Number.isNaN(el.duration)
            ? Math.min(Math.max(0, el.duration - 0.25), seekSec)
            : seekSec
        );
        el.currentTime = clampedSeek;
        setter((prev) => ({ ...prev, posMs: clampedSeek * 1000 }));
      }

      if (autoPlay) {
        try {
          ensureEqGraph();
          await el.play();
          if (seq !== loadSeqRef.current[slot]) {
            el.pause();
            return;
          }
          setter((prev) => ({
            ...prev,
            playing: true,
            posMs: el.currentTime * 1000,
            error: '',
          }));
        } catch (err) {
          if (seq !== loadSeqRef.current[slot]) return;
          setter((prev) => ({
            ...prev,
            error: err instanceof Error ? err.message : 'Playback blocked',
          }));
        }
      }
    },
    [
      resolveAudioForTrack,
      keyLock,
      autoBeatmatch,
      masterSlot,
      beatModelA,
      beatModelB,
      ratePlan.targetRate,
      ensureEqGraph,
    ]
  );

  // Sync external deck assignments (consuming deckASeekSec / deckBSeekSec only when deckSeekNonce advances)
  useEffect(() => {
    const nonceChanged = deckSeekNonce !== lastHandledSeekNonceRef.current.A;
    lastHandledSeekNonceRef.current.A = deckSeekNonce;
    const seek =
      pendingSeekRef.current.A !== undefined
        ? pendingSeekRef.current.A
        : nonceChanged
          ? deckASeekSec
          : 0;
    pendingSeekRef.current.A = undefined;
    void loadTrackIntoAudio('A', deckATrack, seek);
  }, [deckATrack?.id, deckSeekNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const nonceChanged = deckSeekNonce !== lastHandledSeekNonceRef.current.B;
    lastHandledSeekNonceRef.current.B = deckSeekNonce;
    const seek =
      pendingSeekRef.current.B !== undefined
        ? pendingSeekRef.current.B
        : nonceChanged
          ? deckBSeekSec
          : 0;
    pendingSeekRef.current.B = undefined;
    void loadTrackIntoAudio('B', deckBTrack, seek);
  }, [deckBTrack?.id, deckSeekNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const cueBlueprintMixPoints = useCallback(
    async (autoStartTransition: boolean) => {
      const bq = blueprintQueueRef.current;
      if (!bq || bq.steps.length < 2) return;
      const cur = queueStateRef.current;
      const aIsOut = cur.deckAIdx <= cur.deckBIdx;
      const outSlot: 'A' | 'B' = aIsOut ? 'A' : 'B';
      const inSlot: 'A' | 'B' = aIsOut ? 'B' : 'A';
      const outStep = bq.steps[aIsOut ? cur.deckAIdx : cur.deckBIdx];
      const inStep = bq.steps[aIsOut ? cur.deckBIdx : cur.deckAIdx];
      if (!outStep || !inStep) return;

      // Build exact fresh beat models directly from lib + blueprint analyzed BPMs (immune to stale React state)
      const outModel = buildDeckBeatModel(lib, outStep.track, outStep.bpm, outStep.mixOutSec);
      const inModel = buildDeckBeatModel(lib, inStep.track, inStep.bpm, inStep.mixInSec);
      const transitionPlan = computePlaybackRatePlan(
        outModel?.bpm || outStep.bpm || 128,
        1,
        inModel?.bpm || inStep.bpm || 128
      );

      // Snap 4-bar lead-in directly onto the beatgrid when available
      const leadInOut = outModel
        ? Math.max(0, outModel.beatToTime(Math.max(0, outModel.timeToBeat(outStep.mixOutSec) - 16)))
        : Math.max(0, outStep.mixOutSec - (outStep.barSec ? outStep.barSec * 4 : 8));

      autoMixRef.current.active = false;
      rateGlideRef.current = { slot: null, targetRate: 1 };
      setAutoMixActive(false);

      // Force Auto-Beatmatch ON & designate outgoing deck as Tempo Master immediately
      autoBeatmatchRef.current = true;
      setAutoBeatmatch(true);
      masterSlotRef.current = outSlot;
      setMasterSlot(outSlot);

      const initialXf = outSlot === 'A' ? 0 : 100;
      crossfaderRef.current = initialXf;
      setCrossfader(initialXf);
      loopARef.current = EMPTY_LOOP;
      loopBRef.current = EMPTY_LOOP;
      setLoopA(EMPTY_LOOP);
      setLoopB(EMPTY_LOOP);
      setEqA(DEFAULT_EQ);
      setEqB(DEFAULT_EQ);
      applyEqToDsp(dspARef.current, DEFAULT_EQ);
      applyEqToDsp(dspBRef.current, DEFAULT_EQ);

      if (autoStartTransition && autoEqMixRef.current) {
        ensureEqGraph();
      }

      const outEl = outSlot === 'A' ? audioARef.current : audioBRef.current;
      const inEl = inSlot === 'A' ? audioARef.current : audioBRef.current;
      if (inEl && !inEl.paused) {
        inEl.pause();
        (inSlot === 'A' ? setDeckA : setDeckB)((p) => ({ ...p, playing: false }));
      }
      if (outEl && !outEl.paused && !autoStartTransition) {
        outEl.pause();
        (outSlot === 'A' ? setDeckA : setDeckB)((p) => ({ ...p, playing: false }));
      }

      await Promise.all([
        loadTrackIntoAudio(outSlot, outStep.track, leadInOut, autoStartTransition),
        loadTrackIntoAudio(inSlot, inStep.track, inStep.mixInSec, false),
      ]);

      // Enforce exact beatmatched tempo & pitch lock on both elements immediately after load
      if (outEl) {
        applyPitchLock(outEl, keyLockRef.current);
        outEl.playbackRate = 1;
      }
      if (inEl) {
        applyPitchLock(inEl, keyLockRef.current);
        inEl.playbackRate = transitionPlan.targetRate;
      }

      if (autoStartTransition) {
        const stillPlaying = outEl && !outEl.paused;
        if (stillPlaying) {
          const style: TransitionStyle = outStep.style || 'bass_swap';
          const swapFrac =
            outStep.overlapBars && outStep.bassSwapAtBar
              ? Math.max(0.15, Math.min(0.85, outStep.bassSwapAtBar / outStep.overlapBars))
              : 0.5;
          autoMixRef.current = {
            active: true,
            outSlot,
            inSlot,
            mixOutSec: outStep.mixOutSec,
            mixInSec: inStep.mixInSec,
            overlapSec: Math.max(4, outStep.overlapSec || 16),
            overlapBars: outStep.overlapBars || 8,
            inTriggered: false,
            triggerWallMs: 0,
            settleCheckAtMs: 0,
            settleDone: false,
            style,
            swapFrac,
            outModel,
            inModel,
            outStartBeat: outModel ? outModel.timeToBeat(outStep.mixOutSec) : 0,
            inStartBeat: inModel ? inModel.timeToBeat(inStep.mixInSec) : 0,
            inTargetRate: transitionPlan.targetRate,
            inMultiplier: transitionPlan.multiplier,
            effectiveBpm: transitionPlan.effectiveBpm,
            continuous: autoLoadNextRef.current,
            outLoopBars: outStep.recommendedLoopBars,
            outLoopStartSec: outStep.recommendedLoopStartSec,
            outLoopBarSec: outStep.barSec,
            outLoopTriggered: false,
          };
          setAutoMixActive(true);
          const pitchStr =
            Math.abs(transitionPlan.pitchDeltaPct) >= 0.05
              ? ` · Synced ${transitionPlan.effectiveBpm.toFixed(1)} BPM (${transitionPlan.pitchDeltaPct >= 0 ? '+' : ''}${transitionPlan.pitchDeltaPct.toFixed(1)}%)`
              : ` · Locked ${transitionPlan.effectiveBpm.toFixed(1)} BPM`;
          const eqTag = autoEqMixRef.current ? ` · ${outStep.styleLabel || 'EQ/Bass-Swap'}` : '';
          const loopTag = outStep.recommendedLoopBars ? ` · ${outStep.recommendedLoopBars}b Outro Loop` : '';
          onStatus(
            `Beatmatched Preview #${Math.min(cur.deckAIdx, cur.deckBIdx) + 1} → #${Math.max(cur.deckAIdx, cur.deckBIdx) + 1}: Deck ${outSlot} (-4b) → Deck ${inSlot} drops @ ${fmtTime(outStep.mixOutSec * 1000)}${pitchStr}${eqTag}${loopTag}.`
          );
        }
      } else {
        onStatus(
          `Cued Beatmatched Mix — Deck ${outSlot} @ ${fmtTime(leadInOut * 1000)} (-4b) · Deck ${inSlot} @ Mix-In ${fmtTime(inStep.mixInSec * 1000)} (${transitionPlan.effectiveBpm.toFixed(1)} BPM sync ready).`
        );
      }
    },
    [ensureEqGraph, lib, loadTrackIntoAudio, onStatus]
  );

  // Automatically kick off beatmatched preview when Mix Blueprint triggers an autoPlay queue
  useEffect(() => {
    if (
      blueprintQueue &&
      blueprintQueue.autoPlay &&
      pendingAutoPlayQueueIdRef.current === blueprintQueue.id
    ) {
      pendingAutoPlayQueueIdRef.current = null;
      const t = window.setTimeout(() => {
        void cueBlueprintMixPoints(true);
      }, 40);
      return () => window.clearTimeout(t);
    }
  }, [blueprintQueue, cueBlueprintMixPoints]);

  const jumpBlueprintTransition = useCallback(
    (delta: -1 | 1) => {
      if (!blueprintQueue || blueprintQueue.steps.length < 2) return;
      const curBase = Math.min(queueState.deckAIdx, queueState.deckBIdx);
      const nextBase = Math.max(
        0,
        Math.min(blueprintQueue.steps.length - 2, curBase + delta)
      );
      const stepA = blueprintQueue.steps[nextBase];
      const stepB = blueprintQueue.steps[nextBase + 1];
      if (!stepA || !stepB) return;

      autoMixRef.current.active = false;
      setAutoMixActive(false);
      if (audioARef.current && !audioARef.current.paused) {
        audioARef.current.pause();
        setDeckA((p) => ({ ...p, playing: false }));
      }
      if (audioBRef.current && !audioBRef.current.paused) {
        audioBRef.current.pause();
        setDeckB((p) => ({ ...p, playing: false }));
      }

      const updated = { deckAIdx: nextBase, deckBIdx: nextBase + 1, nextIdx: nextBase + 2 };
      queueStateRef.current = updated;
      setQueueState(updated);

      const leadInA = Math.max(0, stepA.mixOutSec - (stepA.barSec ? stepA.barSec * 4 : 8));
      pendingSeekRef.current.A = leadInA;
      pendingSeekRef.current.B = stepB.mixInSec;
      setMasterSlot('A');
      setCrossfader(0);
      crossfaderRef.current = 0;

      if (deckATrack?.id === stepA.track.id && audioARef.current) {
        audioARef.current.currentTime = leadInA;
        setDeckA((p) => ({ ...p, playing: false, posMs: leadInA * 1000 }));
        pendingSeekRef.current.A = undefined;
      } else {
        onAssignDeckA(stepA.track);
      }
      if (deckBTrack?.id === stepB.track.id && audioBRef.current) {
        audioBRef.current.currentTime = stepB.mixInSec;
        setDeckB((p) => ({ ...p, playing: false, posMs: stepB.mixInSec * 1000 }));
        pendingSeekRef.current.B = undefined;
      } else {
        onAssignDeckB(stepB.track);
      }
      onBlueprintStepChange?.(nextBase);
      onStatus(
        `Loaded Transition #${nextBase + 1} → #${nextBase + 2}: Deck A @ ${fmtTime(leadInA * 1000)} → Deck B @ ${fmtTime(stepB.mixInSec * 1000)}.`
      );
    },
    [
      blueprintQueue,
      deckATrack?.id,
      deckBTrack?.id,
      onAssignDeckA,
      onAssignDeckB,
      onBlueprintStepChange,
      onStatus,
      queueState.deckAIdx,
      queueState.deckBIdx,
    ]
  );

  const alignFollowerPhase = useCallback(
    (alignMode: 'beat' | 'bar' = 'bar', quiet = false) => {
      const elA = audioARef.current;
      const elB = audioBRef.current;
      if (!elA || !elB || !beatModelA || !beatModelB) return;

      const masterEl = masterSlot === 'A' ? elA : elB;
      const followerEl = masterSlot === 'A' ? elB : elA;
      const masterModel = masterSlot === 'A' ? beatModelA : beatModelB;
      const followerModel = masterSlot === 'A' ? beatModelB : beatModelA;
      const followerSetter = masterSlot === 'A' ? setDeckB : setDeckA;

      const dur =
        followerEl.duration && !Number.isNaN(followerEl.duration)
          ? followerEl.duration
          : undefined;
      const aligned = computePhaseAlignedTime(
        masterModel,
        masterEl.currentTime || 0,
        followerModel,
        followerEl.currentTime || 0,
        ratePlan.multiplier,
        alignMode,
        dur
      );

      followerEl.currentTime = aligned;
      followerEl.playbackRate = autoBeatmatch ? ratePlan.targetRate : followerEl.playbackRate;
      followerSetter((p) => ({ ...p, posMs: aligned * 1000 }));

      if (!quiet) {
        const followerSlot = masterSlot === 'A' ? 'B' : 'A';
        onStatus(
          `Auto-Beatmatch: Deck ${followerSlot} locked at ${ratePlan.effectiveBpm.toFixed(1)} BPM (synced to Master ${masterSlot})`
        );
      }
    },
    [beatModelA, beatModelB, masterSlot, ratePlan, autoBeatmatch, onStatus]
  );

  const toggleDeckPlay = async (slot: 'A' | 'B') => {
    const el = slot === 'A' ? audioARef.current : audioBRef.current;
    const rt = slot === 'A' ? deckA : deckB;
    const setter = slot === 'A' ? setDeckA : setDeckB;
    if (!el || !rt.track) return;

    if (!el.src) {
      await loadTrackIntoAudio(slot, rt.track, 0, true);
      return;
    }

    if (rt.playing) {
      el.pause();
      setter((p) => ({ ...p, playing: false }));
      return;
    }

    // If starting the follower deck while Master is playing & Auto-Beatmatch is ON,
    // snap BPM and bar phase cleanly before starting playback!
    const otherSlot = slot === 'A' ? 'B' : 'A';
    const otherEl = otherSlot === 'A' ? audioARef.current : audioBRef.current;
    if (
      autoBeatmatch &&
      slot !== masterSlot &&
      otherEl &&
      !otherEl.paused &&
      beatModelA &&
      beatModelB
    ) {
      el.playbackRate = ratePlan.targetRate;
      const masterModel = masterSlot === 'A' ? beatModelA : beatModelB;
      const followerModel = masterSlot === 'A' ? beatModelB : beatModelA;
      const delta = computePhaseDeltaMs(
        masterModel,
        otherEl.currentTime || 0,
        followerModel,
        el.currentTime || 0,
        ratePlan.effectiveBpm,
        ratePlan.multiplier
      );
      if (Math.abs(delta) > 22) {
        alignFollowerPhase('bar', true);
      }
      onStatus(
        `Auto-Beatmatch: Deck ${slot} playing at ${ratePlan.effectiveBpm.toFixed(1)} BPM locked to Deck ${masterSlot}`
      );
    }

    try {
      ensureEqGraph();
      await el.play();
      setter((p) => ({ ...p, playing: true, error: '' }));
    } catch (e) {
      setter((p) => ({
        ...p,
        error: e instanceof Error ? e.message : 'Audio not attached',
      }));
    }
  };

  const stopDeck = (slot: 'A' | 'B') => {
    const el = slot === 'A' ? audioARef.current : audioBRef.current;
    const setter = slot === 'A' ? setDeckA : setDeckB;
    if (el) {
      el.pause();
      el.currentTime = 0;
    }
    setter((p) => ({ ...p, playing: false, posMs: 0 }));
  };

  const nudgeDeck = (slot: 'A' | 'B', deltaMs: number) => {
    const el = slot === 'A' ? audioARef.current : audioBRef.current;
    const setter = slot === 'A' ? setDeckA : setDeckB;
    if (!el || !el.src) return;
    const nextSec = Math.max(0, (el.currentTime || 0) + deltaMs / 1000);
    el.currentTime = nextSec;
    setter((p) => ({ ...p, posMs: nextSec * 1000 }));
  };

  const jumpDeckCue = async (slot: 'A' | 'B', sec: number, label: string) => {
    const rt = slot === 'A' ? deckA : deckB;
    if (!rt.track) return;

    let targetSec = sec;
    const masterEl = masterSlot === 'A' ? audioARef.current : audioBRef.current;
    if (
      autoBeatmatch &&
      slot !== masterSlot &&
      masterEl &&
      !masterEl.paused &&
      beatModelA &&
      beatModelB
    ) {
      const masterModel = masterSlot === 'A' ? beatModelA : beatModelB;
      const followerModel = masterSlot === 'A' ? beatModelB : beatModelA;
      targetSec = computePhaseAlignedTime(
        masterModel,
        masterEl.currentTime || 0,
        followerModel,
        sec,
        ratePlan.multiplier,
        'beat'
      );
    }

    await loadTrackIntoAudio(slot, rt.track, targetSec, true);
    onStatus(
      `Deck ${slot}: auditioning "${label}" (${fmtTime(targetSec * 1000)})${
        autoBeatmatch && slot !== masterSlot && beatModelA && beatModelB
          ? ` · Beat-synced ${ratePlan.effectiveBpm.toFixed(1)} BPM`
          : ''
      }`
    );
  };

  const cuesA = useMemo(
    () => (deckA.track && lib ? trackCuePreview(lib, deckA.track).cues : []),
    [lib, deckA.track]
  );
  const cuesB = useMemo(
    () => (deckB.track && lib ? trackCuePreview(lib, deckB.track).cues : []),
    [lib, deckB.track]
  );

  const cueKeyCtxRef = useRef({
    activeCueDeck,
    cuesA,
    cuesB,
    jumpDeckCue,
    keyboardDisabled,
  });
  cueKeyCtxRef.current = {
    activeCueDeck,
    cuesA,
    cuesB,
    jumpDeckCue,
    keyboardDisabled,
  };

  useEffect(() => {
    let hitTimer: number | null = null;
    const onKeyDown = (e: KeyboardEvent) => {
      const ctx = cueKeyCtxRef.current;
      if (ctx.keyboardDisabled) return;
      const padIdx = getCuePadNumberFromKeyEvent(e);
      if (padIdx === null) return;

      const primary = ctx.activeCueDeck;
      const primaryCues = primary === 'A' ? ctx.cuesA : ctx.cuesB;
      const fallback: 'A' | 'B' = primary === 'A' ? 'B' : 'A';
      const targetSlot = primaryCues.length > 0 ? primary : fallback;
      const targetCues = targetSlot === 'A' ? ctx.cuesA : ctx.cuesB;
      if (targetCues.length === 0 || padIdx >= targetCues.length) return;

      e.preventDefault();
      const [label, secs] = targetCues[padIdx];
      setActiveCueDeck(targetSlot);
      setLastCueHit({ slot: targetSlot, idx: padIdx });
      if (hitTimer) window.clearTimeout(hitTimer);
      hitTimer = window.setTimeout(() => setLastCueHit(null), 1200);
      void ctx.jumpDeckCue(targetSlot, secs, label || `Cue ${padIdx + 1}`);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      if (hitTimer) window.clearTimeout(hitTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Harmonic + tempo comparison bridge between Deck A & Deck B
  const bridgeSummary = useMemo(() => {
    if (!deckA.track || !deckB.track) return null;
    const bpmA = deckA.track.bpmAnalyzed || 0;
    const bpmB = deckB.track.bpmAnalyzed || 0;
    let bpmDiff = '';
    if (bpmA > 0 && bpmB > 0) {
      const pct = ((bpmB - bpmA) / bpmA) * 100;
      bpmDiff = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
    }
    const rel = camelotRelation(deckA.track.key, deckB.track.key);
    return {
      bpmDiff,
      keyRel:
        rel === 'exact'
          ? 'Exact Key'
          : rel === 'harmonic'
          ? 'Harmonic ±1'
          : rel === 'relative'
          ? 'Relative A/B'
          : 'Contrast Key',
      harmonic: rel !== null,
    };
  }, [deckA.track, deckB.track]);

  const renderDeck = (
    slot: 'A' | 'B',
    rt: DeckRuntime,
    cues: ReturnType<typeof trackCuePreview>['cues'],
    onLoadSelected: () => void
  ) => {
    const isA = slot === 'A';
    const isMaster = masterSlot === slot;
    const accentHex = isA ? '#0891b2' : '#059669';
    const borderCls = isA
      ? 'border-[#bae6fd] dark:border-cyan-800/70'
      : 'border-[#a7f3d0] dark:border-emerald-800/70';
    const badgeCls = isA
      ? 'bg-[#e0f2fe] dark:bg-cyan-950/70 text-[#0c4a6e] dark:text-cyan-200 border-[#7dd3fc] dark:border-cyan-700'
      : 'bg-[#d1fae5] dark:bg-emerald-950/70 text-[#065f46] dark:text-emerald-200 border-[#6ee7b7] dark:border-emerald-700';
    const elRef = isA ? audioARef : audioBRef;
    const setter = isA ? setDeckA : setDeckB;
    const barBeat = isA ? livePhase.barBeatA : livePhase.barBeatB;
    const isSyncedFollower =
      autoBeatmatch && !isMaster && Boolean(beatModelA && beatModelB);
    const nativeBpm = rt.track?.bpmAnalyzed || 0;

    const isOver = dragOverSlot === slot;
    const isKeyTarget = activeCueDeck === slot;
    return (
      <div
        draggable={Boolean(rt.track)}
        onMouseDown={() => setActiveCueDeck(slot)}
        onDragStart={(e) => {
          if (!rt.track) return;
          startRcgDrag(
            e,
            { kind: 'tracks', trackIds: [rt.track.id] },
            rt.track.title || rt.track.filename
          );
        }}
        onDragEnd={() => {
          endRcgDrag();
          setDragOverSlot(null);
        }}
        onDragOver={(e) => {
          const peek = peekRcgDrag(e);
          if (!peek || peek.kind === 'tracks' || peek.kind === 'playlist') {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            if (dragOverSlot !== slot) setDragOverSlot(slot);
          }
        }}
        onDragLeave={() => {
          if (dragOverSlot === slot) setDragOverSlot(null);
        }}
        onDrop={(e) => handleDropOnDeck(e, slot)}
        className={`flex-1 min-w-0 rounded border transition-all bg-[#f8fafc] dark:bg-[#0d1522] px-2.5 py-2 flex flex-col gap-1.5 ${
          isOver
            ? isA
              ? 'border-[#0891b2] ring-2 ring-[#0891b2]/35 bg-[#e0f2fe]/40 dark:bg-cyan-950/50'
              : 'border-[#059669] ring-2 ring-[#059669]/35 bg-[#d1fae5]/40 dark:bg-emerald-950/50'
            : isKeyTarget
            ? isA
              ? 'border-[#0891b2]/70 ring-1 ring-[#0891b2]/20'
              : 'border-[#059669]/70 ring-1 ring-[#059669]/20'
            : borderCls
        }`}
      >
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMasterSlot(slot)}
              {...infoTip(
                `Deck ${slot} Master / Sync Role`,
                `Click to designate Deck ${slot} as the Tempo Master. The opposite deck matches its BPM and aligns bar phase when Auto Beatmatch is active.`
              )}
              className={`px-1.5 py-0.5 rounded border text-[10.5px] font-bold font-mono-num shrink-0 cursor-pointer whitespace-nowrap transition-colors ${badgeCls}`}
            >
              DECK {slot} {isMaster ? '· MASTER' : isSyncedFollower ? '· SYNC' : ''}
            </button>
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold text-[#141b26] dark:text-slate-100 truncate">
                {rt.track ? rt.track.title || rt.track.filename : 'Empty deck'}
              </div>
              <div className="text-[11px] text-[#4b586e] dark:text-slate-400 truncate">
                {rt.track ? (
                  <>
                    {rt.track.artist || 'Unknown artist'}
                    {nativeBpm > 0 ? (
                      <span className="font-mono-num ml-1.5 text-[#141b26] dark:text-slate-200">
                        ·{' '}
                        {isSyncedFollower && Math.abs(ratePlan.pitchDeltaPct) >= 0.05 ? (
                          <>
                            <span className="line-through text-[#94a3b8] dark:text-slate-500 mr-1">
                              {nativeBpm.toFixed(1)}
                            </span>
                            <span className="text-[#059669] dark:text-emerald-400 font-semibold">
                              {ratePlan.effectiveBpm.toFixed(1)} BPM
                            </span>
                            <span className="text-[#4b586e] dark:text-slate-400 ml-0.5">
                              ({ratePlan.pitchDeltaPct >= 0 ? '+' : ''}
                              {ratePlan.pitchDeltaPct.toFixed(1)}%)
                            </span>
                          </>
                        ) : (
                          `${nativeBpm.toFixed(1)} BPM`
                        )}
                      </span>
                    ) : null}
                    {keyName(rt.track.key) ? (
                      <span className="font-mono-num ml-1.5 text-[#0891b2] dark:text-cyan-400 font-semibold">
                        · {keyName(rt.track.key)}
                      </span>
                    ) : null}
                  </>
                ) : (
                  'Select a track above and click Load'
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* 4-Beat Bar Phase LED Strip */}
            <div
              className="flex items-center gap-0.5"
              {...infoTip('Bar Phase LEDs', `Beat ${barBeat} of 4 in the current musical bar.`)}
            >
              {[1, 2, 3, 4].map((b) => {
                const active = Boolean(rt.track) && barBeat === b;
                const isDownbeat = b === 1;
                return (
                  <span
                    key={b}
                    className={`w-1.5 h-3 rounded-[2px] transition-colors ${
                      active
                        ? isDownbeat
                          ? 'bg-[#d97706]'
                          : isA
                          ? 'bg-[#0891b2]'
                          : 'bg-[#059669]'
                        : 'bg-[#e2e8f0] dark:bg-slate-700'
                    }`}
                  />
                );
              })}
            </div>

            <button
              type="button"
              disabled={!selectedTrack}
              onClick={onLoadSelected}
              {...infoTip(`Load Selected Track -> Deck ${slot}`, 'Loads the highlighted playlist/library track into this deck.')}
              className="px-2 py-0.5 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[11px] font-medium text-[#141b26] dark:text-slate-100 disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
            >
              Load Selected
            </button>
          </div>
        </div>

        {/* Transport & Seek + Jog Nudge */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!rt.track}
            onClick={() => void toggleDeckPlay(slot)}
            className="w-7 h-6 rounded flex items-center justify-center text-white cursor-pointer disabled:opacity-40 shrink-0"
            style={{ backgroundColor: accentHex }}
            {...infoTip(
              rt.playing ? `Pause Deck ${slot}` : `Play Deck ${slot}`,
              'Starts or pauses playback; follower deck automatically quantizes phase when Auto Beatmatch is ON.'
            )}
          >
            {rt.playing ? <Pause size={12} /> : <Play size={12} />}
          </button>
          <button
            type="button"
            disabled={!rt.track}
            onClick={() => stopDeck(slot)}
            className="w-6 h-6 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 flex items-center justify-center cursor-pointer disabled:opacity-40 shrink-0"
            {...infoTip(`Stop Deck ${slot}`, `Stops Deck ${slot} playback and returns to start.`)}
          >
            <Square size={10} />
          </button>
          <button
            type="button"
            disabled={!rt.track}
            onClick={() => nudgeDeck(slot, -15)}
            className="w-5 h-6 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 flex items-center justify-center cursor-pointer disabled:opacity-40 shrink-0"
            {...infoTip('Jog Nudge -15ms', 'Pulls this deck phase 15ms backward by ear.')}
          >
            <ChevronLeft size={11} />
          </button>
          <button
            type="button"
            disabled={!rt.track}
            onClick={() => nudgeDeck(slot, 15)}
            className="w-5 h-6 rounded bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 flex items-center justify-center cursor-pointer disabled:opacity-40 shrink-0"
            {...infoTip('Jog Nudge +15ms', 'Pushes this deck phase 15ms forward by ear.')}
          >
            <ChevronRight size={11} />
          </button>
          <input
            type="range"
            min={0}
            max={Math.max(1, rt.lenMs)}
            value={Math.min(rt.posMs, Math.max(1, rt.lenMs))}
            disabled={!rt.track}
            onChange={(e) => {
              const ms = Number(e.target.value);
              setter((p) => ({ ...p, posMs: ms }));
              if (elRef.current && rt.track) {
                elRef.current.currentTime = ms / 1000;
              }
            }}
            className="rcg-slider flex-1"
          />
          <span className="font-mono-num text-[11px] text-[#4b586e] dark:text-slate-400 w-[78px] text-right shrink-0">
            {fmtTime(rt.posMs)} / {fmtTime(rt.lenMs)}
          </span>
        </div>

        {/* Hot Cue Jump Strip */}
        {rt.loading && (
          <WorkspaceProgressBar
            compact
            tone={isA ? 'cyan' : 'emerald'}
            label={`Loading Deck ${slot}`}
            done={1}
            total={2}
            detail={rt.track?.title || 'Decoding audio...'}
          />
        )}
        <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
          {rt.error ? (
            <span className="text-[11px] text-[#dc2626] dark:text-red-400">{rt.error}</span>
          ) : cues.length === 0 ? (
            <span className="text-[11px] text-[#64748b] dark:text-slate-400">
              {rt.track ? 'No hot cues on this deck yet' : 'Load a track to audition hot cues'}
            </span>
          ) : (
            cues.slice(0, 8).map(([label, secs, rgba], idx) => {
              const isCueHit =
                lastCueHit?.slot === slot && lastCueHit?.idx === idx;
              return (
                <button
                  key={`${label}-${idx}`}
                  type="button"
                  onClick={() => {
                    setActiveCueDeck(slot);
                    void jumpDeckCue(slot, secs, label || `Cue ${idx + 1}`);
                  }}
                  {...infoTip(
                    `Deck ${slot} · Cue ${idx + 1}: ${label || `Cue ${idx + 1}`}`,
                    `Jumps Deck ${slot} to ${fmtTime(secs * 1000)}${isSyncedFollower ? ' — auto-quantized to Master deck beat phase' : ''}.`
                  )}
                  className={`px-1.5 py-0.5 rounded border text-[10.5px] font-medium text-[#141b26] dark:text-slate-100 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                    isCueHit
                      ? 'bg-[#e0f2fe] dark:bg-cyan-950/70 border-[#0891b2] ring-1 ring-[#0891b2]'
                      : 'bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border-[#cbd5e1] dark:border-slate-600'
                  }`}
                >
                  <span
                    className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-[2px] text-[9px] font-bold font-mono-num shrink-0 border border-black/15 text-[#0f172a]"
                    style={{ backgroundColor: argbHex(rgba) }}
                  >
                    {idx + 1}
                  </span>
                  <span className="truncate max-w-[68px]">{label || `C${idx + 1}`}</span>
                </button>
              );
            })
          )}
        </div>

        {/* Auto-Loop & Beat-Jump Performance Strip */}
        {(() => {
          const lp = isA ? loopA : loopB;
          const setLp = isA ? setLoopA : setLoopB;
          return (
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono-num">
              <div className="flex items-center gap-1">
                <span className="text-[#64748b] dark:text-slate-400 flex items-center gap-0.5 mr-0.5">
                  <Repeat size={10} />
                  LOOP
                </span>
                {[4, 8, 16].map((bars) => {
                  const active = lp.active && lp.bars === bars;
                  return (
                    <button
                      key={bars}
                      type="button"
                      disabled={!rt.track}
                      onClick={() => toggleAutoLoopDeck(slot, bars)}
                      {...infoTip(
                        `Deck ${slot} ${bars}-Bar Auto-Loop`,
                        `Starts or exits a seamless ${bars}-bar rehearsal loop at the current playhead using this deck's BPM.`
                      )}
                      className={`px-1.5 py-0.5 rounded border cursor-pointer disabled:opacity-40 transition-colors ${
                        active
                          ? 'bg-[#d97706] border-[#b45309] text-white font-bold'
                          : 'bg-[#ffffff] dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-200 hover:bg-[#fef3c7] dark:hover:bg-amber-950/50'
                      }`}
                    >
                      {bars}b
                    </button>
                  );
                })}
                {lp.active && (
                  <>
                    <button
                      type="button"
                      onClick={() => scaleLoopDeck(slot, 0.5)}
                      className="px-1 py-0.5 rounded border border-[#cbd5e1] dark:border-slate-600 bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 cursor-pointer"
                      title="Halve loop length"
                    >
                      ÷2
                    </button>
                    <button
                      type="button"
                      onClick={() => scaleLoopDeck(slot, 2)}
                      className="px-1 py-0.5 rounded border border-[#cbd5e1] dark:border-slate-600 bg-[#ffffff] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 cursor-pointer"
                      title="Double loop length"
                    >
                      ×2
                    </button>
                    <button
                      type="button"
                      onClick={() => setLp(EMPTY_LOOP)}
                      className="px-1.5 py-0.5 rounded bg-rose-600 text-white font-semibold cursor-pointer"
                      title="Exit active loop"
                    >
                      OFF
                    </button>
                  </>
                )}
              </div>

              <div className="flex items-center gap-0.5">
                <span className="text-[#64748b] dark:text-slate-400 mr-0.5">JUMP</span>
                {([-8, -4, 4, 8] as const).map((delta) => (
                  <button
                    key={delta}
                    type="button"
                    disabled={!rt.track}
                    onClick={() => beatJumpDeck(slot, delta)}
                    {...infoTip(
                      `Beat-Jump ${delta > 0 ? `+${delta}` : delta} Bars`,
                      `Jumps Deck ${slot} ${Math.abs(delta)} musical bars ${delta > 0 ? 'forward' : 'backward'} in tempo.`
                    )}
                    className="px-1 py-0.5 rounded border border-[#cbd5e1] dark:border-slate-600 bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/50 text-[#141b26] dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                  >
                    {delta > 0 ? `+${delta}` : delta}
                  </button>
                ))}
              </div>
            </div>
          );
        })()}

        {/* 3-Band Isolator EQ + Kill Switches + Resonant Filter Sweep */}
        {showEqMixer && (() => {
          const eq = isA ? eqA : eqB;
          const setEq = isA ? setEqA : setEqB;
          const isDirty =
            eq.lowDb !== 0 ||
            eq.midDb !== 0 ||
            eq.highDb !== 0 ||
            eq.killLow ||
            eq.killMid ||
            eq.killHigh ||
            eq.filter !== 0;
          return (
            <div className="pt-1 border-t border-[#e2e8f0] dark:border-slate-800 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px]">
              {(
                [
                  ['LO', 'lowDb', 'killLow'],
                  ['MID', 'midDb', 'killMid'],
                  ['HI', 'highDb', 'killHigh'],
                ] as const
              ).map(([lbl, dbKey, killKey]) => {
                const killed = eq[killKey];
                return (
                  <div key={lbl} className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setEq((prev) => ({ ...prev, [killKey]: !prev[killKey] }))}
                      {...infoTip(
                        `Deck ${slot} ${lbl} Kill`,
                        `Instantly cuts the ${lbl} frequency band (-42 dB isolator kill) for live bass-swap / vocal auditioning.`
                      )}
                      className={`px-1 py-0.5 rounded border font-mono-num font-bold cursor-pointer transition-colors ${
                        killed
                          ? 'bg-[#dc2626] border-[#b91c1c] text-white'
                          : 'bg-[#ffffff] dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 hover:bg-[#fee2e2] dark:hover:bg-red-950/60'
                      }`}
                    >
                      {lbl}
                    </button>
                    <input
                      type="range"
                      min={-18}
                      max={6}
                      step={1}
                      value={eq[dbKey]}
                      onDoubleClick={() => setEq((prev) => ({ ...prev, [dbKey]: 0 }))}
                      onChange={(e) =>
                        setEq((prev) => ({ ...prev, [dbKey]: Number(e.target.value) }))
                      }
                      aria-label={`Deck ${slot} ${lbl} EQ`}
                      className="rcg-slider w-12"
                    />
                  </div>
                );
              })}

              <div className="flex items-center gap-1 ml-auto">
                <span
                  {...infoTip(
                    `Deck ${slot} Resonant Filter`,
                    'Sweep left for Low-Pass (muffle highs), right for High-Pass (cut bass), double-click to center.'
                  )}
                  className={`font-mono-num font-semibold ${
                    eq.filter < -3
                      ? 'text-[#0891b2] dark:text-cyan-400'
                      : eq.filter > 3
                      ? 'text-[#d97706] dark:text-amber-400'
                      : 'text-[#64748b] dark:text-slate-400'
                  }`}
                >
                  {eq.filter < -3 ? 'LPF' : eq.filter > 3 ? 'HPF' : 'FLT'}
                </span>
                <input
                  type="range"
                  min={-100}
                  max={100}
                  step={2}
                  value={eq.filter}
                  onDoubleClick={() => setEq((prev) => ({ ...prev, filter: 0 }))}
                  onChange={(e) =>
                    setEq((prev) => ({ ...prev, filter: Number(e.target.value) }))
                  }
                  aria-label={`Deck ${slot} Filter sweep`}
                  className="rcg-slider w-16"
                />
                {isDirty && (
                  <button
                    type="button"
                    onClick={() => setEq(DEFAULT_EQ)}
                    title={`Reset Deck ${slot} EQ & Filter`}
                    className="p-0.5 rounded text-[#4b586e] dark:text-slate-400 hover:text-[#0891b2] cursor-pointer"
                  >
                    <RotateCcw size={10} />
                  </button>
                )}
              </div>
            </div>
          );
        })()}
      </div>
    );
  };

  const bothLoaded = Boolean(beatModelA && beatModelB);

  return (
    <div className="mx-4 px-3 py-1.5 rounded-md bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 shadow-2xs shrink-0 max-h-[46vh] overflow-y-auto space-y-1.5">
      {blueprintQueue && blueprintQueue.steps.length >= 2 && (() => {
        const aIsOut = queueState.deckAIdx <= queueState.deckBIdx;
        const outStep = blueprintQueue.steps[aIsOut ? queueState.deckAIdx : queueState.deckBIdx];
        const inStep = blueprintQueue.steps[aIsOut ? queueState.deckBIdx : queueState.deckAIdx];
        return (
          <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#f0f9ff] dark:bg-cyan-950/35 border border-[#bae6fd] dark:border-cyan-800/70 text-[11px]">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
              <span className="font-bold uppercase tracking-wider text-[#0369a1] dark:text-cyan-300 whitespace-nowrap">
                Mix Blueprint: {blueprintQueue.playlistName}
              </span>
              <span className="font-mono-num text-[#334155] dark:text-slate-300 whitespace-nowrap">
                Deck A #{queueState.deckAIdx + 1} · Deck B #{queueState.deckBIdx + 1}
              </span>
              {outStep && inStep && (
                <span className="font-mono-num text-[#0e7490] dark:text-cyan-300 whitespace-nowrap">
                  OUT {fmtTime(outStep.mixOutSec * 1000)}
                  {outStep.mixOutBar ? ` (B${outStep.mixOutBar})` : ''} → IN{' '}
                  {fmtTime(inStep.mixInSec * 1000)}
                  {inStep.mixInBar ? ` (B${inStep.mixInBar})` : ''}
                  {outStep.overlapBars ? ` · ${outStep.overlapBars}b` : ''}
                  {outStep.styleLabel ? ` ${outStep.styleLabel}` : ''}
                  {outStep.recommendedLoopBars ? ` · Loop ${outStep.recommendedLoopBars}b` : ''}
                  {outStep.keyShiftSemitones
                    ? ` · Shift B ${outStep.keyShiftSemitones > 0 ? '+1' : '-1'}st`
                    : ''}
                </span>
              )}
              <span className="text-[#475569] dark:text-slate-400 truncate max-w-[230px]">
                {queueState.nextIdx < blueprintQueue.steps.length
                  ? `Next auto-load: #${queueState.nextIdx + 1} ${
                      blueprintQueue.steps[queueState.nextIdx].track.title ||
                      blueprintQueue.steps[queueState.nextIdx].track.filename
                    }`
                  : 'Final tracks loaded'}
              </span>
              {autoBeatmatch && beatModelA && beatModelB && (
                <span
                  className={`px-1.5 py-0.5 rounded border font-mono-num text-[10px] font-bold whitespace-nowrap ${
                    livePhase.locked
                      ? 'bg-emerald-100 dark:bg-emerald-950/70 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-300'
                      : 'bg-amber-100 dark:bg-amber-950/70 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300'
                  }`}
                >
                  BEATMATCH {ratePlan.effectiveBpm.toFixed(1)} BPM · Δ
                  {livePhase.deltaMs >= 0 ? '+' : ''}
                  {livePhase.deltaMs}ms
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (autoMixActive) {
                    autoMixRef.current.active = false;
                    setAutoMixActive(false);
                    applyEqToDsp(dspARef.current, DEFAULT_EQ);
                    applyEqToDsp(dspBRef.current, DEFAULT_EQ);
                    setEqA(DEFAULT_EQ);
                    setEqB(DEFAULT_EQ);
                    onStatus('Stopped automated beatmatched transition — manual mixer control active.');
                  } else {
                    void cueBlueprintMixPoints(true);
                  }
                }}
                {...infoTip(
                  autoMixActive ? 'Stop Auto-Mix Preview' : 'Preview Beatmatched A → B Transition',
                  'Plays the outgoing deck from 4 bars before Mix-Out, locks tempo & downbeat phase on the incoming deck at Mix-In, and automates crossfader + 3-band EQ/Bass-Swap/Filter across the overlap.'
                )}
                className={`px-2 py-0.5 rounded border text-[10.5px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                  autoMixActive
                    ? 'bg-rose-600 border-rose-700 text-white'
                    : 'bg-[#0891b2] hover:bg-[#0e7490] border-[#0e7490] text-white'
                }`}
              >
                {autoMixActive ? <Square size={9} /> : <Play size={10} />}
                {autoMixActive ? 'Stop Auto-Mix' : 'Preview Beatmatched'}
              </button>
              <button
                type="button"
                onClick={() => void cueBlueprintMixPoints(false)}
                {...infoTip(
                  'Cue Mix Points',
                  'Re-cues the outgoing deck 4 bars before Mix-Out and the incoming deck right at Mix-In for manual DJ practice.'
                )}
                className="px-2 py-0.5 rounded border border-[#bae6fd] dark:border-cyan-800 bg-white dark:bg-slate-900 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950 text-[10.5px] font-semibold cursor-pointer whitespace-nowrap"
              >
                Cue Mix Points
              </button>
              <button
                type="button"
                onClick={() => setAutoEqMix((v) => !v)}
                {...infoTip(
                  'Automated EQ / Bass-Swap / Filter',
                  'Automatically executes the planned Low-EQ Bass Swap, Mid vocal carve, or HPF Echo-Out sweep during Preview Transition.'
                )}
                className={`px-2 py-0.5 rounded border text-[10.5px] font-semibold cursor-pointer whitespace-nowrap ${
                  autoEqMix
                    ? 'bg-[#fef3c7] dark:bg-amber-950/60 border-[#f59e0b] dark:border-amber-700 text-[#92400e] dark:text-amber-300'
                    : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300'
                }`}
              >
                Auto EQ/Swap: {autoEqMix ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                onClick={() => setAutoLoadNext((v) => !v)}
                {...infoTip(
                  'Auto-Load Next Blueprint Track',
                  'Automatically cues the next track from your Mix Blueprint onto the outgoing deck when a track finishes or crosses out past the overlap.'
                )}
                className={`px-2 py-0.5 rounded border text-[10.5px] font-semibold cursor-pointer whitespace-nowrap ${
                  autoLoadNext
                    ? 'bg-[#d1fae5] dark:bg-emerald-950/70 border-[#34d399] dark:border-emerald-700 text-[#065f46] dark:text-emerald-300'
                    : 'bg-white dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300'
                }`}
              >
                Auto-Load Next: {autoLoadNext ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                disabled={Math.min(queueState.deckAIdx, queueState.deckBIdx) <= 0}
                onClick={() => jumpBlueprintTransition(-1)}
                className="px-1.5 py-0.5 rounded border border-[#bae6fd] dark:border-cyan-800 bg-white dark:bg-slate-900 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950 disabled:opacity-35 font-semibold cursor-pointer"
              >
                ← Prev Mix
              </button>
              <button
                type="button"
                disabled={
                  Math.min(queueState.deckAIdx, queueState.deckBIdx) >=
                  blueprintQueue.steps.length - 2
                }
                onClick={() => jumpBlueprintTransition(1)}
                className="px-1.5 py-0.5 rounded border border-[#bae6fd] dark:border-cyan-800 bg-white dark:bg-slate-900 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950 disabled:opacity-35 font-semibold cursor-pointer"
              >
                Next Mix →
              </button>
            </div>
          </div>
        );
      })()}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Disc3 size={14} className="text-[#0891b2] dark:text-cyan-400 shrink-0" />
          <span className="font-semibold uppercase tracking-wider text-[#0891b2] dark:text-cyan-400 whitespace-nowrap">
            Dual Deck Transition Audition
          </span>
          <button
            type="button"
            onClick={() => setAutoBeatmatch((v) => !v)}
            {...infoTip(
              'Auto Beatmatch',
              'Automatically adjusts the follower deck speed to match the Tempo Master BPM and locks bar phase alignment when playing or triggering cues.'
            )}
            className={`px-2 py-0.5 rounded border text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              autoBeatmatch
                ? 'bg-[#d1fae5] dark:bg-emerald-950/70 border-[#34d399] dark:border-emerald-700 text-[#065f46] dark:text-emerald-300'
                : 'bg-[#f8fafc] dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 hover:bg-[#eef2f7] dark:hover:bg-slate-700'
            }`}
          >
            <Link2 size={11} />
            Auto Beatmatch: {autoBeatmatch ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            onClick={() => setKeyLock((v) => !v)}
            {...infoTip(
              'Key Lock (Master Tempo)',
              'Preserves the original musical pitch and Camelot key even while tempo-shifting a track up or down to match the other deck.'
            )}
            className={`px-2 py-0.5 rounded border text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              keyLock
                ? 'bg-[#e0f2fe] dark:bg-cyan-950/70 border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200'
                : 'bg-[#f8fafc] dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 hover:bg-[#eef2f7] dark:hover:bg-slate-700'
            }`}
          >
            <Lock size={10} />
            Key Lock: {keyLock ? 'ON' : 'OFF'}
          </button>
          {collapsed ? (
            <div className="flex items-center gap-2 text-[11px] font-mono-num text-[#141b26] dark:text-slate-100 min-w-0">
              <button
                type="button"
                disabled={!deckA.track}
                onClick={() => void toggleDeckPlay('A')}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragOverSlot !== 'A') setDragOverSlot('A');
                }}
                onDragLeave={() => setDragOverSlot(null)}
                onDrop={(e) => handleDropOnDeck(e, 'A')}
                {...infoTip('Deck A Mini Transport', 'Click to play/pause Deck A or drop any track here to load Deck A.')}
                className={`px-1.5 py-0.5 rounded bg-[#e0f2fe] dark:bg-cyan-950/70 border text-[#0c4a6e] dark:text-cyan-200 font-semibold flex items-center gap-1 disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0 ${
                  dragOverSlot === 'A' ? 'border-[#0891b2] ring-2 ring-[#0891b2]' : 'border-[#7dd3fc] dark:border-cyan-700'
                }`}
              >
                {deckA.playing ? <Pause size={10} /> : <Play size={10} />}
                A:{' '}
                {deckA.track
                  ? (deckA.track.title || deckA.track.filename || 'Track').slice(0, 18)
                  : 'Empty (drop track)'}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                value={crossfader}
                onDoubleClick={() => setCrossfader(50)}
                onChange={(e) => setCrossfader(Number(e.target.value))}
                aria-label="Deck A to Deck B crossfader"
                className="rcg-crossfader w-24 shrink-0"
              />
              <button
                type="button"
                disabled={!deckB.track}
                onClick={() => void toggleDeckPlay('B')}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragOverSlot !== 'B') setDragOverSlot('B');
                }}
                onDragLeave={() => setDragOverSlot(null)}
                onDrop={(e) => handleDropOnDeck(e, 'B')}
                {...infoTip('Deck B Mini Transport', 'Click to play/pause Deck B or drop any track here to load Deck B.')}
                className={`px-1.5 py-0.5 rounded bg-[#d1fae5] dark:bg-emerald-950/70 border text-[#065f46] dark:text-emerald-200 font-semibold flex items-center gap-1 disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0 ${
                  dragOverSlot === 'B' ? 'border-[#059669] ring-2 ring-[#059669]' : 'border-[#6ee7b7] dark:border-emerald-700'
                }`}
              >
                {deckB.playing ? <Pause size={10} /> : <Play size={10} />}
                B:{' '}
                {deckB.track
                  ? (deckB.track.title || deckB.track.filename || 'Track').slice(0, 18)
                  : 'Empty (drop track)'}
              </button>
            </div>
          ) : null}
          <button
            type="button"
            onClick={() => setShowEqMixer((v) => !v)}
            {...infoTip(
              '3-Band EQ & Filter Strip',
              'Shows or hides per-deck Low/Mid/High EQ controls, kill switches, and resonant LP/HP filter sweeps.'
            )}
            className={`px-2 py-0.5 rounded border text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              showEqMixer
                ? 'bg-[#e0f2fe] dark:bg-cyan-950/70 border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200'
                : 'bg-[#f8fafc] dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 hover:bg-[#eef2f7] dark:hover:bg-slate-700'
            }`}
          >
            <SlidersHorizontal size={10} />
            EQ / Filter: {showEqMixer ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            onClick={() => setActiveCueDeck((d) => (d === 'A' ? 'B' : 'A'))}
            {...infoTip(
              'Keyboard Cue Pad Target',
              'Choose whether pressing number keys 1–8 triggers Hot Cues on Deck A or Deck B.'
            )}
            className={`px-2 py-0.5 rounded border text-[11px] font-mono-num font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              activeCueDeck === 'A'
                ? 'bg-[#e0f2fe] dark:bg-cyan-950/70 border-[#7dd3fc] dark:border-cyan-700 text-[#0c4a6e] dark:text-cyan-200'
                : 'bg-[#d1fae5] dark:bg-emerald-950/70 border-[#6ee7b7] dark:border-emerald-700 text-[#065f46] dark:text-emerald-200'
            }`}
          >
            Keys 1–8 → Deck {activeCueDeck}
          </button>
          <button
            type="button"
            onClick={toggleMixRecording}
            {...infoTip(
              isRecording ? 'Stop Mix Recording' : 'Record Dual Deck Mix',
              'Records your live Dual Deck A/B master blend (EQ kills, filters, crossfader, loops, cues) plus an automatic timestamped tracklist.'
            )}
            className={`px-2 py-0.5 rounded border text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              isRecording
                ? 'bg-[#dc2626] border-[#b91c1c] text-white animate-pulse'
                : 'bg-[#f8fafc] dark:bg-slate-800 border-[#cbd5e1] dark:border-slate-600 text-[#b91c1c] dark:text-rose-400 hover:bg-[#fee2e2] dark:hover:bg-rose-950/60'
            }`}
          >
            <Circle size={9} className={isRecording ? 'fill-white' : 'fill-current'} />
            {isRecording ? `REC ${fmtTime(recElapsedMs)}` : 'Record Mix'}
          </button>
          {recAudioUrl && !isRecording && (
            <div className="flex items-center gap-1">
              <a
                href={recAudioUrl}
                download={`rollin-practice-mix-${new Date().toISOString().slice(0, 10)}.webm`}
                className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[10.5px] font-semibold flex items-center gap-1 whitespace-nowrap"
              >
                <Download size={10} />
                Mix Audio
              </a>
              <button
                type="button"
                onClick={downloadMixTracklist}
                className="px-2 py-0.5 rounded border border-[#cbd5e1] dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-[#f1f5f9] dark:hover:bg-slate-700 text-[10.5px] font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <FileText size={10} />
                Tracklist ({recTrackLog.length})
              </button>
            </div>
          )}
          {!collapsed && !recAudioUrl && (
            <span className="text-[#4b586e] dark:text-slate-400 hidden xl:inline">
              Click deck or badge to focus · Hot cues quantize in phase
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            {...infoTip(
              collapsed ? 'Expand Dual Decks' : 'Collapse Dual Decks',
              collapsed
                ? 'Restores full Deck A/B waveforms, jog nudges, crossfader, and hot cue pads.'
                : 'Shrinks Dual Decks into a slim transport strip so track lists have more vertical room.'
            )}
            className="px-2 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#141b26] dark:text-slate-100 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
          >
            {collapsed ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            {collapsed ? 'Expand Decks' : 'Collapse'}
          </button>
          <button
            type="button"
            onClick={onClose}
            {...infoTip(
              'Return to Single Deck',
              'Closes Dual Deck A/B mode and switches back to the single-deck preview transport bar.'
            )}
            className="px-2 py-0.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[#4b586e] dark:text-slate-300 hover:text-[#141b26] dark:hover:text-slate-100 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
          >
            <X size={12} />
            Single Deck
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="flex flex-col md:flex-row items-stretch gap-2">
        {renderDeck('A', deckA, cuesA, () => {
          if (selectedTrack) onAssignDeckA(selectedTrack);
        })}

        {/* Center Crossfader & Auto-Beatmatch Bridge */}
        <div className="md:w-[188px] shrink-0 rounded border border-[#e2e8f0] dark:border-slate-700 bg-[#f8fafc] dark:bg-[#0d1522] px-2.5 py-2 flex flex-col items-center justify-between gap-1.5">
          <div className="w-full flex items-center justify-between gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[#4b586e] dark:text-slate-400">
            <span className="flex items-center gap-1">
              <SlidersHorizontal size={11} />
              Mixer
            </span>
            <button
              type="button"
              onClick={() => setMasterSlot((m) => (m === 'A' ? 'B' : 'A'))}
              {...infoTip('Tempo Master Switch', 'Switches Tempo Master clock between Deck A and Deck B for Auto Beatmatch.')}
              className="text-[10px] font-mono-num text-[#0891b2] dark:text-cyan-400 hover:underline cursor-pointer whitespace-nowrap"
            >
              Master {masterSlot}
            </button>
          </div>

          {/* Master VU Meter */}
          <div
            className="w-full h-1.5 rounded-full bg-[#e2e8f0] dark:bg-slate-800 overflow-hidden"
            {...infoTip('Master Output VU Meter', 'Real-time master bus level across Deck A & Deck B.')}
          >
            <div
              className={`h-full transition-all duration-75 ${
                vuLevel > 88
                  ? 'bg-rose-500'
                  : vuLevel > 68
                    ? 'bg-amber-400'
                    : 'bg-emerald-500'
              }`}
              style={{ width: `${vuLevel}%` }}
            />
          </div>

          <input
            type="range"
            min={0}
            max={100}
            value={crossfader}
            onDoubleClick={() => {
              autoMixRef.current.active = false;
              setAutoMixActive(false);
              setCrossfader(50);
            }}
            onChange={(e) => {
              if (autoMixRef.current.active) {
                autoMixRef.current.active = false;
                setAutoMixActive(false);
              }
              setCrossfader(Number(e.target.value));
            }}
            aria-label="Deck A to Deck B crossfader"
            {...infoTip('Dual Deck Crossfader', 'Blends audio output between Deck A and Deck B (double-click slider to reset to 50/50 center).')}
            className="rcg-crossfader w-full"
          />

          <div className="w-full flex items-center justify-between text-[10.5px] font-mono-num text-[#4b586e] dark:text-slate-400">
            <button
              type="button"
              onClick={() => setCrossfader(0)}
              className="hover:text-[#0891b2] dark:hover:text-cyan-400 font-semibold cursor-pointer"
            >
              A {100 - crossfader}%
            </button>
            <button
              type="button"
              onClick={() => setCrossfader(50)}
              className="text-[#0891b2] dark:text-cyan-400 hover:underline cursor-pointer"
            >
              50/50
            </button>
            <button
              type="button"
              onClick={() => setCrossfader(100)}
              className="hover:text-[#059669] dark:hover:text-emerald-400 font-semibold cursor-pointer"
            >
              B {crossfader}%
            </button>
          </div>

          <button
            type="button"
            disabled={!bothLoaded}
            onClick={() => alignFollowerPhase('bar', false)}
            {...infoTip(
              'Sync Beat Phase',
              'Immediately aligns the follower deck bar and beat position to the Tempo Master downbeat.'
            )}
            className={`w-full py-1 px-2 rounded border text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer disabled:opacity-40 whitespace-nowrap transition-colors ${
              bothLoaded && livePhase.locked
                ? 'bg-[#059669] border-[#047857] text-white'
                : 'bg-[#0891b2] hover:bg-[#0e7490] border-[#0e7490] text-white'
            }`}
          >
            <Link2 size={11} />
            {bothLoaded && livePhase.locked ? 'Phase Locked · Re-Sync' : 'Sync Beat Phase'}
          </button>

          {showEqMixer && (
            <button
              type="button"
              onClick={() => {
                // Classic DJ bass swap: if A bass is active & B killed, flip; otherwise kill A bass & restore B bass
                if (!eqA.killLow && eqB.killLow) {
                  setEqA((p) => ({ ...p, killLow: true }));
                  setEqB((p) => ({ ...p, killLow: false }));
                  onStatus('Bass Swap: Deck B bass IN, Deck A bass KILLED.');
                } else if (eqA.killLow && !eqB.killLow) {
                  setEqA((p) => ({ ...p, killLow: false }));
                  setEqB((p) => ({ ...p, killLow: true }));
                  onStatus('Bass Swap: Deck A bass IN, Deck B bass KILLED.');
                } else {
                  setEqA((p) => ({ ...p, killLow: true }));
                  setEqB((p) => ({ ...p, killLow: false }));
                  onStatus('Bass Swap: Deck B bass IN, Deck A bass KILLED.');
                }
              }}
              {...infoTip(
                'One-Click Bass Swap (A ↔ B)',
                'Instantly swaps the Low EQ kill between Deck A and Deck B to audition clean club bass-swap drops.'
              )}
              className="w-full py-0.5 px-2 rounded border border-[#cbd5e1] dark:border-slate-600 bg-[#ffffff] dark:bg-slate-800 hover:bg-[#e0f2fe] dark:hover:bg-cyan-950/60 text-[10.5px] font-semibold text-[#0c4a6e] dark:text-cyan-300 cursor-pointer whitespace-nowrap"
            >
              Swap Bass A ↔ B
            </button>
          )}

          {bridgeSummary ? (
            <div className="text-center text-[10.5px] font-mono-num leading-tight">
              <div
                className={
                  bridgeSummary.harmonic
                    ? 'text-[#059669] dark:text-emerald-400 font-semibold'
                    : 'text-[#64748b] dark:text-slate-400'
                }
              >
                {bridgeSummary.keyRel}
              </div>
              <div className="text-[#4b586e] dark:text-slate-400">
                {autoBeatmatch
                  ? `${ratePlan.effectiveBpm.toFixed(1)} BPM · Δ ${
                      livePhase.deltaMs >= 0 ? '+' : ''
                    }${livePhase.deltaMs}ms`
                  : `${bridgeSummary.bpmDiff || 'Free'} BPM`}
              </div>
            </div>
          ) : (
            <div className="text-[10.5px] text-[#64748b] dark:text-slate-400 text-center">
              Load Deck A &amp; B
            </div>
          )}
        </div>

        {renderDeck('B', deckB, cuesB, () => {
          if (selectedTrack) onAssignDeckB(selectedTrack);
        })}
        </div>
      )}
    </div>
  );
};
