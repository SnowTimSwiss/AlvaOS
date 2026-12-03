"""Activity in Files: who added, changed, deleted or shared what.

One JSON line per event in ACTIVITY_FILE, the newest last:
{"at", "user", "action", "folder": "/mnt/alvaos/...", "names": [...], "count", "to"?, "new"?}

Folders are kept as absolute paths, so each person sees an event under the name of the
share (or the folder shared with them) they know it by, and only in what they can open
now. What is done over the network drive (SMB) or on the NAS itself is not in here; the
Hub, WebDAV and links are.
"""

import json
import os
import threading
from datetime import UTC, datetime, timedelta
from typing import Any

ACTIVITY_FILE = '/var/lib/alvaos/files_activity.jsonl'
KEEP = 5000            # events kept in all
KEEP_DAYS = 90
NAMES_KEPT = 20        # names listed per event; `count` has how many there were
ACTIONS = ('upload', 'folder', 'rename', 'move', 'copy', 'delete', 'restore',
           'link', 'unlink', 'share', 'unshare', 'drop')
_lock = threading.Lock()


MERGE_SECONDS = 120    # the same person doing the same in one folder: one event, more names
_last: dict[str, Any] = {}


def record(user: str, action: str, folder: str, names: list[str], to: str | None = None,
           new: list[str] | None = None, path: str | None = None) -> None:
    """Add one event. Never raises: activity must not break what was done."""
    if action not in ACTIONS or not names:
        return
    now = datetime.now(UTC)
    event: dict[str, Any] = {'at': now.isoformat(timespec='seconds'), 'user': user,
                             'action': action, 'folder': folder.rstrip('/') or '/',
                             'names': [str(n) for n in names[:NAMES_KEPT]], 'count': len(names)}
    if to:
        event['to'] = to.rstrip('/') or '/'
    if new:
        event['new'] = [str(n) for n in new[:NAMES_KEPT]]
    path = path or ACTIVITY_FILE
    with _lock:
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
            with os.fdopen(fd, 'r+b') as f:
                end = f.seek(0, os.SEEK_END)
                last = _last.get(path)
                if last and last['end'] == end and _same(last['event'], event, now):
                    merged = last['event']
                    merged['names'] = (merged['names'] + event['names'])[:NAMES_KEPT]
                    merged['new'] = (merged.get('new', []) + event.get('new', []))[:NAMES_KEPT] or None
                    merged['count'] += event['count']
                    merged['until'] = event['at']
                    if merged['new'] is None:
                        merged.pop('new')
                    event, start = merged, last['start']
                    f.truncate(start)
                else:
                    start = end
                f.seek(start)
                f.write((json.dumps(event, ensure_ascii=False) + '\n').encode())
                _last[path] = {'event': event, 'start': start, 'end': f.tell()}
            if os.path.getsize(path) > KEEP * 400:
                _trim(path)
                _last.pop(path, None)
        except OSError:
            _last.pop(path, None)


def _same(a: dict[str, Any], b: dict[str, Any], now: datetime) -> bool:
    if any(a.get(k) != b.get(k) for k in ('user', 'action', 'folder', 'to')):
        return False
    try:
        then = datetime.fromisoformat(str(a.get('until') or a['at']))
    except (KeyError, ValueError):
        return False
    return (now - then).total_seconds() <= MERGE_SECONDS


def _read(path: str) -> list[dict[str, Any]]:
    try:
        with open(path, encoding='utf-8') as f:
            lines = f.readlines()
    except OSError:
        return []
    events = []
    for line in lines:
        try:
            event = json.loads(line)
        except ValueError:
            continue          # a line cut off by a power cut
        if isinstance(event, dict) and event.get('action') in ACTIONS and isinstance(event.get('at'), str) \
                and isinstance(event.get('folder'), str) and isinstance(event.get('names'), list):
            events.append(event)
    return events


def _trim(path: str) -> None:
    cutoff = (datetime.now(UTC) - timedelta(days=KEEP_DAYS)).isoformat()
    events = [e for e in _read(path) if str(e.get('at', '')) >= cutoff][-KEEP:]
    tmp = f'{path}.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.writelines(json.dumps(e, ensure_ascii=False) + '\n' for e in events)
    os.replace(tmp, path)


def _place(folder: str, roots: dict[str, str]) -> tuple[str, str] | None:
    """(share name, folder inside it) for an absolute folder, by the deepest root that holds it."""
    best = None
    for name, root in roots.items():
        root = root.rstrip('/')
        if folder == root or folder.startswith(root + '/'):
            if best is None or len(root) > len(best[1]):
                best = (name, root)
    if best is None:
        return None
    return best[0], folder[len(best[1]):].lstrip('/')


def for_viewer(roots: dict[str, str], share: str | None = None, limit: int = 200,
               path: str | None = None) -> list[dict[str, Any]]:
    """The newest events in folders this person can open now. `roots` maps the names they
    know shares (and folders shared with them) by to absolute paths."""
    cutoff = (datetime.now(UTC) - timedelta(days=KEEP_DAYS)).isoformat()
    out = []
    for event in reversed(_read(path or ACTIVITY_FILE)):
        if str(event.get('at', '')) < cutoff:
            break
        place = _place(str(event.get('folder', '')), roots)
        if place is None or (share is not None and place[0] != share):
            continue
        item = {'at': event.get('until') or event['at'], 'user': event.get('user', ''), 'action': event['action'],
                'share': place[0], 'path': place[1], 'names': event.get('names', []),
                'count': event.get('count', len(event.get('names', [])))}
        if event.get('new'):
            item['new'] = event['new']
        if event.get('to'):
            to = _place(str(event['to']), roots)
            item['to'] = {'share': to[0], 'path': to[1]} if to else None
        out.append(item)
        if len(out) >= limit:
            break
    return out
