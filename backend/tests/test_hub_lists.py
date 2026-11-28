"""Recent, Starred and pinned folders kept on the NAS (hub_lists.py and /api/lists)."""

import json
import os

import pytest

import hub_lists

FILE = {"name": "a.pdf", "type": "file", "share": "Family", "folder": "Docs", "size_bytes": 12,
        "modified_at": "2026-11-01T10:00:00+01:00"}


def test_lists_are_kept_per_person_and_cleaned(tmp_path):
    path = str(tmp_path / "lists.json")
    assert hub_lists.get("anna", path=path) == {"recent": [], "starred": [], "pins": []}
    saved = hub_lists.save("anna", "starred", [FILE, dict(FILE), {**FILE, "name": "b.txt", "extra": "x"}], path=path)
    assert saved == [FILE, {**FILE, "name": "b.txt"}]   # duplicate gone, unknown key dropped
    hub_lists.save("anna", "pins", [{"share": "Family", "path": "", "name": "Family"}], path=path)
    got = hub_lists.get("anna", path=path)
    assert got["starred"] == saved and got["pins"] == [{"share": "Family", "path": "", "name": "Family"}]
    assert hub_lists.get("ben", path=path)["starred"] == []
    assert os.stat(path).st_mode & 0o777 == 0o600


@pytest.mark.parametrize("bad", [
    {**FILE, "share": "../etc"}, {**FILE, "folder": "/etc"}, {**FILE, "folder": "a/../../b"},
    {**FILE, "type": "device"}, {**FILE, "name": "a/b"}, {**FILE, "name": ""}, "a.pdf", None,
])
def test_entries_that_are_not_files_are_refused(tmp_path, bad):
    with pytest.raises(ValueError):
        hub_lists.save("anna", "starred", [bad], path=str(tmp_path / "l.json"))


def test_unknown_lists_and_long_lists(tmp_path):
    path = str(tmp_path / "l.json")
    with pytest.raises(ValueError):
        hub_lists.save("anna", "secrets", [], path=path)
    with pytest.raises(ValueError):
        hub_lists.save("anna", "recent", "nope", path=path)
    many = [{**FILE, "name": f"{i}.txt"} for i in range(60)]
    assert len(hub_lists.save("anna", "recent", many, path=path)) == hub_lists.LIMITS["recent"]


def test_only_shares_the_person_can_still_open_are_shown(tmp_path):
    path = str(tmp_path / "l.json")
    hub_lists.save("anna", "recent", [FILE, {**FILE, "share": "Old"}], path=path)
    assert [i["share"] for i in hub_lists.get("anna", {"Family"}, path=path)["recent"]] == ["Family"]


def test_a_damaged_file_reads_empty_and_is_set_aside_on_save(tmp_path):
    path = tmp_path / "l.json"
    path.write_text("{broken")
    assert hub_lists.get("anna", path=str(path))["starred"] == []
    hub_lists.save("anna", "starred", [FILE], path=str(path))
    assert json.loads(path.read_text())["anna"]["starred"] == [FILE]
    assert any(p.name.startswith("l.json.broken-") for p in tmp_path.iterdir())
