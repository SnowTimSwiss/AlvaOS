"""The samples behind the Monitoring page: rates from counters, kept in memory."""

import monitor_history


def test_rates_need_two_readings_and_never_go_negative(monkeypatch):
    monitor_history._samples.clear()
    monkeypatch.setattr(monitor_history, 'cpu_temperature', lambda: 41.5)
    readings = iter([
        {'net_bytes_recv': 1000, 'net_bytes_sent': 500, 'disk_read_bytes': 0, 'disk_write_bytes': None},
        {'net_bytes_recv': 4000, 'net_bytes_sent': 100, 'disk_read_bytes': 600, 'disk_write_bytes': None},
    ])
    times = iter([100.0, 130.0])
    sampler = monitor_history.Sampler(lambda: next(readings), clock=lambda: next(times))
    first = sampler.sample()
    second = sampler.sample()

    assert first['net_rx'] is None
    assert second['net_rx'] == 100.0
    assert second['net_tx'] is None          # the counter started again
    assert second['disk_read'] == 20.0
    assert second['disk_write'] is None      # not reported by this machine
    assert second['temp'] == 41.5
    assert [s['ts'] for s in monitor_history.samples()] == [100000, 130000]


def test_only_the_last_hours_are_kept():
    assert monitor_history._samples.maxlen * monitor_history.INTERVAL_SECONDS == 6 * 3600


def test_disk_temperatures_leave_sleeping_disks_asleep():
    answers = {
        '/dev/sda': {'temperature': {'current': 34}},
        '/dev/sdb': {'power_mode': 'STANDBY'},
        '/dev/sdc': {'smartctl': {'messages': [{'string': 'Device is in SLEEP mode, exit(2)'}]}},
        '/dev/sdd': None,
    }
    devices = [{'name': n[5:], 'type': 'disk', 'model': ''} for n in answers] + [{'name': 'loop0', 'type': 'disk'}]
    found = monitor_history.disk_temperatures(devices, answers.__getitem__)
    assert [(d['name'], d['temp'], d['asleep']) for d in found] == [('sda', 34, False), ('sdb', None, True),
                                                                   ('sdc', None, True)]
