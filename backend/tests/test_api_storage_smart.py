"""The short SMART summary on the disk list."""

import json
from types import SimpleNamespace

import api_storage
import storage_manager


def _with(report, monkeypatch):
    monkeypatch.setattr(api_storage, '_collect_smart_report', lambda name, detailed, timeout, wake: (report, '', 0))
    return api_storage._smart_summary('sda')


def test_temperature_uses_smartctl_reading_not_the_packed_raw_value(monkeypatch):
    # A Hitachi disk: raw 257699086366 holds min/max too; smartctl says 30.
    report = {'smart_status': {'passed': True}, 'temperature': {'current': 30},
              'ata_smart_attributes': {'table': [{'id': 194, 'raw': {'value': 257699086366}}]}}
    assert _with(report, monkeypatch)['temp'] == 30


def test_temperature_from_the_low_byte_when_smartctl_has_none(monkeypatch):
    report = {'smart_status': {'passed': True},
              'ata_smart_attributes': {'table': [{'id': 194, 'raw': {'value': 257699086366}}]}}
    assert _with(report, monkeypatch)['temp'] == 257699086366 & 0xFF


def test_the_disk_list_leaves_a_sleeping_disk_asleep_and_shows_what_it_said_last(monkeypatch):
    calls = []
    answers = [{'smart_status': {'passed': True}, 'temperature': {'current': 31}},
               {'smartctl': {'messages': [{'string': 'Device is in STANDBY mode, exit(2)'}]}}]

    def smartctl(cmd, timeout=None):
        calls.append(cmd)
        return SimpleNamespace(stdout=json.dumps(answers.pop(0)), stderr='', returncode=0), None

    monkeypatch.setattr(storage_manager, 'run_sudo_command', smartctl)
    monkeypatch.setattr(api_storage, '_LAST_SMART', {})
    awake = api_storage._smart_summary('sda', 'SER1')
    asleep = api_storage._smart_summary('sda', 'SER1')
    assert (awake['asleep'], asleep['asleep']) == (False, True)
    assert (asleep['smart_status'], asleep['temp']) == ('healthy', 31)
    # Every read says -n standby, and no second way is tried on a sleeping disk.
    assert len(calls) == 2 and all(cmd[1:3] == ['-n', 'standby'] for cmd in calls)


def test_a_disk_asleep_since_the_start_shows_the_nightly_verdict(monkeypatch):
    monkeypatch.setattr(api_storage, '_collect_smart_report',
                        lambda name, detailed, timeout, wake: ({'power_mode': 'STANDBY'}, '', ''))
    monkeypatch.setattr(api_storage, '_LAST_SMART', {})
    summary = api_storage._smart_summary('sda', 'SER1', {'reading': {'health': 'failed'}})
    assert (summary['asleep'], summary['smart_status'], summary['temp']) == (True, 'failed', None)


def test_opening_health_details_may_wake_the_disk(monkeypatch):
    calls = []

    def smartctl(cmd, timeout=None):
        calls.append(cmd)
        return SimpleNamespace(stdout=json.dumps({'smart_status': {'passed': True}}), stderr='', returncode=0), None

    monkeypatch.setattr(storage_manager, 'run_sudo_command', smartctl)
    storage_manager._collect_smart_report('sda', detailed=True)
    assert '-n' not in calls[0]
