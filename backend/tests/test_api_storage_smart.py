"""The short SMART summary on the disk list."""

import api_storage


def _with(report, monkeypatch):
    monkeypatch.setattr(api_storage, '_collect_smart_report', lambda name, detailed, timeout: (report, '', 0))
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
