"""Settings window for Rollin Cue Generator.

Everything the main window remembers lives here as well, plus the import
options (default BPM for files with no tempo tag, and which audio types to
offer in the file picker). Values are read from and written to
settings_store, so the Settings window and the main window always agree.
"""

import os
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

import autocue
import settings_store

AUDIO_TYPES = [
    ("MP3", ".mp3"),
    ("FLAC", ".flac"),
    ("WAV", ".wav"),
    ("M4A / AAC", ".m4a"),
    ("OGG", ".ogg"),
    ("AIFF", ".aiff"),
]

PRESET_ORDER = ["arrangement", "structure", "mik", "rekordbox", "serato", "djay", "engine"]
# presets that have their own entry in the Mode box
MODE_PRESETS = {"arrangement": "arrangement", "structure": "structure", "mik": "mik", "rekordbox": "rekordbox",
                "serato": "serato", "djay": "djay", "engine": "engine"}

MODES = [
    ("arrangement", "DJ Arrangement - named mix points through the whole track"),
    ("structure", "Song Structure - intro, build, drop, groove, breakdown, outro"),
    ("mik", "Mixed In Key 11 - phrase starts, energy names + colours"),
    ("rekordbox", "rekordbox - CUE Analysis: intro, verse, chorus, outro"),
    ("serato", "Serato DJ - 8-pad layout counted in bars before the drop"),
    ("djay", "djay Pro - intro, build, drop, drop 2, outro"),
    ("engine", "Engine DJ - one cue per 8-bar phrase, 8 pads"),
    ("template", "Custom template - your own anchors and offsets"),
    ("phrases", "Phrases - one cue every N bars"),
    ("thirds", "Thirds - 8 cues evenly across the track"),
    ("intro_outro", "Intro / outro - fixed positions through the track"),
]


# Matches the main window's palette (see autocue_app.apply_theme).
BG, PANEL, FIELD = "#12151c", "#1a1f29", "#222836"
TEXT, MUTED, ACCENT = "#e8ecf4", "#8b96a8", "#37d0e0"
MUTED_STYLE = "Muted.TLabel"


class SettingsWindow(tk.Toplevel):
    def __init__(self, master, on_saved=None):
        super().__init__(master)
        self.title("Rollin Cue Generator settings")
        self.transient(master)
        self.resizable(False, False)
        self.on_saved = on_saved
        self.cfg = settings_store.load()
        self._found_update = None
        self.configure(bg=BG)
        self.geometry("900x%s" % min(900, self.winfo_screenheight() - 120))
        try:                       # the main window's theme, if it has one
            import autocue_app
            autocue_app.set_app_icon(self)
        except Exception:
            pass

        pad = {"padx": 12, "pady": 5}
        row = 0

        # ---------------------------------------------------------- library
        # the action row is packed first so it always stays visible at the
        # bottom; the settings themselves scroll in the frame below
        # everything scrolls, so the window always fits on a small screen
        self._bottom = ttk.Frame(self)
        self._bottom.pack(side="bottom", fill="x")
        self._custom_slot = ttk.Frame(self)
        self._custom_slot.pack(side="top", fill="x")

        outer = ttk.Frame(self)
        outer.pack(fill="both", expand=True)
        canvas = tk.Canvas(outer, bg=BG, highlightthickness=0, borderwidth=0,
                           width=880)
        vbar = ttk.Scrollbar(outer, orient="vertical", command=canvas.yview)
        canvas.configure(yscrollcommand=vbar.set)
        vbar.pack(side="right", fill="y")
        canvas.pack(side="left", fill="both", expand=True)
        body = ttk.Frame(canvas)
        win = canvas.create_window((0, 0), window=body, anchor="nw")

        def _fit(_e=None):
            canvas.configure(scrollregion=canvas.bbox("all"))
            canvas.itemconfigure(win, width=canvas.winfo_width())
        body.bind("<Configure>", _fit)
        canvas.bind("<Configure>", _fit)
        canvas.bind_all("<MouseWheel>", lambda e: canvas.yview_scroll(
            -1 if e.delta > 0 else 1, "units"))

        box = ttk.LabelFrame(body, text="Library", padding=10)
        box.grid(row=row, column=0, sticky="we", **pad)
        body.columnconfigure(0, weight=1)
        row += 1

        ttk.Label(box, text="Engine DJ database (m.db):").grid(row=0, column=0, sticky="w")
        self.db_var = tk.StringVar(value=self.cfg.get("db_path") or "")
        ttk.Entry(box, textvariable=self.db_var, width=62).grid(
            row=1, column=0, columnspan=2, sticky="we", pady=(2, 6))
        ttk.Button(box, text="Browse...", command=self.browse_db).grid(row=1, column=2, padx=(6, 0))

        self.remember_db = tk.BooleanVar(value=bool(self.cfg.get("remember_db", True)))
        ttk.Checkbutton(box, text="Open this database automatically next time",
                        variable=self.remember_db).grid(row=2, column=0, columnspan=3, sticky="w")

        # ------------------------------------------------------------ cues
        box = ttk.LabelFrame(body, text="Cue generation", padding=10)
        box.grid(row=row, column=0, sticky="we", **pad)
        body.columnconfigure(0, weight=1)
        row += 1

        ttk.Label(box, text="Mode:").grid(row=0, column=0, sticky="w")
        labels = [m[1] for m in MODES]
        current = self.cfg.get("mode", "arrangement")
        self.mode_var = tk.StringVar(
            value=next((m[1] for m in MODES if m[0] == current), labels[0]))
        ttk.Combobox(box, textvariable=self.mode_var, values=labels, state="readonly",
                     width=48).grid(row=0, column=1, sticky="we", pady=2)

        ttk.Label(box, text="Phrase length (bars):").grid(row=1, column=0, sticky="w", pady=2)
        self.bars_var = tk.IntVar(value=int(self.cfg.get("phrase_bars", 8) or 8))
        ttk.Spinbox(box, from_=1, to=64, textvariable=self.bars_var, width=6).grid(
            row=1, column=1, sticky="w", pady=2)

        self.overwrite_var = tk.BooleanVar(value=bool(self.cfg.get("overwrite", False)))
        ttk.Checkbutton(box, text="Overwrite cues on tracks that already have them",
                        variable=self.overwrite_var).grid(row=2, column=0, columnspan=2, sticky="w", pady=(6, 0))
        ttk.Label(box, text="Leave this off and tracks with cues are always skipped.",
                  style=MUTED_STYLE).grid(row=3, column=0, columnspan=2, sticky="w")

        # ------------------------------------------- Mixed In Key 11 style
        box = ttk.LabelFrame(body, text="Mixed In Key 11 style cues", padding=10)
        box.columnconfigure(0, minsize=240)
        box.grid(row=row, column=0, sticky="we", **pad)
        body.columnconfigure(0, weight=1)
        row += 1
        self.mik = dict(autocue.DEFAULTS)
        self.mik.update(self.cfg.get("mik") or {})

        ttk.Label(box, text="Cue points per track:").grid(row=0, column=0, sticky="w")
        self.maxcues_var = tk.IntVar(value=int(self.mik.get("max_cues", 8)))
        ttk.Spinbox(box, from_=1, to=8, textvariable=self.maxcues_var, width=5).grid(
            row=0, column=1, sticky="w")
        ttk.Label(box, text="(Mixed In Key sets up to 8)", style=MUTED_STYLE).grid(
            row=0, column=2, sticky="w", padx=(8, 0))

        ttk.Label(box, text="One candidate cue every (bars):").grid(row=1, column=0, sticky="w", pady=2)
        self.mikbars_var = tk.IntVar(value=int(self.mik.get("phrase_bars", 8)))
        ttk.Spinbox(box, from_=1, to=64, textvariable=self.mikbars_var, width=5).grid(
            row=1, column=1, sticky="w", pady=2)

        ttk.Label(box, text="First cue starts on bar:").grid(row=2, column=0, sticky="w", pady=2)
        self.startbar_var = tk.IntVar(value=int(self.mik.get("start_bar", 1)))
        ttk.Spinbox(box, from_=1, to=64, textvariable=self.startbar_var, width=5).grid(
            row=2, column=1, sticky="w", pady=2)

        ttk.Label(box, text="Snap cues to:").grid(row=3, column=0, sticky="w", pady=2)
        self.snap_var = tk.StringVar(value=self.mik.get("snap", "bar"))
        ttk.Combobox(box, textvariable=self.snap_var, values=["bar", "beat"],
                     state="readonly", width=8).grid(row=3, column=1, sticky="w", pady=2)

        ttk.Label(box, text="Minimum gap between cues (bars):").grid(row=4, column=0, sticky="w", pady=2)
        self.gap_var = tk.IntVar(value=int(self.mik.get("min_gap_bars", 4)))
        ttk.Spinbox(box, from_=1, to=64, textvariable=self.gap_var, width=5).grid(
            row=4, column=1, sticky="w", pady=2)

        ttk.Label(box, text="Name cues:").grid(row=5, column=0, sticky="w", pady=2)
        self.naming_var = tk.StringVar(value=self.mik.get("naming", "energy"))
        ttk.Combobox(box, textvariable=self.naming_var,
                     values=["energy", "cue"], state="readonly", width=8).grid(
            row=5, column=1, sticky="w", pady=2)
        ttk.Label(box, text='"energy" = Energy 1-8, "cue" = Cue 1-8',
                  style=MUTED_STYLE).grid(row=6, column=2, sticky="w", padx=(14, 0))

        ttk.Label(box, text="Colour cues by:").grid(row=6, column=0, sticky="w", pady=2)
        self.colour_var = tk.StringVar(value=self.mik.get("colour_by", "energy"))
        ttk.Combobox(box, textvariable=self.colour_var,
                     values=["energy", "cue"], state="readonly", width=8).grid(
            row=6, column=1, sticky="w", pady=2)

        ttk.Label(box, text="Main cue:").grid(row=7, column=0, sticky="w", pady=2)
        self.maincue_var = tk.StringVar(value=self.mik.get("main_cue", "first"))
        ttk.Combobox(box, textvariable=self.maincue_var,
                     values=["first", "start"], state="readonly", width=8).grid(
            row=7, column=1, sticky="w", pady=2)
        ttk.Label(box, text='"first" = on the first cue, "start" = on the track start',
                  style=MUTED_STYLE).grid(row=7, column=2, sticky="w", padx=(14, 0))

        self.weight_var = tk.BooleanVar(value=bool(self.mik.get("energy_weighted", True)))
        ttk.Checkbutton(box, text="Pick cues at the biggest energy rises (intro and outro covered)",
                        variable=self.weight_var).grid(row=8, column=0, columnspan=3, sticky="w", pady=(8, 0))

        self.readaudio_var = tk.BooleanVar(value=bool(self.cfg.get("read_audio", True)))
        import energy as _energy
        ff = "ffmpeg included" if _energy.has_ffmpeg() else "ffmpeg not found"
        ttk.Checkbutton(box, text="Read each track's audio from start to finish to find its "
                                  "drops and breakdowns (%s)" % ff,
                        variable=self.readaudio_var).grid(row=9, column=0, columnspan=3, sticky="w")
        self.preview_var = tk.BooleanVar(value=bool(self.cfg.get("preview_before_write", True)))
        ttk.Checkbutton(box, text="Preview the cues before writing them to Engine DJ",
                        variable=self.preview_var).grid(row=10, column=0, columnspan=3,
                                                        sticky="w", pady=(4, 0))

        ttk.Button(box, text="Use Mixed In Key 11 defaults",
                   command=self.apply_mik_preset).grid(row=11, column=0, columnspan=3,
                                                       sticky="w", pady=(8, 0))

        # ------------------------------------------- DJ software presets
        box = ttk.LabelFrame(body, text="DJ software presets", padding=10)
        box.grid(row=row, column=0, sticky="we", **pad)
        body.columnconfigure(0, weight=1)
        row += 1

        ttk.Label(box, text="Preset:").grid(row=0, column=0, sticky="w")
        self.preset_names = ["Custom"] + [autocue.PRESETS[k]["label"]
                                          for k in PRESET_ORDER]
        current = self.cfg.get("preset") or "arrangement"
        self.preset_var = tk.StringVar(
            value=autocue.PRESETS[current]["label"] if current in autocue.PRESETS
            else "Custom")
        cb = ttk.Combobox(box, textvariable=self.preset_var, state="readonly",
                          width=38, values=self.preset_names)
        cb.grid(row=0, column=1, columnspan=2, sticky="w", pady=2)
        cb.bind("<<ComboboxSelected>>", lambda *a: self.apply_preset())

        ttk.Label(box, text="Cues are placed relative to anchors found in the audio "
                            "(start, drop, breakdown, second drop, fade-out).",
                  style=MUTED_STYLE).grid(row=1, column=0, columnspan=3, sticky="w")
        self.preset_note = ttk.Label(box, text="", style=MUTED_STYLE, wraplength=520)
        self.preset_note.grid(row=2, column=0, columnspan=3, sticky="w", pady=(2, 6))

        ttk.Label(box, text="Breakdown must be at least (bars):").grid(row=3, column=0, sticky="w")
        self.brk_var = tk.IntVar(value=int(self.mik.get("breakdown_min_bars", 16)))
        ttk.Spinbox(box, from_=2, to=128, textvariable=self.brk_var, width=5).grid(
            row=3, column=1, sticky="w")

        ttk.Label(box, text="Cue template (label - anchor - beats offset):").grid(
            row=4, column=0, columnspan=3, sticky="w", pady=(8, 2))
        self.tpl_text = tk.Text(box, height=7, width=58, wrap="none",
                                font=("Consolas", 9), bg=FIELD, fg=TEXT,
                                insertbackground=TEXT, relief="flat",
                                highlightthickness=1, highlightbackground=FIELD,
                                highlightcolor=ACCENT, selectbackground=ACCENT,
                                selectforeground="#06232a")
        self.tpl_text.grid(row=5, column=0, columnspan=3, sticky="we")
        self.tpl_text.insert("1.0", self.template_to_text(self.mik.get("template")))
        ttk.Label(box, text="Anchors: start, drop, breakdown, drop2, fade. "
                            "One cue per line: label, anchor, beats (e.g. Build, drop, -32)",
                  style=MUTED_STYLE, wraplength=520).grid(row=6, column=0, columnspan=3,
                                                          sticky="w")
        self.update_preset_note()

        # ------------------------------------------------------- customise
        # always visible at the top of the list, not somewhere in the scroll
        box = ttk.LabelFrame(self._custom_slot, text="Customise cues", padding=10)
        box.grid(row=0, column=0, sticky="we", padx=12, pady=(10, 4))
        body.columnconfigure(0, weight=1)
        row += 1

        ttk.Label(box, text="Cue names:").grid(row=0, column=0, sticky="w")
        self.prefix_var = tk.StringVar(
            value=self.cfg.get("cue_prefix") or "Energy")
        ttk.Entry(box, textvariable=self.prefix_var, width=16).grid(
            row=0, column=1, sticky="w", pady=2)
        self.prefix_note = ttk.Label(box, text="", style=MUTED_STYLE)
        self.prefix_note.grid(row=0, column=2, columnspan=3, sticky="w", padx=(10, 0))
        self.prefix_var.trace_add("write", lambda *a: self.update_prefix_note())

        ttk.Label(box, text="Cue colours:").grid(row=1, column=0, sticky="w", pady=2)
        self.colour_buttons = []
        colours = ttk.Frame(box)
        colours.grid(row=1, column=1, columnspan=3, sticky="w", pady=2)
        stored = list(self.cfg.get("cue_colours") or [])
        for i in range(8):
            if i < len(stored):
                start = stored[i]
            else:
                start = autocue.rgba_to_hex(autocue.ENGINE_COLOURS[i])
            b = tk.Button(colours, text="%d" % (i + 1), width=3, relief="flat",
                          bg=start, fg="#101010", activebackground=start,
                          font=("Segoe UI Semibold", 9), bd=0,
                          command=lambda n=i: self.pick_colour(n))
            b.grid(row=0, column=i, padx=(0, 4))
            self.colour_buttons.append(b)
        ttk.Button(box, text="Engine colours", command=self.reset_colours).grid(
            row=2, column=1, sticky="w", pady=(2, 0))
        ttk.Label(box, text="Click a pad to change its colour; "
                            "the eight colours repeat if a track gets more cues.",
                  style=MUTED_STYLE, wraplength=420).grid(
            row=3, column=0, columnspan=4, sticky="w", pady=(4, 6))

        ttk.Label(box, text="Own names, pad 1-8:").grid(row=4, column=0, sticky="w", pady=2)
        self.labels_var = tk.StringVar(
            value=", ".join(self.cfg.get("cue_labels") or []))
        ttk.Entry(box, textvariable=self.labels_var, width=46).grid(
            row=4, column=1, columnspan=3, sticky="w", pady=2)
        ttk.Label(box, text="Optional. Separate with commas, e.g. Intro, Build, Drop, "
                            "Break, Outro - blank pads keep the names above.",
                  style=MUTED_STYLE, wraplength=470).grid(
            row=5, column=0, columnspan=4, sticky="w")

        ttk.Label(box, text="Text size:").grid(row=6, column=0, sticky="w", pady=(8, 2))
        self.font_var = tk.IntVar(value=int(self.cfg.get("cue_font_size") or 0))
        ttk.Spinbox(box, from_=0, to=18, textvariable=self.font_var, width=5).grid(
            row=6, column=1, sticky="w", pady=(8, 2))
        ttk.Label(box, text="0 = the app's own size (10). Applies to the track list "
                            "and playlists.", style=MUTED_STYLE,
                  wraplength=300).grid(
            row=6, column=2, columnspan=2, sticky="w", padx=(10, 0), pady=(8, 2))

        ttk.Button(box, text="Back to the default cues",
                   command=self.reset_custom).grid(row=7, column=0, columnspan=2,
                                                   sticky="w", pady=(8, 0))
        self.update_prefix_note()

        # ---------------------------------------------------------- updates
        box = ttk.LabelFrame(body, text="Updates", padding=10)
        box.grid(row=row, column=0, sticky="we", **pad)
        body.columnconfigure(0, weight=1)
        row += 1

        ttk.Label(box, text="Update address (update.json):").grid(row=0, column=0, sticky="w")
        self.update_var = tk.StringVar(value=self.cfg.get("update_url") or "")
        ttk.Entry(box, textvariable=self.update_var, width=62).grid(
            row=1, column=0, columnspan=2, sticky="we", pady=(2, 6))
        ttk.Button(box, text="Browse...", command=self.browse_update).grid(
            row=1, column=2, padx=(6, 0))

        self.autoupdate_var = tk.BooleanVar(
            value=bool(self.cfg.get("check_updates", True)))
        ttk.Checkbutton(box, text="Check once a day for a newer version",
                        variable=self.autoupdate_var).grid(
            row=2, column=0, columnspan=3, sticky="w")
        ttk.Label(box, text="Empty = no checking. The check is a plain download "
                            "of that small file - nothing about you is sent. "
                            "The Update button on the main window checks on demand.",
                  style=MUTED_STYLE, wraplength=520).grid(
            row=3, column=0, columnspan=3, sticky="w")

        # ----------------------------------------------------------- import
        box = ttk.LabelFrame(body, text="Adding audio files", padding=10)
        box.grid(row=row, column=0, sticky="we", **pad)
        body.columnconfigure(0, weight=1)
        row += 1

        ttk.Label(box, text="Default BPM when a file has no tempo tag:").grid(
            row=0, column=0, sticky="w", pady=2)
        self.bpm_var = tk.StringVar(value=str(self.cfg.get("default_bpm", 128)))
        ttk.Spinbox(box, from_=60, to=200, increment=1, textvariable=self.bpm_var,
                    width=6).grid(row=0, column=1, sticky="w", pady=2)

        ttk.Label(box, text="File types offered:").grid(row=1, column=0, sticky="nw", pady=(6, 2))
        self.ext_vars = {}
        inner = ttk.Frame(box)
        inner.grid(row=1, column=1, sticky="w", pady=(6, 2))
        allowed = self.cfg.get("import_exts") or [e for _n, e in AUDIO_TYPES]
        for i, (name, ext) in enumerate(AUDIO_TYPES):
            v = tk.BooleanVar(value=ext in allowed)
            self.ext_vars[ext] = v
            ttk.Checkbutton(inner, text="%s  (%s)" % (name, ext), variable=v).grid(
                row=i // 3, column=i % 3, sticky="w", padx=(0, 14))

        ttk.Label(box, text="A beat grid is built from each file's BPM, first beat on sample 0.",
                  style=MUTED_STYLE).grid(row=2, column=0, columnspan=2, sticky="w", pady=(6, 0))

        # ---------------------------------------------------------- actions
        # built before the scrolling body, so the body never takes their space
        btns = ttk.Frame(self._bottom, padding=(12, 6, 12, 10))
        btns.pack(side="bottom", fill="x")
        ttk.Label(self._bottom, text="Saved to %s" % settings_store.settings_path(),
                  style=MUTED_STYLE, padding=(12, 0, 12, 4)).pack(side="bottom",
                                                                  fill="x")
        ttk.Button(btns, text="Restore defaults", command=self.restore).pack(side="left")
        ttk.Button(btns, text="Check for updates",
                   command=self.check_now).pack(side="left", padx=(8, 0))
        ttk.Button(btns, text="Update from USB...",
                   command=self.usb_update).pack(side="left", padx=(6, 0))
        ttk.Button(btns, text="Cancel", command=self.destroy).pack(side="right")
        ttk.Button(btns, text="Save", style="Accent.TButton",
                   command=self.save).pack(side="right", padx=6)

        self.grab_set()

    # ------------------------------------------------------------- actions
    def browse_db(self):
        initial = os.path.dirname(self.db_var.get()) or os.path.expanduser("~")
        p = filedialog.askopenfilename(title="Select m.db", initialdir=initial,
                                       parent=self,
                                       filetypes=[("Engine database", "m.db"), ("All files", "*.*")])
        if p:
            self.db_var.set(p)

    def usb_update(self):
        """Hand over to the main window's USB/folder update."""
        self.destroy()
        if hasattr(self.master, "update_from_stick"):
            self.master.update_from_stick()

    def check_now(self):
        """Check the address typed here, without leaving Settings."""
        import updater
        url = (self.update_var.get() or "").strip()
        if not url:
            messagebox.showinfo("Updates", "Put the update.json address in "
                                           "first, or press Cancel.", parent=self)
            return
        result = updater.check(url)
        if not result.get("ok"):
            messagebox.showwarning("Updates", result.get("error"), parent=self)
            return
        if not result["newer"]:
            messagebox.showinfo("Updates", "You have the latest version (%s)."
                                % updater.APP_VERSION, parent=self)
            return
        messagebox.showinfo("Updates",
                            "A newer version is available: %s\n\n%s"
                            % (result["version"], result.get("notes") or ""),
                            parent=self)
        self._found_update = result

    def browse_update(self):
        """Pick a local update.json (a file, or a folder holding one)."""
        p = filedialog.askopenfilename(
            title="Update file (update.json)",
            initialdir=os.path.dirname(self.update_var.get()) or os.path.expanduser("~"),
            parent=self,
            filetypes=[("Update file", "update.json"), ("JSON", "*.json"),
                       ("All files", "*.*")])
        if p:
            self.update_var.set(p)

    # --------------------------------------------------- customise cues
    def update_prefix_note(self):
        """Show what the cue names will look like."""
        prefix = (self.prefix_var.get() or "").strip()
        if not prefix:
            self.prefix_note.config(text="")
            return
        if not prefix[-1].isalnum():
            sample = (prefix * 3)[:20]
        elif prefix.lower().startswith("energy"):
            sample = "%s 6  (energy 1-8)" % prefix
        else:
            sample = "%s 3  (pad number)" % prefix
        self.prefix_note.config(text="e.g. " + sample)

    def pick_colour(self, index):
        """Colour chooser for one pad, opened from the pad's button."""
        try:
            from tkinter import colorchooser
        except Exception:
            return
        btn = self.colour_buttons[index]
        _rgb, value = colorchooser.askcolor(
            color=btn.cget("bg"), title="Colour for pad %d" % (index + 1),
            parent=self)
        if value:
            btn.configure(bg=value, activebackground=value)

    def reset_colours(self):
        for i, btn in enumerate(self.colour_buttons):
            c = autocue.rgba_to_hex(autocue.ENGINE_COLOURS[i])
            btn.configure(bg=c, activebackground=c)

    def reset_custom(self):
        """Put the cue customising back to how the app ships."""
        self.prefix_var.set("Energy")
        self.labels_var.set("")
        self.reset_colours()
        self.font_var.set(0)

    # ------------------------------------------------------- presets
    def template_to_text(self, template):
        """Show a cue template as editable lines."""
        if not template:
            template = autocue.PRESETS["mik"]["opts"].get("template") or []
        lines = []
        for c in template:
            lines.append("%s, %s, %d" % (c.get("label", ""), c.get("anchor", "start"),
                                         int(c.get("beats", 0))))
        return "\n".join(lines)

    def text_to_template(self, text):
        """Parse the template box. Returns (template, error)."""
        out = []
        for n, line in enumerate(text.splitlines(), 1):
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = [p.strip() for p in line.split(",")]
            if len(parts) < 2:
                return None, "Line %d: write 'label, anchor, beats'" % n
            label, anchor = parts[0], parts[1].lower()
            if anchor not in ("start", "drop", "breakdown", "drop2", "fade"):
                return None, "Line %d: unknown anchor '%s'" % (n, anchor)
            try:
                beats = int(parts[2]) if len(parts) > 2 and parts[2] else 0
            except ValueError:
                return None, "Line %d: beats must be a whole number" % n
            out.append({"label": label or anchor, "anchor": anchor, "beats": beats})
        if not out:
            return None, "The template is empty - add at least one cue."
        return out, None

    def update_preset_note(self):
        name = self.preset_var.get()
        key = next((k for k, v in autocue.PRESETS.items()
                    if v["label"] == name), None)
        note = autocue.PRESETS[key]["note"] if key else \
            "Custom template - cues are placed from the anchors and your offsets."
        self.preset_note.config(text=note)

    def apply_preset(self):
        """Load a DJ software preset into the settings above."""
        name = self.preset_var.get()
        key = next((k for k, v in autocue.PRESETS.items()
                    if v["label"] == name), None)
        self.update_preset_note()
        if not key:
            return
        o = autocue.PRESETS[key]["opts"]
        mode = key if any(m[0] == key for m in MODES) else o.get("mode", "template")
        self.mode_var.set(next(m[1] for m in MODES if m[0] == mode))
        self.maxcues_var.set(int(o.get("max_cues", 8)))
        self.mikbars_var.set(int(o.get("phrase_bars", 8)))
        self.startbar_var.set(int(o.get("start_bar", 1)))
        self.snap_var.set(o.get("snap", "bar"))
        self.gap_var.set(int(o.get("min_gap_bars", 4)))
        self.naming_var.set(o.get("naming", "energy"))
        self.colour_var.set(o.get("colour_by", "energy"))
        self.maincue_var.set(o.get("main_cue", "first"))
        self.weight_var.set(bool(o.get("energy_weighted", True)))
        self.brk_var.set(int(o.get("breakdown_min_bars", 16)))
        if o.get("template"):
            self.tpl_text.delete("1.0", "end")
            self.tpl_text.insert("1.0", self.template_to_text(o["template"]))

    def apply_mik_preset(self):
        """Fill the Mixed In Key 11 section with MIK's own defaults."""
        p = autocue.MIK_PRESET
        self.mode_var.set(next(m[1] for m in MODES if m[0] == "mik"))
        self.maxcues_var.set(p["max_cues"])
        self.mikbars_var.set(p["phrase_bars"])
        self.startbar_var.set(p["start_bar"])
        self.snap_var.set(p["snap"])
        self.gap_var.set(p["min_gap_bars"])
        self.naming_var.set(p["naming"])
        self.colour_var.set(p["colour_by"])
        self.maincue_var.set(p["main_cue"])
        self.weight_var.set(True)
        self.readaudio_var.set(True)

    def restore(self):
        if not messagebox.askyesno("Rollin Cue Generator settings",
                                   "Put every setting back to its default?", parent=self):
            return
        d = settings_store.DEFAULTS
        self.db_var.set(d["db_path"] or "")
        self.remember_db.set(True)
        self.mode_var.set(MODES[0][1])
        self.bars_var.set(d["phrase_bars"])
        self.overwrite_var.set(d["overwrite"])
        self.bpm_var.set(str(d["default_bpm"]))
        for ext, var in self.ext_vars.items():
            var.set(True)
        self.preset_var.set(autocue.PRESETS["arrangement"]["label"])
        self.apply_preset()
        self.reset_custom()
        self.update_var.set("")
        self.autoupdate_var.set(True)

    def save(self):
        try:
            bars = int(self.bars_var.get())
            if not 1 <= bars <= 64:
                raise ValueError
        except (tk.TclError, ValueError):
            messagebox.showerror("Rollin Cue Generator settings",
                                 "Phrase length must be a whole number from 1 to 64.",
                                 parent=self)
            return
        try:
            bpm = float(self.bpm_var.get())
            if not 40 <= bpm <= 250:
                raise ValueError
        except (tk.TclError, ValueError):
            messagebox.showerror("Rollin Cue Generator settings",
                                 "Default BPM must be a number from 40 to 250.",
                                 parent=self)
            return
        exts = [e for e, v in self.ext_vars.items() if v.get()]
        if not exts:
            messagebox.showerror("Rollin Cue Generator settings",
                                 "Leave at least one audio file type ticked.",
                                 parent=self)
            return

        cfg = settings_store.load()
        cfg["db_path"] = self.db_var.get().strip()
        cfg["remember_db"] = bool(self.remember_db.get())
        cfg["mode"] = next(m[0] for m in MODES if m[1] == self.mode_var.get())
        cfg["phrase_bars"] = bars
        cfg["overwrite"] = bool(self.overwrite_var.get())
        cfg["default_bpm"] = int(round(bpm))
        cfg["import_exts"] = exts
        cfg["mik"] = dict(cfg.get("mik") or {})
        cfg["mik"].update({
            "max_cues": int(self.maxcues_var.get()),
            "phrase_bars": int(self.mikbars_var.get()),
            "start_bar": int(self.startbar_var.get()),
            "snap": self.snap_var.get(),
            "min_gap_bars": int(self.gap_var.get()),
            "naming": self.naming_var.get(),
            "colour_by": self.colour_var.get(),
            "main_cue": self.maincue_var.get(),
            "energy_weighted": bool(self.weight_var.get()),
        })
        cfg["read_audio"] = bool(self.readaudio_var.get())
        cfg["preview_before_write"] = bool(self.preview_var.get())
        cfg["update_url"] = (self.update_var.get() or "").strip()
        cfg["check_updates"] = bool(self.autoupdate_var.get())
        cfg["cue_prefix"] = (self.prefix_var.get() or "").strip() or "Energy"
        labels = [p.strip() for p in self.labels_var.get().split(",")]
        while labels and not labels[-1]:
            labels.pop()
        cfg["cue_labels"] = labels[:8]
        default = [autocue.rgba_to_hex(c) for c in autocue.ENGINE_COLOURS]
        mine = [b.cget("bg") for b in self.colour_buttons]
        cfg["cue_colours"] = [] if mine == default else mine
        try:
            size = int(self.font_var.get())
        except (tk.TclError, ValueError):
            size = 0
        cfg["cue_font_size"] = size if 0 <= size <= 18 else 0
        template, err = self.text_to_template(self.tpl_text.get("1.0", "end"))
        if err:
            messagebox.showerror("Rollin Cue Generator settings", err, parent=self)
            return
        cfg["mik"]["template"] = template
        cfg["mik"]["breakdown_min_bars"] = int(self.brk_var.get())
        key = next((k for k, v in autocue.PRESETS.items()
                    if v["label"] == self.preset_var.get()), None)
        cfg["preset"] = key or "custom"
        if not settings_store.save(cfg):
            messagebox.showerror("Rollin Cue Generator settings",
                                 "Could not write %s" % settings_store.settings_path(),
                                 parent=self)
            return
        if self.on_saved:
            self.on_saved(cfg)
        self.destroy()
