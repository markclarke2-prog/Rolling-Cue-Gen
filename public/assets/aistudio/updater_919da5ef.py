"""Update checks and update builds for Rollin Cue Generator.

The program itself has no internet code beyond this file, so nothing is ever
sent anywhere except the one request described here.

How it works
------------
* `check(url, timeout)` downloads a small JSON file ("update.json") and
  compares its `version` with this build's. It sends nothing about you - a
  plain GET for a file, like opening a web page.
* If the file lists a newer version, the main window offers to download it.
  The download goes into your own Downloads folder, and its SHA-256 is checked
  against the one in the JSON before anything is handed over.
* The program never installs anything by itself. It opens the downloaded
  installer (or its folder) and the installer's own Next-Next-Finish does the
  update, which keeps your settings in %APPDATA%\\AutoCueEngineDJ.

Where the update file lives
---------------------------
`settings_store` keeps the address of the update file in settings under
`update_url` (empty = no checking). `tools/make_update_json.py` writes a ready
update.json for whatever the release is, and the README says where to put it
and the installer.
"""

import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request

APP_VERSION = "1.7.1"
USER_AGENT = "AutoCue-for-Engine-DJ/%s" % APP_VERSION


# ------------------------------------------------------------- versions

def version_tuple(text):
    """'1.2.3' -> (1, 2, 3); anything unreadable -> (0,)."""
    parts = []
    for piece in str(text or "").strip().lstrip("vV").split("."):
        digits = "".join(ch for ch in piece if ch.isdigit())
        if not digits:
            break
        parts.append(int(digits))
    return tuple(parts) or (0,)


def is_newer(candidate, current=None):
    """True when `candidate` is a later version than `current`."""
    return version_tuple(candidate) > version_tuple(current or APP_VERSION)


# -------------------------------------------------------------- checking

def check(url, timeout=6, current=None):
    """Fetch the update file.

    Returns a dict:
        {"ok": True,  "newer": bool, "version": str, "notes": str,
         "url": str, "sha256": str, "size": int}
        {"ok": False, "error": str}
    Never raises: a bad address, no internet or a broken file all come back as
    ok=False with a sentence for the user.
    """
    if not url:
        return {"ok": False, "error": "No update address is set."}
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read(200000)           # the file is a few hundred bytes
    except urllib.error.HTTPError as e:
        return {"ok": False, "error": "The update server answered %s." % e.code}
    except urllib.error.URLError as e:
        return {"ok": False, "error": "Could not reach the update server (%s)."
                                      % getattr(e, "reason", e)}
    except Exception as e:                    # timeouts, DNS, TLS ...
        return {"ok": False, "error": "Could not check for updates: %s" % e}
    try:
        data = json.loads(raw.decode("utf-8"))
    except ValueError:
        return {"ok": False, "error": "The update file is not valid JSON."}
    if not isinstance(data, dict) or not data.get("version"):
        return {"ok": False, "error": "The update file has no version in it."}
    notes = data.get("notes") or ""
    if isinstance(notes, list):                 # a list of changes, as written
        notes = "\n".join("- %s" % line for line in notes if line)
    return {
        "ok": True,
        "newer": is_newer(data["version"], current),
        "version": str(data["version"]),
        "notes": notes,
        "url": str(data.get("url") or ""),
        "sha256": str(data.get("sha256") or "").lower(),
        "size": int(data.get("size") or 0),
    }


# -------------------------------------------------- update from a USB stick

def find_update_files(roots=None):
    """Update files sitting on drives or in folders (a USB stick, a download).

    Checks each drive root and its common update folders for "update.json" and
    returns a list of (path, data-or-None) newest first. Nothing is written.
    """
    if roots is None:
        roots = []
        for letter in "DEFGHIJKLMNOPQRSTUVWXYZ":
            root = letter + ":\\"
            if os.path.isdir(root):
                roots.append(root)
        roots.append(downloads_folder())
        roots.append(os.path.expanduser("~"))
    seen, found = set(), []
    for root in roots:
        candidates = [os.path.join(root, "update.json")]
        for sub in ("Rollin Cue Generator", "autocue", "Rollin Cue Generator Update", "Downloads",
                    "Rollin Cue Generator"):
            candidates.append(os.path.join(root, sub, "update.json"))
        # a stick is often the folder itself copied over, or one level down
        try:
            for name in sorted(os.listdir(root)):
                sub = os.path.join(root, name)
                if os.path.isdir(sub):
                    candidates.append(os.path.join(sub, "update.json"))
        except OSError:
            continue
        for path in candidates:
            key = os.path.normcase(os.path.abspath(path))
            if key in seen or not os.path.isfile(path):
                continue
            seen.add(key)
            found.append(path)
    return found


def read_update_file(path):
    """Parse a local update.json (a stick, a download). Same dict as check()."""
    try:
        with open(path, "rb") as fh:
            data = json.loads(fh.read(200000).decode("utf-8"))
    except Exception as e:
        return {"ok": False, "error": "Could not read %s (%s)"
                                      % (os.path.basename(path), e)}
    if not isinstance(data, dict) or not data.get("version"):
        return {"ok": False, "error": "%s has no version in it."
                                      % os.path.basename(path)}
    notes = data.get("notes") or ""
    if isinstance(notes, list):
        notes = "\n".join("- %s" % line for line in notes if line)
    return {
        "ok": True,
        "newer": is_newer(data["version"]),
        "version": str(data["version"]),
        "notes": notes,
        "url": str(data.get("url") or ""),
        "sha256": str(data.get("sha256") or "").lower(),
        "size": int(data.get("size") or 0),
        "local": path,
    }


def local_installer(info):
    """The update file that sits beside a local update.json, if there is one.

    A stick can hold either the setup file (a fresh install, or an update of an
    installed copy) or the portable AutoCueEngineDJ.exe (an in-place update);
    the setup file is preferred when both are there.
    """
    if not info.get("local"):
        return ""
    folder = os.path.dirname(info["local"])
    names = []
    url_name = os.path.basename(info.get("url") or "")
    if url_name:
        names.append(url_name)
    names += ["Rollin-Cue-Generator-Setup-%s.exe" % info["version"],
              "AutoCue-EngineDJ-Setup-%s.exe" % info["version"],   # before 1.7.0
              "AutoCueEngineDJ.exe"]
    for cand in names:
        path = os.path.join(folder, cand)
        if os.path.isfile(path):
            return path
    for f in sorted(os.listdir(folder)):
        if f.lower().startswith(("autocue", "rollin")) and f.lower().endswith(".exe"):
            return os.path.join(folder, f)
    return ""


# ------------------------------------------------------------ downloading

def download(url, folder, expected_sha256="", progress=None):
    """Save `url` into `folder` and return the saved path.

    progress(done, total) is called as it downloads (total may be 0 when the
    server does not say how big the file is). The SHA-256 is checked when the
    update file gives one; a mismatch deletes the file and raises ValueError.
    """
    os.makedirs(folder, exist_ok=True)
    name = os.path.basename(url.split("?")[0]) or "AutoCue-update.exe"
    dest = os.path.join(folder, name)
    part = dest + ".part"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    digest = hashlib.sha256()
    with urllib.request.urlopen(req, timeout=30) as resp:
        total = int(resp.headers.get("Content-Length") or 0)
        done = 0
        with open(part, "wb") as fh:
            while True:
                chunk = resp.read(1 << 16)
                if not chunk:
                    break
                fh.write(chunk)
                digest.update(chunk)
                done += len(chunk)
                if progress:
                    progress(done, total)
    got = digest.hexdigest()
    if expected_sha256 and got != expected_sha256:
        try:
            os.remove(part)
        except OSError:
            pass
        raise ValueError("The download did not match the update file "
                         "(SHA-256 %s). Nothing was installed." % got[:12])
    os.replace(part, dest)
    return dest


def sha256_of(path):
    """SHA-256 of a file on disk, as hex."""
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def downloads_folder():
    """The user's Downloads folder, wherever Windows has put it."""
    try:
        import winreg
        key = winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders")
        path, _ = winreg.QueryValueEx(key, "{374DE290-123F-4565-9164-"
                                            "39C25E5F5B21}")
        if path and os.path.isdir(path):
            return path
    except Exception:
        pass
    return os.path.join(os.path.expanduser("~"), "Downloads")


# ------------------------------------------------ in-place (no reinstall)

def frozen():
    """True when this is the built .exe, not the source run by Python."""
    return bool(getattr(sys, "frozen", False))


def app_path():
    """The running AutoCueEngineDJ.exe, or "" when running from source."""
    if not frozen():
        return ""
    return os.path.abspath(sys.executable)


def file_version(path):
    """The version of a built AutoCueEngineDJ.exe, or "".

    The program reads it out of the file next to the exe ("AutoCueEngineDJ.exe.version",
    written by the build) or - failing that - asks the program itself to print
    it. Nothing is guessed from the binary.
    """
    folder = os.path.dirname(os.path.abspath(path))
    stamp = os.path.join(folder, "AutoCueEngineDJ.exe.version")
    try:
        with open(stamp, encoding="utf-8") as fh:
            v = fh.read().strip()
        if re.fullmatch(r"\d+\.\d+\.\d+", v):
            return v
    except OSError:
        pass
    try:
        out = subprocess.run([path, "--version"], capture_output=True,
                             text=True, timeout=30,
                             creationflags=0x08000000)   # no console window
        m = re.search(r"(\d+\.\d+\.\d+)", (out.stdout or "") + (out.stderr or ""))
        return m.group(1) if m else ""
    except Exception:
        return ""


def _writable(path):
    """Can this file be replaced?

    Opening the file itself is not the test - Windows refuses to open a running
    .exe for writing even when its folder can replace it - so the test is a
    probe file in the same folder, which is what the update needs.
    """
    folder = os.path.dirname(os.path.abspath(path))
    probe = os.path.join(folder, ".autocue-write-test")
    try:
        with open(probe, "wb") as fh:
            fh.write(b"x")
        os.remove(probe)
        return True
    except OSError:
        return False


PROTECTED = ("\\program files", "\\program files (x86)", "\\windows\\")


def installed_copy():
    """True when this .exe is the copy an installer put down.

    The installer writes "install.json" beside the exe; the portable download
    never has one. Those copies are updated by the setup file, which owns the
    shortcuts and the uninstall entry.
    """
    exe = app_path()
    if not exe:
        return False
    return os.path.isfile(os.path.join(os.path.dirname(exe), "install.json"))


def can_self_update(folder=None):
    """Can this copy be replaced in place?

    Only the portable .exe, outside a protected folder and on a drive where the
    user can create files. An installed copy (install.json beside it) is
    updated by the setup file instead - it owns the Start menu shortcut and the
    uninstall entry.
    """
    exe = app_path()
    if not exe:
        return False
    if installed_copy():
        return False
    folder = folder or os.path.dirname(exe)
    low = os.path.normcase(os.path.abspath(folder))
    system_drive = os.path.normcase(os.environ.get("SystemDrive", "C:"))
    for bad in PROTECTED:
        if low.startswith(system_drive + bad):
            return False
    return _writable(exe)


def _launch_and_replace(new_exe, old_exe):
    """A tiny .cmd that waits for this process to end, swaps the exe, restarts.

    The script is written with \r\n line endings and a % character written as
    %%%% in this Python string - the file then holds the %% of a batch loop.
    """
    folder = os.path.dirname(old_exe)
    bat = os.path.join(folder, "AutoCue-update.cmd")
    log = os.path.join(os.environ.get("TEMP") or folder, "AutoCue-update.log")
    # A % written here becomes %% in the file only when the file is read as
    # Python source; the string in the program holds the two %% it needs.
    old_bak = old_exe + ".old"
    lines = [
        "@echo off",
        "rem Rollin Cue Generator replaces itself - this file is deleted when it is done",
        'set "log=%s"' % log,
        'set "old=%s"' % old_exe,
        'set "new=%s"' % new_exe,
        'set "bak=%s"' % old_bak,
        # wait (up to ~2 minutes) for Rollin Cue Generator to close and let go of its file
        "for /l %%i in (1,1,120) do (",
        '  if not exist "%old%" goto swapped',
        # a running exe cannot be overwritten, but it can be renamed aside
        '  move /y "%old%" "%bak%" >nul 2>&1 && goto moved',
        "  ping -n 2 127.0.0.1 >nul",
        ")",
        'echo Could not move the old Rollin Cue Generator aside - it is still in use. >> "%log%"',
        "goto restart",
        ":moved",
        'copy /y "%new%" "%old%" >nul 2>&1',
        "if errorlevel 1 goto failed",
        "goto swapped",
        ":failed",
        'echo Could not copy the new Rollin Cue Generator in (code %errorlevel%). >> "%log%"',
        # put the old version back rather than leave nothing to run
        'move /y "%bak%" "%old%" >nul 2>&1',
        "goto restart",
        ":swapped",
        'del "%bak%" >nul 2>&1',
        'del "%new%" >nul 2>&1',
        ":restart",
        'cd /d "%~dp0"',
        'start "" "AutoCueEngineDJ.exe"',
        "ping -n 3 127.0.0.1 >nul",
        'del "%~f0" >nul 2>&1',
        "",
    ]
    with open(bat, "w", encoding="utf-8", newline="") as fh:
        fh.write("\r\n".join(lines))
    subprocess.Popen(["cmd.exe", "/c", bat], cwd=folder,
                     creationflags=0x00000008)          # detached, no console
    return bat


def install_in_place(new_exe):
    """Swap this running .exe for `new_exe` and start the new one.

    Nothing is installed and no installer runs: the file is replaced where it
    sits. Returns True when the swap was started (the program must then close
    itself straight away - the helper waits for it and restarts the new
    version).
    """
    exe = app_path()
    if not exe:
        raise RuntimeError("Only the built Rollin Cue Generator program can update itself.")
    if not can_self_update():
        raise RuntimeError("This copy lives in a folder Rollin Cue Generator cannot write to "
                           "(or under Program Files). Use the installer for it.")
    new_exe = os.path.abspath(new_exe)
    if not os.path.isfile(new_exe):
        raise RuntimeError("The downloaded file is not there any more.")
    if os.path.normcase(new_exe) == os.path.normcase(exe):
        raise RuntimeError("That is the program already running.")
    _launch_and_replace(new_exe, exe)
    return True


def run_installer(path):
    """Start an installer (or open its folder when it is not an .exe)."""
    if path.lower().endswith(".exe"):
        subprocess.Popen([path], cwd=os.path.dirname(path), shell=False)
        return True
    os.startfile(os.path.dirname(path))
    return False
