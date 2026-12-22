#!/usr/bin/env python3
"""
AlvaOS privileged command policy.

The backend runs as the unprivileged ``alvaos`` user. The only thing it may run
as root is the ``alvaos-priv`` helper, and the helper only executes a command
after this module has approved every single argument of it.

Design rules:
- Deny by default. A binary that is not listed here cannot be run at all.
- No shells. ``bash -c``/``sh -c`` and anything else that interprets a string
  as a program are never allowed.
- Files the backend can write (compose files, WireGuard configs, packages) are
  copied into a root-owned staging directory and checked there, so they cannot
  be swapped between the check and the execution.
- Config files that a root daemon later interprets (smb.conf, sshd drop-in,
  wg-quick config, compose files) are content-checked for directives that
  would execute commands as root.

This module is pure logic (no side effects besides read-only inspection of the
system) so it can be unit tested on any machine.
"""

from __future__ import annotations

import json
import os
import pwd
import grp
import re
import subprocess
from dataclasses import dataclass, field
from typing import Callable, Iterable, NoReturn, Sequence


class PolicyError(Exception):
    """Raised when a command is not allowed."""


# ── Constants ────────────────────────────────────────────────────────────────

# Directories the backend may modify through the helper. Everything else on the
# system is read-only from the backend's point of view. /run/alvaos-vault holds
# the unlocked Buddy Backup vaults (see vault_ops.py); it is root-owned, so the
# backend cannot plant symlinks in it.
WRITE_ROOTS = ('/mnt/alvaos', '/srv', '/var/lib/alvaos', '/run/alvaos-vault')

# Mount targets: pools are mounted directly below /mnt/alvaos (a root-owned
# directory, so the backend cannot plant symlinks there), offline-update scans
# below a helper-owned directory in /run.
POOL_MOUNT_BASE = '/mnt/alvaos'
SCAN_MOUNT_BASE = '/run/alvaos-scan'
# SD cards and USB drives being imported from (usb_import.py). The helper
# chooses the mount options: read only, nothing on the card can run, and no
# journal replay, so not one byte on the card changes.
IMPORT_MOUNT_BASE = '/mnt/alvaos-import'
IMPORT_FILESYSTEMS = {'vfat': '', 'exfat': '', 'ntfs3': '', 'ext4': ',noload', 'hfsplus': ''}

# Root-owned staging directory for files that are checked before use.
STAGING_DIR = '/run/alvaos-priv'

# The old Buddy Backup tunnel (before AlvaOS 0.3), which an update takes down once.
WG_CONFIG_PATH = '/var/lib/alvaos/wireguard/buddy0.conf'

UPDATE_CACHE_DIR = '/var/lib/alvaos/updates'
COMPOSE_DIR = '/var/lib/alvaos/compose'

# Files the helper may read or replace, with the checker for their new content.
# The one apt source that is not Debian: NVIDIA's container toolkit (apps use
# NVIDIA cards through it). Exactly this line, signed with the key AlvaOS
# ships in /opt/alvaos/keys (fingerprint C95B 321B 61E8 8C18 09C4 F759 DDCA
# E044 F796 ECB0); nothing else can be written to the file.
NVIDIA_SOURCE_FILE = '/etc/apt/sources.list.d/alvaos-nvidia-container-toolkit.list'
NVIDIA_SOURCE_LINE = ('deb [signed-by=/opt/alvaos/keys/nvidia-container-toolkit.asc] '
                      'https://nvidia.github.io/libnvidia-container/stable/deb/amd64 /')

CONFIG_FILES = {
    '/etc/exports',
    '/etc/samba/smb.conf',
    '/etc/hosts',
    '/etc/ssh/sshd_config.d/00-alvaos-security.conf',
    '/etc/ssh/alvaos-authorized-keys-root',
    '/etc/apt/sources.list',
    # NVIDIA's container toolkit is not in Debian (backend/gpu_manager.py)
    NVIDIA_SOURCE_FILE,
    # A UPS on USB (backend/ups_nut.py)
    '/etc/nut/nut.conf',
    '/etc/nut/ups.conf',
    '/etc/nut/upsd.users',
    '/etc/nut/upsmon.conf',
}
# The admin key file of the first SSH settings (2026-10-05) applied to every
# account; it is only read now, to carry its keys over.
READABLE_FILES = CONFIG_FILES | {'/var/log/syslog', '/etc/ssh/alvaos-admin-authorized-keys'}

# Environment variables a caller may forward to the privileged command.
ALLOWED_ENV = {
    'DEBIAN_FRONTEND': {'noninteractive'},
    'COMPOSE_INTERACTIVE_NO_CLI': {'1'},
}

SYSTEM_BIN_DIRS = ('/usr/bin', '/usr/sbin', '/bin', '/sbin', '/usr/local/bin', '/usr/local/sbin')

USERNAME_RE = re.compile(r'^[a-z_][a-z0-9_-]{0,31}$')
GROUPNAME_RE = re.compile(r'^[a-zA-Z_][a-zA-Z0-9_.-]{0,31}$')
HOSTNAME_RE = re.compile(r'^(?=.{1,63}$)[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$')
TIMEZONE_RE = re.compile(r'^[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+){0,2}$')
DEVICE_RE = re.compile(r'^/dev/[a-zA-Z0-9][a-zA-Z0-9._-]*$')
UUID_RE = re.compile(r'^[0-9a-fA-F-]{8,64}$')
POOL_NAME_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
DOCKER_REF_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$')
PROJECT_RE = re.compile(r'^[a-z0-9][a-z0-9._-]{0,80}$')
UNIT_RE = re.compile(r'^[A-Za-z0-9@._-]{1,128}$')
DEB_PACKAGE_RE = re.compile(r'^[a-z0-9][a-z0-9.+-]{0,127}(?:=[A-Za-z0-9.+:~-]{1,64})?$')
RAID_RE = re.compile(r'^(single|dup|raid0|raid1|raid1c3|raid1c4|raid5|raid6|raid10)$')

# Groups that grant root-equivalent access. Never let the backend put users in
# them, delete them, or hand files to them.
PRIVILEGED_GROUPS = {
    'root', 'sudo', 'wheel', 'adm', 'admin', 'disk', 'shadow', 'docker', 'lxd',
    'kvm', 'libvirt', 'systemd-journal', 'staff', 'alvaos',
}
PROTECTED_USERS = {'root', 'alvaos', 'nobody'}


# ── Result object ────────────────────────────────────────────────────────────

@dataclass
class Plan:
    """What the helper should execute after a successful policy check."""
    argv: list[str]
    # When set, stdin is read by the helper, checked, and fed to the command.
    stdin_check: Callable[[bytes], None] | None = None
    # Files to copy into the staging directory before execution: argv index -> kind
    stage: dict[int, str] = field(default_factory=dict)
    # Directories the helper must create (root-owned) before execution.
    make_dirs: list[str] = field(default_factory=list)
    # Long transfers that should give way to people using the NAS: the helper
    # runs them with nice 10 and the idle I/O class.
    background: bool = False
    # Path commands that must not be raced (priv_paths.py): builtin runs them in
    # the helper on descriptors; pin hands the command /proc/self/fd paths.
    builtin: bool = False
    pin: bool = False


# ── System inspection (overridable for tests) ────────────────────────────────

class System:
    """Read-only view of the system that the policy needs. Tests replace it."""

    def system_disks(self) -> set:
        """Names (e.g. 'sda', 'nvme0n1') of disks that hold the running OS."""
        disks = set()
        try:
            out = subprocess.run(
                ['/usr/bin/lsblk', '-J', '-p', '-o', 'NAME,PKNAME,TYPE,MOUNTPOINT'],
                capture_output=True, text=True, timeout=10, env={'LC_ALL': 'C'},
            ).stdout
            data = json.loads(out or '{}')
        except (OSError, subprocess.SubprocessError, ValueError):
            # If we cannot tell which disk is the system disk, refuse to touch any.
            raise PolicyError('Cannot determine system disks; refusing destructive disk operation') from None

        critical = {'/', '/boot', '/boot/efi', '/usr', '/var', '[SWAP]'}

        def walk(node, top):
            name = os.path.basename(node.get('name') or '')
            top = top or name
            if (node.get('mountpoint') or '') in critical:
                disks.add(top)
            for child in node.get('children') or []:
                walk(child, top)

        for dev in data.get('blockdevices') or []:
            walk(dev, None)
        return disks

    # Where busy_devices() looks; tests point these at a fake tree.
    proc_root = '/proc'
    sys_block = '/sys/class/block'
    sys_btrfs = '/sys/fs/btrfs'

    def busy_devices(self) -> dict[str, str]:
        """Block devices that are in use right now, by name, with the reason.

        A device counts as busy when it is mounted, used as swap, a member of a
        mounted Btrfs filesystem (only one member shows up in /proc/mounts), or
        held by another device (LUKS, LVM, md). A disk is busy when any of its
        partitions is.
        """
        busy: dict[str, str] = {}
        try:
            with open(os.path.join(self.proc_root, 'mounts')) as f:
                mounts = f.read().splitlines()
        except OSError:
            raise PolicyError('Cannot read the mount table; refusing destructive disk operation') from None
        for line in mounts:
            parts = line.split()
            if len(parts) >= 2 and parts[0].startswith('/dev/'):
                target = parts[1].replace('\\040', ' ')
                busy.setdefault(os.path.basename(self.realpath(parts[0])), f'mounted at {target}')
        try:
            with open(os.path.join(self.proc_root, 'swaps')) as f:
                for line in f.read().splitlines()[1:]:
                    parts = line.split()
                    if parts and parts[0].startswith('/dev/'):
                        busy.setdefault(os.path.basename(self.realpath(parts[0])), 'used as swap')
        except OSError:
            pass
        for fsid in _listdir(self.sys_btrfs):
            for member in _listdir(os.path.join(self.sys_btrfs, fsid, 'devices')):
                busy.setdefault(member, 'part of a mounted Btrfs pool')
        names = _listdir(self.sys_block)
        for name in names:
            holders = _listdir(os.path.join(self.sys_block, name, 'holders'))
            if holders:
                busy.setdefault(name, f'in use by {holders[0]}')
        for name in list(busy):
            entry = os.path.join(self.sys_block, name)
            if os.path.exists(os.path.join(entry, 'partition')):
                parent = os.path.basename(os.path.dirname(os.path.realpath(entry)))
                busy.setdefault(parent, f'{name} is {busy[name]}')
        return busy

    def removable(self, name: str) -> bool:
        """Is this block device (sdb1, mmcblk1p1) on USB or an SD card?"""
        entry = os.path.join(self.sys_block, name)
        if not os.path.exists(entry):
            return False
        real = os.path.realpath(entry)
        if any(part.startswith('usb') for part in real.split('/')):
            return True
        if name.startswith('mmcblk'):   # an SD card says "SD"; built-in eMMC says "MMC"
            disk = re.sub(r'p[0-9]+$', '', name)
            return _sysfs_text(os.path.join(self.sys_block, disk, 'device', 'type')) == 'SD'
        return False

    def is_mounted(self, path: str) -> bool:
        return os.path.ismount(path)

    def uid_of(self, user: str) -> int | None:
        try:
            return pwd.getpwnam(user).pw_uid
        except KeyError:
            return None

    def gid_of(self, group: str) -> int | None:
        try:
            return grp.getgrnam(group).gr_gid
        except KeyError:
            return None

    def realpath(self, path: str) -> str:
        return os.path.realpath(path)

    def timezone_exists(self, tz: str) -> bool:
        return os.path.isfile(os.path.join('/usr/share/zoneinfo', tz))

    def read_file(self, path: str) -> bytes:
        try:
            with open(path, 'rb') as f:
                return f.read()
        except FileNotFoundError:
            return b''


def _sysfs_text(path: str) -> str:
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return ''


def _listdir(path: str) -> list[str]:
    try:
        return sorted(os.listdir(path))
    except OSError:
        return []


# ── Small validators ─────────────────────────────────────────────────────────

def _fail(msg: str) -> NoReturn:
    raise PolicyError(msg)


def _clean_abs_path(path: str) -> str:
    if not isinstance(path, str) or not path.startswith('/') or '\x00' in path:
        _fail(f'Invalid path: {path!r}')
    if any(part == '..' for part in path.split('/')):
        _fail(f'Path traversal is not allowed: {path}')
    return os.path.normpath(path)


def _within(path: str, root: str) -> bool:
    return path == root or path.startswith(root.rstrip('/') + '/')


def _strictly_within(path: str, root: str) -> bool:
    return path != root and path.startswith(root.rstrip('/') + '/')


def is_temp_root_snapshot(path: str) -> bool:
    """Temporary snapshots of the root subvolume live at /.alvaos-*."""
    return os.path.dirname(path) == '/' and os.path.basename(path).startswith('.alvaos-')


def writable_path(system: System, path: str, allow_root_level_temp: bool = False) -> str:
    """Return the resolved path if the backend may modify it, else raise."""
    clean = _clean_abs_path(path)
    resolved = system.realpath(clean)
    if allow_root_level_temp and is_temp_root_snapshot(clean) and resolved == clean:
        return resolved
    for root in WRITE_ROOTS:
        if _strictly_within(resolved, root):
            return resolved
    _fail(f'Path is outside the AlvaOS data directories: {path}')


def readable_path(path: str) -> str:
    """Read-only operations may look at any clean absolute path."""
    return _clean_abs_path(path)


def _device(system: System, dev: str, destructive: bool, idle: bool = False) -> str:
    """Validate a device path. destructive: never the system disk. idle: also not
    in use right now (mounted, swap, pool member, held), for commands that erase."""
    if not DEVICE_RE.match(dev or ''):
        _fail(f'Invalid device: {dev!r}')
    resolved = system.realpath(dev)
    if not DEVICE_RE.match(resolved):
        _fail(f'Invalid device: {dev!r}')
    if destructive:
        name = os.path.basename(resolved)
        for disk in system.system_disks():
            # Match the disk itself and any of its partitions (sda1, nvme0n1p2).
            if name == disk or (name.startswith(disk) and name[len(disk):].lstrip('p').isdigit()):
                _fail(f'Refusing to modify the system disk: {dev}')
    if idle:
        reason = system.busy_devices().get(os.path.basename(resolved))
        if reason:
            _fail(f'Refusing to erase {dev}: it is {reason}')
    return resolved


def _user(system: System, user: str, must_exist: bool = False, deletable: bool = False) -> str:
    if not USERNAME_RE.match(user or ''):
        _fail(f'Invalid username: {user!r}')
    if deletable:
        if user in PROTECTED_USERS:
            _fail(f'User {user} is protected')
        uid = system.uid_of(user)
        if uid is None or uid < 1000 or uid >= 60000:
            _fail(f'Only regular users can be modified: {user}')
    if must_exist and system.uid_of(user) is None:
        _fail(f'Unknown user: {user}')
    return user


def _share_group(system: System, group: str, must_exist: bool = True) -> str:
    if not GROUPNAME_RE.match(group or ''):
        _fail(f'Invalid group name: {group!r}')
    if group in PRIVILEGED_GROUPS:
        _fail(f'Group {group} is protected')
    gid = system.gid_of(group)
    if gid is None:
        if must_exist:
            _fail(f'Unknown group: {group}')
        return group
    if gid < 1000 or gid >= 60000:
        _fail(f'Only regular groups can be modified: {group}')
    return group


def _int_arg(value: str, lo: int = 0, hi: int = 10**9) -> str:
    if not re.fullmatch(r'\d{1,16}', value or '') or not lo <= int(value) <= hi:
        _fail(f'Invalid number: {value!r}')
    return value


def _expect(args: Sequence[str], *patterns) -> None:
    """Match args exactly against literal strings or callables."""
    if len(args) != len(patterns):
        _fail('Unexpected arguments: ' + ' '.join(args))
    for arg, pat in zip(args, patterns, strict=True):
        if isinstance(pat, str):
            if arg != pat:
                _fail(f'Unexpected argument: {arg}')
        elif isinstance(pat, (set, frozenset, tuple, list)):
            if arg not in pat:
                _fail(f'Unexpected argument: {arg}')
        else:
            pat(arg)


# ── Content checks for config files ──────────────────────────────────────────

# The smb.conf settings AlvaOS writes itself. Anything else that is new is
# refused: many Samba parameters run programs or load code as root, and Samba
# ignores blanks inside a name ("root pre exec"), so names are compared without.
_SMB_KEYS = {
    'path', 'comment', 'browseable', 'browsable', 'readonly', 'writeable', 'writable', 'guestok', 'createmask',
    'directorymask', 'validusers', 'writelist', 'readlist', 'hidefiles', 'workgroup', 'serverstring', 'security',
    'maptoguest', 'guestaccount', 'forceuser', 'forcegroup', 'vfsobjects', 'recycle:repository', 'recycle:keeptree',
    'recycle:versions', 'recycle:touch_mtime', 'recycle:directory_mode', 'recycle:exclude', 'recycle:exclude_dir',
}
_SMB_VFS_ALLOWED = {'recycle', 'catia', 'fruit', 'streams_xattr', 'btrfs'}
_SMB_ROOT_KEYS = {'forceuser', 'forcegroup', 'validusers', 'writelist', 'guestaccount'}


def _new_lines(content: bytes, current: bytes) -> list[str]:
    """Lines of the new content that are not already in the root-owned file.

    Existing lines were written by root (the distribution or an admin on the
    console), so only what the backend adds or changes needs checking.
    """
    existing = {line.strip() for line in current.decode('utf-8', 'replace').splitlines()}
    return [line for line in content.decode('utf-8', 'strict').splitlines() if line.strip() not in existing]


def _data_dir_path(value: str, what: str, realpath: Callable[[str], str]) -> None:
    """A share path: inside the data directories, also where a symlink on the
    way points now. (Samba and the NFS server open the path later, as the
    person connecting or with root squashed; this keeps a planted link from
    making /etc a share in the first place.)"""
    clean = _clean_abs_path(value)
    for path in (clean, realpath(clean)):
        if not any(_strictly_within(path, root) for root in WRITE_ROOTS):
            _fail(f'{what} outside the AlvaOS data directories: {value}')


def check_smb_conf(content: bytes, current: bytes = b'', realpath: Callable[[str], str] = os.path.realpath) -> None:
    for raw in _new_lines(content, current):
        line = raw.strip()
        if not line or line.startswith(('#', ';')):
            continue
        if line.endswith('\\'):
            _fail(f'smb.conf lines cannot continue on the next line: {line!r}')
        if line.startswith('['):
            if not re.match(r'^\[[A-Za-z0-9 ._$-]{1,80}\]$', line):
                _fail(f'Invalid smb.conf section: {line!r}')
            continue
        if '=' not in line:
            _fail(f'smb.conf line is not a key = value pair: {line!r}')
        key, value = (part.strip() for part in line.split('=', 1))
        name = ''.join(key.lower().split())
        if name not in _SMB_KEYS:
            _fail(f'smb.conf parameter "{key}" is not allowed')
        if name == 'vfsobjects' and not set(value.split()) <= _SMB_VFS_ALLOWED:
            # Modules Samba loads: only the ones AlvaOS uses (the trash), never a path.
            _fail(f'smb.conf vfs objects not allowed: {value}')
        if name in _SMB_ROOT_KEYS and re.search(r'(^|[\s,@+&])root\b', value.lower()):
            _fail(f'smb.conf parameter "{key}" cannot grant root')
        if name == 'path':
            _data_dir_path(value, 'Samba share path', realpath)


_SSHD_ALLOWED = {
    'permitrootlogin', 'passwordauthentication', 'permitemptypasswords',
    'pubkeyauthentication', 'kbdinteractiveauthentication',
    'challengeresponseauthentication', 'maxauthtries', 'x11forwarding', 'port', 'authorizedkeysfile',
}


SSH_AUTHORIZED_KEYS = '.ssh/authorized_keys .ssh/authorized_keys2 /etc/ssh/alvaos-authorized-keys-%u'


def check_sshd_dropin(content: bytes, current: bytes = b'') -> None:
    for raw in content.decode('utf-8', 'strict').splitlines():
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        key = line.split()[0].lower()
        if key not in _SSHD_ALLOWED:
            _fail(f'sshd option "{key}" is not allowed')
        parts = line.split(None, 1)
        if len(parts) != 2:
            _fail(f'sshd option "{key}" needs a value')
        value = parts[1].strip()
        if key in {'permitrootlogin', 'passwordauthentication', 'permitemptypasswords', 'pubkeyauthentication',
                   'kbdinteractiveauthentication', 'challengeresponseauthentication', 'x11forwarding'} \
                and value.lower() not in {'yes', 'no', 'prohibit-password'}:
            _fail(f'sshd value not allowed for {key}')
        if key == 'port' and (not value.isdigit() or not 1 <= int(value) <= 65535):
            _fail('SSH port must be between 1 and 65535')
        # Everyone's own ~/.ssh/authorized_keys, plus the admin keys for root
        # only (the file exists for root alone; see CONFIG_FILES).
        if key == 'authorizedkeysfile' and value != SSH_AUTHORIZED_KEYS:
            _fail('AuthorizedKeysFile path not allowed')


def check_admin_ssh_keys(content: bytes, current: bytes = b'') -> None:
    for raw in content.decode('utf-8', 'strict').splitlines():
        line = raw.strip()
        if not line:
            continue
        if not re.fullmatch(r'ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [A-Za-z0-9_.@+-]{1,64})?', line):
            _fail('Only valid ssh-ed25519 public keys are allowed')


def check_exports(content: bytes, current: bytes = b'', realpath: Callable[[str], str] = os.path.realpath) -> None:
    for raw in _new_lines(content, current):
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        if '\\' in line:
            # exportfs joins continued lines and reads \ooo escapes.
            _fail(f'NFS export lines cannot hold a backslash: {line!r}')
        quoted = re.match(r'^"([^"]*)"(\s|$)', line)
        path = quoted.group(1) if quoted else line.split()[0]
        _data_dir_path(path, 'NFS export', realpath)
        if re.search(r'no_root_squash|insecure_locks|anonuid|anongid', line):
            # Remote root (or everybody) would act as root on the NAS's files.
            _fail(f'NFS export option not allowed: {line!r}')


def check_hosts(content: bytes, current: bytes = b'') -> None:
    for raw in _new_lines(content, current):
        line = raw.split('#', 1)[0].strip()
        if not line:
            continue
        parts = line.split()
        if len(parts) < 2 or not re.match(r'^[0-9a-fA-F:.]+$', parts[0]):
            _fail(f'Invalid /etc/hosts line: {raw!r}')
        for name in parts[1:]:
            if not re.match(r'^[A-Za-z0-9.-]{1,253}$', name):
                _fail(f'Invalid hostname in /etc/hosts: {name!r}')


_APT_SOURCE_RE = re.compile(
    r'^deb(-src)? (\[[^\]]*\] )?https?://(deb|security)\.debian\.org/debian(-security)? '
    r'[a-z][a-z0-9-]* [a-z0-9 -]+$'
)


def check_nvidia_source(content: bytes, current: bytes = b'') -> None:
    lines = [ln.strip() for ln in content.decode('utf-8', 'strict').splitlines()
             if ln.strip() and not ln.strip().startswith('#')]
    if lines != [NVIDIA_SOURCE_LINE]:
        _fail('Only NVIDIA\'s container toolkit source, signed with the shipped key, may go here')


def check_apt_sources(content: bytes, current: bytes = b'') -> None:
    for raw in content.decode('utf-8', 'strict').splitlines():
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        if '[' in line:
            # trusted=yes and signed-by= would let another key vouch for packages.
            _fail('apt source options are not allowed')
        if not _APT_SOURCE_RE.match(line):
            _fail(f'Only official Debian apt sources are allowed: {line!r}')


# NUT (backend/ups_nut.py). upsmon runs SHUTDOWNCMD and NOTIFYCMD as root and
# upsd.users can grant commands on the UPS, so every line must be one AlvaOS
# writes itself: the shutdown command is fixed, there is no NOTIFYCMD.
_NUT_NAME = r'[a-z0-9][a-z0-9_-]{0,30}'
_NUT_PASSWORD = r'[A-Za-z0-9]{16,64}'


def _nut_lines(content: bytes):
    for raw in content.decode('utf-8', 'strict').splitlines():
        line = raw.strip()
        if line and not line.startswith('#'):
            yield line


def check_nut_conf(content: bytes, current: bytes = b'') -> None:
    for line in _nut_lines(content):
        if line not in ('MODE=standalone', 'MODE=none'):
            _fail(f'nut.conf line not allowed: {line!r}')


def check_nut_ups_conf(content: bytes, current: bytes = b'') -> None:
    sections = 0
    for line in _nut_lines(content):
        if re.fullmatch(r'\[' + _NUT_NAME + r'\]', line):
            sections += 1
            continue
        key, sep, value = (part.strip() for part in line.partition('='))
        ok = sep and (
            (key == 'maxretry' and re.fullmatch(r'\d{1,2}', value))
            or (sections and key == 'driver' and value in ('usbhid-ups', 'nutdrv_qx', 'blazer_usb'))
            or (sections and key == 'port' and value == 'auto')
            or (sections and key in ('vendorid', 'productid') and re.fullmatch(r'[0-9a-f]{4}', value))
            or (sections and key == 'desc' and re.fullmatch(r'"[A-Za-z0-9 ._()-]{0,60}"', value))
            or (sections and key == 'pollinterval' and re.fullmatch(r'\d{1,3}', value)))
        if not ok:
            _fail(f'ups.conf line not allowed: {line!r}')
    if sections > 1:
        _fail('ups.conf: only one UPS')


def check_nut_users(content: bytes, current: bytes = b'') -> None:
    for line in _nut_lines(content):
        if not (re.fullmatch(r'\[' + _NUT_NAME + r'\]', line)
                or re.fullmatch(r'password\s*=\s*' + _NUT_PASSWORD, line)
                or line == 'upsmon primary'):
            _fail(f'upsd.users line not allowed: {line!r}')


def check_nut_upsmon(content: bytes, current: bytes = b'') -> None:
    for line in _nut_lines(content):
        if not (re.fullmatch(r'MONITOR ' + _NUT_NAME + r'@localhost 1 ' + _NUT_NAME + ' ' + _NUT_PASSWORD
                             + ' primary', line)
                or re.fullmatch(r'(MINSUPPLIES 1|FINALDELAY \d{1,2}|POWERDOWNFLAG /etc/killpower)', line)
                or line == 'SHUTDOWNCMD "/sbin/shutdown -h +0"'):
            _fail(f'upsmon.conf line not allowed: {line!r}')


CONFIG_CHECKS = {
    '/etc/exports': check_exports,
    '/etc/samba/smb.conf': check_smb_conf,
    '/etc/hosts': check_hosts,
    '/etc/ssh/sshd_config.d/00-alvaos-security.conf': check_sshd_dropin,
    '/etc/ssh/alvaos-authorized-keys-root': check_admin_ssh_keys,
    '/etc/apt/sources.list': check_apt_sources,
    NVIDIA_SOURCE_FILE: check_nvidia_source,
    '/etc/nut/nut.conf': check_nut_conf,
    '/etc/nut/ups.conf': check_nut_ups_conf,
    '/etc/nut/upsd.users': check_nut_users,
    '/etc/nut/upsmon.conf': check_nut_upsmon,
}


def check_chpasswd_input(content: bytes) -> None:
    lines = [line for line in content.decode('utf-8', 'strict').splitlines() if line]
    if not lines:
        _fail('chpasswd input is empty')
    for line in lines:
        user, sep, password = line.partition(':')
        if not sep or not USERNAME_RE.match(user) or not password:
            _fail('chpasswd input must be user:password lines')
        if user == 'alvaos':
            _fail('The service account password cannot be changed')


def check_wg_config(content: bytes) -> None:
    """wg-quick runs Pre/PostUp/Down as root shell commands; forbid them."""
    for raw in content.decode('utf-8', 'strict').splitlines():
        line = raw.split('#', 1)[0].strip()
        if not line or line.startswith('['):
            continue
        key = line.split('=', 1)[0].strip().lower()
        if key not in {
            'privatekey', 'listenport', 'address', 'publickey', 'endpoint',
            'allowedips', 'persistentkeepalive', 'presharedkey', 'mtu', 'table',
            'fwmark',
        }:
            _fail(f'WireGuard config key "{key}" is not allowed')


# Where compose may take folders of the NAS from: where data lives. A list of
# forbidden places is not enough (/var holds AlvaOS's state, /opt and others hold
# programs root runs, /tmp can be swapped for a link after the check). Nothing
# below these is run by the system, and pools are mounted nosuid.
_COMPOSE_BIND_ROOTS = ('/mnt', '/media', '/srv')
_ALLOWED_CAPS = {'NET_ADMIN', 'NET_RAW', 'NET_BIND_SERVICE', 'CHOWN', 'SETUID', 'SETGID',
                 'DAC_OVERRIDE', 'FOWNER', 'SYS_NICE', 'SYS_TIME', 'KILL', 'MKNOD', 'AUDIT_WRITE'}
# /dev/kfd: AMD's compute interface, for AI models on AMD cards (Ollama).
_ALLOWED_DEVICE_PREFIXES = ('/dev/dri', '/dev/kfd', '/dev/net/tun', '/dev/nvidia', '/dev/video', '/dev/snd')


def _check_host_path(src: str, realpath: Callable[[str], str] = os.path.realpath,
                     mounted: Callable[[str], bool] | None = None) -> None:
    if any(part == '..' for part in src.split('/')) or src.startswith('~'):
        _fail(f'Compose bind mount with path traversal: {src}')
    if src.startswith('.'):
        # Relative to the project directory, which the backend can write to.
        _fail(f'Compose bind mounts need an absolute path: {src}')
    if not src.startswith('/'):
        return  # a named volume
    clean = os.path.normpath(src)
    # Docker follows symlinks in the source, so the place it really points to
    # counts too (as far as it can be known now).
    for path in (clean, realpath(clean)):
        if not any(path == root or _strictly_within(path, root) for root in _COMPOSE_BIND_ROOTS):
            _fail(f'An app may only use folders on your storage pools, or below /mnt, /media or /srv. '
                  f'This one is refused: {src}')
        if mounted and _strictly_within(path, POOL_MOUNT_BASE):
            pool = os.path.join(POOL_MOUNT_BASE, path[len(POOL_MOUNT_BASE) + 1:].split('/')[0])
            if not mounted(pool):
                _fail(f'The storage pool of this folder is not mounted: {src}')


# ${VAR} or $VAR: compose fills these in from the environment and from the .env
# file in the project directory, after this check. "$$" is a literal "$".
_COMPOSE_VARIABLE_RE = re.compile(r'(?<!\$)(?:\$\$)*\$(?!\$)')


_COMPOSE_DENIED_KEYS = {'include', 'secrets', 'configs', 'extends', 'env_file', 'build', 'device_cgroup_rules',
                        # newer compose: privileged hooks, plugin programs, host files, the docker socket
                        'post_start', 'pre_stop', 'provider', 'label_file', 'use_api_socket'}


def check_compose(content: bytes, realpath: Callable[[str], str] = os.path.realpath,
                  mounted: Callable[[str], bool] | None = None, binds: bool = True) -> None:
    """binds=False: for stopping and removing, which mount nothing. An app set up
    before folders were limited to the pools must still be removable."""
    import yaml  # python3-yaml is a hard dependency of AlvaOS

    try:
        text = content.decode('utf-8', 'strict')
        doc = yaml.safe_load(text)
    except (UnicodeDecodeError, yaml.YAMLError) as e:
        _fail(f'Compose file is not valid YAML: {e}')
    if _COMPOSE_VARIABLE_RE.search(text):
        # A variable could turn a checked value into another one ("${X}:/host"
        # with X=/etc, network_mode "${N}" with N=host). AlvaOS fills in its
        # own placeholders before writing the file, so none are left.
        _fail('Compose variables like ${NAME} are not allowed: write the value itself')
    if not isinstance(doc, dict) or not isinstance(doc.get('services'), dict):
        _fail('Compose file has no services')
    # Each of these reads files or other compose files from the host (as root),
    # or builds from a host directory, so none of them is allowed.
    for key in _COMPOSE_DENIED_KEYS:
        if key in doc:
            _fail(f'Compose key "{key}" is not allowed')

    for name, svc in doc['services'].items():
        if not isinstance(svc, dict):
            _fail(f'Invalid service definition: {name}')
        if svc.get('privileged'):
            _fail(f'Service {name}: privileged containers are not allowed')
        for key in _COMPOSE_DENIED_KEYS & set(svc):
            _fail(f'Service {name}: compose key "{key}" is not allowed')
        for key in ('pid', 'ipc', 'userns_mode', 'uts', 'cgroup', 'network_mode'):
            if str(svc.get(key, '')).lower() == 'host':
                _fail(f'Service {name}: {key}: host is not allowed')
        for opt in svc.get('security_opt') or []:
            if 'unconfined' in str(opt).lower() or 'label:disable' in str(opt).lower():
                _fail(f'Service {name}: security_opt {opt} is not allowed')
        for cap in svc.get('cap_add') or []:
            if str(cap).upper().replace('CAP_', '') not in _ALLOWED_CAPS:
                _fail(f'Service {name}: capability {cap} is not allowed')
        for dev in svc.get('devices') or []:
            host = str(dev).split(':', 1)[0]
            if '..' in host.split('/') or not host.startswith(_ALLOWED_DEVICE_PREFIXES):
                _fail(f'Service {name}: device {host} is not allowed')
        for vol in (svc.get('volumes') or []) if binds else []:
            if isinstance(vol, str):
                _check_host_path(vol.split(':', 1)[0], realpath, mounted)
            elif isinstance(vol, dict):
                if vol.get('type', 'volume') == 'bind':
                    _check_host_path(str(vol.get('source') or ''), realpath, mounted)
            else:
                _fail(f'Service {name}: invalid volume entry')

    for vol in (doc.get('volumes') or {}).values():
        opts = (vol or {}).get('driver_opts') or {} if isinstance(vol, dict) else {}
        if binds and 'device' in opts:
            device = str(opts['device'])
            if not device.startswith('/'):
                # Not a named volume here: the kernel resolves it from Docker's folder, "/".
                _fail(f'Compose volume devices need an absolute path: {device}')
            _check_host_path(device, realpath, mounted)


# ── Per-binary rules ─────────────────────────────────────────────────────────

def _rule_chpasswd(sys_: System, args):
    _expect(args)
    return Plan(argv=list(args), stdin_check=check_chpasswd_input)


def _rule_useradd(sys_: System, args):
    # Share accounts: no home directory, no login shell (they must not get SSH).
    _expect(args, '-M', '-s', '/usr/sbin/nologin', lambda u: _user(sys_, u))
    if args[3] in PROTECTED_USERS:
        _fail(f'User {args[3]} is protected')
    return Plan(argv=list(args))


def _rule_userdel(sys_: System, args):
    _expect(args, lambda u: _user(sys_, u, deletable=True))
    return Plan(argv=list(args))


def _rule_usermod(sys_: System, args):
    # Only ever takes the login shell away from a regular (share) account.
    _expect(args, '-s', '/usr/sbin/nologin', lambda u: _user(sys_, u, deletable=True))
    return Plan(argv=list(args))


def _rule_smbpasswd(sys_: System, args):
    if len(args) == 3:
        _expect(args, '-a', '-s', lambda u: _user(sys_, u, must_exist=True))
    else:
        _expect(args, '-x', lambda u: _user(sys_, u))
    if args[-1] in {'root', 'alvaos'}:
        _fail('Samba passwords for system accounts are not managed by AlvaOS')
    return Plan(argv=list(args))


def _rule_groupadd(sys_: System, args):
    _expect(args, '-f', lambda g: _share_group(sys_, g, must_exist=False))
    return Plan(argv=list(args))


def _rule_groupdel(sys_: System, args):
    _expect(args, lambda g: _share_group(sys_, g))
    return Plan(argv=list(args))


def _rule_gpasswd(sys_: System, args):
    _expect(args, {'-a', '-d'}, lambda u: _user(sys_, u), lambda g: _share_group(sys_, g))
    return Plan(argv=list(args))


def _rule_chgrp(sys_: System, args):
    _expect(args, '-R', lambda g: _share_group(sys_, g), lambda p: writable_path(sys_, p))
    return Plan(argv=['-R', args[1], writable_path(sys_, args[2])], builtin=True)


_OCTAL_MODE_RE = re.compile(r'^0?[0-2]?[0-7]{3}$')
_SYMBOLIC_MODE_RE = re.compile(r'^[ugoa]*[+=-][rwxX]*(,[ugoa]*[+=-][rwxX]*)*$')


def _mode(mode: str) -> str:
    # setuid is never allowed; setgid (2xxx) is used for shared folders.
    if _OCTAL_MODE_RE.match(mode) or _SYMBOLIC_MODE_RE.match(mode):
        return mode
    _fail(f'File mode not allowed: {mode}')


def _rule_chmod(sys_: System, args):
    _expect(args, '-R', _mode, lambda p: writable_path(sys_, p))
    return Plan(argv=['-R', args[1], writable_path(sys_, args[2])], builtin=True)


def _owner(sys_: System, spec: str) -> str:
    m = re.match(r'^(\d{1,10}|[a-z_][a-z0-9_-]{0,31})(?::(\d{1,10}|[a-zA-Z_][a-zA-Z0-9_.-]{0,31}))?$', spec or '')
    if not m:
        _fail(f'Invalid owner: {spec!r}')
    user, group = m.group(1), m.group(2)
    uid = int(user) if user.isdigit() else sys_.uid_of(user)
    if uid is None or uid == 0:
        _fail('Files cannot be handed to root or an unknown user')
    if group is not None:
        gid = int(group) if group.isdigit() else sys_.gid_of(group)
        if gid is None or gid == 0:
            _fail('Files cannot be handed to the root group or an unknown group')
        if not group.isdigit() and group in PRIVILEGED_GROUPS - {'alvaos'}:
            _fail(f'Group {group} is protected')
    return spec


def _rule_chown(sys_: System, args):
    _expect(args, '-R', lambda o: _owner(sys_, o), lambda p: writable_path(sys_, p))
    return Plan(argv=['-R', args[1], writable_path(sys_, args[2])], builtin=True)


def _rule_mkdir(sys_: System, args):
    _expect(args, '-p', lambda p: None)
    path = _clean_abs_path(args[1])
    if _pool_mountpoint(path, strict=False):
        return Plan(argv=['-p', path], builtin=True)
    return Plan(argv=['-p', writable_path(sys_, path)], builtin=True)


def _rule_rmdir(sys_: System, args):
    _expect(args, lambda p: None)
    path = _clean_abs_path(args[0])
    if _pool_mountpoint(path, strict=False):
        return Plan(argv=[path], builtin=True)
    return Plan(argv=[writable_path(sys_, path)], builtin=True)


def _rule_mv(sys_: System, args):
    _expect(args, lambda p: None, lambda p: None)
    src = writable_path(sys_, args[0], allow_root_level_temp=True)
    dst = writable_path(sys_, args[1], allow_root_level_temp=True)
    return Plan(argv=[src, dst], pin=True)


_SYSTEMCTL_ALLOWED = {
    ('restart', 'alvaos.service'), ('start', 'alvaos.service'),
    ('stop', 'alvaos.service'), ('status', 'alvaos.service'),
    ('restart', 'ssh'), ('reload', 'ssh'), ('restart', 'smbd'),
    ('restart', 'docker'), ('restart', 'docker.service'), ('status', 'docker.service'),
    ('reload', 'nfs-kernel-server'), ('restart', 'nfs-kernel-server'),
    # AlvaOS Files, turned on and off under Apps.
    ('enable', '--now', 'alvaos-files.service'), ('disable', '--now', 'alvaos-files.service'),
    ('restart', 'alvaos-files.service'), ('is-enabled', 'alvaos-files.service'),
    # A UPS on USB (ups_nut.py)
    ('restart', 'nut-driver-enumerator.service'),
    ('enable', '--now', 'nut-server.service'), ('enable', '--now', 'nut-monitor.service'),
    ('restart', 'nut-server.service'), ('restart', 'nut-monitor.service'),
    ('disable', '--now', 'nut-server.service'), ('disable', '--now', 'nut-monitor.service'),
}


# Virtual machines (backend/vm_ops.py): one template unit, an 8-character id.
VM_UNIT_RE = re.compile(r'^alvaos-vm@[0-9a-f]{8}\.service$')
_VM_ACTIONS = {('start',), ('stop',), ('restart',), ('enable',), ('disable',), ('is-enabled',),
               ('kill', '--signal=SIGKILL')}


def _rule_systemctl(sys_: System, args):
    if len(args) == 2 and args[0] == 'is-active' and UNIT_RE.match(args[1]):
        return Plan(argv=list(args))
    if len(args) >= 2 and VM_UNIT_RE.match(args[-1]) and tuple(args[:-1]) in _VM_ACTIONS:
        return Plan(argv=list(args))
    if tuple(args) not in _SYSTEMCTL_ALLOWED:
        _fail('systemctl action not allowed: ' + ' '.join(args))
    return Plan(argv=list(args))


# apt: only fixed actions, only known -o options. Arbitrary -o would allow
# APT::Update::Pre-Invoke and similar hooks, i.e. root command execution.
_APT_OPTIONS = [
    re.compile(r'^Dpkg::Lock::Timeout=\d{1,5}$'),
    re.compile(r'^Dir::Etc::sourcelist=/var/lib/alvaos/updates/debian-upgrade-[0-9a-f]{8}\.list$'),
    re.compile(r'^Dir::Etc::sourceparts=-$'),
    # Keep changed settings files during an unattended upgrade. Only these two:
    # other Dpkg::Options values could run hooks as root.
    re.compile(r'^Dpkg::Options::=--force-conf(def|old)$'),
]
_APT_FLAGS = {'-y', '-f', '--no-install-recommends', '--allow-releaseinfo-change', '--without-new-pkgs',
              '--with-new-pkgs'}
_APT_ACTIONS = {'update', 'upgrade', 'full-upgrade', 'install', 'autoremove', 'purge'}
# The only packages "purge" may remove: what a refused NVIDIA driver install
# leaves half unpacked (the driver stops itself on cards it no longer supports).
APT_PURGE_ALLOWED = frozenset({
    'nvidia-legacy-check', 'nvidia-support', 'nvidia-installer-cleanup', 'glx-alternative-nvidia',
    'glx-diversions', 'nvidia-driver', 'nvidia-kernel-dkms', 'nvidia-driver-libs', 'nvidia-alternative',
    'nvidia-kernel-support', 'nvidia-modprobe', 'nvidia-persistenced', 'nvidia-settings',
    'nvidia-smi', 'nvidia-vdpau-driver', 'nvidia-egl-icd', 'nvidia-vulkan-icd', 'xserver-xorg-video-nvidia',
})


def _rule_apt(sys_: System, args):
    action = None
    i = 0
    staged = {}
    while i < len(args):
        arg = args[i]
        if arg == '-o':
            if i + 1 >= len(args) or not any(r.match(args[i + 1]) for r in _APT_OPTIONS):
                _fail(f'apt option not allowed: {args[i + 1] if i + 1 < len(args) else ""}')
            if args[i + 1].startswith('Dir::Etc::sourcelist='):
                staged[i + 1] = 'apt-sources-option'
            i += 2
            continue
        if arg in _APT_FLAGS:
            i += 1
            continue
        if action is None and arg in _APT_ACTIONS:
            action = arg
            i += 1
            continue
        if action == 'install' and DEB_PACKAGE_RE.match(arg):
            i += 1
            continue
        if action == 'purge' and arg in APT_PURGE_ALLOWED:
            i += 1
            continue
        _fail(f'apt argument not allowed: {arg}')
    if action is None:
        _fail('apt action missing')
    if action == 'purge' and not any(a in APT_PURGE_ALLOWED for a in args):
        _fail('apt purge needs a package')
    return Plan(argv=list(args), stage=staged)


def _rule_dpkg(sys_: System, args):
    # Only "finish what was interrupted". Never -i: a package runs its own
    # scripts as root, and AlvaOS updates go through apply-update (signed).
    if args != ['--configure', '-a']:
        _fail('dpkg usage not allowed: ' + ' '.join(args))
    return Plan(argv=['--configure', '-a'])


def _rule_upsmon(sys_: System, args):
    # Only "forced shutdown": upsmon shuts the NAS down with its fixed
    # SHUTDOWNCMD and tells the UPS to switch off and on again.
    _expect(args, '-c', 'fsd')
    return Plan(argv=['-c', 'fsd'])


def _rule_sshd(sys_: System, args):
    # Only "check the configuration": sshd -t reads the files and exits.
    # Never -f, -o or -d, which would run a second server or another config.
    _expect(args, '-t')
    return Plan(argv=['-t'])


_SMARTCTL_FLAGS = {'-a', '-x', '-H', '-A', '-i', '-j', '-d', 'sat', 'scsi', 'nvme', 'auto'}


# Options that take a value: only these exact pairs. A self-test runs inside
# the disk's firmware and only reads; "-n standby" skips a sleeping disk
# instead of spinning it up.
_SMARTCTL_PAIRS = {'-t': {'short', 'long'}, '-l': {'selftest'}, '-n': {'standby'}}


def _rule_smartctl(sys_: System, args):
    if not args:
        _fail('smartctl needs a device')
    options = args[:-1]
    i = 0
    while i < len(options):
        arg = options[i]
        if arg in _SMARTCTL_PAIRS:
            if i + 1 >= len(options) or options[i + 1] not in _SMARTCTL_PAIRS[arg]:
                _fail(f'smartctl {arg} value not allowed')
            i += 2
            continue
        if arg not in _SMARTCTL_FLAGS:
            _fail(f'smartctl argument not allowed: {arg}')
        i += 1
    _device(sys_, args[-1], destructive=False)
    return Plan(argv=list(args))


def _rule_readonly_flags(allowed_flag_re: str):
    flag_re = re.compile(allowed_flag_re)

    def rule(sys_: System, args):
        for arg in args:
            if arg.startswith('/dev/'):
                _device(sys_, arg, destructive=False)
            elif arg.startswith('/'):
                readable_path(arg)
            elif not flag_re.match(arg):
                _fail(f'Argument not allowed: {arg}')
        return Plan(argv=list(args))
    return rule


def _rule_wipefs(sys_: System, args):
    flags = [a for a in args if a.startswith('-')]
    devs = [a for a in args if not a.startswith('-')]
    if not set(flags) <= {'-a', '-f'} or len(devs) != 1:
        _fail('wipefs usage: wipefs -a [-f] DEVICE')
    _device(sys_, devs[0], destructive=True, idle=True)
    return Plan(argv=list(args))


def _rule_partprobe(sys_: System, args):
    _expect(args, lambda d: _device(sys_, d, destructive=True))
    return Plan(argv=list(args))


def _rule_mkfs_btrfs(sys_: System, args):
    i = 0
    devices = []
    while i < len(args):
        arg = args[i]
        if arg == '-f':
            i += 1
        elif arg == '-L':
            if i + 1 >= len(args) or not POOL_NAME_RE.match(args[i + 1]):
                _fail('Invalid filesystem label')
            i += 2
        elif arg in ('-d', '-m'):
            if i + 1 >= len(args) or not RAID_RE.match(args[i + 1]):
                _fail('Invalid RAID profile')
            i += 2
        else:
            devices.append(_device(sys_, arg, destructive=True, idle=True))
            i += 1
    if not devices:
        _fail('mkfs.btrfs needs at least one device')
    return Plan(argv=list(args))


def _pool_mountpoint(path: str, strict: bool = True) -> bool:
    parent, name = os.path.split(path)
    ok = parent == POOL_MOUNT_BASE and bool(POOL_NAME_RE.match(name))
    if strict and not ok:
        _fail(f'Pools can only be mounted directly below {POOL_MOUNT_BASE}')
    return ok


def _scan_mountpoint(path: str) -> bool:
    parent, name = os.path.split(path)
    return parent == SCAN_MOUNT_BASE and bool(re.match(r'^[a-zA-Z0-9]+$', name))


def _uuid_not_system_disk(sys_: System, uuid: str) -> None:
    """A filesystem UUID is only a name: the device it points to must not be the system disk."""
    if not UUID_RE.match(uuid or ''):
        _fail('Invalid filesystem UUID')
    device = sys_.realpath(f'/dev/disk/by-uuid/{uuid}')
    if DEVICE_RE.match(device):
        _device(sys_, device, destructive=True)


# Pools hold other people's files and what apps write: no setuid programs, no devices.
POOL_MOUNT_OPTIONS = 'nosuid,nodev'


def _rule_mount(sys_: System, args):
    if len(args) == 3 and args[0] == '-U':
        _uuid_not_system_disk(sys_, args[1])
        target = _clean_abs_path(args[2])
        _pool_mountpoint(target)
        return Plan(argv=['-o', POOL_MOUNT_OPTIONS, *args])
    if len(args) == 2:
        _device(sys_, args[0], destructive=True)
        target = _clean_abs_path(args[1])
        _pool_mountpoint(target)
        return Plan(argv=['-o', POOL_MOUNT_OPTIONS, *args])
    if len(args) == 5 and args[:3] == ['-o', 'degraded', '-U']:
        # A redundant pool with a missing disk, at startup (storage_manager decides).
        _uuid_not_system_disk(sys_, args[3])
        _pool_mountpoint(_clean_abs_path(args[4]))
        return Plan(argv=['-o', f'degraded,{POOL_MOUNT_OPTIONS}', *args[2:]])
    if len(args) == 4 and args[0] == '-o' and args[1] == 'ro':
        # Offline update scan of a USB stick: force it harmless.
        _device(sys_, args[2], destructive=True)
        target = _clean_abs_path(args[3])
        if not _scan_mountpoint(target):
            _fail(f'Scan mounts must live below {SCAN_MOUNT_BASE}')
        return Plan(argv=['-o', 'ro,nosuid,nodev,noexec', args[2], target], make_dirs=[target])
    if len(args) == 5 and args[:2] == ['-r', '-t']:
        return _import_mount(sys_, args[2], args[3], args[4])
    _fail('mount usage not allowed: ' + ' '.join(args))


def _import_mount(sys_: System, fstype: str, device: str, target: str) -> Plan:
    if fstype not in IMPORT_FILESYSTEMS:
        _fail(f'Not a card filesystem: {fstype}')
    real = sys_.realpath(_clean_abs_path(device))
    # Never the system disk, nor anything in use (a pool, swap, already mounted).
    _device(sys_, real, destructive=True, idle=True)
    if not sys_.removable(os.path.basename(real)):
        _fail(f'{device} is not a USB drive or an SD card')
    target = _clean_abs_path(target)
    parent, name = os.path.split(target)
    if parent != IMPORT_MOUNT_BASE or not re.match(r'^[a-z0-9]{1,32}$', name):
        _fail(f'Cards are mounted directly below {IMPORT_MOUNT_BASE}')
    options = 'ro,nosuid,nodev,noexec' + IMPORT_FILESYSTEMS[fstype]
    if fstype in ('vfat', 'exfat', 'ntfs3'):
        # These know no owners: the NAS service may read them, nobody else.
        uid, gid = sys_.uid_of('alvaos'), sys_.gid_of('alvaos')
        if uid is not None and gid is not None:
            options += f',uid={uid},gid={gid},umask=0077'
    return Plan(argv=['-t', fstype, '-o', options, real, target], make_dirs=[IMPORT_MOUNT_BASE, target])


def _rule_umount(sys_: System, args):
    rest = [a for a in args if a != '-l']
    if len(rest) != 1 or len(args) - len(rest) > 1:
        _fail('umount usage: umount [-l] TARGET')
    target = rest[0]
    if target.startswith('/dev/'):
        _device(sys_, target, destructive=True)
    else:
        clean = _clean_abs_path(target)
        if not (_pool_mountpoint(clean, strict=False) or _scan_mountpoint(clean)
                or any(_strictly_within(clean, r) for r in ('/media', '/mnt'))):
            _fail(f'Refusing to unmount {target}')
    return Plan(argv=list(args))


def _replace_source(value: str) -> None:
    if not (re.match(r'^[1-9][0-9]{0,5}$', value or '') or DEVICE_RE.match(value or '')):
        _fail(f'Invalid device to replace: {value!r}')


def _data_target(sys_: System, path: str) -> str:
    """A btrfs target (a received stream, a new default): a pool or a folder in the
    data directories. Judged by where it really is: btrfs follows symlinks."""
    resolved = sys_.realpath(_clean_abs_path(path))
    if not (_pool_mountpoint(resolved, strict=False) or any(_strictly_within(resolved, r) for r in WRITE_ROOTS)):
        _fail('btrfs target not allowed')
    return resolved


def _receive_target(sys_: System, path: str) -> str:
    """A received stream can hold setuid-root files, so it may only land where
    they do not work: a mounted pool (nosuid) or an open buddy vault (nosuid)."""
    resolved = _data_target(sys_, path)
    for base in (POOL_MOUNT_BASE, '/run/alvaos-vault'):
        if _strictly_within(resolved, base):
            pool = os.path.join(base, resolved[len(base) + 1:].split('/')[0])
            if sys_.is_mounted(pool):
                return resolved
    _fail(f'Restore points can only be received onto a storage pool: {path}')


def _rule_btrfs(sys_: System, args):
    if len(args) < 2:
        _fail('btrfs usage not allowed')
    group, action, rest = args[0], args[1], list(args[2:])

    # Read-only inspection
    if group == 'filesystem' and action == 'show':
        if len(rest) > 1:
            _fail('btrfs filesystem show takes at most one argument')
        if rest and rest[0].startswith('/'):
            readable_path(rest[0])
        elif rest and not UUID_RE.match(rest[0]):
            _fail('Invalid btrfs filesystem reference')
        return Plan(argv=list(args))
    if group == 'filesystem' and action == 'usage':
        _expect([a for a in rest if a != '-b'], readable_path)
        return Plan(argv=list(args))
    if group == 'filesystem' and action == 'du':
        # How much space folders use: -s --raw and data directories only.
        if rest[:2] != ['-s', '--raw'] or not 1 <= len(rest) - 2 <= 64:
            _fail('btrfs filesystem du: only -s --raw with 1 to 64 paths')
        return Plan(argv=['filesystem', 'du', '-s', '--raw'] + [writable_path(sys_, a) for a in rest[2:]])
    if group == 'filesystem' and action == 'resize':
        # Only growing one member to the full size of its disk: DEVID:max.
        # Shrinking (or a byte count) could cut off data.
        if len(rest) != 2 or not re.match(r'^[0-9]{1,4}:max$', rest[0]):
            _fail('btrfs filesystem resize: only DEVID:max is allowed')
        _pool_mountpoint(_clean_abs_path(rest[1]))
        return Plan(argv=list(args))
    if group == 'qgroup' and action == 'show':
        # Space used by one share and its limit.
        if rest[:2] != ['-reF', '--raw'] or len(rest) != 3:
            _fail('btrfs qgroup show: only -reF --raw PATH')
        return Plan(argv=['qgroup', 'show', '-reF', '--raw', writable_path(sys_, rest[2])])
    if group == 'subvolume' and action in ('show', 'get-default', 'sync'):
        # sync only waits until deleted subvolumes are cleaned up.
        _expect(rest, readable_path)
        return Plan(argv=list(args))
    if group == 'subvolume' and action == 'list':
        paths = [a for a in rest if a != '-o']
        _expect(paths, readable_path)
        return Plan(argv=list(args))

    # Modifications
    if group == 'quota' and action == 'enable':
        if len(rest) != 1:
            _fail('btrfs quota enable takes the pool mount point')
        _pool_mountpoint(_clean_abs_path(rest[0]))
        return Plan(argv=list(args))
    if group == 'qgroup' and action == 'limit':
        # A share's space limit: a byte count or "none", on a folder in a pool.
        if len(rest) != 2 or not (rest[0] == 'none' or re.match(r'^[1-9][0-9]{0,16}$', rest[0])):
            _fail('btrfs qgroup limit: only BYTES|none PATH')
        return Plan(argv=['qgroup', 'limit', rest[0], writable_path(sys_, rest[1])])
    if group == 'subvolume' and action == 'create':
        _expect(rest, lambda p: writable_path(sys_, p))
        return Plan(argv=list(args))
    if group == 'subvolume' and action == 'delete':
        _expect(rest, lambda p: writable_path(sys_, p, allow_root_level_temp=True))
        target = _clean_abs_path(rest[0])
        if _pool_mountpoint(target, strict=False):
            _fail('Refusing to delete a pool root')
        return Plan(argv=list(args))
    if group == 'subvolume' and action == 'snapshot':
        srcs = [a for a in rest if a != '-r']
        if len(srcs) != 2:
            _fail('btrfs subvolume snapshot needs SOURCE DEST')
        readable_path(srcs[0])
        writable_path(sys_, srcs[1], allow_root_level_temp=True)
        return Plan(argv=list(args))
    if group == 'subvolume' and action == 'set-default':
        _expect(rest, _int_arg, lambda p: None)
        target = '/' if rest[1] == '/' else _data_target(sys_, rest[1])
        return Plan(argv=[*args[:3], target])
    if group == 'send':
        if len(args) == 2:
            # Stream to stdout: the backend pipes it straight into the upload.
            readable_path(args[1])
            return Plan(argv=list(args), background=True)
        if len(args) == 4 and args[1] == '-p':
            # Incremental stream to stdout against a kept base snapshot.
            readable_path(args[2])
            readable_path(args[3])
            return Plan(argv=list(args), background=True)
        _expect(args[1:], '-f', lambda p: writable_path(sys_, p), readable_path)
        return Plan(argv=list(args), background=True)
    if group == 'receive':
        if len(args) == 2:
            # Stream from stdin: restores pipe the download straight in.
            return Plan(argv=['receive', _receive_target(sys_, args[1])], background=True)
        _expect(args[1:], '-f', lambda p: writable_path(sys_, p), lambda p: None)
        return Plan(argv=['receive', '-f', args[2], _receive_target(sys_, args[3])], background=True)
    if group == 'device' and action == 'add':
        if len(rest) < 2:
            _fail('btrfs device add needs devices and a mount point')
        for dev in rest[:-1]:
            if dev == '-f':
                continue
            _device(sys_, dev, destructive=True, idle=True)
        _pool_mountpoint(_clean_abs_path(rest[-1]))
        return Plan(argv=list(args))
    if group == 'device' and action == 'remove':
        _expect(rest, 'missing', lambda p: _pool_mountpoint(_clean_abs_path(p)))
        return Plan(argv=list(args))
    if group == 'replace' and action == 'start':
        # btrfs replace start -B SOURCE TARGET POOL: SOURCE is the member being
        # replaced (a devid, or its device, which is in use by definition), TARGET
        # must be an idle, non-system disk.
        _expect(rest, '-B', _replace_source, lambda d: _device(sys_, d, destructive=True, idle=True),
                lambda p: _pool_mountpoint(_clean_abs_path(p)))
        return Plan(argv=list(args))
    if group == 'replace' and action == 'status':
        _expect(rest, '-1', lambda p: _pool_mountpoint(_clean_abs_path(p)))
        return Plan(argv=list(args))
    if group == 'scrub' and action == 'start':
        # -c 3: the idle I/O class, so people using the NAS come first.
        if rest[1:3] == ['-c', '3']:
            _expect(rest, '-B', '-c', '3', lambda p: _pool_mountpoint(_clean_abs_path(p)))
        else:
            _expect(rest, '-B', lambda p: _pool_mountpoint(_clean_abs_path(p)))
        return Plan(argv=list(args))
    if (group == 'scrub' and action in ('status', 'cancel')) or (group, action) in (
            ('balance', 'status'), ('device', 'stats')):
        _expect(rest, lambda p: _pool_mountpoint(_clean_abs_path(p)))
        return Plan(argv=list(args))
    if group == 'balance' and action == 'start':
        for arg in rest[:-1]:
            if not re.match(r'^-[dm]convert=(single|dup|raid0|raid1|raid1c3|raid1c4|raid5|raid6|raid10)(,soft)?$', arg):
                _fail(f'btrfs balance option not allowed: {arg}')
        _pool_mountpoint(_clean_abs_path(rest[-1]) if rest else '')
        return Plan(argv=list(args))
    _fail('btrfs usage not allowed: ' + ' '.join(args))


def _rule_exportfs(sys_: System, args):
    _expect(args, '-ra')
    return Plan(argv=list(args))


def _rule_tee(sys_: System, args):
    append = bool(args) and args[0] == '-a'
    targets = args[1:] if append else args
    _expect(targets, CONFIG_FILES)
    target = targets[0]
    check = CONFIG_CHECKS[target]
    current = sys_.read_file(target)
    return Plan(argv=list(args), stdin_check=lambda data: check(data, current))


def _rule_cat(sys_: System, args):
    _expect(args, READABLE_FILES)
    return Plan(argv=list(args))


def _rule_tail(sys_: System, args):
    _expect(args, '-n', lambda n: _int_arg(n, 1, 5000), '/var/log/syslog')
    return Plan(argv=list(args))


def _rule_journalctl(sys_: System, args):
    i = 0
    while i < len(args):
        arg = args[i]
        if arg in ('-n', '-u'):
            if i + 1 >= len(args):
                _fail(f'{arg} needs a value')
            if arg == '-n':
                _int_arg(args[i + 1], 1, 5000)
            elif not UNIT_RE.match(args[i + 1]):
                _fail('Invalid unit name')
            i += 2
            continue
        if arg in ('--no-pager', '--output=short', '--output=json', '-r'):
            i += 1
            continue
        _fail(f'journalctl argument not allowed: {arg}')
    return Plan(argv=list(args))


def _rule_hostnamectl(sys_: System, args):
    if list(args) == ['hostname']:
        return Plan(argv=list(args))
    _expect(args, 'set-hostname', lambda h: HOSTNAME_RE.match(h) or _fail('Invalid hostname'))
    return Plan(argv=list(args))


def _rule_timedatectl(sys_: System, args):
    if len(args) >= 1 and args[0] == 'show':
        _expect(args[1:], {'--property=Timezone', '--property=NTP'}, '--value')
        return Plan(argv=list(args))
    if len(args) == 2 and args[0] == 'set-timezone':
        if not TIMEZONE_RE.match(args[1]) or not sys_.timezone_exists(args[1]):
            _fail('Unknown timezone')
        return Plan(argv=list(args))
    _expect(args, 'set-ntp', {'true', 'false', 'yes', 'no', '1', '0'})
    return Plan(argv=list(args))


def _rule_noargs(sys_: System, args):
    _expect(args)
    return Plan(argv=list(args))


# docker: container lifecycle and inspection only. `docker run`/`create` would
# allow mounting the host filesystem, so new containers only come from checked
# compose files.
_DOCKER_SIMPLE = {'start', 'restart', 'logs', 'stats', 'inspect', 'pull', 'rm', 'stop', 'ps', 'info', 'version', 'images'}
_DOCKER_FLAG_RE = re.compile(
    r'^(-a|-f|-t|--tail|--no-stream|--format|--all|-q|--no-trunc|\d{1,6}|\{\{[^}]*\}\}|\{\{json [^}]*\}\})$'
)


def _rule_docker(sys_: System, args):
    if not args:
        _fail('docker needs a subcommand')
    sub, rest = args[0], list(args[1:])
    if sub == 'image' and rest[:1] == ['inspect']:
        sub, rest = 'inspect', rest[1:]
    if sub == 'exec':
        # docker exec [-u USER] [-w DIR] CONTAINER /bin/sh -lc COMMAND
        # Runs inside an existing container; --privileged is never allowed.
        i = 0
        while i < len(rest) and rest[i] in ('-u', '-w'):
            if i + 1 >= len(rest):
                _fail('docker exec option needs a value')
            i += 2
        tail = rest[i:]
        if len(tail) != 4 or tail[1:3] != ['/bin/sh', '-lc'] or not DOCKER_REF_RE.match(tail[0]):
            _fail('docker exec usage not allowed')
        return Plan(argv=list(args))
    if sub not in _DOCKER_SIMPLE:
        _fail(f'docker {sub} is not allowed')
    i = 0
    while i < len(rest):
        arg = rest[i]
        if arg in ('--format', '--tail', '-t'):
            if i + 1 >= len(rest):
                _fail(f'{arg} needs a value')
            if arg == '--format':
                if '{{' not in rest[i + 1] or len(rest[i + 1]) > 200:
                    _fail('Invalid --format value')
            else:
                _int_arg(rest[i + 1], 0, 100000)
            i += 2
            continue
        if arg.startswith('-'):
            if not _DOCKER_FLAG_RE.match(arg):
                _fail(f'docker flag not allowed: {arg}')
        elif not DOCKER_REF_RE.match(arg):
            _fail(f'Invalid container or image reference: {arg}')
        i += 1
    return Plan(argv=list(args))


_COMPOSE_ACTIONS = {
    ('up', '-d'), ('down',), ('down', '--remove-orphans'), ('pull',), ('ps',),
    ('stop',), ('start',), ('restart',), ('config',), ('up', '-d', '--remove-orphans'),
    ('up', '-d', '--force-recreate'), ('up', '-d', '--remove-orphans', '--force-recreate'),
    ('ps', '--format', 'json'), ('ps', '-q'),
}


def _rule_compose(sys_: System, args):
    if len(args) < 5 or args[0] != '-f' or args[2] != '-p':
        _fail('docker-compose usage: -f FILE -p PROJECT ACTION')
    path = _clean_abs_path(args[1])
    resolved = sys_.realpath(path)
    if not _strictly_within(resolved, COMPOSE_DIR) or not resolved.endswith(('.yml', '.yaml')):
        _fail(f'Compose files must live in {COMPOSE_DIR}')
    if not PROJECT_RE.match(args[3]):
        _fail('Invalid compose project name')
    if tuple(args[4:]) not in _COMPOSE_ACTIONS:
        _fail('docker-compose action not allowed: ' + ' '.join(args[4:]))
    return Plan(argv=['-f', resolved] + list(args[2:]), stage={1: 'compose'})


def _rule_ip(sys_: System, args):
    allowed = [
        ['-4', '-o', 'addr', 'show'],
        ['route', 'show', 'default'],
    ]
    if list(args) in allowed:
        return Plan(argv=list(args))
    if list(args[:-1]) == ['-4', '-o', 'addr', 'show', 'dev'] and re.match(r'^[a-zA-Z0-9_.-]{1,15}$', args[-1]):
        return Plan(argv=list(args))
    _fail('ip usage not allowed')


def _rule_wg_quick(sys_: System, args):
    # Buddy Backup used its own WireGuard tunnel until AlvaOS 0.3 (AlvaOS Link replaced it):
    # an update can only take the old one down.
    _expect(args, 'down', {WG_CONFIG_PATH})
    return Plan(argv=list(args), stage={1: 'wg'})


# One directory level, one entry per NUL-terminated record: type, size,
# modification time, name. Used to browse restore points.
FIND_LIST_FORMAT = '%y\\t%s\\t%T@\\t%f\\0'


# hdparm only sets the standby (sleep) timeout of a data disk; values as in
# disk_power.SPINDOWN_VALUES. Nothing else hdparm can do (secure erase,
# firmware, write cache, ...) is allowed.
_HDPARM_SPINDOWN = {'0', '120', '240', '241', '242'}


def _rule_hdparm(sys_: System, args):
    _expect(args, '-S', _HDPARM_SPINDOWN, lambda p: None)
    return Plan(argv=['-S', args[1], _device(sys_, args[2], destructive=True)])


def _rule_find(sys_: System, args):
    """List one directory inside the data directories. Nothing else: no
    -exec, -delete or other expressions."""
    _expect(args, lambda p: None, '-mindepth', '1', '-maxdepth', '1', '-printf', FIND_LIST_FORMAT)
    return Plan(argv=[writable_path(sys_, args[0])] + list(args[1:]), pin=True)


def _rule_cp(sys_: System, args):
    """Copy a file or folder out of a restore point, never over an existing one."""
    _expect(args, '-a', '--reflink=auto', '--no-clobber', '--', lambda p: None, lambda p: None)
    src = writable_path(sys_, args[4])
    dst = writable_path(sys_, args[5])
    return Plan(argv=list(args[:4]) + [src, dst], pin=True)


def _rule_getent(sys_: System, args):
    # Never "getent shadow": that prints the password hashes.
    if not args or args[0] not in ('passwd', 'group'):
        _fail('getent: only passwd and group')
    return _rule_readonly_any(sys_, args)


def _rule_readonly_any(sys_: System, args):
    # id, getent, df, mountpoint, blkid: pure queries.
    for arg in args:
        if arg.startswith('/'):
            readable_path(arg)
        elif not re.match(r'^[A-Za-z0-9_.,=:-]{1,64}$', arg):
            _fail(f'Argument not allowed: {arg}')
    return Plan(argv=list(args))


RULES = {
    'chpasswd': _rule_chpasswd,
    'useradd': _rule_useradd,
    'userdel': _rule_userdel,
    'usermod': _rule_usermod,
    'smbpasswd': _rule_smbpasswd,
    'groupadd': _rule_groupadd,
    'groupdel': _rule_groupdel,
    'gpasswd': _rule_gpasswd,
    'chgrp': _rule_chgrp,
    'chmod': _rule_chmod,
    'chown': _rule_chown,
    'mkdir': _rule_mkdir,
    'rmdir': _rule_rmdir,
    'mv': _rule_mv,
    'cp': _rule_cp,
    'find': _rule_find,
    'systemctl': _rule_systemctl,
    'apt-get': _rule_apt,
    'apt': _rule_apt,
    'dpkg': _rule_dpkg,
    'sshd': _rule_sshd,
    'upsmon': _rule_upsmon,
    'smartctl': _rule_smartctl,
    'hdparm': _rule_hdparm,
    'lsblk': _rule_readonly_flags(r'^(-[a-zA-Z]{1,6}|[A-Z,-]{1,120})$'),
    'blkid': _rule_readonly_flags(r'^(-[so]|UUID|value|TYPE|LABEL)$'),
    'btrfs': _rule_btrfs,
    'wipefs': _rule_wipefs,
    'partprobe': _rule_partprobe,
    'mkfs.btrfs': _rule_mkfs_btrfs,
    'mount': _rule_mount,
    'umount': _rule_umount,
    'exportfs': _rule_exportfs,
    'tee': _rule_tee,
    'cat': _rule_cat,
    'tail': _rule_tail,
    'journalctl': _rule_journalctl,
    'hostnamectl': _rule_hostnamectl,
    'timedatectl': _rule_timedatectl,
    'reboot': _rule_noargs,
    'poweroff': _rule_noargs,
    'docker': _rule_docker,
    'docker-compose': _rule_compose,
    'ip': _rule_ip,
    'wg-quick': _rule_wg_quick,
    'id': _rule_readonly_any,
    'getent': _rule_getent,
    'df': _rule_readonly_any,
    'mountpoint': _rule_readonly_any,
}


def resolve_binary(path: str) -> str:
    """Map an absolute binary path to its rule name. Only system dirs count."""
    if not isinstance(path, str) or not path.startswith('/'):
        _fail(f'Commands must be absolute paths: {path!r}')
    directory, name = os.path.split(os.path.normpath(path))
    if directory not in SYSTEM_BIN_DIRS:
        _fail(f'Command outside system directories: {path}')
    if name not in RULES:
        _fail(f'Command not allowed: {name}')
    return name


def validate(argv: Sequence[str], system: System | None = None) -> Plan:
    """Validate a full command line. Returns the Plan to execute."""
    if not argv:
        _fail('Empty command')
    for arg in argv:
        if not isinstance(arg, str) or '\x00' in arg or '\n' in arg:
            _fail('Arguments must be single-line strings')
    system = system or System()
    name = resolve_binary(argv[0])
    plan = RULES[name](system, list(argv[1:]))
    plan.argv = [os.path.normpath(argv[0])] + plan.argv
    return plan


# ── Named operations (not a plain command line) ──────────────────────────────

SYSFS_POWER_RE = re.compile(
    r'^/sys/class/power_supply/[A-Za-z0-9_.-]+/charge_control_(start|end)_threshold$'
)


def validate_sysfs_write(path: str, value: str) -> None:
    if not SYSFS_POWER_RE.fullmatch(path or ''):
        _fail('Only battery charge thresholds can be written')
    _int_arg(value, 0, 100)


def validate_update_package(path: str, system: System | None = None) -> str:
    system = system or System()
    clean = _clean_abs_path(path)
    resolved = system.realpath(clean)
    if not _strictly_within(resolved, UPDATE_CACHE_DIR) or not resolved.endswith('.deb'):
        _fail('Update packages must come from the AlvaOS update cache')
    return resolved


def validate_env(pairs: Iterable[str]) -> dict[str, str]:
    env = {}
    for pair in pairs:
        key, sep, value = pair.partition('=')
        if not sep or key not in ALLOWED_ENV or value not in ALLOWED_ENV[key]:
            _fail(f'Environment variable not allowed: {pair}')
        env[key] = value
    return env
