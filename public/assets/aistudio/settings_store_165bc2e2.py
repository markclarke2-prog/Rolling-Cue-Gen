"""Small JSON settings store next to the user's profile.

Kept in %APPDATA%\\AutoCueEngineDJ\\settings.json so the exe remembers
the database path, mode, phrase length and the skip/overwrite choices
between runs (and between rebuilds of the exe).
"""

import json
import os

APP_DIR_NAME = "AutoCueEngineDJ"

DEFAULTS = {
    "db_path": "",              # empty = use the default Engine Library path
    "mode": "arrangement",     # DJ Arrangement (named mix points) by default
    "phrase_bars": 8,
    "overwrite": False,         # replace cues that are already there
    "remember_db": True,        # reopen the last database on start
    "default_bpm": 128,         # BPM for imported files with no tempo tag
    "import_exts": [],          # empty = every supported audio type
    "flat_import": False,       # Add folder: False = include subfolders
    # --- Mixed In Key 11 style cue settings (see autocue.DEFAULTS) ---
    "mik": {},                  # overrides for autocue.DEFAULTS
    "read_audio": True,
    "preview_before_write": True,  # show the planned cues before writing
    "preset": "arrangement",    # DJ software preset (see autocue.PRESETS)         # measure loudness so each cue gets an energy
    # --- customising the cues the app writes ---
    "cue_prefix": "Energy",      # cue names: "Energy 6", "Cue 3", "Hot Cue 3"
    "cue_labels": [],            # own names in pad order; [] = auto names
    "cue_colours": [],           # 8 x "#rrggbb"; [] = Engine's default colours
    "cue_font_size": 0,          # 0 = the app's own size
    "update_url": "",            # address of update.json (empty = no update check)
    "check_updates": True,       # ask once at start whether a newer version exists
    "last_update_check": 0,      # unix time of the last automatic check
    "last_dir": "",
    "last_playlist": None,      # playlist selected in the left pane             # last folder used in the Browse dialog
    "window": "",               # "WxH+X+Y"
}


def settings_dir():
    base = os.environ.get("APPDATA") or os.path.expanduser("~")
    return os.path.join(base, APP_DIR_NAME)


def settings_path():
    return os.path.join(settings_dir(), "settings.json")


def load():
    data = dict(DEFAULTS)
    try:
        with open(settings_path(), "r", encoding="utf-8") as fh:
            stored = json.load(fh)
        if isinstance(stored, dict):
            for k in DEFAULTS:
                if k in stored:
                    data[k] = stored[k]
    except (OSError, ValueError):
        pass
    # settings saved by an older build may name a mode or preset that no
    # longer exists; fall back to the DJ Arrangement defaults rather than break
    known = {"arrangement", "structure", "mik", "rekordbox", "serato", "djay", "engine", "template",
             "phrases", "thirds", "intro_outro", "custom"}
    if data.get("mode") not in known:
        data["mode"] = DEFAULTS["mode"]
    if data.get("preset") not in known:
        data["preset"] = DEFAULTS["preset"]
    return data


def save(data):
    try:
        os.makedirs(settings_dir(), exist_ok=True)
        with open(settings_path(), "w", encoding="utf-8") as fh:
            json.dump({k: data.get(k, DEFAULTS[k]) for k in DEFAULTS}, fh, indent=2)
        return True
    except OSError:
        return False
