#!/usr/bin/env python3
"""First-run setup, login, two-factor authentication and user management."""

# ── Standard library ──────────────────────────────────────────────────────────
import base64
import importlib
import io
import json
import os
import platform
import re
import secrets
import socket
import subprocess
import threading
import time
from datetime import datetime, timedelta

# ── Third-party ───────────────────────────────────────────────────────────────
from flask import Blueprint, jsonify, request

# ── AlvaOS managers ───────────────────────────────────────────────────────────
import passkeys
from common import (
    CMD, run_sudo_command, build_privileged_cmd, ensure_directories, _utc_now,
)
from auth_manager import (
    AUTH_FILE,
    SESSIONS, TEMP_2FA_TOKENS, TEMP_2FA_TTL_SECONDS,
    is_setup_complete, mark_setup_complete, write_auth_file,
    _create_session, _get_current_session, _purge_expired_sessions, describe_device, session_public_id,
    _destroy_session, _destroy_all_sessions, require_auth,
    _check_rate_limit, _reset_rate_limit,
    totp_locked_seconds, record_totp_failure, reset_totp_failures,
    list_sessions, revoke_session_by_id, revoke_other_sessions,
    record_signin, record_failed_signin,
)
from password_utils import hash_password, verify_password
from shares_manager import (
    is_valid_username, system_user_exists, sync_samba_password,
    reconcile_samba_guest_settings, apply_smb_permissions_to_fs,
    render_smb_share_config, update_samba_share_section,
    load_shares_state, save_shares_state,
)

from app_services import VERSION

try:
    import pyotp
    import qrcode
    import qrcode.image.pil
    TOTP_AVAILABLE = True
except ImportError:
    TOTP_AVAILABLE = False
    print("Warning: pyotp/qrcode not installed. 2FA will be unavailable.")

bp = Blueprint('auth', __name__)

# ── Users state ───────────────────────────────────────────────────────────────
USERS_STATE_FILE = '/var/lib/alvaos/users.json'

def load_users_state():
    try:
        if os.path.exists(USERS_STATE_FILE):
            with open(USERS_STATE_FILE) as f:
                return json.load(f)
    except (OSError, ValueError) as e:
        print(f"Error loading users state: {e}")
    return {}

def save_users_state(state):
    """Owner-only and in one piece (it holds the share users' password hashes).
    Raises when it cannot be written, so a route does not report success."""
    ensure_directories()
    tmp = f'{USERS_STATE_FILE}.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        os.fchmod(f.fileno(), 0o600)
        json.dump(state, f, indent=2)
    os.replace(tmp, USERS_STATE_FILE)

# ── 2FA helpers ───────────────────────────────────────────────────────────────
# Wrong codes after the password before the sign-in has to start again.
TWO_FACTOR_MAX_TRIES = 5


def _load_totp_secret():
    try:
        with open(AUTH_FILE) as f:
            data = json.load(f)
        return data.get('totp_secret') or None
    except (OSError, ValueError, AttributeError):
        return None

def _save_totp_secret(secret):
    try:
        with open(AUTH_FILE) as f:
            data = json.load(f)
        if secret is None:
            data.pop('totp_secret', None)
        else:
            data['totp_secret'] = secret
        write_auth_file(data)
        return True
    except Exception as e:  # noqa: BLE001 - a failed save is reported to the caller as False
        print(f"Error saving TOTP secret: {e}")
        return False

def _verify_totp(secret, code):
    if not TOTP_AVAILABLE or not secret or not code:
        return False
    try:
        totp = pyotp.TOTP(secret)
        return totp.verify(str(code).strip(), valid_window=1)
    except Exception:  # noqa: BLE001 - any 2FA library error counts as a wrong code
        return False

_USED_CODES: dict[tuple[str, str], float] = {}
_USED_CODES_LOCK = threading.Lock()
CODE_LIFETIME = 100     # a code is accepted for about 90 seconds: it may not be used twice in that time


def _verify_totp_once(secret, code):
    """A code that is right and has not been used before (a code that was seen
    over a shoulder or in a log cannot be replayed within its lifetime)."""
    if not _verify_totp(secret, code):
        return False
    now = time.monotonic()
    key = (secret, str(code).strip())
    with _USED_CODES_LOCK:
        for old in [k for k, t in _USED_CODES.items() if now - t > CODE_LIFETIME]:
            del _USED_CODES[old]
        if key in _USED_CODES:
            return False
        _USED_CODES[key] = now
    return True


def _refresh_totp_runtime():
    global pyotp, qrcode, TOTP_AVAILABLE
    try:
        pyotp = importlib.import_module('pyotp')
        qrcode = importlib.import_module('qrcode')
        importlib.import_module('qrcode.image.pil')
        TOTP_AVAILABLE = True
        return True, None
    except Exception as e:  # noqa: BLE001 - a broken 2FA library must only switch 2FA off
        TOTP_AVAILABLE = False
        return False, str(e)


MAX_PASSWORD_LENGTH = 128


def password_problem(password):
    """Why a password cannot be used, or None. A line break would add a second
    account line to the chpasswd input."""
    if not isinstance(password, str):
        return 'Password must be text'
    if len(password) < 8:
        return 'Password must be at least 8 characters'
    if len(password) > MAX_PASSWORD_LENGTH:
        return f'Password must be at most {MAX_PASSWORD_LENGTH} characters'
    if any(c in password for c in '\n\r\0'):
        return 'Password must not contain line breaks'
    if any(ord(c) < 32 or ord(c) == 127 for c in password):
        # Typed into a terminal (su), these act as keys: Ctrl-C, Ctrl-D, erase...
        return 'Password must not contain control characters'
    try:
        password.encode('utf-8')
    except UnicodeEncodeError:
        return 'Password contains characters that cannot be stored'
    return None


TIMEZONE_RE = re.compile(r'^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2}$')
ZONEINFO_DIR = '/usr/share/zoneinfo'


def is_valid_timezone(value):
    """An IANA name like Europe/Zurich that exists on this system."""
    name = str(value or '')
    if not TIMEZONE_RE.match(name) or len(name) > 64:
        return False
    if platform.system() != 'Linux' or not os.path.isdir(ZONEINFO_DIR):
        return True
    return os.path.isfile(os.path.join(ZONEINFO_DIR, name))


@bp.route('/api/v1/setup/status', methods=['GET'])
def get_setup_status():
    """Check if initial setup is required"""
    complete = is_setup_complete()
    payload = {
        'setup_complete': complete,
        'version': VERSION
    }
    if not complete:
        # The setup wizard suggests the current name. It is announced on the
        # network anyway; after setup nothing extra is shown here.
        payload['hostname'] = socket.gethostname() or ''
    return jsonify(payload)

@bp.route('/api/v1/setup/complete', methods=['POST'])
def complete_setup():
    """Complete initial setup with root password change"""
    if is_setup_complete():
        return jsonify({'error': 'Setup already completed'}), 409

    try:
        data = request.get_json(silent=True)

        if not isinstance(data, dict) or 'password' not in data:
            return jsonify({'error': 'Password is required'}), 400

        password = data['password']

        problem = password_problem(password)
        if problem:
            return jsonify({'error': problem}), 400

        timezone_name = data.get('timezone')
        if timezone_name is not None and not is_valid_timezone(timezone_name):
            return jsonify({'error': 'Unknown time zone'}), 400

        # Change root password using subprocess with sudo
        try:
            process = subprocess.Popen(
                build_privileged_cmd([CMD['CHPASSWD']]),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                env={'LC_ALL': 'C'}
            )
            stdout, stderr = process.communicate(input=f'root:{password}\n', timeout=5)

            if process.returncode != 0:
                return jsonify({'error': f'Failed to set password: {stderr}'}), 500

        except subprocess.TimeoutExpired:
            return jsonify({'error': 'Password change timed out'}), 500
        except Exception as e:  # noqa: BLE001 - any failure becomes a JSON error for the request
            return jsonify({'error': f'Password change failed: {str(e)}'}), 500

        # SSH root login stays disabled after setup. It is opt-in through
        # System → Remote Access (/api/v1/system/ssh), so a fresh box never ends
        # up reachable over SSH without the admin explicitly asking for it.

        # Sync to Samba
        sync_samba_password('root', password)

        # Set Timezone if provided
        if timezone_name is not None and platform.system() == 'Linux':
            try:
                run_sudo_command([CMD['TIMEDATECTL'], 'set-timezone', timezone_name])
            except Exception as e:  # noqa: BLE001 - the timezone is optional during setup
                print(f"Warning: Could not set timezone during setup: {e}")

        # Mark setup as complete
        mark_setup_complete(password, VERSION)
        _drop_passkeys(passkeys.clear)

        # A freshly provisioned box must not carry any session from before it
        # had an owner.
        _destroy_all_sessions()

        # Auto-login for the setup session
        token = _create_session('root', role='admin')

        return jsonify({
            'success': True,
            'message': 'Setup completed successfully',
            'token': token,
            'csrf_token': SESSIONS.get(token, {}).get('csrf_token', '')
        })

    except Exception as e:  # noqa: BLE001 - any failure becomes a JSON error for the request
        return jsonify({'error': str(e)}), 500

@bp.route('/api/v1/auth/login', methods=['POST'])
def login():
    """Login with root password. Returns full token or temp_token when 2FA is required."""
    if not is_setup_complete():
        return jsonify({'error': 'Setup not complete'}), 400

    # Rate limiting
    client_ip = request.remote_addr or 'unknown'
    allowed, retry_after = _check_rate_limit(client_ip)
    if not allowed:
        resp = jsonify({'error': f'Too many login attempts. Try again in {retry_after}s.'})
        resp.headers['Retry-After'] = str(retry_after)
        return resp, 429

    data = request.get_json(silent=True)
    if not isinstance(data, dict) or 'password' not in data:
        return jsonify({'error': 'Password required'}), 400

    password = data['password']

    try:
        with open(AUTH_FILE) as f:
            auth_data = json.load(f)

        is_valid, needs_rehash = verify_password(password, auth_data)
        if not is_valid:
            record_failed_signin()
            return jsonify({'error': 'Invalid password'}), 401

        # Transparently upgrade legacy/weaker hashes on successful login,
        # preserving any existing fields such as the 2FA secret.
        if needs_rehash:
            try:
                auth_data.update(hash_password(password))
                write_auth_file(auth_data)
            except Exception as e:  # noqa: BLE001 - upgrading the hash is optional and must not block the sign-in
                print(f"Warning: could not upgrade password hash: {e}")

        # Check 2FA. With a second factor the IP limit stays until the code is
        # right too, otherwise a known password would give endless code guesses.
        totp_secret = auth_data.get('totp_secret')
        if not totp_secret:
            _reset_rate_limit(client_ip)
        if totp_secret:
            # Issue short-lived temp token; client must call /api/v1/auth/2fa/complete
            temp_token = secrets.token_hex(24)
            expires_at = (_utc_now() + timedelta(seconds=TEMP_2FA_TTL_SECONDS)).isoformat()
            TEMP_2FA_TOKENS[temp_token] = {'username': 'root', 'role': 'admin', 'expires_at': expires_at, 'ip': client_ip}
            return jsonify({'require_2fa': True, 'temp_token': temp_token})

        token = _create_session('root', role='admin')
        return jsonify({
            'token': token,
            'csrf_token': SESSIONS.get(token, {}).get('csrf_token', ''),
            'success': True,
            'last_signin': record_signin(),
        })

    except Exception as e:  # noqa: BLE001 - any failure becomes a generic sign-in error
        print(f"Login error: {e}")
        return jsonify({'error': 'Authentication failed'}), 500

@bp.route('/api/v1/auth/2fa/complete', methods=['POST'])
def complete_2fa_login():
    """Complete login by verifying a TOTP code against a temp token."""
    data = request.get_json() or {}
    temp_token = str(data.get('temp_token', '')).strip()
    code = str(data.get('code', '')).strip()

    if not temp_token or not code:
        return jsonify({'error': 'temp_token and code are required'}), 400

    client_ip = request.remote_addr or 'unknown'
    allowed, retry_after = _check_rate_limit(client_ip)
    if not allowed:
        resp = jsonify({'error': f'Too many login attempts. Try again in {retry_after}s.'})
        resp.headers['Retry-After'] = str(retry_after)
        return resp, 429

    _purge_expired_sessions()
    pending = TEMP_2FA_TOKENS.get(temp_token)
    if not pending:
        return jsonify({'error': 'Invalid or expired token'}), 401

    locked = totp_locked_seconds()
    if locked:
        resp = jsonify({'error': f'Too many wrong codes. Try again in {locked}s.'})
        resp.headers['Retry-After'] = str(locked)
        return resp, 429

    totp_secret = _load_totp_secret()
    if not totp_secret:
        return jsonify({'error': '2FA not configured on server'}), 400

    if not _verify_totp_once(totp_secret, code):
        record_failed_signin()
        record_totp_failure()
        pending['failures'] = pending.get('failures', 0) + 1
        if pending['failures'] >= TWO_FACTOR_MAX_TRIES:
            del TEMP_2FA_TOKENS[temp_token]
        return jsonify({'error': 'Invalid 2FA code'}), 401

    del TEMP_2FA_TOKENS[temp_token]
    reset_totp_failures()
    _reset_rate_limit(pending.get('ip') or client_ip)
    token = _create_session(pending['username'], role=pending.get('role', 'admin'))
    return jsonify({
        'token': token,
        'csrf_token': SESSIONS.get(token, {}).get('csrf_token', ''),
        'success': True,
        'last_signin': record_signin(),
    })

# ── Passkeys (passkeys.py) ────────────────────────────────────────────────────

PASSKEY_FAILED = 'That passkey did not work. Use your password instead.'


def _drop_passkeys(action, *args):
    """Removing passkeys never stops the change it belongs to; a passkey left
    over is also refused at sign-in (passkeys.password_tag)."""
    try:
        action(*args)
    except OSError as e:
        print(f'Warning: could not remove passkeys: {e}')


def _rate_limited():
    allowed, retry_after = _check_rate_limit(request.remote_addr or 'unknown')
    if allowed:
        return None
    resp = jsonify({'error': f'Too many login attempts. Try again in {retry_after}s.'})
    resp.headers['Retry-After'] = str(retry_after)
    return resp, 429


@bp.route('/api/v1/auth/passkey/status', methods=['GET'])
def passkey_status():
    """Whether the sign-in page may offer a passkey: only over HTTPS under the
    NAS's name, and only when the admin has one for that name."""
    return jsonify({'offer': passkeys.usable(passkeys.ADMIN, passkeys.context(request))})


@bp.route('/api/v1/auth/passkey/login/begin', methods=['POST'])
def passkey_login_begin():
    ctx = passkeys.context(request)
    if not is_setup_complete() or ctx is None or not passkeys.usable(passkeys.ADMIN, ctx):
        return jsonify({'error': 'Passkeys cannot be used here.'}), 404
    return jsonify({'options': passkeys.login_begin(passkeys.ADMIN, ctx, request.remote_addr or 'unknown')})


@bp.route('/api/v1/auth/passkey/login/finish', methods=['POST'])
def passkey_login_finish():
    """Signing in with a passkey that checked the person (fingerprint, face or
    PIN) counts as both factors: no code is asked for."""
    ctx = passkeys.context(request)
    if not is_setup_complete() or not ctx:
        return jsonify({'error': 'Passkeys cannot be used here.'}), 404
    refused = _rate_limited()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    try:
        passkeys.login_finish(passkeys.ADMIN, ctx, data.get('credential'))
    except passkeys.PasskeyError as e:
        print(f'Passkey sign-in refused: {e.reason}')
        record_failed_signin()
        return jsonify({'error': PASSKEY_FAILED}), 401
    except OSError as e:
        print(f'Passkey sign-in: {e}')
        return jsonify({'error': 'Authentication failed'}), 500
    _reset_rate_limit(request.remote_addr or 'unknown')
    token = _create_session('root', role='admin')
    return jsonify({'token': token, 'csrf_token': SESSIONS.get(token, {}).get('csrf_token', ''),
                    'success': True, 'last_signin': record_signin()})


@bp.route('/api/v1/auth/passkeys', methods=['GET'])
@require_auth(require_admin=True)
def list_passkeys():
    """The admin's passkeys, and whether this page can add one."""
    import tls_manager
    name = passkeys.rp_id()
    return jsonify({
        'available': passkeys.available(),
        'can_add': passkeys.context(request) is not None,
        'address': f'https://{name}:{tls_manager.PORTS["web"]}/' if name else '',
        'passkeys': passkeys.listing(passkeys.ADMIN),
        'anyone': bool(passkeys.records()),         # a rename ends people's passkeys too
    })


def _passkey_binding():
    return session_public_id(request.headers.get('Authorization', '').strip())


@bp.route('/api/v1/auth/passkeys/register/begin', methods=['POST'])
@require_auth(require_admin=True)
def passkey_register_begin():
    """Adding a passkey asks for the password (and 2FA code) again: a browser
    left open must not be enough to add a lasting way in."""
    ctx = passkeys.context(request)
    if not ctx:
        return jsonify({'error': 'Passkeys cannot be added here.'}), 400
    data = request.get_json(silent=True) or {}
    _, refused = _confirm_admin(data.get('password'), str(data.get('code') or '').strip())
    if refused:
        return refused
    try:
        options = passkeys.register_begin(passkeys.ADMIN, 'admin', ctx, _passkey_binding(),
                                          request.remote_addr or 'unknown')
    except passkeys.PasskeyError:
        return jsonify({'error': 'That is as many passkeys as one account can have. Remove one first.'}), 400
    except OSError as e:
        return jsonify({'error': f'It could not be saved: {e.strerror or e}'}), 500
    return jsonify({'options': options})


@bp.route('/api/v1/auth/passkeys/register/finish', methods=['POST'])
@require_auth(require_admin=True)
def passkey_register_finish():
    ctx = passkeys.context(request)
    if not ctx:
        return jsonify({'error': 'Passkeys cannot be added here.'}), 400
    data = request.get_json(silent=True) or {}
    name = str(data.get('name') or '').strip() or describe_device(request.headers.get('User-Agent', ''))
    try:
        record = passkeys.register_finish(passkeys.ADMIN, ctx, _passkey_binding(), data.get('credential'), name)
    except passkeys.PasskeyError as e:
        print(f'Passkey not added: {e.reason}')
        if e.reason == 'already_registered':
            return jsonify({'error': 'This passkey is already on the list.'}), 400
        return jsonify({'error': 'The passkey could not be added. Try again.'}), 400
    except OSError as e:
        return jsonify({'error': f'It could not be saved: {e.strerror or e}'}), 500
    _note_password_change('Passkey added', f'"{record["name"]}" can now sign in as admin.')
    return jsonify({'success': True})


@bp.route('/api/v1/auth/passkeys/<credential_id>/remove', methods=['POST'])
@require_auth(require_admin=True)
def passkey_remove(credential_id):
    data = request.get_json(silent=True) or {}
    _, refused = _confirm_admin(data.get('password'), str(data.get('code') or '').strip())
    if refused:
        return refused
    try:
        if not passkeys.remove(passkeys.ADMIN, credential_id):
            return jsonify({'error': 'This passkey is already gone.'}), 404
    except OSError as e:
        return jsonify({'error': f'It could not be saved: {e.strerror or e}'}), 500
    _note_password_change('Passkey removed', 'A passkey of the admin was removed.')
    return jsonify({'success': True})


@bp.route('/api/v1/auth/logout', methods=['POST'])
@require_auth
def logout():
    """Revoke the current session token.

    Sessions survive a backend restart, so clearing the browser's copy of the
    token is no longer enough to end a session - the server has to forget it.
    """
    token = request.headers.get('Authorization', '').strip()
    _destroy_session(token)
    import admin_terminal
    admin_terminal.drop_tickets(token)
    return jsonify({'success': True})

def _confirm_admin(password, code):
    """Ask for the admin password (and, with two-step sign-in, a fresh code)
    again, with the same limits as signing in. Returns (sign-in data, None)
    when both are right, else (None, (response, status))."""
    client_ip = request.remote_addr or 'unknown'
    allowed, retry_after = _check_rate_limit(client_ip)
    if not allowed:
        resp = jsonify({'error': f'Too many attempts. Try again in {retry_after}s.'})
        resp.headers['Retry-After'] = str(retry_after)
        return None, (resp, 429)
    try:
        with open(AUTH_FILE) as f:
            auth_data = json.load(f)
    except (OSError, ValueError):
        return None, (jsonify({'error': 'The password file could not be read.'}), 500)
    valid = isinstance(password, str) and bool(password) and verify_password(password, auth_data)[0]
    if not valid:
        record_failed_signin()
        return None, (jsonify({'error': 'The password is not right.'}), 403)
    totp_secret = auth_data.get('totp_secret')
    if totp_secret:
        locked = totp_locked_seconds()
        if locked:
            resp = jsonify({'error': f'Too many wrong codes. Try again in {locked}s.'})
            resp.headers['Retry-After'] = str(locked)
            return None, (resp, 429)
        if not code:
            return None, (jsonify({'error': 'Type the code from your authenticator app.', 'require_2fa': True}), 400)
        if not _verify_totp_once(totp_secret, code):
            record_failed_signin()
            record_totp_failure()
            return None, (jsonify({'error': 'The code is not right, or was used already. Wait for the next one.', 'require_2fa': True}), 403)
        reset_totp_failures()
    _reset_rate_limit(client_ip)
    return auth_data, None


_PASSWORD_CHANGE = threading.Lock()


def _set_root_password(password):
    """The system's root password, through the privilege helper. None when it
    worked, else a plain error text (never containing the password). (Not on
    other systems: nothing to set.)"""
    if platform.system() != 'Linux':
        return None
    process = None
    try:
        process = subprocess.Popen(
            build_privileged_cmd([CMD['CHPASSWD']]),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, env={'LC_ALL': 'C'},
        )
        _, stderr = process.communicate(input=f'root:{password}\n', timeout=10)
    except subprocess.TimeoutExpired:
        if process is not None:
            process.kill()
            process.communicate()
        return 'it took too long'
    except Exception as e:  # noqa: BLE001 - any failure becomes a JSON error for the request
        return (str(e) or 'it did not work').replace(password, '***')
    if process.returncode == 0:
        return None
    return (stderr or 'the system refused it').strip().replace(password, '***')


def _note_password_change(title, message, severity='info'):
    """A line in the notifications, as other settings changes leave. Never the password."""
    try:
        import alerts_manager
        alerts_manager.push_notification(severity, title, message, source='security')
    except Exception as e:  # noqa: BLE001 - the log is a courtesy; the change itself is done
        print(f'Warning: could not note the password change: {e}')


@bp.route('/api/v1/auth/password', methods=['POST'])
@require_auth(require_admin=True)
def change_admin_password():
    """Change the admin password. Asks for the current one (and the 2FA code
    when that is on) with the sign-in limits. Both places that hold the password
    change together: the system's root password (the terminal as administrator
    relies on it being the same) and the stored hash. If a later step fails the
    earlier ones are put back, so there is never a half-changed state; the error
    says plainly when even that did not work. Every other session is signed out;
    this one stays, so the person is not thrown out."""
    data = request.get_json(silent=True) or {}
    current = data.get('current_password')
    new = data.get('new_password')
    problem = password_problem(new)
    if problem:
        return jsonify({'error': f'The new password cannot be used: {problem.lower()}.'}), 400
    if new == current:
        return jsonify({'error': 'The new password is the same as the current one.'}), 400

    # One change at a time: two at once could leave root's password and the stored
    # hash on different passwords, and the second would check against a stale one.
    if not _PASSWORD_CHANGE.acquire(blocking=False):
        return jsonify({'error': 'Another password change is running. Try again in a moment.'}), 409
    try:
        return _change_admin_password(current, new, str(data.get('code') or '').strip(),
                                      data.get('remove_passkeys') is True)
    finally:
        _PASSWORD_CHANGE.release()


def _change_admin_password(current, new, code, remove_passkeys=False):
    auth_data, refused = _confirm_admin(current, code)
    if refused:
        resp, status = refused
        if status == 403 and not resp.get_json().get('require_2fa'):
            resp = jsonify({'error': 'The current password is not right.'})
        return resp, status

    failed = _set_root_password(new)
    if failed:
        return jsonify({'error': f'The password was not changed: {failed}'}), 500

    # Samba is best effort here, as in the setup (it may not be installed).
    if platform.system() == 'Linux':
        sync_samba_password('root', new)
    try:
        # Keep everything else in the file (the 2FA secret lives there too).
        write_auth_file({**auth_data, **hash_password(new)})
    except OSError as e:
        # Put the system password back, so both places keep the old password.
        undone = _set_root_password(current)
        if platform.system() == 'Linux':
            sync_samba_password('root', current)
        if undone:
            _note_password_change('Admin password may be out of step',
                                  'A password change failed half way and could not be undone. '
                                  'Sign in with the old password and change it again.', 'warning')
            return jsonify({'error': 'The password was not changed, but putting things back failed too. '
                                     'If the old password stops working, use the new one.'}), 500
        return jsonify({'error': f'The password was not changed: it could not be saved ({e.strerror or e}). '
                                 'Nothing was changed.'}), 500

    token = request.headers.get('Authorization', '').strip()
    signed_out = revoke_other_sessions(token)
    if remove_passkeys:
        _drop_passkeys(passkeys.remove_account, passkeys.ADMIN)
    import admin_terminal
    admin_terminal.drop_tickets()      # a ticket still holds the old password
    _note_password_change('Admin password changed',
                          f'Changed from a signed-in session. {signed_out} other session'
                          f'{"" if signed_out == 1 else "s"} signed out.')
    return jsonify({'success': True, 'signed_out': signed_out})


@bp.route('/api/v1/system/terminal/admin', methods=['POST'])
@require_auth(require_admin=True)
def admin_terminal_ticket():
    """A one-time ticket for a terminal as administrator (root). Being signed in
    is not enough: the admin password and, with two-step sign-in, a fresh code
    are asked again, with the same limits as signing in. The password goes with
    the ticket, in memory only, to answer `su` once (admin_terminal.py)."""
    data = request.get_json(silent=True) or {}
    password = data.get('password')
    import admin_terminal
    _, refused = _confirm_admin(password, str(data.get('code') or '').strip())
    if refused:
        return refused
    if not admin_terminal.typeable(password):
        return jsonify({'error': 'This password has characters a terminal cannot type for you. '
                                 'Change it in Settings first.'}), 400
    ticket = admin_terminal.issue(request.headers.get('Authorization', '').strip(), root_password=password)
    response = jsonify({'success': True, 'ticket': ticket, 'port': admin_terminal.PORT,
                        'tls_port': admin_terminal.TLS_PORT, 'user': 'root'})
    response.headers['Cache-Control'] = 'no-store'
    return response


@bp.route('/api/v1/auth/sessions', methods=['GET'])
@require_auth(require_admin=True)
def get_sessions():
    """Where AlvaOS is signed in: device, address, last use."""
    token = request.headers.get('Authorization', '').strip()
    return jsonify({'sessions': list_sessions(token)})


@bp.route('/api/v1/auth/sessions/<session_id>', methods=['DELETE'])
@require_auth(require_admin=True)
def delete_session(session_id):
    token = request.headers.get('Authorization', '').strip()
    outcome = revoke_session_by_id(session_id, keep_token=token)
    if outcome == 'current':
        return jsonify({'error': 'Use Log out to end this session.'}), 400
    if outcome == 'unknown':
        return jsonify({'error': 'This session has already ended.'}), 404
    return jsonify({'success': True})


@bp.route('/api/v1/auth/sessions/revoke-others', methods=['POST'])
@require_auth(require_admin=True)
def revoke_others():
    """Sign out everywhere else, e.g. after using a borrowed computer."""
    token = request.headers.get('Authorization', '').strip()
    return jsonify({'success': True, 'signed_out': revoke_other_sessions(token)})


@bp.route('/api/v1/auth/2fa/status', methods=['GET'])
@require_auth
def get_2fa_status():
    """Return whether 2FA is currently enabled."""
    secret = _load_totp_secret()
    return jsonify({'enabled': bool(secret), 'totp_available': TOTP_AVAILABLE})

@bp.route('/api/v1/auth/csrf-token', methods=['GET'])
@require_auth
def get_csrf_token():
    """Return the CSRF token for the current session."""
    session = _get_current_session()
    if not session:
        return jsonify({'error': 'Invalid session'}), 401
    return jsonify({'csrf_token': session.get('csrf_token', '')})

@bp.route('/api/v1/auth/2fa/setup', methods=['POST'])
@require_auth(require_admin=True)
def setup_2fa():
    """Generate a new TOTP secret and return a QR code data-URI."""
    if not TOTP_AVAILABLE:
        return jsonify({'error': '2FA library not installed on server'}), 501
    try:
        secret = pyotp.random_base32()
        totp = pyotp.TOTP(secret)
        hostname = socket.gethostname() or 'AlvaOS'
        provisioning_uri = totp.provisioning_uri(name='admin', issuer_name=f'AlvaOS ({hostname})')
        # Build QR code as a base64 PNG data-URI
        qr = qrcode.QRCode(box_size=6, border=2)
        qr.add_data(provisioning_uri)
        qr.make(fit=True)
        img = qr.make_image(image_factory=qrcode.image.pil.PilImage, fill_color='black', back_color='white')
        buf = io.BytesIO()
        img.save(buf, format='PNG')
        qr_b64 = base64.b64encode(buf.getvalue()).decode('ascii')
        return jsonify({
            'secret': secret,
            'qr_code': f'data:image/png;base64,{qr_b64}',
            'provisioning_uri': provisioning_uri,
        })
    except Exception as e:  # noqa: BLE001 - any failure becomes a JSON error for the request
        print(f"2FA setup error: {e}")
        return jsonify({'error': 'Failed to generate 2FA setup'}), 500

@bp.route('/api/v1/auth/2fa/install', methods=['POST'])
@require_auth(require_admin=True)
def install_2fa_library():
    """Repair/install missing 2FA system packages and reload them without a full backend restart."""
    ready, _err = _refresh_totp_runtime()
    if ready:
        return jsonify({
            'success': True,
            'message': '2FA library is already installed.',
            'totp_available': True,
            'restart_required': False
        })

    install_cmd = [
        CMD['APT_GET'],
        'install',
        '-y',
        '--no-install-recommends',
        'python3-pyotp',
        'python3-qrcode',
        'python3-pil'
    ]
    _result, install_err = run_sudo_command(install_cmd, timeout=300, extra_env={
        'DEBIAN_FRONTEND': 'noninteractive'
    })
    if install_err:
        return jsonify({'error': f'Failed to install 2FA system packages: {install_err}'}), 500

    ready, reload_err = _refresh_totp_runtime()
    if not ready:
        return jsonify({'error': f'2FA packages installed but failed to load: {reload_err}'}), 500

    return jsonify({
        'success': True,
        'message': '2FA packages installed successfully. You can now enable 2FA.',
        'totp_available': True,
        'restart_required': False
    })

@bp.route('/api/v1/auth/2fa/verify-setup', methods=['POST'])
@require_auth(require_admin=True)
def verify_2fa_setup():
    """Confirm first TOTP code to activate 2FA. Replacing a secret that is
    already active also needs the current password."""
    if not TOTP_AVAILABLE:
        return jsonify({'error': '2FA library not installed'}), 501
    data = request.get_json() or {}
    secret = str(data.get('secret', '')).strip()
    code = str(data.get('code', '')).strip()
    if not secret or not code:
        return jsonify({'error': 'secret and code are required'}), 400
    if _load_totp_secret():
        password = str(data.get('password', ''))
        if not password:
            return jsonify({'error': 'Current password is required to replace 2FA'}), 400
        try:
            with open(AUTH_FILE) as f:
                auth_data = json.load(f)
            is_valid, _ = verify_password(password, auth_data)
        except (OSError, ValueError, KeyError, TypeError):
            return jsonify({'error': 'Authentication failed'}), 500
        if not is_valid:
            return jsonify({'error': 'Incorrect password'}), 401
    if not _verify_totp(secret, code):
        return jsonify({'error': 'Invalid code — please check your authenticator app'}), 400
    if not _save_totp_secret(secret):
        return jsonify({'error': 'Failed to save 2FA secret'}), 500
    return jsonify({'success': True, 'message': '2FA enabled successfully'})

@bp.route('/api/v1/auth/2fa/disable', methods=['POST'])
@require_auth(require_admin=True)
def disable_2fa():
    """Disable 2FA. Requires current password confirmation."""
    data = request.get_json() or {}
    password = str(data.get('password', '')).strip()
    if not password:
        return jsonify({'error': 'Current password is required'}), 400
    try:
        with open(AUTH_FILE) as f:
            auth_data = json.load(f)
        is_valid, _ = verify_password(password, auth_data)
        if not is_valid:
            return jsonify({'error': 'Incorrect password'}), 401
    except Exception:  # noqa: BLE001 - any failure becomes a JSON error for the request
        return jsonify({'error': 'Authentication failed'}), 500
    if not _save_totp_secret(None):
        return jsonify({'error': 'Failed to disable 2FA'}), 500
    return jsonify({'success': True, 'message': '2FA disabled'})

@bp.route('/api/v1/users', methods=['GET', 'POST', 'DELETE'])
@require_auth(require_admin=True)
def manage_users():
    """Manage system users and Samba users"""
    if request.method == 'GET':
        users_state = load_users_state()
        users = []
        for username, info in users_state.items():
            users.append({
                'username': username,
                'created_at': info.get('created_at'),
                'system_exists': system_user_exists(username),
                # Users made before AlvaOS Files need their password set once more.
                'files_ready': bool(info.get('files_auth')),
            })
        users.sort(key=lambda u: u['username'])
        return jsonify({'users': users})

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({'error': 'A JSON object is required'}), 400
    username = str(data.get('username') or '').strip()
    if not username:
        return jsonify({'error': 'Username is required'}), 400
    if not is_valid_username(username):
        return jsonify({'error': 'Invalid username. Use lowercase letters, numbers, _ or -.'}), 400
    if username in ('root', 'alvaos'):
        return jsonify({'error': 'Reserved username'}), 400

    users_state = load_users_state()

    if request.method == 'POST':
        password = data.get('password', '')
        problem = password_problem(password)
        if problem:
            return jsonify({'error': problem}), 400
        if username in users_state or system_user_exists(username):
            return jsonify({'error': 'User already exists'}), 400
        personal = data.get('personal_folder') if isinstance(data.get('personal_folder'), dict) else None
        if personal:
            import api_shares  # avoids an import cycle at module load
            problem = api_shares.check_personal_folder(username, personal)
            if problem:
                return jsonify({'error': problem}), 400

        try:
            # Share accounts only open network shares: no home directory, no login shell.
            res, err = run_sudo_command([CMD['USERADD'], '-M', '-s', '/usr/sbin/nologin', username])
            if err:
                return jsonify({'error': f'Failed to create user: {err}'}), 500

            process = subprocess.Popen(
                build_privileged_cmd([CMD['CHPASSWD']]),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                env={'LC_ALL': 'C'}
            )
            stdout, stderr = process.communicate(input=f'{username}:{password}\n', timeout=5)
            if process.returncode != 0:
                # Without this the next try fails with "User already exists".
                run_sudo_command([CMD['USERDEL'], username])
                return jsonify({'error': f'Failed to set password: {stderr}'}), 500

            # Add/Update Samba password
            ok, smb_err = sync_samba_password(username, password)
            if not ok:
                # Rollback system user creation
                run_sudo_command([CMD['USERDEL'], username])
                return jsonify({'error': f'Failed to sync Samba password: {smb_err}'}), 500

            users_state[username] = {
                'username': username,
                'created_at': datetime.now().isoformat(),
                # AlvaOS Files signs people in with this (Python cannot read
                # /etc/shadow hashes any more, and should not need root to).
                'files_auth': hash_password(password),
            }
            save_users_state(users_state)

            if personal:
                folder, status = api_shares.create_personal_folder(username, personal, set(users_state))
                if status != 200:
                    return jsonify({'success': True, 'message': f'User "{username}" created',
                                    'warning': f'The personal folder could not be made: {folder.get("error")}'})
                return jsonify({'success': True, 'message': f'"{username}" was created with a personal folder.',
                                'share_id': folder.get('share_id'), 'warning': folder.get('warning', '')})
            return jsonify({'success': True, 'message': f'User "{username}" created'})
        except Exception as e:  # noqa: BLE001 - any failure becomes a JSON error for the request
            return jsonify({'error': f'Failed to create user: {str(e)}'}), 500

    if request.method == 'DELETE':
        # Only accounts made here; other system accounts are not ours to remove.
        if username not in users_state:
            return jsonify({'error': 'User not found'}), 404
        try:
            # Remove SMB user
            _, smb_err = run_sudo_command([CMD['SMBPASSWD'], '-x', username])
            if smb_err:
                smb_detail = str(smb_err).lower()
                # Ignore if SMB account does not exist yet.
                if 'failed to find entry for user' not in smb_detail:
                    return jsonify({'error': f'Failed to remove SMB user: {smb_err}'}), 500
            # Delete system user (keep home to avoid data loss)
            userdel_res, userdel_err = run_sudo_command([CMD['USERDEL'], username])
            if userdel_err or not userdel_res or userdel_res.returncode != 0:
                userdel_detail = str(userdel_err or '').lower()
                if (
                    'does not exist' not in userdel_detail
                    and 'no such user' not in userdel_detail
                ):
                    return jsonify({'error': f'Failed to delete user: {userdel_err or "unknown error"}'}), 500

            shares_state = load_shares_state()
            updated = False
            for share_id, share in shares_state.items():
                perms = share.get('smb_permissions', {})
                if isinstance(perms, dict) and username in perms:
                    del perms[username]
                    share['smb_permissions'] = perms
                    if share.get('protocol') == 'smb' and platform.system() == 'Linux':
                        new_config = render_smb_share_config(
                            share.get('name'),
                            share.get('path'),
                            share.get('read_only', False),
                            share.get('guest_access', False),
                            perms
                        )
                        update_samba_share_section(share.get('name'), new_config)
                        apply_smb_permissions_to_fs(
                            share.get('path'),
                            share.get('smb_group', f'alvaos_{share_id}'),
                            perms,
                            share.get('guest_access', False)
                        )
                    updated = True
            if updated:
                save_shares_state(shares_state)
                if platform.system() == 'Linux':
                    reconcile_samba_guest_settings(shares_state)

            if username in users_state:
                del users_state[username]
                save_users_state(users_state)
            _drop_passkeys(passkeys.remove_account, f'user:{username}')

            kept = [s.get('name') for s in shares_state.values()
                    if isinstance(s, dict) and s.get('personal_for') == username]
            message = f'User "{username}" deleted'
            if kept:
                message += (f'. Their personal folder "{kept[0]}" and its files are kept; '
                            'delete that share under Storage when nobody needs it any more.')
            return jsonify({'success': True, 'message': message})
        except Exception as e:  # noqa: BLE001 - any failure becomes a JSON error for the request
            return jsonify({'error': f'Failed to delete user: {str(e)}'}), 500

@bp.route('/api/v1/users/<username>', methods=['PATCH'])
@require_auth(require_admin=True)
def update_user(username):
    """Update a share user's password"""
    username = username.strip()
    if not username or not is_valid_username(username):
        return jsonify({'error': 'Invalid username'}), 400
    if username in ('root', 'alvaos'):
        return jsonify({'error': 'Reserved username'}), 400

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({'error': 'A JSON object is required'}), 400
    users_state = load_users_state()
    if username not in users_state:
        return jsonify({'error': 'User not found'}), 404

    if 'password' in data:
        password = data.get('password', '')
        problem = password_problem(password)
        if problem:
            return jsonify({'error': problem}), 400
        try:
            process = subprocess.Popen(
                build_privileged_cmd([CMD['CHPASSWD']]),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                env={'LC_ALL': 'C'}
            )
            stdout, stderr = process.communicate(input=f'{username}:{password}\n', timeout=5)
            if process.returncode != 0:
                return jsonify({'error': f'Failed to set password: {stderr}'}), 500
            ok, smb_err = sync_samba_password(username, password)
            if not ok:
                 return jsonify({'error': f'Failed to update Samba password: {smb_err}'}), 500
            entry = users_state.get(username) or {'username': username, 'created_at': datetime.now().isoformat()}
            entry['files_auth'] = hash_password(password)
            users_state[username] = entry
            save_users_state(users_state)
            _drop_passkeys(passkeys.remove_account, f'user:{username}')
        except Exception as e:  # noqa: BLE001 - any failure becomes a JSON error for the request
            return jsonify({'error': f'Failed to update password: {str(e)}'}), 500

    return jsonify({'success': True, 'message': f'User "{username}" updated'})
