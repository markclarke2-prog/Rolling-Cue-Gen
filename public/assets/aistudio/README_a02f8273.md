# Rollin Cue Generator

Automatic hot cues for Denon Engine DJ, written straight into the library
database in Engine DJ's own format - no sidecar files, no XML, nothing to
re-import. Build the cues, look them over, then write them.

- **Version:** 1.2.0
- **Needs:** Windows 10 or 11 (64-bit), Engine DJ 5.x
- **Installer:** `Rollin-Cue-Generator-Setup-1.2.0.exe` - per user, no admin rights

---

## Install

Download the latest `Rollin-Cue-Generator-Setup-<version>.exe` from the
[Releases](../../releases) page and run it. It installs for the current user
only - no admin rights - and adds a Start menu shortcut. The installer is not
code-signed, so Windows SmartScreen may ask once (More info > Run anyway).

## Build from source

Python 3.10 or newer on Windows, then:

```
pip install pyinstaller mutagen pillow
python -m PyInstaller --noconfirm --onefile --windowed --name AutoCueEngineDJ ^
    --icon "assets/autocue.ico" --hidden-import mutagen --collect-submodules mutagen ^
    --add-data "assets/autocue.ico;assets" --add-data "assets/icon.png;assets" autocue_app.py
```

That makes `dist\AutoCueEngineDJ.exe`. The installer needs
[Inno Setup 6](https://jrsoftware.org/isdl.php) (or let
`python tools/make_installer.py` fetch it) and is built with
`python tools/make_installer.py`.

## What it does

1. Open your Engine DJ library (`m.db`).
2. Pick playlists on the left; their tracks appear on the right.
3. Choose a **mode** (how the cues are worked out) and a phrase length.
4. **Generate cues** - it reads every selected track's audio from the first
   second to the last, then opens a **preview** of the cues it would write.
5. In the preview, check each track's cues (drawn in their Engine DJ colours,
   with bar numbers), play from any cue, untick tracks you do not want, then
   press **Write to Engine DJ**. Nothing is written before that.

Tracks that already have cues are **skipped** unless you tick *Overwrite
existing cues*. A backup of `m.db` is made before anything is written, and
Engine DJ must be closed while it writes.

The audio files themselves are never modified, moved or deleted. Only the
database is written.

---

## The modes

| Mode | What you get |
|---|---|
| **DJ Arrangement** | Eight named mix points through the whole track - TRACK START, DJ FRIENDLY INTRO, BUILD-UP START, DROP 1, BREAKDOWN START, REBUILD SECTION, LAST DROP, MIX-OUT START - coloured by function. See below. |
| **Song Structure** | Reads the track's structure - intro, build, drop, groove, breakdown, chorus, outro - and cues every section. See below. |
| **Phrases** | One cue every N bars, from the first beat to the end. |
| **Mix In Key 11** | MIK-style cue set (see below). |
| **Thirds** | Intro / middle / outro landmarks. |
| **Intro & Outro** | A cue on the first bar and one at the outro. |
| **rekordbox / Serato / djay / Engine** | The cue layout that program's own auto-analysis produces, on Engine DJ's grid. |

### DJ Arrangement cues

The **DJ Arrangement** preset analyses the track from start to end and puts
Engine DJ's eight pads on the moments a live mix uses, each named for what it
is for and coloured by what it does:

| Pad | Name | Colour |
|---|---|---|
| 1 | **TRACK START** - the first beat | 🟢 green |
| 2 | **DJ FRIENDLY INTRO** - a phrase in, where the beat is running and the mix is safe | 🟢 green |
| 3 | **BUILD-UP START** - where the run into the first peak begins | 🟡 yellow |
| 4 | **DROP 1** - the first peak | 🔴 red |
| 5 | **BREAKDOWN START** - the dip after it | 🟠 orange |
| 6 | **REBUILD SECTION** - the run out of the breakdown | 🟠 orange |
| 7 | **LAST DROP** - the last peak | 🟣 purple |
| 8 | **MIX-OUT START** - where the track can be mixed out of | 🟣 purple |

It uses the whole track: the audio is decoded from start to finish (the
preview shows "audio 100%" and the length heard for each track), the loudness
of every bar is measured, and the sections it hears decide where the peaks,
the dip and the rebuild are. Every pad then lands on an 8-bar phrase line of
the Engine DJ beat grid (4-bar lines on tracks under 80 bars), with at least
a phrase after the one before it, so each is playable as it stands. If a
track's audio cannot be read, the preview says "beat grid only" and the pads
fall back to the usual phrase layout. Engine DJ has eight hot cue pads, so these eight names are the ones
that fit - the other names in that vocabulary (MAIN HOOK, PEAK ENERGY,
VOCAL BREAK, DJ EXIT POINT ...) say the same things about the same eight
moments.

### How the track is heard

DJ Arrangement uses ideas from published auto-cue research, re-written for
Rollin Cue Generator (no code copied):

- **Three bands from one decode** - the full mix, the bass below 150 Hz (kick
  and bassline) and the highs above 3 kHz (hats, claps, risers).
- **Kick detection** - a bar has its kick in when its bass reaches the level
  the track usually runs at. A breakdown is where the kick leaves; a drop is
  where it comes back in at full level.
- **Novelty peaks** (Foote 2000; Zehren, Alunno & Bientinesi 2020) - per bar of
  the grid, how unlike the next 4 bars are to the last 4 across all three
  bands. A peak must be the highest within 4 bars and above 0.3 x the
  track's highest.
- **Phrase phase** (Vande Veire & De Bie 2018; Zehren et al.) - of the 8
  possible offsets, the one where the changes line up best becomes the phrase
  grid, so a track with a pick-up bar still gets its cues on the real phrase.
- **Salience** (Zehren et al.) - a drop must be followed by 4 bars that stand
  on their own (at least 0.4 x the loudest).
- **First sound** at -60 dBFS (as Mixxx does) - a silent lead-in is skipped.

### Song Structure cues

The **Song Structure** preset listens to the track instead of counting bars.
The loudness of every bar is measured from the audio, and the track is cut
where that loudness changes shape:

| Section | What it hears |
|---|---|
| **Intro** | The opening stretch, before the track opens out. |
| **Build** | A rising run in the bars just before a drop. |
| **Drop** | A sharp jump into the loudest part, after quieter bars. |
| **Groove** | A long, steady loud stretch - what the track rides on. |
| **Breakdown** | A long stretch well below the track's own level. |
| **Chorus** | A shorter loud stretch, the hook. |
| **Outro** | The quiet tail at the end. |

Every section start becomes a hot cue, named after its section and coloured by
it - intro blue, build amber, drop red, groove green, breakdown violet, chorus
gold, outro teal - so the pads say what the track does. Each cue sits on a bar
line of the Engine DJ grid. A label that comes back is numbered ("Drop 2").

This is a loudness heuristic, not a trained model: it hears dynamics, so a
section that changes instruments at the same volume reads as one section. It
needs ffmpeg to hear the audio (see *Notes and limits*); without it the preset
lays the track out by its phrase grid instead - intro, build, drop on bar 16,
then groove, chorus and outro on fixed phrase lines. Those names are the usual
layout, not something it heard - install ffmpeg for the real thing.

### Mix In Key 11 style cues

Mixed In Key's own algorithm is not published. What Rollin Cue Generator writes is the
**shape** MIK 11 produces - the same count, spread and colour scheme - placed
on Engine DJ's beat grid from the first bar. It is not a byte-for-byte copy of
a MIK run, and it will not always pick the same drop MIK would. See
`energy.py` for the energy curve behind it.

### Cues sit on the beat grid

Every cue is placed on Engine DJ's own beat grid, not on a rounded estimate of
it. The grid is two markers, so a beat is `(p1 - p0) / (b1 - b0)` samples -
20045.45 samples at 132 BPM - and a cue is put on that exact line and rounded
to a whole sample, the way Engine DJ stores positions. The first cue of a track
therefore lands on Engine's beat 0 (which is often a few samples before the
first sound), and every cue after it is a whole number of beats from there.

Checked against every analysed track in the library with a file (237 tracks,
8804 cues in all eight modes): every cue is within **half a sample** of a grid
beat, and every phrase-mode cue lands exactly on a bar line. No cue drifts
across a long track. (A fraction of a sample cannot be placed - that is smaller
than the smallest position the database can hold.)

### Cancelling a long job

The progress bar has a **Cancel** button. Rows already written stay written and
the rest are left alone - the database is committed in batches, so it is never
left half-written.

---

## The window

- **Engine DJ database** - the path to `m.db`, with **Browse...**, **Load** and
  **Find my library** (searches Music, OneDrive, Documents and other drives).
- **Playlists** (left) - only your Engine DJ playlists, folded. Open a folder to
  see what is inside. Nothing is listed in the track pane until you pick one.
- **Tracks** (right) - ID, title, artist, BPM, key (Camelot), how many cues the
  track already has, and its status. **Filter** narrows the list.
- **Cue points** - the strip under the player shows the selected track's cue
  points as numbered pads in the exact colours stored in Engine DJ, placed
  along the track's length, with their names and times. It updates as you move
  through the list and after cues are written, so you can see the result before
  opening Engine DJ.
- **Player** - double-click a track (or press space) to preview it; the up and
  down arrows audition the next track while it plays. `.mp3`, `.wav`, `.m4a`,
  `.aiff`, `.aif`, `.wma`. FLAC and OGG have no decoder in Windows' built-in
  player, so those will not preview - they still get cues.
- **Full screen** - the tick at the top right, or F11; Esc leaves it.
- **Settings...** - everything below.
- **Update** - check online, or update from a USB stick (see Updates). The
  version in the top right corner is this build's own.

### Duplicate tracks in playlists

**Duplicates** (above the playlist list) finds tracks that appear more than
once in the same playlist - tick some playlists first to look only in those,
or leave nothing ticked to check them all. Right-click a single playlist and
choose *Remove duplicates in this playlist...* for just that one.

It lists each playlist, how many extra entries it holds and the first few
tracks, then removes only the repeats: **each track stays once, in the place it
already had in the list**, nothing is removed from the library, the audio files
are never touched, and a backup of m.db is made first. Engine DJ must be closed
while it writes.

### Removing playlists

**Tick several, remove them together.** Ctrl+click a playlist, or click its box
on the right of the row, to tick it; the header shows how many are ticked, and
**All / None** tick or clear every playlist. Then press **Remove playlists...**
under the track list, right-click and choose *Remove the N ticked playlists...*,
or press Delete. A folder that is ticked takes the playlists inside it with it,
and the question lists every playlist that will go, by name, before anything is
deleted.

A single playlist: right-click it and choose **Remove this playlist...** (or
tick nothing, select it and press Delete / **Remove playlists...**). A folder takes the playlists inside it with it, and the question says
how many first. Only the playlist goes - **the tracks stay in your library and
your audio files are never touched** - and a backup of m.db is made before
anything is deleted. Engine DJ must be closed while it happens, like any write.

### Deleting tracks

Click, Shift+click or Ctrl+click rows in the track list to pick several at
once (there are also **Select all / Select none / Without cues / Whole
playlist** buttons), then **Delete selected...**. It removes tracks from the
library (Track row,
PerformanceData, and their playlist entries). The audio files stay on disk.
Again: backup first, Engine DJ closed.

---

## Settings

Saved in `%APPDATA%\AutoCueEngineDJ\settings.json`.

| Section | What it holds |
|---|---|
| **Customise cues** | Cue name prefix (`Energy` gives *Energy 6*; `HC ` gives *HC 3*; `+` repeats the sign), eight cue colours, your own names for pads 1-8, and a text size for the track list and playlists (0 = the app's own size). |
| **Library** | The database path, and whether to open it next time. |
| **Cue generation** | Mode, phrase length, overwrite, and the BPM used when a track has none. |
| **Mixed In Key 11 style cues** | The MIK-style options. |
| **Updates** | The update address, the once-a-day check, and buttons to check now or update from a USB stick. |
| **Import** | Which file types are added by *Add audio files / Add folder*, and whether subfolders are included. |

---

## Updates

The main window shows the version (`v1.1.0`, top right) and has an **Update**
button.

- **Check for updates online** asks the update address whether a newer version
  exists. If there is one, it shows what is new and offers to download it. The
  file goes to your Downloads folder and its SHA-256 is checked against the
  update file before it is used.

### Updating without reinstalling

- **The portable `AutoCueEngineDJ.exe` updates itself.** No installer runs:
  Rollin Cue Generator closes, the new .exe is swapped in where the old one sat, and the new
  version starts by itself. Settings, the Engine DJ library and any shortcuts
  you made are untouched. The swap waits for the program to close (up to about
  two minutes) and if the file cannot be replaced it puts the old version back
  and says so in `%TEMP%\AutoCue-update.log`.
- **Update > Update this copy in place (no install)** does the same by hand: pick
  a newer `AutoCueEngineDJ.exe` (from a stick, or your Downloads) and it checks
  the version before swapping it in.
- **An installed copy** (from the setup file) is updated by the setup file,
  because that is what keeps the Start menu shortcut and the uninstall entry
  right - run it and press Next; there is nothing to remove first and no
  settings are lost. The setup installs under
  `%LOCALAPPDATA%\Programs\Rollin Cue Generator` (a per-user folder your
  account owns), so nothing ever needs administrator rights.
- With an address set, the app also checks **once a day** by itself, quietly -
  it only says anything when a newer version really is there. Untick "Check
  once a day" in Settings > Updates to stop that.
- **From a USB stick (no internet needed).** **Update > Update from a USB
  stick / folder...** looks for `update.json` on every drive and in Downloads,
  reads the version out of it, checks the setup file beside it (SHA-256) and
  runs the installer. Settings > Updates has the same button. To make a stick:
  `python tools/make_update_json.py` writes `dist\usb-update\` holding
  `update.json`, the installer and the portable `AutoCueEngineDJ.exe` - copy
  that whole folder onto the stick. The program finds it at the root of the
  stick or one folder down, and picks the file that suits this copy: the setup
  file for an installed Rollin Cue Generator, the portable .exe for one updated in place.
- Settings > Updates holds the **update address** (the address of the
  `update.json` file) and a **Check for updates** button that tests it
  straight away. Empty address = no online checking.

The online check is one plain download of a small text file - nothing about you
or your library is sent, and no library data leaves the PC.

**Publishing a release** (for whoever builds it):

1. `python tools/set_version.py 1.2.0` - the version lives in one place
   (`updater.py`), and the window, the exe, the installer and update.json all
   read it from there. The script also adds a notes entry for the new version
   in `tools/make_update_json.py` to fill in.
2. Build the exe and the installer (`python tools/make_installer.py`). The
   installer is named for the new version.
3. `python tools/make_update_json.py --base-url https://where-you-host-it`
   writes `dist/update.json` with the version, the installer's URL, size,
   SHA-256 and the "what's new" list from that script, plus the ready-made
   `dist/usb-update/` folder.
4. Upload the installer and `update.json` to that address (a GitHub release
   works: use the release asset URL), and put the `update.json` address in
   Settings > Updates on each PC once.

---

## Command line

The exe also runs without its window, for scripting:

```
AutoCueEngineDJ.exe --cli [--track id ...] [--mode phrases] [--phrase-bars 8]
                    [--overwrite] [--no-audio] [--apply] [--db path]
AutoCueEngineDJ.exe --version
```

Without `--apply` it is a dry run and writes nothing.

---

## Building it

The full release, in order:

```
python tools/set_version.py 1.2.0    # the version, in one place
python -m PyInstaller --noconfirm --onefile --windowed --name AutoCueEngineDJ ^
    --icon "assets/autocue.ico" --hidden-import mutagen --collect-submodules mutagen ^
    --add-data "assets/autocue.ico;assets" --add-data "assets/icon.png;assets" autocue_app.py
python tools/make_installer.py       # -> dist\Rollin-Cue-Generator-Setup-<version>.exe
python tools/make_update_json.py     # -> dist\update.json + dist\usb-update\
```

`tools/make_installer.py` installs Inno Setup itself if it is not on the PC.

## Files

| File | What it is |
|---|---|
| `autocue_app.py` | The window: library, playlists, track list, player, progress. |
| `autocue.py` | Cue generation: the modes, presets, grid snapping, colours, names. |
| `engine_lib.py` | Engine DJ database access: tracks, playlists, beat data, quick cues, writes. |
| `energy.py` | Reads each track's audio start to finish (via ffmpeg) into full, bass and high level curves. |
| `structure.py` | Kick detection, novelty peaks, phrase phase and the mix points heard from those curves. |
| `ffmpeg/` | `ffmpeg.exe` for the installer (not in git - `make_installer.py` fetches it from imageio-ffmpeg). |
| `library_import.py` | Adding audio files and folders to the library. |
| `settings_store.py` | Settings file. |
| `settings_window.py` | The Settings window. |
| `updater.py` | Version check, download, USB-stick update, installer start. |
| `tools/` | `set_version.py` (the version number), `make_installer.py`, `make_update_json.py`. |

## Licence

MIT - see [LICENSE](LICENSE). Use it, change it, share it, even sell it; just
keep the copyright notice. It comes with no warranty, so keep your own backups
of your music library and of Engine DJ's `m.db`.

## Notes and limits

- Engine DJ keeps only about two grid markers per track, so the grid is
  extrapolated - that is why the first cue sits on beat 0 rather than on the
  first sound.
- Writing needs Engine DJ closed; if it is open the write fails with a message
  rather than risking the database.
- **FFmpeg is included** with the installer (`ffmpeg.exe` beside
  `AutoCueEngineDJ.exe`, GPL v3, gyan.dev essentials build - see
  `FFMPEG-LICENCE.txt`). It is only used to read audio. The portable exe looks
  for `ffmpeg.exe` beside itself, on the PATH, in `%LOCALAPPDATA%\ffmpeg\bin`
  and in `C:\ffmpeg\bin`. Without it, the presets still place cues, but from
  the phrase grid rather than from the audio.
- Reading the audio takes about a second per track.
- The preview can be switched off in Settings ("Preview the cues before
  writing them to Engine DJ"); a plain yes/no question is asked instead.
- The installer is not code-signed, so Windows SmartScreen may ask once.
