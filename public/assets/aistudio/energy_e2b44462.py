"""Loudness/energy curve for a track, used to score Mixed In Key style cues.

Engine DJ's database holds no energy information, so the curve is measured
from the audio itself: the file is decoded in short windows and the RMS level
of each window is kept. That is enough to tell an intro from a drop and to give
each cue an energy level 1-8 the way Mixed In Key does.

Decoding uses ffmpeg, which ships with the app's build environment. If ffmpeg
is not available the function returns None and cues simply get a middle
energy - nothing breaks, the names/colours just stop varying.

Nothing is written: the audio is only read.
"""

import os
import shutil
import struct
import subprocess

HOP_SECONDS = 0.25          # one sample every 250 ms - plenty for 8-bar phrases
SAMPLE_RATE = 8000          # mono, 8 kHz is enough for a level curve


# Folders people commonly drop a copy of ffmpeg.exe into, checked in this
# order after PATH and the app's own folder.
_EXTRA_DIRS = [
    os.path.join(os.environ.get("LOCALAPPDATA") or "", "ffmpeg", "bin"),
    os.path.join(os.environ.get("LOCALAPPDATA") or "",
                 "Microsoft", "WindowsApps"),
    os.path.join(os.environ.get("ProgramFiles") or "", "ffmpeg", "bin"),
    r"C:\ffmpeg\bin",
    os.path.join(os.environ.get("APPDATA") or "", "AutoCueEngineDJ"),
]


_FOUND = []


def _ffmpeg():
    """The ffmpeg to decode with. The one shipped beside the app comes first
    (the installer puts ffmpeg.exe next to AutoCueEngineDJ.exe), then one the
    user pointed at, then PATH and the usual folders."""
    if _FOUND and os.path.isfile(_FOUND[0]):
        return _FOUND[0]
    import sys
    env = os.environ.get("AUTOCUE_FFMPEG")
    if env and os.path.isfile(env):
        _FOUND[:] = [env]
        return env
    folders = [os.path.dirname(os.path.abspath(sys.executable)),
               os.path.join(os.path.dirname(os.path.abspath(sys.executable)), "ffmpeg"),
               os.path.dirname(os.path.abspath(__file__)),
               os.path.join(os.path.dirname(os.path.abspath(__file__)), "ffmpeg")]
    if getattr(sys, "_MEIPASS", None):
        folders.insert(0, sys._MEIPASS)
    for folder in folders:
        cand = os.path.join(folder, "ffmpeg.exe")
        if os.path.isfile(cand):
            _FOUND[:] = [cand]
            return cand
    exe = shutil.which("ffmpeg")
    if exe:
        _FOUND[:] = [exe]
        return exe
    for folder in [d for d in _EXTRA_DIRS if d]:
        for name in ("ffmpeg.exe", "ffmpeg"):
            cand = os.path.join(folder, name)
            if os.path.isfile(cand):
                return cand
    return None


def sys_big_endian():
    import sys
    return sys.byteorder == "big"


def has_ffmpeg():
    return _ffmpeg() is not None


# One decode gives three level curves: the full mix, the bass (below 150 Hz -
# the kick and the bassline) and the highs (above 3 kHz - hats, claps,
# risers). Rhythm, loudness and timbre are the three things a switch point is
# heard in (Zehren, Alunno & Bientinesi, "Automatic Detection of Cue Points
# for DJ Mixing", 2020), and the bass band alone says whether the kick is in -
# which is what a DJ listens for at an intro, a breakdown and a drop.
_BANDS_FILTER = (
    "[0:a]aformat=sample_fmts=s16:channel_layouts=mono,aresample={sr},"
    "asplit=3[a][b][c];"
    "[b]lowpass=f=150,lowpass=f=150,aformat=sample_fmts=s16:channel_layouts=mono[lo];"
    "[c]highpass=f=3000,aformat=sample_fmts=s16:channel_layouts=mono[hi];"
    "[a][lo][hi]join=inputs=3:channel_layout=3.0[out]")

# silence is anything below -60 dBFS (the threshold Mixxx uses for its first
# and last sound), in 16-bit sample units
SILENCE = int(32768 * 0.001)

_BANDS = {}          # path -> {"hop", "full", "low", "high", "first", "last"}


def _run(cmd):
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        proc = subprocess.run(cmd, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, timeout=600,
                              creationflags=flags)
    except (OSError, subprocess.SubprocessError):
        return b""
    return proc.stdout or b""


def _rms_windows(pcm, n):
    """RMS of every n-sample window, first sample to last."""
    import math
    import operator
    if hasattr(math, "sumprod"):                 # Python 3.12+: done in C
        def sq(c):
            return math.sumprod(c, c)
    else:
        def sq(c):
            return sum(map(operator.mul, c, c))
    rms = []
    for i in range(0, len(pcm), n):
        chunk = pcm[i:i + n]
        if len(chunk) < n // 4:
            break
        rms.append((sq(chunk) / len(chunk)) ** 0.5)
    return rms


def _sound_edges(pcm, n, count):
    """First and last window holding a sample above -60 dBFS.

    Scans in from each end and stops at the first sound, so only the silent
    edges are walked (the same test Mixxx uses for its first and last sound).
    """
    def loud(w):
        chunk = pcm[w * n:(w + 1) * n]
        return bool(chunk) and max(max(chunk), -min(chunk)) >= SILENCE
    first = next((w for w in range(count) if loud(w)), 0)
    last = next((w for w in range(count - 1, first - 1, -1) if loud(w)),
                count - 1)
    return first, last


def read_bands(path, hop=HOP_SECONDS, sample_rate=SAMPLE_RATE):
    """Decode a track once into full / bass / high level curves.

    Returns {"hop": seconds per value, "full": [...], "low": [...],
    "high": [...], "first": first sound (s), "last": last sound (s)} with raw
    RMS levels, or None if the file cannot be read. The whole file is read,
    start to finish.
    """
    exe = _ffmpeg()
    if not exe or not os.path.isfile(path):
        return None
    import array
    n = int(sample_rate * hop)
    if n < 2:
        return None
    raw = _run([exe, "-v", "quiet", "-i", path, "-filter_complex",
                _BANDS_FILTER.format(sr=sample_rate), "-map", "[out]",
                "-f", "s16le", "-"])
    channels = 3
    if not raw:
        # an unusual file the band filters refuse: plain mono still works
        raw = _run([exe, "-v", "quiet", "-i", path, "-ac", "1",
                    "-ar", str(sample_rate), "-f", "s16le", "-"])
        channels = 1
    if not raw:
        return None
    pcm = array.array("h")
    pcm.frombytes(raw[:len(raw) - (len(raw) % (2 * channels))])
    if sys_big_endian():
        pcm.byteswap()
    mono = pcm[0::channels]
    full = _rms_windows(mono, n)
    if not full or max(full) <= 0:
        return None
    if channels == 3:
        low = _rms_windows(pcm[1::channels], n)
        high = _rms_windows(pcm[2::channels], n)
    else:
        low, high = [], []
    w0, w1 = _sound_edges(mono, n, len(full))
    return {"hop": hop, "full": full, "low": low, "high": high,
            "first": w0 * hop, "last": (w1 + 1) * hop}


def energy_curve(path, hop=HOP_SECONDS, sample_rate=SAMPLE_RATE):
    """Return [(seconds, level 0..1)] for a track, or None if it cannot be read.

    level is the RMS of that window, scaled so the track's loudest window is
    1.0 - so the curve is comparable within a track, which is all cue scoring
    needs. The bass and high curves from the same decode are kept for
    bands_for_track().
    """
    bands = read_bands(path, hop, sample_rate)
    if not bands:
        return None
    # keep the last few only: the cues are made right after the read
    while len(_BANDS) >= 8:
        _BANDS.pop(next(iter(_BANDS)))
    _BANDS[path] = bands
    peak = max(bands["full"])
    return [(i * hop, min(1.0, v / peak)) for i, v in enumerate(bands["full"])]


def bands_for_track(path):
    """The band curves read with the last energy_curve() of this path."""
    return _BANDS.get(path)


def curve_for_track(path, cache=None):
    """energy_curve with an optional dict cache keyed by path."""
    if cache is not None and path in cache:
        # the bands live in a small cache of their own; put them back, or a
        # second run over the same tracks would lose the bass/high analysis
        bands = cache.get(("bands", path))
        if bands and path not in _BANDS:
            while len(_BANDS) >= 8:
                _BANDS.pop(next(iter(_BANDS)))
            _BANDS[path] = bands
        return cache[path]
    curve = energy_curve(path)
    if cache is not None:
        cache[path] = curve
        if path in _BANDS:
            cache[("bands", path)] = _BANDS[path]
    return curve
