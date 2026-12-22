#!/usr/bin/env python3
"""
The NAS's own settings in the Buddy Backup: accounts, shares, settings, apps, the AlvaOS Link
key and the paired phones. They live on the system disk, which is never a backup source, so they
travel as one bundle of their own.

The bundle holds password hashes and keys. It is sealed with AES-256-GCM under a key derived
from the vault key before it leaves this process: only ciphertext is ever written to a disk, and
only somebody who can open the vault (the owner, with the backup password) can read it or make
one that is accepted.

Restoring writes only the files named here. Nothing in a bundle chooses a path.
"""

import base64
import binascii
import json
import os
import re
import secrets
import zlib
from datetime import datetime, UTC
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

MAGIC = b"ALVACFG1\n"
KIND = "alvaos-config"
VERSION = 1
MAX_SEALED = 16 * 1024 * 1024
MAX_PLAIN = 64 * 1024 * 1024

# State files that are copied as they are. Each is JSON.
JSON_FILES = (
    "users.json", "auth.json", "passkeys.json", "shares.json",
    "hub.json", "hub_prefs.json", "hub_lists.json", "shared_albums.json",
    "files_grants.json", "files_links.json",
    "calendar_shares.json", "media_folders.json", "media_positions.json",
    "usb_import.json", "disk_power.json",
    "ai.json", "alert_delivery.json", "https.json",
    "backup_settings.json", "backup_copy.json",
    "buddy_identity.json", "buddy_peers.json", "buddy_settings.json",
    "buddy_encryption_key.json", "buddy_vault_keys.json",
)
# Read into the bundle, but restored by rules of their own (below), never copied over.
SPECIAL_FILES = ("files_sessions.json", "apps_state.json", "pools.json")
SECRET_FILE = "files_secret"
# What phones check the NAS with at home (hub_proof.py): restored only along with the phones.
PROOF_FILE = "nas_proof.key"
TLS_FILES = ("ca.crt", "ca.key")

# State files that stay behind, and why. A new state file must be listed here or above
# (tests/test_buddy_restore.py).
LEFT_OUT = {
    # Sign-ins in the browser, and setting the NAS up: the new one has its own.
    "sessions.json", "signin_log.json", "setup_complete.json",
    # What has happened on this machine: monitoring, messages, history, counters.
    "alerts.json", "notifications.json", "files_activity.jsonl", "health_checks.json",
    "watchdog_state.json", "power_ups_state.json", "chat_usage.json", "jobs.json",
    # Caches and the state of running or finished work.
    "app_install_status.json", "app_update_cache.json", "embed_ports.json", "github_cache.json",
    "update_state.json", "update_history.json", "backup_status.json", "backup_snapshots.json",
    "buddy_runtime.json", "buddy_send_state.json", "buddy_streams.json", "buddy_tokens.json",
    "media-tags.json", "photo-dates.json",
    # Set up against this machine's hardware and packages; to be set up again.
    "ups_nut.json", "update_settings.json", "vms.json", "server.key",
    # AlvaOS Link's own: the key travels separately, peers are added again.
    "peers.json", "config.json",
    # Not state of this NAS: files in people's folders, and the app catalog.
    "calendar.json", "contacts.json", "chats.json", "favourites.json", "catalog.json",
}

USERNAME_RE = re.compile(r"^[a-z_][a-z0-9_-]{0,30}$")
RESERVED_USERS = {"root", "alvaos", "nobody"}
APP_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,62}$")
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")


class BundleError(Exception):
    """A bundle that cannot be used; the message is shown to the user."""


# ── Sealing ──────────────────────────────────────────────────────────────────

def _cipher(vault_key: bytes) -> AESGCM:
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=b"alvaos config bundle").derive(vault_key)
    return AESGCM(key)


def seal(data: dict, vault_key: bytes) -> bytes:
    nonce = secrets.token_bytes(12)
    packed = zlib.compress(json.dumps(data).encode("utf-8"), 6)
    return MAGIC + nonce + _cipher(vault_key).encrypt(nonce, packed, MAGIC)


def unseal(blob: bytes, vault_key: bytes) -> dict:
    if len(blob) > MAX_SEALED or not blob.startswith(MAGIC) or len(blob) < len(MAGIC) + 28:
        raise BundleError("This copy of the settings is damaged. Choose an older one.")
    nonce, body = blob[len(MAGIC):len(MAGIC) + 12], blob[len(MAGIC) + 12:]
    try:
        packed = _cipher(vault_key).decrypt(nonce, body, MAGIC)
        unpacker = zlib.decompressobj()
        plain = unpacker.decompress(packed, MAX_PLAIN)
        if unpacker.unconsumed_tail:
            raise BundleError("This copy of the settings is too large to be real.")
        data = json.loads(plain.decode("utf-8"))
    except (InvalidTag, zlib.error, ValueError) as exc:
        raise BundleError("This copy of the settings is damaged. Choose an older one.") from exc
    if not isinstance(data, dict) or data.get("kind") != KIND or not isinstance(data.get("v"), int):
        raise BundleError("This is not a copy of AlvaOS settings.")
    if data["v"] > VERSION:
        raise BundleError("These settings come from a newer AlvaOS. Update this NAS first, then restore them.")
    return data


# ── Collecting ───────────────────────────────────────────────────────────────

def _read(path: str) -> bytes | None:
    try:
        with open(path, "rb") as f:
            return f.read(8 * 1024 * 1024)
    except FileNotFoundError:
        return None


def collect(state_dir: str, link_secret: str, link_peers: list[dict], uid_of, app_version: str,
            hostname: str) -> dict:
    """Everything worth keeping. Raises OSError when a file that exists cannot be read:
    a bundle that silently lacks the accounts would be worse than none."""
    files: dict[str, str] = {}
    for name in JSON_FILES + SPECIAL_FILES + (SECRET_FILE, PROOF_FILE):
        content = _read(os.path.join(state_dir, name))
        if content is not None:
            files[name] = base64.b64encode(content).decode("ascii")
    for name in TLS_FILES:
        content = _read(os.path.join(state_dir, "tls", name))
        if content is not None:
            files[f"tls/{name}"] = base64.b64encode(content).decode("ascii")
    users = _json_of(files, "users.json", {})
    accounts = [{"name": name, "uid": uid_of(name)} for name in users if USERNAME_RE.match(str(name))]
    phones = [{"key": str(p.get("id") or ""), "device": str(p.get("device") or ""),
               "name": str(p.get("name") or "Phone"), "user": str(p.get("user") or "")}
              for p in link_peers if isinstance(p, dict) and p.get("kind") == "phone"]
    return {
        "kind": KIND, "v": VERSION,
        "created_at": datetime.now(UTC).isoformat(),
        "alvaos_version": app_version, "hostname": hostname,
        "files": files, "accounts": accounts,
        "link": {"secret": link_secret, "phones": phones},
    }


# ── Reading a bundle ─────────────────────────────────────────────────────────

def _bytes_of(files: dict, name: str) -> bytes | None:
    value = files.get(name)
    if value is None:
        return None
    try:
        return base64.b64decode(str(value), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise BundleError("This copy of the settings is damaged. Choose an older one.") from exc


def _json_of(files: dict, name: str, default: Any) -> Any:
    content = _bytes_of(files, name)
    if content is None:
        return default
    try:
        value = json.loads(content.decode("utf-8"))
    except ValueError as exc:
        raise BundleError(f"{name} in this copy of the settings is damaged.") from exc
    if not isinstance(value, type(default)):
        raise BundleError(f"{name} in this copy of the settings is damaged.")
    return value


def check(data: dict) -> dict:
    """Everything a restore will use, read and checked before anything is written."""
    files = data.get("files")
    link = data.get("link")
    if not isinstance(files, dict) or not isinstance(link, dict) or not isinstance(data.get("accounts"), list):
        raise BundleError("This copy of the settings is damaged. Choose an older one.")

    plain: dict[str, bytes] = {}
    for name in JSON_FILES:
        content = _bytes_of(files, name)
        if content is not None:
            _json_of(files, name, {})
            plain[name] = content
    secret = _bytes_of(files, SECRET_FILE)
    if secret is not None:
        plain[SECRET_FILE] = secret
    ca = {name: _bytes_of(files, f"tls/{name}") for name in TLS_FILES}
    proof = _bytes_of(files, PROOF_FILE)
    if proof is not None and len(proof) != 32:
        raise BundleError("The key your phones know this NAS by is damaged in this copy.")

    users = _json_of(files, "users.json", {})
    if any(not USERNAME_RE.match(str(n)) or n in RESERVED_USERS or not isinstance(v, dict) for n, v in users.items()):
        raise BundleError("This copy of the settings holds an account name that is not allowed.")
    order = {str(a.get("name")): a.get("uid") for a in data["accounts"] if isinstance(a, dict)}
    accounts = sorted(users, key=lambda n: (not isinstance(order.get(n), int), order.get(n) or 0, n))

    sessions = _json_of(files, "files_sessions.json", {})
    now = datetime.now(UTC).isoformat()
    # Phones and computers with the app only: browser sessions are not brought back.
    devices = {k: v for k, v in sessions.items()
               if HEX64_RE.match(str(k)) and isinstance(v, dict) and isinstance(v.get("device"), dict)
               and str(v.get("expires_at")) > now}

    phones = []
    for p in link.get("phones") or []:
        if isinstance(p, dict) and HEX64_RE.match(str(p.get("key"))) and str(p.get("device")):
            phones.append({k: str(p.get(k) or "")[:64] for k in ("key", "device", "name", "user")})
    link_secret = str(link.get("secret") or "")
    if link_secret and not HEX64_RE.match(link_secret):
        raise BundleError("The AlvaOS Link key in this copy is damaged.")

    apps = {k: v for k, v in _json_of(files, "apps_state.json", {}).items()
            if APP_ID_RE.match(str(k)) and isinstance(v, dict)}
    return {
        "created_at": str(data.get("created_at") or "")[:40],
        "hostname": str(data.get("hostname") or "")[:64],
        "alvaos_version": str(data.get("alvaos_version") or "")[:32],
        "files": plain, "ca": ca, "users": users, "accounts": accounts,
        "shares": _json_of(files, "shares.json", {}), "pools": _json_of(files, "pools.json", {}),
        "apps": apps, "sessions": devices, "phones": phones, "link_secret": link_secret, "proof": proof,
    }


# ── Writing ──────────────────────────────────────────────────────────────────

def write_file(path: str, content: bytes, mode: int = 0o600) -> None:
    """Replace a file in one piece. Never follows a link left at the temporary name."""
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    tmp = f"{path}.{secrets.token_hex(4)}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    try:
        with os.fdopen(fd, "wb") as f:
            os.fchmod(f.fileno(), mode)
            f.write(content)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def read_json(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}
