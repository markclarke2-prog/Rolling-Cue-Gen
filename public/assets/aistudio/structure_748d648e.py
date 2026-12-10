"""Where a dance track changes, heard the way auto-cue research hears it.

This is Rollin Cue Generator's own implementation (MIT) of ideas published for automatic
cue / switch-point detection. No code is copied from those projects; the
methods are re-written here for three level curves and the Engine DJ grid.

* Foote's novelty (J. Foote, "Automatic audio segmentation using a measure
  of audio novelty", 2000): a checkerboard kernel slid along the diagonal of
  a self-similarity matrix peaks where what comes after a point is unlike
  what came before. Used by Mixxx-era auto-DJ work, by Vande Veire & De Bie
  ("From raw audio to a seamless mix", 2018) and by Zehren et al.
* Beat-synchronous features (Zehren, Alunno & Bientinesi, "Automatic
  Detection of Cue Points for DJ Mixing", 2020): features are averaged per
  bar of the grid, a novelty kernel covers 4 bars each side (the shortest EDM
  section), and peaks must be the highest within 4 bars and above 0.3 x the
  track's highest.
* Phrase phase (Vande Veire & De Bie; Zehren et al.): structural changes in
  EDM fall on the first bar of a phrase, but the grid's bar 0 need not be a
  phrase start (a pick-up bar, a short lead-in). Of the 8 possible offsets,
  the one where novelty is strongest across the whole track is the phrase
  phase.
* Salience (Zehren et al., rule 3): a switch point has to be followed by
  music that stands on its own - the 4 bars after it must reach a minimum
  level (0.4 x the loudest).
* Kick presence: the bass band (below 150 Hz) says whether the kick and
  bass are in. DJs mix over intros and outros where the kick runs, a
  breakdown is where it leaves, a drop is where it comes back.
* First / last sound at -60 dBFS, as Mixxx's AnalyzerSilence does.

Input: per-window RMS curves (energy.read_bands) and the beat grid.
Output: bar indices on the grid - nothing here touches the database.
"""

BEATS_PER_BAR = 4


def _mean(v):
    return sum(v) / len(v) if v else 0.0


def _median(v):
    s = sorted(v)
    if not s:
        return 0.0
    m = len(s) // 2
    return s[m] if len(s) % 2 else (s[m - 1] + s[m]) / 2.0


def per_bar(curve, hop, sr, origin, bar, n_bars):
    """Average of a per-window curve over each bar of the grid."""
    out = []
    if not curve:
        return out
    per_s = 1.0 / hop
    for b in range(n_bars):
        lo = (origin + b * bar) / sr
        hi = (origin + (b + 1) * bar) / sr
        i0 = max(0, int(lo * per_s))
        i1 = min(len(curve), max(i0 + 1, int(hi * per_s)))
        out.append(_mean(curve[i0:i1]))
    return out


def _norm(v):
    top = max(v) if v else 0.0
    return [x / top for x in v] if top > 0 else [0.0] * len(v)


def novelty(features, half=4):
    """Foote novelty per bar: how unlike the `half` bars after a bar line are
    to the `half` bars before it, minus how unlike each side is to itself.

    `features` is a list of per-bar vectors. Distances are Euclidean, each
    feature standardised first (the standardised-Euclidean SSM of Zehren et
    al.); the edges are padded with the first / last bar.
    """
    n = len(features)
    if n < 2:
        return [0.0] * n
    dims = len(features[0])
    cols = list(zip(*features))
    means = [_mean(c) for c in cols]
    sds = []
    for c, m in zip(cols, means):
        var = _mean([(x - m) ** 2 for x in c])
        sds.append(var ** 0.5 or 1.0)
    z = [[(f[d] - means[d]) / sds[d] for d in range(dims)] for f in features]

    def at(i):
        return z[min(n - 1, max(0, i))]

    def dist(a, b):
        return sum((x - y) ** 2 for x, y in zip(a, b)) ** 0.5

    out = []
    for b in range(n):
        before = [at(b - k) for k in range(1, half + 1)]
        after = [at(b + k) for k in range(0, half)]
        cross = _mean([dist(x, y) for x in before for y in after])
        within = _mean([dist(x, y) for grp in (before, after)
                        for i, x in enumerate(grp) for y in grp[i + 1:]])
        out.append(max(0.0, cross - within))
    return out


def peaks(curve, radius=4, floor=0.3):
    """Bars that are the highest within `radius` bars and above floor x max."""
    if not curve:
        return []
    top = max(curve)
    if top <= 0:
        return []
    out = []
    n = len(curve)
    for i, v in enumerate(curve):
        if v < floor * top:
            continue
        win = curve[max(0, i - radius):min(n, i + radius + 1)]
        if v >= max(win) and (not out or i - out[-1] > radius // 2):
            out.append(i)
    return out


def phrase_phase(nov, phrase=8):
    """The bar offset (0..phrase-1) where novelty lines up best.

    Each offset scores the RMS of the novelty on every phrase line it puts
    down (Zehren et al.'s variant of Vande Veire's phase search). Offset 0 -
    the grid's own bar 0 - is kept unless another is clearly stronger, since
    Engine DJ's grid usually starts on a phrase already.
    """
    if len(nov) < phrase * 4:
        return 0
    scores = []
    for off in range(phrase):
        vals = nov[off::phrase]
        scores.append(_mean([v * v for v in vals]) ** 0.5)
    best = max(range(phrase), key=lambda k: scores[k])
    if best != 0 and scores[best] < 1.25 * scores[0]:
        return 0
    return best


def analyse(bands, sr, origin, bar, n_bars):
    """Structure of one track from its band curves.

    Returns a dict:
      phase      - phrase offset in bars (structural changes fall on
                   phase + k * 8)
      first_bar  - the bar holding the first sound (-60 dBFS)
      full, low, high, kick, nov - per-bar curves (0..1) and kick flags
      bounds     - novelty peaks moved onto the phrase grid (bar indices)
      drop, breakdown, rebuild, last_drop, build, intro, outro - bar index
                   or None when the audio shows no such moment
    """
    hop = bands["hop"]
    full = _norm(per_bar(bands["full"], hop, sr, origin, bar, n_bars))
    low = _norm(per_bar(bands.get("low") or [], hop, sr, origin, bar, n_bars))
    high = _norm(per_bar(bands.get("high") or [], hop, sr, origin, bar, n_bars))
    have_bands = bool(low) and bool(high)
    if not have_bands:
        low = high = full
    n = len(full)
    res = {"phase": 0, "first_bar": 0, "full": full, "low": low,
           "high": high, "kick": [], "nov": [], "bounds": []}
    if n < 16:
        return res

    # where the music is: first sound on the grid
    res["first_bar"] = max(0, min(n - 1, int(
        (bands.get("first", 0.0) * sr - origin) // bar)))

    # kick / bass in: the bar's bass level against the bass the track
    # usually runs at when it is going (the median of its louder half)
    loud_low = sorted(low)[n // 2:]
    ref = _median(loud_low) or 1.0
    kick = [v >= 0.55 * ref for v in low]
    # a single odd bar does not count (a fill, a one-bar drop-out)
    for i in range(1, n - 1):
        if kick[i - 1] == kick[i + 1] != kick[i]:
            kick[i] = kick[i - 1]
    res["kick"] = kick

    # novelty over loudness, bass and highs (rhythm, loudness and timbre)
    feats = [(full[i], low[i], high[i]) for i in range(n)]
    nov = novelty(feats, half=4)
    res["nov"] = nov
    phrase = 8 if n >= 80 else 4
    phase = phrase_phase(nov, phrase)
    res["phase"] = phase

    # boundaries: novelty peaks, moved onto the nearest phrase line when they
    # are within a bar of it (a change heard a bar early is the run-in to it);
    # the rest are dropped as noise, as Vande Veire & De Bie do
    raw = peaks(nov, radius=4, floor=0.3)
    bounds = []
    for p in raw:
        k = round((p - phase) / float(phrase))
        line = phase + k * phrase
        if abs(p - line) <= 1 and 0 < line < n and line not in bounds:
            bounds.append(line)
    # phrase lines where the kick comes in or leaves are always boundaries:
    # that is the change a DJ hears first
    for line in range(phase, n, phrase):
        if 0 < line < n - 1:
            before = kick[max(0, line - 2):line]
            after = kick[line:line + 4]
            if before and after and all(before) != all(after) and \
                    (all(after) or not any(after)) and line not in bounds:
                bounds.append(line)
    bounds.sort()
    res["bounds"] = bounds

    def seg_mean(v, a, b):
        return _mean(v[max(0, a):max(a + 1, min(n, b))])

    def salient(b):
        # the 4 bars after it stand on their own in a mix
        return seg_mean(full, b, b + 4) >= 0.4

    def kick_share(a, b):
        part = kick[max(0, a):max(a + 1, min(n, b))]
        return sum(part) / float(len(part)) if part else 0.0

    loud_level = _median(sorted(full)[n // 2:])

    # drop: a boundary into a stretch with the kick in and the track at its
    # loud level, after bars that were quieter or had no kick
    def is_drop(b):
        if b < 8 or b > n - 8:
            return False
        after_e = seg_mean(full, b, b + 8)
        before_e = seg_mean(full, b - 8, b)
        return (kick_share(b, b + 8) >= 0.75 and after_e >= 0.9 * loud_level
                and (kick_share(b - 8, b) <= 0.5 or
                     after_e - before_e >= 0.12) and salient(b))

    def snap(x):
        return phase + int(round((x - phase) / float(phrase))) * phrase

    # stretches with no kick for 4 bars or more, after the first sound: the
    # breaks a DJ hears (and the end of each is where the kick drops back in)
    gaps = []
    i = res["first_bar"] + 1
    while i < n - 4:
        if not kick[i]:
            j = i
            while j < n and not kick[j]:
                j += 1
            if j - i >= 4 and j < n - 4:
                gaps.append((i, j))
            i = j
        else:
            i += 1

    drops = [b for b in bounds if is_drop(b)]
    # the bar the kick drops back in after a break, when what follows is the
    # track at full level, is a drop too - even if the novelty peak was weak
    for g0, g1 in gaps:
        line = snap(g1)
        if 8 <= line < n - 8 and line not in drops and \
                seg_mean(full, line, line + 8) >= 0.9 * loud_level:
            drops.append(line)
    drops.sort()
    res["drop"] = drops[0] if drops else None

    # breakdown: after drop 1, the longest break (no kick, or the level well
    # under the loud level for 8 bars), on its phrase line
    res["breakdown"] = None
    res["_gap_end"] = None
    if res["drop"] is not None:
        cands = []
        for g0, g1 in gaps:
            line = snap(g0)
            if line > res["drop"] + 4 and line <= n - 16:
                cands.append((g1 - g0, -line, line, snap(g1)))
        for b in bounds:
            if res["drop"] + 8 < b <= n - 16 and \
                    seg_mean(full, b, b + 8) <= 0.7 * loud_level and \
                    seg_mean(full, b - 8, b) > seg_mean(full, b, b + 8):
                run = 0
                while b + run < n and full[b + run] <= 0.8 * loud_level:
                    run += 1
                cands.append((run, -b, b, None))
        if cands:
            best = max(cands)
            res["breakdown"] = best[2]
            res["_gap_end"] = best[3]

    res["last_drop"] = None
    if res["breakdown"] is not None:
        later = [b for b in drops if b > res["breakdown"] and b <= n - 24]
        if res["_gap_end"] and res["_gap_end"] > res["breakdown"] and \
                res["_gap_end"] <= n - 24 and res["_gap_end"] not in later:
            later.append(res["_gap_end"])
            later.sort()
        if later:
            # the drop straight out of the breakdown is the one a DJ plays
            res["last_drop"] = later[0]

    # rebuild: between the breakdown and the last drop, where the highs climb
    # (risers, snare rolls); else the phrase before the drop
    res["rebuild"] = None
    if res["breakdown"] is not None and res["last_drop"] is not None:
        mid = [b for b in bounds if res["breakdown"] < b < res["last_drop"]]
        rising = [b for b in mid
                  if seg_mean(high, b, b + 4) > seg_mean(high, b - 4, b)]
        if rising:
            res["rebuild"] = rising[-1]
        elif res["last_drop"] - phrase > res["breakdown"]:
            res["rebuild"] = res["last_drop"] - phrase

    # build-up into drop 1: a boundary in the 32 bars before it where the
    # highs climb, nearest the drop; else 16 bars (or a phrase) before it
    res["build"] = None
    if res["drop"] is not None:
        pre = [b for b in bounds
               if max(8, res["drop"] - 32) <= b < res["drop"]]
        rising = [b for b in pre
                  if seg_mean(high, b, b + 4) >= seg_mean(high, b - 4, b)]
        if rising:
            res["build"] = rising[-1]
        elif res["drop"] - 16 >= 8:
            res["build"] = res["drop"] - 16
        elif res["drop"] - phrase >= 4:
            res["build"] = res["drop"] - phrase

    # DJ-friendly intro: the first phrase line from the first sound where the
    # kick is running steadily - a beat to mix over
    res["intro"] = None
    for line in range(phase, n, phrase):
        if line > res["first_bar"] and kick_share(line, line + 8) >= 0.9:
            res["intro"] = line
            break

    # mix-out: in the last part of the track, the boundary after which the
    # level steps down but the kick keeps running (an outro to mix over);
    # it must leave at least 16 bars to mix through
    res["outro"] = None
    tail = [b for b in bounds if n * 0.6 <= b <= n - 16]
    for b in tail:
        if res["last_drop"] is not None and b <= res["last_drop"]:
            continue
        if seg_mean(full, b, n) < seg_mean(full, b - 16, b) - 0.04 and \
                kick_share(b, min(n, b + 16)) >= 0.6:
            res["outro"] = b
            break
    return res
