"""The Hub app "Media" (backend/hub_media_library.py, hub_media_tags.py)."""

import io
import json
import os
import random
import struct

import pytest

import files_manager
import files_ops
import files_server as fs
import hub_apps
import hub_media_library as media
import hub_media_tags as tags
from password_utils import hash_password

H = {"X-AlvaOS-Files": "1"}


# ── Small files with tags, made by hand ─────────────────────────────────────

def id3(frames, version=3, audio=b"\xff\xfb" + b"\0" * 400):
    body = b""
    for name, data in frames:
        size = len(data)
        packed = bytes([(size >> s) & 127 for s in (21, 14, 7, 0)]) if version == 4 else struct.pack(">I", size)
        body += name.encode() + packed + b"\0\0" + data
    length = len(body)
    return b"ID3" + bytes([version, 0, 0]) + bytes([(length >> s) & 127 for s in (21, 14, 7, 0)]) + body + audio


def text(value, encoding=3):
    return bytes([encoding]) + value.encode({1: "utf-16", 3: "utf-8", 0: "latin-1"}[encoding])


APIC = b"\0image/jpeg\0\x03front\0JPEGDATA"


def vorbis(pairs):
    out = struct.pack("<I", 2) + b"me" + struct.pack("<I", len(pairs))
    for p in pairs:
        out += struct.pack("<I", len(p.encode())) + p.encode()
    return out


def flac(pairs):
    block = vorbis(pairs)
    return b"fLaC" + b"\x00" + (34).to_bytes(3, "big") + b"\0" * 34 + b"\x84" + len(block).to_bytes(3, "big") + block


def ogg(packet_list):
    out = b""
    for packet in packet_list:
        laces = [255] * (len(packet) // 255) + [len(packet) % 255]
        out += b"OggS\0\0" + b"\0" * 8 + b"SER1" + b"\0" * 8 + bytes([len(laces)]) + bytes(laces) + packet
    return out


def box(kind, content):
    return struct.pack(">I", len(content) + 8) + kind + content


def m4a(title, track):
    def item(kind, value):
        return box(kind, box(b"data", struct.pack(">II", 1, 0) + value))
    ilst = box(b"ilst", item(b"\xa9nam", title.encode()) + item(b"trkn", struct.pack(">HHHH", 0, track, 9, 0))
               + item(b"covr", b"PNGDATA"))
    return box(b"ftyp", b"M4A \0\0\0\0") + box(b"mdat", b"\0" * 300000) + box(b"moov", box(b"udta", box(b"meta", b"\0" * 4 + ilst)))


def read_tags(name, data, **kw):
    return tags.read_tags(name, len(data), lambda a, n: data[a:a + n], **kw)


@pytest.mark.parametrize("version", [3, 4])
def test_mp3_tags_and_cover(version):
    data = id3([("APIC", APIC), ("TIT2", text("Schön", 1)), ("TPE1", text("Band")), ("TALB", text("Album", 0)),
                ("TRCK", text("3/12"))], version)
    found = read_tags("a.mp3", data, picture=True)
    assert (found["title"], found["artist"], found["album"], found["track"]) == ("Schön", "Band", "Album", 3)
    assert found["cover"] and found["picture"] == b"JPEGDATA"
    assert "picture" not in read_tags("a.mp3", data)


def test_old_id3_at_the_end():
    tail = b"TAG" + b"Title".ljust(30, b"\0") + b"Artist".ljust(30, b"\0") + b"Alb".ljust(30, b"\0") + b"2000" \
        + b"\0" * 28 + b"\0\x07" + b"\x0c"
    found = read_tags("a.mp3", b"\xff\xfb" + b"\0" * 500 + tail)
    assert (found["title"], found["artist"], found["track"]) == ("Title", "Artist", 7)


def test_flac_ogg_opus_and_mp4():
    pairs = ["TITLE=Song", "ARTIST=Zoë", "TRACKNUMBER=2", "DISCNUMBER=1"]
    for name, data in (("a.flac", flac(pairs)), ("a.ogg", ogg([b"\x01vorbis....", b"\x03vorbis" + vorbis(pairs)])),
                       ("a.opus", ogg([b"OpusHead", b"OpusTags" + vorbis(pairs + ["X=" + "y" * 900])]))):
        found = read_tags(name, data)
        assert (found["title"], found["artist"], found["track"], found["disc"]) == ("Song", "Zoë", 2, 1), name
    found = read_tags("a.m4b", m4a("Chapter", 4), picture=True)
    assert (found["title"], found["track"], found["picture"]) == ("Chapter", 4, b"PNGDATA")


def test_damaged_files_never_raise_and_read_little():
    good = [id3([("APIC", APIC), ("TIT2", text("t"))]), flac(["TITLE=a"]), ogg([b"OpusHead", b"OpusTags" + vorbis(["TITLE=a"])]),
            m4a("x", 1)[:200] + m4a("x", 1)[-200:]]
    rng = random.Random(1)
    for _ in range(1500):
        data = bytearray(rng.choice(good))
        for _ in range(rng.randint(1, 12)):
            data[rng.randrange(len(data))] = rng.randrange(256)
        data = bytes(data[:rng.randint(0, len(data))])
        for name in ("a.mp3", "a.flac", "a.m4a"):
            read_tags(name, data, picture=True)
    assert read_tags("a.mp3", b"ID3\x03\0\0\x7f\x7f\x7f\x7fTIT2\xff\xff\xff\xff\0\0")["title"] == ""
    asked = []
    size = 10 ** 12
    tags.read_tags("a.m4a", size, lambda a, n: asked.append(n) or (b"\0\0\0\x08ftyp" + b"\0\0\0\x09free\0" * (n // 9))[:n])
    assert sum(asked) <= tags.MAX_BYTES


def test_subtitles_become_vtt():
    out = media.to_vtt(b"1\r\n00:00:01,500 --> 00:00:02,000\r\nGr\xfcezi, hi\r\n")
    assert out.startswith("WEBVTT\n\n") and "00:00:01.500 --> 00:00:02.000" in out and "Grüezi, hi" in out
    assert media.to_vtt(b"WEBVTT\n\nx") == "WEBVTT\n\nx"


# ── The Hub endpoints: real folder walking, rights as the helper would ──────

@pytest.fixture
def nas(tmp_path, monkeypatch):
    root = tmp_path / "pool"
    files = {
        "Anna/Music/Band/1 first.mp3": id3([("TIT2", text("First")), ("TALB", text("A"))]),
        "Anna/Music/.hidden/x.mp3": id3([]),
        "Family/Videos/Trip.mp4": b"0123456789", "Family/Videos/Trip.de.srt": b"1\n00:00:01,000 --> 00:00:02,000\nHallo\n",
        "Family/Videos/Other.srt": b"", "Family/Music/shared.mp3": id3([("TIT2", text("Shared"))]),
        "Family/Music/cover.jpg": b"not a picture", "ben/Music/own.mp3": id3([("TIT2", text("Ben own"))]),
    }
    for name, data in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_bytes(data)
    shares = {
        "1": {"name": "Anna", "path": str(root / "Anna"), "protocol": "smb", "smb_permissions": {"anna": "write"}},
        "2": {"name": "Family", "path": str(root / "Family"), "protocol": "smb",
              "smb_permissions": {"anna": "write", "ben": "read"}},
        "3": {"name": "ben", "path": str(root / "ben"), "protocol": "smb", "smb_permissions": {"ben": "write"}},
    }
    users = {u: {"files_auth": hash_password(u + "-pass")} for u in ("anna", "ben")}
    for name, data in (("users.json", users), ("shares.json", shares), ("auth.json", hash_password("admin-pass"))):
        (tmp_path / name).write_text(json.dumps(data))
    for attr, name in (("USERS_FILE", "users.json"), ("SHARES_FILE", "shares.json"), ("AUTH_FILE", "auth.json"),
                       ("SESSIONS_FILE", "sessions.json"), ("LINKS_FILE", "links.json"), ("SECRET_FILE", "secret")):
        monkeypatch.setattr(fs, attr, str(tmp_path / name))
    monkeypatch.setattr(fs, "STATE_DIR", str(tmp_path))
    monkeypatch.setattr(fs, "THUMB_DIR", str(tmp_path / "cache" / "thumbs"))
    monkeypatch.setattr(hub_apps, "SETTINGS_FILE", str(tmp_path / "hub.json"))
    fs._attempts.clear()
    media._trees.clear()
    media._sizes.clear()
    monkeypatch.setattr(media, "tags", media.TagCache())
    seen = []

    def may(path, user):
        return user is None or not (user == "ben" and "/pool/Anna" in path)

    def run_helper(args, timeout=600, user=None):
        seen.append((args[0], args[1], user))
        if args[0] == "files-tree" and may(args[1], user) and os.path.isdir(args[1]):
            return files_ops.tree(args[1], root=str(root)), ""
        return None, "no"

    def list_entries(path, user=None):
        if not may(path, user) or not os.path.isdir(path):
            return None, "no"
        return files_ops.list_dir(path, root=str(root)), ""

    def file_size(path, user=None):
        return os.path.getsize(path) if may(path, user) and os.path.isfile(path) else None

    def open_stream(path, chunk=0, part=None, user=None):
        if file_size(path, user) is None:
            return None, "no"
        with open(path, "rb") as f:
            data = f.read()
        return iter([data[part[0]:part[0] + part[1]] if part else data]), ""

    def pipe_helper(args, stream, chunk=0, user=None):
        seen.append((args[0], args[1], user))
        if args[0] != "files-tags" or not may(args[1], user):
            return None, "no"
        return files_ops.media_tags(args[1], stream, root=str(root)), ""

    for name, fn in (("run_helper", run_helper), ("pipe_helper", pipe_helper), ("list_entries", list_entries), ("file_size", file_size),
                     ("open_stream", open_stream)):
        monkeypatch.setattr(files_manager, name, fn)

    def client(user):
        c = fs.app.test_client()
        assert c.post("/api/login", json={"username": user, "password": user + "-pass"}).status_code == 200
        return c
    client.seen, client.root, client.state = seen, root, tmp_path
    return client


def library(c, kind="music"):
    for _ in range(200):
        data = c.get(f"/api/media-library?kind={kind}").get_json()
        if not data["pending"]:
            return data
        media.tags._pool.submit(lambda: None).result(timeout=10)
    raise AssertionError("tags never ready")


def titles(data):
    return sorted(i.get("title") or i["path"] for i in data["items"])


def test_the_usual_folders_and_only_what_one_may_open(nas):
    anna, ben = library(nas("anna")), library(nas("ben"))
    assert titles(anna) == ["First", "Shared"]                 # not the hidden one, not ben's
    assert titles(ben) == ["Ben own", "Shared"]                # nothing of Anna
    assert ("files-tree", str(nas.root / "Family" / "Music"), "ben") in nas.seen
    assert not any("/pool/Anna" in path and user == "ben" for _, path, user in nas.seen)
    shared = next(i for i in anna["items"] if i["share"] == "Family")
    assert shared["cover"] is True and shared["path"] == "Music/shared.mp3" and shared["root"] == "Music"


def test_stream_cover_and_subtitles_check_rights(nas):
    ben, anna = nas("ben"), nas("anna")
    library(anna)
    secret = "share=Anna&path=Music/Band/1 first.mp3"
    for url in ("stream", "cover"):
        assert ben.get(f"/api/media-library/{url}?{secret}").status_code == 404
    for bad in ("share=ben&path=../Anna/Music/Band/1 first.mp3", "share=ben&path=/etc/passwd",
                "share=Family&path=Videos/../../Anna/Music/Band/1 first.mp3", "share=Anna&path=Music/.hidden/x.mp3"):
        assert anna.get(f"/api/media-library/stream?{bad}").status_code == 404, bad
    assert fs.app.test_client().get(f"/api/media-library/stream?{secret}").status_code == 401
    assert ben.get("/api/media-library/subtitle?share=Family&path=Videos/Trip.mp4").status_code == 404
    out = ben.get("/api/media-library/subtitle?share=Family&path=Videos/Trip.de.srt")
    assert out.mimetype == "text/vtt" and "Hallo" in out.get_data(as_text=True)
    assert anna.get("/api/media-library/cover?share=Family&path=Music/shared.mp3").status_code == 404   # broken picture


def test_ranges(nas):
    c = nas("anna")
    url = "/api/media-library/stream?share=Family&path=Videos/Trip.mp4"
    whole = c.get(url)
    assert whole.status_code == 200 and whole.data == b"0123456789" and whole.headers["Accept-Ranges"] == "bytes"
    assert whole.mimetype == "video/mp4"
    part = c.get(url, headers={"Range": "bytes=2-5"})
    assert part.status_code == 206 and part.data == b"2345" and part.headers["Content-Range"] == "bytes 2-5/10"
    assert c.get(url, headers={"Range": "bytes=-3"}).data == b"789"
    assert c.get(url, headers={"Range": "bytes=50-"}).status_code == 416
    assert c.get("/api/media-library/stream?share=Family&path=Videos/Trip.de.srt").status_code == 404


def test_videos_with_subtitles_beside_them(nas):
    data = library(nas("ben"), "videos")
    assert [(i["path"], i.get("subtitles")) for i in data["items"]] == [("Videos/Trip.mp4", ["Trip.de.srt"])]


def test_chosen_folders_stay_within_what_one_may_open(nas):
    ben = nas("ben")

    def post(body):
        return ben.post("/api/media-library/folders", json=body, headers=H)

    assert post({"kind": "music", "folders": [{"share": "Anna", "path": "Music"}]}).status_code == 404
    assert post({"kind": "music", "folders": [{"share": "ben", "path": "../Anna"}]}).status_code == 404
    assert post({"kind": "photos", "folders": []}).status_code == 400
    assert ben.post("/api/media-library/folders", json={"kind": "music", "folders": []}).status_code == 403
    assert post({"kind": "music", "folders": [{"share": "ben", "path": "Music"}]}).status_code == 200
    data = library(ben)
    assert data["chosen"] and titles(data) == ["Ben own"]
    assert post({"kind": "music", "folders": None}).status_code == 200
    assert titles(library(ben)) == ["Ben own", "Shared"]


def test_a_refused_read_is_not_remembered(nas, monkeypatch):
    c = nas("anna")
    real = files_manager.pipe_helper
    monkeypatch.setattr(files_manager, "pipe_helper", lambda *a, **k: (None, "busy"))
    c.get("/api/media-library?kind=music")
    media.tags._pool.submit(lambda: None).result(timeout=10)
    assert c.get("/api/media-library?kind=music").get_json()["pending"] == 0      # not asked again at once
    monkeypatch.setattr(files_manager, "pipe_helper", real)
    monkeypatch.setattr(media, "RETRY_SECONDS", 0)
    assert titles(library(c)) == ["First", "Shared"]


def test_tags_of_many_files_in_one_call(nas):
    folder = nas.root / "Anna" / "Music"
    (folder / "link.mp3").symlink_to(nas.root / "ben" / "Music" / "own.mp3")
    (nas.root / "Anna" / "elsewhere").symlink_to(nas.root / "ben")
    asked = ["Band/1 first.mp3", "link.mp3", "../../ben/Music/own.mp3", "/etc/passwd", "Band", "gone.mp3"]
    dropped = []
    out = files_ops.media_tags(str(folder), io.BytesIO(json.dumps(asked).encode()), root=str(nas.root),
                               opened=lambda: dropped.append(True))["results"]
    assert out[0]["title"] == "First" and out[1:] == [None] * 5 and dropped == [True]
    for bad in (b"x", b"{}", json.dumps(["a"] * 201).encode(), b"[1]"):
        with pytest.raises(files_ops.FileOpError):
            files_ops.media_tags(str(folder), io.BytesIO(bad), root=str(nas.root))
    with pytest.raises(files_ops.FileOpError):
        files_ops.media_tags(str(nas.root / "Anna" / "elsewhere"), io.BytesIO(b"[]"), root=str(nas.root))


def test_positions_are_per_person_and_go_on_elsewhere(nas):
    anna, phone, ben = nas("anna"), nas("anna"), nas("ben")
    body = {"kind": "audiobooks", "share": "Family", "book": "Books/Momo", "path": "Books/Momo/2.mp3", "time": 61.25,
            "duration": 300}
    assert anna.post("/api/media-library/positions", json=body, headers=H).status_code == 200
    assert anna.post("/api/media-library/positions", json=body).status_code == 403
    saved = phone.get("/api/media-library/positions").get_json()["positions"]["audiobooks:Family/Books/Momo"]
    assert saved["path"] == "Books/Momo/2.mp3" and saved["time"] == 61.2
    assert ben.get("/api/media-library/positions").get_json()["positions"] == {}
    for bad in ({**body, "time": -1}, {**body, "time": "1"}, {**body, "share": "Anna"}, {**body, "kind": "x"},
                {**body, "path": "../../x"}):
        assert ben.post("/api/media-library/positions", json=bad, headers=H).status_code == 400, bad
    anna.post("/api/media-library/positions", json={**body, "forget": True}, headers=H)
    assert phone.get("/api/media-library/positions").get_json()["positions"] == {}


def test_off_means_off(nas):
    c = nas("anna")
    hub_apps.save({"apps": {"media": {"enabled": False}}}, ["anna", "ben"])
    for url in ("?kind=music", "/positions", "/stream?share=Family&path=Videos/Trip.mp4"):
        assert c.get("/api/media-library" + url).status_code == 403


def test_a_long_ogg_packet_does_not_take_minutes():
    """A hostile file: one comment packet of 8 MB in many small pieces."""
    import time
    def page(table, body):
        return b'OggS' + bytes(10) + b'SER1' + bytes(8) + bytes([len(table)]) + bytes(table) + body
    data = page([1], b'x') + page([255] * 255, b'a' * 65025) * 129
    started = time.monotonic()
    tags.read_tags('x.ogg', len(data), lambda start, length: data[start:start + length])
    assert time.monotonic() - started < 2


def test_a_postscript_file_named_like_a_picture_is_not_drawn():
    import hub_video
    eps = b'%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 10 10\n%%EndComments\nshowpage\n'
    assert hub_video.open_image(eps, 'cover.jpg') is None
