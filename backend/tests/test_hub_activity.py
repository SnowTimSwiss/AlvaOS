"""Files › Activity (hub_activity.py and /api/activity)."""

import json

import hub_activity as ha


def test_events_show_under_the_name_each_person_knows_the_folder_by(tmp_path):
    path = str(tmp_path / "a.jsonl")
    ha.record("anna", "upload", "/mnt/alvaos/main/Family/Trips/2025", ["a.jpg"], path=path)
    ha.record("anna", "move", "/mnt/alvaos/main/Family", ["b.txt"], to="/mnt/alvaos/main/Family/Old", path=path)
    ha.record("anna", "delete", "/mnt/alvaos/main/Anna", ["secret.txt"], path=path)
    # Ben sees Family, and the Trips folder Anna shared with him under its own name
    ben = ha.for_viewer({"Family": "/mnt/alvaos/main/Family",
                         "Trips (from anna)": "/mnt/alvaos/main/Family/Trips"}, path=path)
    assert [(e["action"], e["share"], e["path"]) for e in ben] == [
        ("move", "Family", ""), ("upload", "Trips (from anna)", "2025")]
    assert ben[0]["to"] == {"share": "Family", "path": "Old"}
    assert ha.for_viewer({"Family": "/mnt/alvaos/main/Family"}, share="Nope", path=path) == []
    assert ha.for_viewer({"Fam": "/mnt/alvaos/main/Fam"}, path=path) == []          # a prefix is not a folder


def test_long_lists_keep_a_count_and_bad_lines_are_skipped(tmp_path):
    path = tmp_path / "a.jsonl"
    ha.record("anna", "delete", "/mnt/alvaos/main/F", [f"{i}.txt" for i in range(50)], path=str(path))
    with open(path, "a") as f:
        f.write('{"cut off\n')
    ha.record("anna", "nonsense", "/mnt/alvaos/main/F", ["x"], path=str(path))       # not an action: ignored
    events = ha.for_viewer({"F": "/mnt/alvaos/main/F"}, path=str(path))
    assert len(events) == 1 and events[0]["count"] == 50 and len(events[0]["names"]) == ha.NAMES_KEPT


def test_the_file_is_trimmed(tmp_path, monkeypatch):
    path = tmp_path / "a.jsonl"
    monkeypatch.setattr(ha, "KEEP", 10)
    for i in range(60):
        ha.record("anna", "upload", f"/mnt/alvaos/main/F/{i}", [f"{i}-{'x' * 300}.txt"], path=str(path))
    lines = path.read_text().splitlines()
    assert len(lines) < 60 and json.loads(lines[-1])["names"][0].startswith("59-")


def test_a_burst_of_the_same_becomes_one_event(tmp_path):
    path = str(tmp_path / "a.jsonl")
    for i in range(30):
        ha.record("anna", "upload", "/mnt/alvaos/main/F", [f"{i}.jpg"], path=path)
    ha.record("ben", "upload", "/mnt/alvaos/main/F", ["b.jpg"], path=path)
    ha.record("anna", "upload", "/mnt/alvaos/main/F", ["late.jpg"], path=path)
    events = ha.for_viewer({"F": "/mnt/alvaos/main/F"}, path=path)
    assert [(e["user"], e["count"]) for e in events] == [("anna", 1), ("ben", 1), ("anna", 30)]
    assert len(events[2]["names"]) == ha.NAMES_KEPT
    assert len((tmp_path / "a.jsonl").read_text().splitlines()) == 3
