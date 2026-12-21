#!/usr/bin/env python3
"""
AlvaOS Alerts Manager
System alert collection, Telegram notifications, and alert state management.
"""

import json
import os
import secrets
import threading
import uuid

import psutil
import requests

from common import _utc_now, _now_iso, _parse_iso, _safe_int, _read_cpu_temperature_c, ensure_directories

# ── State file ────────────────────────────────────────────────────────────────
ALERTS_STATE_FILE = '/var/lib/alvaos/alerts.json'
NOTIFICATIONS_STATE_FILE = '/var/lib/alvaos/notifications.json'
NOTIFICATIONS_MAX_ENTRIES = 200
# Old notifications expire so the bell shows what matters now, not a backlog.
# Read or dismissed entries go after a week, everything else after a month.
NOTIFICATIONS_READ_TTL_DAYS = 7
NOTIFICATIONS_MAX_AGE_DAYS = 30
_notifications_lock = threading.Lock()

# ── Thresholds ────────────────────────────────────────────────────────────────
ALERT_THRESHOLDS = {
    'cpu_usage_warning': 85.0,
    'cpu_usage_critical': 95.0,
    'cpu_temp_warning': 75.0,
    'cpu_temp_critical': 85.0,
    'memory_warning': 85.0,
    'memory_critical': 93.0,
    'disk_warning': 90.0,
    'disk_critical': 95.0,
    'pool_warning': 85.0,
    'pool_critical': 95.0,
}

ALERT_SEVERITY_PRIORITY = {
    'critical': 0,
    'warning': 1,
    'info': 2,
}

DEFAULT_ALERTS_STATE = {
    'telegram': {
        'enabled': False,
        'bot_token': '',
        'paired_chat_id': '',
        'paired_chat_label': '',
        'paired_at': '',
        'last_update_id': 0,
    },
    'pairing': {
        'code': '',
        'started_at': '',
        'expires_at': '',
    },
    'delivery': {
        'last_critical_fingerprint': '',
        'last_critical_sent_at': '',
    }
}


# ── State helpers ─────────────────────────────────────────────────────────────

def _build_default_alerts_state():
    return json.loads(json.dumps(DEFAULT_ALERTS_STATE))


_probe_errors_seen: set[tuple[str, str]] = set()


def _probe_failed(error):
    """A check that raised is logged once per kind of error, so the log shows why an alert is missing
    without filling up on every poll."""
    key = (type(error).__name__, str(error))
    if key not in _probe_errors_seen:
        _probe_errors_seen.add(key)
        print(f"Alert check failed: {key[0]}: {key[1]}")


def _normalize_alerts_state(payload):
    defaults = _build_default_alerts_state()
    if not isinstance(payload, dict):
        return defaults

    state = defaults
    telegram = payload.get('telegram')
    if isinstance(telegram, dict):
        state['telegram'].update(telegram)
    pairing = payload.get('pairing')
    if isinstance(pairing, dict):
        state['pairing'].update(pairing)
    delivery = payload.get('delivery')
    if isinstance(delivery, dict):
        state['delivery'].update(delivery)

    state['telegram']['enabled'] = bool(state['telegram'].get('enabled', False))
    state['telegram']['bot_token'] = str(state['telegram'].get('bot_token', '')).strip()
    state['telegram']['paired_chat_id'] = str(state['telegram'].get('paired_chat_id', '')).strip()
    state['telegram']['paired_chat_label'] = str(state['telegram'].get('paired_chat_label', '')).strip()
    state['telegram']['paired_at'] = str(state['telegram'].get('paired_at', '')).strip()
    state['telegram']['last_update_id'] = _safe_int(state['telegram'].get('last_update_id', 0), 0)

    state['pairing']['code'] = str(state['pairing'].get('code', '')).strip().upper()
    state['pairing']['started_at'] = str(state['pairing'].get('started_at', '')).strip()
    state['pairing']['expires_at'] = str(state['pairing'].get('expires_at', '')).strip()

    state['delivery']['last_critical_fingerprint'] = str(state['delivery'].get('last_critical_fingerprint', '')).strip()
    state['delivery']['last_critical_sent_at'] = str(state['delivery'].get('last_critical_sent_at', '')).strip()

    return state


def load_alerts_state():
    try:
        if os.path.exists(ALERTS_STATE_FILE):
            with open(ALERTS_STATE_FILE) as f:
                loaded = json.load(f)
                normalized = _normalize_alerts_state(loaded)
                if normalized != loaded:
                    save_alerts_state(normalized)
                return normalized
    except Exception as e:  # noqa: BLE001 - a damaged state file falls back to the defaults
        print(f"Error loading alerts state: {e}")
    return _build_default_alerts_state()


def save_alerts_state(state):
    try:
        ensure_directories()
        normalized = _normalize_alerts_state(state)
        # Owner-only and in one piece: it holds the Telegram bot token.
        tmp = f'{ALERTS_STATE_FILE}.tmp'
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            os.fchmod(f.fileno(), 0o600)
            json.dump(normalized, f, indent=2)
        os.replace(tmp, ALERTS_STATE_FILE)
        return normalized
    except (OSError, TypeError, ValueError) as e:
        print(f"Error saving alerts state: {e}")
        return _normalize_alerts_state(state)


def _clear_pairing_state(state):
    state['pairing'] = {
        'code': '',
        'started_at': '',
        'expires_at': '',
    }


def _clear_telegram_chat_binding(state):
    state['telegram']['paired_chat_id'] = ''
    state['telegram']['paired_chat_label'] = ''
    state['telegram']['paired_at'] = ''


def _is_pairing_active(state):
    pairing = state.get('pairing', {})
    code = str(pairing.get('code', '')).strip()
    expires_at = _parse_iso(pairing.get('expires_at'))
    if not code or not expires_at:
        return False
    return expires_at > _utc_now()


def _alert_settings_public_payload(state):
    telegram = state.get('telegram', {})
    pairing = state.get('pairing', {})
    pairing_active = _is_pairing_active(state)
    pairing_code = str(pairing.get('code', '')).strip() if pairing_active else ''
    paired_chat = str(telegram.get('paired_chat_label') or telegram.get('paired_chat_id') or '').strip()

    return {
        'telegram': {
            'enabled': bool(telegram.get('enabled')),
            'bot_token_configured': bool(str(telegram.get('bot_token', '')).strip()),
            'paired': bool(str(telegram.get('paired_chat_id', '')).strip()),
            'paired_chat': paired_chat,
            'paired_at': str(telegram.get('paired_at') or '').strip() or None,
        },
        'pairing': {
            'active': pairing_active,
            'code': pairing_code,
            'command': f"/pair {pairing_code}" if pairing_code else '',
            'expires_at': str(pairing.get('expires_at') or '').strip() or None,
        }
    }


# ── Telegram ──────────────────────────────────────────────────────────────────

def _telegram_api_call(bot_token, method, payload=None, params=None, timeout_sec=10):
    token = str(bot_token or '').strip()
    if not token:
        return False, 'Telegram bot token is not configured', None

    url = f"https://api.telegram.org/bot{token}/{method}"
    try:
        if payload is not None:
            response = requests.post(url, json=payload, timeout=timeout_sec)
        else:
            response = requests.get(url, params=params, timeout=timeout_sec)
    except requests.RequestException as e:
        # The message of a requests error contains the URL, and so the token.
        return False, f'Telegram request failed ({type(e).__name__})', None

    try:
        data = response.json()
    except ValueError:
        data = {}

    if response.status_code != 200 or not isinstance(data, dict) or not data.get('ok'):
        description = ''
        if isinstance(data, dict):
            description = str(data.get('description') or '').strip()
        detail = description or f'HTTP {response.status_code}'
        return False, f'Telegram API error: {detail}', data

    return True, '', data.get('result')


def _generate_pairing_code(length=6):
    alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    return ''.join(secrets.choice(alphabet) for _ in range(length))


# ── Alert collection ──────────────────────────────────────────────────────────

def _build_alert_item(alert_id, severity, title, message, route='', action_label='Open'):
    return {
        'id': alert_id,
        'severity': severity,
        'title': title,
        'message': message,
        'route': route,
        'action_label': action_label if route else '',
        'created_at': _now_iso(),
    }


# How many disks of a pool may be bad while every file still has a good copy.
_SPARE_DISKS = {'raid1': 1, 'raid1c3': 2, 'raid1c4': 3, 'raid10': 1, 'raid5': 1, 'raid6': 2}


def _add_disk_error_alerts(alerts, live_pools):
    """One warning per pool disk with non-zero btrfs error counters. The alert
    stays as long as the counters do; its 'revision' changes when they grow, so
    it is sent again then. Disks that already have a SMART alert are left out."""
    import health_checks
    import storage_manager

    state = storage_manager.load_pools_state()
    state = state if isinstance(state, dict) else {}
    inventory = None
    for pool in live_pools:
        pool_id = str(pool.get('id', ''))
        entry = state.get(pool_id) or {}
        mount_point = str(entry.get('mount_point') or '')
        if not mount_point or not os.path.ismount(mount_point):
            continue
        counters = storage_manager.pool_error_counters(mount_point)
        if not counters:
            continue
        if inventory is None:
            inventory = storage_manager.disk_inventory()
        numbered = [d for d in inventory if (d.get('usage') or {}).get('role') != 'system']
        found = []
        for device, values in counters.items():
            disk = storage_manager.find_disk(inventory, storage_manager._base_disk_name_from_partition(device))
            if disk is None:
                continue   # a missing disk: the pool alert covers it
            serial = str(disk.get('serial') or '')
            key = serial if serial and serial != 'N/A' else disk['name']
            total = sum(values.values())
            count = health_checks.note_disk_errors(key, total)
            if count:
                found.append((key, disk, values, count))
        level = str(pool.get('raid_level') or entry.get('raid_level') or '').lower()
        spare = _SPARE_DISKS.get(level, 0)
        if not spare:
            safety = 'This pool keeps only one copy: copy important files somewhere else now.'
        elif len(found) <= spare and pool.get('status') != 'degraded':
            safety = 'The other disks hold a second copy, so your files are safe. Replace this disk soon.'
        else:
            safety = 'Make sure you have a backup, then replace the disk.'
        name = str(entry.get('name') or pool.get('name') or pool_id)
        for key, disk, values, count in found:
            if any(a['id'] == f'disk-{key}-smart' for a in alerts):
                continue
            number = numbered.index(disk) + 1 if disk in numbered else 0
            what = ('had read or write errors' if any(values.get(k) for k in ('read_io_errs', 'write_io_errs', 'flush_io_errs'))
                    else 'returned damaged data')
            title = f'{f"Disk {number}" if number else "A disk"} in "{name}" {what}'
            item = _build_alert_item(alert_id=f'disk-{key}-errors', severity='warning', title=title,
                                     message=safety, route='storage.html#disks', action_label='Open disks')
            item['revision'] = count
            alerts.append(item)
            if health_checks.claim_error_notice(key, count):
                push_notification(severity='warning', title=title, message=safety, source='storage',
                                  link='storage.html#disks', fingerprint=f'disk-errors-{key}-{count}')


def _note_smart_problem(key, record, problem):
    """Keeps what was last told about a disk's SMART verdict, with the same rules
    as for error counters. Getting worse (warning to failing) is news at once."""
    import health_checks
    reading = (record.get('reading') or {}) if isinstance(record, dict) else {}
    severity = problem['severity'] if problem else ''
    count = 0
    for level in ('warning', 'critical'):
        total = 0
        if level == severity:
            total = 1
            if level == 'warning':
                grown = (reading.get('reallocated') or 0) - (record.get('reallocated_baseline') or 0)
                total = max(1, sum(reading.get(k) or 0 for k in ('pending', 'uncorrectable', 'media_errors'))
                            + max(0, grown))
        noted = health_checks.note_disk_errors(f'smart-{level}:{key}', total)
        if level == severity:
            count = noted
    return count


def _collect_system_alerts():
    # Import here to avoid circular dependency at module load time
    from storage_manager import load_pools_state, detect_btrfs_pools

    alerts = []

    try:
        cpu_usage = float(psutil.cpu_percent(interval=0.15))
        if cpu_usage >= ALERT_THRESHOLDS['cpu_usage_critical']:
            alerts.append(_build_alert_item(
                alert_id='cpu-usage-critical',
                severity='critical',
                title='CPU usage is critical',
                message=f'CPU load is at {cpu_usage:.1f}%.',
                route='index.html',
                action_label='Open Dashboard'
            ))
        elif cpu_usage >= ALERT_THRESHOLDS['cpu_usage_warning']:
            alerts.append(_build_alert_item(
                alert_id='cpu-usage-warning',
                severity='warning',
                title='CPU usage is high',
                message=f'CPU load is at {cpu_usage:.1f}%.',
                route='index.html',
                action_label='Open Dashboard'
            ))
    except Exception as e:  # noqa: BLE001 - one failing probe must not hide the other alerts
        _probe_failed(e)

    try:
        from app_services import ups
        item = ups.alert()
        if item:
            alerts.append(_build_alert_item(alert_id=item['id'], severity=item['severity'], title=item['title'],
                                            message=item['message'], route='system.html#power',
                                            action_label='Open Power'))
    except Exception as e:  # noqa: BLE001 - one failing probe must not hide the other alerts
        _probe_failed(e)

    cpu_temp_c = _read_cpu_temperature_c()
    if isinstance(cpu_temp_c, (int, float)):
        if cpu_temp_c >= ALERT_THRESHOLDS['cpu_temp_critical']:
            alerts.append(_build_alert_item(
                alert_id='cpu-temp-critical',
                severity='critical',
                title='CPU temperature is critical',
                message=f'CPU temperature reached {cpu_temp_c:.1f} degC.',
                route='index.html',
                action_label='Open Dashboard'
            ))
        elif cpu_temp_c >= ALERT_THRESHOLDS['cpu_temp_warning']:
            alerts.append(_build_alert_item(
                alert_id='cpu-temp-warning',
                severity='warning',
                title='CPU temperature is elevated',
                message=f'CPU temperature is {cpu_temp_c:.1f} degC.',
                route='index.html',
                action_label='Open Dashboard'
            ))

    try:
        memory_percent = float(psutil.virtual_memory().percent)
        if memory_percent >= ALERT_THRESHOLDS['memory_critical']:
            alerts.append(_build_alert_item(
                alert_id='memory-critical',
                severity='critical',
                title='Memory pressure is critical',
                message=f'RAM usage is at {memory_percent:.1f}%.',
                route='index.html',
                action_label='Open Dashboard'
            ))
        elif memory_percent >= ALERT_THRESHOLDS['memory_warning']:
            alerts.append(_build_alert_item(
                alert_id='memory-warning',
                severity='warning',
                title='Memory usage is high',
                message=f'RAM usage is at {memory_percent:.1f}%.',
                route='index.html',
                action_label='Open Dashboard'
            ))
    except Exception as e:  # noqa: BLE001 - one failing probe must not hide the other alerts
        _probe_failed(e)

    try:
        root_disk_percent = float(psutil.disk_usage('/').percent)
        if root_disk_percent >= ALERT_THRESHOLDS['disk_critical']:
            alerts.append(_build_alert_item(
                alert_id='root-disk-critical',
                severity='critical',
                title='Root filesystem is almost full',
                message=f'Root filesystem usage is at {root_disk_percent:.1f}%.',
                route='storage.html',
                action_label='Open Storage'
            ))
        elif root_disk_percent >= ALERT_THRESHOLDS['disk_warning']:
            alerts.append(_build_alert_item(
                alert_id='root-disk-warning',
                severity='warning',
                title='Root filesystem usage is high',
                message=f'Root filesystem usage is at {root_disk_percent:.1f}%.',
                route='storage.html',
                action_label='Open Storage'
            ))
    except Exception as e:  # noqa: BLE001 - one failing probe must not hide the other alerts
        _probe_failed(e)

    live_pools = []
    try:
        live_pools, _ = detect_btrfs_pools()
        pools_state_for_names = load_pools_state()
        for live_pool in live_pools:
            if live_pool.get('status') != 'degraded':
                continue
            pool_id = str(live_pool.get('id', ''))
            state_entry = pools_state_for_names.get(pool_id) if isinstance(pools_state_for_names, dict) else None
            pool_name = str((state_entry or {}).get('name') or live_pool.get('name') or pool_id)
            alerts.append(_build_alert_item(
                alert_id=f'pool-{pool_id}-degraded',
                severity='critical',
                title='Storage pool is degraded',
                message=f'Pool "{pool_name}" is missing one or more disks. Replace the failed disk immediately.',
                route=f'storage.html#pool={pool_id}',
                action_label='Open pool'
            ))
            push_notification(
                severity='critical',
                title='Storage pool is degraded',
                message=f'Pool "{pool_name}" is missing one or more disks. Replace the failed disk immediately.',
                source='storage',
                dismissible=True,
                link=f'storage.html#pool={pool_id}',
                fingerprint=f'pool-degraded-{pool_id}',
            )
    except Exception as e:  # noqa: BLE001 - one failing probe must not hide the other alerts
        _probe_failed(e)

    try:
        pools_state = load_pools_state()
        import backup_copy
        backup_disk = backup_copy.backup_disk_pool()
        if isinstance(pools_state, dict):
            for pool_id, pool_data in pools_state.items():
                mount_point = str((pool_data or {}).get('mount_point') or '').strip()
                if not mount_point:
                    continue
                if backup_disk and str(pool_id) == backup_disk and not os.path.ismount(mount_point):
                    continue   # the backup disk is unplugged most of the time; it has its own warning
                pool_name = str((pool_data or {}).get('name') or pool_id)
                if not os.path.ismount(mount_point):
                    alerts.append(_build_alert_item(
                        alert_id=f'pool-{pool_id}-unmounted',
                        severity='critical',
                        title='Pool is not mounted',
                        message=f'Pool "{pool_name}" is configured but not mounted.',
                        route='storage.html',
                        action_label='Open Storage'
                    ))
                    continue
                try:
                    pool_percent = float(psutil.disk_usage(mount_point).percent)
                    if pool_percent >= ALERT_THRESHOLDS['pool_warning']:
                        full = pool_percent >= ALERT_THRESHOLDS['pool_critical']
                        state = 'full' if full else 'almost full'
                        alerts.append(_build_alert_item(
                            alert_id=f'pool-{pool_id}-{"critical" if full else "warning"}',
                            severity='critical' if full else 'warning',
                            title=f'Pool "{pool_name}" is {state}',
                            message=(f'{pool_percent:.0f}% is used. Files already saved are safe. '
                                     'Delete old restore points or big folders, or add a disk.'),
                            route=f'storage.html#space={pool_id}',
                            action_label='Free up space'
                        ))
                except Exception as e:  # noqa: BLE001 - one failing probe must not hide the other alerts
                    _probe_failed(e)
    except Exception as e:  # noqa: BLE001 - one failing probe must not hide the other alerts
        _probe_failed(e)

    # Results of the last data check per pool (recorded by health_checks; no
    # btrfs call here, so the alert poll stays cheap).
    try:
        import health_checks
        pools_state = load_pools_state()
        pools_state = pools_state if isinstance(pools_state, dict) else {}
        for pool_id, result in health_checks.last_results().items():
            if pool_id not in pools_state or not isinstance(result, dict):
                continue
            pool_name = str((pools_state.get(pool_id) or {}).get('name') or pool_id)
            uncorrectable = result.get('uncorrectable') or 0
            errors = result.get('errors') or 0
            if uncorrectable:
                alerts.append(_build_alert_item(
                    alert_id=f'pool-{pool_id}-scrub-damaged',
                    severity='critical',
                    title='The data check found damaged files',
                    message=(f'{uncorrectable} block(s) in "{pool_name}" could not be repaired. '
                             'Restore the affected files from a backup and look at the disks.'),
                    route=f'storage.html#pool={pool_id}',
                    action_label='Open pool'
                ))
            elif errors:
                alerts.append(_build_alert_item(
                    alert_id=f'pool-{pool_id}-scrub-repaired',
                    severity='warning',
                    title='A disk returned bad data',
                    message=(f'The data check repaired {errors} problem(s) in "{pool_name}" from the '
                             'other copy. This often means a disk is wearing out.'),
                    route=f'storage.html#pool={pool_id}',
                    action_label='Open pool'
                ))
    except Exception as e:  # noqa: BLE001 - one failing probe must not hide the other alerts
        _probe_failed(e)

    # What the disks themselves report (recorded at night by the self-test
    # scheduler, so no disk is woken up here).
    try:
        import health_checks
        for key, record in health_checks.smart_records().items():
            problem = health_checks.smart_problems(record) if isinstance(record, dict) else None
            revision = _note_smart_problem(key, record, problem)
            if not problem:
                continue
            label = str(record.get('model') or '').strip()
            title = ' '.join(x for x in ('Disk', label, 'needs attention' if problem['severity'] == 'warning' else 'is failing') if x)
            item = _build_alert_item(
                alert_id=f'disk-{key}-smart',
                severity=problem['severity'],
                title=title,
                message=problem['text'],
                route='storage.html#disks',
                action_label='Open disks'
            )
            item['revision'] = f"{problem['severity']}:{revision}"
            alerts.append(item)
            if health_checks.claim_error_notice(f"smart-{problem['severity']}:{key}", revision):
                push_notification(severity=problem['severity'], title=title, message=problem['text'], source='storage',
                                  link='storage.html#disks',
                                  fingerprint=f"disk-smart-{key}-{problem['severity']}-{revision}")
    except Exception as e:  # noqa: BLE001 - one failing probe must not hide the other alerts
        _probe_failed(e)

    # Read and write errors btrfs counted per disk, also when the disk itself
    # still says it is fine.
    try:
        _add_disk_error_alerts(alerts, live_pools)
    except Exception as e:  # noqa: BLE001 - one failing probe must not hide the other alerts
        _probe_failed(e)

    # The backup disk has not had a copy for a week (it was not connected).
    try:
        from app_services import backup_copier
        copy = backup_copier.status()
        if copy.get('enabled') and copy.get('stale'):
            alerts.append(_build_alert_item(
                alert_id='backup-disk-stale', severity='warning',
                title='Connect your backup disk',
                message=(f'"{copy.get("pool_name")}" has not had a copy of your restore points for a week. '
                         'Connect it; the copy starts on its own.'),
                route='backup.html', action_label='Open Backup'))
    except Exception as e:  # noqa: BLE001 - one failing probe must not hide the other alerts
        _probe_failed(e)

    # Shares (personal folders) close to their space limit.
    try:
        import platform
        if platform.system() == 'Linux':
            import share_quota
            from common import CMD, run_sudo_command
            from shares_manager import load_shares_state
            for alert_id, severity, title, message, route in share_quota.limit_alerts(
                    load_shares_state().values(),
                    lambda path: share_quota.read_usage(path, run_sudo_command, CMD['BTRFS'])):
                alerts.append(_build_alert_item(alert_id=alert_id, severity=severity, title=title,
                                                message=message, route=route, action_label='Open shares'))
    except Exception as e:  # noqa: BLE001 - one failing probe must not hide the other alerts
        _probe_failed(e)

    alerts.sort(key=lambda item: (
        ALERT_SEVERITY_PRIORITY.get(str(item.get('severity', 'info')).lower(), 9),
        str(item.get('title', ''))
    ))
    return alerts


def _build_alert_summary(alerts):
    summary = {'critical': 0, 'warning': 0, 'info': 0, 'total': 0}
    for item in alerts:
        sev = str(item.get('severity', 'info')).lower()
        if sev not in summary:
            continue
        summary[sev] += 1
        summary['total'] += 1
    return summary


# ── Notification feed ──────────────────────────────────────────────────────────

def _load_notifications_raw():
    try:
        if os.path.exists(NOTIFICATIONS_STATE_FILE):
            with open(NOTIFICATIONS_STATE_FILE) as f:
                data = json.load(f)
                if isinstance(data, list):
                    return data
    except (OSError, ValueError) as e:
        print(f"Error loading notifications: {e}")
    return []


def _save_notifications_raw(notifications):
    try:
        ensure_directories()
        with open(NOTIFICATIONS_STATE_FILE, 'w') as f:
            json.dump(notifications, f, indent=2)
    except (OSError, TypeError, ValueError) as e:
        print(f"Error saving notifications: {e}")


def _prune_expired(notifications, now=None):
    """Drop entries that are too old to matter. Entries without a readable
    timestamp are kept, so a malformed file never silently loses alerts."""
    now = now or _utc_now()
    kept = []
    for entry in notifications:
        if not isinstance(entry, dict):
            continue
        ts = _parse_iso(entry.get('ts'))
        if ts is None:
            kept.append(entry)
            continue
        if ts.tzinfo is None:
            ts = ts.replace(tzinfo=now.tzinfo)
        age_days = (now - ts).total_seconds() / 86400
        if age_days > NOTIFICATIONS_MAX_AGE_DAYS:
            continue
        if (entry.get('read') or entry.get('dismissed')) and age_days > NOTIFICATIONS_READ_TTL_DAYS:
            continue
        kept.append(entry)
    return kept


def load_notifications():
    with _notifications_lock:
        notifications = _load_notifications_raw()
        pruned = _prune_expired(notifications)
        if len(pruned) != len(notifications):
            _save_notifications_raw(pruned)
        return pruned


def push_notification(severity, title, message, source='system', dismissible=True, link=None, fingerprint=None):
    """Create a persisted notification feed entry. Returns the created entry.

    `fingerprint`, if given, dedupes against the most recent unread entry with the
    same fingerprint so repeated polling (e.g. degraded pool checks) does not spam
    the feed every refresh cycle.
    """
    severity = str(severity or 'info').lower()
    if severity not in ALERT_SEVERITY_PRIORITY:
        severity = 'info'

    with _notifications_lock:
        notifications = _prune_expired(_load_notifications_raw())

        if fingerprint:
            for existing in notifications:
                if existing.get('fingerprint') == fingerprint and not existing.get('dismissed'):
                    return existing

        entry = {
            'id': uuid.uuid4().hex,
            'ts': _now_iso(),
            'severity': severity,
            'title': str(title or ''),
            'message': str(message or ''),
            'source': str(source or 'system'),
            'read': False,
            'dismissed': False,
            'dismissible': bool(dismissible),
            'link': link,
            'fingerprint': fingerprint,
        }
        notifications.insert(0, entry)
        notifications = notifications[:NOTIFICATIONS_MAX_ENTRIES]
        _save_notifications_raw(notifications)
        return entry


def mark_notification_read(notification_id):
    with _notifications_lock:
        notifications = _load_notifications_raw()
        found = False
        for entry in notifications:
            if entry.get('id') == notification_id:
                entry['read'] = True
                found = True
                break
        if found:
            _save_notifications_raw(notifications)
        return found


def mark_notification_dismissed(notification_id):
    with _notifications_lock:
        notifications = _load_notifications_raw()
        found = False
        for entry in notifications:
            if entry.get('id') == notification_id:
                entry['read'] = True
                entry['dismissed'] = True
                found = True
                break
        if found:
            _save_notifications_raw(notifications)
        return found


def mark_all_notifications_read():
    with _notifications_lock:
        notifications = _load_notifications_raw()
        for entry in notifications:
            entry['read'] = True
        _save_notifications_raw(notifications)
        return len(notifications)


def get_notifications_feed(limit=200):
    notifications = load_notifications()
    visible = [n for n in notifications if not n.get('dismissed')]
    unread_count = sum(1 for n in visible if not n.get('read'))
    return {
        'notifications': visible[:limit],
        'unread_count': unread_count,
    }
