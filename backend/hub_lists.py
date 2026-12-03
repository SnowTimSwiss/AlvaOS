"""Recent, Starred and pinned folders of each person in Files, kept on the NAS so every
device (browser, phone, computer) shows the same.

{ "<person>": { "recent": [item, ...], "starred": [...], "pins": [pin, ...] } }

item: {"name", "type": "file"|"folder", "share", "folder", "size_bytes", "modified_at"}
pin:  {"share", "path", "name"}

Only names and paths the person chose are kept, never file contents. The lists are a
convenience: a damaged file reads as empty lists and is set aside on the next save.
"""

import os
import threading
from typing import Any

from common import StateFileError, read_json_state, set_aside_broken, write_json_atomic

LISTS_FILE = '/var/lib/alvaos/hub_lists.json'
LIMITS = {'recent': 40, 'starred': 200, 'pins': 30}
KINDS = tuple(LIMITS)
_TEXT_MAX = 4096
_lock = threading.Lock()


def _text(value: Any, allow_empty: bool = False) -> str | None:
    if not isinstance(value, str) or len(value) > _TEXT_MAX or '\x00' in value:
        return None
    if not value and not allow_empty:
        return None
    if value.startswith('/') or '..' in value.split('/'):
        return None
    return value


def _number(value: Any) -> int | float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return value if 0 <= value < 10**16 else None


def clean_item(kind: str, raw: Any) -> dict[str, Any] | None:
    """One list entry as it may be kept, or None when it is not one."""
    if not isinstance(raw, dict):
        return None
    share = _text(raw.get('share'))
    name = _text(raw.get('name'))
    if share is None or name is None or '/' in share or '/' in name:
        return None
    if kind == 'pins':
        path = _text(raw.get('path', ''), allow_empty=True)
        return None if path is None else {'share': share, 'path': path, 'name': name}
    folder = _text(raw.get('folder', ''), allow_empty=True)
    if folder is None or raw.get('type') not in ('file', 'folder'):
        return None
    item: dict[str, Any] = {'name': name, 'type': raw['type'], 'share': share, 'folder': folder}
    size = _number(raw.get('size_bytes'))
    if size is not None:
        item['size_bytes'] = size
    modified = raw.get('modified_at')
    if isinstance(modified, str) and len(modified) <= 40:
        item['modified_at'] = modified
    return item


def _key(kind: str, item: dict[str, Any]) -> str:
    if kind == 'pins':
        return f"{item['share']}/{item['path']}"
    return f"{item['share']}/{item['folder']}/{item['name']}"


def _load(path: str) -> dict[str, Any]:
    try:
        data = read_json_state(path, {})
    except StateFileError:
        return {}
    return data if isinstance(data, dict) else {}


def get(user: str, shares: set[str] | None = None, path: str | None = None) -> dict[str, list[dict[str, Any]]]:
    """This person's lists; with `shares`, only entries in shares they can still open."""
    entry = _load(path or LISTS_FILE).get(user)
    entry = entry if isinstance(entry, dict) else {}
    out: dict[str, list[dict[str, Any]]] = {}
    for kind in KINDS:
        raw = entry.get(kind)
        items = [i for i in (clean_item(kind, r) for r in raw) if i] if isinstance(raw, list) else []
        if shares is not None:
            items = [i for i in items if i['share'] in shares]
        out[kind] = items[:LIMITS[kind]]
    return out


def save(user: str, kind: str, items: Any, path: str | None = None) -> list[dict[str, Any]]:
    """Replace one of this person's lists. Raises ValueError with a sentence."""
    if kind not in LIMITS:
        raise ValueError('That list does not exist.')
    if not isinstance(items, list) or len(items) > LIMITS[kind] * 2:
        raise ValueError('That list is too long.')
    cleaned: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in items:
        item = clean_item(kind, raw)
        if item is None:
            raise ValueError('One of the entries is not a file or folder.')
        key = _key(kind, item)
        if key not in seen:
            seen.add(key)
            cleaned.append(item)
    cleaned = cleaned[:LIMITS[kind]]
    path = path or LISTS_FILE
    with _lock:
        try:
            data = read_json_state(path, {})
        except StateFileError:
            set_aside_broken(path)
            data = {}
        if not isinstance(data, dict):
            data = {}
        found = data.get(user)
        entry: dict[str, Any] = found if isinstance(found, dict) else {}
        entry[kind] = cleaned
        data[user] = entry
        os.makedirs(os.path.dirname(path), exist_ok=True)
        write_json_atomic(path, data, mode=0o600)
    return cleaned

