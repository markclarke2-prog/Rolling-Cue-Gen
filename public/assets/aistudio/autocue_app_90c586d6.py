"""Rollin Cue Generator - generates hot cues into the Engine DJ database.

Run with no arguments for the window; run with --cli for a console report.

Settings (database path, mode, phrase length, skip/overwrite choices and the
window position) are remembered between runs in
%APPDATA%\\AutoCueEngineDJ\\settings.json.

Tracks that already have hot cues are skipped by default; they are only
replaced when "Overwrite existing cues" is ticked.
"""

import argparse
import os
import sys
import threading
import time
import traceback
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

import autocue
import energy
import library_import
import settings_store
import updater
from engine_lib import (EngineLibrary, DEFAULT_LIBRARY, decode_beat_data,
                        decode_quick_cues, encode_quick_cues, find_libraries)
from settings_window import AUDIO_TYPES, SettingsWindow


# ----------------------------------------------------------------- helpers

def existing_cue_count(pd):
    """How many hot-cue slots in this PerformanceData row are actually set."""
    if not pd or not pd.get("quickCues"):
        return 0
    try:
        cues, _main, _ovr = decode_quick_cues(pd["quickCues"])
    except Exception:
        return 0
    return sum(1 for c in cues if c["pos"] is not None and c["pos"] >= 0)


def energy_samples(lib, track, cache=None):
    """Measured loudness curve for a track, as [(sample_pos, level 0..1)].

    Returns None when the audio cannot be read (missing file, no ffmpeg) - the
    cues are then generated from the beat grid alone.
    """
    path = track.get("full_path") if isinstance(track, dict) else None
    if not path or not os.path.isfile(path):
        return None
    curve = energy.curve_for_track(path, cache)
    if not curve:
        return None
    sr = float(track.get("sample_rate") or 44100.0)
    return [(pos * sr, lvl) for pos, lvl in curve]


class CueCanvas(tk.Canvas):
    """A track's cue points drawn as RGB pads on a bar ruler.

    The pads are the exact colours stored in Engine DJ (RGBA from the
    database), so what is shown here is what the player shows.
    """

    PAD = 5
    HEIGHT = 148

    @staticmethod
    def _text_size():
        """The app's text size setting, for the cue strip's own text."""
        try:
            size = int(autocue_app_font_size())
        except Exception:
            size = 0
        return max(8, (size or 9) + 1)

    def __init__(self, master, **kw):
        kw.setdefault("height", self.HEIGHT)
        kw.setdefault("bg", PANEL)
        kw.setdefault("highlightthickness", 1)
        kw.setdefault("highlightbackground", "#2a3140")
        super().__init__(master, **kw)
        self.cues = []          # [(label, seconds, rgba, energy)]
        self.total = 0.0
        self.message = "Select a track to see its cue points"
        self.bind("<Configure>", lambda e: self.redraw())

    def show(self, cues, total, message=""):
        self.cues = cues or []
        self.total = float(total or 0.0)
        self.message = message or ("This track has no cue points yet"
                                   if not cues else "")
        self.redraw()

    def redraw(self):
        self.delete("all")
        w = max(60, self.winfo_width())
        pad = self.PAD
        top = 24
        ts = self._text_size()
        self.create_text(pad, 11, text="CUE POINTS", anchor="w",
                         fill=MUTED, font=("Segoe UI", max(8, ts - 1), "bold"))
        if not self.cues or self.total <= 0:
            self.create_text(pad, top + 14, anchor="w", fill=MUTED,
                             text=self.message or "No cue points",
                             font=("Segoe UI", ts))
            return
        usable = w - pad * 2
        # the ruler, from the start of the track to its end, on the header line
        self.create_line(pad + 96, 11, pad + usable - 96, 11, fill="#2a3140")
        self.create_text(pad + usable, 11, text=fmt_time(self.total * 1000),
                         anchor="e", fill=MUTED,
                         font=("Segoe UI", max(8, ts - 1)))
        shown = self.cues[:8]
        # names are not drawn on the bar itself (they would crowd at the start
        # of a track): the bar carries the pads, and the list below names them
        size = 18
        row = top
        for i, (label, seconds, rgba, _energy) in enumerate(shown):
            x = pad + usable * min(1.0, seconds / self.total)
            y = row
            colour = argb_hex(rgba)
            self.create_rectangle(x, y, x + size, y + size, fill=colour,
                                  outline="#0d1017", width=2)
            self.create_text(x + size / 2, y + size / 2, text=str(i + 1),
                             fill="#0d1017", font=("Segoe UI", ts, "bold"))
        # the legend: pad number, name and time, in two columns so all eight
        # fit under the bar without the footer growing
        ly = row + size + 14
        half = usable / 2
        import tkinter.font as tkfont
        bold = tkfont.Font(family="Segoe UI", size=ts, weight="bold")
        name_w = max(bold.measure(c[0]) for c in shown) + 14
        for i, (label, seconds, rgba, _energy) in enumerate(shown):
            col, n = i // 4, i % 4
            lx = pad + col * half
            y0 = ly + n * (ts + 9)
            colour = argb_hex(rgba)
            self.create_rectangle(lx, y0 - 6, lx + 12, y0 + 6, fill=colour,
                                  outline="#0d1017")
            self.create_text(lx + 6, y0, text=str(i + 1), fill="#0d1017",
                             font=("Segoe UI", max(7, ts - 2), "bold"))
            self.create_text(lx + 20, y0, text=label, fill=TEXT, anchor="w",
                             font=("Segoe UI", ts, "bold"))
            # the time in its own column, so a long name never shoves it
            self.create_text(lx + 20 + min(name_w, half - 70), y0,
                             text=fmt_time(seconds * 1000), fill=MUTED,
                             anchor="w", font=("Segoe UI", max(8, ts - 1)))


def argb_hex(c):
    """Engine DJ keeps a cue colour as A, R, G, B: '#rrggbb' for Tk."""
    c = tuple(c)
    if len(c) == 4:
        c = c[1:]
    return "#%02x%02x%02x" % c[:3]


def track_cue_preview(lib, track, cache=None):
    """(cues as [(label, seconds, rgba, energy)], length in seconds).

    The cues come from Engine DJ's own data, so a cue written by this app or
    by hand in Engine DJ shows here in the same colours.
    """
    if not lib or not track:
        return [], 0.0
    pd = lib.performance_data(track["id"])
    sr = float(track.get("sample_rate") or 44100.0)
    length = 0.0
    beat = None
    if pd and pd.get("beatData"):
        try:
            beat = decode_beat_data(pd["beatData"])
        except Exception:
            beat = None
    if beat and beat.get("length"):
        length = beat["length"] / sr
    if not length and track.get("length"):
        length = float(track["length"]) / 1e7 if track["length"] > 1e5 else float(track["length"])
    if not pd or not pd.get("quickCues"):
        return [], length
    try:
        cues, _main, _ovr = decode_quick_cues(pd["quickCues"])
    except Exception:
        return [], length
    out = []
    for c in cues:
        pos = c.get("pos")
        if pos is None or pos < 0:
            continue
        colour = c.get("colour") or b"\xff\x00\x00\x00"
        rgba = tuple(colour) if len(colour) == 4 else (0xFF, 0xEA, 0xC5, 0x32)
        out.append((c.get("label") or "", pos / sr, rgba, 0))
    out.sort(key=lambda c: c[1])
    if not length and out:
        length = out[-1][1]
    return out, length


def build_plan(lib, tracks, mode, phrase_bars, overwrite, opts=None):
    """Return (updates, report).

    updates maps trackId -> encoded quickCues blob.
    report is a list of (trackId, title, status, cue_count, existing_count).

    A track that already has cues is always skipped unless `overwrite` is
    true - nothing is ever written over cues the user did not ask to replace.
    """
    opts = dict(opts or {})
    progress = opts.get("_progress")
    updates = {}
    report = []
    total = len(tracks)
    for n, t in enumerate(tracks, 1):
        tid = t["id"]
        if progress:
            progress(n - 1, total, t.get("title") or "")
        title = t.get("title") or ""
        pd = lib.performance_data(tid)
        if not pd or not pd.get("beatData"):
            report.append((tid, title, "no beat grid", 0, 0))
            continue

        existing_n = existing_cue_count(pd)
        if existing_n and not overwrite:
            report.append((tid, title, "skipped - has %d cue(s)" % existing_n,
                           0, existing_n))
            continue

        beat = decode_beat_data(pd["beatData"])
        if beat.get("sample_rate"):
            t = dict(t, sample_rate=beat["sample_rate"])
        samples = energy_samples(lib, t, opts.get("_curve_cache")) \
            if opts.get("_read_audio") else None
        # how much of the track the analysis heard: the loudness curve must
        # run from the first second to the last, or the cues are guesses
        sr = float(beat.get("sample_rate") or 44100.0)
        length_s = (beat.get("length") or 0) / sr
        if samples:
            heard_s = samples[-1][0] / sr + energy.HOP_SECONDS
            cover = min(1.0, heard_s / length_s) if length_s else 0.0
            audio_note = "audio %d%% (%s)" % (round(cover * 100),
                                              fmt_time(heard_s * 1000))
        else:
            cover = 0.0
            if not opts.get("_read_audio"):
                audio_note = "beat grid only (audio reading off)"
            elif not (t.get("full_path") and os.path.isfile(t["full_path"])):
                audio_note = "beat grid only (audio file not found)"
            else:
                audio_note = "beat grid only (audio could not be read)"
        bands = energy.bands_for_track(t.get("full_path")) if samples else None
        cues = autocue.generate_cues(beat, mode=mode, phrase_bars=phrase_bars,
                                     samples=samples, opts=opts.get("_mik"),
                                     bands=bands)
        if progress:
            progress(n, total, title)
        if not cues:
            report.append((tid, title, "beat grid too short", 0, existing_n))
            continue
        _old, old_main, ovr = decode_quick_cues(pd.get("quickCues"))
        mik = opts.get("_mik") or {}
        mc = autocue.main_cue_from(beat, cues, mode=mik.get("main_cue", "first"))
        if mc < 0:
            mc = old_main
        blob = encode_quick_cues(cues, mc, ovr)
        updates[tid] = blob
        if opts.get("_previews") is not None:
            bt = autocue._beat_times(beat)
            stepb = (bt[1][0] - bt[0][0]) if len(bt) > 1 else 0
            org = autocue.grid_origin(beat) if stepb else 0
            bars = [int(round((c["pos"] - org) / (stepb * 4))) if stepb else None
                    for c in cues]
            opts["_previews"][tid] = {
                "bars": bars,
                "title": title, "artist": t.get("artist") or "",
                "length": length_s, "cover": cover, "audio": audio_note,
                "cues": [(c.get("label") or "", c["pos"] / sr,
                          tuple(c.get("colour") or (0xFF, 0xEA, 0xC5, 0x32)),
                          c.get("energy") or 0) for c in cues],
            }
        report.append((tid, title, "queued %d cues - %s" % (len(cues), audio_note),
                       len(cues), existing_n))
    return updates, report


def scan_folder(folder, exts, recurse=True):
    """Every audio file under `folder` with one of `exts`, sorted by name."""
    exts = tuple(e.lower() for e in exts)
    found = []
    if recurse:
        for root, dirs, names in os.walk(folder):
            dirs[:] = sorted(d for d in dirs if not d.startswith("."))
            for n in sorted(names):
                if n.lower().endswith(exts):
                    found.append(os.path.join(root, n))
    else:
        for n in sorted(os.listdir(folder)):
            full = os.path.join(folder, n)
            if os.path.isfile(full) and n.lower().endswith(exts):
                found.append(full)
    return found


# ----------------------------------------------------------------- CLI

def run_cli(args):
    lib = EngineLibrary(args.db)
    tracks = lib.tracks()
    if args.track:
        wanted = set(args.track)
        tracks = [t for t in tracks if t["id"] in wanted]
    cfg = settings_store.load()
    mode = args.mode or cfg.get("mode", "arrangement")
    opts = {
        "_mik": cfg.get("mik") or {},
        "_read_audio": (not args.no_audio) and bool(cfg.get("read_audio", True))
                       and energy.has_ffmpeg(),
    }
    updates, report = build_plan(lib, tracks, mode, args.phrase_bars,
                                 args.overwrite, opts=opts)
    for tid, title, status, _n, _e in report:
        print("%6d  %-45.45s  %s" % (tid, title or "", status))
    skipped = sum(1 for r in report if r[2].startswith("skipped"))
    print("\n%d track(s) would be updated, %d skipped." % (len(updates), skipped))
    if not args.apply:
        print("Dry run - nothing written. Add --apply to write (a backup is made).")
        return 0
    if not updates:
        return 0
    bak = lib.backup()
    print("Backup: %s" % bak)
    n = lib.write_quick_cues(updates)
    print("Wrote cues to %d track(s)." % n)
    return 0


# ----------------------------------------------------------------- GUI

# Every DJ software preset is its own entry in the mode box, so the choice is
# one click instead of a preset inside a preset.
MODES = ["arrangement", "structure", "mik", "rekordbox", "serato", "djay",
         "engine", "phrases", "thirds", "intro_outro"]
MODE_LABELS = ["DJ Arrangement (named mix points)",
               "Song Structure (intro/drop/groove...)", "Mixed In Key 11",
               "rekordbox", "Serato DJ",
               "djay Pro", "Engine DJ",
               "phrases", "thirds", "intro_outro"]


# Engine DJ stores a musical key as an integer 0-23 (Camelot order: 1A, 1B,
# 2A, 2B ... 12A, 12B), -1 for a track with no key. The letter is the mood,
# the number is the wheel position.
KEY_NAMES = [None] * 24
for _n in range(1, 13):
    KEY_NAMES[(_n - 1) * 2] = "%dA" % _n
    KEY_NAMES[(_n - 1) * 2 + 1] = "%dB" % _n
# The classic names, for the same order, in case a column wants them.
KEY_CLASSIC = ["Abm", "B", "Ebm", "F#", "Bbm", "Db", "Fm", "Ab", "Cm", "Eb",
               "Gm", "Bb", "Dm", "F", "Am", "C", "Em", "G", "Bm", "D",
               "F#m", "A", "C#m", "E"]


def key_name(value):
    """Camelot name for an Engine DJ key value ('8A', or '' when unset)."""
    try:
        v = int(value)
    except (TypeError, ValueError):
        return ""
    if 0 <= v < len(KEY_NAMES):
        return KEY_NAMES[v] or ""
    return ""


# ------------------------------------------------------------- look & feel

APP_NAME = "Rollin Cue Generator"
APP_VERSION = updater.APP_VERSION

# Palette: near-black window chrome with a teal accent, matching the icon.
BG = "#12151c"          # window background
PANEL = "#1a1f29"       # panels and lists
FIELD = "#222836"       # entries and comboboxes
TEXT = "#e8ecf4"        # normal text
MUTED = "#8b96a8"       # secondary text
ACCENT = "#37d0e0"      # the icon's cyan
ACCENT_DARK = "#1d9aa8"
ACCENT_TEXT = "#06232a"  # text on the accent colour
SELECT = "#2b4a55"      # selected row
STRIPE = "#1e2430"      # alternating rows


def resource_path(name):
    """Path to a bundled file, both from source and from the one-file exe."""
    base = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, name)


def set_app_icon(window):
    """Give a window the DJ pig icon (window, taskbar and alt-tab)."""
    ico = resource_path("assets/autocue.ico")
    ok = False
    if os.path.isfile(ico):
        try:
            window.iconbitmap(ico)
            ok = True
        except tk.TclError:
            pass
        try:
            # Also set it as the default, so dialogs and the taskbar button
            # (which does not always follow iconbitmap on Windows) use it too.
            window.wm_iconbitmap(default=ico)
            ok = True
        except tk.TclError:
            pass
    if ok:
        return True
    png = resource_path("assets/icon.png")
    if os.path.isfile(png):
        try:
            from PIL import Image, ImageTk
            img = ImageTk.PhotoImage(Image.open(png).resize((64, 64)))
            window.iconphoto(True, img)
            window._icon_photo = img        # keep a reference
            return True
        except Exception:
            pass
    return False


def _check_images(root):
    """Three 16x16 tick-box images (off, on, disabled) for the dark theme."""
    from PIL import Image, ImageDraw, ImageTk
    made = []

    def box(bg, border, tick=None):
        im = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
        d = ImageDraw.Draw(im)
        d.rounded_rectangle([1, 1, 14, 14], radius=3, fill=bg, outline=border)
        if tick:
            d.line([(4, 8), (7, 11), (12, 4)], fill=tick, width=2)
        return ImageTk.PhotoImage(im)

    made.append(box(FIELD, MUTED))                     # off
    made.append(box(ACCENT, ACCENT, ACCENT_TEXT))      # on
    made.append(box(PANEL, "#3a4252"))                 # disabled
    return tuple(made)


def enable_dpi_awareness():
    """Draw sharp text on scaled displays (125%, 150% ...).

    Without this Windows stretches the window bitmap, which is why the app
    can look soft on a high-resolution screen. Windows refuses the call when
    awareness was already set another way, which is harmless.
    """
    if os.name != "nt":
        return
    try:
        import ctypes
        try:                                   # per-monitor, Windows 10+
            ctypes.windll.shcore.SetProcessDpiAwareness(2)
        except Exception:
            ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass


def autocue_app_font_size():
    """The text size chosen in Settings (0 = the app's own)."""
    return int(settings_store.load().get("cue_font_size") or 0)


def apply_theme(root):
    """Dark, sharper theme. Uses clam so the colours actually take effect."""
    style = ttk.Style(root)
    try:
        style.theme_use("clam")
    except tk.TclError:
        pass
    root.configure(bg=BG)
    style.configure(".", background=BG, foreground=TEXT,
                    fieldbackground=FIELD, font=("Segoe UI", 10))
    style.configure("TFrame", background=BG)
    style.configure("Panel.TFrame", background=PANEL)
    style.configure("TLabel", background=BG, foreground=TEXT)
    style.configure("Muted.TLabel", background=BG, foreground=MUTED)
    style.configure("Title.TLabel", background=BG, foreground=TEXT,
                    font=("Segoe UI Semibold", 13))
    style.configure("Subtitle.TLabel", background=BG, foreground=MUTED,
                    font=("Segoe UI", 9))
    style.configure("Section.TLabelframe", background=BG, bordercolor=FIELD,
                    relief="solid", borderwidth=1)
    style.configure("Section.TLabelframe.Label", background=BG,
                    foreground=ACCENT, font=("Segoe UI Semibold", 10))
    style.configure("TLabelframe", background=BG, bordercolor=FIELD,
                    relief="solid", borderwidth=1)
    style.configure("TLabelframe.Label", background=BG, foreground=ACCENT)
    style.configure("TButton", background=FIELD, foreground=TEXT,
                    bordercolor=FIELD, focusthickness=0, padding=(10, 5),
                    relief="flat")
    style.map("TButton",
              background=[("active", "#2c3444"), ("pressed", "#39445a")],
              foreground=[("disabled", MUTED)])
    style.configure("Accent.TButton", background=ACCENT, foreground=ACCENT_TEXT,
                    font=("Segoe UI Semibold", 10), padding=(14, 6))
    style.map("Accent.TButton",
              background=[("active", ACCENT_DARK), ("pressed", ACCENT_DARK),
                          ("disabled", "#2c3444")],
              foreground=[("disabled", MUTED)])
    style.configure("Player.Horizontal.TScale", background=PANEL,
                    troughcolor="#2a3342", bordercolor="#2a3342",
                    lightcolor=ACCENT, darkcolor=ACCENT, gripcount=0)
    style.map("Player.Horizontal.TScale",
              background=[("active", PANEL), ("!active", PANEL)],
              troughcolor=[("active", "#2a3342"), ("!active", "#2a3342")])
    style.configure("Danger.TButton", background=FIELD, foreground="#ff8f8f")
    style.map("Danger.TButton", background=[("active", "#3a2a2e")])
    style.configure("TEntry", fieldbackground=FIELD, foreground=TEXT,
                    insertcolor=TEXT, bordercolor=FIELD, padding=4)
    style.configure("TCombobox", fieldbackground=FIELD, background=FIELD,
                    foreground=TEXT, arrowcolor=MUTED, padding=4)
    style.map("TCombobox",
              fieldbackground=[("readonly", FIELD)],
              foreground=[("readonly", TEXT)],
              selectbackground=[("readonly", FIELD)],
              selectforeground=[("readonly", TEXT)])
    root.option_add("*TCombobox*Listbox.background", FIELD)
    root.option_add("*TCombobox*Listbox.foreground", TEXT)
    root.option_add("*TCombobox*Listbox.selectBackground", ACCENT)
    root.option_add("*TCombobox*Listbox.selectForeground", ACCENT_TEXT)
    style.configure("TSpinbox", fieldbackground=FIELD, foreground=TEXT,
                    arrowcolor=MUTED, bordercolor=FIELD, padding=3)
    # Checkboxes: a real square with a tick, drawn as an image per state.
    # clam's built-in indicator is a 3-D relief that looks broken on a dark
    # background, so the images below are made once at start-up.
    # the tick pictures are drawn at the default size, so a bigger text size
    # keeps the plain look rather than scaling the boxes unevenly
    style.configure("TCheckbutton", background=BG, foreground=TEXT,
                    font=("Segoe UI", 10), padding=(0, 3))
    style.map("TCheckbutton", background=[("active", BG)],
              foreground=[("disabled", MUTED)])
    # The images must outlive this call: Tk does not keep its own reference.
    # element_create takes one image per state, named separately.
    root._check_images = _check_images(root)
    off, on, disabled = root._check_images
    style.element_create("Square.Checkbutton.indicator", "image",
                         off, ("disabled", disabled), ("selected", on),
                         sticky="w", padding=(0, 0, 6, 0))
    style.layout("TCheckbutton", [("Checkbutton.padding", {"sticky": "nswe",
                                                           "children": [
        ("Square.Checkbutton.indicator", {"side": "left", "sticky": ""}),
        ("Checkbutton.label", {"side": "left", "sticky": "nswe"})]})])
    style.configure("TRadiobutton", background=BG, foreground=TEXT,
                    indicatorcolor=FIELD)
    style.map("TRadiobutton", background=[("active", BG)],
              indicatorcolor=[("selected", ACCENT)])
    try:
        size = int(autocue_app_font_size())
    except Exception:
        size = 0
    list_font = ("Segoe UI", size) if size else ("Segoe UI", 10)
    style.configure("Playlist.Treeview", background=PANEL, fieldbackground=PANEL,
                    foreground=TEXT, borderwidth=0,
                    rowheight=max(22, (size or 9) + 15),
                    font=("Segoe UI", size or 9))
    style.map("Playlist.Treeview",
              background=[("selected", SELECT)],
              foreground=[("selected", "#ffffff")])
    style.configure("Treeview", background=PANEL, fieldbackground=PANEL,
                    foreground=TEXT, bordercolor=PANEL, borderwidth=0,
                    rowheight=max(24, (size or 10) + 14), font=list_font)
    style.map("Treeview",
              background=[("selected", SELECT)],
              foreground=[("selected", "#ffffff")])
    style.configure("Treeview.Heading", background=FIELD, foreground=MUTED,
                    relief="flat", font=("Segoe UI Semibold", 9), padding=(6, 5))
    style.map("Treeview.Heading", background=[("active", "#2c3444")])
    style.configure("TPanedwindow", background=BG)
    style.configure("Sash", sashthickness=6, gripcount=0)
    style.configure("Horizontal.TProgressbar", background=ACCENT,
                    troughcolor=FIELD, bordercolor=FIELD, lightcolor=ACCENT,
                    darkcolor=ACCENT)
    style.configure("Vertical.TScrollbar", background=FIELD,
                    troughcolor=BG, bordercolor=BG, arrowcolor=MUTED)
    style.configure("TScrollbar", background=FIELD, troughcolor=BG,
                    bordercolor=BG, arrowcolor=MUTED)
    style.configure("TSeparator", background=FIELD)
    style.configure("TNotebook", background=BG, bordercolor=FIELD)
    style.configure("TNotebook.Tab", background=FIELD, foreground=MUTED,
                    padding=(14, 6))
    style.map("TNotebook.Tab",
              background=[("selected", PANEL)],
              foreground=[("selected", ACCENT)])
    return style


# ------------------------------------------------------------------ player

class MusicPlayer:
    """Play a track's audio file through Windows' own MCI (winmm).

    No extra package: MCI plays mp3, wav, m4a and aiff on any Windows machine.
    FLAC and OGG are not supported by MCI, so those files report that plainly.
    Only one file plays at a time; playing another stops the first.
    """

    SUPPORTED = (".mp3", ".wav", ".m4a", ".aiff", ".aif", ".wma")

    def __init__(self, on_error=None):
        self.alias = "autocue_track"
        self.path = None
        self.playing = False
        self.on_error = on_error
        self._temp_path = None

    @staticmethod
    def available():
        return os.name == "nt"

    def _mci(self, command):
        import ctypes
        return ctypes.windll.winmm.mciSendStringW(command, None, 0, 0)

    def _open(self, path):
        """Open a file for playback.

        Windows' MCI refuses some MP3s outright (error 277, "a problem occurred
        in initializing MCI") when their ID3 tag is bigger than it likes. Those
        play fine with the tag skipped, so the audio is copied once, without
        the tag, to a temporary file and played from there. The user's file is
        only ever read.
        """
        self.stop()
        err = self._mci('open "%s" type mpegvideo alias %s' % (path, self.alias))
        if err:
            err = self._mci('open "%s" alias %s' % (path, self.alias))
        if err and path.lower().endswith(".mp3"):
            stripped = self._strip_id3(path)
            if stripped:
                err = self._mci('open "%s" type mpegvideo alias %s'
                                % (stripped, self.alias))
                if not err:
                    self._temp_path = stripped
        if err:
            raise OSError("this file's audio cannot be played here")
        self.path = path

    def _strip_id3(self, path):
        """Copy an MP3 to a temp file with its ID3v2 tag removed."""
        try:
            raw = open(path, "rb").read()
        except OSError:
            return None
        start = 0
        if raw[:3] == b"ID3" and len(raw) > 10:
            size = ((raw[6] & 0x7F) << 21) | ((raw[7] & 0x7F) << 14) | \
                   ((raw[8] & 0x7F) << 7) | (raw[9] & 0x7F)
            start = 10 + size
            if raw[5] & 0x10:            # footer present
                start += 10
        # skip any padding up to the first real frame
        i = start
        while i < len(raw) - 1 and not (raw[i] == 0xFF and (raw[i + 1] & 0xE0) == 0xE0):
            i += 1
        if i >= len(raw) - 1:
            return None
        import tempfile
        fd, tmp = tempfile.mkstemp(prefix="autocue_", suffix=".mp3")
        with os.fdopen(fd, "wb") as fh:
            fh.write(raw[i:])
        self._temp_path = tmp
        return tmp

    def _clear_temp(self):
        tmp = getattr(self, "_temp_path", None)
        if tmp:
            try:
                os.remove(tmp)
            except OSError:
                pass
            self._temp_path = None

    def play(self, path):
        if not self.available():
            raise OSError("playback needs Windows")
        if os.path.splitext(path)[1].lower() not in self.SUPPORTED:
            raise OSError("Windows cannot play %s files here - try the MP3/WAV"
                          % os.path.splitext(path)[1].upper().lstrip("."))
        self._open(path)
        self._mci("play %s" % self.alias)
        self.playing = True

    def pause(self):
        if self.path:
            self._mci("pause %s" % self.alias)
            self.playing = False

    def resume(self):
        if self.path:
            self._mci("resume %s" % self.alias)
            self.playing = True

    def stop(self):
        if self.path:
            self._mci("stop %s" % self.alias)
            self._mci("close %s" % self.alias)
        self.path = None
        self.playing = False
        self._clear_temp()

    def position_ms(self):
        """Where playback has got to, in milliseconds (0 when not playing)."""
        if not self.path:
            return 0
        import ctypes
        buf = ctypes.create_unicode_buffer(64)
        if ctypes.windll.winmm.mciSendStringW(
                "status %s position" % self.alias, buf, 63, 0):
            return 0
        try:
            return int(buf.value)
        except ValueError:
            return 0

    def length_ms(self):
        if not self.path:
            return 0
        import ctypes
        buf = ctypes.create_unicode_buffer(64)
        if ctypes.windll.winmm.mciSendStringW(
                "status %s length" % self.alias, buf, 63, 0):
            return 0
        try:
            return int(buf.value)
        except ValueError:
            return 0

    def seek(self, ms):
        """Jump to a position and carry on playing from there.

        MCI reports "stopped" after a seek, and "resume" will not restart it,
        so the jump is done with "play from".
        """
        if self.path:
            self._mci("play %s from %d" % (self.alias, max(0, int(ms))))
            self.playing = True

    def mode(self):
        """'playing', 'paused', 'stopped' or '' when nothing is loaded."""
        if not self.path:
            return ""
        import ctypes
        buf = ctypes.create_unicode_buffer(64)
        if ctypes.windll.winmm.mciSendStringW(
                "status %s mode" % self.alias, buf, 63, 0):
            return ""
        return buf.value.lower()


class CuePreviewDialog(tk.Toplevel):
    """The cues that are about to be written, track by track, before writing.

    Left: every track with its audio check (how much of the track was heard,
    start to finish) and a tick box. Right: the selected track's cues drawn on
    its timeline in their Engine DJ colours, with a list of names and times.
    Double-click a cue (or press Play cue) to hear it from that point.
    Nothing is written until "Write to Engine DJ" is pressed.
    """

    def __init__(self, app, updates, previews, skipped=0):
        super().__init__(app)
        self.app = app
        self.title("Preview cues before writing")
        self.configure(bg=BG)
        self.transient(app)
        self.approved = None
        self.previews = previews
        self.ids = [tid for tid in updates if tid in previews]
        self.ticked = set(self.ids)
        try:
            set_app_icon(self)
        except Exception:
            pass

        head = ttk.Frame(self, padding=(14, 12, 14, 4))
        head.pack(fill="x")
        heard = sum(1 for t in self.ids if previews[t]["cover"] >= 0.98)
        ttk.Label(head, text="Preview cues before writing",
                  font=("Segoe UI", 13, "bold")).pack(anchor="w")
        txt = ("%d track(s) ready.  %d analysed from start to finish from the "
               "audio" % (len(self.ids), heard))
        if heard < len(self.ids):
            txt += ", %d from the beat grid only" % (len(self.ids) - heard)
        if skipped:
            txt += ".  %d skipped (already have cues)" % skipped
        ttk.Label(head, text=txt + ".  Nothing is written until you press "
                  "Write - a backup of m.db is made first; close Engine DJ.",
                  style="Muted.TLabel").pack(anchor="w")

        body = ttk.Frame(self, padding=(14, 6, 14, 6))
        body.pack(fill="both", expand=True)
        left = ttk.Frame(body)
        left.pack(side="left", fill="both")
        cols = ("tick", "title", "audio")
        self.tracks = ttk.Treeview(left, columns=cols, show="headings",
                                   selectmode="browse", height=16)
        self.tracks.heading("tick", text="Write")
        self.tracks.heading("title", text="Track")
        self.tracks.heading("audio", text="Analysed")
        self.tracks.column("tick", width=54, anchor="center", stretch=False)
        self.tracks.column("title", width=300)
        self.tracks.column("audio", width=150, stretch=False)
        sb = ttk.Scrollbar(left, orient="vertical", command=self.tracks.yview)
        self.tracks.configure(yscrollcommand=sb.set)
        sb.pack(side="right", fill="y")
        self.tracks.pack(side="left", fill="both", expand=True)
        for tid in self.ids:
            p = previews[tid]
            self.tracks.insert("", "end", iid=str(tid),
                               values=("\u2611", p["title"], p["audio"]))
        self.tracks.bind("<<TreeviewSelect>>", lambda e: self.show())
        self.tracks.bind("<Button-1>", self.on_click)
        self.tracks.bind("<space>", lambda e: self.toggle(self.current()))

        right = ttk.Frame(body, padding=(12, 0, 0, 0))
        right.pack(side="left", fill="both", expand=True)
        self.track_label = ttk.Label(right, text="", font=("Segoe UI", 11, "bold"))
        self.track_label.pack(anchor="w")
        self.canvas = CueCanvas(right, width=560)
        self.canvas.pack(fill="x", pady=(4, 8))
        cue_cols = ("pad", "name", "time", "bar")
        self.cue_list = ttk.Treeview(right, columns=cue_cols, show="headings",
                                     selectmode="browse", height=8)
        for c, w, t in (("pad", 44, "Pad"), ("name", 220, "Cue"),
                        ("time", 70, "Time"), ("bar", 70, "Bar")):
            self.cue_list.heading(c, text=t)
            self.cue_list.column(c, width=w, anchor="w" if c == "name" else "center")
        self.cue_list.pack(fill="both", expand=True)
        self.cue_list.bind("<Double-1>", lambda e: self.play_cue())
        # while a track is playing, picking a cue jumps straight to it
        self.cue_list.bind("<<TreeviewSelect>>", lambda e: self.cue_picked())
        for k in range(1, 9):       # keys 1-8 work like the pads
            self.bind(str(k), lambda e, i=k - 1: self.pick_cue(i))
        for i in range(8):
            self.cue_list.tag_configure("pad%d" % i)

        prow = ttk.Frame(right, padding=(0, 6, 0, 0))
        prow.pack(fill="x")
        ttk.Button(prow, text="\u25b6 Play cue", style="Accent.TButton",
                   command=self.play_cue).pack(side="left")
        ttk.Button(prow, text="\u25a0 Stop", command=self.stop).pack(side="left", padx=6)
        self.play_note = ttk.Label(prow, text="Double-click a cue or press 1-8 to hear it - while playing, click a cue to jump",
                                   style="Muted.TLabel")
        self.play_note.pack(side="left", padx=8)

        foot = ttk.Frame(self, padding=(14, 6, 14, 12))
        foot.pack(fill="x")
        ttk.Button(foot, text="Tick all", command=lambda: self.tick_all(True)).pack(side="left")
        ttk.Button(foot, text="Untick all", command=lambda: self.tick_all(False)).pack(side="left", padx=6)
        ttk.Button(foot, text="Write to Engine DJ", style="Accent.TButton",
                   command=self.ok).pack(side="right")
        ttk.Button(foot, text="Cancel", command=self.cancel).pack(side="right", padx=8)
        self.count = ttk.Label(foot, text="", style="Muted.TLabel")
        self.count.pack(side="right", padx=10)

        self.protocol("WM_DELETE_WINDOW", self.cancel)
        self.bind("<Escape>", lambda e: self.cancel())
        self.update_count()
        if self.ids:
            self.tracks.selection_set(str(self.ids[0]))
            self.tracks.focus(str(self.ids[0]))
        w, h = 1180, 640
        try:
            x = app.winfo_rootx() + max(0, (app.winfo_width() - w) // 2)
            y = app.winfo_rooty() + max(0, (app.winfo_height() - h) // 3)
            self.geometry("%dx%d+%d+%d" % (w, h, x, y))
        except Exception:
            self.geometry("%dx%d" % (w, h))
        self.minsize(900, 520)
        self.grab_set()
        self.focus_set()
        self.after(50, self.show)

    def current(self):
        sel = self.tracks.selection()
        return int(sel[0]) if sel else None

    def show(self):
        tid = self.current()
        if tid is None:
            return
        p = self.previews[tid]
        self.track_label.config(text="%s%s" % (
            p["title"], ("  -  " + p["artist"]) if p["artist"] else ""))
        self.canvas.show(p["cues"], p["length"])
        self.cue_list.delete(*self.cue_list.get_children())
        bars = p.get("bars") or []
        for i, (label, secs, rgba, _e) in enumerate(p["cues"]):
            colour = argb_hex(rgba)
            tag = "c%d_%d" % (tid, i)
            self.cue_list.tag_configure(tag, foreground=colour)
            bar = str(bars[i]) if i < len(bars) and bars[i] is not None else ""
            self.cue_list.insert("", "end", iid=str(i), tags=(tag,),
                                 values=("\u25a0 %d" % (i + 1), label,
                                         fmt_time(secs * 1000), bar))

    def on_click(self, event):
        if self.tracks.identify_column(event.x) == "#1":
            row = self.tracks.identify_row(event.y)
            if row:
                self.toggle(int(row))
                return "break"
        return None

    def toggle(self, tid):
        if tid is None:
            return
        if tid in self.ticked:
            self.ticked.discard(tid)
        else:
            self.ticked.add(tid)
        vals = list(self.tracks.item(str(tid), "values"))
        vals[0] = "\u2611" if tid in self.ticked else "\u2610"
        self.tracks.item(str(tid), values=vals)
        self.update_count()

    def tick_all(self, on):
        for tid in self.ids:
            if (tid in self.ticked) != on:
                self.toggle(tid)

    def update_count(self):
        self.count.config(text="%d of %d ticked" % (len(self.ticked), len(self.ids)))

    def cue_picked(self):
        tid = self.current()
        if tid is not None and getattr(self.app, "_player_track", None) == tid \
                and getattr(self.app.player, "playing", True):
            self.play_cue()

    def pick_cue(self, i):
        if str(i) in self.cue_list.get_children():
            self.cue_list.selection_set(str(i))
            self.cue_list.focus(str(i))
            self.play_cue()

    def play_cue(self):
        tid = self.current()
        sel = self.cue_list.selection()
        if tid is None:
            return
        i = int(sel[0]) if sel else 0
        p = self.previews[tid]
        if not p["cues"]:
            return
        label, secs = p["cues"][i][0], p["cues"][i][1]
        t = self.app.track_by_id(tid)
        path = (t or {}).get("full_path") or ""
        if not path or not os.path.isfile(path):
            self.play_note.config(text="Audio file not found for this track")
            return
        player = self.app.player
        try:
            if player.path != path:
                player.play(path)
            player.seek(int(secs * 1000))
        except OSError as e:
            self.play_note.config(text=str(e))
            return
        self.app._player_track = tid
        try:
            self.app.play_btn.config(text="\u2016 Pause")
        except Exception:
            pass
        self.play_note.config(text="Playing from %s (%s)" % (label, fmt_time(secs * 1000)))

    def stop(self):
        try:
            self.app.stop_play()
        except Exception:
            pass
        self.play_note.config(text="Double-click a cue or press 1-8 to hear it - while playing, click a cue to jump")

    def ok(self):
        self.stop()
        self.approved = set(self.ticked)
        self.grab_release()
        self.destroy()

    def cancel(self):
        self.stop()
        self.approved = None
        self.grab_release()
        self.destroy()


def fmt_time(ms):
    """Milliseconds as m:ss (or h:mm:ss for long files)."""
    if not ms or ms < 0:
        return "0:00"
    s = int(ms // 1000)
    if s >= 3600:
        return "%d:%02d:%02d" % (s // 3600, (s % 3600) // 60, s % 60)
    return "%d:%02d" % (s // 60, s % 60)


def crash_log_path():
    return os.path.join(settings_store.settings_dir(), "crash.log")


def log_crash(text):
    """Append an error to crash.log beside settings.json (never raises)."""
    try:
        os.makedirs(settings_store.settings_dir(), exist_ok=True)
        with open(crash_log_path(), "a", encoding="utf-8") as f:
            f.write("\n=== %s  Rollin Cue Generator %s ===\n%s\n"
                    % (time.strftime("%Y-%m-%d %H:%M:%S"), APP_VERSION, text))
    except Exception:
        pass


def install_crash_logging(root=None):
    """Errors that would close the window silently go to crash.log instead.

    The windowed exe has no console, so an error in a button's handler used
    to vanish. faulthandler also catches hard crashes (in Tk or a DLL).
    """
    def hook(kind, value, tb):
        log_crash("".join(traceback.format_exception(kind, value, tb)))
    sys.excepthook = hook
    try:
        import faulthandler
        os.makedirs(settings_store.settings_dir(), exist_ok=True)
        install_crash_logging._fh = open(crash_log_path(), "a", encoding="utf-8")
        faulthandler.enable(install_crash_logging._fh)
    except Exception:
        pass
    if root is not None:
        def tk_hook(kind, value, tb):
            text = "".join(traceback.format_exception(kind, value, tb))
            log_crash(text)
            try:
                messagebox.showerror(
                    "Rollin Cue Generator - something went wrong",
                    "%s\n\nThe program is still running. Details were saved to:\n%s"
                    % (value, crash_log_path()), parent=root)
            except Exception:
                pass
        root.report_callback_exception = tk_hook


class Cancelled(Exception):
    """Raised from a progress callback when the user presses Cancel."""


class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.cfg = settings_store.load()
        self.title(APP_NAME)
        self.geometry(self.cfg.get("window") or "1060x680")
        # tall enough for the header, the options, the lists, the buttons, the
        # player, the cue strip and the status line: below this Tk has to drop
        # the widgets packed last, and the cue strip would be the first to go
        self.minsize(900, 760)
        apply_theme(self)
        set_app_icon(self)
        self.lib = None
        self.rows = []
        self._curve_cache = {}          # audio loudness curves, per session
        self.playlists = []             # Engine DJ playlists, nested
        self.pl_ticks = set()           # playlist ids ticked for removal
        self.current_list = None        # playlist id shown on the right
        self.visible_ids = set()        # track ids shown; None = the whole library

        db_path = self.cfg.get("db_path") or os.path.join(DEFAULT_LIBRARY, "m.db")

        header = ttk.Frame(self, padding=(14, 12, 14, 4))
        header.pack(fill="x")
        ttk.Label(header, text=APP_NAME, style="Title.TLabel").pack(side="left")
        ttk.Label(header, text="hot cues straight into your Engine DJ library",
                  style="Subtitle.TLabel").pack(side="left", padx=(10, 0), pady=(3, 0))
        self.version_label = ttk.Label(header, text="v%s" % APP_VERSION,
                                       style="Subtitle.TLabel")
        self.version_label.pack(side="right", pady=(3, 0))

        top = ttk.Frame(self, padding=(14, 4, 14, 8))
        top.pack(fill="x")
        top.columnconfigure(1, weight=1)
        ttk.Label(top, text="Engine DJ database:").grid(row=0, column=0, sticky="w")
        self.db_var = tk.StringVar(value=db_path)
        ttk.Entry(top, textvariable=self.db_var).grid(
            row=0, column=1, sticky="we", padx=8)
        ttk.Button(top, text="Browse...", command=self.browse).grid(row=0, column=2)
        ttk.Button(top, text="Find my library",
                   command=self.find_my_library).grid(row=0, column=5, padx=(6, 0))
        ttk.Button(top, text="Settings...", command=self.open_settings).grid(
            row=0, column=6, padx=(6, 0))
        ttk.Button(top, text="Update \u25be", command=self.update_menu).grid(
            row=0, column=7, padx=(6, 0))
        self.full_var = tk.BooleanVar(value=False)
        ttk.Checkbutton(top, text="Full screen", variable=self.full_var,
                        command=self.toggle_full_screen).grid(
            row=1, column=6, columnspan=3, sticky="e", pady=(6, 0))
        ttk.Button(top, text="Load", style="Accent.TButton",
                   command=self.load).grid(row=0, column=3, padx=(8, 4))


        opts = ttk.Frame(self, padding=(14, 0, 14, 8))
        opts.pack(fill="x")
        ttk.Label(opts, text="Mode:").grid(row=0, column=0, sticky="w")
        _m = self.cfg.get("mode", "arrangement")
        self.mode_var = tk.StringVar(value=MODE_LABELS[MODES.index(_m)] if _m in MODES else _m)
        mode_box = ttk.Combobox(opts, textvariable=self.mode_var, width=34,
                                state="readonly", values=MODE_LABELS)
        mode_box.grid(row=0, column=1)
        mode_box.bind("<<ComboboxSelected>>", lambda *a: self.on_mode())

        ttk.Label(opts, text="Phrase length (bars):").grid(row=0, column=2, padx=(14, 4))
        self.bars_var = tk.IntVar(value=int(self.cfg.get("phrase_bars", 8) or 8))
        bars = ttk.Spinbox(opts, from_=1, to=64, textvariable=self.bars_var, width=5)
        bars.grid(row=0, column=3)
        bars.bind("<<Increment>>", lambda *a: self.save_settings())
        bars.bind("<<Decrement>>", lambda *a: self.save_settings())
        bars.bind("<FocusOut>", lambda *a: self.save_settings())

        self.overwrite_var = tk.BooleanVar(value=bool(self.cfg.get("overwrite", False)))
        ttk.Checkbutton(opts, text="Overwrite existing cues",
                        variable=self.overwrite_var,
                        command=self.save_settings).grid(row=0, column=4, padx=14)
        opts.columnconfigure(7, minsize=190)

        ttk.Label(opts, text="Filter:").grid(row=0, column=5, padx=(14, 4))
        self.filter_var = tk.StringVar()
        ttk.Entry(opts, textvariable=self.filter_var, width=20).grid(row=0, column=6)
        self.filter_var.trace_add("write", lambda *a: self.refresh())

        self.flat_var = tk.BooleanVar(value=bool(self.cfg.get("flat_import", False)))
        ttk.Checkbutton(opts, text="Add folder: this folder only (no subfolders)",
                        variable=self.flat_var,
                        command=self.save_settings).grid(row=1, column=0,
                                                         columnspan=3,
                                                         sticky="w", pady=(6, 0))

        # Left: the Engine DJ playlists (nested, exactly as Engine shows them)
        # Right: the tracks of the playlist selected on the left.
        panes = ttk.Panedwindow(self, orient="horizontal")


        left = ttk.Frame(panes, padding=(0, 0, 6, 0))
        panes.add(left, weight=1)
        plhead = ttk.Frame(left)
        plhead.pack(fill="x", pady=(0, 4))
        ttk.Label(plhead, text="PLAYLISTS", style="Subtitle.TLabel").pack(side="left")
        self.pl_ticked_label = ttk.Label(plhead, text="Ctrl+click to tick",
                                         style="Muted.TLabel")
        self.pl_ticked_label.pack(side="left", padx=(8, 0))
        ttk.Button(plhead, text="Duplicates",
                   command=self.find_duplicates).pack(side="right", padx=(0, 6))
        ttk.Button(plhead, text="All", width=4,
                   command=lambda: self.tick_all_playlists(True)).pack(side="right")
        ttk.Button(plhead, text="None", width=5,
                   command=lambda: self.tick_all_playlists(False)).pack(
                       side="right", padx=(0, 4))
        self.pl_tree = ttk.Treeview(left, show="tree", selectmode="browse",
                                    style="Playlist.Treeview",
                                    columns=("tick",), displaycolumns="tick",
                                    height=12)
        self.pl_tree.pack(fill="both", expand=True)
        self.pl_tree.bind("<<TreeviewSelect>>", lambda *a: self.on_playlist())
        self.pl_tree.bind("<Button-3>", self.playlist_menu)
        self.pl_tree.bind("<Delete>", lambda e: self.delete_playlist())
        # Ctrl+click (or a click in the tick column) ticks a playlist for
        # removing several at once; a plain click still opens one.
        self.pl_tree.column("#0", width=210)
        self.pl_tree.column("tick", width=30, anchor="center", stretch=False)
        self.pl_tree.bind("<Button-1>", self.pl_click, add="+")
        psb = ttk.Scrollbar(left, orient="vertical", command=self.pl_tree.yview)
        psb.place(relx=1.0, rely=0, relheight=1.0, anchor="ne")
        self.pl_tree.configure(yscrollcommand=psb.set)

        right = ttk.Frame(panes, padding=(6, 0, 0, 0))
        panes.add(right, weight=3)
        self.tracks_label = ttk.Label(right, text="TRACKS", style="Subtitle.TLabel")
        self.tracks_label.pack(anchor="w", pady=(0, 4))
        cols = ("id", "title", "artist", "bpm", "key", "cues", "status")
        self.tree = ttk.Treeview(right, columns=cols, show="headings",
                                 selectmode="extended", height=12)
        headings = {"id": "ID", "bpm": "BPM", "key": "Key", "cues": "Cues"}
        # fixed widths for everything except title/artist, so Key, Cues and
        # Status stay on screen when the window is narrow
        fixed = {"id": 46, "bpm": 60, "key": 52, "cues": 50, "status": 150}
        for c in cols:
            anchor = "center" if c in ("key", "cues") else ("e" if c == "bpm" else "w")
            self.tree.heading(c, text=headings.get(c, c.title()),
                              anchor="center" if anchor == "center" else "w")
            self.tree.column(c, width=fixed.get(c, 150), anchor=anchor,
                             stretch=c in ("title", "artist"), minwidth=40)

        tsb = ttk.Scrollbar(right, orient="vertical", command=self.tree.yview)
        tsb.place(relx=1.0, rely=0, relheight=1.0, anchor="ne")
        self.tree.configure(yscrollcommand=tsb.set)

        # ------------------------------------------------ preview player
        # (packed after the button row below, so it sits underneath it)
        player = ttk.Frame(self, padding=(14, 2, 14, 8))
        self.player = MusicPlayer()
        self.play_btn = ttk.Button(player, text="\u25b6 Play", width=9,
                                   style="Accent.TButton", command=self.toggle_play)
        self.play_btn.pack(side="left")
        ttk.Button(player, text="\u25a0 Stop", width=8,
                   command=self.stop_play).pack(side="left", padx=(4, 8))
        self.seek_var = tk.DoubleVar(value=0.0)
        self.seek = ttk.Scale(player, from_=0, to=1000, variable=self.seek_var,
                              command=self.on_seek, style="Player.Horizontal.TScale")
        self.seek.pack(side="left", fill="x", expand=True)
        self.play_time = ttk.Label(player, text="0:00 / 0:00", width=13,
                                   style="Muted.TLabel")
        self.play_time.pack(side="left", padx=(8, 0))
        self.now_playing = ttk.Label(player, text="Double-click a track to preview",
                                     style="Muted.TLabel")
        self.now_playing.pack(side="left", padx=(12, 0))

        # The selected track's cue points, in their stored colours
        self.cue_strip = ttk.Frame(self, padding=(14, 4, 14, 2), height=208)
        self.cue_strip.pack_propagate(False)
        # a lighter panel than the lists, so the cue strip reads as its own bar
        self.cue_canvas = CueCanvas(self.cue_strip, bg=FIELD)
        self.cue_canvas.pack(fill="both", expand=True)
        self._seek_dragging = False
        self._seek_guard = False
        self.seek.bind("<ButtonPress-1>", lambda e: setattr(self, "_seek_dragging", True))
        self.seek.bind("<ButtonRelease-1>", self.on_seek_done)
        self.tree.bind("<<TreeviewSelect>>", lambda *a: self.show_cues())
        self.tree.bind("<Double-1>", lambda e: self.toggle_play())
        self.tree.bind("<space>", lambda e: (self.toggle_play(), "break")[1])
        for widget in (self, self.tree, self.pl_tree):
            widget.bind("<F11>", lambda e: (self.toggle_full_screen(), "break")[1])
            widget.bind("<Escape>", self._escape)
        self.tree.bind("<Down>", self._arrow_preview)
        self.tree.bind("<Up>", self._arrow_preview)
        self._player_track = None
        self.after(500, self.tick_player)

        bottom = ttk.Frame(self, padding=(14, 6, 14, 8))
        bottom.pack(fill="x")
        # the main button is packed first, so a narrow window squeezes the
        # small selection buttons rather than it
        ttk.Button(bottom, text="Generate cues", style="Accent.TButton",
                   command=self.generate).pack(side="right")
        ttk.Button(bottom, text="Select all", command=self.select_all).pack(side="left")
        ttk.Button(bottom, text="Select none", command=self.select_none).pack(
            side="left", padx=6)
        ttk.Button(bottom, text="Without cues",
                   command=self.select_without_cues).pack(side="left")
        ttk.Button(bottom, text="Whole playlist",
                   command=self.select_playlist).pack(side="left", padx=(6, 0))
        ttk.Button(bottom, text="Add files...",
                   command=self.add_files).pack(side="left", padx=(10, 4))
        ttk.Button(bottom, text="Add folder...",
                   command=self.add_folder).pack(side="left", padx=(0, 6))
        ttk.Button(bottom, text="Delete selected...", style="Danger.TButton",
                   command=self.delete_tracks).pack(side="right", padx=(8, 8))
        ttk.Button(bottom, text="Remove playlists...",
                   command=self.remove_playlists).pack(side="right", padx=(6, 0))

        # each button as wide as its own label, so the row fits a 1200 px
        # window at 125% scaling
        for b in bottom.winfo_children():
            if b.winfo_class() == "TButton" and b.cget("text") != "Generate cues":
                b.configure(width=0, padding=(8, 5))
        player.pack(fill="x")
        # bottom-most first: Tk gives a packed widget the space left below the
        # ones packed before it, so these are packed from the bottom upwards
        self.status = ttk.Label(self, text="Load your Engine DJ database to begin.",
                                style="Muted.TLabel", padding=(14, 2, 14, 10))
        self.status.pack(side="bottom", fill="x")
        self.progress_row = ttk.Frame(self)
        self.progress = ttk.Progressbar(self.progress_row, mode="determinate",
                                        maximum=100)
        self.cancel_btn = ttk.Button(self.progress_row, text="Cancel",
                                     style="Danger.TButton",
                                     command=self.cancel_work)
        self._cancel = False
        self.tree.pack(fill="both", expand=True)
        self._window_saved = None
        # the playlist/track panes take the space that is left, so everything
        # below them (buttons, player, progress, status) is always on screen
        panes.pack(fill="both", expand=True, padx=14, pady=(0, 6), before=bottom)

        self.protocol("WM_DELETE_WINDOW", self.on_close)
        self.after(1500, self.maybe_auto_check)

        # footer, bottom up: Tk gives a packed widget the space left below the
        # ones packed before it, so the order they are packed in decides which
        # of them survives when the window is short
        for w in (self.status, self.progress_row, self.cue_strip):
            try:
                w.pack_forget()
            except tk.TclError:
                pass
        self.status.pack(side="bottom", fill="x")
        self.cue_strip.pack(side="bottom", fill="x")
        self.cue_strip.pack_propagate(False)
        self.cue_strip.configure(height=self.cue_canvas.HEIGHT + 8)
        self.cue_canvas.pack_configure(fill="both", expand=True)

        self.show_cues()

        # Reopen the last database straight away, if the user wants that.
        if self.cfg.get("remember_db", True) and db_path and os.path.isfile(db_path):
            self.after(80, self.load)

    # ------------------------------------------------------------- player
    def track_by_id(self, tid):
        return next((t for t in self.rows if t["id"] == tid), None)

    def preview_track(self):
        """The track to preview: the selection, else the row under the cursor."""
        sel = self.tree.selection()
        if not sel:
            return None
        return self.track_by_id(int(sel[0]))

    def show_cues(self):
        """Draw the selected track's cue points in their stored colours."""
        if not hasattr(self, "cue_canvas"):
            return
        sel = self.tree.selection()
        if not sel:
            self.cue_canvas.show([], 0, "Select a track to see its cue points")
            return
        tid = int(sel[0])
        track = self.track_by_id(tid)
        cues, total = track_cue_preview(self.lib, track)
        if not cues:
            if not self.lib:
                msg = "Load your Engine DJ database first"
            elif existing_cue_count(self.lib.performance_data(tid)):
                msg = "Cues stored in a form this app does not read"
            else:
                msg = ("No cue points yet - Generate cues with the Song "
                       "Structure preset")
            self.cue_canvas.show([], total, msg)
            return
        self.cue_canvas.show(cues, total)

    def toggle_play(self):
        """Play / pause the selected track (double-clicking a row does this)."""
        t = self.preview_track()
        if not t:
            self.status.config(text="Select a track first, then press Play.")
            return
        path = t.get("full_path") or ""
        if not path or not os.path.isfile(path):
            self.now_playing.config(text="File not found for this track")
            self.status.config(text="Cannot preview: the audio file is missing "
                                    "for %s" % (t.get("title") or "this track"))
            return
        if self._player_track == t["id"] and self.player.path:
            if self.player.playing:
                self.player.pause()
                self.play_btn.config(text="\u25b6 Play")
            else:
                self.player.resume()
                self.play_btn.config(text="\u2016 Pause")
            return
        try:
            self.player.play(path)
        except OSError as e:
            self.now_playing.config(text="Cannot play this file")
            self.status.config(text="Cannot preview %s: %s"
                                    % (os.path.basename(path), e))
            return
        self._player_track = t["id"]
        self.play_btn.config(text="\u2016 Pause")
        title = t.get("title") or os.path.basename(path)
        artist = t.get("artist") or ""
        self.now_playing.config(text="%s%s" % (title, ("  -  " + artist) if artist else ""))
        total = self.player.length_ms()
        self.seek.configure(to=max(1, total))
        self.play_time.config(text="0:00 / %s" % fmt_time(total))
        self.status.config(text="Previewing %s" % os.path.basename(path))

    def _escape(self, _event=None):
        if self.full_var.get():
            self.leave_full_screen()
            return "break"
        return None

    def _arrow_preview(self, _event=None):
        """Up/Down still move the selection, and start that track playing."""
        self.after(30, self.preview_if_playing)

    def preview_if_playing(self):
        """Follow the selection while something is playing (or paused)."""
        if not self.player.path:
            return
        t = self.preview_track()
        if not t or t["id"] == self._player_track:
            return
        path = t.get("full_path") or ""
        if path and os.path.isfile(path):
            self.toggle_play()

    def stop_play(self):
        self.player.stop()
        self._player_track = None
        self.play_btn.config(text="\u25b6 Play")
        self.seek_var.set(0)
        self.play_time.config(text="0:00 / 0:00")
        self.now_playing.config(text="Double-click a track to preview")

    def on_seek(self, _value=None):
        """Dragging the slider moves playback (guarded against the tick)."""
        if not self._seek_dragging or not self.player.path:
            return
        self._seek_guard = True
        self.play_time.config(text="%s / %s" % (
            fmt_time(float(self.seek_var.get())),
            fmt_time(self.player.length_ms())))
        self._seek_guard = False

    def on_seek_done(self, _event=None):
        self._seek_dragging = False
        if not self.player.path:
            return
        self.player.seek(float(self.seek_var.get()))
        if self.player.mode() in ("paused", "stopped") and self._player_track:
            self.player.resume()
            self.play_btn.config(text="\u2016 Pause")

    def tick_player(self):
        """Update the slider and clock; stop cleanly at the end of a track."""
        try:
            if self.player.path:
                mode = self.player.mode()
                if mode == "stopped" and not self._seek_dragging:
                    self.play_time.config(text="%s / %s" % (
                        fmt_time(self.player.length_ms()),
                        fmt_time(self.player.length_ms())))
                    self.player.stop()
                    self._player_track = None
                    self.play_btn.config(text="\u25b6 Play")
                    self.seek_var.set(0)
                elif not self._seek_dragging:
                    pos = self.player.position_ms()
                    self.seek_var.set(min(pos, self.player.length_ms() or pos))
                    self.play_time.config(text="%s / %s" % (
                        fmt_time(pos), fmt_time(self.player.length_ms())))
        except Exception:
            pass
        self.after(500, self.tick_player)

    # ------------------------------------------------------------ progress
    def progress_begin(self, label, total=100):
        """Show the bar and its Cancel button, put it at 0, clear Cancel."""
        self._cancel = False
        self._progress_label = label
        self.progress.configure(maximum=max(1, total), value=0)
        if not self.cancel_btn.winfo_ismapped():
            self.cancel_btn.pack(side="right", padx=(8, 0))
        self.progress.pack(side="left", fill="x", expand=True, padx=(0, 4))
        self.progress_row.pack(side="bottom", fill="x", padx=14, pady=(2, 6),
                               before=self.cue_strip)
        self.cancel_btn.config(state="normal")
        self.status.config(text="%s 0/%d" % (label, total))
        self.update_idletasks()

    def progress_step(self, done, total, detail=""):
        """Move the bar. Called from the work itself, so it must stay cheap.

        This is also where Cancel is noticed: the work calls back here once per
        track (or per row written), so a press stops it at the next track.
        """
        if getattr(self, "_cancel", False):
            raise Cancelled()
        self.progress.configure(maximum=max(1, total), value=done)
        text = "%s %d/%d" % (getattr(self, "_progress_label", "Working"), done, total)
        if detail and not text.endswith(detail):
            text += "  -  %s" % detail
        self.status.config(text=text)
        self.update_idletasks()

    def cancel_work(self):
        """The Cancel button: stop at the next track."""
        self._cancel = True
        self.cancel_btn.config(state="disabled")
        self.status.config(text="Cancelling ...")
        self.update_idletasks()

    def progress_end(self, text=None):
        """Fill the bar, then hide it and show `text` (or leave the label)."""
        self.progress.configure(value=self.progress.cget("maximum"))
        self.update_idletasks()
        if text:
            self.status.config(text=text)
        # hide it again once the work is done, so it only shows while busy
        self.progress.configure(value=0)
        self.progress_row.pack_forget()
        self.cancel_btn.pack_forget()
        self._cancel = False
        self.update_idletasks()

    # ------------------------------------------------------------ settings
    def on_mode(self):
        """A DJ preset picked in the box loads its cue settings."""
        key = self.mode_key()
        if key in autocue.PRESETS:
            self.cfg = settings_store.load()
            self.cfg["preset"] = key
            self.cfg["mode"] = key
            self.cfg["mik"] = dict(self.cfg.get("mik") or {})
            self.cfg["mik"].update(autocue.PRESETS[key]["opts"])
            settings_store.save(self.cfg)
            self.status.config(text="%s preset loaded - see Settings for the "
                                    "cue template." % autocue.PRESETS[key]["label"])
        self.save_settings()

    def mode_key(self):
        """The stored mode name, whichever way the combobox shows it."""
        v = self.mode_var.get()
        return MODES[MODE_LABELS.index(v)] if v in MODE_LABELS else v

    def save_settings(self):
        self.remember_window()
        self.cfg["db_path"] = self.db_var.get().strip()
        self.cfg["mode"] = self.mode_key()
        try:
            self.cfg["phrase_bars"] = int(self.bars_var.get())
        except (tk.TclError, ValueError):
            pass
        self.cfg["overwrite"] = bool(self.overwrite_var.get())
        try:
            self.cfg["flat_import"] = bool(self.flat_var.get())
        except AttributeError:
            pass
        settings_store.save(self.cfg)

    def remember_window(self):
        """Keep the window's size and place, once it has one worth keeping.

        Called before every save, but only a window the user has moved or
        resized since it opened is recorded - a launch must not overwrite the
        saved size with the default one Tk gave it.
        """
        try:
            if self.full_var.get():
                return
            w, h = self.winfo_width(), self.winfo_height()
            if w < 200 or h < 200:          # not drawn yet
                return
            geo = self.geometry()
            size = geo.split("+")[0].split("-")[0]
            if self._window_saved and size == self._window_saved:
                return
            if not self._window_saved and \
                    geo.split("+")[0] == (self.cfg.get("window") or "").split("+")[0]:
                return                      # still at the saved size
            self._window_saved = size
            x, y = self.winfo_x() + 4, self.winfo_y() + 4
            self.cfg["window"] = "%dx%d+%d+%d" % (w, h, x, y)
        except (tk.TclError, AttributeError):
            pass

    def on_close(self):
        if getattr(self, "_busy", False):     # stop the analysis first
            self.cancel_work()
            self.after(200, self.on_close)
            return
        if self.full_var.get():
            try:
                self.attributes("-fullscreen", False)
            except tk.TclError:
                pass
        try:
            self.player.stop()
        except Exception:
            pass
        # geometry() adds the window decoration, so a window opened at the
        # saved position drifts down-right every launch; take the position
        # from winfo_x/y, which does not include the frame
        try:
            w = self.winfo_width()
            h = self.winfo_height()
            x = self.winfo_x() + 4            # border width, for the frame
            y = self.winfo_y() + 4
            if self.state() == "zoomed":
                self.cfg["window"] = "%dx%d+%d+%d" % (w, h, x, y)
            else:
                self.cfg["window"] = "%dx%d+%d+%d" % (w, h, x, y)
        except tk.TclError:
            pass
        self.save_settings()
        self.destroy()

    # ------------------------------------------------------------- actions
    def find_my_library(self):
        """Look for an Engine DJ database on this PC and load the first one."""
        found = find_libraries()
        if not found:
            messagebox.showinfo(
                "Rollin Cue Generator",
                "No Engine DJ library found in the usual places.\n\n"
                "Use Browse... to point the app at your "
                "'Engine Library\\Database2\\m.db'.")
            return
        self.db_var.set(found[0])
        self.load()
        if len(found) > 1:
            self.status.config(text="Found %d libraries; using %s - Browse... "
                                    "to pick another." % (len(found), found[0]))

    def browse(self):
        initial = self.cfg.get("last_dir") or os.path.dirname(self.db_var.get())
        p = filedialog.askopenfilename(title="Select m.db", initialdir=initial,
                                       filetypes=[("Engine database", "*.db"),
                                                  ("All files", "*.*")])
        if p:
            self.db_var.set(p)
            self.cfg["last_dir"] = os.path.dirname(p)
            self.save_settings()
            self.load()

    # ------------------------------------------------------------- updates
    def update_menu(self):
        """The Update button: check online, or install from a USB stick."""
        menu = tk.Menu(self, tearoff=0, bg=FIELD, fg=TEXT, activebackground=ACCENT,
                       activeforeground=ACCENT_TEXT, bd=0)
        menu.add_command(label="Check for updates online...",
                         command=self.check_updates)
        menu.add_command(label="Update from a USB stick / folder...",
                         command=self.update_from_stick)
        if updater.can_self_update():
            menu.add_separator()
            menu.add_command(
                label="Update this copy in place (no install)",
                command=self.update_in_place)
        elif updater.installed_copy():
            menu.add_separator()
            menu.add_command(
                label="Reinstall / repair (needs the setup file)",
                command=self.repair_hint)
        x = self.winfo_pointerx()
        y = self.winfo_pointery()
        try:
            menu.tk_popup(x, y)
        finally:
            menu.grab_release()

    def check_updates(self, quiet=False):
        """Ask the update address whether a newer version exists.

        quiet=True is the once-a-day check at start-up: it says nothing unless
        there really is a new version (or the user asks again with Update).
        """
        url = (self.cfg.get("update_url") or "").strip()
        if not url:
            if quiet:
                return
            messagebox.showinfo(
                "Updates",
                "This build has no update address set, so it cannot look for "
                "new versions.\n\nSet one in Settings > Updates (the address "
                "of the update.json file the program was published with).\n\n"
                "You are running version %s." % APP_VERSION)
            return
        self.cfg["last_update_check"] = int(time.time())
        self.save_settings()
        self.update_idletasks()               # show the button press at once
        if not quiet:
            self.status.config(text="Checking for updates ...")
            self.update_idletasks()
        result = updater.check(url, current=APP_VERSION)
        if not result.get("ok"):
            if not quiet:
                messagebox.showwarning("Updates", result.get("error")
                                       or "Could not check for updates.")
                self.status.config(text="Update check failed.")
            return
        if not result["newer"]:
            if not quiet:
                messagebox.showinfo("Updates",
                                    "You have the latest version (%s)."
                                    % APP_VERSION)
                self.status.config(text="Up to date - version %s." % APP_VERSION)
            return
        self.offer_update(result)

    def offer_update(self, info):
        """A newer version was found: ask, then download it."""
        notes = info.get("notes") or ""
        msg = "A newer version is available: %s\nYou have %s." % (
            info["version"], APP_VERSION)
        if notes:
            msg += "\n\nWhat's new:\n" + notes
        msg += "\n\nDownload it now? It is saved to your Downloads folder and "
        msg += "checked before it is opened. Your settings are kept."
        self.status.config(text="Update %s available." % info["version"])
        if not messagebox.askyesno("Update available", msg):
            return
        if not info.get("url"):
            messagebox.showwarning("Updates",
                                   "The update file does not say where to "
                                   "download the new version from.")
            return
        folder = updater.downloads_folder()
        self.progress_begin("Downloading update", 100)
        try:
            def step(done, total):
                pct = int(100.0 * done / total) if total else 0
                self.progress_step(pct, 100, "%d KB" % (done // 1024))
            path = updater.download(info["url"], folder, info.get("sha256") or "",
                                    progress=step)
        except Cancelled:
            self.progress_end("Download cancelled.")
            return
        except Exception as e:
            self.progress_end()
            messagebox.showerror("Update failed", str(e))
            self.status.config(text="Update download failed: %s" % e)
            return
        self.progress_end("Downloaded %s." % os.path.basename(path))
        self.apply_update(path, info["version"])

    def apply_update(self, path, version):
        """Put an update in place: replace the exe, or run the installer.

        The portable .exe replaces itself and restarts - nothing to install,
        no shortcuts touched. An installed copy is updated by the setup file,
        because that is what keeps the Start menu shortcut and the uninstall
        entry right.
        """
        if updater.can_self_update():
            if messagebox.askyesno(
                    "Update to %s" % version,
                    "Version %s is ready.\n\nAutoCue will close, replace itself "
                    "with the new version and start again - nothing to install, "
                    "and your settings stay as they are.\n\nUpdate now?"
                    % version):
                try:
                    updater.install_in_place(path)
                except Exception as e:
                    messagebox.showerror("Update", str(e))
                    self.status.config(text="Update not applied: %s" % e)
                    return
                self.status.config(text="Updating - Rollin Cue Generator restarts in a moment.")
                self.update_idletasks()
                self.destroy()
                return
            self.status.config(text="Update saved to %s - Update again to "
                                    "apply it." % path)
            return
        if messagebox.askyesno(
                "Update downloaded",
                "Version %s has been downloaded to:\n%s\n\n"
                "Run the installer now?\n\nClose Rollin Cue Generator first if it asks - "
                "the installer replaces the program and your settings stay."
                % (version, path)):
            try:
                updater.run_installer(path)
                self.status.config(text="Installer started - close Rollin Cue Generator "
                                        "when it asks.")
            except Exception as e:
                messagebox.showerror("Update", "Could not start the installer:"
                                     "\n%s" % e)
        else:
            self.status.config(text="Update saved to %s" % path)

    def repair_hint(self):
        """An installed copy: say how it updates, and where it lives."""
        messagebox.showinfo(
            "Rollin Cue Generator",
            "This copy was put here by the Rollin Cue Generator setup file, so updates go "
            "through it: run the newer Rollin-Cue-Generator-Setup-<version>.exe and "
            "press Next - nothing needs removing first, and your settings and "
            "library stay as they are.\n\nIt is installed in:\n%s\n\n"
            "To update without a setup file at all, download the portable "
            "AutoCueEngineDJ.exe and keep it in a folder of your own (not "
            "Program Files): that copy updates itself."
            % (os.path.dirname(updater.app_path()) or "?"))
        self.status.config(text="Installed copy - updates go through the "
                                "Rollin Cue Generator setup file.")

    def update_in_place(self):
        """Replace this portable .exe with a newer one picked from disk.

        Nothing is installed: the chosen AutoCueEngineDJ.exe is checked to be a
        newer version, then swapped in when Rollin Cue Generator closes, and the new version
        starts itself.
        """
        path = filedialog.askopenfilename(
            title="Choose the newer AutoCueEngineDJ.exe",
            initialdir=updater.downloads_folder(), parent=self,
            filetypes=[("Rollin Cue Generator program", "AutoCueEngineDJ.exe"),
                       ("Programs", "*.exe"), ("All files", "*.*")])
        if not path:
            return
        if not os.path.isfile(path):
            messagebox.showwarning("Update", "That file is not there.")
            return
        version = updater.file_version(path)
        if version and not updater.is_newer(version, APP_VERSION):
            messagebox.showinfo("Update",
                                "That is version %s - not newer than the %s you "
                                "have. Nothing changed." % (version, APP_VERSION))
            return
        shown = version or "newer"
        if not messagebox.askyesno(
                "Update to %s" % shown,
                "Replace this copy (version %s) with %s?\n\nAutoCue will close, "
                "swap the file and start the new version. Your settings and "
                "your Engine DJ library stay as they are."
                % (APP_VERSION, shown)):
            return
        try:
            updater.install_in_place(path)
        except Exception as e:
            messagebox.showerror("Update", str(e))
            self.status.config(text="Update not applied: %s" % e)
            return
        self.status.config(text="Updating - Rollin Cue Generator restarts in a moment.")
        self.update_idletasks()
        self.destroy()

    def update_from_stick(self):
        """Install an update from a USB stick (or any folder) - no internet.

        Looks for update.json on every drive and in Downloads, reads the
        version out of it, checks the installer beside it, and runs it.
        """
        self.status.config(text="Looking for an update file on your drives ...")
        self.update_idletasks()
        files = updater.find_update_files()
        picked = None
        if files:
            infos = [updater.read_update_file(p) for p in files]
            newer = [i for i in infos if i.get("ok") and i["newer"]]
            if len(files) == 1:
                picked = infos[0]
            else:
                picked = self.choose_update_file(infos)
            if picked is None:
                self.status.config(text="Nothing chosen - no update installed.")
                return
        if picked is None:
            picked = self.choose_update_file(None, ask_folder=True)
            if picked is None:
                self.status.config(text="No update installed.")
                return
        if not picked.get("ok"):
            messagebox.showwarning("Update from USB", picked.get("error")
                                   or "That file could not be read.")
            self.status.config(text="Update file could not be read.")
            return
        installer = updater.local_installer(picked)
        msg = ("Update file found:\n%s\n\nVersion %s (you have %s)."
               % (picked["local"], picked["version"], APP_VERSION))
        if picked["notes"]:
            msg += "\n\nWhat's new:\n" + picked["notes"]
        if not picked["newer"]:
            msg += "\n\nThat is not newer than the version you have."
            if not messagebox.askyesno("Update from USB", msg + "\n\nRun it "
                                       "anyway?", icon="warning"):
                self.status.config(text="Nothing installed.")
                return
        elif installer:
            msg += ("\n\nInstall it now? The installer replaces the program; "
                    "your settings and your Engine DJ library stay as they are.")
            if not messagebox.askyesno("Update from USB", msg):
                self.status.config(text="Nothing installed.")
                return
        else:
            messagebox.showinfo("Update from USB",
                                msg + "\n\nThere is no installer file next to "
                                "it. Put the Rollin Cue Generator setup .exe in the same "
                                "folder on the stick and try again.")
            self.status.config(text="Installer file not found next to the "
                                    "update file.")
            return
        if not installer:
            return
        if picked.get("sha256"):
            got = updater.sha256_of(installer)
            if got != picked["sha256"]:
                messagebox.showerror("Update from USB",
                                     "The installer on the stick does not match "
                                     "the update file (SHA-256 %s). Nothing was "
                                     "installed - copy it again." % got[:12])
                self.status.config(text="Installer failed its check - nothing "
                                        "installed.")
                return
        self.apply_update(installer, picked["version"])

    def choose_update_file(self, infos=None, ask_folder=False):
        """Pick one update file from a small list (or browse to one)."""
        top = tk.Toplevel(self)
        top.title("Update from USB")
        top.transient(self)
        top.configure(bg=BG)
        top.resizable(False, False)
        body = ttk.Frame(top, padding=14)
        body.pack(fill="both", expand=True)
        ttk.Label(body, text="Choose the update file to install",
                  style="H1.TLabel").pack(anchor="w")
        result = {"value": None}
        var = tk.StringVar()
        if infos:
            ttk.Label(body, text="Found on your drives:").pack(anchor="w",
                                                               pady=(8, 2))
            for info in infos:
                label = "%s  -  version %s  (%s)" % (
                    info.get("local"), info.get("version") or "?",
                    "newer" if info.get("newer") else "not newer")
                ttk.Radiobutton(body, text=label, value=info.get("local"),
                                variable=var).pack(anchor="w")
            var.set(infos[0].get("local"))
        browse = ttk.Frame(body)
        browse.pack(fill="x", pady=(10, 0))
        ttk.Label(browse, text="or a file:").pack(side="left")
        ttk.Entry(browse, textvariable=var, width=54).pack(side="left", padx=6)

        def pick_file():
            p = filedialog.askopenfilename(
                parent=top, title="Update file (update.json)",
                filetypes=[("Update file", "update.json"), ("JSON", "*.json"),
                           ("All files", "*.*")])
            if p:
                var.set(p)

        ttk.Button(browse, text="Browse...", command=pick_file).pack(side="left")

        def ok():
            path = var.get()
            if not path:
                return
            match = next((i for i in (infos or []) if i.get("local") == path),
                         None)
            result["value"] = match or updater.read_update_file(path)
            top.destroy()

        row = ttk.Frame(body)
        row.pack(fill="x", pady=(14, 0))
        ttk.Button(row, text="Cancel", command=top.destroy).pack(side="right")
        ttk.Button(row, text="Continue", style="Accent.TButton",
                   command=ok).pack(side="right", padx=6)
        top.grab_set()
        self.wait_window(top)
        return result["value"]

    def maybe_auto_check(self):
        """One quiet check a day, only when an update address is set."""
        if not self.cfg.get("check_updates", True):
            return
        if not (self.cfg.get("update_url") or "").strip():
            return
        last = int(self.cfg.get("last_update_check") or 0)
        if time.time() - last < 24 * 3600:
            return
        self.check_updates(quiet=True)

    # -------------------------------------------------------- full screen
    def toggle_full_screen(self):
        """The Full screen tick, and F11 in either list."""
        if self.full_var.get():
            self.go_full_screen()
        else:
            self.leave_full_screen()

    def go_full_screen(self):
        """Fill the screen with no title bar; Esc or F11 brings it back."""
        self._windowed_geometry = self.geometry()
        self.full_var.set(True)
        try:
            self.attributes("-fullscreen", True)
        except tk.TclError:
            self.state("zoomed")
        self.status.config(text="Full screen - press Esc or F11 to go back.")

    def leave_full_screen(self):
        self.full_var.set(False)
        try:
            self.attributes("-fullscreen", False)
        except tk.TclError:
            pass
        geom = getattr(self, "_windowed_geometry", None)
        if geom:
            self.geometry(geom)
        self.status.config(text="Back to the window.")

    def open_settings(self):
        SettingsWindow(self, on_saved=self.apply_settings)

    def apply_settings(self, cfg):
        """Push settings saved in the Settings window into this window."""
        self.cfg = cfg
        if cfg.get("db_path"):
            self.db_var.set(cfg["db_path"])
        _m = cfg.get("mode", "arrangement")
        self.mode_var.set(MODE_LABELS[MODES.index(_m)] if _m in MODES else _m)
        self.bars_var.set(int(cfg.get("phrase_bars", 8) or 8))
        self.overwrite_var.set(bool(cfg.get("overwrite", False)))
        # cue names/colours and the text size are read straight from settings
        # whenever cues are made, so only the look has to be re-applied here
        try:
            apply_theme(self)
        except Exception:
            pass
        self.status.config(text="Settings saved.")

    def add_files(self):
        """Add audio files - or a whole folder - to Engine DJ and cue them."""
        if not self.lib:
            messagebox.showinfo("Rollin Cue Generator", "Load your Engine DJ database first.")
            return
        exts = self.cfg.get("import_exts") or [e for _n, e in AUDIO_TYPES]
        patterns = " ".join("*" + e for e in exts)
        files = filedialog.askopenfilenames(
            title="Add audio files (Cancel, then use Add folder for a whole folder)",
            initialdir=self.cfg.get("last_dir") or os.path.expanduser("~"),
            filetypes=[("Audio files", patterns), ("All files", "*.*")])
        if not files:
            return
        self.cfg["last_dir"] = os.path.dirname(files[0])
        self.save_settings()
        self.import_and_cue(list(files))

    def add_folder(self):
        """Add every audio file in a folder (and its subfolders) in one go."""
        if not self.lib:
            messagebox.showinfo("Rollin Cue Generator", "Load your Engine DJ database first.")
            return
        folder = filedialog.askdirectory(
            title="Add every audio file in this folder",
            initialdir=self.cfg.get("last_dir") or os.path.expanduser("~"))
        if not folder:
            return
        exts = self.cfg.get("import_exts") or [e for _n, e in AUDIO_TYPES]
        self.status.config(text="Scanning %s ..." % folder)
        self.update_idletasks()
        files = scan_folder(folder, exts, recurse=not self.flat_var.get())
        if not files:
            messagebox.showinfo(
                "No audio files",
                "No %s files found in that folder%s.\n\n"
                "Tick 'Include subfolders' to look in the folders inside it."
                % ("/".join(e.lstrip(".") for e in exts),
                   "" if self.flat_var.get() else ""))
            self.status.config(text="No audio files in %s" % folder)
            return
        self.cfg["last_dir"] = folder
        self.save_settings()
        self.import_and_cue(files, folder=folder)

    def import_and_cue(self, files, folder=None):
        """Add `files` to the library, then cue exactly those tracks."""
        exts = self.cfg.get("import_exts") or [e for _n, e in AUDIO_TYPES]
        where = folder or os.path.dirname(files[0])
        msg = ("%d audio file(s) from\n%s\n\nwill be added to your Engine DJ "
               "library%s.\n\nA full backup of m.db is made first, then hot "
               "cues are put on the new tracks (%s mode).\n\n"
               "Engine DJ must be closed for this to work.\n\nGo ahead?"
               % (len(files), where,
                  " (subfolders included)" if folder and not self.flat_var.get() else "",
                  self.mode_var.get()))
        if not messagebox.askyesno("Add and auto-cue", msg):
            self.status.config(text="Cancelled - nothing added.")
            return

        # a per-file bar over adding, then over the cue analysis of the new ones
        self.progress_begin("Adding files", len(files))
        try:
            results = library_import.add_files(
                self.lib.db_path, files,
                default_bpm=self.cfg.get("default_bpm") or 128,
                progress=self.progress_step)
        except Cancelled:
            self.progress_end("Cancelled - the files added before you pressed "
                              "Cancel are in your library.")
            self.load()
            return
        except Exception as e:
            self.progress_end()
            messagebox.showerror("Could not add files", str(e))
            self.status.config(text="Adding files failed: %s" % e)
            return
        self.progress_end()

        added = [r for r in results if r[1] == "added"]
        failed = [r for r in results if r[1].startswith("failed")]
        present = [r for r in results if r[1] == "already in library"]
        backup = next((r[1] for r in results if r[0] == "<backup>"), "")
        self.load()                      # so the new tracks appear in the list
        new_ids = [r[2] for r in added if r[2]]

        if not new_ids:
            msg = "Nothing new added"
            if present:
                msg += " - %d file(s) were already in the library" % len(present)
            if failed:
                msg += ", %d failed" % len(failed)
            self.status.config(text=msg + ".")
            messagebox.showinfo("Rollin Cue Generator", msg + ".")
            return

        # Cue exactly the tracks just added.
        self.tree.selection_set([str(i) for i in new_ids if self.tree.exists(str(i))])
        written, skipped = self.write_cues(new_ids)

        lines = ["Added %d file(s) to the library." % len(added)]
        if present:
            lines.append("%d were already in the library (skipped)." % len(present))
        if failed:
            lines.append("%d could not be read and were skipped:" % len(failed))
            for r in failed[:6]:
                lines.append("   %s - %s" % (os.path.basename(r[0]), r[1]))
            if len(failed) > 6:
                lines.append("   ... and %d more" % (len(failed) - 6))
        lines.append("")
        lines.append("Wrote hot cues to %d track(s)%s."
                     % (written, (" (%d already had cues)" % skipped) if skipped else ""))
        if backup:
            lines.append("Backup: %s" % backup)
        lines.append("")
        lines.append("Start Engine DJ to see the new tracks and their cues.")
        messagebox.showinfo("Rollin Cue Generator", "\n".join(lines))
        self.status.config(text="Added %d, cued %d. Backup: %s"
                                % (len(added), written, backup or "-"))

    def load(self):
        try:
            self.lib = EngineLibrary(self.db_var.get())
        except Exception as e:
            messagebox.showerror("Cannot open database", str(e))
            return
        self.save_settings()
        self.rows = self.lib.tracks()
        base = os.path.dirname(os.path.dirname(os.path.abspath(self.lib.db_path)))
        for t in self.rows:
            p = t.get("path") or ""
            t["full_path"] = os.path.normpath(os.path.join(base, p)) if p else ""
            t["sample_rate"] = 44100.0
        self.load_playlists()
        self.refresh()
        self.status.config(text="Loaded %d tracks in %d playlist(s) from %s"
                                % (len(self.rows), len(self.playlists), self.lib.db_path))

    # ---------------------------------------------------------- playlists
    def load_playlists(self):
        """Fill the left pane with the Engine DJ playlist tree."""
        self.pl_tree.delete(*self.pl_tree.get_children())
        self.playlists = self.lib.playlists() if self.lib else []
        # forget ticks for playlists that are no longer there
        self.pl_ticks &= {p["id"] for p in self.playlists}
        if hasattr(self, "pl_ticked_label"):
            self.update_pl_ticks_label()
        by_parent = {}
        for p in self.playlists:
            by_parent.setdefault(p["parent"], []).append(p)

        def add(parent_node, parent_id):
            for p in by_parent.get(parent_id, []):
                label = p["title"]
                if p["count"]:
                    label += "  (%d)" % p["count"]
                node = self.pl_tree.insert(
                    parent_node, "end", iid="pl%d" % p["id"],
                    text=label, open=False,
                    values=("[x]" if p["id"] in self.pl_ticks else "",))
                add(node, p["id"])

        add("", None)

        # a node for tracks that are in no playlist at all
        assigned = set()
        for p in self.playlists:
            if p["count"]:
                assigned.update(self.lib.playlist_tracks(p["id"]))
        orphans = [t["id"] for t in self.rows if t["id"] not in assigned]
        if orphans:
            self.pl_tree.insert("", "end", iid="pl-none",
                                text="Not in any playlist  (%d)" % len(orphans),
                                values=("",))

        # Start folded: only the top-level Engine DJ playlists are shown, so
        # the tree opens readable instead of hundreds of rows deep. The
        # playlist last looked at is opened and revealed, not selected.
        remembered = self.cfg.get("last_playlist")
        target = "pl%d" % remembered if remembered else None
        if target and self.pl_tree.exists(target):
            parent = self.pl_tree.parent(target)
            while parent:                      # open its parents so it shows
                self.pl_tree.item(parent, open=True)
                parent = self.pl_tree.parent(parent)
            self.pl_tree.see(target)
        for node in self._all_pl_nodes():
            lid = int(node[2:]) if node.startswith("pl") and node[2:].isdigit() else None
            self.pl_tree.set(node, "tick", "[x]" if lid in self.pl_ticks else "")
        self.current_list = None
        self.visible_ids = set()      # nothing picked yet: no tracks listed
        self.tracks_label.config(text="TRACKS - pick a playlist on the left")
        self.refresh()

    def on_playlist(self):
        """Show the tracks of the playlist selected on the left."""
        sel = self.pl_tree.selection()
        if not sel:
            self.current_list = None
            self.visible_ids = None
            self.tracks_label.config(text="Tracks")
            self.refresh()
            return
        iid = sel[0]
        if iid == "pl-none":
            assigned = set()
            for p in self.playlists:
                if p["count"]:
                    assigned.update(self.lib.playlist_tracks(p["id"]))
            self.current_list = None
            self.visible_ids = {t["id"] for t in self.rows if t["id"] not in assigned}
            self.tracks_label.config(text="Tracks not in any playlist (%d)"
                                          % len(self.visible_ids))
        else:
            lid = int(iid[2:])
            self.current_list = lid
            ids = self.lib.playlist_tracks(lid)
            self.visible_ids = set(ids)
            name = next((p["title"] for p in self.playlists if p["id"] == lid), "")
            self.tracks_label.config(text="%s  -  %d track(s)" % (name, len(ids)))
            self.cfg["last_playlist"] = lid
            self.save_settings()
        self.refresh()

    # ---------------------------------------------------- removing playlists
    def playlist_menu(self, event):
        """Right-click a playlist: open it, or remove it."""
        iid = self.pl_tree.identify_row(event.y)
        if not iid or iid == "pl-none":
            return
        self.pl_tree.selection_set(iid)
        self.on_playlist()
        menu = tk.Menu(self, tearoff=0, bg=FIELD, fg=TEXT, activebackground=ACCENT,
                       activeforeground=ACCENT_TEXT, bd=0)
        menu.add_command(label="Remove duplicates in this playlist...",
                         command=lambda: self.find_duplicates_for(int(iid[2:])))
        menu.add_separator()
        menu.add_command(label="Tick this playlist",
                         command=lambda: self.set_pl_tick(int(iid[2:]), True))
        menu.add_separator()
        menu.add_command(label="Remove this playlist...",
                         command=self.delete_playlist)
        if self.pl_ticks:
            menu.add_command(label="Remove the %d ticked playlist(s)..."
                                   % len(self.pl_ticks),
                             command=self.delete_ticked_playlists)
        try:
            menu.tk_popup(event.x_root, event.y_root)
        finally:
            menu.grab_release()

    def playlist_info(self, lid):
        """(title, track count, how many playlists nested inside) for one list."""
        p = next((x for x in self.playlists if x["id"] == lid), None)
        kids = [x for x in self.playlists if x.get("parent") == lid]
        return (p["title"] if p else "playlist"), (p["count"] if p else 0), len(kids)

    def _all_pl_nodes(self, node=""):
        for child in self.pl_tree.get_children(node):
            yield child
            yield from self._all_pl_nodes(child)

    def pl_ticked(self):
        """The playlist ids ticked in the left pane, in tree order."""
        out = []
        for node in self._all_pl_nodes():
            if node.startswith("pl") and node[2:].isdigit() \
                    and int(node[2:]) in self.pl_ticks:
                out.append(int(node[2:]))
        return out

    def set_pl_tick(self, lid, on):
        if on:
            self.pl_ticks.add(lid)
        else:
            self.pl_ticks.discard(lid)
        node = "pl%d" % lid
        if self.pl_tree.exists(node):
            self.pl_tree.set(node, "tick", "[x]" if on else "")
        self.update_pl_ticks_label()

    def update_pl_ticks_label(self):
        n = len(self.pl_ticks)
        self.pl_ticked_label.config(
            text=("%d ticked" % n) if n else "Ctrl+click to tick")

    def pl_click(self, event):
        """Ctrl+click ticks a playlist; a click in the tick column toggles it."""
        node = self.pl_tree.identify_row(event.y)
        if not node or node == "pl-none":
            return
        lid = int(node[2:]) if node.startswith("pl") and node[2:].isdigit() else None
        if lid is None:
            return
        column = self.pl_tree.identify_column(event.x)
        if column == "#2" or (event.state & 0x0004):      # tick column or Ctrl
            self.set_pl_tick(lid, lid not in self.pl_ticks)
            return "break"

    def tick_all_playlists(self, on):
        for p in self.playlists:
            self.set_pl_tick(p["id"], on)

    def find_duplicates_for(self, lid):
        """Duplicates in one playlist only."""
        keep = set(self.pl_ticks)
        self.pl_ticks = {lid}
        try:
            self.find_duplicates()
        finally:
            self.pl_ticks = keep
            self.update_pl_ticks_label()

    def find_duplicates(self):
        """Report tracks that appear more than once in the same playlist."""
        if not self.lib:
            messagebox.showinfo("Rollin Cue Generator", "Load your Engine DJ database first.")
            return
        self.status.config(text="Looking for duplicates ...")
        self.update_idletasks()
        scope = self.pl_ticked() or None          # ticked playlists, or all
        dups = self.lib.playlist_duplicates(scope)
        if not dups:
            self.status.config(text="No duplicate tracks in "
                                    + ("the ticked playlists." if scope else
                                       "any playlist."))
            messagebox.showinfo("Duplicates",
                                "No duplicate tracks found"
                                + (" in the ticked playlists." if scope
                                   else " in any playlist."))
            return
        titles = {p["id"]: p["title"] for p in self.playlists}
        by_id = {t["id"]: t for t in self.rows}
        entries = sum(n for v in dups.values() for _t, n in v)
        lines = ["%d playlist(s) hold the same track more than once:"
                 % len(dups), ""]
        for lid, items in sorted(dups.items(),
                                 key=lambda kv: -sum(n for _t, n in kv[1]))[:12]:
            lines.append("   %s  -  %d extra entr%s"
                         % (titles.get(lid, "?"),
                            sum(n for _t, n in items),
                            "y" if sum(n for _t, n in items) == 1 else "ies"))
            for tid, n in items[:3]:
                t = by_id.get(tid) or {}
                lines.append("       %s - %s  (x%d)"
                             % (t.get("title") or "?", t.get("artist") or "?",
                                n + 1))
            if len(items) > 3:
                lines.append("       ... and %d more track(s)" % (len(items) - 3))
        if len(dups) > 12:
            lines.append("   ... and %d more playlist(s)" % (len(dups) - 12))
        lines += ["",
                  "%d extra playlist entr%s in all. Each track stays once, in "
                  "its place in the list." % (entries, "y" if entries == 1 else "ies"),
                  "Nothing is removed from your library, and your audio files "
                  "are not touched.",
                  "A backup of m.db is made first. Engine DJ must be closed.",
                  "",
                  "Remove the duplicates?"]
        if not messagebox.askyesno("Duplicates in playlists", "\n".join(lines)):
            self.status.config(text="Cancelled - nothing removed.")
            return
        try:
            n, pl, bak = self.lib.remove_playlist_duplicates(scope)
        except Exception as e:
            messagebox.showerror("Could not remove duplicates", str(e))
            self.status.config(text="Could not remove duplicates: %s" % e)
            return
        self.load_playlists()
        self.refresh()
        self.status.config(text="Removed %d duplicate entr%s from %d playlist(s). "
                                "Backup: %s"
                                % (n, "y" if n == 1 else "ies", pl, bak))
        messagebox.showinfo("Duplicates",
                            "Removed %d duplicate playlist entr%s from %d "
                            "playlist(s).\n\nYour library and audio files were "
                            "not touched.\nBackup: %s"
                            % (n, "y" if n == 1 else "ies", pl, bak))

    def remove_playlists(self):
        """The bottom-row button: ticked playlists if any, else the selected one."""
        if self.pl_ticks:
            self.delete_ticked_playlists()
        else:
            self.delete_playlist()

    def delete_ticked_playlists(self):
        """Remove every ticked playlist in one go (a folder takes its contents)."""
        if not self.lib:
            messagebox.showinfo("Rollin Cue Generator", "Load your Engine DJ database first.")
            return
        ticks = self.pl_ticked()
        if not ticks:
            messagebox.showinfo("Rollin Cue Generator", "Tick the playlists to remove first - "
                                           "Ctrl+click one, or click its box.")
            return
        # everything that will go, including playlists inside ticked folders
        chosen, stack = set(), list(ticks)
        while stack:
            lid = stack.pop()
            if lid in chosen:
                continue
            chosen.add(lid)
            stack.extend(p["id"] for p in self.playlists if p["parent"] == lid)
        titles = {p["id"]: p["title"] for p in self.playlists}
        counts = {p["id"]: p["count"] for p in self.playlists}
        extra = len(chosen) - len(ticks)
        lines = ["%d playlist(s) will be REMOVED from Engine DJ:" % len(chosen), ""]
        for lid in sorted(chosen, key=lambda i: titles.get(i, "")):
            lines.append("   %s  (%d track%s)" % (titles.get(lid, "?"),
                                                  counts.get(lid, 0),
                                                  "" if counts.get(lid, 0) == 1 else "s"))
        if extra:
            lines.append("   (%d of them are inside the ticked folders)" % extra)
        lines += ["",
                  "The tracks themselves stay in your library,",
                  "and the audio files are NOT deleted.",
                  "A backup of m.db is made first.",
                  "Engine DJ must be closed for this to work.",
                  "",
                  "Remove these %d playlist(s)?" % len(chosen)]
        if not messagebox.askyesno("Remove playlists from Engine DJ?",
                                   "\n".join(lines), icon="warning"):
            self.status.config(text="Cancelled - nothing removed.")
            return
        try:
            n, bak = self.lib.delete_playlists(sorted(chosen))
        except Exception as e:
            messagebox.showerror("Could not remove the playlists", str(e))
            self.status.config(text="Could not remove the playlists: %s" % e)
            return
        self.pl_ticks.clear()
        self.cfg["last_playlist"] = None
        self.load_playlists()
        self.visible_ids = set()
        self.current_list = None
        self.tracks_label.config(text="TRACKS - pick a playlist on the left")
        self.refresh()
        self.status.config(text="Removed %d playlist(s). Backup: %s" % (n, bak))
        messagebox.showinfo("Rollin Cue Generator",
                            "Removed %d playlist(s) from Engine DJ.\n\n"
                            "Your tracks and audio files were not touched.\n"
                            "Backup: %s" % (n, bak))

    def delete_playlist(self, lid=None):
        """Remove the selected playlist from Engine DJ's database.

        Only the playlist goes: the tracks stay in the library and the audio
        files are never touched. A folder takes what is inside it too, so the
        question says so first. A backup of m.db is made before anything is
        deleted.
        """
        if not self.lib:
            messagebox.showinfo("Rollin Cue Generator", "Load your Engine DJ database first.")
            return
        if lid is None:
            sel = self.pl_tree.selection()
            if not sel or sel[0] == "pl-none":
                self.status.config(text="Pick a playlist on the left first.")
                return
            lid = int(sel[0][2:])
        title, count, kids = self.playlist_info(lid)
        msg = "Remove the playlist \"%s\" from Engine DJ?" % title
        if kids:
            msg += ("\n\nIt is a folder with %d playlist(s) inside - they are "
                    "removed too." % kids)
        msg += ("\n\nIts %d track(s) stay in your library, and your audio files "
                "are not touched.\nA backup of m.db is made first." % count)
        if not messagebox.askyesno("Remove playlist", msg):
            self.status.config(text="Cancelled - nothing removed.")
            return
        try:
            n, bak = self.lib.delete_playlists([lid])
        except Exception as e:
            messagebox.showerror("Could not remove the playlist", str(e))
            self.status.config(text="Could not remove the playlist: %s" % e)
            return
        self.cfg["last_playlist"] = None
        self.load_playlists()
        self.visible_ids = set()
        self.current_list = None
        self.tracks_label.config(text="TRACKS - pick a playlist on the left")
        self.refresh()
        self.status.config(text="Removed %d playlist(s). Backup: %s" % (n, bak))
        messagebox.showinfo("Rollin Cue Generator",
                            "Removed %d playlist(s) from Engine DJ.\n\n"
                            "Your tracks and audio files were not touched.\n"
                            "Backup: %s" % (n, bak))

    def refresh(self):
        """Redraw the track list for the selected playlist (and the filter)."""
        self.tree.delete(*self.tree.get_children())
        q = self.filter_var.get().lower().strip()
        rows = self.rows
        if self.visible_ids is not None:
            if self.current_list is not None:
                order = {tid: i for i, tid in enumerate(
                    self.lib.playlist_tracks(self.current_list))}
                rows = sorted((t for t in rows if t["id"] in self.visible_ids),
                              key=lambda t: order.get(t["id"], 0))
            else:
                rows = [t for t in rows if t["id"] in self.visible_ids]
        for t in rows:
            hay = "%s %s" % (t.get("title") or "", t.get("artist") or "")
            if q and q not in hay.lower():
                continue
            self.tree.insert("", "end", iid=str(t["id"]), values=(
                t["id"], t.get("title") or "", t.get("artist") or "",
                round(t.get("bpmAnalyzed") or 0, 1) or "",
                key_name(t.get("key")), "", ""))
        self.show_cues()

    def select_all(self):
        self.tree.selection_set(self.tree.get_children())

    def select_none(self):
        self.tree.selection_remove(self.tree.selection())

    def select_without_cues(self):
        """Select the visible tracks that currently have no hot cues."""
        if not self.lib:
            messagebox.showinfo("Rollin Cue Generator", "Load your Engine DJ database first.")
            return
        picks = [iid for iid in self.tree.get_children()
                 if existing_cue_count(self.lib.performance_data(int(iid))) == 0]
        self.tree.selection_set(picks)
        where = self.tracks_label.cget("text").split("  -  ")[0] or "this view"
        self.status.config(text="Selected %d track(s) with no cues in %s."
                                % (len(picks), where))

    def select_playlist(self):
        """Select every track in the playlist shown (and its sub-playlists)."""
        if not self.lib or self.current_list is None:
            messagebox.showinfo("Rollin Cue Generator", "Pick a playlist on the left first.")
            return
        ids = set(self.lib.playlist_tracks(self.current_list))
        # include sub-playlists, so one click covers a whole folder of playlists
        kids = [p["id"] for p in self.playlists if p["parent"] == self.current_list]
        while kids:
            lid = kids.pop()
            ids.update(self.lib.playlist_tracks(lid))
            kids.extend(p["id"] for p in self.playlists if p["parent"] == lid)
        picks = [iid for iid in self.tree.get_children() if int(iid) in ids]
        self.tree.selection_set(picks)
        self.status.config(text="Selected all %d track(s) in this playlist%s."
                                % (len(picks),
                                   " and its sub-playlists" if len(ids) > len(
                                       self.lib.playlist_tracks(self.current_list))
                                   else ""))

    def delete_tracks(self):
        """Bulk delete: remove the selected tracks from the Engine DJ library.

        The database rows go; the audio files on disk are left alone. The exact
        list of tracks is shown and has to be confirmed before anything happens.
        """
        if not self.lib:
            messagebox.showinfo("Rollin Cue Generator", "Load your Engine DJ database first.")
            return
        sel = [int(i) for i in self.tree.selection()]
        if not sel:
            messagebox.showinfo("Rollin Cue Generator", "Select the tracks to delete first.")
            return
        by_id = {t["id"]: t for t in self.rows}
        picks = [by_id[i] for i in sel if i in by_id]

        # Confirmation lists every track by name (first 15, then a count).
        lines = ["%d track(s) will be REMOVED from your Engine DJ library:"
                 % len(picks), ""]
        for t in picks[:15]:
            lines.append("   %s - %s" % (t.get("title") or "?",
                                         t.get("artist") or "unknown artist"))
        if len(picks) > 15:
            lines.append("   ... and %d more" % (len(picks) - 15))
        lines += ["",
                  "The audio files on your hard drive are NOT deleted.",
                  "A full backup of m.db is made first.",
                  "Engine DJ must be closed for this to work.",
                  "",
                  "Delete these %d track(s)?" % len(picks)]
        if not messagebox.askyesno("Delete tracks from Engine DJ?",
                                   "\n".join(lines), icon="warning"):
            self.status.config(text="Cancelled - nothing deleted.")
            return
        self.progress_begin("Deleting", len(sel))
        try:
            self.progress_step(0, len(sel))
            n, bak = self.lib.delete_tracks(sel)
            self.progress_step(len(sel), len(sel))
        except Exception as e:
            self.progress_end()
            messagebox.showerror("Delete failed", str(e))
            self.status.config(text="Delete failed: %s" % e)
            return
        self.progress_end()
        self.load()
        self.status.config(text="Deleted %d track(s) from the library. Backup: %s"
                                % (n, bak))
        messagebox.showinfo("Rollin Cue Generator",
                            "Deleted %d track(s) from the library.\n\n"
                            "Your audio files were not touched.\n"
                            "Backup: %s" % (n, bak))

    def plan_opts(self):
        """Everything build_plan needs beyond the mode: cue options + audio."""
        opts = dict(self.cfg.get("mik") or {})
        # tell autocue which preset the options belong to, so that preset's own
        # template is used (a template edited for another preset is ignored)
        opts["preset"] = self.mode_key()
        return {
            "_mik": opts,
            "_read_audio": bool(self.cfg.get("read_audio", True)) and energy.has_ffmpeg(),
            "_curve_cache": getattr(self, "_curve_cache", None),
            "_progress": self.progress_step,
            "_previews": {},
        }

    def is_cancelled(self):
        return bool(getattr(self, "_cancel", False))

    def write_cues(self, track_ids, ask=True):
        """Build and write cues for `track_ids`. Returns (written, skipped)."""
        by_id = {t["id"]: t for t in self.rows}
        tracks = [by_id[i] for i in track_ids if i in by_id]
        if not tracks:
            return 0, 0
        updates, report = self.analyse(tracks)
        if updates is None:                 # cancelled while analysing
            return 0, 0
        skipped = self.show_report(report)
        if not updates:
            return 0, skipped
        if ask and not self.confirm_write(updates, skipped):
            return 0, skipped
        return self.write_updates(updates, skipped)

    def analyse(self, tracks):
        """Work out the cues. Returns (updates, report); updates None = cancelled."""
        if getattr(self, "_busy", False):
            return None, []
        self.progress_begin("Analysing", len(tracks))
        opts = self.plan_opts()
        self._last_previews = opts["_previews"]
        # The analysis runs on a worker thread so the window keeps answering
        # Windows while ffmpeg reads each track. A window that stops pumping
        # messages for a few seconds is marked "Not responding", and a click
        # then offers to close it - which looked like a crash on long runs.
        # The worker never touches Tk: it only leaves its progress here.
        state = {"step": None, "result": None, "error": None}

        def progress(done, total, detail=""):
            if getattr(self, "_cancel", False):
                raise Cancelled()
            state["step"] = (done, total, detail)

        opts["_progress"] = progress
        mode, bars, ovr = (self.mode_key(), int(self.bars_var.get()),
                           self.overwrite_var.get())

        def work():
            try:
                state["result"] = build_plan(self.lib, tracks, mode, bars, ovr,
                                             opts=opts)
            except BaseException as e:          # handed to the main thread
                state["error"] = e
                state["trace"] = traceback.format_exc()

        self._busy = True
        worker = threading.Thread(target=work, daemon=True)
        worker.start()
        try:                    # only Cancel takes clicks while it runs
            self.progress_row.grab_set()
        except tk.TclError:
            pass
        try:
            while worker.is_alive():
                step = state["step"]
                if step:
                    state["step"] = None
                    try:
                        self.progress_step(*step)
                    except Cancelled:
                        pass                    # the worker stops at its next track
                self.update()
                worker.join(0.05)
        finally:
            self._busy = False
            try:
                self.progress_row.grab_release()
            except tk.TclError:
                pass
        if isinstance(state["error"], Cancelled):
            self.progress_end("Cancelled - nothing was written.")
            return None, []
        self.progress_end()
        if state["error"] is not None:
            log_crash(state.get("trace") or repr(state["error"]))
            messagebox.showerror(
                "Analysis failed",
                "The cue analysis stopped with an error:\n\n%s\n\n"
                "Nothing was written. Details are in:\n%s"
                % (state["error"], crash_log_path()))
            return None, []
        return state["result"]

    def show_report(self, report):
        """Put each track's result in the list. Returns how many were skipped."""
        skipped = 0
        for tid, title, status, n, existing_n in report:
            if status.startswith("skipped"):
                skipped += 1
            if self.tree.exists(str(tid)):
                vals = list(self.tree.item(str(tid), "values"))
                vals[5] = (n or existing_n) or ""
                vals[6] = status
                self.tree.item(str(tid), values=vals)
        return skipped

    def confirm_write(self, updates, skipped):
        """Show the planned cues before anything is written.

        Returns True to write. The preview can untick tracks, which are taken
        out of `updates` here, so only what was approved is written.
        """
        previews = getattr(self, "_last_previews", None) or {}
        if previews and self.cfg.get("preview_before_write", True):
            dlg = CuePreviewDialog(self, updates, previews, skipped)
            self.wait_window(dlg)
            if not dlg.approved:
                self.status.config(text="Cancelled - nothing written.")
                return False
            for tid in list(updates):
                if tid not in dlg.approved:
                    del updates[tid]
            if not updates:
                self.status.config(text="No tracks ticked - nothing written.")
                return False
            return True
        msg = "%d track(s) will get new hot cues." % len(updates)
        if skipped:
            msg += "\n%d track(s) already have cues and will be skipped." % skipped
        msg += ("\n\nA backup of m.db is made first.\n"
                "Engine DJ must be closed for this to work.\n\nWrite now?")
        if messagebox.askyesno("Write to Engine DJ database?", msg):
            return True
        self.status.config(text="Cancelled - nothing written.")
        return False

    def write_updates(self, updates, skipped):
        """Back up, then write, watching the Cancel button as it goes."""
        self.progress_begin("Writing cues", len(updates))
        try:
            bak = self.lib.backup()
        except Exception as e:
            self.progress_end()
            messagebox.showerror("Backup failed", str(e))
            self.status.config(text="Backup failed - nothing written: %s" % e)
            return 0, skipped
        try:
            n = self.lib.write_quick_cues(updates, progress=self.progress_step,
                                          should_stop=self.is_cancelled)
        except Cancelled:
            self.progress_end("Cancelled - the tracks already written keep "
                              "their cues. Backup: %s" % bak)
            return 0, skipped
        except Exception as e:
            self.progress_end()
            messagebox.showerror("Write failed", str(e))
            self.status.config(text="Write failed: %s" % e)
            return 0, skipped
        if self.is_cancelled() and n < len(updates):
            self.progress_end("Cancelled after %d of %d track(s). The rest keep "
                              "their old cues. Backup: %s"
                              % (n, len(updates), bak))
            return n, skipped
        tail = (" (%d skipped)" % skipped) if skipped else ""
        self.progress_end("Wrote cues to %d track(s)%s. Backup: %s"
                          % (n, tail, bak))
        return n, skipped

    def generate(self):
        if getattr(self, "_busy", False):
            return
        if not self.lib:
            messagebox.showinfo("Rollin Cue Generator", "Load your Engine DJ database first.")
            return
        self.save_settings()
        sel = [int(i) for i in self.tree.selection()]
        if not sel:
            messagebox.showinfo("Rollin Cue Generator", "Select one or more tracks first.")
            return
        by_id = {t["id"]: t for t in self.rows}
        tracks = [by_id[i] for i in sel]
        updates, report = self.analyse(tracks)
        if updates is None:                 # cancelled while analysing
            return
        skipped = self.show_report(report)
        if not updates:
            self.status.config(
                text="Nothing to write - %d track(s) skipped because they already "
                     "have cues. Tick 'Overwrite existing cues' to replace them."
                     % skipped)
            return
        if not self.confirm_write(updates, skipped):
            return
        n, skipped = self.write_updates(updates, skipped)
        self.show_cues()
        if n == len(updates):
            tail = (" (%d skipped)" % skipped) if skipped else ""
            messagebox.showinfo("Rollin Cue Generator",
                                "Wrote hot cues to %d track(s)%s.\n\n"
                                "Start Engine DJ and re-load the tracks to see them."
                                % (n, tail))


def main():
    ap = argparse.ArgumentParser(description="Rollin Cue Generator")
    ap.add_argument("--cli", action="store_true", help="run without a window")
    ap.add_argument("--db", default=None, help="path to m.db")
    ap.add_argument("--track", type=int, nargs="*", help="track ids (CLI)")
    ap.add_argument("--mode", default=None,
                    choices=MODES,
                    help="default: the mode saved in settings (DJ Arrangement)")
    ap.add_argument("--phrase-bars", type=int, default=8)
    ap.add_argument("--apply", action="store_true", help="actually write")
    ap.add_argument("--overwrite", action="store_true",
                    help="replace cues on tracks that already have them")
    ap.add_argument("--no-audio", action="store_true",
                    help="do not read the audio for cue energy")
    ap.add_argument("--version", action="store_true",
                    help="print the version and exit")
    args = ap.parse_args()
    if args.version:
        print(APP_VERSION)
        return 0
    if args.cli:
        return run_cli(args)
    enable_dpi_awareness()
    install_crash_logging()
    app = App()
    install_crash_logging(app)
    app.mainloop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
