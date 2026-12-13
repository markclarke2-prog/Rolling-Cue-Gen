import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Disc3,
  Link2,
  Lock,
  Pause,
  Play,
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

interface DualDeckPlayerProps {
  lib: EngineLibrary | null;
  deckATrack: TrackRow | null;
  deckBTrack: TrackRow | null;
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
  const [crossfader, setCrossfader] = useState<number>(50);
  const [deckA, setDeckA] = useState<DeckRuntime>(EMPTY_RUNTIME);
  const [deckB, setDeckB] = useState<DeckRuntime>(EMPTY_RUNTIME);

  // Auto-Beatmatch mixer controls
  const [autoBeatmatch, setAutoBeatmatch] = useState<boolean>(true);
  const [collapsed, setCollapsed] = useState<boolean>(false);
  const [dragOverSlot, setDragOverSlot] = useState<'A' | 'B' | null>(null);
  const [activeCueDeck, setActiveCueDeck] = useState<'A' | 'B'>('A');
  const [lastCueHit, setLastCueHit] = useState<{ slot: 'A' | 'B'; idx: number } | null>(null);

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

  // Build Beatgrid models for both decks
  const beatModelA = useMemo(
    () => buildDeckBeatModel(lib, deckA.track),
    [lib, deckA.track]
  );
  const beatModelB = useMemo(
    () => buildDeckBeatModel(lib, deckB.track),
    [lib, deckB.track]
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

    const bind = (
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
      const onEnd = () =>
        setter((prev) => ({ ...prev, playing: false, posMs: 0 }));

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

    const cleanA = bind(elA, setDeckA);
    const cleanB = bind(elB, setDeckB);
    return () => {
      cleanA();
      cleanB();
    };
  }, []);

  // Apply equal-power crossfader gains whenever slider changes
  useEffect(() => {
    const x = Math.min(1, Math.max(0, crossfader / 100));
    const gainA = Math.cos(x * Math.PI * 0.5);
    const gainB = Math.sin(x * Math.PI * 0.5);
    if (audioARef.current) audioARef.current.volume = gainA;
    if (audioBRef.current) audioBRef.current.volume = gainB;
  }, [crossfader]);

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
      elA.playbackRate = 1;
      elB.playbackRate = ratePlan.targetRate;
    } else {
      elB.playbackRate = 1;
      elA.playbackRate = ratePlan.targetRate;
    }
  }, [autoBeatmatch, keyLock, masterSlot, ratePlan.targetRate, beatModelA, beatModelB]);

  // Real-time Beat LED + Auto-Beatmatch Phase Drift Monitor
  useEffect(() => {
    const timer = window.setInterval(() => {
      const elA = audioARef.current;
      const elB = audioBRef.current;
      if (!elA || !elB) return;

      const secA = elA.currentTime || 0;
      const secB = elB.currentTime || 0;
      const barA = currentBarBeat(beatModelA, secA);
      const barB = currentBarBeat(beatModelB, secB);

      if (!beatModelA || !beatModelB) {
        setLivePhase({ barBeatA: barA, barBeatB: barB, deltaMs: 0, locked: false });
        return;
      }

      const masterModel = masterSlot === 'A' ? beatModelA : beatModelB;
      const followerModel = masterSlot === 'A' ? beatModelB : beatModelA;
      const masterSec = masterSlot === 'A' ? secA : secB;
      const followerSec = masterSlot === 'A' ? secB : secA;
      const followerEl = masterSlot === 'A' ? elB : elA;
      const masterEl = masterSlot === 'A' ? elA : elB;

      const deltaMs = computePhaseDeltaMs(
        masterModel,
        masterSec,
        followerModel,
        followerSec,
        ratePlan.effectiveBpm,
        ratePlan.multiplier
      );
      const locked = Math.abs(deltaMs) <= 18;

      // Gentle pitch-bend drift hold while both decks play in Auto Beatmatch
      if (autoBeatmatch && !masterEl.paused && !followerEl.paused) {
        if (Math.abs(deltaMs) > 20 && Math.abs(deltaMs) <= 180) {
          const trim = deltaMs > 0 ? 0.018 : -0.018;
          followerEl.playbackRate = Math.min(2.0, Math.max(0.5, ratePlan.targetRate + trim));
        } else {
          if (Math.abs(followerEl.playbackRate - ratePlan.targetRate) > 0.0005) {
            followerEl.playbackRate = ratePlan.targetRate;
          }
        }
      }

      setLivePhase({
        barBeatA: barA,
        barBeatB: barB,
        deltaMs,
        locked,
      });
    }, 90);

    return () => window.clearInterval(timer);
  }, [autoBeatmatch, beatModelA, beatModelB, masterSlot, ratePlan]);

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
      if (!src) {
        setter((prev) => ({
          ...prev,
          loading: false,
          error: 'Audio not attached',
        }));
        return;
      }

      if (el.src !== src.url) {
        el.src = src.url;
        await new Promise<void>((resolve) => {
          if (el.readyState >= 1) resolve();
          else {
            const onReady = () => {
              el.removeEventListener('loadedmetadata', onReady);
              resolve();
            };
            el.addEventListener('loadedmetadata', onReady);
          }
        });
      }

      setter((prev) => ({ ...prev, loading: false }));

      applyPitchLock(el, keyLock);

      // Preserve synced playbackRate cleanly after audio metadata loads
      const isFollower = slot !== masterSlot;
      el.playbackRate =
        autoBeatmatch && isFollower && beatModelA && beatModelB
          ? ratePlan.targetRate
          : 1;

      if (seekSec !== undefined) {
        el.currentTime = Math.max(0, seekSec);
      }

      if (autoPlay) {
        try {
          await el.play();
          setter((prev) => ({
            ...prev,
            playing: true,
            posMs: el.currentTime * 1000,
            error: '',
          }));
        } catch (err) {
          setter((prev) => ({
            ...prev,
            error: err instanceof Error ? err.message : 'Playback blocked',
          }));
        }
      }
    },
    [resolveAudioForTrack, keyLock, autoBeatmatch, masterSlot, beatModelA, beatModelB, ratePlan.targetRate]
  );

  // Sync external deck assignments
  useEffect(() => {
    void loadTrackIntoAudio('A', deckATrack);
  }, [deckATrack?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void loadTrackIntoAudio('B', deckBTrack);
  }, [deckBTrack?.id]); // eslint-disable-line react-hooks/exhaustive-deps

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
      const fallbackCues = fallback === 'A' ? ctx.cuesA : ctx.cuesB;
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
      </div>
    );
  };

  const bothLoaded = Boolean(beatModelA && beatModelB);

  return (
    <div className="mx-4 px-3 py-1.5 rounded-md bg-[#ffffff] dark:bg-[#161f2e] border border-[#d6deea] dark:border-slate-700 shadow-2xs shrink-0 space-y-1.5">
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
          {!collapsed && (
            <span className="text-[#4b586e] dark:text-slate-400 hidden lg:inline">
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

          <input
            type="range"
            min={0}
            max={100}
            value={crossfader}
            onDoubleClick={() => setCrossfader(50)}
            onChange={(e) => setCrossfader(Number(e.target.value))}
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
