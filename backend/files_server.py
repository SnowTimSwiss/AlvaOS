#!/usr/bin/env python3
"""AlvaOS Files: the shared folders as an app of their own, on port 8090.

Everyone from Users signs in with their share password and sees
exactly the shares they can open over the network, with the same rights:
every file operation runs through `alvaos-priv --as <person>`, so Linux
itself checks them. The AlvaOS admin signs in as "admin" with the admin
password (and 2FA code) and sees every share.

No database: people and shares come from the same files the rest of AlvaOS
uses (users.json, shares.json). Sessions live in files_sessions.json.
"""

import gzip
import hashlib
import io
import json
import os
import re
import secrets
import socket
import threading
import time
from datetime import datetime, timedelta, UTC
from typing import Any
from urllib.parse import quote

from flask import Flask, Response, g, has_request_context, jsonify, request, send_from_directory

import backup_manager
import files_manager
import hub_apps
import photo_dates
import hub_calendar
import hub_caldav
import hub_albums
import link_client
import hub_photos_sync
import hub_proof
import hub_thumbs
import hub_media_library
import hub_video
import hub_chat
import hub_contacts
import hub_data
import hub_activity
import hub_lists
import hub_prefs
import passkeys
import hub_office
import embed_proxy
from auth_manager import describe_device, record_totp_failure, totp_locked_seconds
from password_utils import verify_password

PORT = 8090
STATE_DIR = '/var/lib/alvaos'
USERS_FILE = os.path.join(STATE_DIR, 'users.json')
SHARES_FILE = os.path.join(STATE_DIR, 'shares.json')
POOLS_FILE = os.path.join(STATE_DIR, 'pools.json')
AUTH_FILE = os.path.join(STATE_DIR, 'auth.json')
SESSIONS_FILE = os.path.join(STATE_DIR, 'files_sessions.json')
SESSION_DAYS = 14
DEVICE_DAYS = 120            # a phone with the app stays signed in while it is used
PAIR_CODE_SECONDS = 10 * 60
COOKIE = 'alvaos_files'
LINK_TTL_SECONDS = 600
LOGIN_MAX_ATTEMPTS = 10
LOGIN_WINDOW_SECONDS = 15 * 60

APP_ROOT = '/opt/alvaos/webui/files-app'
if not os.path.isdir(APP_ROOT):
    APP_ROOT = os.path.join(os.path.dirname(__file__), '..', 'frontend', 'files-app')

app = Flask(__name__, static_folder=None)
_lock = threading.Lock()
_links: dict[str, dict[str, Any]] = {}
_attempts: dict[str, dict[str, float]] = {}


def _read_json(path: str) -> dict[str, Any]:
    try:
        with open(path) as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _now() -> datetime:
    return datetime.now(UTC)


# ── Sessions ─────────────────────────────────────────────────────────────────

def _key(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _load_sessions() -> dict[str, dict[str, Any]]:
    sessions = _read_json(SESSIONS_FILE)
    now = _now().isoformat()
    return {k: v for k, v in sessions.items() if isinstance(v, dict) and str(v.get('expires_at')) > now}


def _save_sessions(sessions: dict[str, dict[str, Any]]) -> None:
    os.makedirs(STATE_DIR, exist_ok=True)
    tmp = f'{SESSIONS_FILE}.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(sessions, f)
    os.replace(tmp, SESSIONS_FILE)


def _read_json_strict(path: str) -> dict[str, Any] | None:
    """The file, {} when it is not there, None when it cannot be read right now."""
    try:
        with open(path) as f:
            data = json.load(f)
    except FileNotFoundError:
        return {}
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _password_tag(user: str, role: str) -> str | None:
    """A fingerprint of the stored password: when it changes (or the person
    is removed), their Files sessions end, also in browsers signed in before.
    '' when there is no password; None when the file cannot be read right now
    (a write in progress): then nobody is signed out."""
    stored = _read_json_strict(AUTH_FILE if role == 'admin' else USERS_FILE)
    if stored is None:
        return None
    if role != 'admin':
        stored = stored.get(user)
    if not isinstance(stored, dict):
        return ''
    # Only the password itself: a changed 2FA secret or a setup flag in the
    # same file must not sign every phone out.
    if role == 'admin':
        if not stored.get('password_hash'):
            return ''
        value: Any = {k: stored.get(k) for k in ('algo', 'iterations', 'salt', 'password_hash')}
    else:
        value = stored.get('files_auth')
        if not value:
            return ''
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()[:24]


def _new_session(user: str, role: str, device: dict[str, Any] | None = None) -> str:  # '' when none can be made
    """A browser session, or with `device` the session of a phone with the
    AlvaOS app (listed under Devices in the Hub, and removable there)."""
    token = secrets.token_urlsafe(32)
    days = DEVICE_DAYS if device else SESSION_DAYS
    tag = _password_tag(user, role)
    if tag is None:                      # the file is being written right now: once more
        time.sleep(0.2)
        tag = _password_tag(user, role)
    if not tag:
        return ''                        # a session with no fingerprint would end at its first request
    with _lock:
        sessions = _load_sessions()
        session: dict[str, Any] = {'user': user, 'role': role, 'tag': tag,
                                   'expires_at': (_now() + timedelta(days=days)).isoformat()}
        if device:
            session['device'] = device
        sessions[_key(token)] = session
        _save_sessions(sessions)
    return token


def current() -> dict[str, Any] | None:
    token = request.cookies.get(COOKIE, '')
    if not token:
        return None
    with _lock:
        sessions = _load_sessions()
        session = sessions.get(_key(token))
        if not session:
            return None
        tag = _password_tag(session.get('user', ''), session.get('role', ''))
        if tag is not None and (not tag or tag != session.get('tag')):
            del sessions[_key(token)]           # password changed or person removed
            _save_sessions(sessions)
            return None
        # People keep using Files: renew at most once an hour.
        device = session.get('device') if isinstance(session.get('device'), dict) else None
        renewed = (_now() + timedelta(days=DEVICE_DAYS if device else SESSION_DAYS)).isoformat()
        if renewed[:13] != str(session.get('expires_at'))[:13]:
            session['expires_at'] = renewed
            if device:
                device['last_seen'] = _now().isoformat()
                device['address'] = request.remote_addr or ''
            _save_sessions(sessions)
        return {**session, 'token_key': _key(token)}


def device_session(token: str) -> dict[str, Any] | None:
    """The session of a phone or computer with the app, by its token (WebDAV
    takes it as the password, so the computer's drive needs no password of
    the person). Ends with the device: removed in Devices, or a new password."""
    if not token or len(token) > 128:
        return None
    with _lock:
        session = _load_sessions().get(_key(token))
    if not session or not isinstance(session.get('device'), dict):
        return None
    tag = _password_tag(session.get('user', ''), session.get('role', ''))
    if tag is not None and tag != session.get('tag'):
        return None
    return session


# ── Who may do what ──────────────────────────────────────────────────────────

def shares_for(session: dict[str, Any], grants: bool = True) -> dict[str, dict[str, Any]]:
    """The shares this person can open, with 'read' or 'write', as over SMB,
    and the folders other people shared with them in the Hub (see _granted)."""
    result = {}
    for share in _read_json(SHARES_FILE).values():
        if not isinstance(share, dict) or not share.get('name') or not str(share.get('path', '')).startswith('/'):
            continue
        if session['role'] == 'admin':
            access = 'write'
        else:
            if share.get('protocol', 'smb') != 'smb':
                continue
            perms = share.get('smb_permissions')
            perms = perms if isinstance(perms, dict) else {}
            access = perms.get(session['user']) or ('write' if share.get('guest_access') else '')
            if access not in ('read', 'write'):
                continue
            if share.get('read_only'):
                access = 'read'
        result[share['name']] = {'name': share['name'], 'path': share['path'], 'access': access,
                                 'limit_bytes': share.get('quota_bytes') if isinstance(share.get('quota_bytes'), int) else None}
    if grants and session['role'] != 'admin':
        result.update(_granted(session, result))
    return result


# ── Folders shared with a person (Files › Share with people) ────────────────
#
# A person may give others on the NAS a folder they can open: to look at, or
# to change too. The others see it in Files (and WebDAV) as a folder of
# their own, "Holiday (from anna)". Nothing changes on disk: their file
# operations run as the person who shared it, below that folder only, and
# never with more rights than that person has. Over SMB it is not there.

def _grants_file() -> str:
    return os.path.join(STATE_DIR, 'files_grants.json')


def _load_grants() -> list[dict[str, Any]]:
    grants = _read_json(_grants_file()).get('grants')
    return [x for x in grants or [] if isinstance(x, dict) and isinstance(x.get('to'), list)]


def _save_grants(grants: list[dict[str, Any]]) -> None:
    os.makedirs(STATE_DIR, exist_ok=True)
    tmp = _grants_file() + '.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump({'grants': grants}, f, indent=1)
    os.replace(tmp, _grants_file())


def _person_since(name: str) -> str:
    record = _read_json(USERS_FILE).get(name)
    return str(record.get('created_at') or '') if isinstance(record, dict) else ''


def _granted(session: dict[str, Any], own: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for grant in _load_grants():
        if session['user'] not in grant['to'] or grant.get('owner') == session['user']:
            continue
        since = grant.get('since')
        if isinstance(since, dict) and since.get(session['user']) != _person_since(session['user']):
            continue            # someone removed, and a new person with the old name
        owner = {'user': str(grant.get('owner')), 'role': 'admin' if grant.get('owner') == 'admin' else 'user'}
        source = shares_for(owner, grants=False).get(str(grant.get('share')))
        if not source:
            continue            # the person who shared it cannot open it any more
        access = 'write' if grant.get('access') == 'write' and source['access'] == 'write' else 'read'
        rel = str(grant.get('path') or '')
        base = rel.rsplit('/', 1)[-1] or source['name']
        name, n = f"{base} (from {owner['user']})", 2
        while name in own or name in out:
            name, n = f"{base} (from {owner['user']}) {n}", n + 1
        out[name] = {'name': name, 'path': os.path.join(source['path'], rel) if rel else source['path'],
                     'root': source['path'],      # its trash is the owner's share's
                     'access': access, 'limit_bytes': None, 'granted_by': owner['user'],
                     'act_as': as_user(owner, {}), 'grant': grant.get('id')}
    return out


_OWN = object()   # "not a shared-with-me folder": act as the person


def as_user(session: dict[str, Any], share: dict[str, Any] | None = None) -> str | None:
    """The account the helper acts as: the person, or root for the admin; in
    a folder someone shared with them, the one who shared it (_granted).
    Without `share`, the folder this request opened with target()."""
    if share is not None:
        acting = share.get('act_as', _OWN)
    else:
        acting = g.get('files_act_as', _OWN) if has_request_context() else _OWN
    if acting is not _OWN:
        return acting
    return None if session['role'] == 'admin' else session['user']


# Asked without any Hub app: who is signed in, which apps they see, their devices.
HUB_PATHS = ('/api/me',)
HUB_PREFIXES = ('/api/devices', '/api/passkey')


def need_session(app_id: str = 'files'):
    """The signed-in person, if they may use this Hub app (Files unless said)."""
    session = current()
    if not session:
        return None, (jsonify({'error': 'Please sign in.', 'signed_out': True}), 401)
    if request.method != 'GET' and request.headers.get('X-AlvaOS-Files') != '1':
        # Only the Hub's pages send this header; another website cannot (no CORS).
        return None, (jsonify({'error': 'Request refused.'}), 403)
    if request.path not in HUB_PATHS and not request.path.startswith(HUB_PREFIXES) \
            and not hub_apps.allowed(app_id, session['user'], session['role']):
        # The admin may have turned the app off, or not for this person.
        name = next((a['name'] for a in hub_apps.APPS if a['id'] == app_id), app_id)
        return None, (jsonify({'error': f'{name} is not turned on for you. Ask the person who looks after the NAS.',
                               'app_off': True}), 403)
    return session, None


def target(session: dict[str, Any], data: dict[str, Any], write: bool = False):
    """(share, absolute folder, relative folder, error response)."""
    shares = shares_for(session)
    name = str(data.get('share') or '')
    share = shares.get(name)
    if not share:
        return None, None, '', (jsonify({'error': 'This shared folder is not yours to open.'}), 404)
    if write and share['access'] != 'write':
        return None, None, '', (jsonify({'error': f'You can only look at "{name}", not change it.'}), 403)
    g.files_act_as = share.get('act_as', _OWN)
    path, rel, error = files_manager.resolve({'s': share}, name, str(data.get('path') or ''))
    if error or path is None:
        return None, None, '', (jsonify({'error': error or 'Invalid path.'}), 404)
    return share, path, rel, None


# ── Sign in ──────────────────────────────────────────────────────────────────

def _limited(ip: str) -> bool:
    now = time.time()
    entry = _attempts.get(ip)
    if not entry or now - entry['start'] > LOGIN_WINDOW_SECONDS:
        entry = _attempts[ip] = {'start': now, 'count': 0}
    entry['count'] += 1
    return entry['count'] > LOGIN_MAX_ATTEMPTS


def check_login(username: str, password: str, code: str) -> tuple[tuple[str, str] | None, str, bool]:
    """((user, role), error, needs_code)."""
    if username == 'admin':
        auth = _read_json(AUTH_FILE)
        ok, _ = verify_password(password, auth)
        if not ok:
            return None, 'That name or password is not right.', False
        secret = auth.get('totp_secret')
        if secret:
            if not code:
                return None, '', True
            locked = totp_locked_seconds()       # counted for the account, not the address
            if locked:
                return None, f'Too many wrong codes. Try again in {locked}s.', True
            try:
                import pyotp
                if not pyotp.TOTP(secret).verify(code, valid_window=1):
                    record_totp_failure()
                    return None, 'That code is not right.', True
            except ImportError:
                return None, 'Two-step sign-in is not available.', True
        return ('admin', 'admin'), '', False
    user = _read_json(USERS_FILE).get(username)
    if not isinstance(user, dict):
        return None, 'That name or password is not right.', False
    if not user.get('files_auth'):
        return None, ('Your account is not ready for AlvaOS Files yet. Ask whoever runs this NAS to set your '
                      'password once more (Users).'), False
    ok, _ = verify_password(password, user['files_auth'])
    if not ok:
        return None, 'That name or password is not right.', False
    return (username, 'user'), '', False


@app.post('/api/login')
def login():
    data = request.get_json(silent=True) or {}
    name = str(data.get('username') or '').strip().lower()
    # Counted per address and name: signing in with your own account must not
    # give fresh tries at someone else's password.
    tries = f"{request.remote_addr or ''} {name}"
    if _limited(tries):
        return jsonify({'error': 'Too many attempts. Wait a few minutes.'}), 429
    who, error, needs_code = check_login(name, str(data.get('password') or ''), str(data.get('code') or '').strip())
    if needs_code and not error:
        return jsonify({'needs_code': True}), 401
    if not who:
        return jsonify({'error': error, 'needs_code': needs_code}), 401
    _attempts.pop(tries, None)
    device = _device_from(data.get('device'))
    try:
        token = _new_session(*who, device=device)
    except (OSError, ValueError) as err:
        # Never a sign-in that looks fine and is gone at the next request.
        return jsonify({'error': f'The NAS could not save your sign-in ({err.__class__.__name__}). '
                                 'Ask the person who looks after it to check the folder /var/lib/alvaos.'}), 500
    if not token:
        return jsonify({'error': 'The NAS could not read the account list just now. Try again in a moment.'}), 503
    # The app keeps the session itself; a browser only gets the cookie.
    response = jsonify({'success': True, 'user': who[0], **({'token': token} if device else {})})
    response.set_cookie(COOKIE, token, max_age=SESSION_DAYS * 86400, httponly=True, samesite='Strict',
                        secure=request.is_secure, path='/')
    return response


# ── Passkeys (passkeys.py) ────────────────────────────────────────────────────
# Signing in with a passkey that checked the person (fingerprint, face or PIN) counts as
# password and code. Adding or removing one asks for the password (and code) again.

PASSKEY_FAILED = 'That passkey did not work. Use your name and password instead.'


def _passkey_tag(user: str, role: str) -> str | None:
    """What a passkey of this account is marked with, or None when the account is gone."""
    if role == 'admin':
        return '' if _read_json(AUTH_FILE).get('password_hash') else None
    entry = _read_json(USERS_FILE).get(user)
    auth = entry.get('files_auth') if isinstance(entry, dict) else None
    if not isinstance(auth, dict):
        return None
    return passkeys.password_tag(auth.get('password_hash'))


def _account(session: dict[str, Any]) -> str:
    return passkeys.ADMIN if session['role'] == 'admin' else f'user:{session["user"]}'


def _account_of(record: dict[str, Any]) -> tuple[str, str] | None:
    if record['account'] == passkeys.ADMIN:
        return 'admin', 'admin'
    kind, _, user = record['account'].partition(':')
    return (user, 'user') if kind == 'user' and user else None


def _passkey_context() -> dict[str, str] | None:
    return passkeys.context(request, 'files')


@app.get('/passkey-client.js')
def passkey_client():
    """The browser side, shared with the admin sign-in page."""
    return _keep_if_current(send_from_directory(os.path.join(APP_ROOT, '..'), 'passkey-client.js'))


@app.get('/api/passkey/status')
def passkey_status():
    return jsonify({'offer': passkeys.usable('hub', _passkey_context())})


@app.post('/api/passkey/login/begin')
def passkey_login_begin():
    ctx = _passkey_context()
    if request.headers.get('X-AlvaOS-Files') != '1' or not passkeys.usable('hub', ctx):
        return jsonify({'error': 'Passkeys cannot be used here.'}), 404
    assert ctx
    return jsonify({'options': passkeys.login_begin('hub', ctx, request.remote_addr or '')})


@app.post('/api/passkey/login/finish')
def passkey_login_finish():
    ctx = _passkey_context()
    if request.headers.get('X-AlvaOS-Files') != '1' or not ctx:
        return jsonify({'error': 'Passkeys cannot be used here.'}), 404
    if _limited(request.remote_addr or ''):
        return jsonify({'error': 'Too many attempts. Wait a few minutes.'}), 429
    data = request.get_json(silent=True) or {}

    def account_ok(record: dict[str, Any]) -> bool:
        who = _account_of(record)
        return who is not None and record.get('tag', '') == _passkey_tag(who[0], who[1])

    try:
        record = passkeys.login_finish('hub', ctx, data.get('credential'), account_ok)
        who = _account_of(record)
        assert who is not None
        token = _new_session(*who)
    except passkeys.PasskeyError as e:
        print(f'Passkey sign-in refused: {e.reason}')
        return jsonify({'error': PASSKEY_FAILED}), 401
    except (OSError, ValueError) as err:
        return jsonify({'error': f'The NAS could not save your sign-in ({err.__class__.__name__}).'}), 500
    if not token:
        return jsonify({'error': 'The NAS could not read the account list just now. Try again in a moment.'}), 503
    _attempts.pop(request.remote_addr or '', None)
    response = jsonify({'success': True, 'user': who[0]})
    response.set_cookie(COOKIE, token, max_age=SESSION_DAYS * 86400, httponly=True, samesite='Strict',
                        secure=True, path='/')
    return response


@app.get('/api/passkeys')
def passkey_list():
    session, refused = need_session()
    if refused:
        return refused
    name = passkeys.rp_id()
    import tls_manager
    return jsonify({
        'available': passkeys.available(),
        'can_add': _passkey_context() is not None,
        'address': f'https://{name}:{tls_manager.PORTS["files"]}/' if name else '',
        'needs_code': session['role'] == 'admin' and bool(_read_json(AUTH_FILE).get('totp_secret')),
        'passkeys': passkeys.listing(_account(session), _passkey_tag(session['user'], session['role']) or ''),
    })


def _confirm_self(session: dict[str, Any], data: dict[str, Any]):
    """The password (and code) again, with the sign-in limits. None when right."""
    name = 'admin' if session['role'] == 'admin' else session['user']
    tries = f"{request.remote_addr or ''} {name}"
    if _limited(tries):
        return jsonify({'error': 'Too many attempts. Wait a few minutes.'}), 429
    who, error, needs_code = check_login(name, str(data.get('password') or ''), str(data.get('code') or '').strip())
    if not who:
        if needs_code and not error:
            error = 'Type the code from your authenticator app.'
        elif not needs_code:
            error = 'The password is not right.'
        return jsonify({'error': error, 'needs_code': needs_code}), 403
    _attempts.pop(tries, None)
    return None


@app.post('/api/passkeys/register/begin')
def passkey_register_begin():
    session, refused = need_session()
    if refused:
        return refused
    ctx = _passkey_context()
    if not ctx:
        return jsonify({'error': 'Passkeys cannot be added here.'}), 400
    refused = _confirm_self(session, request.get_json(silent=True) or {})
    if refused:
        return refused
    try:
        options = passkeys.register_begin(_account(session), session['user'], ctx, session['token_key'],
                                          request.remote_addr or '')
    except passkeys.PasskeyError:
        return jsonify({'error': 'That is as many passkeys as one account can have. Remove one first.'}), 400
    except OSError as e:
        return jsonify({'error': f'It could not be saved: {e.strerror or e}'}), 500
    return jsonify({'options': options})


@app.post('/api/passkeys/register/finish')
def passkey_register_finish():
    session, refused = need_session()
    if refused:
        return refused
    ctx = _passkey_context()
    tag = _passkey_tag(session['user'], session['role'])
    if not ctx or tag is None:
        return jsonify({'error': 'Passkeys cannot be added here.'}), 400
    data = request.get_json(silent=True) or {}
    name = str(data.get('name') or '').strip() or describe_device(request.headers.get('User-Agent', ''))
    try:
        passkeys.register_finish(_account(session), ctx, session['token_key'], data.get('credential'), name, tag)
    except passkeys.PasskeyError as e:
        print(f'Passkey not added: {e.reason}')
        if e.reason == 'already_registered':
            return jsonify({'error': 'This passkey is already on the list.'}), 400
        return jsonify({'error': 'The passkey could not be added. Try again.'}), 400
    except OSError as e:
        return jsonify({'error': f'It could not be saved: {e.strerror or e}'}), 500
    return jsonify({'success': True})


@app.post('/api/passkeys/<credential_id>/remove')
def passkey_remove(credential_id):
    session, refused = need_session()
    if refused:
        return refused
    refused = _confirm_self(session, request.get_json(silent=True) or {})
    if refused:
        return refused
    try:
        if not passkeys.remove(_account(session), credential_id):
            return jsonify({'error': 'This passkey is already gone.'}), 404
    except OSError as e:
        return jsonify({'error': f'It could not be saved: {e.strerror or e}'}), 500
    return jsonify({'success': True})


# ── Office: documents opened in the editor (hub_office.py) ─────────────────────────────────────

HUB_INTERNAL = os.environ.get('ALVAOS_HUB_INTERNAL', f'http://host.docker.internal:{PORT}')
_editor_seen = {'at': 0.0, 'up': False}


def _editor_up() -> bool:
    """Does the Document Server answer (asked at most every few seconds)?"""
    now = time.time()
    if now - _editor_seen['at'] > 5:
        _editor_seen.update(at=now, up=hub_office.editor_reachable())
    return bool(_editor_seen['up'])


def _office_secret() -> str:
    """The secret the Hub and the Document Server sign with (made when the editor was installed)."""
    state = hub_apps._read_json(hub_apps.STORE_STATE_FILE).get(hub_office.DS_APP_ID)
    env = state.get('environment_vars') if isinstance(state, dict) else None
    return str(env.get('JWT_SECRET') or '') if isinstance(env, dict) else ''


def _office_for(session: dict[str, Any], settings: dict[str, Any]) -> dict[str, Any]:
    """For the page: may this person open documents in the editor, and is it up."""
    port = hub_apps.office_port(settings)
    if not port or not hub_apps.allowed('office', session['user'], session['role'], settings):
        return {'on': False}
    import embed_proxy
    return {'on': True, 'ready': _editor_up(), 'embed_port': embed_proxy.embed_port(port),
            'formats': {k: v[1] for k, v in hub_office.FORMATS.items()}, 'new': hub_office.NEW_KINDS}


def _office_target(token: str, need_edit: bool = False):
    """(session, share, folder path, file name, edit, error response) for a link the Document Server uses."""
    claims = hub_office.read_file_token(_secret().hex(), token)
    if not claims or not _office_secret():
        return None, None, '', '', False, (jsonify({'error': 'This link has expired.'}), 403)
    session = {'user': claims['u'], 'role': 'admin' if claims.get('role') == 'admin' else 'user'}
    if not hub_apps.allowed('office', session['user'], session['role']):
        return None, None, '', '', False, (jsonify({'error': 'Office is not turned on for this person.'}), 403)
    share = shares_for(session).get(str(claims.get('s') or ''))
    if not share or (need_edit and (share['access'] != 'write' or not claims.get('edit'))):
        return None, None, '', '', False, (jsonify({'error': 'This shared folder is not yours to change.'}), 403)
    g.files_act_as = share.get('act_as', _OWN)
    path, rel, error = files_manager.resolve({'s': share}, share['name'], str(claims.get('r') or ''))
    if error or path is None or not rel:
        return None, None, '', '', False, (jsonify({'error': error or 'The file is not there.'}), 404)
    return session, share, os.path.dirname(path), os.path.basename(path), bool(claims.get('edit')), None


@app.post('/api/office/config')
def office_config():
    """The editor's settings for a file: {"share", "path"} (+ "phone": true for a narrow screen)."""
    session, refused = need_session('office')
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    share, path, rel, bad = target(session, data)
    if bad:
        return bad
    name = os.path.basename(rel)
    port = hub_apps.office_port()
    if not rel or not hub_office.format_of(name):
        return jsonify({'error': 'This kind of file does not open in Office.'}), 400
    if not port or not _office_secret() or not _editor_up():
        return jsonify({'error': 'The editor is not ready yet. Try again in a minute.'}), 503
    entries, error = files_manager.list_entries(os.path.dirname(path), user=as_user(session))
    entry = next((e for e in entries or [] if e.get('name') == name and e.get('type') == 'file'), None)
    if entry is None:
        return jsonify({'error': error or 'The file is not there (any more).'}), 404
    try:
        mtime = datetime.fromisoformat(str(entry.get('modified_at'))).timestamp()
    except ValueError:
        mtime = 0.0
    edit = share['access'] == 'write'
    token = hub_office.file_token(_secret().hex(), session['user'], share['name'], rel, edit, role=session['role'])
    config = hub_office.editor_config(
        name=name, share=share['name'], rel=rel, mtime=mtime, size=int(entry.get('size_bytes') or 0), user=session['user'],
        edit=edit, file_url=f'{HUB_INTERNAL}/api/office/file?t={token}', callback_url=f'{HUB_INTERNAL}/api/office/callback?t={token}',
        phone=bool(data.get('phone')))
    if config is None:
        return jsonify({'error': 'This kind of file does not open in Office.'}), 400
    import embed_proxy
    return jsonify({'success': True, 'config': hub_office.sign_config(config, _office_secret()),
                    'editor_port': embed_proxy.embed_port(port), 'edit': config['editorConfig']['mode'] == 'edit'})


@app.get('/api/office/file')
def office_file():
    """The file for the Document Server (the link in the editor's settings is the permission)."""
    session, _share, folder, name, _edit, bad = _office_target(request.args.get('t', ''))
    if bad:
        return bad
    path = os.path.join(folder, name)
    size = files_manager.file_size(path, user=as_user(session))
    stream, error = files_manager.open_stream(path, part=None, user=as_user(session))
    if stream is None:
        return jsonify({'error': error or 'The file could not be read.'}), 404
    headers = {'Content-Disposition': f"attachment; filename*=UTF-8''{quote(name)}", 'Cache-Control': 'no-store',
               'X-Content-Type-Options': 'nosniff'}
    if size is not None:
        headers['Content-Length'] = str(size)
    return Response(stream, mimetype='application/octet-stream', headers=headers, direct_passthrough=True)


@app.post('/api/office/callback')
def office_callback():
    """The Document Server tells what became of a document; a saved version replaces the file, as the person."""
    session, share, folder, name, edit, bad = _office_target(request.args.get('t', ''))
    if bad:
        return jsonify({'error': 1}), 403
    body = request.get_json(silent=True) or {}
    claims = hub_office.callback_claims(_office_secret(), request.headers.get('Authorization', ''), body)
    if claims is None:
        return jsonify({'error': 1}), 403
    if int(claims.get('status') or 0) not in hub_office.SAVED_STATUSES:
        return jsonify({'error': 0})               # still being edited, or closed without changes
    want = hub_office.ds_download_path(str(claims.get('url') or ''))
    port = hub_apps.office_port()
    # The token lives 12 hours; the person's access now decides, not what it said when it was made.
    if not edit or share['access'] != 'write' or not want or not port:
        return jsonify({'error': 1})
    import requests
    try:
        res = requests.get(f'http://127.0.0.1:{port}{want}', stream=True, timeout=(5, 120))
    except requests.RequestException:
        return jsonify({'error': 1})
    with res:
        if res.status_code != 200:
            return jsonify({'error': 1})
        result, _problem = files_manager.pipe_helper(['files-replace', folder, name], res.raw, user=as_user(session))
    return jsonify({'error': 0 if result is not None else 1})


@app.post('/api/office/new')
def office_new():
    """A new empty document, spreadsheet or presentation in a folder: {"share", "path", "kind": docx|xlsx|pptx}."""
    session, refused = need_session('office')
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    share, path, rel, bad = target(session, data, write=True)
    if bad:
        return bad
    kind = str(data.get('kind') or '')
    content = hub_office.new_document(kind)
    if content is None or kind not in hub_office.NEW_KINDS:
        return jsonify({'error': 'Choose a document, a spreadsheet or a presentation.'}), 400
    entries, _error = files_manager.list_entries(path, user=as_user(session))
    taken = {str(e.get('name')) for e in entries or []}
    base = f'Untitled {hub_office.NEW_KINDS[kind].lower()}'
    name = f'{base}.{kind}'
    for n in range(2, 100):
        if name not in taken:
            break
        name = f'{base} {n}.{kind}'
    result, error = files_manager.upload(path, name, io.BytesIO(content), user=as_user(session))
    if result is None:
        return jsonify({'error': error or 'The document could not be made.'}), 409
    return jsonify({'success': True, 'name': name, 'path': '/'.join(p for p in (rel, name) if p)})


@app.get('/api/prefs')
def get_prefs():
    session, refused = need_session()
    if refused:
        return refused
    return jsonify({'success': True, **hub_prefs.get(session['user'])})


@app.post('/api/prefs')
def set_prefs():
    """This person's side bar: {"bar": [ids in order]} or {"bar": null} for the default."""
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    settings = hub_apps.load()
    available = [a['id'] for a in hub_apps.visible(session['user'], session['role'], settings)] + \
        [f"store:{t['id']}" for t in hub_apps.store_tiles(session['user'], session['role'], settings)]
    try:
        saved = hub_prefs.save(session['user'], data.get('bar'), available)
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    return jsonify({'success': True, **saved})


@app.get('/api/activity')
def activity():
    """What happened lately in the folders this person can open (?share= for one)."""
    session, refused = need_session()
    if refused:
        return refused
    roots = {name: s['path'] for name, s in shares_for(session).items()}
    share = request.args.get('share') or None
    return jsonify({'events': hub_activity.for_viewer(roots, share=share)})


@app.put('/api/lists/<kind>')
def set_list(kind):
    """This person's Recent, Starred or pinned folders in Files: {"items": [...]} replaces the list."""
    session, refused = need_session()
    if refused:
        return refused
    data = _json_object()
    try:
        items = hub_lists.save(session['user'], kind, data.get('items'))
    except ValueError as exc:
        return jsonify({'error': str(exc)}), 400
    return jsonify({'success': True, 'items': items})


@app.post('/api/logout')
def logout():
    token = request.cookies.get(COOKIE, '')
    if token:
        with _lock:
            sessions = _load_sessions()
            sessions.pop(_key(token), None)
            _save_sessions(sessions)
    response = jsonify({'success': True})
    response.delete_cookie(COOKIE, path='/')
    return response


@app.get('/api/me')
def me():
    session, refused = need_session()
    if refused:
        return refused
    settings = hub_apps.load()
    apps = hub_apps.visible(session['user'], session['role'], settings)
    files_on = any(a['id'] == 'files' for a in apps)
    shares = sorted(({'name': s['name'], 'access': s['access'], **({'limited': True} if s['limit_bytes'] else {}),
                      **({'from': s['granted_by']} if s.get('granted_by') else {})}
                     for s in shares_for(session).values()),
                    key=lambda s: s['name'].lower()) if files_on else []
    nas = socket.gethostname().split('.')[0]
    store = hub_apps.store_tiles(session['user'], session['role'], settings)
    # In the order of the person's own app bar: the Android app takes its bottom bar from this list.
    prefs = hub_prefs.get(session['user'])
    bar = prefs['bar'] or []
    apps = sorted(apps, key=lambda a: bar.index(a['id']) if a['id'] in bar else len(bar))
    return jsonify({'user': session['user'], 'role': session['role'], 'shares': shares,
                    'new_uploads': _new_uploads(session['user']),
                    'nas_name': nas, 'hub': {'name': hub_apps.NAME, 'apps': apps, 'store': store},
                    'prefs': prefs,
                    'lists': hub_lists.get(session['user'], {s['name'] for s in shares}) if files_on else None,
                    'office': _office_for(session, settings),
                    'features': hub_video.features()})


def _new_uploads(user: str) -> int:
    """Files that came into the person's drop boxes since they last looked at the list."""
    try:
        with _lock:
            links = _load_links()
    except Exception:  # noqa: BLE001 - a broken links file must not break /api/me
        return 0
    return sum(int(v.get('new_files') or 0) for v in links.values() if v.get('owner') == user)


# ── Devices: phones with the AlvaOS app ─────────────────────────────────────
#
# The app signs in once, with a QR code shown in the Hub (Devices › Connect a
# phone) or with name and password, and then has a session of its own. The
# Hub lists these sessions as the person's devices; removing one signs that
# phone out. A pairing code is short, used once, and only valid for minutes.

_pair_codes: dict[str, dict[str, Any]] = {}
PAIR_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'      # nothing to mix up (no 0/O, 1/I/L)
ADDRESS_RE = re.compile(r'^https?://[A-Za-z0-9.\-\[\]:]+$')


def _device_from(raw: Any) -> dict[str, Any] | None:
    """What the app says about itself; None for a browser."""
    if not isinstance(raw, dict):
        return None
    def text(key: str, limit: int) -> str:
        return re.sub(r'[\x00-\x1f\x7f]', '', str(raw.get(key) or ''))[:limit].strip()
    now = _now().isoformat()
    return {'id': secrets.token_hex(6), 'name': text('name', 60) or 'Phone', 'model': text('model', 60),
            'platform': text('platform', 20) or 'android', 'app_version': text('app_version', 30),
            'created_at': now, 'last_seen': now, 'address': request.remote_addr or ''}


def _addresses(origin: str) -> list[str]:
    """Where the app can reach the Hub at home: the address this browser uses. Away from
    home the app comes through AlvaOS Link (the NAS's Link address is in the QR code)."""
    url = origin.rstrip('/')
    return [url] if url and ADDRESS_RE.match(url) else []


def _qr_data_url(text: str) -> str:
    """The QR code as an image for the page (python3-qrcode, as for two-step sign-in)."""
    try:
        import base64
        import io
        import qrcode
        import qrcode.image.svg
        image = qrcode.make(text, image_factory=qrcode.image.svg.SvgPathImage, border=2)
        buf = io.BytesIO()
        image.save(buf)
        return 'data:image/svg+xml;base64,' + base64.b64encode(buf.getvalue()).decode()
    except Exception:  # noqa: BLE001 - the QR code is optional, the page shows the pairing code as text
        return ''


@app.post('/api/devices/pair-code')
def pair_code():
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    code = ''.join(secrets.choice(PAIR_ALPHABET) for _ in range(8))
    expires = time.time() + PAIR_CODE_SECONDS
    with _lock:
        for key in [k for k, v in _pair_codes.items() if v['expires'] < time.time()]:
            del _pair_codes[key]
        # One open code per person: a new QR code makes the last one useless.
        for key in [k for k, v in _pair_codes.items() if v['user'] == session['user']]:
            del _pair_codes[key]
        _pair_codes[_key(code)] = {'user': session['user'], 'role': session['role'],
                                   'tag': session.get('tag'), 'expires': expires}
    nas = socket.gethostname().split('.')[0]
    addresses = _addresses(str(data.get('origin') or request.host_url))
    link_id = link_client.node_id()      # '' when Link is off: the app then works at home only
    link = 'alvaos://pair?' + '&'.join([f'c={code}', f'n={quote(nas)}', f'u={quote(session["user"])}']
                                         + [f'a={quote(a, safe="")}' for a in addresses]
                                         + ([f'l={link_id}'] if link_id else []))
    return jsonify({'code': f'{code[:4]}-{code[4:]}', 'link': link, 'qr': _qr_data_url(link),
                    'addresses': addresses, 'away': bool(link_id), 'nas_name': nas, 'expires_in': PAIR_CODE_SECONDS})


@app.post('/api/devices/pair')
def pair():
    """The app trades a pairing code for a session of its own."""
    if _limited(request.remote_addr or ''):
        return jsonify({'error': 'Too many attempts. Wait a few minutes.'}), 429
    data = request.get_json(silent=True) or {}
    code = re.sub(r'[^A-Z0-9]', '', str(data.get('code') or '').upper())
    with _lock:
        entry = _pair_codes.pop(_key(code), None) if len(code) == 8 else None
    if not entry or entry['expires'] < time.time():
        return jsonify({'error': 'This code is not valid (any more). Show a new QR code in the Hub › Devices.'}), 401
    if _password_tag(entry['user'], entry['role']) != entry['tag']:
        return jsonify({'error': 'This code is not valid any more. Show a new QR code in the Hub › Devices.'}), 401
    _attempts.pop(request.remote_addr or '', None)
    device = _device_from(data.get('device') or {}) or {}
    token = _new_session(entry['user'], entry['role'], device=device)
    return jsonify({'success': True, 'user': entry['user'], 'token': token, 'device': device['id'],
                    'nas_name': socket.gethostname().split('.')[0]})


HANDOFF_SECONDS = 60
_handoffs: dict[str, dict[str, Any]] = {}


@app.post('/api/devices/handoff')
def device_handoff():
    """The computer app opens the Hub in the browser, or in its own window,
    already signed in: it asks for a code that works once, for a minute,
    and opens the Hub with it (`/?handoff=<code>`). The browser gets a
    session of its own; the app's token never reaches a page."""
    session, refused = need_session()
    if refused:
        return refused
    if not isinstance(session.get('device'), dict):
        return jsonify({'error': 'Only the app on a phone or computer can do this.'}), 403
    code = secrets.token_urlsafe(24)
    with _lock:
        for key in [k for k, v in _handoffs.items() if v['expires'] < time.time()]:
            del _handoffs[key]
        _handoffs[_key(code)] = {'user': session['user'], 'role': session['role'],
                                 'expires': time.time() + HANDOFF_SECONDS}
    return jsonify({'code': code, 'expires_in': HANDOFF_SECONDS})


@app.post('/api/handoff')
def take_handoff():
    """The Hub page trades the code from the app for a browser session of the same person."""
    if request.headers.get('X-AlvaOS-Files') != '1':
        return jsonify({'error': 'Request refused.'}), 403
    if _limited(request.remote_addr or ''):
        return jsonify({'error': 'Too many attempts. Wait a few minutes.'}), 429
    code = str((request.get_json(silent=True) or {}).get('code') or '')[:64]
    with _lock:
        entry = _handoffs.pop(_key(code), None) if code else None
    if not entry or entry['expires'] < time.time():
        return jsonify({'error': 'This link has run out. Open the Hub from the AlvaOS app again.'}), 401
    _attempts.pop(request.remote_addr or '', None)
    token = _new_session(entry['user'], entry['role'])
    response = jsonify({'success': True, 'user': entry['user']})
    response.set_cookie(COOKIE, token, max_age=SESSION_DAYS * 86400, httponly=True, samesite='Strict',
                        secure=request.is_secure, path='/')
    return response


@app.post('/api/devices/link')
def device_link():
    """A phone that paired at home gives its Link key (64 hex digits); from then on it may come in from away."""
    session, refused = need_session()
    if refused:
        return refused
    device = session.get('device')
    key = str((request.get_json(silent=True) or {}).get('key') or '').lower()
    if not isinstance(device, dict) or not device.get('id'):
        return jsonify({'error': 'Only a paired phone or computer can do this.'}), 403
    if not re.fullmatch(r'[0-9a-f]{64}', key):
        return jsonify({'error': 'That key is not valid.'}), 400
    ok = link_client.add_phone(key, str(device['id']), str(device.get('name') or 'Phone'), session['user'])
    return jsonify({'success': ok, 'link': link_client.node_id()})


def _device_sessions(session: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    """(key, session) of the devices this person may see: their own; the admin all."""
    return [(k, v) for k, v in _load_sessions().items() if isinstance(v.get('device'), dict)
            and (v.get('user') == session['user'] or session['role'] == 'admin')]


@app.get('/api/devices')
def devices():
    session, refused = need_session()
    if refused:
        return refused
    with _lock:
        found = _device_sessions(session)
    phones = {p['device']: p for p in hub_photos_sync.phones_of(session) if p.get('device')}
    out = []
    for key, v in sorted(found, key=lambda kv: str(kv[1]['device'].get('last_seen')), reverse=True):
        d = v['device']
        backup = phones.get(d.get('id')) if v.get('user') == session['user'] else None
        out.append({'id': d.get('id'), 'name': d.get('name'), 'model': d.get('model'), 'platform': d.get('platform'),
                    'app_version': d.get('app_version'), 'created_at': d.get('created_at'),
                    'last_seen': d.get('last_seen'), 'address': d.get('address'), 'user': v.get('user'),
                    'this': key == session.get('token_key'),
                    'backup': {k: backup[k] for k in ('albums', 'count', 'last_sync')} if backup else None})
    return jsonify({'devices': out})


@app.patch('/api/devices/<device_id>')
def rename_device(device_id):
    session, refused = need_session()
    if refused:
        return refused
    name = re.sub(r'[\x00-\x1f\x7f]', '', str((request.get_json(silent=True) or {}).get('name') or ''))[:60].strip()
    if not name:
        return jsonify({'error': 'Give it a name.'}), 400
    with _lock:
        sessions = _load_sessions()
        hits = [k for k, _ in _device_sessions(session) if sessions[k]['device'].get('id') == device_id]
        for k in hits:
            sessions[k]['device']['name'] = name
        _save_sessions(sessions)
    return jsonify({'success': True}) if hits else (jsonify({'error': 'That device is not known here.'}), 404)


@app.delete('/api/devices/<device_id>')
def remove_device(device_id):
    """Signs that phone out. Its backed-up pictures stay where they are."""
    session, refused = need_session()
    if refused:
        return refused
    with _lock:
        sessions = _load_sessions()
        hits = [k for k, _ in _device_sessions(session) if sessions[k]['device'].get('id') == device_id]
        for k in hits:
            del sessions[k]
        _save_sessions(sessions)
    if hits:
        link_client.remove_device(device_id)     # its Link key is not let in any more
    return jsonify({'success': True}) if hits else (jsonify({'error': 'That device is not known here.'}), 404)


# ── Browsing and files ───────────────────────────────────────────────────────

def _helper_answer(result, error, status=200, **extra):
    if result is None:
        return jsonify({'error': error}), 409
    return jsonify({'success': True, **result, **extra}), status


def _json_object() -> dict[str, Any]:
    """The request's JSON when it is an object, else {} (a list or a number is no request)."""
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def _note(session: dict[str, Any] | None, action: str, folder: str, names: list[str], **extra: Any) -> None:
    """One line in Files › Activity (hub_activity); `session` None is a visitor with a link."""
    hub_activity.record(session['user'] if session else '', action, folder, [str(n) for n in names], **extra)


def _noted(answer, session, action, folder, names, **extra):
    """(result, error) from the helper, noted in the activity when it worked."""
    if answer[0] is not None:
        _note(session, action, folder, names, **extra)
    return answer


@app.get('/api/list')
def list_folder():
    session, refused = need_session()
    if refused:
        return refused
    share, path, rel, bad = target(session, request.args)
    if bad:
        return bad
    entries, error = files_manager.list_entries(path, user=as_user(session))
    if entries is None:
        return jsonify({'error': error}), 404
    hub_thumbs.keep_only(_thumb_dir(), path, [str(e.get('name')) for e in entries])
    _make_ahead(path, entries, as_user(session))
    return jsonify({'share': share['name'], 'access': share['access'], 'path': rel, 'entries': entries})


@app.get('/api/sync/tree')
def sync_tree():
    """Every file and folder below a folder in one answer, as the person: what the
    sync folder of the computer app compares with (path, kind, size, date)."""
    session, refused = need_session()
    if refused:
        return refused
    share, path, rel, bad = target(session, request.args)
    if bad:
        return bad
    result, error = files_manager.run_helper(['files-tree', path], timeout=60, user=as_user(session, share))
    if result is None:
        return jsonify({'error': error or 'The folder could not be read.'}), 409
    return jsonify({'share': share['name'], 'path': rel, 'access': share['access'],
                    'entries': result.get('entries') or [], 'complete': bool(result.get('complete'))})


@app.get('/api/search')
def search():
    """Names below a folder of one share, or in every share of the person
    (everywhere=1), always as the person; with inside=1 the words in documents instead."""
    session, refused = need_session()
    if refused:
        return refused
    query = str(request.args.get('q') or '').strip()
    if not query or len(query) > 200:
        return jsonify({'error': 'Type what to look for.'}), 400
    if request.args.get('everywhere') == '1':
        places = [(s, s['path'], '') for _, s in sorted(shares_for(session).items())]
    else:
        share, path, rel, bad = target(session, request.args)
        if bad:
            return bad
        places = [(share, path, rel)]
    results: list[dict[str, Any]] = []
    complete = True
    for share, path, rel in places:
        if len(results) >= SEARCH_LIMIT:
            complete = False
            break
        inside = request.args.get('inside') == '1'
        result, error = files_manager.run_helper(['files-search-text' if inside else 'files-search', path, query],
                                                 timeout=40 if inside else 30, user=as_user(session, share))
        if result is None:
            if len(places) == 1:
                return jsonify({'error': error or 'The search did not work.'}), 409
            continue
        complete = complete and bool(result.get('complete'))
        for item in result.get('results') or []:
            folder = '/'.join(p for p in (rel, str(item.get('folder') or '')) if p)
            results.append({**item, 'folder': folder, 'share': share['name']})
    if len(results) > SEARCH_LIMIT:
        results, complete = results[:SEARCH_LIMIT], False
    return jsonify({'path': places[0][2] if len(places) == 1 else '', 'query': query, 'results': results,
                    'complete': complete})


@app.get('/api/photos/sources')
def photo_sources():
    """Where Photos looks for this person: their own photos (personal folder
    or the place the admin chose, see hub_apps.own_folder) and every photo
    library they may read."""
    session, refused = need_session()
    if refused:
        return refused
    settings = hub_apps.load()
    if not hub_apps.allowed('photos', session['user'], session['role'], settings):
        return jsonify({'error': 'Photos is not turned on for you.', 'app_off': True}), 403
    mine = shares_for(session)
    sources = []
    own = hub_apps.own_folder('photos', session['user'], _read_json(SHARES_FILE), settings)
    if own and own[0] in mine:
        if own[1]:
            # The Photos folder in the personal folder: made the first time, as the person.
            # "Already there" is the usual answer and fine.
            files_manager.run_helper(['files-mkdir', mine[own[0]]['path'], own[1]], user=as_user(session))
        sources.append({'share': own[0], 'path': own[1], 'own': True, 'writable': mine[own[0]]['access'] == 'write'})
    for name in hub_apps.libraries('photos', _read_json(SHARES_FILE).values(), settings):
        if name in mine and not any(s['share'] == name for s in sources):
            sources.append({'share': name, 'path': '', 'own': False})
    return jsonify({'sources': sources})


_space_cache: dict[str, tuple[float, dict[str, int | None] | None]] = {}
SPACE_SECONDS = 60


@app.get('/api/space')
def space():
    """How much of its space limit a shared folder uses ("42 of 100 GB").
    Only for folders with a limit; read through the helper, at most once a minute."""
    session, refused = need_session()
    if refused:
        return refused
    share, _, _, bad = target(session, {'share': request.args.get('share'), 'path': ''})
    if bad:
        return bad
    if not share.get('limit_bytes'):
        return jsonify({'share': share['name'], 'limit_bytes': None, 'used_bytes': None})
    now = time.time()
    cached = _space_cache.get(share['path'])
    if not cached or now - cached[0] > SPACE_SECONDS:
        import share_quota
        from common import CMD, run_sudo_command
        cached = (now, share_quota.read_usage(share['path'], run_sudo_command, CMD['BTRFS']))
        _space_cache[share['path']] = cached
    usage = cached[1] or {}
    return jsonify({'share': share['name'], 'limit_bytes': usage.get('limit_bytes') or share['limit_bytes'],
                    'used_bytes': usage.get('used_bytes')})


@app.get('/api/media')
def media():
    """Photos and videos of one share (or a folder of it), newest first, as
    the person: the Photos view."""
    session, refused = need_session()
    if refused:
        return refused
    if not hub_apps.allowed('photos', session['user'], session['role']):
        return jsonify({'error': 'Photos is not turned on for you.', 'app_off': True}), 403
    share, path, rel, bad = target(session, request.args)
    if bad:
        return bad
    result, error = files_manager.run_helper(['files-media', path], timeout=60, user=as_user(session))
    if result is None:
        return jsonify({'error': error or 'The photos could not be read.'}), 409
    found = result.get('results') or []
    _make_ahead(path, found, as_user(session))
    # The date the photo was taken, where known; the rest is looked up in the background.
    user = as_user(session)
    todo = photo_dates.fill(found, path, _photo_dates)
    if todo:
        photo_dates.look_up(todo, lambda p: _read_head(p, user), _photo_dates, _in_background)
    results = [{**item, 'folder': '/'.join(p for p in (rel, str(item.get('folder') or '')) if p),
                'share': share['name']} for item in found]
    return jsonify({'share': share['name'], 'path': rel, 'results': results,
                    'complete': bool(result.get('complete')), 'dates_pending': len(todo)})


_background = None


def _in_background(work) -> None:
    """Slow reading of picture dates, on a low-priority worker of its own (not in the way of thumbnails)."""
    global _background
    if _background is None:
        from concurrent.futures import ThreadPoolExecutor
        _background = ThreadPoolExecutor(max_workers=1, thread_name_prefix='dates', initializer=hub_thumbs._low_priority)
    _background.submit(work)


def _make_ahead(folder: str, items: list[dict[str, Any]], user: str | None) -> None:
    """Grid thumbnails for the pictures of a folder that was just opened, before they are asked for."""
    files = []
    for item in items:
        if item.get('type', 'file') == 'file' and int(item.get('size_bytes') or 0) <= hub_thumbs.THUMB_MAX_SOURCE_BYTES:
            path = os.path.join(folder, str(item.get('folder') or ''), str(item.get('name') or ''))
            files.append((os.path.normpath(path), str(item.get('modified_at') or '')))
    if files:
        hub_thumbs.make_ahead(files, user, _thumb_dir())


def _forget_thumbs(folder: str, names: list[str]) -> None:
    """These left their folder: their small pictures are removed."""
    for name in names:
        hub_thumbs.forget(_thumb_dir(), os.path.join(folder, name))


def _read_head(path: str, user: str | None) -> bytes | None:
    stream, _ = files_manager.open_stream(path, part=(0, photo_dates.HEAD_BYTES), user=user)
    if stream is None:
        return None
    data = b''
    for piece in stream:
        data += piece
        if len(data) >= photo_dates.HEAD_BYTES:
            break
    if hasattr(stream, 'close'):
        stream.close()
    return data[:photo_dates.HEAD_BYTES]


@app.post('/api/link')
def link():
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    _, path, rel, bad = target(session, data)
    if bad:
        return bad
    if not rel:
        return jsonify({'error': 'Choose a file.'}), 400
    token = secrets.token_urlsafe(32)
    with _lock:
        now = time.time()
        for t in [t for t, v in _links.items() if v['expires'] < now]:
            del _links[t]
        _links[token] = {'path': path, 'name': os.path.basename(rel), 'user': as_user(session),
                         'inline': bool(data.get('inline')), 'expires': now + LINK_TTL_SECONDS}
    return jsonify({'url': f'/api/get/{token}', 'expires_in': LINK_TTL_SECONDS})


@app.get('/api/get/<token>')
def get_file(token):
    """The unguessable link (10 minutes, one file) is the permission, so the
    browser can show and download big files itself."""
    with _lock:
        item = dict(_links.get(token) or {})
    if not item or item['expires'] < time.time():
        return jsonify({'error': 'This link has expired. Open the file again.'}), 404
    if item.get('zip'):
        stream, error = files_manager.open_zip(item['path'], user=item['user'], names=item['zip'])
        if stream is None:
            return jsonify({'error': error or 'These could not be read.'}), 404
        return _zip_response(stream, item['name'])
    if 'size' not in item:
        item['size'] = files_manager.file_size(item['path'], user=item['user'])
        with _lock:
            if token in _links:
                _links[token]['size'] = item['size']
    size = item['size']
    part, ok = files_manager.parse_range(request.headers.get('Range'), size or 0) if size is not None else (None, True)
    if not ok:
        return Response(status=416, headers={'Content-Range': f'bytes */{size}'})
    stream, error = files_manager.open_stream(item['path'], part=part, user=item['user'])
    if stream is None:
        return jsonify({'error': error or 'The file could not be read.'}), 404
    mime, inline = files_manager.content_type(item['name'], item['inline'])
    headers = {
        'Content-Disposition': f"{'inline' if inline else 'attachment'}; filename*=UTF-8''{quote(item['name'])}",
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; media-src 'self'; "
                                   "style-src 'unsafe-inline'" + ('' if mime == 'application/pdf' else '; sandbox'),
        'Cache-Control': 'private, max-age=600',
        'Referrer-Policy': 'no-referrer',
    }
    if size is not None:
        headers['Accept-Ranges'] = 'bytes'
        headers['Content-Length'] = str(part[1] if part else size)
    if part:
        headers['Content-Range'] = f'bytes {part[0]}-{part[0] + part[1] - 1}/{size}'
    return Response(stream, status=206 if part else 200, mimetype=mime, headers=headers, direct_passthrough=True)


# ── Previous versions (from restore points) ─────────────────────────────────

SNAPSHOTS_FILE = os.path.join(STATE_DIR, 'backup_snapshots.json')
MAX_VERSION_POINTS = 100


def _restore_points_for(file_path: str) -> list[tuple[dict[str, Any], str]]:
    """(restore point, folder in it that held the file), newest first."""
    try:
        with open(SNAPSHOTS_FILE) as f:
            entries = json.load(f)
    except (OSError, ValueError):
        return []
    found = []
    for entry in entries if isinstance(entries, list) else []:
        if not isinstance(entry, dict) or (entry.get('snapshot_class') or 'data') not in ('data', 'full_data', 'copy'):
            continue
        source = os.path.normpath(str(entry.get('source_path') or '/'))
        snap = os.path.normpath(str(entry.get('snapshot_path') or ''))
        if not snap.startswith('/mnt/') or not file_path.startswith(source.rstrip('/') + '/'):
            continue
        inner = os.path.relpath(os.path.dirname(file_path), source)
        found.append((entry, snap if inner == '.' else os.path.join(snap, inner)))
    found.sort(key=lambda item: str(item[0].get('created_at') or ''), reverse=True)
    return found[:MAX_VERSION_POINTS]


def _point_id(entry: dict[str, Any]) -> str:
    return hashlib.sha256(str(entry.get('snapshot_path') or '').encode()).hexdigest()[:16]


def _versions(session, data):
    """(share, file path, versions newest first, error response)."""
    share, path, rel, bad = target(session, data)
    if bad:
        return None, None, [], bad
    if not rel:
        return None, None, [], (jsonify({'error': 'Choose a file.'}), 400)
    points = _restore_points_for(path)
    name = os.path.basename(path)
    if not points:
        return share, path, [], None
    result, error = files_manager.run_helper(
        ['files-versions', name, os.path.dirname(path)] + [folder for _, folder in points],
        timeout=60, user=as_user(session))
    if result is None:
        return None, None, [], (jsonify({'error': error or 'The restore points could not be read.'}), 409)
    found = result.get('versions') or []
    current = found[0] if found else None
    seen = {(current['size_bytes'], current['modified_at'])} if current else set()
    versions = []
    for (entry, folder), item in zip(points, found[1:], strict=False):
        if not item or (item['size_bytes'], item['modified_at']) in seen:
            continue
        seen.add((item['size_bytes'], item['modified_at']))
        versions.append({'id': _point_id(entry), 'created_at': entry.get('created_at'), 'folder': folder,
                         'size_bytes': item['size_bytes'], 'modified_at': item['modified_at']})
    return share, path, versions, None


@app.get('/api/versions')
def list_versions():
    session, refused = need_session()
    if refused:
        return refused
    _, _, versions, bad = _versions(session, request.args)
    if bad:
        return bad
    return jsonify({'versions': [{k: v for k, v in item.items() if k != 'folder'} for item in versions]})


def _chosen_version(session, data):
    share, path, versions, bad = _versions(session, data)
    if bad:
        return None, None, None, bad
    chosen = next((v for v in versions if v['id'] == str(data.get('id') or '')), None)
    if not chosen:
        return None, None, None, (jsonify({'error': 'This version is not there any more.'}), 404)
    return share, path, chosen, None


@app.post('/api/versions/link')
def version_link():
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    _, path, chosen, bad = _chosen_version(session, data)
    if bad:
        return bad
    name = os.path.basename(path)
    token = secrets.token_urlsafe(32)
    with _lock:
        _links[token] = {'path': os.path.join(chosen['folder'], name), 'name': name, 'user': as_user(session),
                         'inline': bool(data.get('inline')), 'expires': time.time() + LINK_TTL_SECONDS}
    return jsonify({'url': f'/api/get/{token}', 'expires_in': LINK_TTL_SECONDS})


@app.post('/api/versions/restore')
def version_restore():
    """The old version is copied next to the file; nothing is overwritten."""
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    share, path, chosen, bad = _chosen_version(session, data)
    if bad:
        return bad
    if share['access'] != 'write':
        return jsonify({'error': f'You can only look at "{share["name"]}", not change it.'}), 403
    try:
        when = datetime.fromisoformat(str(chosen['created_at'])).astimezone()
    except ValueError:
        when = datetime.now().astimezone()
    name = os.path.basename(path)
    result, error = files_manager.run_helper(
        ['files-restore-version', chosen['folder'], name, os.path.dirname(path), backup_manager.restored_name(name, when)],
        timeout=3600, user=as_user(session))
    if result is None:
        return jsonify({'error': error or 'The old version could not be restored.'}), 409
    return jsonify({'success': True, 'name': result.get('name')})


SEARCH_LIMIT = 200
THUMB_DIR = os.path.join(STATE_DIR, 'thumbs')
THUMB_SIZE = hub_thumbs.THUMB_SIDE
# Pictures the browser shows itself, and what the Hub makes a still or a JPEG of.
THUMB_TYPES = ('.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.avif') \
    + hub_video.PREVIEW_TYPES + hub_video.VIDEO_TYPES


@app.get('/api/thumb')
def thumbnail():
    session, refused = need_session()
    if refused:
        return refused
    _, path, rel, bad = target(session, request.args)
    if bad:
        return bad
    if not rel or not rel.lower().endswith(THUMB_TYPES):
        return jsonify({'error': 'No preview for this file.'}), 404
    return _thumb_response(path, as_user(session), str(request.args.get('v') or ''))


def _shared_picture(album_id: str, ref: str):
    """(absolute path, owner account, name, error) of a picture in an album someone shared with
    the household, read as the person who shared it; only pictures and videos that are in it."""
    session, refused = need_session('photos')
    if refused:
        return None, None, '', refused
    album, owner = hub_albums.shared_album(album_id, session)
    if not album or not owner or ref not in hub_albums._items(album):
        return None, None, '', (jsonify({'error': 'This picture is not in an album shared with you.'}), 404)
    share_name, _, rel = ref.partition('/')
    if not rel.lower().endswith(THUMB_TYPES + ('.heic', '.heif')):
        return None, None, '', (jsonify({'error': 'Only pictures and videos are shared in an album.'}), 404)
    share = shares_for(owner).get(share_name)
    if not share:
        return None, None, '', (jsonify({'error': 'This picture is not there any more.'}), 404)
    path, rel, error = files_manager.resolve({'s': share}, share_name, rel)
    if error or path is None:
        return None, None, '', (jsonify({'error': 'This picture is not there any more.'}), 404)
    return path, as_user(owner), os.path.basename(rel), None


@app.get('/api/photos/shared/<album_id>/thumb')
def shared_thumb(album_id):
    path, owner, name, bad = _shared_picture(album_id, str(request.args.get('ref') or ''))
    if bad:
        return bad
    if not name.lower().endswith(THUMB_TYPES):
        return jsonify({'error': 'No preview for this file.'}), 404
    return _thumb_response(path, owner, str(request.args.get('v') or ''), large=request.args.get('large') == '1')


@app.post('/api/photos/shared/<album_id>/link')
def shared_link(album_id):
    """A 10-minute link to look at or download one picture of a shared album."""
    data = _json_object()
    path, owner, name, bad = _shared_picture(album_id, str(data.get('ref') or ''))
    if bad:
        return bad
    token = secrets.token_urlsafe(32)
    with _lock:
        now = time.time()
        for t in [t for t, v in _links.items() if v['expires'] < now]:
            del _links[t]
        _links[token] = {'path': path, 'name': name, 'user': owner, 'inline': bool(data.get('inline')),
                         'expires': now + LINK_TTL_SECONDS}
    return jsonify({'url': f'/api/get/{token}', 'expires_in': LINK_TTL_SECONDS})


def _thumb_dir() -> str:
    """Thumbnails go to the Hub cache place the admin chose (a pool), else
    the system disk as before. A pool that is gone falls back too."""
    cache = hub_apps.cache_dir(_read_json(POOLS_FILE))
    if cache and os.access(os.path.join(cache, 'thumbs'), os.W_OK):
        return os.path.join(cache, 'thumbs')
    return THUMB_DIR


_photo_dates = photo_dates.DateCache(lambda: os.path.dirname(_thumb_dir()))


def _read_part(path: str, user: str | None):
    """read(start, length) -> bytes of the file, as the person, for hub_video."""
    def read(start: int, length: int) -> bytes | None:
        stream, _ = files_manager.open_stream(path, part=(start, length), user=user)
        if stream is None:
            return None
        return b''.join(stream)
    return read


def _thumb_response(path: str, user: str | None, stamp: str, large: bool = False):
    thumb = hub_thumbs.get(path, user, stamp, large, _thumb_dir())
    if thumb is None:
        return jsonify({'error': 'No preview for this file.'}), 404
    # With the file's date in the address, a changed file has a new address: keep it for good.
    keep = 'private, max-age=2592000, immutable' if stamp else 'private, max-age=86400'
    return Response(thumb, mimetype='image/jpeg', headers={'Cache-Control': keep, 'X-Content-Type-Options': 'nosniff'})


@app.get('/api/preview')
def preview():
    """A screen-size JPEG of a picture for the viewer (also of those a browser cannot show,
    like HEIC). The original is for zooming and downloading."""
    session, refused = need_session()
    if refused:
        return refused
    _, path, rel, bad = target(session, request.args)
    if bad:
        return bad
    if not rel or not rel.lower().endswith(hub_thumbs.PICTURE_TYPES):
        return jsonify({'error': 'No preview for this file.'}), 404
    return _thumb_response(path, as_user(session), str(request.args.get('v') or ''), large=True)


# ── Videos a browser cannot play: a converted copy, made when asked ─────────

_converter = hub_video.Converter(lambda: os.path.dirname(_thumb_dir()))


def _video_target(session: dict[str, Any], args: Any):
    """(path, name, size, key, error response) for a video the person may open."""
    share, path, rel, bad = target(session, args)
    if bad:
        return None, '', 0, '', bad
    name = os.path.basename(rel)
    if not rel or not hub_video.is_video(name):
        return None, '', 0, '', (jsonify({'error': 'This is not a video.'}), 404)
    user = as_user(session)
    size = files_manager.file_size(path, user=user)
    if size is None:
        return None, '', 0, '', (jsonify({'error': 'The video could not be read.'}), 404)
    key = hub_video.Converter.key(user, path, size, str(args.get('v') or ''))
    return path, name, size, key, None


def _video_status(key: str, args: Any) -> dict[str, Any]:
    status = _converter.status(key)
    status['ffmpeg'] = hub_video.ffmpeg() is not None
    if status['state'] == 'ready':
        status['url'] = '/api/video/stream?' + '&'.join(f'{k}={quote(str(args.get(k) or ""), safe="")}' for k in ('share', 'path', 'v'))
    return status


@app.get('/api/video')
def video_info():
    """Whether a converted copy of a video exists or is being made."""
    session, refused = need_session()
    if refused:
        return refused
    path, _, _, key, bad = _video_target(session, request.args)
    if bad or path is None:
        return bad
    return jsonify(_video_status(key, request.args))


@app.post('/api/video/convert')
def video_convert():
    """Starts making a copy that every browser plays (H.264 + AAC, at most 720 pixels high)."""
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    path, name, size, key, bad = _video_target(session, data)
    if bad or path is None:
        return bad
    user = as_user(session)
    status = _converter.start(key, name, size, lambda: files_manager.open_stream(path, user=user)[0] or [])
    status['ffmpeg'] = hub_video.ffmpeg() is not None
    return jsonify(status)


@app.get('/api/video/stream')
def video_stream():
    """The converted copy, with Range requests so the player can jump around."""
    session, refused = need_session()
    if refused:
        return refused
    path, _, _, key, bad = _video_target(session, request.args)
    if bad or path is None:
        return bad
    out = _converter.output(key)
    if not os.path.isfile(out):
        return jsonify({'error': 'There is no converted copy of this video yet.'}), 404
    os.utime(out, None)
    from flask import send_file
    response = send_file(out, mimetype='video/mp4', conditional=True, max_age=0)
    response.headers['Cache-Control'] = 'private, max-age=600'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    return response


def _zip_response(stream, name: str):
    return Response(stream, mimetype='application/zip', direct_passthrough=True, headers={
        'Content-Disposition': f"attachment; filename*=UTF-8''{quote(name + '.zip')}",
        'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store'})


@app.get('/api/zip')
def zip_folder():
    """A folder (or a whole share) as one ZIP download, made while it downloads."""
    session, refused = need_session()
    if refused:
        return refused
    share, path, rel, bad = target(session, request.args)
    if bad:
        return bad
    stream, error = files_manager.open_zip(path, user=as_user(session))
    if stream is None:
        return jsonify({'error': error or 'This folder could not be read.'}), 404
    return _zip_response(stream, os.path.basename(rel) if rel else share['name'])


@app.post('/api/zip-link')
def zip_link():
    """A download link (like /api/link) for chosen files and folders of one folder as one ZIP: the
    ZIP is made while it downloads."""
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    share, path, rel, bad = target(session, data)
    if bad:
        return bad
    names = [str(n) for n in data.get('names') or [] if n] if isinstance(data.get('names'), list) else []
    if not names or len(names) > 200:
        return jsonify({'error': 'Choose what to put in the ZIP.'}), 400
    token = secrets.token_urlsafe(32)
    with _lock:
        now = time.time()
        for t in [t for t, v in _links.items() if v['expires'] < now]:
            del _links[t]
        _links[token] = {'path': path, 'name': os.path.basename(rel) if rel else share['name'], 'user': as_user(session),
                         'zip': names, 'inline': False, 'expires': now + LINK_TTL_SECONDS}
    return jsonify({'url': f'/api/get/{token}', 'expires_in': LINK_TTL_SECONDS})


@app.post('/api/unzip')
def unzip_here():
    """Unpack a ZIP file into a new folder next to it."""
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    _, path, _, bad = target(session, data, write=True)
    if bad:
        return bad
    return _helper_answer(*files_manager.run_helper(['files-unzip', path, str(data.get('name') or '')],
                                                    user=as_user(session), timeout=3600))


@app.get('/api/size')
def size_of():
    """How much a file or folder holds (bytes, files, folders)."""
    session, refused = need_session()
    if refused:
        return refused
    _, path, _, bad = target(session, request.args)
    if bad:
        return bad
    return _helper_answer(*files_manager.run_helper(['files-size', path, str(request.args.get('name') or '')],
                                                    user=as_user(session), timeout=120))


# Uploads arrive in pieces of up to PIECE_LIMIT_BYTES, so big files work, a
# dropped connection continues where it stopped, and the web server never
# holds more than one piece on the system disk.
PIECE_LIMIT_BYTES = 64 * 1024 ** 2


@app.get('/api/upload/status')
def upload_status():
    session, refused = need_session()
    if refused:
        return refused
    _, path, _, bad = target(session, request.args, write=True)
    if bad:
        return bad
    return _helper_answer(*files_manager.run_helper(['files-part-size', path, str(request.args.get('name') or '')],
                                                    user=as_user(session)))


@app.post('/api/upload/piece')
def upload_piece():
    session, refused = need_session()
    if refused:
        return refused
    _, path, _, bad = target(session, request.args, write=True)
    if bad:
        return bad
    if (request.content_length or 0) > PIECE_LIMIT_BYTES:
        return jsonify({'error': 'Pieces are at most 64 MB.'}), 413
    offset = str(request.args.get('offset') or '0')
    if not offset.isdigit():
        return jsonify({'error': 'Invalid offset.'}), 400
    return _helper_answer(*files_manager.pipe_helper(
        ['files-part-write', path, str(request.args.get('name') or ''), offset], request.stream, user=as_user(session)))


@app.post('/api/upload/finish')
def upload_finish():
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    _, path, _, bad = target(session, data, write=True)
    if bad:
        return bad
    size = str(data.get('size') if data.get('size') is not None else '')
    if not size.isdigit():
        return jsonify({'error': 'Invalid size.'}), 400
    if data.get('replace') is True:
        # A changed text file: the old one goes to the trash (so it can come
        # back), then the new one takes its name.
        share = shares_for(session)[str(data.get('share'))]
        trashed, error = files_manager.run_helper(
            ['files-trash', share.get('root', share['path']), path, str(data.get('name') or '')], user=as_user(session))
        if trashed is None:
            return jsonify({'error': error}), 409
    result, error = _noted(files_manager.run_helper(_finish_args(path, data, size), user=as_user(session)),
                           session, 'upload', path, [str(data.get('name') or '')])
    return _helper_answer(result, error, 201)


def _finish_args(path: str, data: dict[str, Any], size: str) -> list[str]:
    """files-part-finish, with the file's own date when the browser sent it."""
    name = str(data.get('name') or '')
    try:
        mtime = int(float(data.get('modified') or 0) / 1000)   # JavaScript File.lastModified, in ms
    except (TypeError, ValueError):
        mtime = 0
    if mtime > 0:
        return ['files-part-finish-dated', path, name, size, str(mtime)]
    return ['files-part-finish', path, name, size]


@app.post('/api/upload/abort')
def upload_abort():
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    _, path, _, bad = target(session, data, write=True)
    if bad:
        return bad
    return _helper_answer(*files_manager.run_helper(['files-part-abort', path, str(data.get('name') or '')],
                                                    user=as_user(session)))


@app.post('/api/mkdir')
def mkdir():
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    _, path, _, bad = target(session, data, write=True)
    if bad:
        return bad
    return _helper_answer(*_noted(files_manager.run_helper(['files-mkdir', path, str(data.get('name') or '')],
                                                           user=as_user(session)),
                                  session, 'folder', path, [str(data.get('name') or '')]))


@app.post('/api/rename')
def rename():
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    _, path, _, bad = target(session, data, write=True)
    if bad:
        return bad
    old, new = str(data.get('old') or ''), str(data.get('new') or '')
    result, error = files_manager.run_helper(['files-rename', path, old, new], user=as_user(session))
    if result is not None:
        _forget_thumbs(path, [old])
    return _helper_answer(*_noted((result, error), session, 'rename', path, [old], new=[new]))


RENAME_MANY_MAX = 1000


@app.post('/api/rename-many')
def rename_many():
    """Rename several items of one folder: {"share", "path", "names": [[old, new], ...]}.
    New names may swap with old ones of the same batch (a.jpg <-> b.jpg): those go through
    a hidden name first. Nothing is renamed over an item that stays."""
    session, refused = need_session()
    if refused:
        return refused
    data = _json_object()
    _, path, _, bad = target(session, data, write=True)
    if bad:
        return bad
    pairs = data.get('names')
    if not isinstance(pairs, list) or not pairs or len(pairs) > RENAME_MANY_MAX \
            or any(not isinstance(p, list) or len(p) != 2 or not all(isinstance(x, str) for x in p) for p in pairs):
        return jsonify({'error': 'Choose what to rename.'}), 400
    pairs = [(old, new.strip()) for old, new in pairs if old != new.strip()]
    olds = [old for old, _ in pairs]
    news = [new for _, new in pairs]
    if len(set(olds)) != len(olds):
        return jsonify({'error': 'An item is in the list twice.'}), 400
    if len(set(news)) != len(news):
        twice = next(n for n in news if news.count(n) > 1)
        return jsonify({'error': f'Two items would both be called "{twice}".'}), 400
    if any(not n or n in ('.', '..') or '/' in n or '\x00' in n for n in news):
        return jsonify({'error': 'A new name is empty or has a "/" in it.'}), 400
    user = as_user(session)
    entries, error = files_manager.list_entries(path, user=user)
    if entries is None:
        return jsonify({'error': error}), 404
    there = {str(e.get('name')) for e in entries}
    missing = [o for o in olds if o not in there]
    if missing:
        return jsonify({'error': f'"{missing[0]}" is not there any more.'}), 409
    staying = there - set(olds)
    taken = [n for n in news if n in staying]
    if taken:
        return jsonify({'error': f'"{taken[0]}" is already there.'}), 409

    renamed, renamed_from, failed = [], [], []
    moving = set(olds)
    parked = []                         # (hidden name, new name, old name)
    for old, new in pairs:
        if new in moving:               # the name is still used by another item of the batch
            hidden = f'.alvaos-rename-{secrets.token_hex(6)}'
            result, error = files_manager.run_helper(['files-rename', path, old, hidden], user=user)
            if result is None:
                failed.append(f'{old}: {error}')
            else:
                parked.append((hidden, new, old))
            continue
        result, error = files_manager.run_helper(['files-rename', path, old, new], user=user)
        if result is None:
            failed.append(f'{old}: {error}')
        else:
            renamed.append(new)
            renamed_from.append(old)
            moving.discard(old)
    for hidden, new, old in parked:
        result, error = files_manager.run_helper(['files-rename', path, hidden, new], user=user)
        if result is None:
            back, _ = files_manager.run_helper(['files-rename', path, hidden, old], user=user)
            failed.append(f'{old}: {error}' if back is not None else f'{old}: {error} It is called "{hidden}" now.')
        else:
            renamed.append(new)
            renamed_from.append(old)
    if renamed:
        _forget_thumbs(path, renamed_from)
        _note(session, 'rename', path, renamed_from, new=renamed)
    if not renamed:
        return jsonify({'error': '; '.join(failed) or 'Nothing was renamed.', 'failed': failed}), 409
    return jsonify({'success': not failed, 'renamed': renamed, 'failed': failed})


@app.post('/api/copy')
def copy_items():
    """Copy items into a folder of the same share."""
    return _move_or_copy('files-copy')


@app.post('/api/move')
def move():
    """Move items to another folder of the same share."""
    return _move_or_copy('files-move')


def _move_or_copy(operation: str):
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    share, path, _, bad = target(session, data, write=True)
    if bad:
        return bad
    _, dest, _, bad = target(session, {'share': share['name'], 'path': data.get('to')}, write=True)
    if bad:
        return bad
    names = data.get('names') if isinstance(data.get('names'), list) else []
    if not names or len(names) > 500:
        return jsonify({'error': 'Choose what to move.'}), 400
    moved: list[str] = []
    failed: list[str] = []
    for name in names:
        result, problem = files_manager.run_helper([operation, path, str(name), dest], user=as_user(session),
                                                   timeout=3600)
        if result is not None:
            moved.append(str(name))
        else:
            failed.append(f'{name}: {problem}')
    if not moved:
        return jsonify({'error': '; '.join(failed) or 'Nothing was done.'}), 409
    if operation == 'files-move':
        _forget_thumbs(path, moved)
    _note(session, 'copy' if operation == 'files-copy' else 'move', path, moved, to=dest)
    return jsonify({'success': True, 'moved': moved, 'failed': failed})


@app.post('/api/delete')
def delete():
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    share, path, _, bad = target(session, data, write=True)
    if bad:
        return bad
    names = data.get('names') if isinstance(data.get('names'), list) else []
    if not names or len(names) > 500:
        return jsonify({'error': 'Choose what to delete.'}), 400
    moved: list[str] = []
    failed: list[str] = []
    trashed: list[str] = []
    for name in names:
        result, problem = files_manager.run_helper(['files-trash', share.get('root', share['path']), path, str(name)],
                                                   user=as_user(session))
        if result is not None:
            moved.append(str(name))
            # For "Undo" (/api/trash/restore). Not for a folder someone shared with the person: its
            # trash belongs to the one who shared it.
            if result.get('id') and not share.get('granted_by'):
                trashed.append(str(result['id']))
        else:
            failed.append(f'{name}: {problem}')
    if not moved:
        return jsonify({'error': '; '.join(failed) or 'Nothing was deleted.'}), 409
    _forget_thumbs(path, moved)
    _note(session, 'delete', path, moved)
    return jsonify({'success': True, 'moved': moved, 'failed': failed, 'trashed': trashed})


# ── Sharing a folder with people on the NAS (see _granted) ──────────────────

GRANT_ACCESS = ('read', 'write')
MAX_GRANT_PEOPLE = 50


def _people() -> list[str]:
    return sorted(n for n, v in _read_json(USERS_FILE).items() if isinstance(v, dict) and v.get('files_auth'))


def _grant_view(grant: dict[str, Any]) -> dict[str, Any]:
    return {k: grant.get(k) for k in ('id', 'share', 'path', 'to', 'access', 'created_at')}


@app.get('/api/people')
def people():
    """The others who may sign in here, to share a folder with."""
    session, refused = need_session()
    if refused:
        return refused
    return jsonify({'people': [p for p in _people() if p != session['user']]})


@app.get('/api/grants')
def grants_list():
    """The folders this person shared ("mine"), optionally for one folder."""
    session, refused = need_session()
    if refused:
        return refused
    share, rel = request.args.get('share'), request.args.get('path')
    mine = [x for x in _load_grants() if x.get('owner') == session['user']
            and (share is None or (x.get('share') == share and x.get('path') == (rel or '')))]
    return jsonify({'grants': [_grant_view(x) for x in mine]})


@app.post('/api/grants')
def grants_save():
    """Share a folder with people: {share, path, to: [names], access: read|write}.
    An empty `to` stops sharing it."""
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    share, path, rel, bad = target(session, data)
    if bad:
        return bad
    if share.get('granted_by'):
        return jsonify({'error': f'Only {share["granted_by"]} can share this folder further.'}), 403
    access = data.get('access')
    if access not in GRANT_ACCESS:
        return jsonify({'error': 'Choose whether they may only look or also change.'}), 400
    if access == 'write' and share['access'] != 'write':
        return jsonify({'error': f'You can only look at "{share["name"]}", so you can only let others look.'}), 403
    to = data.get('to')
    known = set(_people())
    if not isinstance(to, list) or len(to) > MAX_GRANT_PEOPLE or any(
            not isinstance(p, str) or p not in known or p == session['user'] for p in to):
        return jsonify({'error': 'Choose people who can sign in here.'}), 400
    entries, error = files_manager.list_entries(path, user=as_user(session))
    if entries is None:
        return jsonify({'error': error or 'That is not a folder you can open.'}), 404
    with _lock:
        grants = _load_grants()
        old = next((x for x in grants if x.get('owner') == session['user'] and x.get('share') == share['name']
                    and x.get('path') == rel), None)
        if old:
            grants.remove(old)
        grant = None
        if to:
            grant = {'id': old['id'] if old else secrets.token_hex(6), 'owner': session['user'],
                     'share': share['name'], 'path': rel, 'to': sorted(set(to)), 'access': access,
                     'since': {name: _person_since(name) for name in set(to)},
                     'created_at': old['created_at'] if old else _now().isoformat()}
            grants.append(grant)
        _save_grants(grants)
    folder, name = os.path.split(path.rstrip('/'))
    if to or old:
        _note(session, 'share' if to else 'unshare', folder, [name], new=sorted(set(to)) if to else None)
    return jsonify({'success': True, 'grant': _grant_view(grant) if grant else None})


@app.post('/api/grants/<grant_id>/delete')
def grants_delete(grant_id):
    session, refused = need_session()
    if refused:
        return refused
    with _lock:
        grants = _load_grants()
        keep = [x for x in grants if not (x.get('id') == grant_id
                                         and (x.get('owner') == session['user'] or session['role'] == 'admin'))]
        if len(keep) == len(grants):
            return jsonify({'error': 'This is not shared by you.'}), 404
        _save_grants(keep)
    return jsonify({'success': True})


@app.get('/api/trash')
def trash():
    session, refused = need_session()
    if refused:
        return refused
    share, _, _, bad = target(session, {'share': request.args.get('share'), 'path': ''})
    if bad:
        return bad
    if share.get('granted_by'):
        # The trash belongs to the whole share of the person who shared it.
        return jsonify({'success': True, 'items': [], 'keep_days': 30,
                        'note': f'What you delete here goes to the trash of {share["granted_by"]}.'})
    return _helper_answer(*files_manager.run_helper(['files-trash-list', share['path']], user=as_user(session)),
                          keep_days=30)


@app.post('/api/trash/restore')
def trash_restore():
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    share, _, _, bad = target(session, {'share': data.get('share'), 'path': ''}, write=True)
    if bad:
        return bad
    if share.get('granted_by'):
        return jsonify({'error': f'Ask {share["granted_by"]} to get it back from their trash.'}), 403
    result, error = files_manager.run_helper(['files-trash-restore', share['path'], str(data.get('id') or '')],
                                             user=as_user(session))
    if result is not None and result.get('name'):
        folder = os.path.join(share['path'], str(result.get('folder') or ''))
        _note(session, 'restore', folder, [str(result['name'])])
    return _helper_answer(result, error)


@app.post('/api/trash/empty')
def trash_empty():
    session, refused = need_session()
    if refused:
        return refused
    if session['role'] != 'admin':
        return jsonify({'error': 'Only the admin can empty a trash. Items go by themselves after 30 days.'}), 403
    data = request.get_json(silent=True) or {}
    share, _, _, bad = target(session, {'share': data.get('share'), 'path': ''}, write=True)
    if bad:
        return bad
    return _helper_answer(*files_manager.run_helper(['files-trash-purge', share['path'], '0']))


# ── Share links ──────────────────────────────────────────────────────────────
# A link to a file or folder that anyone with it can open, read-only, as the
# person who made it (so it never shows more than they may see). Optional
# password and expiry; every link is listed and can be removed.

LINKS_FILE = os.path.join(STATE_DIR, 'files_links.json')
SECRET_FILE = os.path.join(STATE_DIR, 'files_secret')
LINK_DAYS = (0, 1, 7, 30, 90)
DROP_LIMITS_GB = (0, 1, 5, 20, 100)   # how much an upload link takes in all; 0 = up to the share's space
DOWNLOAD_LIMITS = (0, 1, 5, 10, 50)   # how often a view link may be downloaded; 0 = no limit


def _secret() -> bytes:
    try:
        with open(SECRET_FILE, 'rb') as f:
            data = f.read()
        if len(data) >= 32:
            return data
    except OSError:
        pass
    data = secrets.token_bytes(32)
    fd = os.open(SECRET_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(data)
    return data


def _load_links() -> dict[str, dict[str, Any]]:
    links = _read_json(LINKS_FILE)
    now = _now().isoformat()
    return {k: v for k, v in links.items() if isinstance(v, dict) and (not v.get('expires_at') or v['expires_at'] > now)}


def _save_links(links: dict[str, dict[str, Any]]) -> None:
    os.makedirs(STATE_DIR, exist_ok=True)
    tmp = f'{LINKS_FILE}.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(links, f, indent=1)
    os.replace(tmp, LINKS_FILE)


def _public_link(link: dict[str, Any], token: str) -> dict[str, Any]:
    return {'id': link['id'], 'url': f'/s/{token}', 'share': link['share'], 'path': link['path'],
            'name': link['name'], 'kind': link['kind'], 'mode': link.get('mode', 'view'),
            'max_bytes': link.get('max_bytes'), 'received': link.get('received', 0), 'owner': link['owner'],
            'new_files': int(link.get('new_files') or 0), 'last_upload': link.get('last_upload'),
            'created_at': link['created_at'], 'expires_at': link.get('expires_at'),
            'opens': int(link.get('opens') or 0), 'last_opened': link.get('last_opened'),
            'downloads': int(link.get('downloads') or 0), 'max_downloads': link.get('max_downloads'),
            'has_password': bool(link.get('password'))}


@app.post('/api/links')
def create_link():
    session, refused = need_session()
    if refused:
        return refused
    data = request.get_json(silent=True) or {}
    share, path, rel, bad = target(session, data)
    if bad:
        return bad
    if not rel:
        return jsonify({'error': 'Share a folder or file inside the shared folder, not all of it.'}), 400
    if share.get('granted_by'):
        return jsonify({'error': f'Only {share["granted_by"]} can make links for this folder.'}), 403
    try:
        days = int(data.get('days', 7))
    except (TypeError, ValueError):
        days = -1
    if days not in LINK_DAYS:
        return jsonify({'error': 'Choose how long the link works.'}), 400
    password = str(data.get('password') or '')
    if password and len(password) < 4:
        return jsonify({'error': 'Use at least 4 characters for the link password.'}), 400
    kind = 'folder' if data.get('kind') == 'folder' else 'file'
    mode = 'upload' if data.get('mode') == 'upload' else 'view'
    if mode == 'upload' and kind != 'folder':
        return jsonify({'error': 'Upload links are for folders.'}), 400
    if mode == 'upload' and share['access'] != 'write':
        return jsonify({'error': f'You can only look at "{share["name"]}", so nobody can upload there through you.'}), 403
    try:
        max_gb = int(data.get('max_gb') or 0) if mode == 'upload' else 0
    except (TypeError, ValueError):
        max_gb = -1
    if max_gb not in DROP_LIMITS_GB:
        return jsonify({'error': 'Choose how much people may upload.'}), 400
    try:
        max_downloads = int(data.get('max_downloads') or 0) if mode == 'view' else 0
    except (TypeError, ValueError):
        max_downloads = -1
    if max_downloads not in DOWNLOAD_LIMITS:
        return jsonify({'error': 'Choose how often the link may be downloaded.'}), 400
    from password_utils import hash_password
    token = secrets.token_urlsafe(18)
    link = {'id': secrets.token_hex(6), 'share': share['name'], 'path': rel, 'name': os.path.basename(rel),
            'kind': kind, 'mode': mode, 'max_bytes': max_gb * 1024 ** 3 if max_gb else None, 'received': 0,
            'max_downloads': max_downloads or None, 'downloads': 0, 'opens': 0,
            'owner': session['user'], 'role': session['role'], 'created_at': _now().isoformat(),
            'expires_at': (_now() + timedelta(days=days)).isoformat() if days else None,
            'password': hash_password(password) if password else None}
    with _lock:
        links = _load_links()
        links[token] = link
        _save_links(links)
    _note(session, 'link', os.path.dirname(path.rstrip('/')), [link['name']])
    return jsonify({'success': True, **_public_link(link, token)}), 201


@app.get('/api/links')
def list_links():
    session, refused = need_session()
    if refused:
        return refused
    with _lock:
        links = _load_links()
    mine = [_public_link(v, k) for k, v in links.items()
            if session['role'] == 'admin' or v.get('owner') == session['user']]
    return jsonify({'links': sorted(mine, key=lambda x: x['created_at'], reverse=True)})


@app.post('/api/links/seen')
def links_seen():
    """The person has looked at the list: the "new" counts start again."""
    session, refused = need_session()
    if refused:
        return refused
    with _lock:
        links = _load_links()
        changed = False
        for v in links.values():
            if v.get('owner') == session['user'] and v.get('new_files'):
                v['new_files'] = 0
                changed = True
        if changed:
            _save_links(links)
    return jsonify({'success': True})


@app.post('/api/links/<link_id>/delete')
def delete_link(link_id):
    session, refused = need_session()
    if refused:
        return refused
    with _lock:
        links = _load_links()
        token = next((k for k, v in links.items() if v.get('id') == link_id), None)
        if token is None:
            return jsonify({'error': 'This link does not exist any more.'}), 404
        if session['role'] != 'admin' and links[token].get('owner') != session['user']:
            return jsonify({'error': 'Only the person who made a link can remove it.'}), 403
        gone = links.pop(token)
        _save_links(links)
    _note_unlink(session, [gone])
    return jsonify({'success': True})


@app.post('/api/links/end-all')
def end_all_links():
    """Remove every link this person made (an admin's too: only their own)."""
    session, refused = need_session()
    if refused:
        return refused
    with _lock:
        links = _load_links()
        mine = [k for k, v in links.items() if v.get('owner') == session['user']]
        gone = [links.pop(token) for token in mine]
        if mine:
            _save_links(links)
    _note_unlink(session, gone)
    return jsonify({'success': True, 'removed': len(mine)})


def _note_unlink(session: dict[str, Any], gone: list[dict[str, Any]]) -> None:
    shares = shares_for({'user': session['user'], 'role': session['role']})
    for link in gone:
        share = shares.get(str(link.get('share') or ''))
        if share:
            folder = os.path.dirname(os.path.join(share['path'], str(link.get('path') or '')).rstrip('/'))
            _note(session, 'unlink', folder, [str(link.get('name') or '')])


def _used_up(link: dict[str, Any]) -> bool:
    limit = link.get('max_downloads')
    return bool(limit) and int(link.get('downloads') or 0) >= int(limit or 0)


def _take_download(token: str) -> bool:
    """Count one download of a view link; False when it may not be downloaded any more."""
    with _lock:
        links = _load_links()
        link = links.get(token)
        if not link or _used_up(link):
            return False
        link['downloads'] = int(link.get('downloads') or 0) + 1
        _save_links(links)
    return True


def _count_open(token: str) -> None:
    with _lock:
        links = _load_links()
        if token in links:
            links[token]['opens'] = int(links[token].get('opens') or 0) + 1
            links[token]['last_opened'] = datetime.now(UTC).isoformat(timespec='seconds')
            _save_links(links)


def _close(stream: Any) -> None:
    close = getattr(stream, 'close', None)
    if close:
        close()


def _unlock_value(token: str) -> str:
    import hmac
    return hmac.new(_secret(), token.encode(), hashlib.sha256).hexdigest()


def opened_link(token: str, upload: bool = False):
    """(link, base path, owner account, error response) for a visitor.
    Upload links ("drop box") only take files; view links only give them."""
    with _lock:
        link = _load_links().get(token)
    if not link:
        return None, None, None, (jsonify({'error': 'This link does not work any more. It may have expired '
                                                    'or been removed.'}), 404)
    if link.get('password'):
        import hmac
        if not hmac.compare_digest(request.cookies.get(f'alvaos_link_{link["id"]}', ''), _unlock_value(token)):
            return link, None, None, (jsonify({'error': 'This link needs a password.', 'needs_password': True}), 401)
    if upload != (link.get('mode') == 'upload'):
        return None, None, None, (jsonify({'error': 'This link does not allow that.'}), 403)
    if _used_up(link):
        return None, None, None, (jsonify({'error': 'This link has been downloaded as often as it may. '
                                                    'Ask the person who sent it for a new one.'}), 410)
    owner = {'user': link['owner'], 'role': link.get('role', 'user')}
    share = shares_for(owner).get(link['share'])
    if not share or (upload and share['access'] != 'write'):
        return None, None, None, (jsonify({'error': 'This link does not work any more.'}), 404)
    base, _, error = files_manager.resolve({'s': share}, share['name'], link['path'])
    if error or base is None:
        return None, None, None, (jsonify({'error': 'This link does not work any more.'}), 404)
    return link, base, as_user(owner), None


def _inside_link(link: dict[str, Any], base: str, sub: str):
    """The path a visitor asks for, inside the link's folder (or the file itself)."""
    if link['kind'] == 'file':
        return (base, link['name']) if not sub else (None, '')
    rel = files_manager.clean_relative_path(sub)
    if rel is None:
        return None, ''
    return (os.path.join(base, rel) if rel else base), rel


@app.get('/api/public/<token>')
def public_info(token):
    with _lock:
        stored = _load_links().get(token) or {}
    link, _, _, bad = opened_link(token, upload=stored.get('mode') == 'upload')
    if bad:
        return bad
    room = None if not link.get('max_bytes') else max(0, int(link['max_bytes']) - int(link.get('received') or 0))
    _count_open(token)
    left = None if not link.get('max_downloads') else max(0, int(link['max_downloads']) - int(link.get('downloads') or 0))
    return jsonify({'downloads_left': left, 'name': link['name'], 'kind': link['kind'], 'mode': link.get('mode', 'view'), 'room_bytes': room,
                    'owner': link['owner'],
                    'expires_at': link.get('expires_at'), 'nas_name': socket.gethostname().split('.')[0]})


@app.post('/api/public/<token>/unlock')
def public_unlock(token):
    if _limited(request.remote_addr or ''):
        return jsonify({'error': 'Too many attempts. Wait a few minutes.'}), 429
    with _lock:
        link = _load_links().get(token)
    if not link or not link.get('password'):
        return jsonify({'error': 'This link does not work any more.'}), 404
    ok, _ = verify_password(str((request.get_json(silent=True) or {}).get('password') or ''), link['password'])
    if not ok:
        return jsonify({'error': 'That password is not right.'}), 401
    response = jsonify({'success': True})
    response.set_cookie(f'alvaos_link_{link["id"]}', _unlock_value(token), max_age=7 * 86400, httponly=True,
                        samesite='Lax', secure=request.is_secure, path='/')
    return response


@app.get('/api/public/<token>/list')
def public_list(token):
    link, base, owner, bad = opened_link(token)
    if bad:
        return bad
    if link['kind'] != 'folder':
        return jsonify({'error': 'This link is a file.'}), 400
    path, rel = _inside_link(link, base, request.args.get('path', ''))
    if path is None:
        return jsonify({'error': 'Invalid path.'}), 404
    entries, error = files_manager.list_entries(path, user=owner)
    if entries is None:
        return jsonify({'error': error}), 404
    return jsonify({'path': rel, 'entries': [e for e in entries if not str(e.get('name', '')).startswith('.')]})


def _public_stream(token: str, inline: bool):
    link, base, owner, bad = opened_link(token)
    if bad:
        return bad
    sub = request.args.get('path', '')
    path, rel = _inside_link(link, base, sub)
    if path is None or (link['kind'] == 'folder' and not rel):
        return jsonify({'error': 'Choose a file.'}), 404
    name = os.path.basename(path)
    size = files_manager.file_size(path, user=owner)
    part, ok = files_manager.parse_range(request.headers.get('Range'), size or 0) if size is not None else (None, True)
    if not ok:
        return Response(status=416, headers={'Content-Range': f'bytes */{size}'})
    stream, error = files_manager.open_stream(path, part=part, user=owner)
    if stream is None:
        return jsonify({'error': error or 'The file could not be read.'}), 404
    # A video or a resumed download asks again for later parts: only a read from the start counts.
    if (not part or part[0] == 0) and not _take_download(token):
        _close(stream)
        return jsonify({'error': 'This link has been downloaded as often as it may.'}), 410
    mime, shown_inline = files_manager.content_type(name, inline)
    headers = {
        'Content-Disposition': f"{'inline' if shown_inline else 'attachment'}; filename*=UTF-8''{quote(name)}",
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'private, max-age=600',
        'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; media-src 'self'; "
                                   "style-src 'unsafe-inline'" + ('' if mime == 'application/pdf' else '; sandbox'),
    }
    if size is not None:
        headers['Accept-Ranges'] = 'bytes'
        headers['Content-Length'] = str(part[1] if part else size)
    if part:
        headers['Content-Range'] = f'bytes {part[0]}-{part[0] + part[1] - 1}/{size}'
    return Response(stream, status=206 if part else 200, mimetype=mime, headers=headers, direct_passthrough=True)


@app.get('/api/public/<token>/file')
def public_file(token):
    return _public_stream(token, request.args.get('inline') == '1')


@app.get('/api/public/<token>/thumb')
def public_thumb(token):
    link, base, owner, bad = opened_link(token)
    if bad:
        return bad
    path, rel = _inside_link(link, base, request.args.get('path', ''))
    if path is None or not path.lower().endswith(THUMB_TYPES):
        return jsonify({'error': 'No preview.'}), 404
    return _thumb_response(path, owner, str(request.args.get('v') or ''))


@app.get('/api/public/<token>/zip')
def public_zip(token):
    link, base, owner, bad = opened_link(token)
    if bad:
        return bad
    if link['kind'] != 'folder':
        return jsonify({'error': 'This link is a file.'}), 400
    path, rel = _inside_link(link, base, request.args.get('path', ''))
    if path is None:
        return jsonify({'error': 'Invalid path.'}), 404
    stream, error = files_manager.open_zip(path, user=owner)
    if stream is None:
        return jsonify({'error': error or 'This folder could not be read.'}), 404
    if not _take_download(token):
        _close(stream)
        return jsonify({'error': 'This link has been downloaded as often as it may.'}), 410
    return _zip_response(stream, os.path.basename(rel) if rel else link['name'])


# ── Upload links ("drop box"): visitors add files, see nothing ─────────────

def _drop_target(token: str):
    """(folder, owner, error) for a visitor's upload request."""
    if request.method != 'GET' and request.headers.get('X-AlvaOS-Files') != '1':
        return None, None, (jsonify({'error': 'Request refused.'}), 403)
    _, base, owner, bad = opened_link(token, upload=True)
    return base, owner, bad


def _free_upload_name(base: str, owner: str | None, name: str) -> tuple[str | None, int, str]:
    """The name an upload is saved under, never over an existing file:
    "photo.jpg", then "photo (2).jpg", ... An unfinished upload with that name
    is continued. Returns (name, bytes already there, error)."""
    entries, error = files_manager.list_entries(base, user=owner)
    if entries is None:
        return None, 0, error or 'The folder could not be read.'
    taken = {str(e.get('name')) for e in entries}
    stem, ext = os.path.splitext(name)
    if not stem:
        stem, ext = name, ''
    for n in range(1, 1000):
        candidate = name if n == 1 else f'{stem} ({n}){ext}'
        if candidate in taken:
            continue
        result, error = files_manager.run_helper(['files-part-size', base, candidate], user=owner)
        if result is None:
            return None, 0, error
        return candidate, int(result.get('size') or 0), ''
    return None, 0, 'Too many files with this name.'


def _public_name_ok(name: str) -> bool:
    return bool(name) and '/' not in name and '\x00' not in name and not name.startswith('.') \
        and len(name.encode()) <= 240


@app.post('/api/public/<token>/upload/start')
def public_upload_start(token):
    base, owner, bad = _drop_target(token)
    if bad:
        return bad
    name = str((request.get_json(silent=True) or {}).get('name') or '').strip()
    if not _public_name_ok(name):
        return jsonify({'error': 'This file name cannot be used.'}), 400
    if not _room_left(token, 1):
        return jsonify({'error': 'This link has taken all it may. Ask the person who sent it for more room.'}), 413
    chosen, size, error = _free_upload_name(base, owner, name)
    if chosen is None:
        return jsonify({'error': error}), 409
    return jsonify({'name': chosen, 'size': size})


def _room_left(token: str, adding: int) -> bool:
    """Whether an upload link with a size limit can take `adding` more bytes."""
    with _lock:
        link = _load_links().get(token) or {}
    limit = link.get('max_bytes')
    return not limit or int(link.get('received') or 0) + adding <= int(limit)


def _count_received(token: str, added: int) -> None:
    if added <= 0:
        return
    with _lock:
        links = _load_links()
        if token in links:
            links[token]['received'] = int(links[token].get('received') or 0) + added
            _save_links(links)


def _count_file(token: str) -> None:
    with _lock:
        links = _load_links()
        if token in links:
            links[token]['new_files'] = int(links[token].get('new_files') or 0) + 1
            links[token]['last_upload'] = datetime.now(UTC).isoformat(timespec='seconds')
            _save_links(links)


@app.post('/api/public/<token>/upload/piece')
def public_upload_piece(token):
    base, owner, bad = _drop_target(token)
    if bad:
        return bad
    length = request.content_length or 0
    if length > PIECE_LIMIT_BYTES:
        return jsonify({'error': 'Pieces are at most 64 MB.'}), 413
    offset = str(request.args.get('offset') or '0')
    if not offset.isdigit():
        return jsonify({'error': 'Invalid offset.'}), 400
    if not length or not _room_left(token, length):
        return jsonify({'error': 'This link has taken all it may. Ask the person who sent it for more room.'}), 413
    result, error = files_manager.pipe_helper(
        ['files-part-write', base, str(request.args.get('name') or ''), offset], request.stream, user=owner)
    if result is not None:
        _count_received(token, int(result.get('size') or 0) - int(offset))
    return _helper_answer(result, error)


@app.post('/api/public/<token>/upload/finish')
def public_upload_finish(token):
    base, owner, bad = _drop_target(token)
    if bad:
        return bad
    data = request.get_json(silent=True) or {}
    size = str(data.get('size') if data.get('size') is not None else '')
    if not size.isdigit():
        return jsonify({'error': 'Invalid size.'}), 400
    if not _public_name_ok(str(data.get('name') or '').strip()):
        return jsonify({'error': 'This file name cannot be used.'}), 400
    result, error = files_manager.run_helper(_finish_args(base, data, size), user=owner)
    if result is not None:
        _count_file(token)
        _note(None, 'drop', base, [str(data.get('name') or '').strip()])
    return _helper_answer(result, error, 201)


@app.get('/alvaos-ca.crt')
def authority_certificate():
    """The NAS's own authority, to trust on a phone (see Settings › Sign-in & security)."""
    import tls_manager
    try:
        with open(tls_manager.paths()['ca.crt'], 'rb') as f:
            data = f.read()
    except OSError:
        return jsonify({'error': 'HTTPS is not set up yet.'}), 404
    return Response(data, mimetype='application/x-x509-ca-cert',
                    headers={'Content-Disposition': 'attachment; filename="alvaos.crt"'})


@app.get('/s/<token>')
def share_page(token):
    return send_from_directory(APP_ROOT, 'share.html')


# ── Other Hub apps (their own modules) ───────────────────────────────────────

hub_data.setup(need_session=need_session, shares_for=shares_for, as_user=as_user, read_json=_read_json,
               shares_file=lambda: SHARES_FILE, state_dir=lambda: STATE_DIR, users_file=lambda: USERS_FILE)
app.register_blueprint(hub_calendar.bp)
app.register_blueprint(hub_proof.bp)
app.register_blueprint(hub_chat.bp)
app.register_blueprint(hub_contacts.bp)
app.register_blueprint(hub_caldav.bp)
app.register_blueprint(hub_photos_sync.bp)
app.register_blueprint(hub_albums.bp)
hub_media_library.setup(need_session=need_session, shares_for=shares_for, as_user=as_user, state_dir=lambda: STATE_DIR,
                        cache_dir=lambda: os.path.dirname(_thumb_dir()))
app.register_blueprint(hub_media_library.bp)


# ── The app itself ───────────────────────────────────────────────────────────

# Scripts and styles of the page carry the version of the whole app in their address, so a browser
# may keep them for good: an updated NAS sends a page with new addresses. The page itself and the
# service worker are always asked for again.
_REFERENCE = re.compile(r'\b((?:src|href)="/?[\w.-]+\.(?:js|css))"')
_app_versions: dict[tuple, str] = {}


def _app_version() -> str:
    """Changes when any script or style of the Hub does."""
    files = sorted(e.path for e in os.scandir(APP_ROOT) if e.name.endswith(('.js', '.css')))
    files.append(os.path.join(APP_ROOT, '..', 'passkey-client.js'))
    stamp = []
    for path in files:
        try:
            info = os.stat(path)
        except OSError:
            continue
        stamp.append((path, info.st_mtime_ns, info.st_size))
    key = tuple(stamp)
    if key not in _app_versions:
        digest = hashlib.sha256()
        for path, _, _ in stamp:
            with open(path, 'rb') as f:
                digest.update(os.path.basename(path).encode() + b'\0' + f.read() + b'\0')
        _app_versions.clear()
        _app_versions[key] = digest.hexdigest()[:12]
    return _app_versions[key]


def _written(text: str, mimetype: str) -> Response:
    response = Response(text, mimetype=mimetype, headers={'Cache-Control': 'no-cache'})
    response.set_etag(hashlib.sha256(text.encode()).hexdigest()[:24])
    response.make_conditional(request)
    return response


def _keep_if_current(response: Response) -> Response:
    """For good only under the address of the version that is really sent (not during an update)."""
    if response.status_code in (200, 304) and request.args.get('v') == _app_version():
        response.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
    return response


@app.get('/')
def index():
    with open(os.path.join(APP_ROOT, 'index.html'), encoding='utf-8') as f:
        page = f.read()
    version = _app_version()
    return _written(_REFERENCE.sub(lambda m: f'{m.group(1)}?v={version}"', page), 'text/html')


@app.get('/sw.js')
def service_worker():
    with open(os.path.join(APP_ROOT, 'sw.js'), encoding='utf-8') as f:
        script = f.read()
    return _written(script.replace("const VERSION = '';", f"const VERSION = '{_app_version()}';"), 'text/javascript')


@app.get('/<path:name>')
def asset(name):
    if name.startswith('api/'):
        return jsonify({'error': 'Not found'}), 404
    if name == 'index.html':
        return index()
    response = send_from_directory(APP_ROOT, name)
    return _keep_if_current(response) if name.endswith(('.js', '.css')) else response


@app.before_request
def public_links_need_files():
    """Share links are part of Files: while Files is off in the Hub, they do not open."""
    if request.path.startswith(('/api/public/', '/s/')) and not hub_apps.load()['apps']['files']['enabled']:
        return jsonify({'error': 'This link does not work at the moment.'}), 404
    return None


@app.before_request
def send_to_https():
    """While "HTTPS only" is on (Settings › Sign-in & security), plain HTTP is
    redirected; the certificate stays reachable for new devices."""
    if (request.remote_addr or '') in ('127.0.0.1', '::1'):
        return None
    import tls_manager
    from flask import redirect
    target = tls_manager.redirect_to_https(request, tls_manager.PORTS['files'], keep=('/alvaos-ca.crt', '/api/nas-proof'))
    return redirect(target, code=308) if target else None


_embed_ports_seen: dict[str, Any] = {'at': 0.0, 'ports': []}


def _embed_origins() -> str:
    """The origins of the Hub's own app proxies on this address (docs/HUB.md), for frames and scripts.

    The page may show an app or load the editor's script only from there, and only from the host
    name it was opened with: no other site is allowed in."""
    host = (request.host or '').rsplit(':', 1)[0] if not request.host.endswith(']') else request.host
    if not re.fullmatch(r'[A-Za-z0-9.\-]+|\[[0-9A-Fa-f:.]+\]', host or ''):
        return ''
    now = time.time()
    if now - _embed_ports_seen['at'] > 5:
        try:
            _embed_ports_seen.update(at=now, ports=sorted(hub_apps.embed_targets()))
        except Exception:  # noqa: BLE001 - the page works without them
            _embed_ports_seen.update(at=now, ports=[])
    return ' '.join(f'http://{host}:{port}' for port in _embed_ports_seen['ports'])


COMPRESSIBLE = ('text/html', 'text/css', 'text/plain', 'text/javascript', 'application/javascript',
                'application/json', 'application/manifest+json', 'image/svg+xml')
_compressed: dict[tuple[str, str], bytes] = {}       # the app's own files, compressed once per version


@app.after_request
def compress(response):
    """The page, its scripts and long lists travel compressed (a fifth of the size on a phone).
    Never a download or anything with a Range."""
    if response.status_code != 200 or response.mimetype not in COMPRESSIBLE or 'Content-Encoding' in response.headers \
            or 'gzip' not in request.accept_encodings or 'Range' in request.headers \
            or request.path.startswith(('/api/get/', '/api/public/')):
        return response
    static = not request.path.startswith('/api/')
    if not static and response.is_streamed:
        return response
    etag = response.get_etag()[0] or ''
    key = (request.path, etag)
    packed = _compressed.get(key) if static and etag else None
    if packed is None:
        response.direct_passthrough = False
        data = response.get_data()
        if len(data) < 1400:
            return response
        packed = gzip.compress(data, 6 if not static else 9, mtime=0)
        if static and etag:
            if len(_compressed) > 64:
                _compressed.clear()
            _compressed[key] = packed
    else:
        response.close()              # the file that was opened for it is not needed
        response.direct_passthrough = False
    response.set_data(packed)
    response.headers['Content-Encoding'] = 'gzip'
    response.headers['Content-Length'] = str(len(packed))
    response.headers.pop('Accept-Ranges', None)
    response.vary.add('Accept-Encoding')
    if etag:
        response.set_etag(etag, weak=True)
    return response


@app.after_request
def headers(response):
    response.headers.setdefault('X-Content-Type-Options', 'nosniff')
    response.headers.setdefault('X-Frame-Options', 'DENY')
    response.headers.setdefault('Referrer-Policy', 'same-origin')
    origins = _embed_origins()
    response.headers.setdefault(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; "
        f"style-src 'self' 'unsafe-inline'; script-src 'self' {origins}; frame-src 'self' {origins}; "
        "frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
    return response


def keep_embed_proxies(interval: float = 5.0) -> None:
    """The proxies of the apps shown in the Hub's window follow the admin's settings."""
    proxies = embed_proxy.EmbedProxies()
    last: dict[int, int] = {}
    while True:
        try:
            wanted = hub_apps.embed_targets()
            if wanted != last or not proxies.thread:
                proxies.sync(wanted)
                last = wanted
        except Exception as exc:  # noqa: BLE001 - the Hub goes on without the window apps
            print(f'Embedded apps: {exc}')
        time.sleep(interval)


def main() -> None:
    _converter.forget_work()
    threading.Thread(target=keep_embed_proxies, name='embed-sync', daemon=True).start()
    try:
        import waitress
    except ImportError:
        import files_dav
        import tls_manager
        files_dav.serve_in_background()
        tls_manager.serve_in_background(app, tls_manager.PORTS['files'], 'AlvaOS Files')
        tls_manager.serve_in_background(files_dav.app, tls_manager.PORTS['dav'], 'AlvaOS Files WebDAV')
        app.run(host='0.0.0.0', port=PORT)
        return
    print(f'AlvaOS Files on port {PORT}')
    import files_dav
    import tls_manager
    files_dav.serve_in_background()
    tls_manager.serve_in_background(app, tls_manager.PORTS['files'], 'AlvaOS Files')
    tls_manager.serve_in_background(files_dav.app, tls_manager.PORTS['dav'], 'AlvaOS Files WebDAV')
    waitress.serve(app, host='0.0.0.0', port=PORT, threads=24, ident='AlvaOS Files',
                   max_request_body_size=PIECE_LIMIT_BYTES + 1024 * 1024)


if __name__ == '__main__':
    main()
