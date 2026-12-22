"""When is there really a copy at a friend's? (BuddyBackupManager.protection, shown as
"Protected" on the dashboard) and the NAS that paired without ever choosing a backup password."""

from datetime import datetime, timedelta, UTC
from types import SimpleNamespace

import pytest

import buddy_backup_manager as bbm

SOURCE = "/mnt/alvaos/main/media"
NOW = datetime(2026, 6, 10, 12, 0, tzinfo=UTC)


@pytest.fixture
def nas(tmp_path, monkeypatch):
    monkeypatch.setattr(bbm.BuddyBackupManager, "_resolve_state_dir", lambda self: str(tmp_path))
    m = bbm.BuddyBackupManager(lambda *a, **k: (None, "no commands in tests"))
    m._save_peers({"aa" * 8: {"node_id": "aa" * 8, "name": "Anna"}, "bb" * 8: {"node_id": "bb" * 8, "name": "Ben"}})
    m.jobs, m.sent = [], []
    monkeypatch.setattr(m, "_start_background", m.jobs.append)
    monkeypatch.setattr(m, "sync_to_peer", lambda node_id: (m.sent.append(node_id), (True, {}))[1])
    return m


def folders(m, *who, enabled=True, interval=1440):
    for node in who:
        ok, _ = m.save_peer_policy(node, {"enabled": enabled, "interval_minutes": interval,
                                          "outgoing_sources": [SOURCE]})
        assert ok


def result(m, node, status, age):
    m._update_runtime({"peer": {"last_sync_status": status, "last_sync_at": (NOW - age).isoformat()}},
                      node_id=node)


def state(m):
    return m.protection(NOW)["state"]


def password(m):
    ok, payload = m.save_settings({"encryption_enabled": True, "encryption_password": "a long password"})
    assert ok, payload


def test_nothing_to_send_is_not_protection(nas):
    assert state(nas) == "none"


def test_paired_before_without_a_password_is_said_and_then_sends(nas, monkeypatch):
    monkeypatch.setattr(nas, "_sanitize_non_system_path", lambda p: p)
    folders(nas, "aa" * 8)
    result(nas, "aa" * 8, "error", timedelta(hours=1))
    assert nas.protection(NOW) == {"state": "password_missing", "buddies": ["Anna"], "last_sent_at": ""}
    assert nas.get_status()["protection"]["state"] == "password_missing"
    password(nas)
    assert len(nas.jobs) == 1 and nas.sent == []
    nas.jobs[0]()
    assert nas.sent == ["aa" * 8]
    assert nas.due_peers() == []                      # the schedule does not send it a second time
    assert state(nas) != "password_missing"
    password(nas)                                     # a password change sends nothing by itself
    assert len(nas.jobs) == 1


def test_a_vault_that_already_has_a_key_needs_no_password(nas, monkeypatch):
    monkeypatch.setattr(nas, "_sanitize_non_system_path", lambda p: p)
    folders(nas, "aa" * 8)
    nas.vault._save_keys({"aa" * 8: {"key": "ab" * 32}})
    assert nas.buddies_without_password() == []


@pytest.mark.parametrize("status,age,expected", [
    ("success", timedelta(hours=3), "ok"),
    ("success", timedelta(days=1, hours=20), "ok"),
    ("success", timedelta(days=3), "stale"),
    ("partial", timedelta(hours=1), "failed"),
    ("error", timedelta(hours=1), "failed"),
    (None, None, "pending"),
])
def test_protected_only_after_a_recent_successful_send(nas, monkeypatch, status, age, expected):
    monkeypatch.setattr(nas, "_sanitize_non_system_path", lambda p: p)
    password(nas)
    folders(nas, "aa" * 8)
    if status:
        result(nas, "aa" * 8, status, age)
    assert state(nas) == expected


def test_one_buddy_without_a_current_copy_is_enough(nas, monkeypatch):
    monkeypatch.setattr(nas, "_sanitize_non_system_path", lambda p: p)
    password(nas)
    folders(nas, "aa" * 8, "bb" * 8)
    result(nas, "aa" * 8, "success", timedelta(hours=1))
    assert nas.protection(NOW)["state"] == "pending" and nas.protection(NOW)["buddies"] == ["Ben"]
    result(nas, "bb" * 8, "success", timedelta(hours=2))
    assert nas.protection(NOW)["state"] == "ok"
    assert nas.protection(NOW)["last_sent_at"] == (NOW - timedelta(hours=2)).isoformat()


def test_how_long_a_copy_counts_follows_the_schedule(nas, monkeypatch):
    monkeypatch.setattr(nas, "_sanitize_non_system_path", lambda p: p)
    password(nas)
    result(nas, "aa" * 8, "success", timedelta(days=5))
    folders(nas, "aa" * 8, interval=10080)            # weekly
    assert state(nas) == "ok"
    folders(nas, "aa" * 8, enabled=False)             # by hand: a week
    assert state(nas) == "ok"
    result(nas, "aa" * 8, "success", timedelta(days=8))
    assert state(nas) == "stale"


def usb(last=None, chosen=timedelta(days=30), error="", enabled=True, copies=({"id": "copy-1"},)):
    settings = {"enabled": enabled, "enabled_at": (NOW - chosen).isoformat(), "last_error": error,
                "last_copy_at": None if last is None else (NOW - last).isoformat()}
    return bbm.usb_copy_state(settings, list(copies), NOW)["state"]


def test_a_usb_copy_counts_for_a_week():
    assert usb(timedelta(hours=1)) == "ok"
    assert usb(timedelta(days=7)) == "ok"
    assert usb(timedelta(days=8)) == "old"
    assert usb(timedelta(days=8), error="The backup disk is not connected.") == "old"


def test_no_usb_copy_is_claimed_without_a_good_one():
    assert usb() == ""                                                   # never copied
    assert usb(timedelta(hours=1), enabled=False) == ""                  # no backup disk
    assert usb(timedelta(hours=1), error="Sending failed.") == ""        # the last try failed
    assert usb(timedelta(days=2), chosen=timedelta(days=1)) == ""        # went to the disk of before
    assert usb(timedelta(hours=1), copies=()) == ""                      # "success" with nothing to copy
    assert bbm.usb_copy_state({"enabled": True, "last_copy_at": "soon"}, [{}], NOW)["state"] == ""


def test_the_status_route_carries_the_usb_copy(monkeypatch):
    import api_backup
    from flask import Flask
    settings = {"enabled": True, "enabled_at": None, "last_error": "",
                "last_copy_at": datetime.now(UTC).isoformat()}
    monkeypatch.setattr(api_backup.backup_copy, "load_settings", lambda: settings)
    monkeypatch.setattr(api_backup, "backup_manager",
                        SimpleNamespace(list_snapshots=lambda snapshot_class: [{"id": "copy-1"}]))
    monkeypatch.setattr(api_backup, "buddy_backup_manager", SimpleNamespace(get_status=dict))
    with Flask(__name__).app_context():
        answer = api_backup.buddy_pairing_status.__wrapped__().get_json()
    assert answer["usb_copy"]["state"] == "ok"
