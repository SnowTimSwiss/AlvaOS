#!/usr/bin/env python3
"""System information, alerts, notifications, time, power, network, SSH, logs, watchdog."""

# ── Standard library ──────────────────────────────────────────────────────────
import os
import pwd
from typing import Any
import platform
import re
import socket
import subprocess
from datetime import datetime, timedelta

# ── Third-party ───────────────────────────────────────────────────────────────
import psutil
from flask import Blueprint, jsonify, request

# ── AlvaOS managers ───────────────────────────────────────────────────────────
import health_checks
import monitor_history
from common import (
    CMD, PRIV_HELPER, run_sudo_command, build_privileged_cmd, is_root_user,
    _utc_now, _now_iso, _parse_iso,
    _safe_int,
)
from auth_manager import (
    require_auth,
    require_csrf_token,
)
from storage_manager import (
    load_pools_state,
)
from alerts_manager import (
    load_alerts_state,
    save_alerts_state, _collect_system_alerts,
    _build_alert_summary,
    _is_pairing_active,
    _clear_pairing_state, _clear_telegram_chat_binding, _alert_settings_public_payload,
    _telegram_api_call,
    _generate_pairing_code, mark_notification_read,
    mark_notification_dismissed, mark_all_notifications_read, get_notifications_feed,
)

from api_auth import is_valid_timezone
from app_services import (
    VERSION, watchdog_manager, power_ups_manager,
)

bp = Blueprint('system', __name__)

def _io_counters():
    """Bytes moved over the network and to/from disks since boot."""
    info: dict = {'net_bytes_sent': None, 'net_bytes_recv': None,
            'disk_read_bytes': None, 'disk_write_bytes': None}
    try:
        net = psutil.net_io_counters(pernic=True) or {}
        sent = recv = 0
        for name, counters in net.items():
            # Loopback and container bridges are internal traffic, not the LAN.
            if name == 'lo' or name.startswith(('docker', 'veth', 'br-')):
                continue
            sent += counters.bytes_sent
            recv += counters.bytes_recv
        info['net_bytes_sent'] = sent
        info['net_bytes_recv'] = recv
    except Exception:  # noqa: BLE001 - network counters are optional, system info must render without them
        pass
    try:
        disk = psutil.disk_io_counters()
        if disk is not None:
            info['disk_read_bytes'] = disk.read_bytes
            info['disk_write_bytes'] = disk.write_bytes
    except Exception:  # noqa: BLE001 - disk counters are optional, system info must render without them
        pass
    return info


@bp.route('/api/v1/system/history', methods=['GET'])
@require_auth(require_admin=True)
def get_system_history():
    """Load and temperature of the last hours (the Monitoring page)."""
    return jsonify({'success': True, 'interval': monitor_history.INTERVAL_SECONDS,
                    'samples': monitor_history.samples()})


@bp.route('/api/v1/system/disk-temps', methods=['GET'])
@require_auth(require_admin=True)
def get_disk_temperatures():
    """Disk temperatures for the Monitoring page, without waking sleeping disks."""
    from api_storage import _read_smart
    from storage_manager import read_block_devices
    try:
        devices = read_block_devices() if platform.system() == 'Linux' else []
    except Exception as e:  # noqa: BLE001 - no disk list is no temperatures, not a broken page
        print(f'Warning: disk list for temperatures failed: {e}')
        devices = []
    return jsonify({'success': True, 'disks': monitor_history.disk_temperatures(devices, _read_smart)})


@bp.route('/api/v1/system/info', methods=['GET'])
@require_auth
def get_system_info():
    """Get comprehensive system information"""

    # CPU Information
    cpu_freq = psutil.cpu_freq()
    cpu_model = platform.processor() or "Unknown"
    cpu_temp = None
    try:
        if platform.system() == 'Linux' and os.path.exists('/proc/cpuinfo'):
            with open('/proc/cpuinfo') as f:
                for line in f:
                    if line.lower().startswith('model name'):
                        cpu_model = line.split(':', 1)[1].strip()
                        break
    except (OSError, ValueError, IndexError):
        pass
    try:
        temps = psutil.sensors_temperatures() if hasattr(psutil, 'sensors_temperatures') else {}
        # Prefer common sensor keys when available
        for key in ('coretemp', 'k10temp', 'cpu-thermal', 'soc_thermal'):
            if key in temps and temps[key]:
                cpu_temp = temps[key][0].current
                break
        if cpu_temp is None:
            # Fallback to first available temperature
            for entries in temps.values():
                if entries:
                    cpu_temp = entries[0].current
                    break
    except Exception:  # noqa: BLE001 - temperature sensors are optional and differ per machine
        pass
    cpu_info = {
        'cores': psutil.cpu_count(logical=False),
        'threads': psutil.cpu_count(logical=True),
        'usage_percent': psutil.cpu_percent(interval=1),
        'frequency_mhz': round(cpu_freq.current, 2) if cpu_freq else 0,
        'model': cpu_model,
        'temperature_c': round(cpu_temp, 1) if isinstance(cpu_temp, (int, float)) else None,
    }

    # Memory Information
    mem = psutil.virtual_memory()
    memory_info = {
        'total_gb': round(mem.total / (1024**3), 2),
        'used_gb': round(mem.used / (1024**3), 2),
        'available_gb': round(mem.available / (1024**3), 2),
        'percent': mem.percent,
    }

    # Disk Information
    disk = psutil.disk_usage('/')
    disk_info = {
        'total_gb': round(disk.total / (1024**3), 2),
        'used_gb': round(disk.used / (1024**3), 2),
        'free_gb': round(disk.free / (1024**3), 2),
        'percent': disk.percent,
    }

    # Pool-based storage information (for dashboard breakdown)
    pool_storage_info = []
    try:
        pools_state = load_pools_state()
        checks = health_checks.last_results()
        import backup_copy
        backup_disk = backup_copy.backup_disk_pool()
        for pool_id, pool_data in pools_state.items():
            mount_point = pool_data.get('mount_point')
            if not mount_point:
                continue

            pool_entry = {
                'id': pool_id,
                'name': pool_data.get('name', pool_id),
                'mount_point': mount_point,
                'mounted': bool(os.path.ismount(mount_point)),
                'is_backup_disk': bool(backup_disk) and str(pool_id) == backup_disk,
            }
            check = checks.get(str(pool_id))
            if isinstance(check, dict):
                pool_entry['last_check'] = check

            if pool_entry['mounted']:
                try:
                    pool_usage = psutil.disk_usage(mount_point)
                    pool_entry.update({
                        'total_gb': round(pool_usage.total / (1024**3), 2),
                        'used_gb': round(pool_usage.used / (1024**3), 2),
                        'free_gb': round(pool_usage.free / (1024**3), 2),
                        'percent': pool_usage.percent,
                    })
                except OSError as pool_usage_error:
                    pool_entry['error'] = str(pool_usage_error)
            else:
                pool_entry['error'] = 'Pool is not mounted'

            pool_storage_info.append(pool_entry)
    except Exception:  # noqa: BLE001 - pool details are optional, system info must render without them
        pass

    # Network Information
    hostname = 'unknown'
    try:
        if platform.system() == 'Linux':
            res = subprocess.run([CMD['HOSTNAMECTL'], 'hostname'], capture_output=True, text=True, timeout=2)
            if res.returncode == 0:
                hostname = res.stdout.strip()
            else:
                hostname = socket.gethostname() or 'unknown'
        else:
            hostname = socket.gethostname() or 'unknown'
    except (OSError, subprocess.SubprocessError):
        hostname = 'unknown'

    ip_address = '127.0.0.1'

    try:
        # Better IP detection: find first non-loopback IPv4
        addrs = psutil.net_if_addrs()
        for iface, iface_addrs in addrs.items():
            if iface.startswith('lo'):
                continue
            for addr in iface_addrs:
                if addr.family == socket.AF_INET:
                    ip_address = addr.address
                    break
            if ip_address != '127.0.0.1':
                break
    except Exception:  # noqa: BLE001 - IP lookup is optional, the page falls back to 127.0.0.1
        pass

    network_info = {
        'hostname': hostname,
        'ip_address': ip_address,
    }

    # Cumulative counters; the dashboard turns two samples into a rate, so the
    # backend never has to sleep or keep state between requests.
    io_info = _io_counters()

    # System Information
    boot_time = datetime.fromtimestamp(psutil.boot_time())
    uptime_seconds = (datetime.now() - boot_time).total_seconds()

    system_info = {
        'os': platform.system(),
        'os_version': platform.release(),
        'architecture': platform.machine(),
        'python_version': platform.python_version(),
        'uptime_hours': round(uptime_seconds / 3600, 1),
        'boot_time': boot_time.strftime('%Y-%m-%d %H:%M:%S'),
        'effective_user': os.getenv('USER') or os.getenv('USERNAME') or 'unknown',
        'is_root': is_root_user(),
    }

    return jsonify({
        'version': VERSION,
        'timestamp': datetime.now().isoformat(),
        'cpu': cpu_info,
        'memory': memory_info,
        'disk': disk_info,
        'storage_pools': pool_storage_info,
        'network': network_info,
        'io': io_info,
        'system': system_info,
    })

@bp.route('/api/v1/alerts', methods=['GET'])
@require_auth
def get_alerts():
    alerts = _collect_system_alerts()
    summary = _build_alert_summary(alerts)
    # Telegram and email are sent by alert_delivery in the background, so they
    # also arrive when nobody has this page open.
    return jsonify({
        'alerts': alerts,
        'summary': summary,
        'generated_at': _now_iso(),
    })

@bp.route('/api/v1/notifications', methods=['GET'])
@require_auth
def api_get_notifications():
    return jsonify(get_notifications_feed())

@bp.route('/api/v1/notifications/<notification_id>/read', methods=['POST'])
@require_auth
def api_mark_notification_read(notification_id):
    found = mark_notification_read(notification_id)
    if not found:
        return jsonify({'error': 'Notification not found'}), 404
    return jsonify({'success': True})

@bp.route('/api/v1/notifications/<notification_id>/dismiss', methods=['POST'])
@require_auth
def api_dismiss_notification(notification_id):
    found = mark_notification_dismissed(notification_id)
    if not found:
        return jsonify({'error': 'Notification not found'}), 404
    return jsonify({'success': True})

@bp.route('/api/v1/notifications/read-all', methods=['POST'])
@require_auth
def api_mark_all_notifications_read():
    count = mark_all_notifications_read()
    return jsonify({'success': True, 'count': count})

@bp.route('/api/v1/alerts/settings', methods=['GET', 'POST'])
@require_auth(require_admin=True)
def alerts_settings():
    state = load_alerts_state()

    if request.method == 'GET':
        return jsonify({
            'success': True,
            'settings': _alert_settings_public_payload(state)
        })

    payload = request.get_json(silent=True) or {}
    telegram_payload = payload.get('telegram')
    if telegram_payload is None:
        telegram_payload = payload
    if not isinstance(telegram_payload, dict):
        return jsonify({'error': 'Invalid payload'}), 400

    telegram = state.get('telegram', {})
    for flag in ('enabled', 'clear_pairing'):
        if flag in telegram_payload and not isinstance(telegram_payload[flag], bool):
            return jsonify({'error': f'{flag} must be true or false'}), 400
    if 'enabled' in telegram_payload:
        telegram['enabled'] = telegram_payload['enabled']

    if 'bot_token' in telegram_payload:
        bot_token = str(telegram_payload.get('bot_token') or '').strip()
        previous_token = str(telegram.get('bot_token') or '').strip()
        telegram['bot_token'] = bot_token

        if not bot_token:
            _clear_telegram_chat_binding(state)
            _clear_pairing_state(state)
            state['delivery']['last_critical_fingerprint'] = ''
        elif previous_token and previous_token != bot_token:
            _clear_telegram_chat_binding(state)
            _clear_pairing_state(state)
            telegram['last_update_id'] = 0
            state['delivery']['last_critical_fingerprint'] = ''

    if telegram_payload.get('clear_pairing'):
        _clear_telegram_chat_binding(state)
        _clear_pairing_state(state)
        state['delivery']['last_critical_fingerprint'] = ''

    state['telegram'] = telegram
    saved = save_alerts_state(state)

    return jsonify({
        'success': True,
        'settings': _alert_settings_public_payload(saved)
    })

@bp.route('/api/v1/alerts/email', methods=['GET', 'POST'])
@require_auth(require_admin=True)
def alerts_email():
    """Email for problems and the weekly report. The password is never sent back."""
    import alert_delivery
    state = alert_delivery.load_state()
    if request.method == 'POST':
        payload = request.get_json(silent=True) or {}
        if isinstance(payload.get('report'), dict) and 'weekly' in payload['report']:
            if not isinstance(payload['report']['weekly'], bool):
                return jsonify({'error': 'weekly must be true or false'}), 400
            state['report']['weekly'] = payload['report']['weekly']
        if isinstance(payload.get('email'), dict):
            email, problem = alert_delivery.apply_email_settings(state, payload['email'])
            if problem:
                return jsonify({'error': problem}), 400
            state['email'] = email
        state = alert_delivery.save_state(state)
    return jsonify({'success': True, **alert_delivery.public_settings(state)})


@bp.route('/api/v1/alerts/email/test', methods=['POST'])
@require_auth(require_admin=True)
def alerts_email_test():
    """Send a test email with what is typed in the dialog (saved password if none typed)."""
    import alert_delivery
    state = alert_delivery.load_state()
    payload = request.get_json(silent=True) or {}
    email, problem = alert_delivery.apply_email_settings(state, {**(payload.get('email') or {}), 'test': True})
    if problem:
        return jsonify({'error': problem}), 400
    ok, error = alert_delivery.send_email(
        email, 'AlvaOS test email',
        'This is a test from your NAS. If you can read this, AlvaOS can tell you about problems by email.')
    if not ok:
        return jsonify({'error': error}), 502
    return jsonify({'success': True, 'message': f'Sent to {email["recipient"]}. Check your inbox (and the spam folder).'})


@bp.route('/api/v1/alerts/telegram/pairing/start', methods=['POST'])
@require_auth(require_admin=True)
def start_telegram_pairing():
    state = load_alerts_state()
    token = str(state.get('telegram', {}).get('bot_token') or '').strip()
    if not token:
        return jsonify({'error': 'Configure and save a Telegram bot token first'}), 400

    expires_at = _utc_now() + timedelta(minutes=10)
    code = _generate_pairing_code(6)
    state['pairing'] = {
        'code': code,
        'started_at': _now_iso(),
        'expires_at': expires_at.isoformat(),
    }
    save_alerts_state(state)

    return jsonify({
        'success': True,
        'pairing': _alert_settings_public_payload(state).get('pairing', {}),
        'message': f'Send "/pair {code}" to your bot, then click "Check Pairing".'
    })

@bp.route('/api/v1/alerts/telegram/pairing/check', methods=['POST'])
@require_auth(require_admin=True)
def check_telegram_pairing():
    state = load_alerts_state()
    telegram = state.get('telegram', {})
    token = str(telegram.get('bot_token') or '').strip()
    if not token:
        return jsonify({'error': 'Telegram bot token is not configured'}), 400

    payload = request.get_json(silent=True) or {}
    expected_code = str(payload.get('code') or state.get('pairing', {}).get('code') or '').strip().upper()
    if not expected_code:
        return jsonify({'error': 'No active pairing code. Generate one first.'}), 400
    if not _is_pairing_active(state):
        _clear_pairing_state(state)
        save_alerts_state(state)
        return jsonify({'error': 'Pairing code expired. Generate a new one.'}), 400

    offset = _safe_int(telegram.get('last_update_id', 0), 0) + 1
    ok, error, updates = _telegram_api_call(
        token,
        'getUpdates',
        payload=None,
        params={
            'offset': offset,
            'limit': 100,
            'timeout': 0
        },
        timeout_sec=12
    )
    if not ok:
        return jsonify({'error': error}), 400

    if not isinstance(updates, list):
        updates = []

    max_update_id = _safe_int(telegram.get('last_update_id', 0), 0)
    started_at = _parse_iso(state.get('pairing', {}).get('started_at'))
    started_ts = int(started_at.timestamp()) if started_at else 0
    matched_chat = None

    for update in updates:
        update_id = _safe_int(update.get('update_id', 0), 0)
        if update_id > max_update_id:
            max_update_id = update_id

        message = update.get('message') or update.get('edited_message') or {}
        text = str(message.get('text') or '').strip()
        if not text:
            continue

        cmd = re.match(r'^/?pair(?:@\w+)?\s+([A-Za-z0-9]+)\s*$', text, flags=re.IGNORECASE)
        if not cmd:
            continue

        sent_code = str(cmd.group(1) or '').strip().upper()
        if sent_code != expected_code:
            continue

        msg_ts = _safe_int(message.get('date', 0), 0)
        if started_ts and msg_ts and msg_ts < (started_ts - 60):
            continue

        chat = message.get('chat') or {}
        chat_id = chat.get('id')
        if chat_id is None:
            continue

        chat_label = (
            str(chat.get('title') or '').strip()
            or str(chat.get('username') or '').strip()
            or (
                f"{str(chat.get('first_name') or '').strip()} {str(chat.get('last_name') or '').strip()}"
            ).strip()
            or str(chat_id)
        )

        matched_chat = {
            'id': str(chat_id),
            'label': chat_label,
        }
        break

    telegram['last_update_id'] = max_update_id
    state['telegram'] = telegram

    if matched_chat:
        state['telegram']['paired_chat_id'] = matched_chat['id']
        state['telegram']['paired_chat_label'] = matched_chat['label']
        state['telegram']['paired_at'] = _now_iso()
        _clear_pairing_state(state)
        save_alerts_state(state)
        return jsonify({
            'success': True,
            'paired': True,
            'settings': _alert_settings_public_payload(state),
            'message': f'Paired successfully with "{matched_chat["label"]}".'
        })

    save_alerts_state(state)
    return jsonify({
        'success': True,
        'paired': False,
        'settings': _alert_settings_public_payload(state),
        'message': 'No matching pairing message found yet. Send the pairing command in Telegram and retry.'
    })

@bp.route('/api/v1/alerts/telegram/test', methods=['POST'])
@require_auth(require_admin=True)
def test_telegram_alert_delivery():
    state = load_alerts_state()
    telegram = state.get('telegram', {})
    token = str(telegram.get('bot_token') or '').strip()
    chat_id = str(telegram.get('paired_chat_id') or '').strip()
    if not token:
        return jsonify({'error': 'Telegram bot token is not configured'}), 400
    if not chat_id:
        return jsonify({'error': 'Telegram bot is not paired'}), 400

    ok, error, _ = _telegram_api_call(
        token,
        'sendMessage',
        payload={
            'chat_id': chat_id,
            'text': f'AlvaOS test alert\nTime: {_utc_now().strftime("%Y-%m-%d %H:%M:%S UTC")}\nSeverity: critical',
            'disable_web_page_preview': True,
        },
        timeout_sec=12
    )
    if not ok:
        return jsonify({'error': error}), 400

    return jsonify({'success': True, 'message': 'Test alert sent to Telegram'})

@bp.route('/api/v1/alerts/telegram/unpair', methods=['POST'])
@require_auth(require_admin=True)
def unpair_telegram_alert_delivery():
    state = load_alerts_state()
    _clear_telegram_chat_binding(state)
    _clear_pairing_state(state)
    state['delivery']['last_critical_fingerprint'] = ''
    save_alerts_state(state)
    return jsonify({
        'success': True,
        'settings': _alert_settings_public_payload(state),
        'message': 'Telegram pairing removed'
    })

@bp.route('/api/v1/system/tls', methods=['GET'])
@require_auth
def tls_info():
    """The NAS's own HTTPS certificate: what it covers and its fingerprint."""
    import tls_manager
    return jsonify({'success': True, **tls_manager.info(), 'https_only': tls_manager.https_only()})


@bp.route('/api/v1/system/tls', methods=['POST'])
@require_auth(require_admin=True)
def tls_settings():
    """Turn "HTTPS only" on or off. On only from a page opened over HTTPS:
    then this device already trusts the NAS and nobody locks themselves out."""
    import tls_manager
    only = (request.get_json(silent=True) or {}).get('https_only')
    if not isinstance(only, bool):
        return jsonify({'error': 'https_only must be true or false'}), 400
    if only and not request.is_secure:
        return jsonify({'error': 'Open AlvaOS with https:// first; then this device already trusts the NAS.'}), 409
    tls_manager.set_https_only(only)
    return jsonify({'success': True, 'https_only': only})


@bp.route('/api/v1/system/tls/ca.crt', methods=['GET'])
def tls_authority():
    """The certificate of this NAS's own authority, to trust on a device.
    Public on purpose: it holds no secret, and a phone that wants to trust
    the NAS is not signed in yet."""
    import tls_manager
    from flask import Response
    try:
        with open(tls_manager.paths()['ca.crt'], 'rb') as f:
            data = f.read()
    except OSError:
        return jsonify({'error': 'HTTPS is not set up yet. Restart AlvaOS once.'}), 404
    host = socket.gethostname().split('.')[0] or 'alvaos'
    return Response(data, mimetype='application/x-x509-ca-cert',
                    headers={'Content-Disposition': f'attachment; filename="alvaos-{host}.crt"'})


@bp.route('/api/v1/system/time', methods=['GET', 'POST'])
@require_auth(require_admin=True)
def system_time():
    """Get or Set system time settings"""
    if request.method == 'GET':
        timezone = 'UTC'
        ntp_enabled = True

        if platform.system() == 'Linux':
            try:
                tz_result = subprocess.run([CMD['TIMEDATECTL'], 'show', '--property=Timezone', '--value'],
                                         capture_output=True, text=True)
                if tz_result.returncode == 0:
                    timezone = tz_result.stdout.strip()

                # Get NTP status
                ntp_result = subprocess.run([CMD['TIMEDATECTL'], 'show', '--property=NTP', '--value'],
                                          capture_output=True, text=True)
                if ntp_result.returncode == 0:
                    ntp_enabled = ntp_result.stdout.strip() == 'yes'
            except (OSError, subprocess.SubprocessError):
                pass

        return jsonify({
            'timezone': timezone,
            'ntp_enabled': ntp_enabled,
            'current_time': datetime.now().isoformat()
        })

    if request.method == 'POST':
        data = request.get_json(silent=True) or {}
        if platform.system() == 'Linux':
            try:
                warnings = []
                if 'timezone' in data:
                    if not is_valid_timezone(data['timezone']):
                        return jsonify({'error': 'Unknown time zone'}), 400
                    res, err = run_sudo_command([CMD['TIMEDATECTL'], 'set-timezone', data['timezone']])
                    if err:
                        raise Exception(err)
                if 'ntp' in data:
                    if not isinstance(data['ntp'], bool):
                        return jsonify({'error': 'ntp must be true or false'}), 400
                    ntp_val = 'true' if data['ntp'] else 'false'
                    res, err = run_sudo_command([CMD['TIMEDATECTL'], 'set-ntp', ntp_val])
                    if err:
                        warnings.append(err)

                if warnings:
                    return jsonify({
                        'success': True,
                        'message': 'Time settings updated with warnings',
                        'warnings': warnings
                    })

                return jsonify({'success': True, 'message': 'Time settings updated'})
            except Exception as e:  # noqa: BLE001 - any failure becomes a JSON error for the request
                return jsonify({'error': str(e)}), 500
        else:
            return jsonify({'error': 'Time settings can only be changed on the NAS itself (Linux).'}), 501

@bp.route('/api/v1/system/power', methods=['POST'])
@require_auth(require_admin=True)
@require_csrf_token
def system_power():
    """Handle Shutdown/Reboot"""
    data = request.get_json(silent=True) or {}
    action = str(data.get('action') or '').strip().lower()

    if action not in ['reboot', 'shutdown']:
        return jsonify({'error': 'Invalid action'}), 400

    if platform.system() == 'Linux':
        try:
            cmd_path = CMD['REBOOT'] if action == 'reboot' else CMD['POWEROFF']
            _res, err = run_sudo_command([cmd_path], timeout=15)
            if err:
                return jsonify({'error': f'Failed to {action}: {err}'}), 500
            return jsonify({'success': True, 'message': f'System {action} initiated'})
        except Exception as e:  # noqa: BLE001 - any failure becomes a JSON error for the request
            return jsonify({'error': f'Failed to {action}: {str(e)}'}), 500
    else:
        return jsonify({'success': False, 'message': f'System {action} not supported on {platform.system()}'}), 400

@bp.route('/api/v1/system/permissions/check', methods=['GET'])
@require_auth(require_admin=True)
def system_permissions_check():
    """Run a focused diagnostics check for backend privileged command execution."""
    report: dict[str, Any] = {
        'success': True,
        'platform': platform.system(),
        'sudoers': {},
        'sudo_rules': {},
        'privileged_commands': [],
        'errors': [],
    }

    sudoers_path = '/etc/sudoers.d/alvaos'
    sudoers_info: dict[str, Any] = {
        'path': sudoers_path,
        'exists': False,
        'owner_uid': None,
        'mode_octal': None,
        'valid_owner': False,
        'valid_mode': False,
    }
    try:
        if os.path.exists(sudoers_path):
            st = os.stat(sudoers_path)
            mode = st.st_mode & 0o777
            sudoers_info.update({
                'exists': True,
                'owner_uid': int(st.st_uid),
                'mode_octal': oct(mode),
                'valid_owner': int(st.st_uid) == 0,
                'valid_mode': mode == 0o440,
            })
    except OSError as e:
        report['errors'].append(f'Failed reading sudoers metadata: {e}')
    report['sudoers'] = sudoers_info

    if platform.system() != 'Linux':
        report['success'] = False
        report['errors'].append('Permission diagnostics are only supported on Linux.')
        return jsonify(report), 400

    sudo_list: dict[str, Any] = {'ok': False, 'required_rules': {}, 'error': ''}
    # The backend's only sudo rule is the privilege helper; everything else is
    # decided by priv_policy.py inside the helper.
    required_rules = [PRIV_HELPER]
    try:
        sudo_probe = subprocess.run(
            ['sudo', '-n', '-l'],
            capture_output=True,
            text=True,
            timeout=8,
            env={'LC_ALL': 'C'}
        )
        sudo_output = f"{sudo_probe.stdout or ''}\n{sudo_probe.stderr or ''}".strip()
        if sudo_probe.returncode == 0:
            sudo_list['ok'] = True
            for rule in required_rules:
                sudo_list['required_rules'][rule] = (rule in sudo_output)
        else:
            sudo_list['error'] = sudo_output or f"sudo -n -l failed (exit {sudo_probe.returncode})"
            for rule in required_rules:
                sudo_list['required_rules'][rule] = False
    except (OSError, subprocess.SubprocessError) as e:
        sudo_list['error'] = str(e)
        for rule in required_rules:
            sudo_list['required_rules'][rule] = False
    report['sudo_rules'] = sudo_list

    command_checks = [
        {'name': 'timedatectl', 'cmd': [CMD['TIMEDATECTL'], 'show', '--property=Timezone', '--value']},
        {'name': 'lsblk', 'cmd': [CMD['LSBLK'], '-dn', '-o', 'NAME']},
        {'name': 'df', 'cmd': [CMD['DF'], '-h', '/']},
        {'name': 'mountpoint', 'cmd': [CMD['MOUNTPOINT'], '/']},
    ]

    for item in command_checks:
        res, err = run_sudo_command(item['cmd'], timeout=10)
        check = {
            'name': item['name'],
            'command': ' '.join(item['cmd']),
            'ok': (err is None and res is not None and res.returncode == 0),
            'error': err,
        }
        report['privileged_commands'].append(check)

    if not sudoers_info.get('exists'):
        report['errors'].append('Missing /etc/sudoers.d/alvaos')
    if sudoers_info.get('exists') and not sudoers_info.get('valid_owner'):
        report['errors'].append('Invalid sudoers owner (expected root:root)')
    if sudoers_info.get('exists') and not sudoers_info.get('valid_mode'):
        report['errors'].append('Invalid sudoers mode (expected 440)')
    if not sudo_list.get('ok'):
        report['errors'].append('sudo -n -l failed')
    for rule, ok in (sudo_list.get('required_rules') or {}).items():
        if not ok:
            report['errors'].append(f'Missing sudo rule: {rule}')
    for check in report['privileged_commands']:
        if not check.get('ok'):
            report['errors'].append(f"Command check failed: {check.get('name')}")

    report['success'] = len(report['errors']) == 0
    status_code = 200 if report['success'] else 500
    return jsonify(report), status_code

@bp.route('/api/v1/system/power/ups', methods=['GET', 'POST'])
@require_auth(require_admin=True)
def system_power_ups():
    """Get or update battery UPS behavior (charge limit + low-battery shutdown)."""
    if request.method == 'GET':
        # Reading must not act: the monitor thread and the POST do the checks.
        status = power_ups_manager.get_live_status()
        return jsonify({
            'success': True,
            'settings': power_ups_manager.get_settings(),
            'status': status,
        })

    data = request.get_json(silent=True) or {}
    payload: dict[str, Any] = {}

    if 'enabled' in data:
        if not isinstance(data['enabled'], bool):
            return jsonify({'error': 'enabled must be true or false'}), 400
        payload['enabled'] = data['enabled']

    if 'charge_limit_percent' in data:
        try:
            payload['charge_limit_percent'] = int(data['charge_limit_percent'])
        except (TypeError, ValueError):
            return jsonify({'error': 'charge_limit_percent must be an integer'}), 400

    if 'shutdown_percent' in data:
        try:
            payload['shutdown_percent'] = int(data['shutdown_percent'])
        except (TypeError, ValueError):
            return jsonify({'error': 'shutdown_percent must be an integer'}), 400

    if 'monitor_interval_seconds' in data:
        try:
            payload['monitor_interval_seconds'] = int(data['monitor_interval_seconds'])
        except (TypeError, ValueError):
            return jsonify({'error': 'monitor_interval_seconds must be an integer'}), 400

    preview = power_ups_manager.get_settings().copy()
    preview.update(payload)
    if int(preview.get('shutdown_percent', 20)) >= int(preview.get('charge_limit_percent', 80)):
        return jsonify({'error': 'shutdown_percent must be lower than charge_limit_percent'}), 400

    saved = power_ups_manager.save_settings(payload)
    status = power_ups_manager.run_monitor_check()
    return jsonify({
        'success': True,
        'settings': saved,
        'status': status,
    })

@bp.route('/api/v1/system/network', methods=['GET'])
@require_auth
def get_network_details():
    """Get detailed network configuration"""
    hostname = "unknown"
    try:
        if platform.system() == 'Linux':
            res = subprocess.run([CMD['HOSTNAMECTL'], 'hostname'], capture_output=True, text=True, timeout=2)
            if res.returncode == 0:
                hostname = res.stdout.strip()
            else:
                hostname = socket.gethostname() or "unknown"
        else:
            hostname = socket.gethostname() or "unknown"
    except (OSError, subprocess.SubprocessError):
        pass

    ip_address = "127.0.0.1"
    interface = "lo"
    subnet_mask = "255.255.255.0"
    gateway = "N/A"
    dns_servers = []

    # Try to get real network information
    try:
        import psutil
        net_if_addrs = psutil.net_if_addrs()

        # Find the first non-loopback interface with an IPv4 address
        for iface_name, iface_addresses in net_if_addrs.items():
            if iface_name.startswith(('lo', 'docker', 'veth', 'br-')):
                continue

            for addr in iface_addresses:
                if addr.family == socket.AF_INET:  # IPv4
                    ip_address = addr.address
                    interface = iface_name
                    if addr.netmask:
                        subnet_mask = addr.netmask
                    break

            if ip_address != "127.0.0.1":
                break

        # Try to get gateway on Linux
        if platform.system() == 'Linux':
            try:
                result = subprocess.run([CMD['IP'], 'route', 'show', 'default'],
                                      capture_output=True, text=True, timeout=2)
                if result.returncode == 0 and result.stdout:
                    parts = result.stdout.split()
                    if len(parts) >= 3 and parts[0] == 'default':
                        gateway = parts[2]
            except (OSError, subprocess.SubprocessError):
                pass

            # Try to get DNS servers
            try:
                if os.path.exists('/etc/resolv.conf'):
                    with open('/etc/resolv.conf') as f:
                        for line in f:
                            if line.strip().startswith('nameserver'):
                                dns = line.split()[1]
                                if dns not in dns_servers:
                                    dns_servers.append(dns)
            except (OSError, IndexError):
                pass

        # Fallback DNS if none found
        if not dns_servers:
            dns_servers = ['1.1.1.1', '8.8.8.8']

    except Exception as e:  # noqa: BLE001 - the network page must render with fallback values
        print(f"Error getting network details: {e}")
        # Use fallback values

    return jsonify({
        'interface': interface,
        'hostname': hostname,
        'ip_address': ip_address,
        'subnet_mask': subnet_mask,
        'gateway': gateway,
        'dns': dns_servers
    })

SSH_CONFIG_FILE = '/etc/ssh/sshd_config.d/00-alvaos-security.conf'
# The admin keys only ever apply to root: sshd looks for
# /etc/ssh/alvaos-authorized-keys-<account>, and only the root one can be
# written. Everyone keeps their own ~/.ssh/authorized_keys.
SSH_ADMIN_KEYS_FILE = '/etc/ssh/alvaos-authorized-keys-root'
SSH_AUTHORIZED_KEYS = '.ssh/authorized_keys .ssh/authorized_keys2 /etc/ssh/alvaos-authorized-keys-%u'
_SSH_OLD_KEYS_FILE = '/etc/ssh/alvaos-admin-authorized-keys'   # before 2026-10-06, only read
_ED25519_KEY = re.compile(r'ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [A-Za-z0-9_.@+-]{1,64})?')


def _read_ssh_access_state():
    """Return the currently configured SSH access state."""
    state = {'enabled': False, 'permit_root_login': False, 'available': True,
             'port': 22, 'password_login': True, 'keys': []}
    if platform.system() != 'Linux':
        state['available'] = False
        return state
    try:
        res, err = run_sudo_command([CMD['CAT'], SSH_CONFIG_FILE])
        if err or not res or res.returncode != 0:
            return state
        for raw in (res.stdout or '').splitlines():
            line = raw.strip().lower()
            if line.startswith('permitrootlogin'):
                state['permit_root_login'] = line.split()[-1] == 'yes'
            elif line.startswith('port '):
                try:
                    state['port'] = int(line.split()[-1])
                except ValueError:
                    pass
            elif line.startswith('passwordauthentication '):
                state['password_login'] = line.split()[-1] == 'yes'
        # Root login is the only SSH account AlvaOS manages, so it is the switch.
        state['enabled'] = state['permit_root_login']
        for path in (SSH_ADMIN_KEYS_FILE, _SSH_OLD_KEYS_FILE):
            keys, key_err = run_sudo_command([CMD['CAT'], path])
            if not key_err and keys and keys.returncode == 0 and (keys.stdout or '').strip():
                state['keys'] = [line.strip() for line in keys.stdout.splitlines() if line.strip()]
                break
    except Exception as e:  # noqa: BLE001 - SSH status must render even if the config cannot be read
        print(f"Error reading SSH config: {e}")
    return state


def _ssh_config(enabled, port, password_login):
    return (
        '# AlvaOS Security Configuration\n'
        '# Managed by AlvaOS - Settings > Security\n'
        f'PermitRootLogin {"yes" if enabled else "no"}\n'
        f'Port {port}\n'
        f'PasswordAuthentication {"yes" if password_login else "no"}\n'
        'PubkeyAuthentication yes\n'
        f'AuthorizedKeysFile {SSH_AUTHORIZED_KEYS}\n'
        'PermitEmptyPasswords no\n'
    )


def _write_root_file(path, content):
    res, err = run_sudo_command([CMD['TEE'], path], timeout=10, input=content)
    if not err:
        return None
    return ((res.stderr or '').strip() if res else '') or err


@bp.route('/api/v1/system/services/restart', methods=['POST'])
@require_auth(require_admin=True)
def system_service_restart():
    """Restart one of the few services the assistant may propose (ai_assistant.RESTARTABLE)."""
    import ai_assistant
    service = str((request.get_json(silent=True) or {}).get('service') or '')
    if service not in ai_assistant.RESTARTABLE:
        return jsonify({'error': 'That service cannot be restarted from here.'}), 400
    unit = 'alvaos-files.service' if service == 'alvaos-files' else service
    result, error = run_sudo_command([CMD['SYSTEMCTL'], 'restart', unit], timeout=120)
    if error or result is None or result.returncode != 0:
        detail = error or ((result.stderr or result.stdout or '').strip() if result else '')
        return jsonify({'error': f'{ai_assistant.RESTARTABLE[service][0]} did not restart.', 'detail': detail}), 500
    return jsonify({'success': True, 'message': f'{ai_assistant.RESTARTABLE[service][0].capitalize()} restarted.'})


@bp.route('/api/v1/system/terminal', methods=['POST'])
@require_auth(require_admin=True)
def system_terminal():
    """A one-time ticket for a shell in the browser (admin_terminal.py)."""
    import admin_terminal
    ticket = admin_terminal.issue(request.headers.get('Authorization', '').strip())
    response = jsonify({'success': True, 'ticket': ticket, 'port': admin_terminal.PORT,
                        'tls_port': admin_terminal.TLS_PORT, 'user': pwd.getpwuid(os.getuid()).pw_name})
    response.headers['Cache-Control'] = 'no-store'
    return response


@bp.route('/api/v1/system/ssh', methods=['GET', 'POST'])
@require_auth(require_admin=True)
def system_ssh_access():
    """Read or change SSH remote access. Disabled by default; opt-in only."""
    if request.method == 'GET':
        return jsonify(_read_ssh_access_state())

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({'error': 'A JSON object is required'}), 400
    current = _read_ssh_access_state()
    enabled = data.get('enabled', current['enabled'])
    port = data.get('port', current['port'])
    password_login = data.get('password_login', current['password_login'])
    if not isinstance(enabled, bool) or not isinstance(password_login, bool):
        return jsonify({'error': 'enabled and password_login must be true or false'}), 400
    keys = data.get('keys', current['keys'])
    if isinstance(port, bool) or not isinstance(port, int) or not 1 <= port <= 65535:
        return jsonify({'error': 'Choose a port between 1 and 65535.'}), 400
    if not isinstance(keys, list) or len(keys) > 32 or any(
            not isinstance(k, str) or not _ED25519_KEY.fullmatch(k.strip()) for k in keys):
        return jsonify({'error': 'Add valid Ed25519 public keys, one per line.'}), 400
    keys = sorted({k.strip() for k in keys if k.strip()})
    # Root signs in with the admin password or an admin key; without both
    # nobody could sign in over SSH any more.
    if enabled and not password_login and not keys:
        return jsonify({'error': 'Add an admin public key before turning password sign-in off.'}), 400

    if platform.system() != 'Linux':
        return jsonify({'error': 'SSH access can only be changed on the NAS itself'}), 400

    old_config, _ = run_sudo_command([CMD['CAT'], SSH_CONFIG_FILE])
    old_keys, _ = run_sudo_command([CMD['CAT'], SSH_ADMIN_KEYS_FILE])
    old_config_text = old_config.stdout if old_config and old_config.returncode == 0 else None
    old_keys_text = old_keys.stdout if old_keys and old_keys.returncode == 0 else ''

    def put_back():
        if old_config_text is not None:
            _write_root_file(SSH_CONFIG_FILE, old_config_text)
        _write_root_file(SSH_ADMIN_KEYS_FILE, old_keys_text)

    err = _write_root_file(SSH_ADMIN_KEYS_FILE, ''.join(k + '\n' for k in keys))
    if err:
        return jsonify({'error': 'Could not update admin SSH keys.', 'detail': err}), 500
    err = _write_root_file(SSH_CONFIG_FILE, _ssh_config(enabled, port, password_login))
    if err:
        put_back()
        return jsonify({'error': 'Could not update the SSH configuration.', 'detail': err}), 500

    # Check the whole configuration before sshd reads it: a broken one would
    # keep SSH from starting at all. On failure the old files go back.
    res, err = run_sudo_command([CMD['SSHD'], '-t'], timeout=20)
    if err:
        put_back()
        detail = ((res.stderr or res.stdout or '') if res else '').strip() or err
        return jsonify({'error': 'SSH did not accept the new settings, so nothing was changed.',
                        'detail': detail[-500:]}), 400

    res, err = run_sudo_command([CMD['SYSTEMCTL'], 'reload', 'ssh'])
    if err:
        return jsonify({'error': 'SSH configuration saved, but the SSH service '
                                 'could not be reloaded.', 'detail': err}), 500

    return jsonify({'success': True, **_read_ssh_access_state()})


def replace_host_name(line, old, new):
    """Rename a host in one /etc/hosts line: whole names only, never
    localhost, and comments stay as they are."""
    body, hash_, comment = line.partition('#')
    fields = body.split()
    if len(fields) < 2 or not old or old == 'localhost':
        return line
    renamed = [fields[0]] + [new if name == old else (new + name[len(old):] if name.startswith(old + '.') else name)
                             for name in fields[1:]]
    if renamed == fields:
        return line
    return '\t'.join(renamed) + (f' {hash_}{comment}' if hash_ else '')


@bp.route('/api/v1/system/hostname', methods=['PUT'])
@require_auth(require_admin=True)
def set_hostname():
    """Set system hostname"""
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or 'hostname' not in data:
        return jsonify({'error': 'Hostname required'}), 400

    new_hostname = data['hostname']
    if not isinstance(new_hostname, str):
        return jsonify({'error': 'Invalid hostname format'}), 400

    # Validation: allow letters, digits, hyphens, and dots (for FQDNs like nas.home.local)
    if not re.fullmatch(r'[a-zA-Z0-9]([a-zA-Z0-9\-.]*[a-zA-Z0-9])?', new_hostname) or '..' in new_hostname or len(new_hostname) > 253:
        return jsonify({'error': 'Invalid hostname format'}), 400

    hosts_warning = ''
    if platform.system() == 'Linux':
        # 0. Capture old hostname BEFORE changing it
        old_hostname = socket.gethostname()

        # 1. Update hostname via hostnamectl
        res, err = run_sudo_command([CMD['HOSTNAMECTL'], 'set-hostname', new_hostname])
        if err:
             return jsonify({'error': f'Failed to set hostname: {err}'}), 500

        # 2. Update /etc/hosts to prevent "unable to resolve host" errors
        try:
            hosts_file = '/etc/hosts'

            res, err = run_sudo_command([CMD['CAT'], hosts_file])
            if res and res.returncode == 0:
                content = res.stdout

                # More robust replacement
                lines = content.splitlines()
                new_lines = []
                found_local_ip = False

                for line in lines:
                    if line.strip().startswith('127.0.1.1'):
                        new_lines.append(f'127.0.1.1\t{new_hostname}')
                        found_local_ip = True
                    else:
                        new_lines.append(replace_host_name(line, old_hostname, new_hostname))

                if not found_local_ip:
                    new_lines.append(f'127.0.1.1\t{new_hostname}')

                new_content = "\n".join(new_lines) + "\n"

                process = subprocess.Popen(
                    build_privileged_cmd([CMD['TEE'], hosts_file]),
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    env={'LC_ALL': 'C'}
                )
                _, tee_err = process.communicate(input=new_content)
                if process.returncode != 0:
                    hosts_warning = f'The name was set, but /etc/hosts could not be updated: {tee_err.strip()}'
        except Exception as e:  # noqa: BLE001 - the hosts file update is best effort, the hostname change goes on
            hosts_warning = f'The name was set, but /etc/hosts could not be updated: {e}'

    response = {'success': True, 'hostname': new_hostname}
    if hosts_warning:
        response['warning'] = hosts_warning
    return jsonify(response)

@bp.route('/api/v1/system/logs', methods=['GET'])
@require_auth
def get_system_logs():
    """Get system logs"""
    logs = []

    try:
        # Strategy 1: Read syslog file (traditional Linux)
        log_file = '/var/log/syslog'
        if os.path.exists(log_file):
            try:
                cmd = [CMD['TAIL'], '-n', '50', log_file]
                res, err = run_sudo_command(cmd)
                if res and res.returncode == 0:
                    logs = res.stdout.splitlines()
                    return jsonify({'logs': logs})
            except Exception as e:  # noqa: BLE001 - a failed syslog read falls through to journalctl
                print(f"Reading syslog failed: {e}")

        # Strategy 2: Use journalctl (systemd systems)
        try:
            cmd = [CMD['JOURNALCTL'], '-n', '50', '--no-pager', '--output=short']
            res, err = run_sudo_command(cmd)
            if res and res.returncode == 0:
                logs = res.stdout.splitlines()
                return jsonify({'logs': logs})
        except Exception:  # noqa: BLE001 - a failed journal read falls through to the placeholder line
            pass

        logs = [f"[{datetime.now().isoformat()}] Could not read system logs (no syslog or journal available)"]

    except Exception as e:  # noqa: BLE001 - log page returns the error as a line instead of failing
        logs = [f"Error fetching logs: {str(e)}"]

    return jsonify({'logs': logs})

# ── Watchdog Routes ──────────────────────────────────────────────────────────

@bp.route('/api/v1/watchdog/status', methods=['GET'])
@require_auth
def get_watchdog_status():
    """Return live service status and recent recovery log."""
    try:
        status = watchdog_manager.get_status()
        return jsonify({'success': True, **status})
    except Exception as e:  # noqa: BLE001 - any failure becomes a JSON error for the request
        return jsonify({'error': str(e)}), 500

@bp.route('/api/v1/watchdog/check', methods=['POST'])
@require_auth(require_admin=True)
def run_watchdog_check():
    """Trigger a manual health check with auto-restart for failing services."""
    try:
        result = watchdog_manager.run_check()
        return jsonify({'success': True, **result})
    except Exception as e:  # noqa: BLE001 - any failure becomes a JSON error for the request
        return jsonify({'error': str(e)}), 500
