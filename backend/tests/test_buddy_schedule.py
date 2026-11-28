"""Buddy Backup sends by itself, on each buddy's schedule (buddy_backup_manager.due_peers/run_due)."""

from datetime import datetime

import pytest

import buddy_backup_manager as bbm

BUDDY = "b2" * 32


@pytest.fixture
def manager(tmp_path, monkeypatch):
    monkeypatch.setattr(bbm.BuddyBackupManager, "_resolve_state_dir", lambda self: str(tmp_path))
    m = bbm.BuddyBackupManager(lambda *a, **k: (None, "no commands in tests"))
    m._save_peers({BUDDY: {"node_id": BUDDY, "name": "Grandma"}})
    m._sanitize_non_system_path = lambda path: path        # the folders are not on this machine
    m.sent = []

    def sync(node_id, sources=None, include_system=False):
        m.sent.append(node_id)
        return m.answer
    m.answer = (True, {"status": "success"})
    m.sync_to_peer = sync
    return m


def policy(m, **more):
    settings = m.get_settings(include_secret=True)
    settings["peer_policies"] = {BUDDY: {"enabled": True, "interval_minutes": 1440, "send_time": "02:00",
                                         "outgoing_sources": ["/mnt/alvaos/main/Family"], **more}}
    m._save_json(m.settings_file, settings)


def at(text):
    return datetime.fromisoformat(f"2026-11-{text}")


def test_a_daily_buddy_is_sent_to_at_its_time_once_a_day(manager):
    assert manager.due_peers(at("28T03:00")) == []                     # automatic sending is off
    policy(manager)
    assert manager.run_due(at("28T01:59")) == [BUDDY]                  # never sent: goes at once
    assert manager.run_due(at("28T01:59")) == []
    assert manager.due_peers(at("28T02:30")) == []                     # just sent: not again half an hour later
    assert manager.due_peers(at("29T02:01")) == [BUDDY]
    manager.run_due(at("29T02:01"))
    assert manager.due_peers(at("29T23:00")) == [] and manager.due_peers(at("30T02:00")) == [BUDDY]
    assert manager.sent == [BUDDY, BUDDY]


def test_a_nas_that_was_off_sends_later_and_goes_back_to_its_time(manager):
    policy(manager)
    manager.run_due(at("26T14:00"))                                    # was off at 02:00 that day
    assert manager.due_peers(at("27T01:00")) == []
    assert manager.due_peers(at("27T02:00")) == [BUDDY]


def test_a_failed_send_is_tried_once_more_an_hour_later(manager):
    policy(manager)
    manager.answer = (True, {"status": "error"})
    manager.run_due(at("28T02:00"))
    assert manager.due_peers(at("28T02:30")) == [] and manager.due_peers(at("28T03:00")) == [BUDDY]
    manager.run_due(at("28T03:00"))                                    # fails again: next day's time
    assert manager.due_peers(at("28T06:00")) == [] and manager.due_peers(at("29T02:00")) == [BUDDY]


def test_nothing_is_sent_on_battery_or_without_folders(manager):
    policy(manager)
    assert manager.run_due(at("28T03:00"), on_battery=True) == [] and manager.sent == []
    policy(manager, outgoing_sources=[])
    assert manager.due_peers(at("28T03:00")) == []


def test_hourly_buddies_go_by_the_interval(manager):
    policy(manager, interval_minutes=60)
    manager.run_due(at("28T10:15"))
    assert manager.due_peers(at("28T11:00")) == [] and manager.due_peers(at("28T11:15")) == [BUDDY]
