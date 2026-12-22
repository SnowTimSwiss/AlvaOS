#!/usr/bin/env python3
"""The NAS proves to a phone that it is the NAS, before the phone sends its session over plain HTTP.

At home the Android app talks to `http://192.168.x.y:8090`. In a foreign network
another device may have that very address, and would get the session cookie. So
the app first asks here, without any cookie: "sign this random number". The key
for that is the phone's own, handed out once over a connection the phone already
trusts (pairing, sign-in, AlvaOS Link, HTTPS):

    key   = HMAC(secret of this NAS, "key" + id)
    proof = HMAC(key, "alvaos-proof-1", nonce, Host header, address the NAS sees the phone at)

Nothing is kept per phone, and signing a phone out does not take the key away:
the key only proves who the NAS is, and a signed-out phone must still be able to
ask the real NAS and hear that it is signed out. The two addresses in the proof
make passing the question on to the real NAS from elsewhere useless. Only
addresses of a home network get an answer (docs/ANDROID.md says what remains).
"""

import hashlib
import hmac
import ipaddress
import os
import re
import secrets
import threading
import time

from flask import Blueprint, jsonify, request

import hub_data

bp = Blueprint('hub_proof', __name__)

SECRET_FILE = 'nas_proof.key'
ID_RE = re.compile(r'^[0-9a-f]{24}$')
NONCE_RE = re.compile(r'^[0-9a-f]{32,64}$')
# Questions per minute: a phone asks a few times, the whole household far fewer than this.
PER_ADDRESS = 120
IN_ALL = 1200

_lock = threading.Lock()
_asked: dict[str, list[float]] = {}


def _secret() -> bytes:
    path = os.path.join(hub_data.state_dir(), SECRET_FILE)
    with _lock:
        for _ in range(2):
            try:
                with open(path, 'rb') as f:
                    found = f.read()
                if len(found) == 32:
                    return found
            except FileNotFoundError:
                pass
            tmp = f'{path}.tmp'
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, 'wb') as out:
                out.write(secrets.token_bytes(32))
            os.replace(tmp, path)
    raise OSError('The secret of this NAS cannot be written.')


def key_for(key_id: str) -> bytes:
    return hmac.new(_secret(), b'key\n' + key_id.encode(), hashlib.sha256).digest()


def proof(key: bytes, nonce: str, host: str, client: str) -> str:
    message = '\n'.join(('alvaos-proof-1', nonce, host, client))
    return hmac.new(key, message.encode(), hashlib.sha256).hexdigest()


def _home_address(address: str) -> str | None:
    """The asking address as written in the proof, or None when it is one from the internet."""
    try:
        found = ipaddress.ip_address(address.split('%', 1)[0])
    except ValueError:
        return None
    if found.version == 6 and found.ipv4_mapped:
        found = found.ipv4_mapped
    return None if found.is_global else str(found)


def _too_many(address: str) -> bool:
    now = time.monotonic()
    with _lock:
        for key in list(_asked):
            _asked[key] = [t for t in _asked[key] if now - t < 60]
            if not _asked[key]:
                del _asked[key]
        if len(_asked.get(address, ())) >= PER_ADDRESS or sum(map(len, _asked.values())) >= IN_ALL:
            return True
        _asked.setdefault(address, []).append(now)
    return False


@bp.post('/api/devices/proof-key')
def proof_key():
    """A new key for the signed-in phone to check this NAS with."""
    _, refused = hub_data.need_session('files')
    if refused:
        return refused
    key_id = secrets.token_hex(12)
    response = jsonify({'id': key_id, 'key': key_for(key_id).hex()})
    response.headers['Cache-Control'] = 'no-store'
    return response


@bp.get('/api/nas-proof')
def nas_proof():
    """Open to anyone on the home network, without a session: ?id=KEY_ID&nonce=HEX."""
    client = _home_address(request.remote_addr or '')
    if client is None:
        return jsonify({'error': 'Only asked at home.'}), 403
    if _too_many(client):
        return jsonify({'error': 'Too many questions. Try again in a minute.'}), 429
    key_id, nonce = request.args.get('id', ''), request.args.get('nonce', '')
    if not ID_RE.match(key_id) or not NONCE_RE.match(nonce):
        return jsonify({'error': 'Not a question for this.'}), 400
    response = jsonify({'client': client, 'proof': proof(key_for(key_id), nonce, request.host, client)})
    response.headers['Cache-Control'] = 'no-store'
    return response
