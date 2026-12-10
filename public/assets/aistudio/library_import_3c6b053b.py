"""Add audio files (mp3, flac, wav, m4a, ogg, aiff, aif) to an Engine DJ library.

Writes the rows Engine DJ needs into Database2/m.db so the tracks appear in
Engine DJ, and analyses each file just enough to build a usable beat grid and
trackData, so Rollin Cue Generator can put hot cues on it straight away.

What is created per file (in one transaction, after a full m.db backup):

    Track            one row (title/artist/album/genre from the file's tags,
                     bpm, length, path relative to the Engine Library folder)
    PerformanceData  trackData + beatData (and an empty quickCues blob)

Engine DJ itself will re-render the waveform and re-check the analysis the
first time the track is loaded, which is expected and harmless.

Beat grid assumptions (documented so you know what you get):
    * tempo  = the BPM in the file's tags, else Track.bpm, else the BPM you
      typed in the box (or 128 if you left it blank)
    * anchor = the first beat at 0 samples; nudge it later in Engine DJ if a
      track starts on an off-beat pickup
"""

import os
import struct
import time
import uuid
import zlib

from engine_lib import EngineLibrary, q_compress, CUE_COUNT, _empty_cues, encode_quick_cues

SUPPORTED = (".mp3", ".flac", ".wav", ".m4a", ".aac", ".ogg", ".aiff", ".aif")


# ------------------------------------------------------------------ reading

def probe_audio(path):
    """Return dict(sample_rate, length_seconds, bpm, title, artist, album,
    genre, bitrate, channels) from the file itself. Never raises."""
    info = {"sample_rate": 44100, "length": 0.0, "bpm": None, "title": None,
            "artist": None, "album": None, "genre": None, "bitrate": 0,
            "channels": 2}
    ext = os.path.splitext(path)[1].lower()
    try:
        if ext == ".mp3":
            from mutagen.mp3 import MP3
            from mutagen.id3 import ID3
            a = MP3(path)
            info["sample_rate"] = a.info.sample_rate
            info["length"] = a.info.length
            info["bitrate"] = int((a.info.bitrate or 0) / 1000)
            info["channels"] = a.info.channels
            try:
                tags = ID3(path)
                info["title"] = _first(tags, "TIT2")
                info["artist"] = _first(tags, "TPE1")
                info["album"] = _first(tags, "TALB")
                info["genre"] = _first(tags, "TCON")
                info["bpm"] = _num(_first(tags, "TBPM"))
            except Exception:
                pass
        elif ext == ".flac":
            from mutagen.flac import FLAC
            a = FLAC(path)
            info["sample_rate"] = a.info.sample_rate
            info["length"] = a.info.length
            info["bitrate"] = int((a.info.bitrate or 0) / 1000)
            info["channels"] = a.info.channels
            info["title"] = _first(a.tags, "title")
            info["artist"] = _first(a.tags, "artist")
            info["album"] = _first(a.tags, "album")
            info["genre"] = _first(a.tags, "genre")
            info["bpm"] = _num(_first(a.tags, "bpm"))
        elif ext in (".wav", ".aiff", ".aif"):
            try:
                from mutagen.wave import WAVE
                from mutagen.aiff import AIFF
                a = WAVE(path) if ext == ".wav" else AIFF(path)
                info["sample_rate"] = a.info.sample_rate
                info["length"] = a.info.length
                info["channels"] = a.info.channels
            except Exception:
                pass
        else:  # m4a / aac / ogg
            import mutagen
            a = mutagen.File(path)
            if a is not None and a.info is not None:
                info["sample_rate"] = getattr(a.info, "sample_rate", 44100)
                info["length"] = getattr(a.info, "length", 0.0)
                info["bitrate"] = int((getattr(a.info, "bitrate", 0) or 0) / 1000)
                info["channels"] = getattr(a.info, "channels", 2)
                tags = a.tags or {}
                info["title"] = _first(tags, "title") or _first(tags, "\xa9nam")
                info["artist"] = _first(tags, "artist") or _first(tags, "\xa9ART")
                info["album"] = _first(tags, "album") or _first(tags, "\xa9alb")
                info["genre"] = _first(tags, "genre") or _first(tags, "\xa9gen")
                info["bpm"] = _num(_first(tags, "bpm") or _first(tags, "tmpo"))
    except Exception:
        pass
    return info


def _first(tags, key):
    if not tags:
        return None
    try:
        v = tags[key]
    except Exception:
        return None
    if isinstance(v, list):
        v = v[0] if v else None
    if v is None:
        return None
    v = getattr(v, "text", v)
    if isinstance(v, list):
        v = v[0] if v else None
    return str(v).strip() or None


def _num(v):
    if v is None:
        return None
    try:
        f = float(str(v).strip().replace(",", "."))
    except ValueError:
        return None
    return f if 20.0 <= f <= 400.0 else None


# ---------------------------------------------------------------- blobs

def build_track_data(sample_rate, length_samples):
    """68-byte trackData, matching Engine DJ's own layout."""
    d = struct.pack(">d", float(sample_rate))
    d += struct.pack(">Q", int(length_samples))
    d += b"\xff\xff\xff\xff"                     # analysis marker, as Engine writes it
    d += b"\x00" * 48
    return q_compress(d)


def build_beat_data(sample_rate, length_samples, bpm):
    """beatData with a straight grid at `bpm`, anchored on sample 0.

    Byte layout, matching Engine DJ's own blobs:
        0   double BE  sample rate
        8   double BE  length in samples
        16  uint8      1  ('beat data is set')
        17  uint64 BE  marker count (2)
        25  24-byte markers, little endian:
              double position, int64 beat index,
              uint32 beats-until-next, uint32 unknown
        then the adjusted grid in exactly the same shape,
        then 9 zero bytes.
    """
    bpm = float(bpm or 128.0)
    spb = float(sample_rate) * 60.0 / bpm
    n_beats = int(length_samples / spb) or 1
    first_pos = -4.0 * spb
    last_pos = n_beats * spb

    def marker(pos, beat, until):
        return (struct.pack("<d", pos) + struct.pack("<q", beat)
                + struct.pack("<I", until) + struct.pack("<I", 0))

    def grid():
        return (struct.pack(">Q", 2)
                + marker(first_pos, -4, n_beats + 4)
                + marker(last_pos, n_beats, 0))

    d = (struct.pack(">d", float(sample_rate))
         + struct.pack(">d", float(length_samples))
         + b"\x01"
         + grid()
         + grid()
         + b"\x00" * 9)
    assert len(d) == 138, len(d)
    return q_compress(d)


# ---------------------------------------------------------------- library

def add_files(db_path, files, default_bpm=None, progress=None):
    """Add `files` to the Engine DJ library at db_path.

    Returns a list of (path, status, track_id). A full m.db backup is made
    before anything is written; files already in the library are skipped.
    """
    lib = EngineLibrary(db_path)
    library_root = os.path.dirname(os.path.dirname(os.path.abspath(db_path)))
    results = []

    con = _connect_rw(db_path)
    try:
        existing = {}
        for row in con.execute("SELECT id, path FROM Track"):
            existing[_norm_path(row[1])] = row[0]

        to_add = []
        for path in files:
            full = os.path.abspath(path)
            if not os.path.isfile(full):
                results.append((path, "file not found", None))
                continue
            rel = _relative_to(library_root, full)
            if _norm_path(rel) in existing:
                results.append((path, "already in library", existing[_norm_path(rel)]))
                continue
            to_add.append((full, rel))

        if not to_add:
            return results

        backup = lib.backup()

        total = len(to_add)
        with con:
            for n, (full, rel) in enumerate(to_add, 1):
                if progress:
                    progress(n - 1, total, os.path.basename(full))
                con.execute("SAVEPOINT add_track")
                try:
                    tid = _insert_track(con, full, rel, default_bpm)
                    con.execute("RELEASE add_track")
                    results.append((full, "added", tid))
                except Exception as exc:          # keep going on a bad file
                    con.execute("ROLLBACK TO add_track")
                    con.execute("RELEASE add_track")
                    results.append((full, "failed: %s" % exc, None))
                if progress:
                    progress(n, total, os.path.basename(full))
        con.close()
        results.append(("<backup>", backup, None))
        return results
    finally:
        try:
            con.close()
        except Exception:
            pass


def _connect_rw(db_path):
    import sqlite3
    con = sqlite3.connect(db_path, timeout=30)
    con.row_factory = sqlite3.Row
    return con


def _insert_track(con, full, rel, default_bpm):
    """Insert one Track + PerformanceData pair.

    The caller must hold a savepoint: if anything fails here the savepoint is
    rolled back, so a half-written Track row never survives.
    """
    info = probe_audio(full)
    sample_rate = int(info["sample_rate"] or 44100)
    seconds = float(info["length"] or 0.0)
    if seconds <= 0:
        raise ValueError("could not read the file's length")
    length_samples = int(round(seconds * sample_rate))
    bpm = info["bpm"] or default_bpm or 128.0

    filename = os.path.basename(full)
    title = info["title"] or os.path.splitext(filename)[0]
    file_type = os.path.splitext(full)[1].lower().lstrip(".")
    now = int(time.time())

    cols = [r[1] for r in con.execute("PRAGMA table_info(Track)")]
    row = {
        "playOrder": None,
        "length": int(round(seconds)),
        "bpm": int(round(bpm)) if bpm else None,
        "year": None,
        "path": rel,
        "filename": filename,
        "bitrate": info["bitrate"] or 0,
        "bpmAnalyzed": float(bpm),
        "albumArtId": 1,
        "fileBytes": os.path.getsize(full),
        "title": title,
        "artist": info["artist"],
        "album": info["album"],
        "genre": info["genre"],
        "comment": None,
        "label": None,
        "composer": None,
        "remixer": None,
        "key": None,
        "rating": 0,
        "albumArt": None,
        "timeLastPlayed": None,
        "isPlayed": 0,
        "fileType": file_type,
        "isAnalyzed": 1,
        "dateCreated": now,
        "dateAdded": now,
        "isAvailable": 1,
        "isMetadataOfPackedTrackChanged": 0,
        "isPerfomanceDataOfPackedTrackChanged": 0,
        "playedIndicator": 0,
        "isMetadataImported": 0,
        "pdbImportKey": None,
        "streamingSource": 0,
        "uri": None,
        "isBeatGridLocked": 0,
        "originDatabaseUuid": None,
        "originTrackId": None,
        "streamingFlags": 0,
        "explicitLyrics": 0,
        "lastEditTime": now,
        "albumArtSourceHash": None,
    }
    use = {k: v for k, v in row.items() if k in cols}
    keys = list(use.keys())
    sql = "INSERT INTO Track (%s) VALUES (%s)" % (
        ",".join(keys), ",".join("?" * len(keys)))
    cur = con.execute(sql, [use[k] for k in keys])
    tid = cur.lastrowid

    pd_cols = [r[1] for r in con.execute("PRAGMA table_info(PerformanceData)")]
    pd = {
        "trackId": tid,
        "trackData": build_track_data(sample_rate, length_samples),
        "overviewWaveFormData": None,
        "beatData": build_beat_data(sample_rate, length_samples, bpm),
        "quickCues": encode_quick_cues(_empty_cues(), -1.0, 0),
        "loops": b"",
        "thirdPartySourceId": None,
        "activeOnLoadLoops": 0,
    }
    use_pd = {k: v for k, v in pd.items() if k in pd_cols}
    keys = list(use_pd.keys())
    sql = "INSERT INTO PerformanceData (%s) VALUES (%s)" % (
        ",".join(keys), ",".join("?" * len(keys)))
    vals = [use_pd[k] for k in keys]
    try:
        con.execute(sql, vals)
    except Exception:
        # Some libraries were written with a different primary key shape;
        # fall back to a plain column list with the rowid key.
        con.execute("INSERT OR REPLACE INTO PerformanceData (%s) VALUES (%s)" % (
            ",".join(keys), ",".join("?" * len(keys))), vals)
    return tid


def _relative_to(root, path):
    try:
        rel = os.path.relpath(path, root)
    except ValueError:
        rel = path
    return rel.replace("\\", "/")


def _norm_path(p):
    if not p:
        return ""
    return os.path.normcase(os.path.normpath(str(p).replace("\\", "/")))
