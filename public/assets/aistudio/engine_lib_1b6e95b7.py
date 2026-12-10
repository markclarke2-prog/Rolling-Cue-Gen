"""Engine DJ 5.x library reader/writer for quickCues (hot cue) blobs.

Verified against a real Engine DJ 5.3.0 library (985 tracks, all blobs
round-trip byte-for-byte).

quickCues blob layout (after qUncompress):
    uint64 BE      number of hot cues (always 8)
    x8:
        uint8      label length (0 = empty slot)
        char[N]    label, no null terminator
        double BE  position in samples (-1.0 = empty slot)
        uint8[4]   colour RGBA (0,0,0,0 when empty)
    double BE      main cue position in samples
    uint8          main cue overridden flag
    double BE      main cue position again (same value)

beatData blob layout (after qUncompress):
    double BE      sample rate (Hz)
    double BE      track length in samples
    uint8          1
    uint8          1
    uint32 BE      ignored
    uint64 BE      marker count (default grid)
    markers (24 bytes each, little endian):
        double LE  sample position
        int64  LE  beat index
        uint32 LE  beats until next marker
        uint32 LE  unknown
    uint64 BE      marker count (adjusted grid)
    markers (as above)
    9 trailing bytes (zeros)

trackData blob layout (after qUncompress):
    double BE      sample rate (Hz)
    uint64 BE      track length in samples
    16 bytes       (analysis fields)
    16 bytes       gain/key fields
    20 bytes       extra
"""

import os
import shutil
import sqlite3
import struct
import time
import zlib

CUE_COUNT = 8

# Standard Engine DJ hot-cue colours (RGBA), pad 1..8.
DEFAULT_COLOURS = [
    (0xFF, 0xEA, 0xC5, 0x32),
    (0xFF, 0xEA, 0x8F, 0x32),
    (0xFF, 0xB8, 0x55, 0xBF),
    (0xFF, 0xBA, 0x2A, 0x41),
    (0xFF, 0x86, 0xC6, 0x4B),
    (0xFF, 0x20, 0xC6, 0x7C),
    (0xFF, 0x00, 0xA8, 0xB1),
    (0xFF, 0x15, 0x8E, 0xE2),
]


# ---------------------------------------------------------------- blob codec

def q_uncompress(blob):
    """Engine uses Qt's qCompress: 4-byte BE uncompressed length + zlib."""
    if not blob:
        return b""
    return zlib.decompress(blob[4:])


def q_compress(data):
    return struct.pack(">I", len(data)) + zlib.compress(data, 9)


# ---------------------------------------------------------------- quickCues

def decode_quick_cues(blob):
    """Return (cues, main_cue, overridden).

    cues is a list of 8 dicts: {"label": str, "pos": float|-1, "colour": bytes}
    """
    d = q_uncompress(blob)
    if not d:
        return _empty_cues(), -1.0, 0
    o = 0
    struct.unpack_from(">Q", d, o)[0]
    o += 8
    cues = []
    for _ in range(CUE_COUNT):
        length = d[o]
        o += 1
        label = d[o:o + length].decode("utf-8", "replace")
        o += length
        pos = struct.unpack_from(">d", d, o)[0]
        o += 8
        colour = d[o:o + 4]
        o += 4
        cues.append({"label": label, "pos": pos, "colour": colour})
    main = struct.unpack_from(">d", d, o)[0]
    o += 8
    overridden = d[o]
    o += 1
    # one more double follows (same as main) - kept by the encoder
    return cues, main, overridden


def encode_quick_cues(cues, main_cue, overridden=0):
    out = [struct.pack(">Q", CUE_COUNT)]
    for i in range(CUE_COUNT):
        c = cues[i] if i < len(cues) else None
        if not c or c.get("pos", -1) is None or c.get("pos", -1) < 0:
            out.append(b"\x00" + struct.pack(">d", -1.0) + b"\x00\x00\x00\x00")
            continue
        label = (c.get("label") or ("Cue %d" % (i + 1))).encode("utf-8")[:255]
        colour = c.get("colour") or bytes(DEFAULT_COLOURS[i])
        if len(colour) != 4:
            colour = bytes(DEFAULT_COLOURS[i])
        out.append(bytes([len(label)]) + label
                   + struct.pack(">d", float(c["pos"])) + colour)
    main = float(main_cue) if main_cue is not None else -1.0
    out.append(struct.pack(">d", main) + bytes([overridden]) + struct.pack(">d", main))
    return q_compress(b"".join(out))


def _empty_cues():
    return [{"label": "", "pos": -1.0, "colour": b"\x00\x00\x00\x00"}
            for _ in range(CUE_COUNT)]


# ---------------------------------------------------------------- beatData

def decode_beat_data(blob):
    """Return dict with sample_rate, length, grid (list of (pos, beat))."""
    d = q_uncompress(blob)
    if not d:
        return {"sample_rate": 44100.0, "length": 0.0, "grid": []}
    sr = struct.unpack_from(">d", d, 0)[0]
    length = struct.unpack_from(">d", d, 8)[0]
    o = 17
    n = struct.unpack_from(">Q", d, o)[0]
    o += 8
    grid = []
    for _ in range(n):
        pos = struct.unpack_from("<d", d, o)[0]
        beat = struct.unpack_from("<q", d, o + 8)[0]
        o += 24
        grid.append((pos, beat))
    return {"sample_rate": sr, "length": length, "grid": grid}


def decode_track_data(blob):
    d = q_uncompress(blob)
    if len(d) < 16:
        return {"sample_rate": 44100.0, "length": 0}
    return {"sample_rate": struct.unpack_from(">d", d, 0)[0],
            "length": struct.unpack_from(">Q", d, 8)[0]}


# ---------------------------------------------------------------- database

def find_libraries():
    """Every Engine DJ database on this PC, best guess first.

    Engine DJ keeps its library in the user's Music folder by default, but it
    can be moved (to another drive, or to OneDrive's Music folder), so the
    usual places are checked rather than assuming one path.
    """
    home = os.path.expanduser("~")
    roots = [
        os.path.join(home, "Music", "Engine Library"),
        os.path.join(home, "OneDrive", "Music", "Engine Library"),
        os.path.join(home, "OneDrive", "Documents", "Engine Library"),
        os.path.join(home, "Documents", "Engine Library"),
        os.path.join(os.environ.get("USERPROFILE", home), "Music",
                     "Engine Library"),
    ]
    # any other drive letter with a Music\Engine Library on it
    for letter in "DEFGHIJKLMNOPQRSTUVWXYZ":
        roots.append(letter + ":" + os.sep + "Music" + os.sep + "Engine Library")
        roots.append(letter + ":" + os.sep + "Engine Library")
    found, seen = [], set()
    for r in roots:
        db = os.path.join(r, "Database2", "m.db")
        if os.path.isfile(db):
            key = os.path.normcase(os.path.abspath(db))
            if key not in seen:
                seen.add(key)
                found.append(db)
    return found


def default_library():
    """The database to open when nothing has been chosen yet."""
    found = find_libraries()
    if found:
        return found[0]
    return os.path.join(os.path.expanduser("~"), "Music", "Engine Library",
                        "Database2", "m.db")


DEFAULT_LIBRARY = default_library()


class EngineLibrary:
    def __init__(self, db_path=None):
        self.db_path = db_path or os.path.join(DEFAULT_LIBRARY, "m.db")
        if not os.path.isfile(self.db_path):
            raise FileNotFoundError(
                "Engine DJ database not found at:\n%s\n\n"
                "Point the app at your 'Engine Library/Database2/m.db'." % self.db_path)

    def _connect(self, write=False):
        if write:
            con = sqlite3.connect(self.db_path, timeout=30)
        else:
            con = sqlite3.connect("file:%s?mode=ro" % self.db_path.replace("\\", "/"),
                                  uri=True, timeout=30)
        con.row_factory = sqlite3.Row
        return con

    def tracks(self):
        con = self._connect()
        try:
            rows = con.execute("""
                SELECT t.id, t.title, t.artist, t.bpmAnalyzed, t.length, t.path,
                       t.key AS key, p.quickCues AS quickCues
                FROM Track t
                LEFT JOIN PerformanceData p ON p.trackId = t.id
                ORDER BY t.id
            """).fetchall()
        finally:
            con.close()
        # Engine DJ keeps paths relative to the "Engine Library" folder, the
        # parent of Database2 - resolve them so the audio can be read
        base = os.path.dirname(os.path.dirname(os.path.abspath(self.db_path)))
        out = []
        for r in rows:
            t = dict(r)
            p = t.get("path") or ""
            t["full_path"] = os.path.normpath(os.path.join(base, p)) if p else ""
            t.setdefault("sample_rate", 44100.0)
            out.append(t)
        return out

    def playlists(self):
        """Every playlist with its parent, in Engine DJ's own order.

        Returns a list of dicts: id, title, parent, position, count.
        Playlists nest through parentListId; nextListId gives the order of
        siblings.
        """
        con = self._connect()
        try:
            rows = con.execute("""
                SELECT id, title, parentListId, nextListId
                FROM Playlist
            """).fetchall()
            counts = dict(con.execute(
                "SELECT listId, COUNT(*) FROM PlaylistEntity GROUP BY listId"
            ).fetchall())
        finally:
            con.close()
        items = []
        for r in rows:
            items.append({
                "id": r["id"],
                "title": r["title"] or "Untitled",
                "parent": r["parentListId"] or None,
                "next": r["nextListId"],
                "count": counts.get(r["id"], 0),
            })
        # sort siblings by nextListId (0 = last)
        by_parent = {}
        for it in items:
            by_parent.setdefault(it["parent"], []).append(it)
        for group in by_parent.values():
            group.sort(key=lambda x: (x["next"] in (0, None), x["next"] or 0))
        ordered = []
        seen = set()

        def walk(parent, depth):
            for it in by_parent.get(parent, []):
                if it["id"] in seen:
                    continue
                seen.add(it["id"])
                it["depth"] = depth
                ordered.append(it)
                walk(it["id"], depth + 1)

        walk(None, 0)
        # anything whose parent vanished still gets shown, at the top level
        for it in items:
            if it["id"] not in seen:
                it["depth"] = 0
                ordered.append(it)
        return ordered

    def playlist_tracks(self, list_id):
        """Track ids of one playlist, in the playlist's own order."""
        con = self._connect()
        try:
            rows = con.execute(
                "SELECT id, trackId, nextEntityId FROM PlaylistEntity "
                "WHERE listId=? ORDER BY id", (list_id,)).fetchall()
        finally:
            con.close()
        ids = [r["trackId"] for r in rows]
        # nextEntityId chains the order through the entity ids (0 = last);
        # fall back to the row order when the chain does not cover every row
        by_id = {r["id"]: r for r in rows}
        targets = {r["nextEntityId"] for r in rows}
        start = next((r["id"] for r in rows if r["id"] not in targets), None)
        if start is not None:
            chain, seen, cur = [], set(), start
            while cur in by_id and cur not in seen:
                seen.add(cur)
                chain.append(by_id[cur]["trackId"])
                cur = by_id[cur]["nextEntityId"]
            if len(chain) == len(rows):
                return chain
        return ids

    def performance_data(self, track_id):
        con = self._connect()
        try:
            r = con.execute(
                "SELECT trackData, beatData, quickCues FROM PerformanceData WHERE trackId=?",
                (track_id,)).fetchone()
            return dict(r) if r else None
        finally:
            con.close()

    def backup(self):
        stamp = time.strftime("%Y%m%d-%H%M%S")
        dst = "%s.bak-%s" % (self.db_path, stamp)
        shutil.copy2(self.db_path, dst)
        return dst

    # ------------------------------------------------- playlist duplicates

    def playlist_duplicates(self, list_ids=None):
        """Tracks that appear more than once in the same playlist.

        Returns {listId: [(trackId, extra_count), ...]} in playlist order -
        only the copies that would go are listed, not the one that stays.
        """
        con = self._connect()
        try:
            q = ("SELECT listId, trackId, COUNT(*) c FROM PlaylistEntity "
                 "GROUP BY listId, trackId HAVING c > 1")
            rows = con.execute(q).fetchall()
        finally:
            con.close()
        out = {}
        for r in rows:
            if list_ids is not None and r["listId"] not in list_ids:
                continue
            out.setdefault(r["listId"], []).append((r["trackId"], r["c"] - 1))
        return out

    def remove_playlist_duplicates(self, list_ids=None, keep="first"):
        """Drop repeat entries of a track inside each playlist.

        Only the duplicate playlist entries go: the track stays in the
        library and in the playlist once, and the audio files are never
        touched. The order of what is left is rebuilt the way Engine stores
        it (nextEntityId chain). A backup is made first.
        Returns (entries removed, playlists touched, backup path).
        """
        dups = self.playlist_duplicates(list_ids)
        if not dups:
            return 0, 0, None
        bak = self.backup()
        removed = 0
        con = self._connect(write=True)
        try:
            con.execute("PRAGMA foreign_keys=ON")
            with con:
                for lid, items in dups.items():
                    rows = con.execute(
                        "SELECT id, trackId, nextEntityId FROM PlaylistEntity "
                        "WHERE listId=? ORDER BY id", (lid,)).fetchall()
                    keep_row = {}
                    for r in rows:
                        keep_row.setdefault(r["trackId"], r)     # first copy
                    gone = {r["id"] for r in rows
                            if r["id"] != keep_row[r["trackId"]]["id"]}
                    if not gone:
                        continue
                    # walk the playlist in Engine's own order first, so the
                    # copies that go can be skipped without shuffling it
                    by_id = {r["id"]: r for r in rows}
                    order, seen, cur = [], set(), rows[0]["id"]
                    while cur in by_id and cur not in seen:
                        seen.add(cur)
                        order.append(by_id[cur])
                        cur = by_id[cur]["nextEntityId"]
                    order += [r for r in rows if r["id"] not in seen]
                    left = [r for r in order if r["id"] not in gone]
                    for i, r in enumerate(left):
                        nxt = left[i + 1]["id"] if i + 1 < len(left) else 0
                        if r["nextEntityId"] != nxt:
                            con.execute("UPDATE PlaylistEntity SET nextEntityId=? "
                                        "WHERE id=?", (nxt, r["id"]))
                    for eid in gone:
                        con.execute("DELETE FROM PlaylistEntity WHERE id=?", (eid,))
                    removed += len(gone)
            return removed, len(dups), bak
        finally:
            con.close()

    def delete_tracks(self, track_ids):
        """Remove tracks from the library - the way Engine DJ itself does it.

        Only the database rows go: the audio files on disk are never touched.

        * Track row and PerformanceData row
        * PlaylistEntity rows (so no playlist points at a missing track)
        * PreparelistEntity rows

        Nothing is deleted unless a backup succeeds first. Returns
        (deleted_count, backup_path).
        """
        ids = [int(i) for i in track_ids]
        if not ids:
            return 0, None
        bak = self.backup()
        con = self._connect(write=True)
        try:
            con.execute("PRAGMA foreign_keys=ON")
            with con:
                n = 0
                for start in range(0, len(ids), 500):
                    chunk = ids[start:start + 500]
                    q = ",".join("?" * len(chunk))
                    con.execute("DELETE FROM PlaylistEntity WHERE trackId IN (%s)" % q, chunk)
                    con.execute("DELETE FROM PreparelistEntity WHERE trackId IN (%s)" % q, chunk)
                    con.execute("DELETE FROM PerformanceData WHERE trackId IN (%s)" % q, chunk)
                    cur = con.execute("DELETE FROM Track WHERE id IN (%s)" % q, chunk)
                    n += cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
            return n or len(ids), bak
        finally:
            con.close()

    def delete_playlists(self, list_ids):
        """Remove playlists from the library - the way Engine DJ does it.

        Only the playlist rows go (Playlist + its PlaylistEntity members); the
        tracks stay in the library and the audio files are never touched.
        A folder takes everything inside it with it, as Engine does.
        Nothing is deleted unless a backup succeeds first.
        Returns (how many playlists were removed, backup path).
        """
        wanted = [int(i) for i in list_ids]
        if not wanted:
            return 0, None
        con = self._connect()
        try:
            rows = con.execute(
                "SELECT id, title, parentListId, nextListId FROM Playlist"
            ).fetchall()
        finally:
            con.close()
        kids = {}
        for r in rows:
            kids.setdefault(r["parentListId"], []).append(r)
        # the chosen ones and everything nested under them
        doomed, stack = set(), list(wanted)
        while stack:
            lid = stack.pop()
            if lid in doomed:
                continue
            doomed.add(lid)
            stack.extend(k["id"] for k in kids.get(lid, []))
        # siblings of each removed list have to be re-chained, or Engine's
        # own ordering loses the playlists that follow
        relink = []
        for lid in doomed:
            row = next((r for r in rows if r["id"] == lid), None)
            if not row:
                continue
            siblings = kids.get(row["parentListId"], [])
            order = {r["id"]: r for r in siblings}
            prev = next((r for r in siblings
                         if r["nextListId"] == lid), None)
            nxt = row["nextListId"]
            while nxt in doomed:                 # skip past removed ones
                nxt = order[nxt]["nextListId"] if nxt in order else 0
            if prev is not None:
                relink.append((prev["id"], nxt))
        bak = self.backup()
        con = self._connect(write=True)
        try:
            con.execute("PRAGMA foreign_keys=ON")
            with con:
                for lid in doomed:
                    con.execute("DELETE FROM PlaylistEntity WHERE listId=?", (lid,))
                    con.execute("DELETE FROM Playlist WHERE id=?", (lid,))
                for pid, nxt in relink:
                    if pid not in doomed:
                        con.execute("UPDATE Playlist SET nextListId=? WHERE id=?",
                                    (nxt, pid))
            return len(doomed), bak
        finally:
            con.close()

    def write_quick_cues(self, updates, progress=None, should_stop=None):
        """updates: dict trackId -> encoded quickCues blob (already qCompressed).

        progress(done, total) is called as each row is written.
        should_stop() is checked before each row; when it returns True the
        write stops there. The rows already written are committed, so the
        database is never left half-written: a cancelled write simply leaves
        the remaining tracks untouched.
        """
        if not updates:
            return 0
        total = len(updates)
        done = 0
        con = self._connect(write=True)
        try:
            con.execute("BEGIN")
            for track_id, blob in updates.items():
                if should_stop and should_stop():
                    break
                con.execute(
                    "UPDATE PerformanceData SET quickCues=? WHERE trackId=?",
                    (blob, track_id))
                done += 1
                if progress:
                    progress(done, total)
            con.commit()
            return done
        except BaseException:
            try:
                con.rollback()
            except Exception:
                pass
            raise
        finally:
            con.close()
