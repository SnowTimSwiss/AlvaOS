#!/usr/bin/env python3
"""The Hub app "Media": one's own music, audiobooks and family videos.

Each person says which folders hold what ("Where is your music?"); until they
do, folders with the usual names are taken. The list is built on every visit
from what the person may list right now (`files-tree`, run as them), so nobody
sees a title from a folder they may not open. Titles and covers come from the
tags in the files (hub_media_tags.py), read as the person by one low-priority
worker and remembered by path, size and date; a title is only ever shown to
somebody whose own listing has that file. Files and covers are served with the
rights checked on every request. Where to go on in a book or a film is kept per
person on the NAS, so another device goes on there. See docs/MEDIA.md.

files_server.py hands over its session and share checks with setup().
"""

import hashlib
import io
import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable
from urllib.parse import quote

from flask import Blueprint, Response, jsonify, request

import files_manager
import files_ops
import hub_media_tags
import hub_thumbs
import hub_video

bp = Blueprint('hub_media_library', __name__)

KINDS = ('music', 'audiobooks', 'videos')
AUDIO_TYPES = ('.mp3', '.m4a', '.m4b', '.aac', '.flac', '.ogg', '.opus', '.wav')
# The usual names: a personal folder's "Music", a shared folder "Hörbücher" and so on.
USUAL_NAMES = {'music': ('music', 'musik'), 'audiobooks': ('audiobooks', 'hörbücher', 'hoerbuecher', 'hörspiele'),
               'videos': ('videos', 'movies', 'filme', 'films')}
COVER_NAMES = ('cover.jpg', 'cover.jpeg', 'cover.png', 'folder.jpg', 'folder.jpeg', 'folder.png', 'front.jpg')
SUBTITLE_TYPES = ('.srt', '.vtt')
MAX_ITEMS = 20_000
MAX_FOLDERS = 20
MAX_SUBTITLE_BYTES = 2 * 1024 * 1024
MAX_POSITIONS = 500          # per person; the oldest go
TREE_SECONDS_KEPT = 30       # one walk serves the refreshes while titles are being read
MAX_CACHED_TAGS = 100_000
RETRY_SECONDS = 600
COVER_SIDE = 480

_hooks: dict[str, Callable[..., Any]] = {}
_lock = threading.Lock()


def setup(**hooks: Callable[..., Any]) -> None:
    """need_session(app), shares_for(session), as_user(session, share), state_dir(), cache_dir()."""
    _hooks.update(hooks)


def _session():
    return _hooks['need_session']('media')


def _state_file(name: str) -> str:
    return os.path.join(str(_hooks['state_dir']()), name)


def _load(path: str) -> dict[str, Any]:
    try:
        with open(path) as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _store(path: str, data: dict[str, Any]) -> None:
    tmp = f'{path}.{threading.get_native_id()}.tmp'
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(data, f)
    os.replace(tmp, path)


def _who(session: dict[str, Any]) -> str:
    return f"{session['role']}:{session['user']}"


def _file(session: dict[str, Any], share_name: Any, rel: Any):
    """(share, absolute path, clean relative path) of something this person may open, else None."""
    share = _hooks['shares_for'](session).get(str(share_name or ''))
    if not share:
        return None
    path, rel, error = files_manager.resolve({'s': share}, share['name'], str(rel or ''))
    if error or path is None or any(part.startswith('.') for part in rel.split('/') if part):
        return None
    return share, path, rel


# ── Which folders hold what ─────────────────────────────────────────────────

_trees: dict[tuple[str, str], tuple[float, dict[str, Any] | None]] = {}


def _tree(path: str, user: str | None, fresh: bool = False) -> dict[str, Any] | None:
    """Every file below a folder, as the person; None when they may not or it is not there."""
    key = (str(user), path)
    now = time.time()
    with _lock:
        kept = _trees.get(key)
    if kept and not fresh and now - kept[0] < TREE_SECONDS_KEPT:
        return kept[1]
    result, _ = files_manager.run_helper(['files-tree', path], timeout=60, user=user)
    with _lock:
        for old in [k for k, v in _trees.items() if now - v[0] >= TREE_SECONDS_KEPT]:
            del _trees[old]
        _trees[key] = (now, result)
    return result


def default_folders(session: dict[str, Any], kind: str) -> list[dict[str, str]]:
    """Shared folders with the usual name, and folders with that name at the top of any
    folder the person may open ("Family/Videos")."""
    out = []
    names = USUAL_NAMES[kind]
    for name, share in sorted(_hooks['shares_for'](session).items(), key=lambda s: s[0].lower()):
        if name.lower() in names:
            out.append({'share': name, 'path': ''})
            continue
        entries, _ = files_manager.list_entries(share['path'], user=_hooks['as_user'](session, share))
        out += [{'share': name, 'path': e['name']} for e in entries or []
                if e.get('type') == 'folder' and str(e.get('name', '')).lower() in names]
    return out[:MAX_FOLDERS]


def chosen_folders(session: dict[str, Any], kind: str) -> tuple[list[dict[str, str]], bool]:
    """(the folders, chosen by the person themselves)."""
    saved = (_load(_state_file('media_folders.json')).get(_who(session)) or {}).get(kind)
    if isinstance(saved, list):
        return [{'share': str(f.get('share') or ''), 'path': str(f.get('path') or '')}
                for f in saved if isinstance(f, dict)][:MAX_FOLDERS], True
    return default_folders(session, kind), False


@bp.post('/api/media-library/folders')
def set_folders():
    """{"kind": "music", "folders": [{"share", "path"}]}; folders null: the usual ones again."""
    session, refused = _session()
    if refused:
        return refused
    data = request.get_json(silent=True)
    data = data if isinstance(data, dict) else {}
    kind, folders = data.get('kind'), data.get('folders')
    if kind not in KINDS or not (folders is None or isinstance(folders, list)):
        return jsonify({'error': 'Choose folders.'}), 400
    if folders is not None:
        if len(folders) > MAX_FOLDERS:
            return jsonify({'error': f'Choose at most {MAX_FOLDERS} folders.'}), 400
        clean = []
        for item in folders:
            found = _file(session, item.get('share'), item.get('path')) if isinstance(item, dict) else None
            if not found:
                return jsonify({'error': 'You cannot open one of these folders.'}), 404
            entry = {'share': found[0]['name'], 'path': found[2]}
            if entry not in clean:
                clean.append(entry)
        folders = clean
    with _lock:
        path = _state_file('media_folders.json')
        state = _load(path)
        mine: dict[str, Any] = state.get(_who(session)) or {}
        if folders is None:
            mine.pop(kind, None)
        else:
            mine[kind] = folders
        state[_who(session)] = mine
        _store(path, state)
    return jsonify({'success': True})


# ── Titles ──────────────────────────────────────────────────────────────────

class TagCache:
    """Tags by file (path, size, date), read in the background and kept on disk. One helper call
    (`files-tags`, as the person) reads a whole batch of files."""

    def __init__(self) -> None:
        self._data: dict[str, Any] | None = None
        self._path = ''
        self._waiting: set[str] = set()
        self._failed: dict[str, float] = {}      # a batch that did not work is not asked again at once
        self._pool: ThreadPoolExecutor | None = None
        self._lock = threading.Lock()

    def _open(self) -> dict[str, Any]:
        path = os.path.join(str(_hooks['cache_dir']()), 'media-tags.json')
        if self._data is None or path != self._path:
            self._path, self._data = path, _load(path)
        return self._data

    @staticmethod
    def key(path: str, size: int, mtime: int) -> str:
        return hashlib.sha256(f'{path}|{size}|{mtime}'.encode('utf-8', 'surrogateescape')).hexdigest()[:32]

    def get(self, key: str) -> dict[str, Any] | None:
        with self._lock:
            return self._open().get(key)

    def read_later(self, folder: str, files: list[tuple[str, str]], user: str | None) -> int:
        """Queues (key, path below the folder) pairs; returns how many are still to come."""
        now = time.time()
        with self._lock:
            wanted = [f for f in files if now - self._failed.get(f[0], 0) >= RETRY_SECONDS]
            new = [f for f in wanted if f[0] not in self._waiting]
            self._waiting.update(key for key, _ in new)
            if new and self._pool is None:
                self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='tags',
                                                initializer=hub_thumbs._low_priority)
            for at in range(0, len(new), files_ops.TAGS_BATCH):
                assert self._pool is not None
                self._pool.submit(self._read, folder, new[at:at + files_ops.TAGS_BATCH], user)
        return len(wanted)

    def _read(self, folder: str, batch: list[tuple[str, str]], user: str | None) -> None:
        results: list[Any] = []
        try:
            names = json.dumps([name for _, name in batch]).encode()
            answer, _ = files_manager.pipe_helper(['files-tags', folder], io.BytesIO(names), user=user)
            found = (answer or {}).get('results')
            results = found if isinstance(found, list) else []
        finally:
            with self._lock:
                data = self._open()
                for (key, _), tags_found in zip(batch, results, strict=False):
                    if isinstance(tags_found, dict):     # a refused file is not remembered as "no tags"
                        while len(data) >= MAX_CACHED_TAGS:
                            data.pop(next(iter(data)))
                        data[key] = tags_found
                    else:
                        self._failed[key] = time.time()
                if not results:                          # the whole call failed
                    self._failed.update((key, time.time()) for key, _ in batch)
                if len(self._failed) > MAX_CACHED_TAGS:
                    self._failed.clear()
                # What the time limit left over is asked for again with the next refresh.
                self._waiting.difference_update(key for key, _ in batch)
                try:
                    if any(isinstance(r, dict) for r in results):
                        _store(self._path, data)
                except OSError:
                    pass

    def idle(self) -> bool:
        with self._lock:
            return not self._waiting


tags = TagCache()


# ── The list ────────────────────────────────────────────────────────────────

def _subtitles(name: str, neighbours: list[str]) -> list[str]:
    """"film.srt", "film.de.vtt" beside "film.mkv"."""
    stem = os.path.splitext(name)[0].lower()
    return sorted(n for n in neighbours if n.lower().endswith(SUBTITLE_TYPES)
                  and (os.path.splitext(n)[0].lower() == stem or n.lower().startswith(stem + '.')))


def _visible(rel: str) -> bool:
    return not any(part.startswith('.') for part in rel.split('/'))


@bp.get('/api/media-library')
def library():
    session, refused = _session()
    if refused:
        return refused
    kind = request.args.get('kind', '')
    if kind not in KINDS:
        return jsonify({'error': 'Choose music, audiobooks or videos.'}), 400
    folders, own_choice = chosen_folders(session, kind)
    fresh = request.args.get('fresh') == '1'
    wanted = hub_video.VIDEO_TYPES if kind == 'videos' else AUDIO_TYPES
    items: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    shown_folders, complete, pending = [], True, 0
    for folder in folders:
        found = _file(session, folder['share'], folder['path'])
        tree, base, user = None, '', None
        if found:
            share, base, rel = found
            user = _hooks['as_user'](session, share)
            tree = _tree(base, user, fresh)
        shown_folders.append({**folder, 'ok': tree is not None})
        if tree is None or not found:
            continue
        complete = complete and bool(tree.get('complete', True))
        beside: dict[str, list[str]] = {}
        for entry in tree.get('entries') or []:
            if entry.get('type') == 'file':
                parent, _, name = str(entry.get('path') or '').rpartition('/')
                beside.setdefault(parent, []).append(name)
        untagged: list[tuple[str, str]] = []
        for entry in tree.get('entries') or []:
            below = str(entry.get('path') or '')
            if entry.get('type') != 'file' or not below.lower().endswith(wanted) or not _visible(below):
                continue
            path_in_share = '/'.join(p for p in (rel, below) if p)
            if (share['name'], path_in_share) in seen:
                continue
            if len(items) >= MAX_ITEMS:
                complete = False
                break
            seen.add((share['name'], path_in_share))
            parent, _, name = below.rpartition('/')
            size, mtime = int(entry.get('size') or 0), int(entry.get('mtime') or 0)
            item: dict[str, Any] = {'share': share['name'], 'path': path_in_share, 'root': rel, 'size': size, 'mtime': mtime}
            names = beside.get(parent, [])
            if any(n.lower() in COVER_NAMES for n in names):
                item['cover'] = True
            if kind == 'videos':
                subs = _subtitles(name, names)
                if subs:
                    item['subtitles'] = subs
            else:
                absolute = os.path.join(base, below)
                key = tags.key(absolute, size, mtime)
                known = tags.get(key)
                if known is None:
                    untagged.append((key, below))
                else:
                    item.update({k: known[k] for k in ('title', 'artist', 'album', 'album_artist', 'track', 'disc') if known.get(k)})
                    item['cover'] = bool(item.get('cover') or known.get('cover'))
            items.append(item)
        if untagged:
            pending += tags.read_later(base, untagged, user)
    return jsonify({'kind': kind, 'folders': shown_folders, 'chosen': own_choice, 'items': items,
                    'pending': pending, 'complete': complete})


# ── Playing ─────────────────────────────────────────────────────────────────

_sizes: dict[tuple[str, str], tuple[float, int]] = {}


def _size(path: str, user: str | None) -> int | None:
    key, now = (str(user), path), time.time()
    with _lock:
        kept = _sizes.get(key)
    if kept and now - kept[0] < 60:
        return kept[1]
    size = files_manager.file_size(path, user=user)
    if size is not None:
        with _lock:
            if len(_sizes) > 500:
                _sizes.clear()
            _sizes[key] = (now, size)
    return size


@bp.get('/api/media-library/stream')
def stream():
    """An audio or video file as it is, with Range requests. Unlike the 10-minute links of Files
    this address keeps working through a long book; rights are checked every time (the helper
    opens the file as the person)."""
    session, refused = _session()
    if refused:
        return refused
    found = _file(session, request.args.get('share'), request.args.get('path'))
    name = os.path.basename(found[2]) if found else ''
    if not found or not name.lower().endswith(AUDIO_TYPES + hub_video.VIDEO_TYPES):
        return jsonify({'error': 'This file is not there.'}), 404
    share, path, _ = found
    user = _hooks['as_user'](session, share)
    size = _size(path, user)
    if size is None:
        return jsonify({'error': 'This file could not be read.'}), 404
    part, ok = files_manager.parse_range(request.headers.get('Range'), size)
    if not ok:
        return Response(status=416, headers={'Content-Range': f'bytes */{size}'})
    body, error = files_manager.open_stream(path, part=part, user=user)
    if body is None:
        return jsonify({'error': error or 'This file could not be read.'}), 404
    mime, inline = files_manager.content_type('x.m4a' if name.lower().endswith('.m4b') else name, True)
    headers = {'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=600',
               'Content-Length': str(part[1] if part else size), 'Content-Security-Policy': "default-src 'none'; sandbox"}
    if not inline:
        headers['Content-Disposition'] = f"attachment; filename*=UTF-8''{quote(name)}"
    if part:
        headers['Content-Range'] = f'bytes {part[0]}-{part[0] + part[1] - 1}/{size}'
    return Response(body, status=206 if part else 200, mimetype=mime, headers=headers, direct_passthrough=True)


def _read_whole(path: str, user: str | None, limit: int) -> bytes | None:
    body, _ = files_manager.open_stream(path, user=user)
    if body is None:
        return None
    data = b''
    for piece in body:
        data += piece
        if len(data) > limit:
            if hasattr(body, 'close'):
                body.close()
            return None
    return data


def _cover_bytes(share: dict[str, Any], path: str, user: str | None) -> bytes | None:
    """The picture in the file's tags, else cover.jpg or folder.jpg beside it."""
    size = files_manager.file_size(path, user=user)
    if size is None:
        return None
    if path.lower().endswith(AUDIO_TYPES):
        def read(start: int, length: int) -> bytes | None:
            body, _ = files_manager.open_stream(path, part=(start, length), user=user)
            return None if body is None else b''.join(body)
        picture = hub_media_tags.read_tags(os.path.basename(path), size, read, picture=True).get('picture')
        if picture:
            return picture
    folder = os.path.dirname(path)
    entries, _ = files_manager.list_entries(folder, user=user)
    names = {str(e.get('name', '')).lower(): str(e.get('name')) for e in entries or [] if e.get('type') == 'file'}
    for wanted in COVER_NAMES:
        if wanted in names:
            return _read_whole(os.path.join(folder, names[wanted]), user, hub_media_tags.MAX_PICTURE)
    return None


@bp.get('/api/media-library/cover')
def cover():
    session, refused = _session()
    if refused:
        return refused
    found = _file(session, request.args.get('share'), request.args.get('path'))
    if not found or not found[2].lower().endswith(AUDIO_TYPES):
        return jsonify({'error': 'No cover.'}), 404
    share, path, _ = found
    user = _hooks['as_user'](session, share)
    # Rights are checked here even when the picture is kept already.
    if _size(path, user) is None:
        return jsonify({'error': 'No cover.'}), 404
    stamp = str(request.args.get('v') or '')
    key = hub_thumbs.key_for(user, path, 'cover|' + stamp, False)
    folder = os.path.join(str(_hooks['cache_dir']()), 'covers')
    jpeg = hub_thumbs.cached(folder, key)
    if jpeg is None:
        def make() -> bytes:
            data = _cover_bytes(share, path, user)
            made = hub_video.jpeg(data, 'cover.jpg', COVER_SIDE) if data else None
            hub_thumbs._keep(folder, key, made or b'')
            return made or b''
        future = hub_thumbs.queue.submit(key, make)
        jpeg = future.result(timeout=90) if future else b''
    if not jpeg:
        return jsonify({'error': 'No cover.'}), 404
    return Response(jpeg, mimetype='image/jpeg', headers={'Cache-Control': 'private, max-age=86400',
                                                          'X-Content-Type-Options': 'nosniff'})


def to_vtt(data: bytes) -> str:
    """An .srt or .vtt file as WebVTT, which is what browsers read."""
    try:
        text = data.decode('utf-8-sig')
    except UnicodeDecodeError:
        text = data.decode('cp1252', 'replace')
    text = text.replace('\r\n', '\n').replace('\r', '\n')
    if text.startswith('WEBVTT'):
        return text
    lines = [line.replace(',', '.') if '-->' in line else line for line in text.split('\n')]
    return 'WEBVTT\n\n' + '\n'.join(lines)


@bp.get('/api/media-library/subtitle')
def subtitle():
    session, refused = _session()
    if refused:
        return refused
    found = _file(session, request.args.get('share'), request.args.get('path'))
    if not found or not found[2].lower().endswith(SUBTITLE_TYPES):
        return jsonify({'error': 'No subtitles.'}), 404
    share, path, _ = found
    data = _read_whole(path, _hooks['as_user'](session, share), MAX_SUBTITLE_BYTES)
    if data is None:
        return jsonify({'error': 'No subtitles.'}), 404
    return Response(to_vtt(data), mimetype='text/vtt', headers={'Cache-Control': 'private, max-age=600',
                                                               'X-Content-Type-Options': 'nosniff'})


# ── Where to go on ──────────────────────────────────────────────────────────

def _seconds(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value < 10 ** 7:
        raise ValueError
    return round(float(value), 1)


@bp.get('/api/media-library/positions')
def positions():
    session, refused = _session()
    if refused:
        return refused
    mine = _load(_state_file('media_positions.json')).get(_who(session))
    shares = _hooks['shares_for'](session)
    return jsonify({'positions': {key: value for key, value in (mine or {}).items()
                                  if isinstance(value, dict) and value.get('share') in shares}})


@bp.post('/api/media-library/positions')
def save_position():
    """{"kind": "audiobooks"|"videos", "share", "book" (a book's folder, or the video), "path" (the file
    playing), "time", "duration"}. {"forget": true} removes it."""
    session, refused = _session()
    if refused:
        return refused
    data = request.get_json(silent=True)
    data = data if isinstance(data, dict) else {}
    kind = data.get('kind')
    book = _file(session, data.get('share'), data.get('book'))
    playing = _file(session, data.get('share'), data.get('path'))
    if kind not in ('audiobooks', 'videos') or not book or not playing:
        return jsonify({'error': 'This could not be saved.'}), 400
    try:
        entry = {'kind': kind, 'share': book[0]['name'], 'book': book[2], 'path': playing[2],
                 'time': _seconds(data.get('time', 0)), 'duration': _seconds(data.get('duration', 0)),
                 'updated': round(time.time(), 1)}
    except ValueError:
        return jsonify({'error': 'This could not be saved.'}), 400
    key = f"{kind}:{entry['share']}/{entry['book']}"
    if len(key) > 2000 or len(entry['path']) > 2000:
        return jsonify({'error': 'This could not be saved.'}), 400
    with _lock:
        path = _state_file('media_positions.json')
        state = _load(path)
        mine: dict[str, Any] = state.get(_who(session)) or {}
        if data.get('forget') is True:
            mine.pop(key, None)
        else:
            mine[key] = entry
            for old in sorted(mine, key=lambda k: mine[k].get('updated', 0))[:-MAX_POSITIONS]:
                del mine[old]
        state[_who(session)] = mine
        _store(path, state)
    return jsonify({'success': True})
