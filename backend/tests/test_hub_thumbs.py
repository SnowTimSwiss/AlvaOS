"""Small pictures for the Hub (backend/hub_thumbs.py): right size and way up, kept, made ahead."""

import os
import shutil
import threading
from io import BytesIO

import pytest
from PIL import Image

import files_manager
import hub_thumbs


def picture(mode="RGB", size=(4000, 3000), fmt="JPEG", turn=None, colour=(200, 100, 50)):
    buf = BytesIO()
    img = Image.new(mode, size, colour)
    extra = {}
    if turn:
        exif = Image.Exif()
        exif[274] = turn
        extra["exif"] = exif
    img.save(buf, fmt, **extra)
    return buf.getvalue()


@pytest.fixture
def disk(monkeypatch):
    """Files by path, read through the helper stand-in; every read is noted."""
    files, reads = {}, []

    def open_stream(path, part=None, user=None):
        reads.append((path, user, part))
        if path not in files:
            return None, "gone"
        data = files[path]
        return iter([data[part[0]:part[0] + part[1]] if part else data]), ""

    monkeypatch.setattr(files_manager, "open_stream", open_stream)
    return files, reads


def wait_idle():
    for _ in range(500):
        if hub_thumbs.queue.idle():
            return
        threading.Event().wait(0.01)
    raise AssertionError("the queue did not finish")


def test_thumbnail_and_preview_have_screen_sizes_and_the_right_way_up(disk, tmp_path):
    files, reads = disk
    files["/p/a.jpg"] = picture(turn=6)                     # taken upright on a phone
    small = Image.open(BytesIO(hub_thumbs.get("/p/a.jpg", "anna", "1", False, str(tmp_path))))
    assert small.size == (240, hub_thumbs.THUMB_SIDE)
    large = Image.open(BytesIO(hub_thumbs.get("/p/a.jpg", "anna", "1", True, str(tmp_path))))
    assert max(large.size) == hub_thumbs.PREVIEW_SIDE and large.size[0] < large.size[1]
    assert len(reads) == 2
    hub_thumbs.get("/p/a.jpg", "anna", "1", False, str(tmp_path))
    assert len(reads) == 2                                  # kept
    hub_thumbs.get("/p/a.jpg", "anna", "2", False, str(tmp_path))
    assert len(reads) == 3                                  # a changed file is made again


def test_see_through_parts_become_white(disk, tmp_path):
    files, _ = disk
    files["/p/a.png"] = picture("RGBA", (500, 500), "PNG", colour=(0, 0, 0, 0))
    out = Image.open(BytesIO(hub_thumbs.get("/p/a.png", None, "", False, str(tmp_path))))
    assert min(out.convert("RGB").getpixel((5, 5))) > 240


def test_too_big_and_broken_files(disk, tmp_path, monkeypatch):
    files, reads = disk
    files["/p/big.jpg"] = picture(size=(100, 100))
    monkeypatch.setattr(hub_thumbs, "THUMB_MAX_SOURCE_BYTES", 10)
    assert hub_thumbs.get("/p/big.jpg", None, "", False, str(tmp_path)) is None
    assert reads[-1][2] == (0, 11)                          # never more than the limit is read
    monkeypatch.setattr(hub_thumbs, "THUMB_MAX_SOURCE_BYTES", 10 ** 7)
    files["/p/bad.jpg"] = b"not a picture"
    assert hub_thumbs.get("/p/bad.jpg", None, "", False, str(tmp_path)) is None
    count = len(reads)
    assert hub_thumbs.get("/p/bad.jpg", None, "", False, str(tmp_path)) is None
    assert len(reads) == count                              # not read again
    assert hub_thumbs.get("/p/missing.jpg", None, "", False, str(tmp_path)) is None


def test_made_ahead_as_the_person_and_only_once(disk, tmp_path):
    files, reads = disk
    for name in ("a.jpg", "b.jpg"):
        files[f"/p/{name}"] = picture(size=(800, 600))
    listing = [("/p/a.jpg", "1"), ("/p/b.jpg", "1"), ("/p/c.mp4", "1"), ("/p/notes.txt", "1")]
    assert hub_thumbs.make_ahead(listing, "ben", str(tmp_path)) == 2
    wait_idle()
    assert sorted((p, u) for p, u, _ in reads) == [("/p/a.jpg", "ben"), ("/p/b.jpg", "ben")]
    assert hub_thumbs.make_ahead(listing, "ben", str(tmp_path)) == 0
    assert hub_thumbs.get("/p/a.jpg", "ben", "1", False, str(tmp_path))
    assert len(reads) == 2


def test_what_somebody_waits_for_comes_first():
    queue = hub_thumbs.Queue(count=1)
    gate = threading.Event()
    done = []
    first = queue.submit("block", gate.wait)
    for name in ("later1", "later2"):
        queue.submit(name, lambda n=name: done.append(n), urgent=False)
    urgent = queue.submit("now", lambda: done.append("now"))
    again = queue.submit("later2", lambda: done.append("twice"))      # somebody looks at it now
    gate.set()
    for future in (first, urgent, again):
        future.result(timeout=5)
    for _ in range(500):
        if queue.idle():
            break
        threading.Event().wait(0.01)
    assert done == ["later2", "now", "later1"]


def kept_files(folder):
    return sorted(p for p in folder.rglob("*.jpg"))


def test_the_cache_has_a_limit_and_the_longest_unused_go_first(disk, tmp_path, monkeypatch):
    files, reads = disk
    for name in "abcd":
        files[f"/p/{name}.jpg"] = picture(size=(600, 400))
    for name in "abc":
        hub_thumbs.get(f"/p/{name}.jpg", "anna", "1", False, str(tmp_path))
    for age, name in ((300, "a"), (200, "b"), (100, "c")):
        kept = hub_thumbs.cache_path(str(tmp_path), hub_thumbs.key_for("anna", f"/p/{name}.jpg", "1", False))
        then = os.stat(kept).st_mtime - age * hub_thumbs.TOUCH_AFTER
        os.utime(kept, (then, then))
    hub_thumbs.get("/p/a.jpg", "anna", "1", False, str(tmp_path))      # looked at: now the newest
    monkeypatch.setattr(hub_thumbs, "CACHE_MAX_BYTES", 3 * 4096 - 1)    # room for two only
    assert hub_thumbs.trim(str(tmp_path)) == 2 * 4096
    for name, there in (("a", True), ("b", False), ("c", True)):
        key = hub_thumbs.key_for("anna", f"/p/{name}.jpg", "1", False)
        assert (hub_thumbs.cached(str(tmp_path), key) is not None) == there


def test_a_nearly_full_disk_gets_no_cache(disk, tmp_path, monkeypatch):
    files, _ = disk
    files["/p/a.jpg"] = picture(size=(600, 400))
    usage = shutil.disk_usage(tmp_path)
    monkeypatch.setattr(hub_thumbs.shutil, "disk_usage", lambda _: usage._replace(free=1024))
    assert hub_thumbs.get("/p/a.jpg", "anna", "1", False, str(tmp_path))     # still shown
    assert kept_files(tmp_path) == []


def test_pictures_that_are_gone_or_changed_leave_the_cache(disk, tmp_path):
    files, _ = disk
    for name in ("a.jpg", "b.jpg", "trip/c.jpg"):
        files[f"/p/{name}"] = picture(size=(600, 400))
    for name, user in (("a.jpg", "anna"), ("a.jpg", "ben"), ("b.jpg", "anna"), ("trip/c.jpg", "anna")):
        hub_thumbs.get(f"/p/{name}", user, "1", False, str(tmp_path))
    hub_thumbs.get("/p/a.jpg", "anna", "1", True, str(tmp_path))
    assert len(kept_files(tmp_path)) == 5
    hub_thumbs.get("/p/a.jpg", "anna", "2", False, str(tmp_path))       # edited: the old small one goes
    assert len(kept_files(tmp_path)) == 5
    hub_thumbs.keep_only(str(tmp_path), "/p", ["a.jpg", "trip"])        # b left over a network drive
    assert len(kept_files(tmp_path)) == 4
    hub_thumbs.forget(str(tmp_path), "/p/a.jpg")
    hub_thumbs.forget(str(tmp_path), "/p/trip")
    assert kept_files(tmp_path) == []
