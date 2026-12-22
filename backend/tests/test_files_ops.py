"""File changes in shared folders, as the helper runs them (backend/files_ops.py)."""

import io
import os
from datetime import datetime

import pytest

import files_ops as fo


@pytest.fixture
def share(tmp_path):
    root = tmp_path / "mnt"
    share = root / "main" / "Media"
    (share / "Films").mkdir(parents=True)
    os.chmod(share, 0o2770)
    (share / "notes.txt").write_text("old")
    outside = tmp_path / "etc"
    outside.mkdir()
    (outside / "shadow").write_text("secret")
    return str(root), str(share), str(outside)


def test_upload_creates_a_new_file_like_its_folder(share):
    root, s, _ = share
    assert fo.write_file(s, "a.txt", io.BytesIO(b"hello"), root) == 5
    st = os.stat(os.path.join(s, "a.txt"))
    assert open(os.path.join(s, "a.txt"), "rb").read() == b"hello"
    assert st.st_mode & 0o777 == 0o660          # share folder 2770 -> files 0660
    with pytest.raises(fo.FileOpError, match="already there"):
        fo.write_file(s, "notes.txt", io.BytesIO(b"x"), root)
    assert open(os.path.join(s, "notes.txt")).read() == "old"


def test_a_broken_upload_leaves_nothing_behind(share):
    root, s, _ = share

    class Broken(io.BytesIO):
        def read(self, n=-1):
            raise ConnectionError("browser went away")

    with pytest.raises(ConnectionError):
        fo.write_file(s, "half.bin", Broken(), root)
    assert not os.path.exists(os.path.join(s, "half.bin"))


@pytest.mark.parametrize("name", ["", ".", "..", "a/b", "../x", "x\x00y", ".alvaos-trash", "a" * 256])
def test_names_are_single_safe_components(share, name):
    root, s, _ = share
    with pytest.raises(fo.FileOpError):
        fo.write_file(s, name, io.BytesIO(b"x"), root)


def test_symlinked_folders_lead_nowhere(share):
    root, s, outside = share
    os.symlink(outside, os.path.join(s, "evil"))
    for action in (lambda: fo.write_file(os.path.join(s, "evil"), "x", io.BytesIO(b"x"), root),
                   lambda: fo.make_dir(os.path.join(s, "evil"), "x", root),
                   lambda: fo.write_file(outside, "x", io.BytesIO(b"x"), root),
                   lambda: fo.trash(s, outside, "shadow", root)):
        with pytest.raises(fo.FileOpError):
            action()
    assert os.listdir(outside) == ["shadow"]


def test_new_folder_and_rename_never_overwrite(share):
    root, s, _ = share
    fo.make_dir(s, "New", root)
    assert os.stat(os.path.join(s, "New")).st_mode & 0o7777 == 0o2770
    fo.rename(s, "New", "Holidays", root)
    assert os.path.isdir(os.path.join(s, "Holidays"))
    with pytest.raises(fo.FileOpError, match="already there"):
        fo.rename(s, "Holidays", "notes.txt", root)
    with pytest.raises(fo.FileOpError, match="not there"):
        fo.rename(s, "gone", "x", root)


def test_trash_and_restore(share):
    root, s, _ = share
    fo.write_file(os.path.join(s, "Films"), "a.mkv", io.BytesIO(b"film"), root)
    stamp = fo.trash(s, os.path.join(s, "Films"), "a.mkv", root, now=datetime(2026, 9, 1, 10, 0))
    assert not os.path.exists(os.path.join(s, "Films", "a.mkv"))
    items = fo.list_trash(s, root)
    assert [(i["name"], i["folder"], i["type"]) for i in items] == [("a.mkv", "Films", "file")]
    # Something new took the name meanwhile: the old one comes back beside it.
    fo.write_file(os.path.join(s, "Films"), "a.mkv", io.BytesIO(b"new"), root)
    assert fo.restore(s, stamp, root) == {"folder": "Films", "name": "a (restored).mkv"}
    assert open(os.path.join(s, "Films", "a (restored).mkv"), "rb").read() == b"film"
    assert fo.list_trash(s, root) == []


def test_restore_into_a_folder_that_is_gone_goes_to_the_share(share):
    root, s, _ = share
    os.makedirs(os.path.join(s, "Old", "Deep"))
    open(os.path.join(s, "Old", "Deep", "x.txt"), "w").write("x")
    stamp = fo.trash(s, os.path.join(s, "Old", "Deep"), "x.txt", root)
    os.rmdir(os.path.join(s, "Old", "Deep"))
    assert fo.restore(s, stamp, root) == {"folder": "", "name": "x.txt"}
    assert os.path.exists(os.path.join(s, "x.txt"))


def test_purge_removes_old_items_only_and_empty_removes_all(share):
    root, s, _ = share
    fo.make_dir(s, "A", root)
    fo.make_dir(s, "B", root)
    fo.trash(s, s, "A", root, now=datetime(2026, 8, 1))
    fo.trash(s, s, "B", root, now=datetime(2026, 9, 28))
    assert fo.purge(s, 30, root, now=datetime(2026, 10, 2)) == 1
    assert [i["name"] for i in fo.list_trash(s, root)] == ["B"]
    assert fo.purge(s, 0, root) == 1
    assert fo.list_trash(s, root) == []


def test_bad_trash_ids_are_refused(share):
    root, s, _ = share
    for stamp in ("../../etc", "x", "20260901-100000-a/../../x"):
        with pytest.raises(fo.FileOpError):
            fo.restore(s, stamp, root)


def test_the_trash_itself_cannot_be_a_symlink(share):
    root, s, outside = share
    os.symlink(outside, os.path.join(s, fo.TRASH_DIR))
    fo.make_dir(s, "A", root)
    with pytest.raises(fo.FileOpError):
        fo.trash(s, s, "A", root)
    assert os.listdir(outside) == ["shadow"]


def test_listing_hides_the_trash_and_puts_folders_first(share):
    root, s, _ = share
    fo.make_dir(s, "B", root)
    fo.trash(s, s, "B", root)
    fo.make_dir(s, "zeta", root)
    entries = fo.list_dir(s, root)
    assert [(e["name"], e["type"]) for e in entries] == [("Films", "folder"), ("zeta", "folder"), ("notes.txt", "file")]
    assert entries[2]["size_bytes"] == 3


def test_only_file_operations_can_run_as_a_person():
    from test_files import load_helper
    helper = load_helper()
    assert {"files-list", "files-write", "files-trash", "read-file", "file-size"} <= helper.AS_USER_OPS
    assert not {"apply-update", "write-sysfs", "vault-open", "files-trash-purge"} & helper.AS_USER_OPS


def test_move_into_another_folder_without_overwriting(share):
    root, s, outside = share
    fo.make_dir(s, "Old", root)
    fo.move(s, "notes.txt", os.path.join(s, "Films"), root)
    assert os.path.exists(os.path.join(s, "Films", "notes.txt"))
    open(os.path.join(s, "notes.txt"), "w").write("new")
    with pytest.raises(fo.FileOpError, match="already a"):
        fo.move(s, "notes.txt", os.path.join(s, "Films"), root)
    with pytest.raises(fo.FileOpError, match="into itself"):
        fo.move(s, "Films", os.path.join(s, "Films"), root)
    fo.make_dir(os.path.join(s, "Films"), "Inner", root)
    with pytest.raises(fo.FileOpError, match="into itself"):
        fo.move(s, "Films", os.path.join(s, "Films", "Inner"), root)
    with pytest.raises(fo.FileOpError):
        fo.move(s, "notes.txt", outside, root)
    with pytest.raises(fo.FileOpError, match="already in that folder"):
        fo.move(s, "notes.txt", s, root)



def test_a_folder_zips_without_symlinks_hidden_files_or_trash(share):
    import io
    import zipfile
    root, s_, outside = share
    fo.write_file(os.path.join(s_, "Films"), "a.mkv", io.BytesIO(b"film"), root)
    os.symlink(os.path.join(outside, "shadow"), os.path.join(s_, "evil.txt"))
    open(os.path.join(s_, ".DS_Store"), "w").write("x")
    fo.make_dir(s_, "Gone", root)
    fo.trash(s_, s_, "Gone", root)
    buf = io.BytesIO()
    assert fo.zip_folder(s_, buf, root) == 2
    z = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
    assert sorted(z.namelist()) == ["Films/a.mkv", "notes.txt"]
    assert z.read("Films/a.mkv") == b"film"


def test_uploads_in_pieces_continue_and_never_overwrite(share):
    import io
    root, s_, outside = share
    assert fo.part_size(s_, "big.bin", root) == 0
    assert fo.part_write(s_, "big.bin", 0, io.BytesIO(b"aaaa"), root) == 4
    with pytest.raises(fo.FileOpError, match="continues at 4"):
        fo.part_write(s_, "big.bin", 0, io.BytesIO(b"x"), root)       # a piece sent twice
    assert fo.part_size(s_, "big.bin", root) == 4                     # where to go on after a drop
    assert fo.part_write(s_, "big.bin", 4, io.BytesIO(b"bb"), root) == 6
    with pytest.raises(fo.FileOpError, match="not complete"):
        fo.part_finish(s_, "big.bin", 10, root)
    assert not any(e["name"].endswith(".alvaos-upload") for e in fo.list_dir(s_, root) if not e["name"].startswith("."))
    fo.part_finish(s_, "big.bin", 6, root)
    assert open(os.path.join(s_, "big.bin"), "rb").read() == b"aaaabb"
    assert os.stat(os.path.join(s_, "big.bin")).st_mode & 0o777 == 0o660
    with pytest.raises(fo.FileOpError, match="already there"):
        fo.part_write(s_, "notes.txt", 0, io.BytesIO(b"x"), root)
    fo.part_write(s_, "gone.bin", 0, io.BytesIO(b"x"), root)
    fo.part_abort(s_, "gone.bin", root)
    assert fo.part_size(s_, "gone.bin", root) == 0


def test_a_symlink_in_place_of_the_part_file_is_refused(share):
    import io
    root, s_, outside = share
    os.symlink(os.path.join(outside, "shadow"), os.path.join(s_, ".x.bin.alvaos-upload"))
    with pytest.raises((fo.FileOpError, OSError)):
        fo.part_write(s_, "x.bin", 0, io.BytesIO(b"pwn"), root)
    assert open(os.path.join(outside, "shadow")).read() == "secret"


def test_copy_files_and_folders_without_symlinks_or_overwriting(share):
    import io
    root, s_, outside = share
    fo.write_file(os.path.join(s_, "Films"), "a.mkv", io.BytesIO(b"film"), root)
    os.symlink(os.path.join(outside, "shadow"), os.path.join(s_, "Films", "evil"))
    assert fo.copy(s_, "Films", s_, root) == "Films (copy)"
    assert sorted(os.listdir(os.path.join(s_, "Films (copy)"))) == ["a.mkv"]
    assert fo.copy(s_, "notes.txt", s_, root) == "notes (copy).txt"
    assert fo.copy(s_, "notes.txt", s_, root) == "notes (copy 2).txt"
    assert fo.copy(s_, "notes.txt", os.path.join(s_, "Films"), root) == "notes.txt"
    with pytest.raises(fo.FileOpError, match="into itself"):
        fo.copy(s_, "Films", os.path.join(s_, "Films"), root)
    with pytest.raises(fo.FileOpError):
        fo.copy(s_, "evil", s_, root)          # not a file in the share root
    assert open(os.path.join(outside, "shadow")).read() == "secret"


def test_search_finds_names_below_a_folder(share, tmp_path):
    root, s, outside = share
    os.makedirs(os.path.join(s, "Films", "Summer 2024"))
    open(os.path.join(s, "Films", "Summer 2024", "beach-summer.MP4"), "w").close()
    open(os.path.join(s, "Films", ".beach-summer.mp4.alvaos-upload"), "w").close()
    os.symlink(outside, os.path.join(s, "Films", "summer-link"))
    fo.make_dir(s, "Old summer", root)
    fo.trash(s, s, "Old summer", root)
    out = fo.search(s, "SUMMER", root)
    assert out["complete"] is True
    assert [(r["folder"], r["name"], r["type"]) for r in out["results"]] == [
        ("Films", "Summer 2024", "folder"), ("Films/Summer 2024", "beach-summer.MP4", "file")]
    assert [r["name"] for r in fo.search(s, "beach summer", root)["results"]] == ["beach-summer.MP4"]
    assert fo.search(os.path.join(s, "Films"), "shadow", root)["results"] == []


def test_search_stops_at_the_limit_and_needs_words(share):
    root, s, _ = share
    for i in range(5):
        open(os.path.join(s, f"photo{i}.jpg"), "w").close()
    out = fo.search(s, "photo", root, limit=3)
    assert len(out["results"]) == 3 and out["complete"] is False
    with pytest.raises(fo.FileOpError):
        fo.search(s, "   ", root)


def test_versions_and_restoring_one_as_a_copy(share, tmp_path):
    root, s, outside = share
    snap = os.path.join(root, "main", ".alvaos-snapshots", "Media", "20261001-030000-auto")
    os.makedirs(snap)
    with open(os.path.join(snap, "notes.txt"), "w") as f:
        f.write("older text")
    os.symlink(os.path.join(outside, "shadow"), os.path.join(snap, "link.txt"))
    out = fo.versions("notes.txt", [s, snap, os.path.join(root, "gone"), outside], root)
    assert out[0]["size_bytes"] == 3 and out[1]["size_bytes"] == 10 and out[2] is None and out[3] is None
    assert fo.versions("link.txt", [snap], root) == [None]
    new = fo.restore_version(snap, "notes.txt", s, "notes (restored 2026-10-01 0300).txt", root)
    assert open(os.path.join(s, new)).read() == "older text"
    assert open(os.path.join(s, "notes.txt")).read() == "old"
    with pytest.raises(fo.FileOpError, match="already there"):
        fo.restore_version(snap, "notes.txt", s, new, root)
    with pytest.raises(fo.FileOpError, match="Only files"):
        fo.restore_version(snap, "link.txt", s, "x.txt", root)


def test_media_lists_photos_and_videos_newest_first(share):
    root, s, outside = share
    os.makedirs(os.path.join(s, "Films", "2023"))
    os.makedirs(os.path.join(s, ".hidden"))
    for rel, t in (("Films/2023/old.JPG", 100), ("Films/clip.mp4", 300), ("new.heic", 500),
                   (".hidden/secret.jpg", 600), ("notes.txt", 700), ("Films/.x.jpg.alvaos-upload", 800)):
        path = os.path.join(s, rel)
        open(path, "w").close()
        os.utime(path, (t, t))
    os.symlink(outside, os.path.join(s, "Films", "link"))
    out = fo.media(s, root)
    assert [(r["folder"], r["name"]) for r in out["results"]] == [("", "new.heic"), ("Films", "clip.mp4"),
                                                                  ("Films/2023", "old.JPG")]
    assert out["complete"] is True
    assert len(fo.media(s, root, limit=2)["results"]) == 2 and fo.media(s, root, limit=2)["complete"] is False


def test_a_finished_upload_keeps_its_own_date(share):
    root, s, _ = share
    for name, mtime, expect in (("old.jpg", 1600000000, 1600000000), ("bogus.jpg", 5, None)):
        fo.part_write(s, name, 0, io.BytesIO(b"abc"), root)
        fo.part_finish(s, name, 3, root, mtime=mtime)
        got = int(os.stat(os.path.join(s, name)).st_mtime)
        assert got == expect if expect else got > 1600000000      # nonsense dates are ignored


def test_files_deleted_over_the_network_are_in_the_trash(share):
    root, s, outside = share
    fo.make_dir(s, "Docs", root)
    smb = os.path.join(s, ".alvaos-trash", "smb", "Docs")
    os.makedirs(smb)
    for name, t in (("report.txt", 2000000000), ("Copy #1 of report.txt", 2000000100), ("old.txt", 100)):
        path = os.path.join(smb, name)
        open(path, "w").write(name)
        os.utime(path, (t, t))
    os.symlink(outside, os.path.join(smb, "link"))
    items = [i for i in fo.list_trash(s, root) if i["id"].startswith("smb:")]
    assert [(i["folder"], i["name"]) for i in items] == [("Docs", "report.txt"), ("Docs", "report.txt"), ("Docs", "old.txt")]
    assert all(i["from_network"] for i in items)
    back = fo.restore(s, "smb:Docs/report.txt", root)
    assert back == {"folder": "Docs", "name": "report.txt"}
    again = fo.restore(s, "smb:Docs/Copy #1 of report.txt", root)
    assert again["name"] == "report (restored).txt"
    assert open(os.path.join(s, "Docs", "report (restored).txt")).read() == "Copy #1 of report.txt"
    for bad in ("smb:../etc/passwd", "smb:Docs/../../x", "smb:Docs/link", "smb:"):
        with pytest.raises(fo.FileOpError):
            fo.restore(s, bad, root)
    assert fo.purge(s, 30, root) == 1                      # old.txt, from 1970
    assert not os.path.exists(os.path.join(smb, "old.txt"))


def test_the_whole_tree_comes_in_one_answer_for_the_sync_folder(share):
    root, s, outside = share
    os.makedirs(os.path.join(s, "Films", "Summer 2024"))
    with open(os.path.join(s, "Films", "Summer 2024", "beach.mp4"), "wb") as f:
        f.write(b"12345")
    os.utime(os.path.join(s, "Films", "Summer 2024", "beach.mp4"), (1790000000, 1790000000))
    open(os.path.join(s, "Films", ".half.mp4.alvaos-upload"), "w").close()
    os.symlink(outside, os.path.join(s, "Films", "outside-link"))
    fo.make_dir(s, "Old", root)
    fo.trash(s, s, "Old", root)
    out = fo.tree(s, root)
    assert out["complete"] is True
    by_path = {e["path"]: e for e in out["entries"]}
    assert sorted(by_path) == ["Films", "Films/Summer 2024", "Films/Summer 2024/beach.mp4", "notes.txt"]
    assert by_path["Films/Summer 2024/beach.mp4"] == {"path": "Films/Summer 2024/beach.mp4", "type": "file", "size": 5, "mtime": 1790000000}
    assert by_path["Films"]["type"] == "folder" and by_path["Films"]["size"] == 0
    assert [e["path"] for e in fo.tree(os.path.join(s, "Films"), root)["entries"]] == ["Summer 2024", "Summer 2024/beach.mp4"]
    stopped = fo.tree(s, root, limit=2)
    assert len(stopped["entries"]) == 2 and stopped["complete"] is False


def test_chosen_files_and_folders_zip_together(share):
    import zipfile
    root, s_, outside = share
    fo.write_file(os.path.join(s_, "Films"), "a.mkv", io.BytesIO(b"film"), root)
    fo.write_file(s_, "other.txt", io.BytesIO(b"x"), root)
    buf = io.BytesIO()
    assert fo.zip_folder(s_, buf, root, names=["Films", "notes.txt"]) == 2
    z = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
    assert sorted(z.namelist()) == ["Films/a.mkv", "notes.txt"]          # not other.txt
    for bad in ([], ["../etc"], ["a/b"], ["x"] * 201):
        with pytest.raises(fo.FileOpError):
            fo.zip_folder(s_, io.BytesIO(), root, names=bad)


def _zip_of(entries):
    import zipfile
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, data in entries:
            if isinstance(data, zipfile.ZipInfo):
                z.writestr(data, "target")
            else:
                z.writestr(name, data)
    return buf.getvalue()


def test_a_zip_unpacks_into_a_new_folder_next_to_it(share):
    root, s_, _ = share
    fo.write_file(s_, "Trip.zip", io.BytesIO(_zip_of([("a.txt", "A"), ("Photos/b.jpg", "B"), ("Empty/", "")])), root)
    got = fo.unzip(s_, "Trip.zip", root)
    assert got["folder"] == "Trip" and got["files"] == 2
    assert open(os.path.join(s_, "Trip", "Photos", "b.jpg")).read() == "B"
    assert os.path.isdir(os.path.join(s_, "Trip", "Empty"))
    assert os.stat(os.path.join(s_, "Trip", "a.txt")).st_mode & 0o777 == 0o660
    assert fo.unzip(s_, "Trip.zip", root)["folder"] == "Trip 2"          # never into what is there
    assert open(os.path.join(s_, "Trip.zip"), "rb").read()               # the ZIP stays


def test_a_zip_cannot_write_outside_its_folder_or_through_links(share):
    import zipfile
    root, s_, outside = share
    fo.write_file(s_, "evil.zip", io.BytesIO(_zip_of([("fine.txt", "ok"), ("../../etc/shadow", "owned")])), root)
    with pytest.raises(fo.FileOpError, match="outside"):
        fo.unzip(s_, "evil.zip", root)
    assert not os.path.exists(os.path.join(s_, "evil"))                  # nothing half unpacked is left
    assert open(os.path.join(outside, "shadow")).read() == "secret"
    fo.write_file(s_, "abs.zip", io.BytesIO(_zip_of([("/etc/passwd", "x")])), root)
    with pytest.raises(fo.FileOpError, match="outside"):
        fo.unzip(s_, "abs.zip", root)
    link = zipfile.ZipInfo("link")
    link.external_attr = (0o120777 << 16)
    fo.write_file(s_, "sym.zip", io.BytesIO(_zip_of([("link", link), ("ok.txt", "1")])), root)
    got = fo.unzip(s_, "sym.zip", root)
    assert got["files"] == 1 and not os.path.lexists(os.path.join(s_, "sym", "link"))
    fo.write_file(s_, "bad.zip", io.BytesIO(b"not a zip"), root)
    with pytest.raises(fo.FileOpError, match="not a ZIP"):
        fo.unzip(s_, "bad.zip", root)


def test_a_zip_that_unpacks_huge_is_stopped_while_writing(share, monkeypatch):
    root, s_, _ = share
    monkeypatch.setattr(fo, "UNZIP_BYTES_MAX", 1000)
    fo.write_file(s_, "bomb.zip", io.BytesIO(_zip_of([("big.bin", "0" * 5000)])), root)
    with pytest.raises(fo.FileOpError, match="more than"):
        fo.unzip(s_, "bomb.zip", root)
    assert not os.path.exists(os.path.join(s_, "bomb"))


def test_folder_size_counts_files_and_leaves_the_trash_out(share):
    root, s_, _ = share
    fo.write_file(os.path.join(s_, "Films"), "a.mkv", io.BytesIO(b"1234"), root)
    fo.make_dir(os.path.join(s_, "Films"), "Sub", root)
    fo.write_file(os.path.join(s_, "Films", "Sub"), "b", io.BytesIO(b"12"), root)
    fo.write_file(s_, "gone.txt", io.BytesIO(b"123456789"), root)
    fo.trash(s_, s_, "gone.txt", root)
    assert fo.folder_size(s_, "Films", root) == {"size": 6, "files": 2, "folders": 1, "complete": True}
    assert fo.folder_size(s_, "notes.txt", root)["size"] == 3
    with pytest.raises(fo.FileOpError):
        fo.folder_size(s_, "../x", root)
    assert fo.folder_size(s_, "Films", root, seconds=-1)["complete"] is False


def test_a_saved_office_document_replaces_its_file_whole_and_keeps_its_rights(share):
    root, s_, outside = share
    path = os.path.join(s_, "notes.txt")
    os.chmod(path, 0o640)
    assert fo.replace_file(s_, "notes.txt", io.BytesIO(b"new text"), root) == 8
    assert open(path).read() == "new text" and os.stat(path).st_mode & 0o777 == 0o640
    assert not any(n.endswith(".alvaos-save") for n in os.listdir(s_))          # nothing left over
    long_name = "ä" * 120 + ".txt"                                               # 244 bytes: a long temp name would not fit
    with open(os.path.join(s_, long_name), "w") as f:
        f.write("old")
    assert fo.replace_file(s_, long_name, io.BytesIO(b"new"), root) == 3
    # It is never a new file, never a folder, never a link, and a failed save leaves the old file.
    with pytest.raises(fo.FileOpError, match="not there"):
        fo.replace_file(s_, "ghost.docx", io.BytesIO(b"x"), root)
    with pytest.raises(fo.FileOpError, match="Only a file"):
        fo.replace_file(s_, "Films", io.BytesIO(b"x"), root)
    os.symlink(os.path.join(outside, "shadow"), os.path.join(s_, "evil.txt"))
    with pytest.raises(fo.FileOpError, match="Only a file"):
        fo.replace_file(s_, "evil.txt", io.BytesIO(b"owned"), root)
    assert open(os.path.join(outside, "shadow")).read() == "secret"

    class Broken(io.BytesIO):
        def read(self, n=-1):
            raise OSError("the connection dropped")

    with pytest.raises(OSError):
        fo.replace_file(s_, "notes.txt", Broken(b""), root)
    assert open(path).read() == "new text" and not any(n.endswith(".alvaos-save") for n in os.listdir(s_))
    with pytest.raises(fo.FileOpError, match="Nothing"):
        fo.replace_file(s_, "notes.txt", io.BytesIO(b""), root)
    assert open(path).read() == "new text"


# ── Search inside documents ──────────────────────────────────────────────────

def _docx(path, text):
    import zipfile
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("word/document.xml", f"<w:document><w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p>"
                                        "<w:p><w:r><w:t>Second &amp; last</w:t></w:r></w:p></w:body></w:document>")


def test_words_are_found_inside_text_and_office_files(tmp_path):
    root = tmp_path / "data"
    (root / "share" / "Letters").mkdir(parents=True)
    (root / "share" / "notes.txt").write_text("Call the plumber about the boiler on Monday")
    _docx(root / "share" / "Letters" / "Offer.docx", "The boiler costs 1200 francs")
    (root / "share" / "photo.jpg").write_bytes(b"boiler" * 10)                # not read: not a document
    (root / "share" / "broken.docx").write_bytes(b"not a zip at all")
    os.symlink(tmp_path, root / "share" / "link.txt")
    got = fo.search_text(str(root / "share"), "BOILER", root=str(root))
    assert [(r["folder"], r["name"]) for r in got["results"]] == [("", "notes.txt"), ("Letters", "Offer.docx")]
    assert got["complete"] and "boiler costs 1200" in got["results"][1]["snippet"]
    assert fo.search_text(str(root / "share"), "boiler francs", root=str(root))["results"][0]["name"] == "Offer.docx"
    assert fo.search_text(str(root / "share"), "Second & last", root=str(root))["results"][0]["name"] == "Offer.docx"


def test_an_office_file_that_unpacks_to_too_much_is_not_read(tmp_path, monkeypatch):
    monkeypatch.setattr(fo, "TEXT_MAX_UNPACKED", 100)
    root = tmp_path / "data"
    (root / "s").mkdir(parents=True)
    _docx(root / "s" / "big.docx", "needle " + "x" * 500)
    assert fo.search_text(str(root / "s"), "needle", root=str(root))["results"] == []


def test_a_search_stops_at_its_time_and_says_so(tmp_path):
    root = tmp_path / "data"
    (root / "s").mkdir(parents=True)
    (root / "s" / "a.txt").write_text("needle")
    assert fo.search_text(str(root / "s"), "needle", root=str(root), seconds=0)["complete"] is False


def _pdf(text):
    stream = f"BT /F1 24 Tf 72 720 Td ({text}) Tj ET".encode()
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
            b"/Resources << /Font << /F1 5 0 R >> >> >>",
            b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offsets = b"%PDF-1.4\n", []
    for i, obj in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + obj + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1) + b"".join(b"%010d 00000 n \n" % o for o in offsets)
    return out + b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)


@pytest.mark.skipif(not __import__("shutil").which("pdftotext"), reason="pdftotext (poppler-utils) is not installed")
def test_words_are_found_inside_a_pdf(tmp_path):
    root = tmp_path / "data"
    (root / "s").mkdir(parents=True)
    (root / "s" / "invoice.pdf").write_bytes(_pdf("Invoice for the heating repair"))
    got = fo.search_text(str(root / "s"), "heating", root=str(root))
    assert [r["name"] for r in got["results"]] == ["invoice.pdf"]


def test_the_words_of_a_file_added_to_a_chat_are_read_from_stdin(tmp_path):
    got = fo.text_of("notes.md", io.BytesIO(b"# Boiler\n\nService on   Monday"))
    assert got == {"text": "# Boiler Service on Monday", "cut": False}
    buf = io.BytesIO()
    _docx(buf, "Offer 1200 francs")
    buf.seek(0)
    assert "Offer 1200 francs" in fo.text_of("Offer.DOCX", buf)["text"]
    with pytest.raises(fo.FileOpError, match="Only text"):
        fo.text_of("photo.jpg", io.BytesIO(b"x"))
    with pytest.raises(fo.FileOpError, match="No text"):
        fo.text_of("empty.txt", io.BytesIO(b"   "))


def test_a_file_too_big_for_a_chat_is_refused(monkeypatch):
    monkeypatch.setattr(fo, "TEXT_MAX_FILE", 10)
    with pytest.raises(fo.FileOpError, match="too big"):
        fo.text_of("a.txt", io.BytesIO(b"x" * 100))


def test_a_link_on_the_way_is_not_followed(tmp_path):
    (tmp_path / 'private' / 'sub').mkdir(parents=True)
    (tmp_path / 'shared').mkdir()
    (tmp_path / 'shared' / 'peek').symlink_to(tmp_path / 'private')
    with pytest.raises(fo.FileOpError):
        fo.list_dir(str(tmp_path / 'shared' / 'peek' / 'sub'), root=str(tmp_path))

