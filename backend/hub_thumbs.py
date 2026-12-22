#!/usr/bin/env python3
"""Small pictures for the Hub: grid thumbnails and screen-size previews.

A phone must never fetch a 12 megapixel original to draw a tile or to look
at a photo. This module makes JPEGs of the right size, keeps them in the Hub
cache and makes them ahead of time for folders that were just opened.

Work runs on a few low-priority threads from two queues: what somebody is
waiting for first (newest request first, that is what is on their screen),
then what is made ahead. Nothing here decides who may see a picture: the
caller passes the account the file is read as.

The cache has a limit: the longest unused pictures go first, and a nearly
full disk gets none at all. Each folder of pictures has a folder here, so
the small pictures of a file that was deleted or renamed can be removed.
"""

import glob
import hashlib
import os
import shutil
import threading
import time
from collections import deque
from concurrent.futures import Future
from functools import partial
from typing import Any, Callable

import files_manager
import hub_video

THUMB_SIDE = 320
PREVIEW_SIDE = 2000                     # a phone or laptop screen; the original is for zooming
THUMB_MAX_SOURCE_BYTES = 60 * 1024 ** 2
PREVIEW_MAX_SOURCE_BYTES = 120 * 1024 ** 2
BACKGROUND_LIMIT = 3000                 # most pictures waiting to be made ahead
CACHE_MAX_BYTES = 4 * 1024 ** 3         # never more than this,
CACHE_SHARE = 0.05                      # nor more than this part of the room that is there
FREE_RESERVE_BYTES = 2 * 1024 ** 3      # left free on the disk (on a small one: a twentieth)
TOUCH_AFTER = 3600                      # seconds before "used" is noted again
PICTURE_TYPES = ('.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.avif') + hub_video.PREVIEW_TYPES


def workers() -> int:
    return max(2, min(3, (os.cpu_count() or 2) - 1))


def _low_priority() -> None:
    """Decoding photos must not slow down people copying files (on Linux nice applies per thread)."""
    try:
        os.setpriority(os.PRIO_PROCESS, threading.get_native_id(), 10)
    except (AttributeError, OSError):
        pass


class Queue:
    """Jobs by key, each made once: urgent ones (newest first) before those made ahead."""

    def __init__(self, count: int | None = None):
        self._count = count or workers()
        self._wake = threading.Condition()
        self._urgent: deque[str] = deque()
        self._later: deque[str] = deque()
        self._jobs: dict[str, tuple[Callable[[], Any], Future]] = {}
        self._threads: list[threading.Thread] = []

    def _start(self) -> None:
        while len(self._threads) < self._count:
            thread = threading.Thread(target=self._run, name=f'thumbs-{len(self._threads)}', daemon=True)
            self._threads.append(thread)
            thread.start()

    def submit(self, key: str, work: Callable[[], Any], urgent: bool = True) -> Future | None:
        """A future for the job. Made-ahead jobs beyond the limit are dropped (None)."""
        with self._wake:
            job = self._jobs.get(key)
            if job:
                if urgent:
                    self._urgent.append(key)          # somebody waits now: to the front
                    self._wake.notify()
                return job[1]
            if not urgent and len(self._later) >= BACKGROUND_LIMIT:
                return None
            future: Future = Future()
            self._jobs[key] = (work, future)
            (self._urgent if urgent else self._later).append(key)
            self._start()
            self._wake.notify()
            return future

    def _take(self) -> tuple[str, Callable[[], Any], Future]:
        with self._wake:
            while True:
                while self._urgent or self._later:
                    key = self._urgent.pop() if self._urgent else self._later.popleft()
                    job = self._jobs.get(key)
                    # A key can be in both queues; whoever comes second finds it running or done.
                    if job and not job[1].running() and not job[1].done():
                        job[1].set_running_or_notify_cancel()
                        return key, job[0], job[1]
                self._wake.wait()

    def _run(self) -> None:
        _low_priority()
        while True:
            key, work, future = self._take()
            try:
                future.set_result(work())
            except BaseException as exc:  # noqa: BLE001 - the one who waits gets it
                future.set_exception(exc)
            finally:
                with self._wake:
                    self._jobs.pop(key, None)

    def idle(self) -> bool:
        with self._wake:
            return not self._jobs


queue = Queue()


def _digest(text: str, length: int) -> str:
    return hashlib.sha256(text.encode('utf-8', 'surrogateescape')).hexdigest()[:length]


def key_for(user: str | None, path: str, stamp: str, large: bool) -> str:
    """Where this picture is kept, below the cache: <its folder>/<name>-<person>-<date>."""
    folder, name = os.path.split(path)
    return f'{_digest(folder, 32)}/{_digest(name, 24)}-{_digest(str(user), 8)}-{_digest(stamp, 12)}{"-l" if large else ""}'


def cache_path(folder: str, key: str) -> str:
    return os.path.join(folder, *key.split('/')) + '.jpg'


def cached(folder: str, key: str) -> bytes | None:
    """The kept JPEG; b'' when the file is known to be no picture; None when not made yet."""
    target = cache_path(folder, key)
    try:
        with open(target, 'rb') as f:
            data = f.read()
    except OSError:
        return None
    try:
        if time.time() - os.stat(target).st_mtime > TOUCH_AFTER:
            os.utime(target)                    # used: the last to go
    except OSError:
        pass
    return data


def _reserve(total: int) -> int:
    return min(FREE_RESERVE_BYTES, total // 20)


def _on_disk(size: int) -> int:
    return max(4096, (size + 4095) // 4096 * 4096)


_trim_lock = threading.Lock()
_written: dict[str, int] = {}              # per cache folder, since it was last trimmed


def trim(folder: str) -> int:
    """Removes the longest unused pictures until the cache fits. Bytes it then holds."""
    entries = []
    for path in glob.glob(os.path.join(glob.escape(folder), '*', '*.jpg')):
        try:
            info = os.stat(path)
        except OSError:
            continue
        entries.append((info.st_mtime, _on_disk(info.st_size), path))
    held = sum(size for _, size, _ in entries)
    try:
        usage = shutil.disk_usage(folder)
    except OSError:
        return held
    budget = min(CACHE_MAX_BYTES, int((usage.free + held) * CACHE_SHARE))
    short = _reserve(usage.total) - usage.free
    if held <= budget and short <= 0:
        return held
    # A little below the limit, so that the next picture does not start this again.
    goal = min(int(budget * 0.9), held - max(0, short))
    for _, size, path in sorted(entries):
        if held <= goal:
            break
        try:
            os.remove(path)
            held -= size
            os.rmdir(os.path.dirname(path))    # only goes when it is empty
        except OSError:
            pass
    return held


def _keep(folder: str, key: str, data: bytes) -> None:
    target = cache_path(folder, key)
    try:
        os.makedirs(folder, exist_ok=True)
        usage = shutil.disk_usage(folder)
        full = usage.free - _on_disk(len(data)) < _reserve(usage.total)
        if not full:
            os.makedirs(os.path.dirname(target), exist_ok=True)
            tmp = f'{target}.{threading.get_native_id()}.tmp'
            with open(tmp, 'wb') as f:
                f.write(data)
            os.replace(tmp, target)
            # An older state of the same file is of no use any more.
            parts = os.path.basename(key).split('-')
            for old in glob.glob(os.path.join(glob.escape(os.path.dirname(target)), f'{parts[0]}-{parts[1]}-*.jpg')):
                other = os.path.basename(old)[:-4].split('-')
                if other[2] != parts[2] and other[3:] == parts[3:]:
                    os.remove(old)
    except OSError:
        return
    # Looking through the whole cache costs something: at the first picture, then now and again.
    with _trim_lock:
        first = folder not in _written
        _written[folder] = _written.get(folder, 0) + _on_disk(len(data))
        if first or full or _written[folder] > 32 * 1024 ** 2:
            _written[folder] = 0
            trim(folder)


def forget(folder: str, path: str) -> None:
    """A file (or folder) is gone or has another name: its small pictures go too.
    Folders inside a removed folder are left to the limit."""
    parent, name = os.path.split(path)
    own = os.path.join(folder, _digest(parent, 32))
    for old in glob.glob(os.path.join(glob.escape(own), f'{_digest(name, 24)}-*.jpg')):
        try:
            os.remove(old)
        except OSError:
            pass
    shutil.rmtree(os.path.join(folder, _digest(path, 32)), ignore_errors=True)


def keep_only(folder: str, directory: str, names: list[str]) -> None:
    """`names` is all that is in `directory` now: removes the pictures of files that left it
    by another way (a network drive, a phone)."""
    own = os.path.join(folder, _digest(directory, 32))
    try:
        kept = os.listdir(own)
    except OSError:
        return
    there = {_digest(name, 24) for name in names}
    for entry in kept:
        if entry.endswith('.jpg') and entry.split('-')[0] not in there:
            try:
                os.remove(os.path.join(own, entry))
            except OSError:
                pass


def _read_part(path: str, user: str | None):
    """read(start, length) -> bytes of the file, as the person."""
    def read(start: int, length: int) -> bytes | None:
        stream, _ = files_manager.open_stream(path, part=(start, length), user=user)
        return None if stream is None else b''.join(stream)
    return read


def make(path: str, user: str | None, large: bool, folder: str, key: str) -> bytes | None:
    """Reads the file as the person and makes (and keeps) its JPEG; None when there is none."""
    existing = cached(folder, key)
    if existing is not None:
        return existing or None
    name = os.path.basename(path)
    side = PREVIEW_SIDE if large else THUMB_SIDE
    if hub_video.is_video(name):
        os.makedirs(folder, exist_ok=True)          # the still is cut from a temporary file there
        size = files_manager.file_size(path, user=user)
        if size is None:
            return None
        still = hub_video.video_still(name, size, _read_part(path, user), workdir=folder)
        if still:
            _keep(folder, key, still)
        return still
    limit = PREVIEW_MAX_SOURCE_BYTES if large else THUMB_MAX_SOURCE_BYTES
    # One helper call: ask for one byte more than allowed to learn that the file is too big.
    stream, _ = files_manager.open_stream(path, part=(0, limit + 1), user=user)
    if stream is None:
        return None
    data = b''.join(stream)
    if not data or len(data) > limit:
        return None
    jpeg = hub_video.jpeg(data, name, side, 82 if large else 78)
    if jpeg is None:
        # Remembered, so a broken file is not read again on every visit. Not for HEIC:
        # installing support for it must be enough.
        if not name.lower().endswith(hub_video.HEIF_TYPES):
            _keep(folder, key, b'')
        return None
    _keep(folder, key, jpeg)
    return jpeg


def get(path: str, user: str | None, stamp: str, large: bool, folder: str, timeout: float = 90) -> bytes | None:
    """The JPEG of a picture or video still, from the cache or made now."""
    key = key_for(user, path, stamp, large)
    existing = cached(folder, key)
    if existing is not None:
        return existing or None
    future = queue.submit(key, lambda: make(path, user, large, folder, key))
    assert future is not None
    return future.result(timeout=timeout)


def make_ahead(files: list[tuple[str, str]], user: str | None, folder: str) -> int:
    """Grid thumbnails for (path, date) pairs that have none yet, in the background. Videos are
    left to when they are looked at (a still needs much reading). How many were queued."""
    queued = 0
    for path, stamp in files:
        if not path.lower().endswith(PICTURE_TYPES):
            continue
        key = key_for(user, path, stamp, False)
        if os.path.exists(cache_path(folder, key)):
            continue
        if queue.submit(key, partial(make, path, user, False, folder, key), urgent=False) is None:
            break
        queued += 1
    return queued
