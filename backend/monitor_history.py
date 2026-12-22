"""The last few hours of load and temperature, kept in memory for the Monitoring page.

One small sample every half minute: nothing is written to disk and no disk is
woken (the numbers come from the kernel's counters and temperature sensors).
"""

from __future__ import annotations

import threading
import time
from collections import deque
from typing import Any, Callable

import psutil

INTERVAL_SECONDS = 30
KEEP = 720  # six hours

_samples: deque[dict[str, Any]] = deque(maxlen=KEEP)
_lock = threading.Lock()


def cpu_temperature() -> float | None:
    """The processor's temperature, when the machine has a sensor for it."""
    try:
        temps = psutil.sensors_temperatures() if hasattr(psutil, 'sensors_temperatures') else {}
        for key in ('coretemp', 'k10temp', 'cpu-thermal', 'cpu_thermal', 'soc_thermal'):
            if temps.get(key):
                return round(float(temps[key][0].current), 1)
        for entries in temps.values():
            if entries:
                return round(float(entries[0].current), 1)
    except Exception:  # noqa: BLE001 - temperature sensors are optional and differ per machine
        pass
    return None


def disk_temperatures(devices: list[dict[str, Any]], read: Callable[[str], dict[str, Any] | None]) -> list[dict[str, Any]]:
    """The temperature of each disk that reports one. `devices` is lsblk's list
    (which wakes nothing); `read` must be a standby-safe SMART read (smartctl
    "-n standby"), so a sleeping disk stays asleep and is listed as such."""
    found = []
    for device in devices:
        name = str(device.get('name') or '')
        if device.get('type') != 'disk' or name.startswith(('loop', 'ram', 'zram', 'nbd', 'fd', 'sr')):
            continue
        data = read(f'/dev/{name}') or {}
        label = str(device.get('model') or '').strip() or name
        nvme = data.get('nvme_smart_health_information_log') or {}
        temp = (data.get('temperature') or {}).get('current') or nvme.get('temperature')
        if temp is None:
            for attr in (data.get('ata_smart_attributes') or {}).get('table', []):
                raw = (attr.get('raw') or {}).get('value')
                if attr.get('id') in (194, 190) and isinstance(raw, int):
                    temp = raw & 0xFF
                    break
        if temp is not None:
            found.append({'name': name, 'model': label, 'temp': temp, 'asleep': False})
            continue
        said = f'{data.get("power_mode")} {(data.get("smartctl") or {}).get("messages")}'.upper()
        if 'STANDBY' in said or 'SLEEP' in said:
            found.append({'name': name, 'model': label, 'temp': None, 'asleep': True})
    return found


def _rate(before: int | None, after: int | None, seconds: float) -> float | None:
    if before is None or after is None or seconds <= 0 or after < before:
        return None
    return round((after - before) / seconds, 1)


class Sampler:
    """Turns the counters since boot into rates, one sample per call."""

    def __init__(self, counters: Callable[[], dict[str, Any]], clock: Callable[[], float] = time.time) -> None:
        self.counters = counters
        self.clock = clock
        self.last: tuple[float, dict[str, Any]] | None = None

    def sample(self) -> dict[str, Any]:
        now = self.clock()
        io = self.counters()
        before_at, before = self.last or (now, {})
        seconds = now - before_at
        self.last = (now, io)
        entry = {
            'ts': int(now * 1000),
            # Since the previous call of this function, so the first one has no value.
            'cpu': psutil.cpu_percent(interval=None),
            'mem': psutil.virtual_memory().percent,
            'net_rx': _rate(before.get('net_bytes_recv'), io.get('net_bytes_recv'), seconds),
            'net_tx': _rate(before.get('net_bytes_sent'), io.get('net_bytes_sent'), seconds),
            'disk_read': _rate(before.get('disk_read_bytes'), io.get('disk_read_bytes'), seconds),
            'disk_write': _rate(before.get('disk_write_bytes'), io.get('disk_write_bytes'), seconds),
            'temp': cpu_temperature(),
        }
        with _lock:
            _samples.append(entry)
        return entry


def samples() -> list[dict[str, Any]]:
    with _lock:
        return list(_samples)


def serve_forever(counters: Callable[[], dict[str, Any]]) -> None:
    sampler = Sampler(counters)
    psutil.cpu_percent(interval=None)  # start the measurement the first sample reads
    while True:
        time.sleep(INTERVAL_SECONDS)
        try:
            sampler.sample()
        except Exception as e:  # noqa: BLE001 - a missed sample is a gap in a graph, nothing more
            print(f"Warning: monitoring sample failed: {e}")
