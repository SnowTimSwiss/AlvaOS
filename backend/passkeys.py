#!/usr/bin/env python3
"""Passkeys (WebAuthn) for the admin web interface and the Hub (docs/PASSKEYS.md).

A passkey only works on a secure page under a name: https://<nas>.local. That
name is the RP ID; anything else (an IP address, plain HTTP, AlvaOS Link) is
never offered one. Keys, CBOR and signatures are parsed and checked by
python3-fido2 (Debian package); without it passkeys are simply not there.

Accounts are 'admin' and 'user:<name>'. A person's passkey also carries a mark
of their password at the time it was added: removing the person or setting a
new password for them ends it, even if removing the entry failed.
"""

import base64
import contextlib
import hashlib
import json
import os
import re
import secrets
import socket
import sys
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

PASSKEYS_FILE = '/var/lib/alvaos/passkeys.json'
VENDOR_DIR = '/opt/alvaos/vendor'
CHALLENGE_SECONDS = 5 * 60
MAX_CHALLENGES = 500
MAX_CHALLENGES_PER_CLIENT = 20
MAX_PER_ACCOUNT = 20
MAX_NAME_LENGTH = 60
ALGORITHMS = (-7, -257, -8)          # ES256, RS256, EdDSA
ADMIN = 'admin'

_B64URL = re.compile(r'^[A-Za-z0-9_-]*$')
_LABEL = re.compile(r'^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$')


class PasskeyError(Exception):
    """A registration or sign-in that is refused; `reason` says why (for the log and the tests)."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def _library() -> Any:
    """The parsers of python3-fido2, or None when it is not installed."""
    if os.path.isdir(VENDOR_DIR) and VENDOR_DIR not in sys.path:
        sys.path.append(VENDOR_DIR)
    try:
        from fido2 import cbor, cose, webauthn
    except Exception:  # noqa: BLE001 - missing or broken: no passkeys, the password still works
        return None
    return cbor, cose, webauthn


# Off in 1.0: nobody but its authors has reviewed this sign-in yet. While off,
# no passkey is offered, added or accepted (docs/PASSKEYS.md).
ENABLED = False


def available() -> bool:
    return ENABLED and _library() is not None


# ── Where passkeys work ──────────────────────────────────────────────────────

def rp_id() -> str:
    """<name>.local, the name the NAS's certificate and the network know it by. '' if unusable."""
    label = socket.gethostname().split('.')[0].lower()
    return f'{label}.local' if _LABEL.match(label) else ''


def context(request: Any, service: str = 'web') -> dict[str, str] | None:
    """{'rp_id', 'origin'} when this request came over HTTPS under the NAS's name, else None.

    `service` is 'web' (admin) or 'files' (Hub): each takes only its own port. The
    Host header is the sender's to choose, and other pages under the same name
    (WebDAV serves people's files) must not sign in for these two."""
    import tls_manager
    name = rp_id()
    if not name or not available() or not request.is_secure:
        return None
    host, _, port = str(request.host or '').lower().partition(':')
    if host != name or port != str(tls_manager.PORTS[service]):
        return None
    return {'rp_id': name, 'origin': f'https://{name}:{port}'}


# ── Storage ──────────────────────────────────────────────────────────────────

_thread_lock = threading.Lock()


def _read(path: str) -> dict[str, Any]:
    empty: dict[str, Any] = {'credentials': [], 'handles': {}}
    try:
        with open(path) as f:
            data = json.load(f)
        creds = [c for c in data['credentials'] if isinstance(c, dict)
                 and all(isinstance(c.get(k), str) for k in ('id', 'account', 'rp_id', 'public_key'))]
        handles = data.get('handles') if isinstance(data.get('handles'), dict) else {}
        return {'credentials': creds, 'handles': handles}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return empty        # no file, or a damaged one: no passkeys, sign-in with the password


def _set_aside_if_damaged(path: str) -> None:
    """Keep a damaged file for a look, instead of writing over it."""
    try:
        with open(path) as f:
            if not isinstance(json.load(f)['credentials'], list):
                raise ValueError
    except OSError:
        pass
    except (ValueError, KeyError, TypeError):
        os.replace(path, f'{path}.damaged')


@contextlib.contextmanager
def _edit(path: str | None = None):
    """Read, change and write the file under a lock (the backend and the Hub both write it)."""
    path = path or PASSKEYS_FILE
    import fcntl
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with _thread_lock:
        fd = os.open(f'{path}.lock', os.O_WRONLY | os.O_CREAT, 0o600)
        with os.fdopen(fd, 'w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            _set_aside_if_damaged(path)
            data = _read(path)
            before = json.dumps(data, sort_keys=True)
            yield data
            if json.dumps(data, sort_keys=True) != before:
                tmp = f'{path}.tmp'
                out = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(out, 'w') as f:
                    os.fchmod(f.fileno(), 0o600)
                    json.dump(data, f)
                os.replace(tmp, path)


def records(account: str | None = None, path: str | None = None) -> list[dict[str, Any]]:
    creds = _read(path or PASSKEYS_FILE)['credentials']
    return [c for c in creds if account is None or c['account'] == account]


def listing(account: str, tag: str = '', path: str | None = None) -> list[dict[str, Any]]:
    """What the person sees about their passkeys."""
    here = rp_id()
    return [{'id': c['id'], 'name': c.get('name') or 'Passkey', 'added_at': c.get('added_at'),
             'last_used_at': c.get('last_used_at'), 'made_for': c['rp_id'],
             'works': c['rp_id'] == here and c.get('tag', '') == tag}
            for c in records(account, path)]


def usable(realm: str, ctx: dict[str, str] | None, path: str | None = None) -> bool:
    """Is there a passkey that could sign in here? The admin page takes only the admin's."""
    if not ctx:
        return False
    return any(c['rp_id'] == ctx['rp_id'] and (realm != ADMIN or c['account'] == ADMIN)
               for c in records(path=path))


def remove(account: str, credential_id: str, path: str | None = None) -> bool:
    with _edit(path) as data:
        keep = [c for c in data['credentials'] if not (c['account'] == account and c['id'] == credential_id)]
        found = len(keep) != len(data['credentials'])
        data['credentials'] = keep
    return found


def remove_account(account: str, path: str | None = None) -> int:
    if not os.path.exists(path or PASSKEYS_FILE):
        return 0
    with _edit(path) as data:
        keep = [c for c in data['credentials'] if c['account'] != account]
        gone = len(data['credentials']) - len(keep)
        data['credentials'] = keep
        data['handles'].pop(account, None)
    return gone


def clear(path: str | None = None) -> None:
    """Every passkey, for a NAS that is set up anew."""
    if not os.path.exists(path or PASSKEYS_FILE):
        return
    with _edit(path) as data:
        data['credentials'] = []
        data['handles'] = {}


def password_tag(password_hash: Any) -> str:
    return hashlib.sha256(str(password_hash or '').encode()).hexdigest()[:24]


# ── Challenges ───────────────────────────────────────────────────────────────
# Random, used once, short-lived, and bound to what they were made for. Kept in
# memory: the process that hands one out is the one that takes it back.

_challenges: dict[str, dict[str, Any]] = {}
_challenge_lock = threading.Lock()


def _new_challenge(flow: str, binding: str, ctx: dict[str, str], client: str) -> str:
    value = _encode(secrets.token_bytes(32))
    now = time.monotonic()
    with _challenge_lock:
        for key in [k for k, v in _challenges.items() if v['expires'] < now]:
            del _challenges[key]
        mine = [k for k, v in _challenges.items() if v['client'] == client]
        for key in mine[:max(0, len(mine) - MAX_CHALLENGES_PER_CLIENT + 1)]:
            del _challenges[key]
        while len(_challenges) >= MAX_CHALLENGES:
            del _challenges[next(iter(_challenges))]
        _challenges[value] = {'flow': flow, 'binding': binding, 'rp_id': ctx['rp_id'],
                              'client': client, 'expires': now + CHALLENGE_SECONDS}
    return value


def _take_challenge(value: str, flow: str, binding: str, ctx: dict[str, str]) -> None:
    with _challenge_lock:
        entry = _challenges.pop(value, None)    # gone after this try, whatever happens
    if not entry or entry['expires'] < time.monotonic():
        raise PasskeyError('challenge')
    if entry['flow'] != flow or entry['binding'] != binding or entry['rp_id'] != ctx['rp_id']:
        raise PasskeyError('challenge')


# ── Reading what the browser sends ───────────────────────────────────────────

def _encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b'=').decode()


def _decode(value: Any, limit: int) -> bytes:
    if not isinstance(value, str) or not value or len(value) > limit * 4 // 3 + 4 or not _B64URL.match(value):
        raise PasskeyError('malformed')
    try:
        return base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))
    except ValueError:
        raise PasskeyError('malformed') from None


def _parts(credential: Any, *names: str) -> tuple[bytes, list[bytes], Any]:
    """(credential id, the named fields of its response, the response)."""
    if not isinstance(credential, dict) or not isinstance(credential.get('response'), dict):
        raise PasskeyError('malformed')
    response = credential['response']
    limits = {'clientDataJSON': 4096, 'attestationObject': 16384, 'authenticatorData': 4096, 'signature': 1024}
    return _decode(credential.get('id'), 1023), [_decode(response.get(n), limits[n]) for n in names], response


def _client_data(raw: bytes, kind: str, flow: str, binding: str, ctx: dict[str, str]) -> None:
    """Type, challenge and origin of the page that asked the authenticator."""
    try:
        data = json.loads(raw.decode('utf-8'))
        challenge = data['challenge']
        if not isinstance(data, dict) or not isinstance(challenge, str):
            raise ValueError
    except (ValueError, KeyError, TypeError, UnicodeDecodeError):
        raise PasskeyError('malformed') from None
    if data.get('type') != kind:
        raise PasskeyError('type')
    _take_challenge(challenge, flow, binding, ctx)
    if data.get('origin') != ctx['origin']:
        raise PasskeyError('origin')
    if data.get('crossOrigin') not in (None, False) or data.get('topOrigin') is not None:
        raise PasskeyError('origin')


def _check_flags(auth: Any, ctx: dict[str, str]) -> None:
    if not secrets.compare_digest(auth.rp_id_hash, hashlib.sha256(ctx['rp_id'].encode()).digest()):
        raise PasskeyError('rp_id')
    if not auth.is_user_present():
        raise PasskeyError('user_presence')
    if not auth.is_user_verified():
        raise PasskeyError('user_verification')


def _check_key(key: Any) -> None:
    """Only the three kinds of key asked for, and only well-formed ones."""
    from cryptography.hazmat.primitives.asymmetric import ec, ed25519
    try:
        kind, alg = key[1], key[3]
        if alg == -7 and kind == 2 and key[-1] == 1 and len(key[-2]) == 32 and len(key[-3]) == 32:
            ec.EllipticCurvePublicNumbers(int.from_bytes(key[-2], 'big'), int.from_bytes(key[-3], 'big'),
                                          ec.SECP256R1()).public_key()
        elif alg == -257 and kind == 3 and int.from_bytes(key[-1], 'big').bit_length() >= 2048 and key[-2]:
            pass
        elif alg == -8 and kind == 1 and key[-1] == 6:
            ed25519.Ed25519PublicKey.from_public_bytes(key[-2])
        else:
            raise PasskeyError('algorithm')
    except (KeyError, TypeError, ValueError):
        raise PasskeyError('algorithm') from None


# ── Registration ─────────────────────────────────────────────────────────────

def register_begin(account: str, label: str, ctx: dict[str, str], binding: str, client: str,
                   path: str | None = None) -> dict[str, Any]:
    """Options for navigator.credentials.create() (ArrayBuffers as base64url)."""
    with _edit(path) as data:
        handle = data['handles'].get(account)
        if not isinstance(handle, str):
            handle = data['handles'][account] = _encode(secrets.token_bytes(32))
        mine = [c for c in data['credentials'] if c['account'] == account and c['rp_id'] == ctx['rp_id']]
        if len([c for c in data['credentials'] if c['account'] == account]) >= MAX_PER_ACCOUNT:
            raise PasskeyError('too_many')
    return {
        'challenge': _new_challenge('register', binding, ctx, client),
        'rp': {'id': ctx['rp_id'], 'name': ctx['rp_id']},
        'user': {'id': handle, 'name': label, 'displayName': label},
        'pubKeyCredParams': [{'type': 'public-key', 'alg': a} for a in ALGORITHMS],
        'timeout': CHALLENGE_SECONDS * 1000,
        'attestation': 'none',
        'authenticatorSelection': {'residentKey': 'required', 'requireResidentKey': True,
                                   'userVerification': 'required'},
        'excludeCredentials': [{'type': 'public-key', 'id': c['id']} for c in mine],
    }


def register_finish(account: str, ctx: dict[str, str], binding: str, credential: Any, name: str,
                    tag: str = '', path: str | None = None) -> dict[str, Any]:
    cbor, cose, webauthn = _library()
    credential_id, (client_raw, attestation_raw), _ = _parts(credential, 'clientDataJSON', 'attestationObject')
    _client_data(client_raw, 'webauthn.create', 'register', binding, ctx)
    try:
        # The attestation statement is not looked at: AlvaOS asks for none.
        auth = webauthn.AttestationObject(attestation_raw).auth_data
        data = auth.credential_data
        inner_id = bytes(data.credential_id)
        key = dict(data.public_key)
        counter = int(auth.counter)
    except Exception:  # noqa: BLE001 - whatever the parser raises on bad bytes
        raise PasskeyError('malformed') from None
    _check_flags(auth, ctx)
    if inner_id != credential_id or not 1 <= len(inner_id) <= 1023:
        raise PasskeyError('credential_id')
    _check_key(key)
    name = ' '.join(str(name or '').split())[:MAX_NAME_LENGTH] or 'Passkey'
    record = {'id': _encode(credential_id), 'account': account, 'rp_id': ctx['rp_id'], 'tag': tag,
              'public_key': base64.b64encode(cbor.encode(key)).decode(), 'sign_count': counter, 'name': name,
              'added_at': datetime.now(UTC).isoformat(), 'last_used_at': None}
    with _edit(path) as stored:
        if any(c['id'] == record['id'] for c in stored['credentials']):
            raise PasskeyError('already_registered')
        stored['credentials'].append(record)
    return record


# ── Sign-in ──────────────────────────────────────────────────────────────────

def login_begin(realm: str, ctx: dict[str, str], client: str) -> dict[str, Any]:
    """Options for navigator.credentials.get(). No list of credentials: the browser
    offers the passkeys it holds for this name, and nothing is told to a stranger."""
    return {'challenge': _new_challenge('login', realm, ctx, client), 'rpId': ctx['rp_id'],
            'timeout': CHALLENGE_SECONDS * 1000, 'userVerification': 'required', 'allowCredentials': []}


def login_finish(realm: str, ctx: dict[str, str], credential: Any,
                 account_ok: Callable[[dict[str, Any]], bool] | None = None,
                 path: str | None = None) -> dict[str, Any]:
    """The record of the passkey that signed. `realm` is 'admin' (only the admin's
    passkeys) or 'hub' (the admin's and every person's); `account_ok` says whether
    the account behind it still exists with the same password mark."""
    cbor, cose, webauthn = _library()
    path = path or PASSKEYS_FILE
    credential_id, (client_raw, auth_raw, signature), response = _parts(
        credential, 'clientDataJSON', 'authenticatorData', 'signature')
    user_handle = _decode(response.get('userHandle'), 64)
    _client_data(client_raw, 'webauthn.get', 'login', realm, ctx)
    wanted = _encode(credential_id)
    data = _read(path)
    record = next((c for c in data['credentials'] if c['id'] == wanted), None)
    if record is None or record['rp_id'] != ctx['rp_id']:
        raise PasskeyError('unknown_credential')
    handle = data['handles'].get(record['account'])
    if not isinstance(handle, str) or not secrets.compare_digest(_encode(user_handle), handle):
        raise PasskeyError('user_handle')
    try:
        auth = webauthn.AuthenticatorData(auth_raw)
        counter = int(auth.counter)
        key = cose.CoseKey.parse(cbor.decode(base64.b64decode(record['public_key'])))
    except Exception:  # noqa: BLE001 - whatever the parser raises on bad bytes
        raise PasskeyError('malformed') from None
    _check_flags(auth, ctx)
    try:
        key.verify(bytes(auth_raw) + hashlib.sha256(client_raw).digest(), signature)
    except Exception:  # noqa: BLE001 - any failure to verify is a wrong signature
        raise PasskeyError('signature') from None
    if realm == ADMIN and record['account'] != ADMIN:
        raise PasskeyError('wrong_account')
    if account_ok is not None and not account_ok(record):
        raise PasskeyError('account_gone')
    with _edit(path) as stored:
        current = next((c for c in stored['credentials'] if c['id'] == wanted), None)
        if current is None:
            raise PasskeyError('unknown_credential')
        last = int(current.get('sign_count') or 0)
        # Authenticators that do not count always send 0; one that counts may never go back.
        if (counter or last) and counter <= last:
            raise PasskeyError('counter')
        current['sign_count'] = counter
        current['last_used_at'] = datetime.now(UTC).isoformat()
        record = dict(current)
    return record
