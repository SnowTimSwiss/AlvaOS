#!/usr/bin/env python3
"""Photos from an SD card or a USB drive: plug it in, look, import.

What it promises:

- Nothing on the card is ever changed. It is mounted read only (nosuid, nodev,
  noexec, no journal replay); the privilege helper sets those options itself
  and only for USB drives and SD cards that nothing else uses.
- Nothing happens without a click. Plugging in only shows a message; "Look"
  mounts and counts, "Import" copies.
- Only new photos and videos are copied: a file whose content is already
  somewhere in the destination is left out, whatever its name is.
- Names and links on the card are not trusted: symlinks are never followed,
  and names are cleaned before they are used on the NAS.
- Nothing on the NAS is overwritten: a different file with the same name gets
  a number.

Between looking and importing the card is not mounted, so it can be pulled out
at any moment the NAS is not copying.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import subprocess
import threading
import unicodedata
from datetime import datetime
from typing import Any, Callable, Iterator

import files_manager
import jobs
import photo_dates
import priv_policy
from common import CMD

SETTINGS_FILE = '/var/lib/alvaos/usb_import.json'
MOUNT_BASE = priv_policy.IMPORT_MOUNT_BASE
LSBLK = ['/usr/bin/lsblk', '-J', '-b', '-o',
         'NAME,TYPE,SIZE,FSTYPE,LABEL,UUID,TRAN,MODEL,MOUNTPOINT,MOUNTPOINTS']
# What lsblk calls a filesystem -> the driver it is mounted with. Btrfs, LVM,
# RAID and encrypted volumes are never offered: those are disks of a NAS or a
# computer, not camera cards.
DRIVERS = {'vfat': 'vfat', 'exfat': 'exfat', 'ntfs': 'ntfs3', 'ext2': 'ext4', 'ext3': 'ext4', 'ext4': 'ext4',
           'hfsplus': 'hfsplus'}
NAS_FILESYSTEMS = {'btrfs', 'swap', 'linux_raid_member', 'LVM2_member', 'crypto_LUKS', 'zfs_member'}
EXTENSIONS = ('.jpg', '.jpeg', '.png', '.heic', '.heif', '.avif', '.webp', '.gif', '.tif', '.tiff',
              '.dng', '.cr2', '.cr3', '.nef', '.arw', '.orf', '.rw2', '.raf',
              '.mp4', '.mov', '.m4v', '.avi', '.mts', '.m2ts', '.3gp', '.mkv')
SKIP_FOLDERS = {'system volume information', '$recycle.bin', 'lost+found', 'found.000'}
MIN_VOLUME = 100 * 1000 * 1000   # smaller ones are boot and recovery partitions
MAX_FILES = 100_000
MAX_DEPTH = 20
KEEP_FREE = 500 * 1000 * 1000
CHUNK = 1024 * 1024


class Stopped(Exception):
    """Ends a run with a sentence for the person."""


def clean_name(name: str, fallback: str = 'file') -> str:
    """A file name from a card as a name on the NAS: no control characters, no
    slashes, nothing Windows cannot show, never hidden, at most 200 bytes."""
    text = name.encode('utf-8', 'replace').decode('utf-8')
    text = ''.join('_' if c in '/\\:*?"<>|' or unicodedata.category(c).startswith('C') else c for c in text)
    text = text.strip().lstrip('. ').rstrip('. ')
    if not text:
        return fallback
    stem, ext = os.path.splitext(text)
    ext = ext[:20]
    while len((stem + ext).encode('utf-8')) > 200 and stem:
        stem = stem[:-1]
    return (stem + ext) or fallback


def walk_card(root: str) -> Iterator[tuple[str, int, int]]:
    """(path below root, size, modified) of the photos and videos on a card.
    Symlinks and special files are skipped, hidden folders too."""
    count = 0
    stack = [('', 0)]
    while stack:
        rel, depth = stack.pop()
        try:
            with os.scandir(os.path.join(root, rel) if rel else root) as it:
                entries = sorted(it, key=lambda e: e.name)
        except OSError:
            if not rel:
                raise
            continue
        for entry in entries:
            if entry.name.startswith('.'):
                continue
            path = f'{rel}/{entry.name}' if rel else entry.name
            try:
                info = entry.stat(follow_symlinks=False)
            except OSError:
                continue
            if stat.S_ISDIR(info.st_mode):
                if depth < MAX_DEPTH and entry.name.lower() not in SKIP_FOLDERS:
                    stack.append((path, depth + 1))
            elif stat.S_ISREG(info.st_mode) and info.st_size and entry.name.lower().endswith(EXTENSIONS):
                count += 1
                if count > MAX_FILES:
                    return
                yield path, info.st_size, int(info.st_mtime)


class CardReader:
    """One file of the card, read once, its SHA-256 computed on the way.
    A symlink or device in its place is refused."""

    def __init__(self, path: str):
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            os.close(fd)
            raise OSError('not a file')
        self.file = os.fdopen(fd, 'rb')
        self.hash = hashlib.sha256()
        self.count = 0
        self.failed = False

    def read(self, n: int = CHUNK) -> bytes:
        try:
            data = self.file.read(n)
        except OSError:
            self.failed = True
            raise
        self.hash.update(data)
        self.count += len(data)
        return data

    def close(self) -> None:
        self.file.close()


def file_hash(path: str) -> str:
    reader = CardReader(path)
    try:
        while reader.read():
            pass
        return reader.hash.hexdigest()
    finally:
        reader.close()


class UsbImport:
    def __init__(self, run: Callable, load_pools: Callable[[], dict], load_shares: Callable[[], dict],
                 system: priv_policy.System | None = None, mount_base: str = MOUNT_BASE,
                 settings_path: str = SETTINGS_FILE, device_exists: Callable[[str], bool] | None = None,
                 free_bytes: Callable[[str], int] | None = None,
                 lsblk: Callable[[], list] | None = None):
        self.run = run
        self.load_pools = load_pools
        self.load_shares = load_shares
        self.system = system or priv_policy.System()
        self.mount_base = mount_base
        self.settings_path = settings_path
        self.device_exists = device_exists or (lambda name: os.path.exists(f'/dev/{name}'))
        self.free_bytes = free_bytes or _free_bytes
        self._lsblk = lsblk or _lsblk
        self.lock = threading.RLock()
        self.state: dict[str, Any] = {'phase': 'idle'}
        self.stop = threading.Event()
        self.thread: threading.Thread | None = None
        self.plan: list[tuple[str, int, int]] = []

    # ── Which drives may be offered ──────────────────────────────────────

    def volumes(self) -> list[dict[str, Any]]:
        """The volumes that can be imported from. A drive is left out as a
        whole when any part of it belongs to the system or to a pool, or is in
        use for something else."""
        try:
            system = self.system.system_disks()
        except priv_policy.PolicyError:
            return []
        pools = self.load_pools() or {}
        found = []
        for disk in self._lsblk():
            name = str(disk.get('name') or '')
            if disk.get('type') != 'disk' or name in system:
                continue
            parts = disk.get('children') or []
            nodes = [disk, *parts]
            if any(self._in_use(n, pools) for n in nodes):
                continue
            for node in parts or [disk]:
                driver = DRIVERS.get(str(node.get('fstype') or ''))
                part = str(node.get('name') or '')
                size = int(node.get('size') or 0)
                if not driver or size < MIN_VOLUME or not re.fullmatch(r'[a-z0-9]{1,32}', part) \
                        or node.get('type') not in ('part', 'disk') or not self.system.removable(part):
                    continue
                model = str(disk.get('model') or '').strip()
                card = name.startswith('mmcblk') or bool(re.search(r'\bSD\b|card|reader', model, re.I))
                found.append({'id': part, 'uuid': str(node.get('uuid') or ''), 'size': size, 'driver': driver,
                              'label': clean_name(str(node.get('label') or ''), ''),
                              'kind': 'SD card' if card else 'USB drive'})
        return found

    def _in_use(self, node: dict[str, Any], pools: dict) -> bool:
        if str(node.get('fstype') or '') in NAS_FILESYSTEMS or (node.get('uuid') and node['uuid'] in pools):
            return True
        if node.get('type') == 'part' and node.get('children'):
            return True   # opened by something (RAID, LVM, encryption)
        mounts = [m for m in (node.get('mountpoints') or [node.get('mountpoint')]) if m]
        return any(not str(m).startswith(self.mount_base + '/') for m in mounts)

    # ── Destination ──────────────────────────────────────────────────────

    def destinations(self, user: str) -> list[dict[str, str]]:
        """Where imports may go: the person's own Photos first, then every
        shared folder."""
        import hub_apps
        shares = {str(s.get('name')): s for s in (self.load_shares() or {}).values()
                  if isinstance(s, dict) and str(s.get('path') or '').startswith('/')}
        out = []
        own = hub_apps.own_folder('photos', user, shares)
        if own and own[0] in shares:
            out.append({'id': 'own', 'name': 'My Photos', 'share': own[0], 'folder': own[1]})
        for name, share in sorted(shares.items(), key=lambda i: i[0].lower()):
            if share.get('personal_for') or share.get('hub_for'):
                continue
            folder = '' if name.lower() in ('photos', 'fotos') else 'Photos'
            out.append({'id': f'share:{name}', 'name': f'{name} / {folder}' if folder else name,
                        'share': name, 'folder': folder})
        for item in out:
            item['root'] = os.path.normpath(str(shares[item['share']]['path']))
        return out

    def _saved_destination(self) -> str:
        try:
            with open(self.settings_path) as f:
                return str(json.load(f).get('destination') or '')
        except (OSError, ValueError, AttributeError):
            return ''

    def destination(self, user: str) -> dict[str, str] | None:
        choices = self.destinations(user)
        saved = self._saved_destination()
        if saved:
            # The chosen folder is gone: ask again rather than go somewhere else.
            return next((c for c in choices if c['id'] == saved), None)
        return next((c for c in choices if c['id'] == 'own'), None)

    def set_destination(self, user: str, dest_id: str) -> str:
        if not any(c['id'] == dest_id for c in self.destinations(user)):
            return 'Choose one of the folders in the list.'
        tmp = f'{self.settings_path}.tmp'
        try:
            with open(tmp, 'w') as f:
                json.dump({'destination': dest_id}, f)
            os.replace(tmp, self.settings_path)
        except OSError:
            return 'The choice could not be saved.'
        return ''

    # ── State ────────────────────────────────────────────────────────────

    def busy(self) -> bool:
        return self.thread is not None and self.thread.is_alive()

    def _set(self, **values: Any) -> None:
        with self.lock:
            self.state.update(values)

    def status(self, user: str) -> dict[str, Any]:
        with self.lock:
            state = dict(self.state)
        volumes = self.volumes()
        if state.get('phase') == 'ready' and not any(v['id'] == state.get('volume', {}).get('id') for v in volumes):
            self.reset()
            state = {'phase': 'idle'}
        dest = self.destination(user)
        public = ('id', 'name')
        return {'volumes': [{k: v[k] for k in ('id', 'size', 'label', 'kind')} for v in volumes],
                'run': state,
                'destination': {k: dest[k] for k in public} if dest else None,
                'destinations': [{k: d[k] for k in public} for d in self.destinations(user)]}

    def reset(self) -> None:
        with self.lock:
            if not self.busy():
                self.state, self.plan = {'phase': 'idle'}, []

    def cancel(self) -> None:
        if self.busy():
            self.stop.set()
        else:
            self.reset()

    def _start_thread(self, target: Callable, *args: Any) -> None:
        self.stop = threading.Event()
        self.thread = threading.Thread(target=target, args=args, name='usb-import', daemon=True)
        self.thread.start()

    # ── Mounting ─────────────────────────────────────────────────────────

    def _mount(self, volume: dict[str, Any]) -> str:
        target = os.path.join(self.mount_base, volume['id'])
        if os.path.ismount(target):   # left over from before a restart
            self._unmount(target)
        res, err = self.run([CMD['MOUNT'], '-r', '-t', volume['driver'], f"/dev/{volume['id']}", target], timeout=60)
        if err or not res or res.returncode != 0:
            raise Stopped(f"The {volume['kind']} could not be opened. Nothing on it was changed. "
                          'Try it in a computer: it may need a repair there.')
        return target

    def _unmount(self, target: str) -> bool:
        res, err = self.run([CMD['UMOUNT'], target], timeout=60)
        if err or not res or res.returncode != 0:
            res, err = self.run([CMD['UMOUNT'], '-l', target], timeout=60)
            return False
        return True

    # ── Looking ──────────────────────────────────────────────────────────

    def scan(self, user: str, volume_id: str) -> str:
        with self.lock:
            if self.busy():
                return 'An import is running.'
            volume = next((v for v in self.volumes() if v['id'] == volume_id), None)
            if not volume:
                return 'That drive is not there any more.'
            dest = self.destination(user)
            if not dest:
                return 'Choose the folder for the photos first.'
            self.plan = []
            self.state = {'phase': 'looking', 'volume': {k: volume[k] for k in ('id', 'size', 'label', 'kind')},
                          'folder': dest['name'], 'found': 0}
            self._start_thread(self._scan, volume, dest)
        return ''

    def _scan(self, volume: dict[str, Any], dest: dict[str, str]) -> None:
        target = ''
        try:
            target = self._mount(volume)
            files = []
            for item in walk_card(target):
                self._check(volume)
                files.append(item)
                self._set(found=len(files))
            known, complete = self._existing(dest, {size for _, size, _ in files})
            new, skipped, unreadable = [], 0, 0
            seen: dict[int, set[str]] = {}
            sizes: dict[int, int] = {}
            for _, size, _ in files:
                sizes[size] = sizes.get(size, 0) + 1
            for number, (path, size, modified) in enumerate(files):
                self._check(volume)
                self._set(checked=number + 1)
                # Only files of the same size can be the same file: only those are read.
                if size in known or sizes[size] > 1:
                    try:
                        digest = file_hash(os.path.join(target, path))
                    except OSError:
                        self._check(volume)
                        unreadable += 1
                        continue
                    if digest in seen.setdefault(size, set()) or digest in self._hashes(known, size, volume):
                        skipped += 1
                        continue
                    seen[size].add(digest)
                new.append((path, size, modified))
            total = sum(size for _, size, _ in new)
            free = self.free_bytes(dest['root'])
            with self.lock:
                self.plan = new
                self.state.update(phase='ready', new=len(new), bytes=total, already=skipped, unreadable=unreadable,
                                  enough_room=total + KEEP_FREE <= free, free=free, checked_all=complete)
        except Stopped as e:
            self._set(phase='stopped', message=str(e))
        except Exception as e:  # noqa: BLE001 - the thread must report, not die
            print(f'Card import: looking failed: {e}')
            self._set(phase='stopped', message=self._what_happened(volume))
        finally:
            if target:
                self._unmount(target)

    def _existing(self, dest: dict[str, str], sizes: set[int]) -> tuple[dict[int, list], bool]:
        """Files already below the destination with one of these sizes:
        {size: [path, ...]}, and whether the whole folder was looked at."""
        base = os.path.join(dest['root'], dest['folder']) if dest['folder'] else dest['root']
        result, error = files_manager.run_helper(['files-tree', base], timeout=300)
        if result is None:
            if not os.path.lexists(base):
                return {}, True   # nothing there yet
            raise Stopped(f'The folder "{dest["name"]}" could not be read: {error}')
        out: dict[int, list] = {}
        for entry in result.get('entries') or []:
            if entry.get('type') == 'file' and entry.get('size') in sizes:
                out.setdefault(entry['size'], []).append(os.path.join(base, entry['path']))
        return out, bool(result.get('complete', True))

    def _hashes(self, known: dict[int, list], size: int, volume: dict[str, Any]) -> set[str]:
        """The content hashes of the files of one size on the NAS (read once)."""
        entry = known.get(size)
        if not entry:
            return set()
        if isinstance(entry, set):
            return entry
        digests = set()
        for path in entry:
            self._check(volume)
            stream, _ = files_manager.open_stream(path)
            if stream is None:
                continue
            digest = hashlib.sha256()
            for chunk in stream:
                digest.update(chunk)
            digests.add(digest.hexdigest())
        known[size] = digests   # type: ignore[assignment]
        return digests

    def _check(self, volume: dict[str, Any]) -> None:
        if not self.device_exists(volume['id']):
            raise Stopped(f"The {volume['kind']} was pulled out.")
        if self.stop.is_set():
            raise Stopped('Stopped.')

    def _what_happened(self, volume: dict[str, Any]) -> str:
        if not self.device_exists(volume['id']):
            return f"The {volume['kind']} was pulled out."
        return f"The {volume['kind']} could not be read. Nothing on it was changed."

    # ── Importing ────────────────────────────────────────────────────────

    def start(self, user: str) -> str:
        with self.lock:
            if self.busy():
                return 'An import is running.'
            if self.state.get('phase') != 'ready' or not self.plan:
                return 'Look at the drive first.'
            if not self.state.get('enough_room'):
                return 'There is not enough room in that folder.'
            volume = next((v for v in self.volumes() if v['id'] == self.state['volume']['id']), None)
            dest = self.destination(user)
            if not volume or not dest or dest['name'] != self.state.get('folder'):
                self.state, self.plan = {'phase': 'idle'}, []
                return 'The drive or the folder changed. Look again.'
            self.state.update(phase='copying', done=0, done_bytes=0, failed=[])
            self._start_thread(self._copy, volume, dest, list(self.plan))
        return ''

    def _copy(self, volume: dict[str, Any], dest: dict[str, str], plan: list[tuple[str, int, int]]) -> None:
        job = jobs.start('usb-import', f"Importing photos from the {volume['kind']}", link='index.html',
                         key='usb-import')
        target, done, done_bytes, failed, message = '', 0, 0, [], ''
        folders: dict[str, set[str]] = {}
        try:
            target = self._mount(volume)
            for path, size, modified in plan:
                self._check(volume)
                if self.free_bytes(dest['root']) < size + KEEP_FREE:
                    raise Stopped(f'"{dest["name"]}" is full.')
                try:
                    self._copy_one(volume, os.path.join(target, path), path, size, modified, dest, folders)
                    done += 1
                    done_bytes += size
                except OSError:
                    self._check(volume)
                    failed.append(clean_name(os.path.basename(path)))
                self._set(done=done, done_bytes=done_bytes, failed=failed[:20])
                job.update(progress=int(100 * (done + len(failed)) / len(plan)), step=f'{done} of {len(plan)}')
        except Stopped as e:
            message = str(e)
        except Exception as e:  # noqa: BLE001 - the thread must report, not die
            print(f'Card import failed: {e}')
            message = self._what_happened(volume)
        unmounted = self._unmount(target) if target else True
        with self.lock:
            self.plan = []
            self.state.update(phase='stopped' if message else 'done', message=message, done=done,
                              done_bytes=done_bytes, failed=failed[:20], failed_count=len(failed),
                              unplug=unmounted or not self.device_exists(volume['id']))
        problem = message or (f'{len(failed)} files could not be imported.' if failed else '')
        job.finish(error=problem or None)

    def _folder(self, dest: dict[str, str], rel: str, folders: dict[str, set[str]]) -> tuple[str, set[str]]:
        """The folder dest/rel on the NAS, made if needed, and the names in it (lower case)."""
        path = os.path.join(dest['root'], rel)
        if path not in folders:
            parent = dest['root']
            for part in rel.split('/'):
                files_manager.run_helper(['files-mkdir', parent, part], timeout=60)   # there already is fine
                parent = os.path.join(parent, part)
            entries, error = files_manager.list_entries(path)
            if entries is None:
                raise Stopped(f'The folder "{dest["name"]}" cannot be written: {error}')
            folders[path] = {str(e.get('name')).lower() for e in entries}
        return path, folders[path]

    def _copy_one(self, volume: dict[str, Any], source: str, rel: str, size: int, modified: int,
                  dest: dict[str, str], folders: dict[str, set[str]]) -> None:
        taken = ''
        if rel.lower().endswith(photo_dates.EXIF_TYPES):
            head = CardReader(source)
            try:
                taken = photo_dates.taken_at(head.read(photo_dates.HEAD_BYTES))
            finally:
                head.close()
        when = taken or datetime.fromtimestamp(modified).strftime('%Y-%m')
        month = when[:7]
        where = '/'.join(p for p in (dest['folder'], month[:4], month) if p)
        folder, names = self._folder(dest, where, folders)
        name = clean_name(os.path.basename(rel))
        stem, ext = os.path.splitext(name)
        number = 2
        while name.lower() in names:
            name = f'{stem} ({number}){ext}'
            number += 1
        files_manager.run_helper(['files-part-abort', folder, name], timeout=60)   # half a file from last time
        reader = CardReader(source)
        try:
            result, error = files_manager.pipe_helper(['files-part-write', folder, name, '0'], reader)
            complete = not reader.failed and result is not None and result.get('size') == size == reader.count
            if complete:
                finished, error = files_manager.run_helper(
                    ['files-part-finish-dated', folder, name, str(size), str(max(modified, 0))], timeout=60)
                complete = finished is not None
        finally:
            reader.close()
        if not complete:
            files_manager.run_helper(['files-part-abort', folder, name], timeout=60)
            self._check(volume)
            if re.search(r'no space|quota', error or '', re.I):
                raise Stopped(f'"{dest["name"]}" is full.')
            raise OSError(error or 'not copied')
        names.add(name.lower())


def _lsblk() -> list[dict[str, Any]]:
    """The drives, asked without root (this runs every few seconds)."""
    try:
        res = subprocess.run(LSBLK, capture_output=True, text=True, timeout=20, env={'LC_ALL': 'C'})
        return json.loads(res.stdout or '{}').get('blockdevices') or []
    except (OSError, ValueError, subprocess.SubprocessError):
        return []


def _free_bytes(path: str) -> int:
    """Free room on the filesystem of a shared folder (asked at the pool's mount point)."""
    parts = os.path.normpath(path).split('/')
    for candidate in (path, '/'.join(parts[:4])):
        try:
            info = os.statvfs(candidate)
            return info.f_bavail * info.f_frsize
        except OSError:
            continue
    return 0
