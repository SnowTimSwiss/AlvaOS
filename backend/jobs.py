"""Running tasks: what the NAS is busy with right now, for the tasks button in
the top bar (frontend/notifications.js, like the jobs list in TrueNAS).

A long task reports through a small handle:

    job = jobs.start('gpu', 'Installing the NVIDIA driver', link='apps.html#graphics')
    job.update(progress=40, step='Downloading')      # progress None: no number known
    job.finish()                                      # or job.finish(error='It did not work.')

``key`` makes a task unique ("the AlvaOS update", "app jellyfin"): starting a
task with a key that is already running hands back that task, so code that
reports from several places (a status writer, a worker) keeps one entry.

Finished tasks stay listed for an hour. The list is kept in memory and in a
small file, so a task the backend does not own (the update script, a btrfs
data check) can be followed across a restart: such kinds register a syncer
that looks at the real state when the list is read. A running task of any
other kind that was started by an earlier backend process has lost its worker
and is shown as stopped.
"""

from __future__ import annotations

import json
import os
import threading
import time
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

KEEP_SECONDS = 3600          # finished tasks are listed this long
MAX_JOBS = 50
SAVE_EVERY = 2.0             # seconds between writes for progress-only changes
SYNC_EVERY = 3.0             # seconds between syncer runs per kind
INTERRUPTED = 'It stopped when the NAS service restarted. Start it again.'

_lock = threading.RLock()
_jobs: dict[str, dict[str, Any]] = {}
_loaded = False
_last_save = 0.0
_syncers: dict[str, Callable[[Job], None]] = {}
_last_sync: dict[str, float] = {}
_RUN = uuid.uuid4().hex     # this backend process

_KEEP: Any = object()


def state_file() -> str:
    # ALVAOS_STATE_DIR: the tests keep their state out of /var/lib/alvaos.
    return os.path.join(os.environ.get('ALVAOS_STATE_DIR') or '/var/lib/alvaos', 'jobs.json')


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _age(iso: str) -> float:
    try:
        return time.time() - datetime.fromisoformat(iso).timestamp()
    except (TypeError, ValueError):
        return 0.0


def _load() -> None:
    global _loaded
    if _loaded:
        return
    _loaded = True
    try:
        with open(state_file()) as f:
            data = json.load(f)
    except (OSError, ValueError):
        return
    for job in data if isinstance(data, list) else []:
        if isinstance(job, dict) and job.get('id') and job.get('state') in ('running', 'done', 'failed'):
            _jobs.setdefault(str(job['id']), job)


def _save(force: bool = False) -> None:
    global _last_save
    now = time.monotonic()
    if not force and now - _last_save < SAVE_EVERY:
        return
    _last_save = now
    path = state_file()
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = f'{path}.tmp'
        with open(tmp, 'w') as f:
            json.dump(list(_jobs.values()), f)
        os.replace(tmp, path)
    except OSError:
        pass    # the list in memory still works


def _prune() -> None:
    for job_id, job in list(_jobs.items()):
        if job['state'] != 'running' and _age(job.get('finished_at') or '') > KEEP_SECONDS:
            del _jobs[job_id]
    if len(_jobs) > MAX_JOBS:
        finished = sorted((j for j in _jobs.values() if j['state'] != 'running'), key=lambda j: j['started_at'])
        for job in finished[:len(_jobs) - MAX_JOBS]:
            del _jobs[job['id']]


class Job:
    """A handle on one task. Every method is safe to call from any thread, and
    does nothing once the task has finished."""

    def __init__(self, job_id: str):
        self.id = job_id

    def _get(self) -> dict[str, Any] | None:
        return _jobs.get(self.id)

    @property
    def running(self) -> bool:
        with _lock:
            job = self._get()
            return bool(job and job['state'] == 'running')

    @property
    def title(self) -> str:
        with _lock:
            job = self._get()
            return str(job['title']) if job else ''

    @property
    def data(self) -> dict[str, Any]:
        with _lock:
            job = self._get()
            return dict(job.get('data') or {}) if job else {}

    def update(self, progress: Any = _KEEP, step: Any = _KEEP, title: Any = _KEEP, **data: Any) -> None:
        """progress 0-100, or None when there is no number; step: what it does now."""
        with _lock:
            job = self._get()
            if not job or job['state'] != 'running':
                return
            if progress is not _KEEP:
                job['progress'] = None if progress is None else max(0, min(100, int(progress)))
            if step is not _KEEP:
                job['step'] = str(step or '')
            if title is not _KEEP and title:
                job['title'] = str(title)
            if data:
                job.setdefault('data', {}).update(data)
            job['updated_at'] = _now()
            _save()

    def finish(self, error: str | None = None, done_text: str | None = None) -> None:
        with _lock:
            job = self._get()
            if not job or job['state'] != 'running':
                return
            job['state'] = 'failed' if error else 'done'
            job['error'] = str(error or '')
            if done_text:
                job['done_text'] = str(done_text)
            if not error:
                job['progress'] = 100
            job['finished_at'] = job['updated_at'] = _now()
            _save(force=True)


def start(kind: str, title: str, *, key: str | None = None, step: str = '', progress: int | None = None,
          link: str = '', done_text: str = '', data: dict[str, Any] | None = None) -> Job:
    """Start a task, or hand back the running one with the same key."""
    with _lock:
        _load()
        if key:
            existing = find(key)
            if existing:
                return existing
        _prune()
        job_id = uuid.uuid4().hex[:12]
        _jobs[job_id] = {
            'id': job_id,
            'kind': str(kind),
            'key': str(key or ''),
            'title': str(title),
            'state': 'running',
            'progress': None if progress is None else max(0, min(100, int(progress))),
            'step': str(step or ''),
            'link': str(link or ''),
            'done_text': str(done_text or ''),
            'error': '',
            'started_at': _now(),
            'updated_at': _now(),
            'finished_at': '',
            'run': _RUN,
            'data': dict(data or {}),
        }
        _save(force=True)
        return Job(job_id)


def find(key: str) -> Job | None:
    """The running task with this key, if there is one."""
    with _lock:
        _load()
        for job in _jobs.values():
            if job.get('key') == key and job['state'] == 'running':
                return Job(job['id'])
    return None


CRASHED = 'It stopped unexpectedly. Try again; if it happens again, restart the NAS.'


def guarded(key: str | Callable[..., str], target: Callable[..., Any],
            on_error: Callable[[], None] | None = None) -> Callable[..., Any]:
    """Wrap a worker thread's target: if it raises, the task with this key ends
    as failed instead of staying "running" forever. ``key`` is a string, or a
    function of the worker's arguments. The exception is still raised."""
    def run(*args: Any, **kwargs: Any) -> Any:
        try:
            return target(*args, **kwargs)
        except BaseException:  # noqa: BLE001 - re-raised below
            try:
                task = find(key(*args, **kwargs) if callable(key) else key)
                if task:
                    task.finish(error=CRASHED)
                if on_error:
                    on_error()
            finally:
                raise
    return run


def register_syncer(kind: str, syncer: Callable[[Job], None]) -> None:
    """For tasks the backend does not run itself: ``syncer(job)`` is called for
    each running task of this kind when the list is read (at most every few
    seconds), and calls job.update / job.finish from the real state. Such tasks
    also survive a backend restart."""
    _syncers[kind] = syncer


def _sync() -> None:
    with _lock:
        running = [dict(j) for j in _jobs.values() if j['state'] == 'running']
    for job in running:
        syncer = _syncers.get(job['kind'])
        if syncer is None:
            if job.get('run') != _RUN:
                Job(job['id']).finish(error=INTERRUPTED)
            continue
        last = _last_sync.get(job['id'], 0.0)
        if time.monotonic() - last < SYNC_EVERY:
            continue
        _last_sync[job['id']] = time.monotonic()
        try:
            syncer(Job(job['id']))
        except Exception:  # noqa: BLE001 - a broken syncer must not break the list
            pass


PUBLIC_FIELDS = ('id', 'kind', 'title', 'state', 'progress', 'step', 'link', 'done_text', 'error',
                 'started_at', 'updated_at', 'finished_at')


def listing() -> list[dict[str, Any]]:
    """Running tasks first (newest first), then the ones finished in the last hour."""
    with _lock:
        _load()
    _sync()
    with _lock:
        _prune()
        jobs = [{k: job.get(k) for k in PUBLIC_FIELDS} for job in _jobs.values()]
    running = sorted((j for j in jobs if j['state'] == 'running'), key=lambda j: str(j['started_at']), reverse=True)
    finished = sorted((j for j in jobs if j['state'] != 'running'), key=lambda j: str(j['finished_at']), reverse=True)
    return running + finished


def reset() -> None:
    """Forget everything (for the tests)."""
    global _loaded, _last_save
    with _lock:
        _jobs.clear()
        _last_sync.clear()
        _loaded = False
        _last_save = 0.0
