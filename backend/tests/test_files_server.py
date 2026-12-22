"""AlvaOS Files as its own app (backend/files_server.py)."""

import gzip
import io
import json
import re
import time

import pytest

import files_manager
import files_server as fs
from password_utils import hash_password

SHARES = {
    "1": {"name": "Family", "path": "/mnt/alvaos/main/Family", "protocol": "smb",
          "smb_permissions": {"anna": "write", "ben": "read"}},
    "2": {"name": "Anna", "path": "/mnt/alvaos/main/Anna", "protocol": "smb", "smb_permissions": {"anna": "write"}},
    "3": {"name": "Backups", "path": "/mnt/alvaos/main/Backups", "protocol": "nfs"},
}
H = {"X-AlvaOS-Files": "1"}
real_make_ahead = fs._make_ahead


@pytest.fixture
def client(tmp_path, monkeypatch):
    users = {"anna": {"files_auth": hash_password("anna-pass")}, "ben": {"files_auth": hash_password("ben-pass")},
             "old": {"created_at": "2025"}}
    for name, data in (("users.json", users), ("shares.json", SHARES),
                       ("auth.json", hash_password("admin-pass"))):
        (tmp_path / name).write_text(json.dumps(data))
    monkeypatch.setattr(fs, "USERS_FILE", str(tmp_path / "users.json"))
    monkeypatch.setattr(fs, "SHARES_FILE", str(tmp_path / "shares.json"))
    monkeypatch.setattr(fs, "AUTH_FILE", str(tmp_path / "auth.json"))
    monkeypatch.setattr(fs, "SESSIONS_FILE", str(tmp_path / "sessions.json"))
    monkeypatch.setattr(fs, "STATE_DIR", str(tmp_path))
    monkeypatch.setattr(fs, "LINKS_FILE", str(tmp_path / "links.json"))
    monkeypatch.setattr(fs, "SECRET_FILE", str(tmp_path / "secret"))
    fs._attempts.clear()
    # Photo dates: kept in the test's folder, looked up at once, nothing read unless a test says so.
    import photo_dates
    monkeypatch.setattr(fs, "_photo_dates", photo_dates.DateCache(lambda: str(tmp_path)))
    monkeypatch.setattr(fs, "_in_background", lambda work: work())
    monkeypatch.setattr(fs, "THUMB_DIR", str(tmp_path / "thumbs"))
    monkeypatch.setattr(fs, "_make_ahead", lambda folder, items, user: None)
    monkeypatch.setattr(files_manager, "open_stream", lambda path, part=None, user=None: (None, "not in tests"))
    calls = []
    monkeypatch.setattr(files_manager, "run_helper",
                        lambda args, timeout=600, user=None: (calls.append((args, user)) or {}, ""))
    monkeypatch.setattr(files_manager, "list_entries",
                        lambda path, user=None: (calls.append((["files-list", path], user)) or [], ""))
    c = fs.app.test_client()
    c.calls = calls
    return c


def sign_in(c, user, password):
    return c.post("/api/login", json={"username": user, "password": password})


def test_people_sign_in_with_their_share_password(client):
    assert sign_in(client, "anna", "wrong").status_code == 401
    assert sign_in(client, "nobody", "x").status_code == 401
    old = sign_in(client, "old", "whatever")
    assert old.status_code == 401 and "set your password once more" in old.get_json()["error"]
    ok = sign_in(client, "Anna", "anna-pass")
    assert ok.status_code == 200
    assert "HttpOnly" in ok.headers["Set-Cookie"] and "SameSite=Strict" in ok.headers["Set-Cookie"]


def test_each_person_sees_their_shares_with_their_rights(client):
    sign_in(client, "ben", "ben-pass")
    assert client.get("/api/me").get_json()["shares"] == [{"name": "Family", "access": "read"}]
    assert client.get("/api/list?share=Anna").status_code == 404
    client.get("/api/list?share=Family&path=Holidays")
    assert client.calls[-1] == (["files-list", "/mnt/alvaos/main/Family/Holidays"], "ben")
    refused = client.post("/api/mkdir", json={"share": "Family", "path": "", "name": "x"}, headers=H)
    assert refused.status_code == 403


def test_the_admin_sees_everything_and_acts_as_root(client):
    sign_in(client, "admin", "admin-pass")
    assert [s["name"] for s in client.get("/api/me").get_json()["shares"]] == ["Anna", "Backups", "Family"]
    client.post("/api/mkdir", json={"share": "Anna", "path": "", "name": "New"}, headers=H)
    assert client.calls[-1] == (["files-mkdir", "/mnt/alvaos/main/Anna", "New"], None)


def test_changes_need_the_page_header_and_a_session(client):
    assert client.get("/api/me").status_code == 401
    sign_in(client, "anna", "anna-pass")
    assert client.post("/api/mkdir", json={"share": "Anna", "path": "", "name": "x"}).status_code == 403
    assert client.post("/api/mkdir", json={"share": "Anna", "path": "", "name": "x"}, headers=H).status_code == 200
    assert client.calls[-1] == (["files-mkdir", "/mnt/alvaos/main/Anna", "x"], "anna")
    assert client.post("/api/mkdir", json={"share": "Anna", "path": "../Family", "name": "x"},
                       headers=H).status_code == 404
    client.post("/api/logout", headers=H)
    assert client.get("/api/me").status_code == 401


def test_only_the_admin_empties_a_trash(client):
    sign_in(client, "anna", "anna-pass")
    assert client.post("/api/trash/empty", json={"share": "Anna"}, headers=H).status_code == 403
    client.post("/api/delete", json={"share": "Anna", "path": "", "names": ["a.txt"]}, headers=H)
    assert client.calls[-1] == (["files-trash", "/mnt/alvaos/main/Anna", "/mnt/alvaos/main/Anna", "a.txt"], "anna")


def test_download_links_read_as_the_person(client, monkeypatch):
    opened = []
    monkeypatch.setattr(files_manager, "file_size", lambda path, user=None: 4)
    monkeypatch.setattr(files_manager, "open_stream",
                        lambda path, part=None, user=None: (opened.append((path, user)) or iter([b"data"]), ""))
    sign_in(client, "ben", "ben-pass")
    url = client.post("/api/link", json={"share": "Family", "path": "a.jpg", "inline": True}, headers=H).get_json()["url"]
    got = client.get(url)
    assert got.status_code == 200 and got.data == b"data" and opened == [("/mnt/alvaos/main/Family/a.jpg", "ben")]
    assert got.headers["Content-Type"] == "image/jpeg"


def test_admin_two_step_code_is_asked_for(client, tmp_path):
    pyotp = pytest.importorskip("pyotp")
    secret = pyotp.random_base32()
    (tmp_path / "auth.json").write_text(json.dumps({**hash_password("admin-pass"), "totp_secret": secret}))
    first = sign_in(client, "admin", "admin-pass")
    assert first.status_code == 401 and first.get_json()["needs_code"] is True
    assert client.post("/api/login", json={"username": "admin", "password": "admin-pass",
                                           "code": "000000"}).status_code == 401
    ok = client.post("/api/login", json={"username": "admin", "password": "admin-pass",
                                         "code": pyotp.TOTP(secret).now()})
    assert ok.status_code == 200


def test_too_many_attempts_are_slowed_down(client):
    for _ in range(fs.LOGIN_MAX_ATTEMPTS):
        sign_in(client, "anna", "wrong")
    assert sign_in(client, "anna", "anna-pass").status_code == 429


def test_thumbnails_are_made_here_and_cached(client, monkeypatch, tmp_path):
    from io import BytesIO
    from PIL import Image
    buf = BytesIO()
    Image.new("RGB", (1200, 800), (200, 100, 50)).save(buf, "JPEG")
    reads = []
    monkeypatch.setattr(fs, "THUMB_DIR", str(tmp_path / "thumbs"))
    monkeypatch.setattr(files_manager, "file_size", lambda path, user=None: len(buf.getvalue()))
    monkeypatch.setattr(files_manager, "open_stream",
                        lambda path, part=None, user=None: (reads.append(user) or iter([buf.getvalue()]), ""))
    sign_in(client, "ben", "ben-pass")
    first = client.get("/api/thumb?share=Family&path=a.jpg&v=1")
    assert first.status_code == 200 and first.mimetype == "image/jpeg"
    assert max(Image.open(BytesIO(first.data)).size) == fs.THUMB_SIZE
    assert client.get("/api/thumb?share=Family&path=a.jpg&v=1").data == first.data
    assert reads == ["ben"]                       # second time from the cache
    assert client.get("/api/thumb?share=Family&path=notes.txt").status_code == 404
    assert client.get("/api/thumb?share=Anna&path=a.jpg").status_code == 404     # not Ben's share
    monkeypatch.setattr(files_manager, "open_stream", lambda path, part=None, user=None: (iter([b"not an image"]), ""))
    assert client.get("/api/thumb?share=Family&path=b.jpg").status_code == 404


def test_moving_stays_in_the_same_share(client):
    sign_in(client, "anna", "anna-pass")
    client.post("/api/move", json={"share": "Family", "path": "", "names": ["a.jpg"], "to": "Holidays"}, headers=H)
    assert client.calls[-1] == (["files-move", "/mnt/alvaos/main/Family", "a.jpg", "/mnt/alvaos/main/Family/Holidays"], "anna")
    assert client.post("/api/move", json={"share": "Family", "path": "", "names": ["a.jpg"], "to": "../Anna"},
                       headers=H).status_code == 404



def test_share_links_open_as_their_maker_and_can_be_removed(client, monkeypatch, tmp_path):
    opened = []
    monkeypatch.setattr(files_manager, "file_size", lambda path, user=None: 4)
    monkeypatch.setattr(files_manager, "open_stream",
                        lambda path, part=None, user=None: (opened.append((path, user)) or iter([b"data"]), ""))
    sign_in(client, "anna", "anna-pass")
    assert client.post("/api/links", json={"share": "Family", "path": ""}, headers=H).status_code == 400
    made = client.post("/api/links", json={"share": "Family", "path": "Holidays", "kind": "folder", "days": 7},
                       headers=H).get_json()
    token = made["url"].split("/")[-1]
    assert made["kind"] == "folder" and made["expires_at"]
    assert [x["id"] for x in client.get("/api/links").get_json()["links"]] == [made["id"]]

    visitor = fs.app.test_client()           # no account at all
    assert visitor.get(f"/api/public/{token}").get_json()["name"] == "Holidays"
    visitor.get(f"/api/public/{token}/list?path=2025")
    assert client.calls[-1] == (["files-list", "/mnt/alvaos/main/Family/Holidays/2025"], "anna")
    assert visitor.get(f"/api/public/{token}/list?path=../../Anna").status_code == 404
    got = visitor.get(f"/api/public/{token}/file?path=2025/a.jpg")
    assert got.data == b"data" and opened[-1] == ("/mnt/alvaos/main/Family/Holidays/2025/a.jpg", "anna")
    assert visitor.post(f"/api/links/{made['id']}/delete", headers=H).status_code == 401

    sign_in(client, "ben", "ben-pass")       # someone else cannot remove Anna's link
    assert client.post(f"/api/links/{made['id']}/delete", headers=H).status_code == 403
    sign_in(client, "anna", "anna-pass")
    assert client.post(f"/api/links/{made['id']}/delete", headers=H).status_code == 200
    assert visitor.get(f"/api/public/{token}").status_code == 404


def test_link_passwords_expiry_and_lost_access(client, monkeypatch, tmp_path):
    monkeypatch.setattr(files_manager, "file_size", lambda path, user=None: 4)
    monkeypatch.setattr(files_manager, "open_stream", lambda path, part=None, user=None: (iter([b"data"]), ""))
    sign_in(client, "anna", "anna-pass")
    made = client.post("/api/links", json={"share": "Anna", "path": "secret.pdf", "kind": "file", "days": 0,
                                           "password": "open-sesame"}, headers=H).get_json()
    token = made["url"].split("/")[-1]
    assert made["expires_at"] is None and made["has_password"] is True
    visitor = fs.app.test_client()
    locked = visitor.get(f"/api/public/{token}")
    assert locked.status_code == 401 and locked.get_json()["needs_password"] is True
    assert visitor.post(f"/api/public/{token}/unlock", json={"password": "wrong"}).status_code == 401
    assert visitor.post(f"/api/public/{token}/unlock", json={"password": "open-sesame"}).status_code == 200
    assert visitor.get(f"/api/public/{token}/file").data == b"data"
    assert visitor.get(f"/api/public/{token}/file?path=other.pdf").status_code == 404   # a file link is one file

    # Anna loses access to her share: the link stops working.
    shares = json.loads((tmp_path / "shares.json").read_text())
    shares["2"]["smb_permissions"] = {}
    (tmp_path / "shares.json").write_text(json.dumps(shares))
    assert visitor.get(f"/api/public/{token}").status_code == 404

    # An expired link is gone.
    links = json.loads((tmp_path / "links.json").read_text())
    for v in links.values():
        v["expires_at"] = "2000-01-01T00:00:00+00:00"
    (tmp_path / "links.json").write_text(json.dumps(links))
    assert visitor.get(f"/api/public/{token}").status_code == 404
    assert client.post("/api/links", json={"share": "Family", "path": "x", "days": 5}, headers=H).status_code == 400



def test_folders_download_as_zip_as_the_person(client, monkeypatch):
    zipped = []
    monkeypatch.setattr(files_manager, "open_zip", lambda path, user=None: (zipped.append((path, user)) or iter([b"PK"]), ""))
    sign_in(client, "ben", "ben-pass")
    got = client.get("/api/zip?share=Family&path=Holidays")
    assert got.status_code == 200 and got.mimetype == "application/zip"
    assert "Holidays.zip" in got.headers["Content-Disposition"]
    assert zipped == [("/mnt/alvaos/main/Family/Holidays", "ben")]
    assert client.get("/api/zip?share=Anna").status_code == 404



def test_uploads_go_in_pieces_as_the_person(client, monkeypatch):
    piped = []
    monkeypatch.setattr(files_manager, "pipe_helper",
                        lambda args, stream, chunk=1048576, user=None: (piped.append((args, stream.read(), user)) or {"size": 3}, ""))
    sign_in(client, "anna", "anna-pass")
    q = "share=Family&path=Holidays&name=film.mkv"
    client.get(f"/api/upload/status?{q}")
    assert client.calls[-1] == (["files-part-size", "/mnt/alvaos/main/Family/Holidays", "film.mkv"], "anna")
    assert client.post(f"/api/upload/piece?{q}&offset=0", data=b"abc", headers=H).get_json()["size"] == 3
    assert piped == [(["files-part-write", "/mnt/alvaos/main/Family/Holidays", "film.mkv", "0"], b"abc", "anna")]
    assert client.post(f"/api/upload/piece?{q}&offset=-1", data=b"x", headers=H).status_code == 400
    client.post("/api/upload/finish", json={"share": "Family", "path": "Holidays", "name": "film.mkv", "size": 3}, headers=H)
    assert client.calls[-1] == (["files-part-finish", "/mnt/alvaos/main/Family/Holidays", "film.mkv", "3"], "anna")
    sign_in(client, "ben", "ben-pass")      # read-only in Family
    assert client.post(f"/api/upload/piece?{q}&offset=0", data=b"x", headers=H).status_code == 403


def test_copy_runs_as_the_person_in_one_share(client):
    sign_in(client, "anna", "anna-pass")
    client.post("/api/copy", json={"share": "Family", "path": "", "names": ["a.jpg"], "to": ""}, headers=H)
    assert client.calls[-1] == (["files-copy", "/mnt/alvaos/main/Family", "a.jpg", "/mnt/alvaos/main/Family"], "anna")


def test_search_runs_as_the_person_and_gives_share_paths(client, monkeypatch):
    seen = []
    monkeypatch.setattr(files_manager, "run_helper", lambda args, timeout=600, user=None: (
        seen.append((args, user)) or {"results": [{"name": "a.jpg", "folder": "2024", "type": "file"}],
                                      "complete": True}, ""))
    sign_in(client, "ben", "ben-pass")
    assert client.get("/api/search?share=Family&q=").status_code == 400
    assert client.get("/api/search?share=Anna&q=a").status_code == 404
    data = client.get("/api/search?share=Family&path=Photos&q=a").get_json()
    assert seen == [(["files-search", "/mnt/alvaos/main/Family/Photos", "a"], "ben")]
    assert data["results"][0]["folder"] == "Photos/2024" and data["complete"] is True


def test_previous_versions_come_from_restore_points(client, monkeypatch, tmp_path):
    points = [
        {"source_path": "/mnt/alvaos/main/Family", "snapshot_path": "/mnt/alvaos/main/.alvaos-snapshots/F/a",
         "created_at": "2026-10-01T03:00:00+00:00", "snapshot_class": "data"},
        {"source_path": "/mnt/alvaos/main/Family", "snapshot_path": "/mnt/alvaos/main/.alvaos-snapshots/F/b",
         "created_at": "2026-10-02T03:00:00+00:00", "snapshot_class": "data"},
        {"source_path": "/mnt/alvaos/main", "snapshot_path": "/mnt/alvaos/main/.alvaos-snapshots/__root__/c",
         "created_at": "2026-09-01T03:00:00+00:00"},
        {"source_path": "/", "snapshot_path": "/.snapshots/sys", "snapshot_class": "system"},
        {"source_path": "/mnt/alvaos/main/Anna", "snapshot_path": "/mnt/alvaos/main/.alvaos-snapshots/A/a"},
    ]
    (tmp_path / "snaps.json").write_text(json.dumps(points))
    monkeypatch.setattr(fs, "SNAPSHOTS_FILE", str(tmp_path / "snaps.json"))
    seen = []
    now = {"size_bytes": 5, "modified_at": "2026-10-02T10:00:00+02:00"}
    old = {"size_bytes": 3, "modified_at": "2026-09-30T10:00:00+02:00"}

    def helper(args, timeout=600, user=None):
        seen.append((args, user))
        if args[0] == "files-versions":
            return {"versions": [now, now, old, None]}, ""   # current, b (same), a (older), c (gone)
        return {"name": args[-1]}, ""

    monkeypatch.setattr(files_manager, "run_helper", helper)
    sign_in(client, "ben", "ben-pass")
    data = client.get("/api/versions?share=Family&path=Docs/plan.txt").get_json()
    assert seen[0] == (["files-versions", "plan.txt", "/mnt/alvaos/main/Family/Docs",
                        "/mnt/alvaos/main/.alvaos-snapshots/F/b/Docs", "/mnt/alvaos/main/.alvaos-snapshots/F/a/Docs",
                        "/mnt/alvaos/main/.alvaos-snapshots/__root__/c/Family/Docs"], "ben")
    assert [v["created_at"][:10] for v in data["versions"]] == ["2026-10-01"]
    assert "folder" not in data["versions"][0]
    vid = data["versions"][0]["id"]
    url = client.post("/api/versions/link", json={"share": "Family", "path": "Docs/plan.txt", "id": vid},
                      headers=H).get_json()["url"]
    assert fs._links[url.rsplit("/", 1)[1]]["path"] == "/mnt/alvaos/main/.alvaos-snapshots/F/a/Docs/plan.txt"
    refused = client.post("/api/versions/restore", json={"share": "Family", "path": "Docs/plan.txt", "id": vid},
                          headers=H)
    assert refused.status_code == 403                                   # ben can only read Family
    client.post("/api/logout", headers=H)
    sign_in(client, "anna", "anna-pass")
    done = client.post("/api/versions/restore", json={"share": "Family", "path": "Docs/plan.txt", "id": vid},
                       headers=H).get_json()
    assert seen[-1][0][0] == "files-restore-version" and seen[-1][1] == "anna"
    assert done["name"].startswith("plan (restored 2026-10-01 ") and done["name"].endswith(").txt")
    assert client.post("/api/versions/restore", json={"share": "Family", "path": "Docs/plan.txt", "id": "nope"},
                       headers=H).status_code == 404


def test_upload_links_take_files_and_show_nothing(client, monkeypatch):
    calls = []
    existing = [{"name": "photo.jpg", "type": "file"}, {"name": "photo (2).jpg", "type": "file"}]
    monkeypatch.setattr(files_manager, "list_entries", lambda path, user=None: (existing, ""))

    def helper(args, timeout=600, user=None):
        calls.append((args, user))
        return ({"size": 0} if args[0] == "files-part-size" else {}), ""

    monkeypatch.setattr(files_manager, "run_helper", helper)
    monkeypatch.setattr(files_manager, "pipe_helper",
                        lambda args, stream, chunk=None, user=None: (calls.append((args, user)) or {"size": 3}, ""))
    sign_in(client, "ben", "ben-pass")                  # ben can only read Family
    refused = client.post("/api/links", json={"share": "Family", "path": "Inbox", "kind": "folder", "mode": "upload"},
                          headers=H)
    assert refused.status_code == 403
    sign_in(client, "anna", "anna-pass")
    assert client.post("/api/links", json={"share": "Family", "path": "a.txt", "kind": "file", "mode": "upload"},
                       headers=H).status_code == 400
    made = client.post("/api/links", json={"share": "Family", "path": "Inbox", "kind": "folder", "mode": "upload"},
                       headers=H).get_json()
    token = made["url"].split("/")[-1]
    assert made["mode"] == "upload"

    visitor = fs.app.test_client()
    assert visitor.get(f"/api/public/{token}").get_json()["mode"] == "upload"
    for what in ("list", "file?path=photo.jpg", "zip", "thumb?path=photo.jpg"):
        assert visitor.get(f"/api/public/{token}/{what}").status_code == 403, what
    assert visitor.post(f"/api/public/{token}/upload/start", json={"name": "x.jpg"}).status_code == 403  # header
    for bad in ("", "../x", ".hidden", "a/b", "x" * 241):
        assert visitor.post(f"/api/public/{token}/upload/start", json={"name": bad}, headers=H).status_code == 400
        assert visitor.post(f"/api/public/{token}/upload/finish", json={"name": bad, "size": 1}, headers=H).status_code == 400
    started = visitor.post(f"/api/public/{token}/upload/start", json={"name": "photo.jpg"}, headers=H).get_json()
    assert started == {"name": "photo (3).jpg", "size": 0}          # never over an existing file
    visitor.post(f"/api/public/{token}/upload/piece?name=photo (3).jpg&offset=0", data=b"abc", headers=H)
    visitor.post(f"/api/public/{token}/upload/finish", json={"name": "photo (3).jpg", "size": 3}, headers=H)
    inbox = "/mnt/alvaos/main/Family/Inbox"
    assert (["files-part-write", inbox, "photo (3).jpg", "0"], "anna") in calls
    assert calls[-1] == (["files-part-finish", inbox, "photo (3).jpg", "3"], "anna")

    # The owner is told about it, once, until she looks at the list.
    assert client.get("/api/me").get_json()["new_uploads"] == 1
    listed = client.get("/api/links").get_json()["links"]
    assert [x["new_files"] for x in listed if x["mode"] == "upload"] == [1] and listed[0]["last_upload"]
    assert client.post("/api/links/seen", headers=H).get_json()["success"]
    assert client.get("/api/me").get_json()["new_uploads"] == 0

    view = client.post("/api/links", json={"share": "Family", "path": "Inbox", "kind": "folder"}, headers=H).get_json()
    vtoken = view["url"].split("/")[-1]
    assert visitor.post(f"/api/public/{vtoken}/upload/start", json={"name": "x.jpg"}, headers=H).status_code == 403


def test_search_everywhere_goes_through_each_share_as_the_person(client, monkeypatch):
    seen = []
    monkeypatch.setattr(files_manager, "run_helper", lambda args, timeout=600, user=None: (
        seen.append((args, user)) or {"results": [{"name": "x.jpg", "folder": "", "type": "file"}],
                                      "complete": True}, ""))
    sign_in(client, "anna", "anna-pass")
    data = client.get("/api/search?everywhere=1&q=x").get_json()
    assert [a[1] for a, _ in seen] == ["/mnt/alvaos/main/Anna", "/mnt/alvaos/main/Family"]
    assert all(user == "anna" for _, user in seen)
    assert [(r["share"], r["name"]) for r in data["results"]] == [("Anna", "x.jpg"), ("Family", "x.jpg")]


def test_https_only_sends_files_to_https_but_keeps_the_certificate(client, monkeypatch, tmp_path):
    import tls_manager
    monkeypatch.setattr(tls_manager, "SETTINGS_FILE", str(tmp_path / "https.json"))
    tls_manager.set_https_only(True)
    lan = {"REMOTE_ADDR": "192.168.1.5"}
    res = client.get("/api/me", environ_base=lan, base_url="http://nas:8090")
    assert res.status_code == 308 and res.headers["Location"] == "https://nas:9443/api/me"
    assert client.get("/alvaos-ca.crt", environ_base=lan).status_code != 308
    assert client.get("/api/me", environ_base=lan, base_url="https://nas:9443").status_code == 401


def test_photos_view_reads_one_share_as_the_person(client, monkeypatch):
    seen = []
    monkeypatch.setattr(files_manager, "run_helper", lambda args, timeout=600, user=None: (
        seen.append((args, user)) or {"results": [{"name": "a.jpg", "folder": "2024", "type": "file"}],
                                      "complete": True}, ""))
    sign_in(client, "ben", "ben-pass")
    data = client.get("/api/media?share=Family").get_json()
    assert seen == [(["files-media", "/mnt/alvaos/main/Family"], "ben")]
    assert data["results"][0]["folder"] == "2024" and data["results"][0]["share"] == "Family"
    assert client.get("/api/media?share=Anna").status_code == 404


def test_photos_learn_the_date_a_photo_was_taken(client, monkeypatch, tmp_path):
    import photo_dates
    from test_photo_dates import jpeg
    monkeypatch.setattr(files_manager, "run_helper", lambda args, timeout=600, user=None: (
        {"results": [{"name": "a.jpg", "folder": "2024", "type": "file", "size_bytes": 9,
                      "modified_at": "2026-10-01T10:00:00+02:00"}], "complete": True}, ""))
    reads = []
    monkeypatch.setattr(files_manager, "open_stream", lambda path, part=None, user=None: (
        reads.append((path, part, user)) or iter([jpeg("2018:05:01 09:30:00")]), ""))
    sign_in(client, "ben", "ben-pass")
    first = client.get("/api/media?share=Family").get_json()
    assert "taken_at" not in first["results"][0] and first["dates_pending"] == 1
    assert reads == [("/mnt/alvaos/main/Family/2024/a.jpg", (0, photo_dates.HEAD_BYTES), "ben")]
    second = client.get("/api/media?share=Family").get_json()
    assert second["results"][0]["taken_at"] == "2018-05-01T09:30:00" and second["dates_pending"] == 0
    assert len(reads) == 1


def test_upload_finish_passes_the_files_own_date(client):
    sign_in(client, "anna", "anna-pass")
    client.post("/api/upload/finish", json={"share": "Anna", "path": "", "name": "a.jpg", "size": 3,
                                            "modified": 1600000000123}, headers=H)
    assert client.calls[-1] == (["files-part-finish-dated", "/mnt/alvaos/main/Anna", "a.jpg", "3", "1600000000"],
                                "anna")
    client.post("/api/upload/finish", json={"share": "Anna", "path": "", "name": "b.jpg", "size": 3}, headers=H)
    assert client.calls[-1][0][0] == "files-part-finish"


def test_an_upload_link_can_have_a_size_limit(client, monkeypatch):
    monkeypatch.setattr(files_manager, "list_entries", lambda path, user=None: ([], ""))
    monkeypatch.setattr(files_manager, "run_helper", lambda args, timeout=600, user=None: ({"size": 0}, ""))
    monkeypatch.setattr(files_manager, "pipe_helper", lambda args, stream, chunk=None, user=None: (
        {"size": int(args[3]) + len(stream.read())}, ""))
    sign_in(client, "anna", "anna-pass")
    assert client.post("/api/links", json={"share": "Family", "path": "Inbox", "kind": "folder", "mode": "upload",
                                           "max_gb": 3}, headers=H).status_code == 400
    made = client.post("/api/links", json={"share": "Family", "path": "Inbox", "kind": "folder", "mode": "upload",
                                           "max_gb": 1}, headers=H).get_json()
    token = made["url"].split("/")[-1]
    visitor = fs.app.test_client()
    assert visitor.get(f"/api/public/{token}").get_json()["room_bytes"] == 1024 ** 3
    links = fs._load_links()
    links[token]["received"] = 1024 ** 3 - 10           # almost full
    fs._save_links(links)
    ok = visitor.post(f"/api/public/{token}/upload/piece?name=a.bin&offset=0", data=b"x" * 10, headers=H)
    assert ok.status_code == 200
    full = visitor.post(f"/api/public/{token}/upload/piece?name=b.bin&offset=0", data=b"y", headers=H)
    assert full.status_code == 413
    assert visitor.post(f"/api/public/{token}/upload/start", json={"name": "c.bin"}, headers=H).status_code == 413
    assert visitor.get(f"/api/public/{token}").get_json()["room_bytes"] == 0


def test_a_new_password_or_removal_ends_files_sessions(client, tmp_path):
    sign_in(client, "anna", "anna-pass")
    assert client.get("/api/me").status_code == 200
    users = json.loads((tmp_path / "users.json").read_text())
    users["anna"]["files_auth"] = hash_password("changed-pass")
    (tmp_path / "users.json").write_text(json.dumps(users))
    assert client.get("/api/me").status_code == 401
    sign_in(client, "anna", "changed-pass")
    assert client.get("/api/me").status_code == 200
    del users["anna"]
    (tmp_path / "users.json").write_text(json.dumps(users))
    assert client.get("/api/me").status_code == 401


def test_the_hub_shows_each_person_their_apps_and_closes_files_when_it_is_off(client):
    import hub_apps
    sign_in(client, "ben", "ben-pass")
    me = client.get("/api/me").get_json()
    assert me["hub"]["name"] == "AlvaOS Hub" and [a["id"] for a in me["hub"]["apps"]] == ["files", "photos", "calendar", "contacts", "media"]
    hub_apps.save({"apps": {"files": {"people": ["anna"]}, "calendar": {"enabled": False},
                           "contacts": {"enabled": False}}}, ["anna", "ben"])
    me = client.get("/api/me").get_json()
    assert me["hub"]["apps"] == [] and me["shares"] == []                 # signed in, but nothing for ben
    refused = client.get("/api/list?share=Family")
    assert refused.status_code == 403 and refused.get_json()["app_off"]
    assert client.post("/api/mkdir", json={"share": "Family", "path": "", "name": "x"}, headers=H).status_code == 403
    sign_in(client, "anna", "anna-pass")
    assert client.get("/api/list?share=Family").status_code == 200


def test_share_links_stop_while_files_is_off(client):
    import hub_apps
    hub_apps.save({"apps": {"files": {"enabled": False}}}, ["anna", "ben"])
    assert client.get("/api/public/whatever").status_code == 404
    assert client.get("/s/whatever").status_code == 404


def test_photos_shows_own_photos_and_the_libraries_the_person_may_read(client):
    import hub_apps
    shares = json.loads(open(fs.SHARES_FILE).read())
    shares["4"] = {"name": "anna-home", "path": "/mnt/alvaos/main/anna-home", "protocol": "smb",
                   "smb_permissions": {"anna": "write"}, "personal_for": "anna"}
    open(fs.SHARES_FILE, "w").write(json.dumps(shares))
    hub_apps.save({"apps": {"photos": {"libraries": ["Family", "Anna"]}}}, ["anna", "ben"],
                  shares=["Family", "Anna", "anna-home"])
    sign_in(client, "anna", "anna-pass")
    sources = client.get("/api/photos/sources").get_json()["sources"]
    assert sources == [{"share": "anna-home", "path": "Photos", "own": True, "writable": True},
                       {"share": "Anna", "path": "", "own": False}, {"share": "Family", "path": "", "own": False}]
    assert (["files-mkdir", "/mnt/alvaos/main/anna-home", "Photos"], "anna") in client.calls
    sign_in(client, "ben", "ben-pass")                       # no personal folder; may read only Family
    assert client.get("/api/photos/sources").get_json()["sources"] == [{"share": "Family", "path": "", "own": False}]
    hub_apps.save({"apps": {"photos": {"enabled": False}}}, ["anna", "ben"])
    assert client.get("/api/photos/sources").status_code == 403
    assert client.get("/api/media?share=Family").status_code == 403


def test_thumbnails_go_to_the_hub_cache_pool_when_there_is_one(client, monkeypatch, tmp_path):
    import hub_apps
    cache = tmp_path / "pool" / ".alvaos-hub"
    (cache / "thumbs").mkdir(parents=True)
    monkeypatch.setattr(hub_apps, "cache_dir", lambda pools, settings=None: str(cache))
    assert fs._thumb_dir() == str(cache / "thumbs")
    monkeypatch.setattr(hub_apps, "cache_dir", lambda pools, settings=None: None)
    assert fs._thumb_dir() == fs.THUMB_DIR


def test_a_changed_text_file_replaces_the_old_one_which_goes_to_the_trash(client):
    sign_in(client, "anna", "anna-pass")
    saved = client.post("/api/upload/finish", json={"share": "Anna", "path": "Notes", "name": "list.txt", "size": 12,
                                                    "replace": True}, headers=H)
    assert saved.status_code == 201
    assert client.calls[-2:] == [
        (["files-trash", "/mnt/alvaos/main/Anna", "/mnt/alvaos/main/Anna/Notes", "list.txt"], "anna"),
        (["files-part-finish", "/mnt/alvaos/main/Anna/Notes", "list.txt", "12"], "anna")]
    sign_in(client, "ben", "ben-pass")
    refused = client.post("/api/upload/finish", json={"share": "Family", "path": "", "name": "a.txt", "size": 1,
                                                      "replace": True}, headers=H)
    assert refused.status_code == 403        # ben may only read Family


def test_a_phone_stays_signed_in_when_the_2fa_secret_changes_or_the_file_is_busy(client, tmp_path):
    sign_in(client, "admin", "admin-pass")
    auth = tmp_path / "auth.json"
    # A 2FA secret (or any other field) in the same file is not a new password.
    auth.write_text(json.dumps({**json.loads(auth.read_text()), "totp_secret": "ABC", "setup_complete": True}))
    assert client.get("/api/me").status_code == 200
    # A write in progress (half a file) must not sign anyone out.
    good = auth.read_text()
    auth.write_text(good[:20])
    assert client.get("/api/me").status_code == 200
    auth.write_text(good)
    assert client.get("/api/me").status_code == 200
    # A real password change still ends the session.
    auth.write_text(json.dumps(hash_password("new-pass")))
    assert client.get("/api/me").status_code == 401


def test_the_sync_folder_reads_a_whole_tree_as_the_person(client, monkeypatch):
    seen = []
    monkeypatch.setattr(files_manager, "run_helper", lambda args, timeout=600, user=None: (
        seen.append((args, user)) or {"entries": [{"path": "2024/a.jpg", "type": "file", "size": 3, "mtime": 1790000000}],
                                      "complete": True}, ""))
    sign_in(client, "ben", "ben-pass")
    assert client.get("/api/sync/tree?share=Anna").status_code == 404
    data = client.get("/api/sync/tree?share=Family&path=Photos").get_json()
    assert seen == [(["files-tree", "/mnt/alvaos/main/Family/Photos"], "ben")]
    assert data["entries"][0]["path"] == "2024/a.jpg" and data["complete"] is True and data["access"] == "read"


def test_chosen_items_download_as_one_zip_through_a_link(client, monkeypatch):
    zipped = []
    monkeypatch.setattr(files_manager, "open_zip",
                        lambda path, user=None, names=None: (zipped.append((path, user, names)) or iter([b"PK"]), ""))
    sign_in(client, "ben", "ben-pass")
    assert client.post("/api/zip-link", json={"share": "Family", "path": "Holidays", "names": ["a.jpg", "Sub"]}).status_code == 403
    made = client.post("/api/zip-link", json={"share": "Family", "path": "Holidays", "names": ["a.jpg", "Sub"]}, headers=H)
    assert made.status_code == 200
    got = client.get(made.get_json()["url"])
    assert got.status_code == 200 and got.mimetype == "application/zip" and "Holidays.zip" in got.headers["Content-Disposition"]
    assert zipped == [("/mnt/alvaos/main/Family/Holidays", "ben", ["a.jpg", "Sub"])]
    assert client.post("/api/zip-link", json={"share": "Family", "path": "", "names": []}, headers=H).status_code == 400
    assert client.post("/api/zip-link", json={"share": "Anna", "names": ["x"]}, headers=H).status_code == 404


def test_zip_files_unpack_and_sizes_run_as_the_person(client, monkeypatch):
    calls = []

    def helper(args, timeout=600, user=None):
        calls.append((args, user))
        return ({"folder": "Trip", "files": 3, "bytes": 9} if args[0] == "files-unzip" else {"size": 5, "files": 1, "folders": 0, "complete": True}), ""

    monkeypatch.setattr(files_manager, "run_helper", helper)
    sign_in(client, "anna", "anna-pass")
    assert client.post("/api/unzip", json={"share": "Anna", "path": "", "name": "Trip.zip"}).status_code == 403
    done = client.post("/api/unzip", json={"share": "Anna", "path": "Trips", "name": "Trip.zip"}, headers=H)
    assert done.status_code == 200 and done.get_json()["folder"] == "Trip"
    size = client.get("/api/size?share=Anna&path=Trips&name=Sub")
    assert size.status_code == 200 and size.get_json()["size"] == 5
    assert calls == [(["files-unzip", "/mnt/alvaos/main/Anna/Trips", "Trip.zip"], "anna"),
                     (["files-size", "/mnt/alvaos/main/Anna/Trips", "Sub"], "anna")]
    assert client.get("/api/size?share=Nobody&name=x").status_code == 404


def test_each_person_keeps_their_own_side_bar(client, monkeypatch, tmp_path):
    import hub_prefs
    monkeypatch.setattr(hub_prefs, "PREFS_FILE", str(tmp_path / "prefs.json"))
    sign_in(client, "anna", "anna-pass")
    assert client.get("/api/prefs").get_json()["bar"] is None
    assert client.post("/api/prefs", json={"bar": ["calendar", "files"]}).status_code == 403    # needs the page's header
    got = client.post("/api/prefs", json={"bar": ["calendar", "files"]}, headers=H)
    assert got.status_code == 200 and got.get_json()["bar"] == ["calendar", "files"]
    assert client.get("/api/me").get_json()["prefs"] == {"bar": ["calendar", "files"]}
    assert client.post("/api/prefs", json={"bar": ["store:ghost"]}, headers=H).status_code == 400
    assert client.post("/api/prefs", json={"bar": []}, headers=H).status_code == 400
    sign_in(client, "ben", "ben-pass")
    assert client.get("/api/prefs").get_json()["bar"] is None
    sign_in(client, "anna", "anna-pass")
    assert client.post("/api/prefs", json={"bar": None}, headers=H).get_json()["bar"] is None


# ── Office: documents in the editor ─────────────────────────────────────────────────────────

class _Raw:
    def __init__(self, data):
        self.raw = io.BytesIO(data)
        self.status_code = 200

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


@pytest.fixture
def office(client, monkeypatch, tmp_path):
    import hub_apps
    import hub_office
    state = tmp_path / "apps_state.json"
    state.write_text(json.dumps({hub_office.DS_APP_ID: {"environment_vars": {"JWT_SECRET": "ds-secret"}}}))
    monkeypatch.setattr(hub_apps, "STORE_STATE_FILE", str(state))
    hub_apps.save({"apps": {"office": {"enabled": True}}}, ["anna", "ben", "old"])
    monkeypatch.setattr(fs, "_editor_up", lambda: True)
    entry = {"name": "plan.docx", "type": "file", "size_bytes": 5, "modified_at": "2026-01-02T10:00:00+00:00"}
    monkeypatch.setattr(files_manager, "list_entries", lambda path, user=None: ([entry], ""))
    return client


def _config(c, share="Anna", path="plan.docx"):
    return c.post("/api/office/config", json={"share": share, "path": path}, headers=H)


def test_office_is_for_people_who_have_it_and_the_editor_is_found_in_me(office, monkeypatch):
    sign_in(office, "anna", "anna-pass")
    got = office.get("/api/me").get_json()
    assert got["office"]["on"] and got["office"]["ready"] and got["office"]["embed_port"] == 8082 + 20000
    assert got["office"]["formats"]["docx"] is True and got["office"]["formats"]["doc"] is False
    import hub_apps
    hub_apps.save({"apps": {"office": {"people": ["ben"]}}}, ["anna", "ben", "old"])
    assert office.get("/api/me").get_json()["office"] == {"on": False}
    assert _config(office).status_code == 403                              # not for Anna now
    hub_apps.save({"apps": {"office": {"enabled": False}}}, ["anna", "ben", "old"])
    sign_in(office, "ben", "ben-pass")
    assert office.get("/api/me").get_json()["office"] == {"on": False}


def test_the_page_may_frame_and_load_scripts_from_the_apps_proxies_only(office):
    import files_server
    files_server._embed_ports_seen.update(at=0.0)
    csp = office.get("/api/me", base_url="http://nas.local:8090").headers["Content-Security-Policy"]
    assert "script-src 'self' http://nas.local:28082" in csp
    assert "frame-src 'self' http://nas.local:28082" in csp
    assert "frame-ancestors 'none'" in csp
    # a made-up Host header cannot put anything else into the policy
    bad = office.get("/api/me", headers={"Host": "x; script-src *"}).headers["Content-Security-Policy"]
    assert "script-src 'self' " in bad and "*" not in bad


def test_the_editors_settings_hold_links_with_their_own_token_and_a_signature(office):
    import hub_office
    sign_in(office, "anna", "anna-pass")
    got = _config(office).get_json()
    config = got["config"]
    assert got["edit"] is True and got["editor_port"] == 28082
    assert hub_office.jwt_decode(config["token"], "ds-secret")["document"]["title"] == "plan.docx"     # signed for the editor
    assert config["editorConfig"]["mode"] == "edit" and config["document"]["fileType"] == "docx"
    link = config["document"]["url"]
    assert "/api/office/file?t=" in link and config["editorConfig"]["callbackUrl"].count("/api/office/callback?t=") == 1
    # The same token is no session, and it is for this file only.
    claims = hub_office.read_file_token(fs._secret().hex(), link.split("t=")[1])
    assert claims["u"] == "anna" and claims["s"] == "Anna" and claims["r"] == "plan.docx" and claims["edit"] is True
    assert office.post("/api/office/config", json={"share": "Anna", "path": "plan.docx"}).status_code == 403   # needs the header
    assert _config(office, path="photo.jpg").status_code == 400
    assert _config(office, share="Nobody").status_code == 404


def test_a_person_who_may_only_look_gets_the_editor_in_view_mode(office):
    sign_in(office, "ben", "ben-pass")               # Family is read only for ben
    got = _config(office, share="Family", path="plan.docx").get_json()
    assert got["edit"] is False and got["config"]["editorConfig"]["mode"] == "view"


def test_the_document_server_fetches_the_file_as_the_person_with_the_link_only(office, monkeypatch):
    sign_in(office, "anna", "anna-pass")
    link = _config(office).get_json()["config"]["document"]["url"]
    token = link.split("t=")[1]
    seen = []
    monkeypatch.setattr(files_manager, "file_size", lambda path, user=None: 5)
    monkeypatch.setattr(files_manager, "open_stream",
                        lambda path, part=None, user=None: (seen.append((path, user)) or iter([b"hello"]), ""))
    office.post("/api/logout", headers=H)                                    # no session: only the link
    got = office.get(f"/api/office/file?t={token}")
    assert got.status_code == 200 and got.data == b"hello" and got.headers["Content-Length"] == "5"
    assert seen == [("/mnt/alvaos/main/Anna/plan.docx", "anna")]
    assert office.get("/api/office/file?t=nonsense").status_code == 403
    assert office.get("/api/office/file").status_code == 403


def test_a_saved_version_from_the_document_server_replaces_the_file_as_the_person(office, monkeypatch):
    import hub_office
    sign_in(office, "anna", "anna-pass")
    link = _config(office).get_json()["config"]["document"]["url"]
    cb = "/api/office/callback?t=" + link.split("t=")[1]
    saved = []
    monkeypatch.setattr(files_manager, "pipe_helper",
                        lambda args, stream, chunk=0, user=None: (saved.append((args, stream.read(), user)) or {"written": 3}, ""))
    fetched = []
    import requests
    monkeypatch.setattr(requests, "get", lambda url, **kw: (fetched.append(url) or _Raw(b"new")))
    body = {"status": 2, "url": "http://some-other-host:9/cache/files/data/k/output.docx?md5=a", "key": "k"}
    signed = {"Authorization": "Bearer " + hub_office.jwt_encode({"payload": body, "exp": time.time() + 60}, "ds-secret")}
    got = office.post(cb, json=body, headers=signed)
    assert got.get_json() == {"error": 0}
    assert saved == [(["files-replace", "/mnt/alvaos/main/Anna", "plan.docx"], b"new", "anna")]
    assert fetched == ["http://127.0.0.1:8082/cache/files/data/k/output.docx?md5=a"]       # the editor itself, whatever the host says
    # Not signed by the editor: refused, nothing saved. Still being edited: nothing to do.
    assert office.post(cb, json=body).status_code == 403
    assert office.post(cb, json=body, headers={"Authorization": "Bearer " + hub_office.jwt_encode({"payload": body, "exp": time.time() + 60}, "wrong")}).status_code == 403
    editing = {"status": 1}
    assert office.post(cb, json=editing, headers={"Authorization": "Bearer " + hub_office.jwt_encode({"payload": editing, "exp": time.time() + 60}, "ds-secret")}).get_json() == {"error": 0}
    assert len(saved) == 1
    # A link for looking only never saves.
    sign_in(office, "ben", "ben-pass")
    view = _config(office, share="Family", path="plan.docx").get_json()["config"]["document"]["url"]
    saved.clear()
    assert office.post("/api/office/callback?t=" + view.split("t=")[1], json=body, headers=signed).get_json() == {"error": 1}
    assert not saved
    # Access taken away after the link was made: the old link no longer saves.
    sign_in(office, "anna", "anna-pass")
    own = _config(office).get_json()["config"]["document"]["url"]
    real = fs.shares_for
    monkeypatch.setattr(fs, "shares_for",
                        lambda session: {k: {**v, "access": "read"} for k, v in real(session).items()})
    assert office.post("/api/office/callback?t=" + own.split("t=")[1], json=body, headers=signed).get_json() == {"error": 1}
    assert not saved


def test_new_documents_are_made_next_to_nothing_that_is_there(office, monkeypatch):
    made = []
    monkeypatch.setattr(files_manager, "upload", lambda path, name, stream, chunk=0, user=None: (made.append((path, name, user, stream.read()[:2])) or {"written": 1}, ""))
    sign_in(office, "anna", "anna-pass")
    got = office.post("/api/office/new", json={"share": "Anna", "path": "", "kind": "docx"}, headers=H).get_json()
    assert got["name"] == "Untitled document.docx" and made[0][:3] == ("/mnt/alvaos/main/Anna", "Untitled document.docx", "anna")
    assert made[0][3] == b"PK"                                                # a real package
    assert office.post("/api/office/new", json={"share": "Anna", "path": "", "kind": "exe"}, headers=H).status_code == 400
    sign_in(office, "ben", "ben-pass")
    assert office.post("/api/office/new", json={"share": "Family", "path": "", "kind": "docx"}, headers=H).status_code == 403


def test_recent_and_starred_follow_the_person_to_every_device(client, monkeypatch, tmp_path):
    import hub_lists
    monkeypatch.setattr(hub_lists, "LISTS_FILE", str(tmp_path / "lists.json"))
    sign_in(client, "anna", "anna-pass")
    assert client.get("/api/me").get_json()["lists"] == {"recent": [], "starred": [], "pins": []}
    item = {"name": "a.pdf", "type": "file", "share": "Family", "folder": "", "size_bytes": 3}
    assert client.put("/api/lists/starred", json={"items": [item]}).status_code == 403     # needs the page's header
    got = client.put("/api/lists/starred", json={"items": [item]}, headers=H)
    assert got.status_code == 200 and got.get_json()["items"] == [item]
    assert client.get("/api/me").get_json()["lists"]["starred"] == [item]
    assert client.put("/api/lists/other", json={"items": []}, headers=H).status_code == 400
    sign_in(client, "ben", "ben-pass")
    assert client.get("/api/me").get_json()["lists"]["starred"] == []


def test_a_link_can_be_downloaded_a_set_number_of_times_and_counts_opens(client, monkeypatch):
    monkeypatch.setattr(files_manager, "file_size", lambda path, user=None: 4)
    monkeypatch.setattr(files_manager, "open_stream", lambda path, part=None, user=None: (iter([b"data"]), ""))
    sign_in(client, "anna", "anna-pass")
    bad = client.post("/api/links", json={"share": "Family", "path": "a.pdf", "max_downloads": 3}, headers=H)
    assert bad.status_code == 400
    made = client.post("/api/links", json={"share": "Family", "path": "a.pdf", "max_downloads": 1},
                       headers=H).get_json()
    token = made["url"].split("/")[-1]
    visitor = fs.app.test_client()
    assert visitor.get(f"/api/public/{token}").get_json()["downloads_left"] == 1
    # a later part of the file (a video skipping ahead) does not count
    assert visitor.get(f"/api/public/{token}/file", headers={"Range": "bytes=2-3"}).status_code == 206
    assert visitor.get(f"/api/public/{token}/file").data == b"data"
    assert visitor.get(f"/api/public/{token}/file").status_code == 410
    assert visitor.get(f"/api/public/{token}").status_code == 410
    listed = client.get("/api/links").get_json()["links"][0]
    assert listed["downloads"] == 1 and listed["max_downloads"] == 1 and listed["opens"] == 1


def test_end_all_my_links_removes_only_my_own(client):
    sign_in(client, "ben", "ben-pass")
    bens = client.post("/api/links", json={"share": "Family", "path": "b.pdf"}, headers=H).get_json()
    sign_in(client, "anna", "anna-pass")
    for name in ("a.pdf", "c.pdf"):
        client.post("/api/links", json={"share": "Family", "path": name}, headers=H)
    assert client.post("/api/links/end-all").status_code == 403          # needs the page's header
    assert client.post("/api/links/end-all", headers=H).get_json()["removed"] == 2
    visitor = fs.app.test_client()
    assert visitor.get(f"/api/public/{bens['url'].split('/')[-1]}").status_code == 200


def test_many_items_are_renamed_at_once_and_can_swap_names(client, monkeypatch):
    folder = {"a.jpg", "b.jpg", "c.jpg", "keep.txt"}

    def helper(args, timeout=600, user=None):
        op, _path, old, new = args
        assert op == "files-rename" and user == "anna"
        if old not in folder or new in folder:
            return None, f'"{new}" is already there.'
        folder.discard(old)
        folder.add(new)
        return {}, ""

    monkeypatch.setattr(files_manager, "run_helper", helper)
    monkeypatch.setattr(files_manager, "list_entries", lambda path, user=None: ([{"name": n} for n in folder], ""))
    sign_in(client, "anna", "anna-pass")

    def ask(names):
        return client.post("/api/rename-many", json={"share": "Family", "path": "", "names": names}, headers=H)

    got = ask([["a.jpg", "b.jpg"], ["b.jpg", "a.jpg"], ["c.jpg", "Trip 3.jpg"]])
    assert got.status_code == 200 and got.get_json()["failed"] == []
    assert folder == {"a.jpg", "b.jpg", "Trip 3.jpg", "keep.txt"}
    assert ask([["a.jpg", "keep.txt"]]).status_code == 409                    # never over an item that stays
    assert ask([["a.jpg", "x"], ["b.jpg", "x"]]).status_code == 400           # two would get one name
    assert ask([["a.jpg", "../x"]]).status_code == 400
    assert ask([["gone.jpg", "x"]]).status_code == 409
    assert client.post("/api/rename-many", json={"share": "Family", "path": "", "names": [["a.jpg", "z"]]}).status_code == 403
    sign_in(client, "ben", "ben-pass")                                         # ben may only look at Family
    assert ask([["a.jpg", "z.jpg"]]).status_code == 403


def test_activity_shows_what_people_did_in_folders_i_can_open(client):
    sign_in(client, "anna", "anna-pass")
    client.post("/api/mkdir", json={"share": "Family", "path": "", "name": "Trips"}, headers=H)
    client.post("/api/mkdir", json={"share": "Anna", "path": "", "name": "Private"}, headers=H)
    client.post("/api/delete", json={"share": "Family", "path": "", "names": ["old.txt"]}, headers=H)
    mine = client.get("/api/activity").get_json()["events"]
    assert [(e["action"], e["share"], e["names"]) for e in mine] == [
        ("delete", "Family", ["old.txt"]), ("folder", "Anna", ["Private"]), ("folder", "Family", ["Trips"])]
    sign_in(client, "ben", "ben-pass")                       # Ben sees Family only
    bens = client.get("/api/activity").get_json()["events"]
    assert {e["share"] for e in bens} == {"Family"} and bens[0]["user"] == "anna"


def test_search_inside_documents_runs_its_own_helper_command_as_the_person(client):
    sign_in(client, "anna", "anna-pass")
    assert client.get("/api/search?share=Family&q=boiler&inside=1").status_code == 200
    assert client.calls[-1] == (["files-search-text", "/mnt/alvaos/main/Family", "boiler"], "anna")
    client.get("/api/search?share=Family&q=boiler")
    assert client.calls[-1][0][0] == "files-search"


# ── Sign in → /api/me for a normal person (Hub on or off, with or without folders) ──

def test_a_person_without_folders_gets_through_login_to_me(client):
    assert sign_in(client, "anna", "anna-pass").status_code == 200
    me = client.get("/api/me")
    assert me.status_code == 200 and me.get_json()["user"] == "anna"
    json.dump({}, open(fs.SHARES_FILE, "w"))
    assert client.get("/api/me").get_json()["shares"] == []


def test_me_still_answers_when_the_hub_is_off_and_names_the_reason_elsewhere(client, tmp_path, monkeypatch):
    import hub_apps
    monkeypatch.setattr(hub_apps, "SETTINGS_FILE", str(tmp_path / "hub.json"))
    hub_apps.save({"apps": {a["id"]: {"enabled": False} for a in hub_apps.APPS}}, ["anna", "ben"])
    assert sign_in(client, "anna", "anna-pass").status_code == 200
    me = client.get("/api/me")
    assert me.status_code == 200 and me.get_json()["hub"]["apps"] == []
    refused = client.get("/api/list?share=Family")
    assert refused.status_code == 403 and refused.get_json()["app_off"] is True


def test_a_login_that_cannot_be_kept_is_an_error_not_a_silent_session(client, monkeypatch):
    def broken(sessions):
        raise PermissionError("denied")
    monkeypatch.setattr(fs, "_save_sessions", broken)
    res = sign_in(client, "anna", "anna-pass")
    assert res.status_code == 500 and "/var/lib/alvaos" in res.get_json()["error"]
    assert "Set-Cookie" not in res.headers


def test_a_login_with_an_unreadable_account_file_is_refused_not_dead_on_arrival(client, monkeypatch):
    monkeypatch.setattr(fs, "_password_tag", lambda user, role: None)
    monkeypatch.setattr(fs.time, "sleep", lambda s: None)
    res = sign_in(client, "anna", "anna-pass")
    assert res.status_code == 503 and "Set-Cookie" not in res.headers


def _shares_with(client, extra):
    shares = json.loads(open(fs.SHARES_FILE).read())
    shares.update(extra)
    open(fs.SHARES_FILE, "w").write(json.dumps(shares))
    return shares


def test_a_photos_folder_shows_up_by_itself_only_for_people_who_may_open_it(client):
    import hub_apps
    _shares_with(client, {
        "4": {"name": "Family-Photos", "path": "/mnt/alvaos/main/Family-Photos", "protocol": "smb",
              "smb_permissions": {"anna": "read"}},
        "5": {"name": "anna-photos", "path": "/mnt/alvaos/main/anna-photos", "protocol": "smb", "hub_for": "anna",
              "smb_permissions": {"anna": "write"}},
    })
    sign_in(client, "anna", "anna-pass")
    assert [s["share"] for s in client.get("/api/photos/sources").get_json()["sources"]] == ["Family-Photos"]
    sign_in(client, "ben", "ben-pass")                                  # may not open it
    assert client.get("/api/photos/sources").get_json()["sources"] == []
    assert client.get("/api/media?share=Family-Photos").status_code == 404
    # The admin chose "none": that stays.
    hub_apps.save({"apps": {"photos": {"libraries": []}}}, ["anna", "ben"], shares=["Family-Photos"])
    sign_in(client, "anna", "anna-pass")
    assert client.get("/api/photos/sources").get_json()["sources"] == []


def test_deleting_answers_what_undo_needs(client, monkeypatch):
    monkeypatch.setattr(files_manager, "run_helper",
                        lambda args, timeout=600, user=None: ({"id": f"stamp-{args[-1]}"}, ""))
    sign_in(client, "anna", "anna-pass")
    got = client.post("/api/delete", json={"share": "Anna", "path": "", "names": ["a.txt", "b"]}, headers=H).get_json()
    assert got["trashed"] == ["stamp-a.txt", "stamp-b"]


def test_sign_in_and_uploads_work_over_the_local_name(client, monkeypatch):
    monkeypatch.setattr(files_manager, "pipe_helper", lambda args, stream, user=None: ({"size": 1}, ""))
    at = {"base_url": "http://alvanas.local:8090"}
    assert client.post("/api/login", json={"username": "anna", "password": "anna-pass"}, **at).status_code == 200
    what = {"share": "Anna", "path": "", "name": "a.txt"}
    assert client.post("/api/upload/piece", query_string={**what, "offset": "0"}, data=b"x", headers=H,
                       content_type="application/octet-stream", **at).status_code < 300
    assert client.post("/api/upload/finish", json={**what, "size": 1}, headers=H, **at).status_code == 201


def test_a_folder_that_is_opened_has_its_thumbnails_made_ahead(client, monkeypatch):
    queued = []
    monkeypatch.setattr(fs, "_make_ahead", real_make_ahead)
    monkeypatch.setattr(fs.hub_thumbs, "make_ahead", lambda files, user, folder: queued.append((files, user)))
    monkeypatch.setattr(files_manager, "list_entries", lambda path, user=None: ([
        {"name": "a.jpg", "type": "file", "size_bytes": 10, "modified_at": "d"},
        {"name": "Sub", "type": "folder"}], ""))
    sign_in(client, "ben", "ben-pass")
    client.get("/api/list?share=Family&path=Trip")
    assert queued == [([("/mnt/alvaos/main/Family/Trip/a.jpg", "d")], "ben")]


def test_the_app_and_long_answers_travel_compressed(client):
    plain = client.get("/app.js")
    packed = client.get("/app.js", headers={"Accept-Encoding": "gzip"})
    assert packed.headers["Content-Encoding"] == "gzip" and len(packed.data) * 3 < len(plain.data)
    assert gzip.decompress(packed.data) == plain.data
    again = client.get("/app.js", headers={"Accept-Encoding": "gzip", "If-None-Match": packed.headers["ETag"]})
    assert again.status_code == 304


def test_the_persons_app_bar_order_is_also_the_order_of_their_apps(client, monkeypatch, tmp_path):
    import hub_prefs
    monkeypatch.setattr(hub_prefs, "PREFS_FILE", str(tmp_path / "prefs.json"))
    sign_in(client, "anna", "anna-pass")
    default = [a["id"] for a in client.get("/api/me").get_json()["hub"]["apps"]]
    chosen = list(reversed(default))[:2]
    assert client.post("/api/prefs", json={"bar": chosen}, headers=H).status_code == 200
    got = [a["id"] for a in client.get("/api/me").get_json()["hub"]["apps"]]
    assert got[:2] == chosen and sorted(got) == sorted(default)


def test_scripts_are_kept_for_good_only_under_the_version_the_page_names(client):
    page = client.get("/")
    assert page.headers["Cache-Control"] == "no-cache"
    version = re.search(r'src="app\.js\?v=([0-9a-f]{12})"', page.text).group(1)
    assert f'src="/passkey-client.js?v={version}"' in page.text and f'href="app.css?v={version}"' in page.text
    assert "immutable" in client.get(f"/app.js?v={version}").headers["Cache-Control"]
    assert "immutable" in client.get(f"/passkey-client.js?v={version}").headers["Cache-Control"]
    for stale in ("/app.js", "/app.js?v=000000000000"):
        assert "immutable" not in client.get(stale).headers.get("Cache-Control", "")
    worker = client.get("/sw.js")
    assert worker.headers["Cache-Control"] == "no-cache" and f"const VERSION = '{version}';" in worker.text
    assert client.get("/", headers={"If-None-Match": page.headers["ETag"]}).status_code == 304


def test_an_own_sign_in_gives_no_fresh_tries_at_another_password(client):
    for _ in range(fs.LOGIN_MAX_ATTEMPTS):
        client.post("/api/login", json={"username": "admin", "password": "wrong"})
    assert client.post("/api/login", json={"username": "anna", "password": "anna-pass"}).status_code == 200
    assert client.post("/api/login", json={"username": "admin", "password": "wrong"}).status_code == 429

