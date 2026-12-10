"""Mixed In Key 11 style cue-point generation for Engine DJ.

What this follows from Mixed In Key 11's own documentation:

* Mixed In Key places **up to 8 editable cue points** on the first beat, the
  beginning of the verse and the beginning of the chorus
  (mixedinkey.com/integration/introduction/), i.e. on phrase starts.
* Every cue point gets **its own energy level** (1-8), separate from the
  track's overall energy (mganss/CueGen README: "Mixed in Key detects up to 8
  cue points for each track. Each of the cue points gets assigned an energy
  level"). CueGen uses that to name cues "Energy #" and colour them by energy.
* Cues are aligned to the beat grid / bar, so a cue lands on a downbeat
  ("Snap cue points to the current playback location"; MIK needs the beat grid
  to "place Cue Points correctly").

Where a track has no analysed energy curve (Engine DJ does not store one), the
per-cue energy here is estimated from the loudness of the audio around each
cue - see energy.py. Cues are placed on the beat grid, at phrase starts,
exactly like MIK's positions, and named/coloured by their energy.

This module is also where the "Mixed In Key 11" preset lives: a bundle of
settings that mimics MIK's defaults, so one click gives MIK-like results.
"""

from engine_lib import DEFAULT_COLOURS

BEATS_PER_BAR = 4
MAX_CUES = 8

# --------------------------------------------------------------- settings

DEFAULTS = {
    # "mik"      - Mixed In Key 11 style (phrase starts, energy names/colours)
    # "phrases"  - plain one-cue-every-N-bars
    # "thirds"   - 8 cues evenly across the track
    # "intro_outro" - fixed positions through the track
    "mode": "mik",
    "phrase_bars": 8,          # MIK mode: one candidate per 8-bar phrase
    "max_cues": 8,             # MIK allows up to 8
    "first_cue_on": "bar",     # "bar" = first beat of the track, "beat"
    "start_bar": 1,            # skip the first N-1 bars (e.g. 2 = start at bar 2)
    "snap": "bar",             # "bar" or "beat"
    "naming": "energy",        # "energy" -> "Energy 6", "cue" -> "Cue 1"
    "colour_by": "energy",     # "energy", "cue" or "fixed"
    "min_gap_bars": 4,         # never place cues closer than this
    "energy_weighted": True,   # prefer cues at energy changes / peaks
    "main_cue": "first",       # "first" cue or "start" of the track
}

# Energy 1..8 -> pad colour. Cool/low energy = blue..green, hot/high = red.
ENERGY_COLOURS = [
    (0xFF, 0x1E, 0x88, 0xE5),   # 1  blue
    (0xFF, 0x00, 0xA8, 0xB1),   # 2  teal
    (0xFF, 0x20, 0xC6, 0x7C),   # 3  green
    (0xFF, 0x86, 0xC6, 0x4B),   # 4  light green
    (0xFF, 0xEA, 0xC5, 0x32),   # 5  yellow
    (0xFF, 0xEA, 0x8F, 0x32),   # 6  orange
    (0xFF, 0xB8, 0x55, 0xBF),   # 7  pink
    (0xFF, 0xBA, 0x2A, 0x41),   # 8  red
]

# Engine DJ's own eight pad colours (RGBA), the order the app uses by default.
ENGINE_COLOURS = [
    (0xFF, 0xEA, 0xC5, 0x32),   # 1  yellow
    (0xFF, 0xEA, 0x8F, 0x32),   # 2  orange
    (0xFF, 0xB8, 0x55, 0xBF),   # 3  pink
    (0xFF, 0xBA, 0x2A, 0x41),   # 4  red
    (0xFF, 0x86, 0xC6, 0x4B),   # 5  light green
    (0xFF, 0x20, 0xC6, 0x7C),   # 6  green
    (0xFF, 0x00, 0xA8, 0xB1),   # 7  teal
    (0xFF, 0x15, 0x8E, 0xE2),   # 8  blue
]


# Section -> pad colour for the "Song Structure" preset. Every section has its
# own hue so a glance at the track list says what the cue marks: cool blue for
# the intro, green for the groove, red-orange for the drop, gold for a chorus.
SECTION_COLOURS = {
    "Intro":      (0xFF, 0x1E, 0x88, 0xE5),   # blue
    "Build":      (0xFF, 0xEA, 0xC5, 0x32),   # yellow
    "Drop":       (0xFF, 0xE5, 0x3A, 0x2E),   # red
    "Groove":     (0xFF, 0x2E, 0xC4, 0x4B),   # green
    "Breakdown":  (0xFF, 0xEA, 0x8F, 0x32),   # orange
    "Chorus":     (0xFF, 0xF2, 0xC4, 0x1E),   # gold
    "Outro":      (0xFF, 0xA0, 0x55, 0xBF),   # purple
}
SECTION_FALLBACK = [(0xFF, 0x6B, 0x7A, 0x8F),   # Verse / other: slate
                    (0xFF, 0xB8, 0x55, 0xBF)]   # then pink
SECTION_ORDER = ["Intro", "Build", "Drop", "Groove", "Breakdown", "Chorus",
                 "Outro"]

# The six colour groups a DJ arrangement cue is named in: what its colour says
# about the moment. Engine DJ stores a colour as alpha, R, G, B.
GROUP_COLOURS = {
    "green":  (0xFF, 0x2E, 0xC4, 0x4B),   # mix-friendly
    "blue":   (0xFF, 0x1E, 0x88, 0xE5),   # groove
    "yellow": (0xFF, 0xEA, 0xC5, 0x32),   # build
    "red":    (0xFF, 0xE5, 0x3A, 0x2E),   # peak
    "orange": (0xFF, 0xEA, 0x8F, 0x32),   # dip
    "purple": (0xFF, 0xA0, 0x55, 0xBF),   # the end of the track
}


def section_colour(name):
    """RGBA pad colour for a section name (a numbered name still matches)."""
    base = (name or "").split()[0] if name else ""
    if base in SECTION_COLOURS:
        return SECTION_COLOURS[base]
    if (name or "").startswith("Verse"):
        return SECTION_FALLBACK[0]
    return SECTION_FALLBACK[1]


def hex_to_rgba(value, default=(0xFF, 0xEA, 0xC5, 0x32)):
    """'#ea8f32' (or 'ea8f32') -> (0xFF, 0xEA, 0x8F, 0x32); default when bad."""
    if not value:
        return tuple(default)
    v = str(value).strip().lstrip("#")
    if len(v) == 8:                       # rrggbbaa
        v = v[:6]
    if len(v) != 6:
        return tuple(default)
    try:
        r, g, b = int(v[0:2], 16), int(v[2:4], 16), int(v[4:6], 16)
    except ValueError:
        return tuple(default)
    return (0xFF, r, g, b)


def rgba_to_hex(rgba):
    """(0xFF, 0xEA, 0x8F, 0x32) -> '#ea8f32'."""
    rgba = tuple(rgba or ())
    if len(rgba) < 3:
        return "#eac532"
    if len(rgba) == 4:                    # alpha first, as Engine stores it
        rgba = rgba[1:]
    return "#%02x%02x%02x" % (rgba[0], rgba[1], rgba[2])


def colour_list(values):
    """The user's own pad colours as RGBA tuples ([] when they kept the defaults)."""
    out = []
    for i, v in enumerate(values or []):
        out.append(hex_to_rgba(v, ENGINE_COLOURS[i % len(ENGINE_COLOURS)]))
    return out


def colour_for(i, o, energy=None):
    """The colour pad `i` gets: the user's list, then the chosen scheme."""
    custom = o.get("cue_colours") or []
    # a per-function colour scheme (the DJ Arrangement pads) is not overridden
    # by the numbered pad colours set in Settings: those are one list for pads
    # 1-8, while these say what each moment is for
    if custom and o.get("colour_by") != "group":
        rgba = hex_to_rgba(custom[i % len(custom)],
                           ENGINE_COLOURS[i % len(ENGINE_COLOURS)])
        return bytes(rgba)
    scheme = o.get("colour_by") or "cue"
    if scheme == "energy":
        e = energy if energy else 5
        return bytes(ENERGY_COLOURS[max(1, min(8, int(e))) - 1])
    if scheme == "section":
        return bytes(section_colour(o.get("_section")))
    if scheme == "group":
        return bytes(GROUP_COLOURS.get(o.get("_group"), GROUP_COLOURS["blue"]))
    return bytes(DEFAULT_COLOURS[i % len(DEFAULT_COLOURS)])


def cue_label(i, o, energy=None):
    """The name pad `i` gets: the user's own labels, else "<prefix> <energy>".

    The prefix is the "Name cues" setting: "Energy" gives "Energy 6",
    "Cue" gives "Cue 3". A prefix ending in a space, or one of a few symbols,
    is used as-is so "HC " gives "HC 3" and "+" gives "+++".
    """
    labels = o.get("cue_labels") or []
    if i < len(labels):
        text = str(labels[i]).strip()
        if text:
            return text
    prefix = (o.get("cue_prefix") or "Energy").strip() or "Cue"
    if not prefix[-1].isalnum():
        return (prefix * (i + 1))[:40]
    if energy and prefix.lower().startswith("energy"):
        n = int(energy)
    else:
        n = i + 1
    return ("%s %d" % (prefix, n))[:40]


# The Mixed In Key 11 preset - what the "Mixed In Key 11" button in Settings sets.
MIK_PRESET = {
    "mode": "mik",
    "phrase_bars": 8,
    "max_cues": 8,
    "first_cue_on": "bar",
    "start_bar": 1,
    "snap": "bar",
    "naming": "energy",
    "colour_by": "energy",
    "min_gap_bars": 4,
    "energy_weighted": True,
    "main_cue": "first",
}


# ------------------------------------------------------------------- grid

def grid_origin(beat):
    """Sample position of beat 0 on the grid (often slightly below zero)."""
    grid = beat.get("grid") or []
    if len(grid) < 2:
        return 0.0
    (p0, b0), (p1, b1) = grid[0], grid[-1]
    if b1 == b0:
        return 0.0
    step = (p1 - p0) / float(b1 - b0)
    return p0 + (0 - b0) * step


def _beat_times(beat):
    """Return list of (sample_pos, beat_index) for every beat in the grid."""
    grid = beat["grid"]
    if len(grid) < 2:
        return []
    (p0, b0), (p1, b1) = grid[0], grid[-1]
    if b1 == b0:
        return []
    step = (p1 - p0) / float(b1 - b0)          # samples per beat
    out = []
    b = 0                                      # first beat of the track
    pos = p0 + (b - b0) * step
    end = beat["length"] or p1
    while pos < end and len(out) < 200000:
        out.append((pos, b))
        b += 1
        pos = p0 + (b - b0) * step
    return out


def _snap(pos, step, unit, origin=0.0):
    """Snap a sample position onto the beat grid.

    `origin` is where beat 0 of the grid actually sits in the track (Engine DJ
    often puts it slightly before the first sample, so a track can start a
    fraction of a beat in). Snapping to origin + n*step keeps every cue on the
    grid's own line, which rounding a samples-per-beat figure does not: at
    132 BPM a beat is 20045.45 samples, and snapping to the plain step drifts
    a sample or two every bar - audible on a loud system.
    """
    step = float(step)
    if step <= 0:
        return pos
    unit_beats = 1 if unit == "beat" else BEATS_PER_BAR
    n = round((pos - origin) / step)
    if unit_beats > 1:                     # land on a bar line of that grid
        n = round(n / unit_beats) * unit_beats
    # Engine DJ stores whole samples, and the two grid markers it keeps are
    # rounded to whole samples too, so a cue is placed exactly on the line
    # between them: origin + n * (p1-p0)/(b1-b0), rounded once, here. (Its
    # own bars sit up to 1/4000 of a beat off the exact beat at this BPM, which
    # is 5 samples - the width of one sample of the stored marker.)
    return float(round(origin + n * step, 3))


def _energy_of(samples, step, cue_pos):
    """Energy 1-8 at a cue position, from the sampled loudness curve.

    `samples` is a list of (pos, level 0..1) covering the whole track. The
    energy of a cue is the average level over the phrase that starts there,
    scaled to 1..8 - a loud, busy section scores high, a quiet intro low.
    """
    if not samples:
        return 5
    window = step * BEATS_PER_BAR * 8          # an 8-bar phrase
    vals = [lvl for pos, lvl in samples if cue_pos <= pos < cue_pos + window]
    if not vals:
        # last cue near the end: look backwards instead
        vals = [lvl for pos, lvl in samples if cue_pos - window <= pos <= cue_pos]
    if not vals:
        return 5
    avg = sum(vals) / len(vals)
    # spread this track's own cue levels over 1..8 so they actually differ:
    # rank this phrase against every phrase start in the track
    phrase_starts = [pos for pos, _lvl in samples]
    track_levels = []
    for pos in phrase_starts[::max(1, int(step * BEATS_PER_BAR * 8 /
                                        max(1e-6, samples[1][0] - samples[0][0])))]:
        seg = [lvl for p, lvl in samples if pos <= p < pos + window]
        if seg:
            track_levels.append(sum(seg) / len(seg))
    if len(track_levels) < 2:
        return 5
    below = sum(1 for lvl in track_levels if lvl < avg)
    frac = below / float(len(track_levels) - 1)
    return max(1, min(8, int(round(1 + frac * 7))))


# --------------------------------------------------------------- generate

def generate_cues(beat, mode="phrases", phrase_bars=8, count=8,
                  start_beat=0, min_gap_bars=1, samples=None, opts=None,
                  bands=None):
    """Return a list of cue dicts suitable for encode_quick_cues.

    mode:
      "mik"         - Mixed In Key 11 style: phrase starts, energy names/colours
      "phrases"     - one cue every `phrase_bars` bars
      "thirds"      - evenly spaced cues across the playable track
      "intro_outro" - intro, first drop estimate, midpoint, outro, fillers

    `samples` (optional) is [(pos, level 0..1)] used to estimate each cue's
    energy; without it every cue gets the middle energy (5).
    `opts` overrides the MIK settings (see DEFAULTS).
    """
    mode = mode or DEFAULTS["mode"]
    o = effective_opts(mode, opts)
    # only a preset changes the placement engine; the plain modes keep theirs
    if preset_for_mode(mode):
        mode = o["mode"]

    beats = _beat_times(beat)
    if not beats:
        return []
    step = beats[1][0] - beats[0][0] if len(beats) > 1 else 0.0
    if step <= 0:
        return []
    origin = grid_origin(beat)

    positions = []
    if mode == "thirds":
        total = len(beats)
        n = max(1, count)
        for i in range(n):
            idx = min(int(round(total * (i + 0.5) / n)), total - 1)
            positions.append(beats[idx][0])
    elif mode == "intro_outro":
        total = len(beats)
        idxs = [0, int(total * 0.10), int(total * 0.25), int(total * 0.50),
                int(total * 0.65), int(total * 0.80), int(total * 0.92)]
        positions = [beats[min(i, total - 1)][0] for i in idxs[:count]]
    elif mode == "structure":
        return _structure_cues(beat, samples, o, step, origin)
    elif mode == "arrangement":
        return _arrangement_cues(beat, samples, o, step, origin, bands)
    elif mode == "template":
        tpl = _template_cues(beat, samples, o)
        if not tpl:
            return []
        max_cues = max(1, min(MAX_CUES, int(o["max_cues"])))
        out = []
        for i, c in enumerate(tpl[:max_cues]):
            energy = _energy_of(samples or [], step, c["pos"])
            out.append({
                "label": cue_label(i, o, energy) if o.get("cue_labels") else c["label"],
                "pos": float(_snap(c["pos"], step, o["snap"], origin)),
                "colour": colour_for(i, o, energy),
                "energy": energy,
            })
        # enforce the minimum gap, in template order
        gap = o["min_gap_bars"] * BEATS_PER_BAR * step
        kept = []
        for c in out:
            if not kept or abs(c["pos"] - kept[-1]["pos"]) >= gap - 1e-6:
                kept.append(c)
        return kept
    elif mode == "mik":
        positions = _mik_positions(beats, step, o, samples)
    else:  # phrases
        per = BEATS_PER_BAR * phrase_bars
        idxs = list(range(start_beat, len(beats), per))[:count]
        positions = [beats[i][0] for i in idxs]

    # snap every cue onto the grid, then enforce the minimum gap
    unit = o["snap"] if mode == "mik" else "beat"
    positions = [_snap(p, step, unit, origin) for p in positions]
    gap = (o["min_gap_bars"] if mode == "mik" else min_gap_bars) * BEATS_PER_BAR * step
    filtered = []
    for p in sorted(positions):
        if not filtered or (p - filtered[-1]) >= gap - 1e-6:
            filtered.append(p)

    max_cues = int(o["max_cues"]) if mode == "mik" else count
    filtered = filtered[:max(1, min(MAX_CUES, max_cues))]

    cues = []
    for i, pos in enumerate(filtered):
        energy = _energy_of(samples or [], step, pos)
        cues.append({
            "label": cue_label(i, o, energy),
            "pos": float(round(pos)),
            "colour": colour_for(i, o, energy),
            "energy": energy,
        })
    return cues


def _mik_positions(beats, step, o, samples):
    """Candidate cue positions the way Mixed In Key picks them.

    One candidate per phrase (8 bars by default), starting on the first bar of
    the track. When energy weighting is on, the candidates are ranked by how
    much the track's energy rises at them, so the biggest moments get cues
    first, then the list is put back in playing order.
    """
    per = BEATS_PER_BAR * max(1, int(o["phrase_bars"]))
    first = max(0, (int(o["start_bar"]) - 1) * BEATS_PER_BAR)
    if o["first_cue_on"] == "bar":
        first = first - (first % BEATS_PER_BAR)

    candidates = list(range(first, len(beats), per))
    if not candidates:
        candidates = [0]

    max_cues = max(1, min(MAX_CUES, int(o["max_cues"])))
    if not o["energy_weighted"] or not samples or len(candidates) <= max_cues:
        return [beats[i][0] for i in candidates[:max_cues]]

    # Score each candidate: how much louder its phrase is than the one before.
    # Candidates are then picked alternatingly from the start and the end of
    # the track (first, last, second, next to last, ...) and, among those, the
    # biggest energy rises are kept - the same "start and end" idea CueGen
    # documents for Mixed In Key cue points.
    window = step * BEATS_PER_BAR * max(1, int(o["phrase_bars"]))
    scores = {}
    for idx in candidates:
        pos = beats[idx][0]
        here = _mean_level(samples, pos, pos + window)
        before = _mean_level(samples, pos - window, pos)
        scores[idx] = here - before * 0.5

    order = []
    lo, hi = 0, len(candidates) - 1
    while lo <= hi and len(order) < len(candidates):
        order.append(candidates[lo])
        lo += 1
        if lo <= hi:
            order.append(candidates[hi])
            hi -= 1

    # keep the strongest half of the early picks, the strongest half of the
    # late picks, so a set of cues covers intro and outro without gaps
    half = max(1, max_cues // 2)
    first_half = order[:len(order) // 2] or order
    second_half = order[len(order) // 2:] or []
    keep = (sorted(sorted(first_half, key=lambda i: -scores[i])[:half]) +
            sorted(sorted(second_half, key=lambda i: -scores[i])[:max_cues - half]))
    keep = sorted(set(keep))[:max_cues]
    return [beats[i][0] for i in keep]


def _mean_level(samples, lo, hi):
    vals = [lvl for pos, lvl in samples if lo <= pos < hi]
    return sum(vals) / len(vals) if vals else 0.0


def main_cue_from(beat, cues=None, mode="start"):
    """Main cue: the start of the track, or the first cue (MIK-style)."""
    if mode == "first" and cues:
        return float(round(cues[0]["pos"]))
    beats = _beat_times(beat)
    if not beats:
        return -1.0
    return float(round(beats[0][0]))


# =====================================================================
# DJ software presets
# =====================================================================
# Each preset is a starting point modelled on how that software places cues.
# Where a vendor does not publish its algorithm, the preset is the documented
# behaviour (counts, names, what gets marked) with the placement done by this
# app's anchor engine - noted in "note" and in the README.
#
# Cue templates are placed relative to anchors found in the audio: start, drop,
# breakdown, second drop and fade-out, with per-cue beat offsets.

PRESETS = {
    # rekordbox 7: CUE Analysis (auto) sets hot cues from phrase analysis -
    # intro, verse, chorus, outro - with up to 8 hot cues (16 in performance).
    "rekordbox": {
        "mode": "rekordbox",
        "label": "rekordbox 7 (CUE Analysis)",
        "opts": {
            "mode": "template",
            "max_cues": 8,
            "snap": "bar",
            "min_gap_bars": 2,
            "naming": "labels",
            "colour_by": "cue",
            "main_cue": "start",
            "breakdown_min_bars": 16,
            "energy_weighted": True,
            "template": [
                {"label": "Intro", "anchor": "start", "beats": 0},
                {"label": "Verse", "anchor": "drop", "beats": -32},
                {"label": "Chorus", "anchor": "drop", "beats": 0},
                {"label": "Break", "anchor": "breakdown", "beats": 0},
                {"label": "Chorus 2", "anchor": "drop2", "beats": 0},
                {"label": "Outro", "anchor": "fade", "beats": 0},
            ],
        },
        "note": "hot cues on phrase boundaries: intro, verse, chorus, outro",
    },
    # Serato: no native drop detection; the common 8-pad layout is a cue on
    # the first beat plus cues on the phrase grid, counted in bars before the
    # drop ("Intro 16, Intro 8" style).
    "serato": {
        "mode": "serato",
        "label": "Serato DJ Pro (8-pad layout)",
        "opts": {
            "mode": "template",
            "max_cues": 8,
            "snap": "bar",
            "min_gap_bars": 2,
            "naming": "labels",
            "colour_by": "cue",
            "main_cue": "start",
            "breakdown_min_bars": 16,
            "energy_weighted": True,
            "template": [
                {"label": "Intro 16", "anchor": "drop", "beats": -64},
                {"label": "Intro 8", "anchor": "drop", "beats": -32},
                {"label": "Drop", "anchor": "drop", "beats": 0},
                {"label": "Break", "anchor": "breakdown", "beats": 0},
                {"label": "Drop 2", "anchor": "drop2", "beats": 0},
                {"label": "Mix Out", "anchor": "fade", "beats": -32},
            ],
        },
        "note": "first-beat cue plus phrase cues counted in bars before the drop",
    },
    # djay Pro: automatic cues are built from the track's intro/outro and the
    # beat grid; this preset marks start, 8 bars before the drop, the drop,
    # the second drop and the outro.
    "djay": {
        "mode": "djay",
        "label": "djay Pro (intro / drop / outro)",
        "opts": {
            "mode": "template",
            "max_cues": 6,
            "snap": "bar",
            "min_gap_bars": 2,
            "naming": "labels",
            "colour_by": "cue",
            "main_cue": "start",
            "breakdown_min_bars": 16,
            "energy_weighted": True,
            "template": [
                {"label": "Intro", "anchor": "start", "beats": 0},
                {"label": "Build", "anchor": "drop", "beats": -32},
                {"label": "Drop", "anchor": "drop", "beats": 0},
                {"label": "Drop 2", "anchor": "drop2", "beats": 0},
                {"label": "Outro", "anchor": "fade", "beats": 0},
            ],
        },
        "note": "intro, build, drop, second drop, outro",
    },
    # Engine DJ: hot cues only; this is the app's own default behaviour.
    "engine": {
        "mode": "engine",
        "label": "Engine DJ (8 pads, phrases)",
        "opts": {
            "mode": "phrases",
            "max_cues": 8,
            "snap": "bar",
            "min_gap_bars": 4,
            "naming": "cue",
            "colour_by": "cue",
            "main_cue": "start",
        },
        "note": "one cue per 8-bar phrase, 8 pads",
    },
    # Song Structure: the whole track is sectioned from its measured loudness
    # - intro, build, drop, groove, breakdown, chorus, outro - and every
    # section start becomes a cue named after the section, in its own colour.
    # Unlike the templates above, this places a cue for each section found, in
    # track order, so the names follow what the track actually does.
    "structure": {
        "mode": "structure",
        "label": "Song Structure (intro, drop, groove, chorus...)",
        "opts": {
            "mode": "structure",
            "max_cues": 8,
            "snap": "bar",
            "min_gap_bars": 4,
            "naming": "labels",
            "colour_by": "section",
            "main_cue": "first",
            "structure_min_bars": 8,
            "structure_max_bars": 64,
            "breakdown_min_bars": 16,
        },
        "note": "one cue per section (intro, build, drop, groove, breakdown, "
                "chorus, outro), named and coloured by section",
    },
    # DJ Arrangement: the whole track, start to end, as eight pads named by
    # what each one is for in a live mix (TRACK START, BUILD-UP, DROP 1,
    # BREAKDOWN, FINAL CHORUS, MIX-OUT ...), coloured by function.
    "arrangement": {
        "mode": "arrangement",
        "label": "DJ Arrangement (named mix points)",
        "opts": {
            "mode": "arrangement",
            "max_cues": 8,
            "snap": "bar",
            "min_gap_bars": 4,
            "naming": "labels",
            "colour_by": "group",
            "main_cue": "first",
            "structure_min_bars": 8,
            "structure_max_bars": 64,
            "breakdown_min_bars": 16,
        },
        "note": "eight pads through the whole arrangement, named by function "
                "and coloured green/blue/yellow/red/orange/purple",
    },
    # Mixed In Key 11: phrase starts, energy names and colours.
    "mik": {
        "label": "Mixed In Key 11",
        "opts": dict(MIK_PRESET),
        "note": "phrase starts, Energy 1-8 names and colours",
    },
}


def preset_for_mode(mode):
    """The preset a mode name stands for (itself, or None for plain modes)."""
    if mode in PRESETS:
        return PRESETS[mode]
    return None


def effective_opts(mode, opts=None):
    """The settings that actually apply: the mode's preset, then overrides.

    Picking "rekordbox" in the mode box therefore uses rekordbox's template and
    spacing even if the stored settings were last changed for another preset.
    """
    o = dict(DEFAULTS)
    p = preset_for_mode(mode)
    if p:
        o.update(p["opts"])
    else:
        # plain modes keep plain cue names/colours unless the user set them
        o["naming"] = "cue"
        o["colour_by"] = "cue"
    if opts:
        o.update({k: v for k, v in opts.items() if v is not None})
    if p:
        # the preset's own placement engine and template win over settings left
        # from another preset; a template the user edited for this preset stays
        if opts and opts.get("template") and opts.get("preset") == mode:
            o["template"] = opts["template"]
        o["mode"] = p["opts"].get("mode", o["mode"])
    else:
        o["mode"] = mode
    return o


# --------------------------------------------------------------- anchors
#
# An anchor is a structural moment the presets hang cues off. They are found
# from the measured loudness curve (energy.py) plus the beat grid: a drop is
# where energy rises sharply after a quiet section, a breakdown is a long
# quiet stretch, the fade-out is where the level falls away at the end.

def find_anchors(beat, samples, breakdown_min_bars=16):
    """Return dict(anchor -> sample position) for start/drop/breakdown/
    drop2/fade. Missing anchors are simply absent from the dict."""
    beats = _beat_times(beat)
    if not beats:
        return {}
    step = beats[1][0] - beats[0][0] if len(beats) > 1 else 0.0
    if step <= 0:
        return {}
    bar = step * BEATS_PER_BAR
    total = beat["length"] or beats[-1][0]
    out = {"start": 0.0}
    if not samples:
        return out

    # level per bar, so everything below is in bars - which is what DJs count
    n_bars = int(total / bar)
    if n_bars < 8:
        return out
    levels = []
    for b in range(n_bars):
        lo, hi = b * bar, (b + 1) * bar
        vals = [lvl for pos, lvl in samples if lo <= pos < hi]
        levels.append(sum(vals) / len(vals) if vals else 0.0)

    def smoothed(i, w=2):
        seg = levels[max(0, i - w):i + w + 1]
        return sum(seg) / len(seg)

    # a drop: the smoothed level jumps by a good margin within one bar and the
    # bars before it were clearly quieter
    drops = []
    for i in range(4, n_bars - 4):
        before = smoothed(i - 3, 2)
        after = smoothed(i, 2)
        if after - before > 0.12 and after > 0.35:
            if drops and i - drops[-1] < 16:      # one drop per 16 bars
                if after > smoothed(drops[-1], 2):
                    drops[-1] = i
                continue
            drops.append(i)
    if drops:
        out["drop"] = drops[0] * bar
        if len(drops) > 1:
            out["drop2"] = drops[1] * bar

    # a breakdown: a long stretch well below the track's average
    min_bars = max(4, int(breakdown_min_bars))
    avg = sum(levels) / len(levels)
    quiet_from = None
    best = None
    for i, lvl in enumerate(levels):
        if lvl < avg * 0.55:
            if quiet_from is None:
                quiet_from = i
        else:
            if quiet_from is not None and i - quiet_from >= min_bars:
                if best is None or (i - quiet_from) > best[1] - best[0]:
                    best = (quiet_from, i)
            quiet_from = None
    if quiet_from is not None and n_bars - quiet_from >= min_bars:
        if best is None or (n_bars - quiet_from) > best[1] - best[0]:
            best = (quiet_from, n_bars)
    if best:
        out["breakdown"] = best[0] * bar

    # the fade-out: last bar where the level is still well above the floor
    floor = min(levels[-max(2, n_bars // 20):] or [0.0])
    fade = None
    for i in range(n_bars - 1, 0, -1):
        if levels[i] > max(0.15, floor + 0.1):
            fade = i
            break
    if fade is not None:
        out["fade"] = fade * bar
    return out


# ------------------------------------------------------------- structure
#
# "Song Structure" reads the track's measured loudness (energy.py) bar by bar
# and cuts it into sections the way a DJ hears them: a quiet opening is the
# intro, a rising stretch in front of a jump is the build, the jump is the
# drop, the steady loud stretch after it is the groove, a long quiet stretch
# is the breakdown, a loud returning stretch is a chorus, and the quiet tail
# is the outro. Every section boundary becomes a cue.
#
# This is a heuristic on loudness, not a trained model: it hears dynamics, so
# a section that changes instruments at the same volume reads as one section.

def _levels_per_bar(beat, samples):
    """Average loudness of each bar, plus the bar length in samples."""
    beats = _beat_times(beat)
    if len(beats) < 2 or not samples:
        return [], 0.0
    step = beats[1][0] - beats[0][0]
    bar = step * BEATS_PER_BAR
    total = beat["length"] or beats[-1][0]
    n_bars = int(total / bar)
    # bar b runs from the grid's beat 0 + b bars, so the loudness of "bar 16"
    # is the loudness of the bar a cue on bar 16 starts
    origin = beats[0][0]
    levels = []
    for b in range(n_bars):
        lo, hi = origin + b * bar, origin + (b + 1) * bar
        vals = [lvl for pos, lvl in samples if lo <= pos < hi]
        levels.append(sum(vals) / len(vals) if vals else 0.0)
    return levels, bar


def _median(values):
    s = sorted(values)
    if not s:
        return 0.0
    m = len(s) // 2
    return s[m] if len(s) % 2 else (s[m - 1] + s[m]) / 2.0


def _fallback_sections(beat, min_bars=8):
    """Sections from the beat grid alone, when the audio cannot be read.

    Without loudness nothing can be heard, so the track is laid out the way
    dance tracks usually run: a short intro, a build, the drop a phrase in,
    then a groove, a chorus and an outro. Positions are phrase-aligned, so
    every cue still lands on a bar line.
    """
    beats = _beat_times(beat)
    if len(beats) < 2:
        return []
    step = beats[1][0] - beats[0][0]
    bar = step * BEATS_PER_BAR
    total = beat["length"] or beats[-1][0]
    n_bars = int(total / bar)
    if n_bars < 16:
        return []
    phrase = 8
    plan = [("Intro", 0), ("Build", 8), ("Drop", 16),
            ("Groove", min(n_bars - 1, 48)), ("Chorus", min(n_bars - 1, 96)),
            ("Outro", min(n_bars - 1, 128))]
    out = []
    for label, b in plan:
        b = (b // phrase) * phrase
        if b >= n_bars or (out and b <= out[-1]["bar"]):
            continue
        out.append({"label": label, "bar": b, "pos": b * bar, "bars": 0})
    for k, s in enumerate(out):
        end = out[k + 1]["bar"] if k + 1 < len(out) else n_bars
        s["bars"] = end - s["bar"]
    return out


def detect_sections(beat, samples, min_bars=8, max_bars=64):
    """Split a track into labelled sections.

    Returns a list of dicts {"label", "pos", "bar", "bars"} in track order,
    where pos is a sample position on a bar line and bars is its length.
    An empty list means the audio could not be read.
    """
    levels, bar = _levels_per_bar(beat, samples)
    n = len(levels)
    if not bar or n < 4:
        return []
    min_bars = max(2, int(min_bars))
    max_bars = max(min_bars, int(max_bars))

    # smooth to three-bar blocks: single-bar noise is not a section change
    smooth = []
    for i in range(n):
        seg = levels[max(0, i - 1):min(n, i + 2)]
        smooth.append(sum(seg) / len(seg))
    avg = sum(smooth) / n
    loud = max(smooth)
    quiet = min(smooth)
    span = max(1e-6, loud - quiet)
    norm = [(v - quiet) / span for v in smooth]        # 0 quiet .. 1 loud

    # the loudness a track "sits at" - the median ignores intros and drops
    mid = _median(norm)
    low_cut = min(0.45, mid - 0.18)     # below this a bar is quiet
    high_cut = max(0.55, mid + 0.12)    # above this a bar is loud
    # how much this track moves at all: a steady-house track swings less than
    # a big-room one, so the jump that counts as a drop is scaled to it
    swings = [abs(norm[i + 1] - norm[i]) for i in range(n - 1)]
    typical = _median(swings)
    jump = max(0.16, min(0.30, typical * 4.5))

    # 1. a drop: a jump into a loud stretch, with clearly quieter bars before
    #    it. The track's opening does not count - a track that starts loud is
    #    not dropping into anything.
    drop = None
    for i in range(4, n - 2):
        before = sum(norm[max(0, i - 4):i]) / len(norm[max(0, i - 4):i])
        after = sum(norm[i:min(n, i + 4)]) / len(norm[i:min(n, i + 4)])
        if after - before >= jump and after >= high_cut and \
                before <= mid + 0.05:
            drop = i
            break

    # 2. the first bar the track is really going (for the intro's end)
    opening = None
    for i in range(n):
        if norm[i] >= max(0.5, mid):
            opening = i
            break

    # a drop starts where its climb began, not on the bar the level lands:
    # the rise into it is part of the drop for cueing purposes
    if drop is not None:
        j = drop
        while j > 1 and norm[j - 1] < norm[j] and norm[j - 1] <= mid + 0.05 \
                and drop - j < 16:
            j -= 1
        if j < drop:
            drop = j

    bounds = []          # (bar index, label)
    first_loud = drop if drop is not None else (opening or 0)

    # intro: from the start up to where the track opens out
    intro_end = first_loud
    if intro_end >= min_bars:
        bounds.append((0, "Intro"))

    # build: the rising run in the bars just before the drop
    build_start = None
    if drop is not None:
        run = 0
        i = drop - 1
        while i >= 1 and run < 32 and norm[i] < high_cut and \
                norm[i] >= norm[max(0, i - 1)] - 0.06:
            run += 1
            i -= 1
        build_start = drop - run
        if run >= min_bars and build_start > intro_end:
            bounds.append((build_start, "Build"))
            intro_end = build_start
            # trim the intro if the build started early in a long quiet opening
            if bounds and bounds[0][1] == "Intro" and \
                    build_start - 0 < min_bars:
                bounds.pop(0)
        bounds.append((drop, "Drop"))

    # 3. everything after the first drop: walk the track in loud / quiet runs
    start = (drop + 1) if drop is not None else first_loud
    sections = []
    i = start
    while i < n:
        is_quiet = norm[i] < low_cut
        j = i
        while j < n and (norm[j] < low_cut) == is_quiet:
            j += 1
        length = j - i
        # a run shorter than min_bars belongs with its neighbours
        if length < min_bars and sections:
            sections[-1]["bars"] += length
            i = j
            continue
        while length > max_bars:                 # split a very long stretch
            sections.append({"bar": i, "bars": max_bars, "quiet": is_quiet})
            i += max_bars
            length -= max_bars
        if length >= min_bars:
            sections.append({"bar": i, "bars": length, "quiet": is_quiet})
        i = j

    # 4. name the runs after the drop: a long quiet stretch is a breakdown, a
    #    long loud stretch is the groove the track rides on, a short one is a
    #    chorus (the hook), and the tail is the outro
    for k, s in enumerate(sections):
        last = k == len(sections) - 1
        if s["quiet"]:
            label = "Outro" if last else "Breakdown"
        elif last and s["bars"] < 16:
            label = "Outro"
        elif s["bars"] >= 24:
            label = "Groove"
        else:
            label = "Chorus"
        bounds.append((s["bar"], label))

    # 5. the tail is the outro when nothing else was called that: a track that
    #    ends quietly tails off, one that ends loud (a DJ edit) mixes out
    if bounds and bounds[-1][1] != "Outro":
        tail = n - min(n - bounds[-1][0], max(min_bars, n // 10))
        if n - tail >= min_bars and tail > bounds[-1][0]:
            bounds.append((tail, "Outro"))

    # two sections a bar or two apart are one section: keep the earlier one
    # (a drop is not followed by a "Groove" on the very next bar)
    merged = []
    for bar_i, label in sorted(bounds):
        if merged and bar_i - merged[-1][0] <= 4:
            continue
        merged.append((bar_i, label))
    bounds = merged

    # tidy: in order, no two labels in a row, no repeats beyond numbering
    out = []
    for bar_i, label in sorted(bounds):
        if out and out[-1]["label"] == label:
            continue
        out.append({"label": label, "bar": bar_i,
                    "pos": bar_i * bar,
                    "bars": 0})
    for k, s in enumerate(out):
        end = out[k + 1]["bar"] if k + 1 < len(out) else n
        s["bars"] = max(0, end - s["bar"])

    # number a label that comes back ("Drop 2", "Chorus 2")
    seen = {}
    for s in out:
        seen[s["label"]] = seen.get(s["label"], 0) + 1
        if seen[s["label"]] > 1:
            s["label"] = "%s %d" % (s["label"], seen[s["label"]])
    return out


def _structure_cues(beat, samples, o, step, origin):
    """Cues on every section start, named and coloured by section."""
    sections = detect_sections(beat, samples,
                               o.get("structure_min_bars", 8),
                               o.get("structure_max_bars", 64))
    # no audio to listen to (no ffmpeg, or the file is missing): lay the track
    # out by its phrase grid instead of giving up
    if not sections:
        sections = _fallback_sections(beat, o.get("structure_min_bars", 8))
    if not sections:
        return []
    max_cues = max(1, min(MAX_CUES, int(o.get("max_cues") or 8)))
    cues = []
    for s in sections:
        energy = _energy_of(samples or [], step, s["pos"])
        pad = dict(o)
        pad["_section"] = s["label"]
        cues.append({
            "label": (s["label"])[:40],
            "pos": float(_snap(s["pos"], step, o.get("snap") or "bar", origin)),
            "colour": colour_for(len(cues), pad, energy),
            "energy": energy,
            "section": s["label"],
        })
    # keep the strongest sections when there are more than there are pads:
    # the first cue always stays (it is where the track starts)
    if len(cues) > max_cues:
        rank = {"Drop": 0, "Intro": 1, "Outro": 2, "Chorus": 3, "Build": 4,
                "Breakdown": 5, "Groove": 6}
        keep = [cues[0]]
        rest = sorted(cues[1:],
                      key=lambda c: (rank.get(c["section"].split()[0], 9),
                                     c["pos"]))
        keep += rest[:max_cues - 1]
        cues = sorted(keep, key=lambda c: c["pos"])
    # never two cues on the same bar
    out = []
    for c in cues:
        if out and abs(c["pos"] - out[-1]["pos"]) < step * BEATS_PER_BAR / 2:
            continue
        out.append(c)
    return out


# ---------------------------------------------------------- arrangement
#
# Eight pads for a live mix, through the whole track. The sections found by
# detect_sections() say where the track changes; this turns them into the
# points a DJ actually plays from, named by what they are for and coloured by
# what they do:
#
#   1 TRACK START        green   the first beat - nothing before it
#   2 DJ FRIENDLY INTRO  green   the first bar the groove is solid
#   3 BUILD-UP START     yellow  where the run into the first peak begins
#   4 DROP 1             red     the first peak
#   5 BREAKDOWN START    orange  the dip after it
#   6 REBUILD SECTION    orange  the run out of the breakdown
#   7 LAST DROP          purple  the last peak
#   8 MIX-OUT START      purple  where the track can be mixed out of
#
# With a track that has no drop to hear, the middle pads follow the phrase
# grid instead (see _fallback_sections), so every track gets a full set.

# label, colour group, which section it belongs to, and where in it
ARRANGEMENT_PADS = [
    ("TRACK START", "green", "start", 0),
    ("DJ FRIENDLY INTRO", "green", "intro", "open"),
    ("BUILD-UP START", "yellow", "build", 0),
    ("DROP 1", "red", "drop", 0),
    ("BREAKDOWN START", "orange", "breakdown", 0),
    ("REBUILD SECTION", "orange", "rebuild", 0),
    ("LAST DROP", "purple", "drop_last", 0),
    ("MIX-OUT START", "purple", "outro", 0),
]


def _first_steady_bar(norm, start, end, mid):
    """First bar from `start` where the level holds near the track's own."""
    for i in range(max(0, start), min(len(norm), end)):
        if norm[i] >= mid - 0.05:
            return i
    return start


def arrangement_points(beat, samples, min_bars=8, max_bars=64, bands=None):
    """The eight mix points of a track: [(label, group, bar, section)].

    `bar` is a bar index from the grid, so the cue lands on a bar line.
    `bands` (energy.read_bands) adds the bass and high curves: the kick, the
    novelty boundaries and the phrase phase then decide the points (see
    structure.py); without them the loudness sections alone do.
    """
    sections = detect_sections(beat, samples, min_bars, max_bars)
    if not sections:
        sections = _fallback_sections(beat, min_bars)
    beats = _beat_times(beat)
    if not beats:
        return []
    step = beats[1][0] - beats[0][0]
    bar = step * BEATS_PER_BAR
    total = beat["length"] or beats[-1][0]
    n_bars = max(1, int(total / bar))
    # a sample or a loop has no arrangement to mark: eight named mix points
    # need at least 32 bars to stand apart
    if n_bars < 32:
        return []

    levels, _bar = _levels_per_bar(beat, samples)
    if levels:
        loud = max(levels) or 1.0
        norm = [v / loud for v in levels]
        mid = _median(norm)
    else:
        norm, mid = [], 0.5

    def bars_of(label):
        return [s for s in sections if s["label"].split()[0] == label]

    drops = bars_of("Drop")
    breakdowns = bars_of("Breakdown")
    chorus = bars_of("Chorus")
    builds = bars_of("Build")
    grooves = bars_of("Groove")
    intros = bars_of("Intro")
    outros = bars_of("Outro")

    found = {}          # key -> bar index

    # 1. the start
    found["start"] = 0

    # 2. the intro the DJ can mix over: the bar the track opens out. The
    #    intro section starts at bar 0 with the track; the pad goes a phrase
    #    in, where the beat is running and the mix is safe
    if intros and intros[0]["bars"] >= 8:
        found["intro"] = intros[0]["bar"] + min(8, intros[0]["bars"] - 4)
    elif norm:
        found["intro"] = _first_steady_bar(norm, 8, n_bars, mid)
    else:
        found["intro"] = 8

    # 3. the build into the first peak
    first_peak = drops[0]["bar"] if drops else None
    if builds:
        found["build"] = builds[0]["bar"]
    elif first_peak is not None:
        found["build"] = max(found["intro"] + min_bars, first_peak - 16)
    else:
        found["build"] = min(n_bars - 1, found["intro"] + 16)

    # 4. the first drop: the heard one, else the first loud section
    if first_peak is not None:
        found["drop"] = first_peak
    elif grooves:
        found["drop"] = grooves[0]["bar"]
    else:
        found["drop"] = min(n_bars - 1, found["build"] + 16)

    # 5. the dip after it
    after = [b["bar"] for b in breakdowns if b["bar"] > found["drop"]]
    if after:
        found["breakdown"] = after[0]
    else:
        found["breakdown"] = min(n_bars - 1, found["drop"] + 32)

    # 6. the rebuild out of the breakdown: a heard build, else the first
    #    loud section after the dip
    rebuild = [b["bar"] for b in builds if b["bar"] > found["breakdown"]]
    if rebuild:
        found["rebuild"] = rebuild[0]
    else:
        back = [b["bar"] for b in (drops + grooves + chorus)
                if b["bar"] > found["breakdown"]]
        found["rebuild"] = (back[0] if back
                            else min(n_bars - 1, found["breakdown"] + 16))

    # 7. the last peak. A peak right on the rebuild is the same moment, so
    #    the rebuild moves back a phrase to make room for it
    peaks = [b["bar"] for b in drops + chorus + grooves
             if b["bar"] > found["breakdown"]]
    if peaks:
        found["drop_last"] = peaks[-1]
        if found["rebuild"] >= found["drop_last"] - 8:
            found["rebuild"] = max(found["breakdown"] + 4,
                                   found["drop_last"] - 16)
    else:
        found["drop_last"] = found["rebuild"]

    # 8. the mix-out: the outro the audio shows, when it leaves a mix's worth
    #    of track after it; else 32 bars from the end, on a phrase line
    last_phrase = max(0, ((n_bars - 32) // 8) * 8)
    if outros and n_bars * 0.55 <= outros[-1]["bar"] <= n_bars - 16:
        found["outro"] = outros[-1]["bar"]
    else:
        found["outro"] = last_phrase

    # what the band analysis heard wins over the loudness-only guess
    phase = 0
    if bands and bands.get("low"):
        import structure
        sr = float(beat.get("sample_rate") or 44100.0)
        heard = structure.analyse(bands, sr, beats[0][0], bar, n_bars)
        phase = heard.get("phase", 0)
        for k in ("intro", "build", "drop", "breakdown", "rebuild",
                  "outro"):
            if heard.get(k) is not None:
                found[k] = heard[k]
        if heard.get("last_drop") is not None:
            found["drop_last"] = heard["last_drop"]
        # keep the heard order: build < drop < breakdown < rebuild < last drop
        if found["build"] >= found["drop"]:
            found["build"] = max(found["intro"] + 4, found["drop"] - 16)
        if not (found["drop"] < found["breakdown"] < found["drop_last"]) and \
                heard.get("breakdown") is None:
            found["breakdown"] = found["drop"] + max(16, (found["drop_last"] -
                                                     found["drop"]) // 2)
        if not (found["breakdown"] < found["rebuild"] < found["drop_last"]):
            found["rebuild"] = max(found["breakdown"] + 4,
                                   found["drop_last"] - 8)
        # a track with a long silent lead-in starts at its first sound
        if heard.get("first_bar", 0) >= 4:
            found["start"] = heard["first_bar"]

    keys = [k for _l, _g, k, _ in ARRANGEMENT_PADS]
    # every pad starts a phrase: the bar the audio shows is moved to the
    # nearest 8-bar line (4 on a track too short to fit eight 8-bar phrases),
    # which is where a DJ counts in from and where the track's own sections
    # turn over
    phrase = 8 if n_bars >= 80 else 4
    phase = phase % phrase

    def on_line(x):
        x = max(0, min(n_bars - 1, x))
        return max(0, phase + int(round((x - phase) / float(phrase))) * phrase)
    bars = [on_line(found[k]) for k in keys]
    bars[0] = int(found["start"]) if found["start"] else 0
    # the intro pad is the first phrase line at least a phrase after the start
    first_line = phase + phrase
    while first_line < bars[0] + phrase:
        first_line += phrase
    bars[1] = max(first_line, bars[1])
    # each pad needs a phrase to be played from. Walk back from the mix-out
    # first, so nothing piles up at the end of the track ...
    gaps = [phrase] * (len(bars) - 1)     # gap after pad i
    end_limit = phase + ((n_bars - 16 - phase) // phrase) * phrase
    bars[-1] = min(bars[-1], max(0, end_limit))
    for i in range(len(bars) - 2, 0, -1):
        bars[i] = min(bars[i], bars[i + 1] - gaps[i])
    # ... then forward, so nothing sits on top of the pad before it
    for i in range(1, len(bars)):
        bars[i] = max(bars[i], bars[i - 1] + gaps[i - 1])
    # a track too short for all eight still keeps them in order inside it
    if bars[-1] > n_bars - 1:
        span = max(1, n_bars - 1)
        bars = [round(i * span / (len(bars) - 1)) for i in range(len(bars))]
    return [(l, g, b) for (l, g, _k, _), b in zip(ARRANGEMENT_PADS, bars)]


def _arrangement_cues(beat, samples, o, step, origin, bands=None):
    """The eight named mix points, coloured by what they are for."""
    points = arrangement_points(beat, samples,
                                o.get("structure_min_bars", 8),
                                o.get("structure_max_bars", 64), bands=bands)
    if not points:
        return []
    cues = []
    for label, group, bar in points:
        # bar n of the grid starts at the grid's own beat 0 plus n bars - a
        # track whose first beat sits a beat or two in still gets its cues on
        # bar n, not bar n-1
        pos = _snap(origin + bar * step * BEATS_PER_BAR, step, "bar", origin)
        energy = _energy_of(samples or [], step, pos)
        pad = dict(o)
        # the group decides the colour; the user's own colour list, if they set
        # one in Settings, still wins (colour_for checks it first)
        pad["colour_by"] = "group"
        pad["_group"] = group
        pad["_section"] = group
        cues.append({
            "label": label,
            "pos": float(pos),
            "colour": colour_for(len(cues), pad, energy),
            "energy": energy,
            "group": group,
        })
    return cues


def _template_cues(beat, samples, o):
    """Place the template's cues relative to the anchors that were found."""
    anchors = find_anchors(beat, samples, o.get("breakdown_min_bars", 16))
    beats = _beat_times(beat)
    if not beats:
        return []
    step = beats[1][0] - beats[0][0]
    length = beat["length"] or beats[-1][0]
    cues = []
    for item in o.get("template") or []:
        anchor = item.get("anchor", "start")
        if anchor not in anchors:
            continue
        pos = anchors[anchor] + float(item.get("beats", 0)) * step
        pos = max(0.0, min(pos, max(0.0, length - step)))
        cues.append({"label": item.get("label") or anchor, "pos": pos})
    # de-duplicate positions, keep template order
    seen = set()
    unique = []
    for c in cues:
        key = int(round(c["pos"]))
        if key in seen:
            continue
        seen.add(key)
        unique.append(c)
    return unique
