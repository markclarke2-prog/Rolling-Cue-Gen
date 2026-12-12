import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Disc3, Pause, Play, SlidersHorizontal, Square, X } from 'lucide-react';
import { argbHex } from '../core/autocue';
import { EngineLibrary, TrackRow } from '../core/engineLib';
import {
  camelotRelation,
  fmtTime,
  keyName,
  trackCuePreview,
} from '../core/planRunner';

interface DeckRuntime {
  track: TrackRow | null;
  playing: boolean;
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
}

const EMPTY_RUNTIME: DeckRuntime = {
  track: null,
  playing: false,
  posMs: 0,
  lenMs: 0,
  error: '',
};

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
}) => {
  const audioARef = useRef<HTMLAudioElement | null>(null);
  const audioBRef = useRef<HTMLAudioElement | null>(null);
  const [crossfader, setCrossfader] = useState<number>(50);
  const [deckA, setDeckA] = useState<DeckRuntime>(EMPTY_RUNTIME);
  const [deckB, setDeckB] = useState<DeckRuntime>(EMPTY_RUNTIME);

  // Create & clean up isolated dual-deck audio elements
  useEffect(() => {
    const elA = new Audio();
    const elB = new Audio();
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
        setter(EMPTY_RUNTIME);
        return;
      }

      const estLenMs =
        (track.length > 1e5 ? track.length / 1e7 : track.length || 0) * 1000;

      setter((prev) => ({
        ...prev,
        track,
        playing: false,
        posMs: 0,
        lenMs: estLenMs,
        error: '',
      }));

      const src = await resolveAudioForTrack(track);
      if (!src) {
        setter((prev) => ({
          ...prev,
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
    [resolveAudioForTrack]
  );

  // Sync external deck assignments
  useEffect(() => {
    void loadTrackIntoAudio('A', deckATrack);
  }, [deckATrack?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void loadTrackIntoAudio('B', deckBTrack);
  }, [deckBTrack?.id]); // eslint-disable-line react-hooks/exhaustive-deps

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
    } else {
      try {
        await el.play();
        setter((p) => ({ ...p, playing: true, error: '' }));
      } catch (e) {
        setter((p) => ({
          ...p,
          error: e instanceof Error ? e.message : 'Audio not attached',
        }));
      }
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

  const jumpDeckCue = async (slot: 'A' | 'B', sec: number, label: string) => {
    const rt = slot === 'A' ? deckA : deckB;
    if (!rt.track) return;
    await loadTrackIntoAudio(slot, rt.track, sec, true);
    onStatus(`Deck ${slot}: auditioning cue "${label}" (${fmtTime(sec * 1000)})`);
  };

  const cuesA = useMemo(
    () => (deckA.track && lib ? trackCuePreview(lib, deckA.track).cues : []),
    [lib, deckA.track]
  );
  const cuesB = useMemo(
    () => (deckB.track && lib ? trackCuePreview(lib, deckB.track).cues : []),
    [lib, deckB.track]
  );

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
    const accentHex = isA ? '#0891b2' : '#059669';
    const borderCls = isA ? 'border-[#bae6fd]' : 'border-[#a7f3d0]';
    const badgeCls = isA
      ? 'bg-[#e0f2fe] text-[#0c4a6e] border-[#7dd3fc]'
      : 'bg-[#d1fae5] text-[#065f46] border-[#6ee7b7]';
    const elRef = isA ? audioARef : audioBRef;
    const setter = isA ? setDeckA : setDeckB;

    return (
      <div
        className={`flex-1 min-w-0 rounded border ${borderCls} bg-[#f8fafc] px-2.5 py-2 flex flex-col gap-1.5`}
      >
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`px-1.5 py-0.5 rounded border text-[10.5px] font-bold font-mono-num shrink-0 ${badgeCls}`}
            >
              DECK {slot}
            </span>
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold text-[#141b26] truncate">
                {rt.track ? rt.track.title || rt.track.filename : 'Empty deck'}
              </div>
              <div className="text-[11px] text-[#4b586e] truncate">
                {rt.track ? (
                  <>
                    {rt.track.artist || 'Unknown artist'}
                    {rt.track.bpmAnalyzed ? (
                      <span className="font-mono-num ml-1.5 text-[#141b26]">
                        · {rt.track.bpmAnalyzed.toFixed(1)} BPM
                      </span>
                    ) : null}
                    {keyName(rt.track.key) ? (
                      <span className="font-mono-num ml-1.5 text-[#0891b2] font-semibold">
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

          <button
            type="button"
            disabled={!selectedTrack}
            onClick={onLoadSelected}
            title="Load currently selected track into this deck"
            className="px-2 py-0.5 rounded bg-[#ffffff] hover:bg-[#eef2f7] border border-[#cbd5e1] text-[11px] font-medium text-[#141b26] disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
          >
            Load Selected
          </button>
        </div>

        {/* Transport & Seek */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!rt.track}
            onClick={() => void toggleDeckPlay(slot)}
            className="w-7 h-6 rounded flex items-center justify-center text-white cursor-pointer disabled:opacity-40 shrink-0"
            style={{ backgroundColor: accentHex }}
            title={rt.playing ? `Pause Deck ${slot}` : `Play Deck ${slot}`}
          >
            {rt.playing ? <Pause size={12} /> : <Play size={12} />}
          </button>
          <button
            type="button"
            disabled={!rt.track}
            onClick={() => stopDeck(slot)}
            className="w-6 h-6 rounded bg-[#ffffff] hover:bg-[#eef2f7] border border-[#cbd5e1] text-[#141b26] flex items-center justify-center cursor-pointer disabled:opacity-40 shrink-0"
            title={`Stop Deck ${slot}`}
          >
            <Square size={10} />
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
          <span className="font-mono-num text-[11px] text-[#4b586e] w-[78px] text-right shrink-0">
            {fmtTime(rt.posMs)} / {fmtTime(rt.lenMs)}
          </span>
        </div>

        {/* Hot Cue Jump Strip */}
        <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
          {rt.error ? (
            <span className="text-[11px] text-[#dc2626]">{rt.error}</span>
          ) : cues.length === 0 ? (
            <span className="text-[11px] text-[#64748b]">
              {rt.track ? 'No hot cues on this deck yet' : 'Load a track to audition hot cues'}
            </span>
          ) : (
            cues.slice(0, 6).map(([label, secs, rgba], idx) => (
              <button
                key={`${label}-${idx}`}
                type="button"
                onClick={() => void jumpDeckCue(slot, secs, label || `Cue ${idx + 1}`)}
                title={`Jump Deck ${slot} to "${label || `Cue ${idx + 1}`}" (${fmtTime(secs * 1000)})`}
                className="px-1.5 py-0.5 rounded bg-[#ffffff] hover:bg-[#eef2f7] border border-[#cbd5e1] text-[10.5px] font-medium text-[#141b26] flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <span
                  className="inline-block w-2 h-2 rounded-[2px] shrink-0"
                  style={{ backgroundColor: argbHex(rgba) }}
                />
                <span className="truncate max-w-[78px]">{label || `C${idx + 1}`}</span>
              </button>
            ))
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="mx-4 px-3 py-2 rounded-md bg-[#ffffff] border border-[#d6deea] shadow-2xs shrink-0 space-y-2">
      <div className="flex items-center justify-between gap-2 text-[11.5px]">
        <div className="flex items-center gap-2">
          <Disc3 size={14} className="text-[#0891b2]" />
          <span className="font-semibold uppercase tracking-wider text-[#0891b2]">
            Dual Deck Transition Audition
          </span>
          <span className="text-[#4b586e] hidden sm:inline">
            Cue Deck A Mix-Out &amp; Deck B Mix-In side-by-side before your gig
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="px-2 py-0.5 rounded bg-[#f8fafc] hover:bg-[#eef2f7] border border-[#cbd5e1] text-[#4b586e] hover:text-[#141b26] flex items-center gap-1 cursor-pointer"
        >
          <X size={12} />
          Single Deck
        </button>
      </div>

      <div className="flex flex-col md:flex-row items-stretch gap-2.5">
        {renderDeck('A', deckA, cuesA, () => {
          if (selectedTrack) onAssignDeckA(selectedTrack);
        })}

        {/* Center Crossfader & Compatibility Bridge */}
        <div className="md:w-[168px] shrink-0 rounded border border-[#e2e8f0] bg-[#f8fafc] px-2.5 py-2 flex flex-col items-center justify-between gap-1.5">
          <div className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[#4b586e]">
            <SlidersHorizontal size={11} />
            Crossfader
          </div>

          <input
            type="range"
            min={0}
            max={100}
            value={crossfader}
            onDoubleClick={() => setCrossfader(50)}
            onChange={(e) => setCrossfader(Number(e.target.value))}
            aria-label="Deck A to Deck B crossfader"
            title="Drag to blend Deck A and Deck B (double-click for 50/50 center)"
            className="rcg-crossfader w-full"
          />

          <div className="w-full flex items-center justify-between text-[10.5px] font-mono-num text-[#4b586e]">
            <button
              type="button"
              onClick={() => setCrossfader(0)}
              className="hover:text-[#0891b2] font-semibold cursor-pointer"
            >
              A {100 - crossfader}%
            </button>
            <button
              type="button"
              onClick={() => setCrossfader(50)}
              className="text-[#0891b2] hover:underline cursor-pointer"
            >
              50/50
            </button>
            <button
              type="button"
              onClick={() => setCrossfader(100)}
              className="hover:text-[#059669] font-semibold cursor-pointer"
            >
              B {crossfader}%
            </button>
          </div>

          {bridgeSummary ? (
            <div className="text-center text-[10.5px] font-mono-num leading-tight">
              <div
                className={
                  bridgeSummary.harmonic
                    ? 'text-[#059669] font-semibold'
                    : 'text-[#64748b]'
                }
              >
                {bridgeSummary.keyRel}
              </div>
              {bridgeSummary.bpmDiff && (
                <div className="text-[#4b586e]">{bridgeSummary.bpmDiff} BPM</div>
              )}
            </div>
          ) : (
            <div className="text-[10.5px] text-[#64748b] text-center">
              Load Deck A &amp; B
            </div>
          )}
        </div>

        {renderDeck('B', deckB, cuesB, () => {
          if (selectedTrack) onAssignDeckB(selectedTrack);
        })}
      </div>
    </div>
  );
};
