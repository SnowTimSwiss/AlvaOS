"""Tests for the privilege helper policy (backend/priv_policy.py).

Two kinds of cases:
- the command lines the backend really sends must be allowed, otherwise a
  feature breaks at runtime;
- the classic ways to turn "run X as root" into "run anything as root" must
  be denied.
"""

import json
import os

import pytest

import priv_policy as p
from fakes import FakeSystem


SYS = FakeSystem()


def allowed(*argv, system=SYS):
    plan = p.validate(list(argv), system)
    # What was checked is what runs: a rule must never drop or change arguments
    # (it once dropped all of useradd's, so no one could be added).
    assert plan.argv == [os.path.normpath(argv[0])] + list(argv[1:]), plan.argv
    return plan


def pool_mount(*argv, system=SYS):
    """A pool mount: the helper adds "nosuid,nodev" to what was asked for."""
    plan = p.validate(list(argv), system)
    asked = list(argv[1:])
    if asked[:2] == ['-o', 'degraded']:
        assert plan.argv[1:] == ['-o', 'degraded,nosuid,nodev'] + asked[2:]
    else:
        assert plan.argv[1:] == ['-o', 'nosuid,nodev'] + asked
    return plan


def denied(*argv, system=SYS):
    with pytest.raises(p.PolicyError):
        p.validate(list(argv), system)


# ── Shells and unknown binaries ──────────────────────────────────────────────

@pytest.mark.parametrize('argv', [
    ['/usr/bin/bash', '-lc', 'id'],
    ['/bin/sh', '-c', 'id'],
    ['/usr/bin/python3', '-c', 'print(1)'],
    ['/usr/bin/sed', '-i', 's/a/b/', '/etc/shadow'],
    ['/usr/bin/systemd-run', '/bin/sh'],
    ['/usr/bin/nohup', '/bin/sh'],
    ['/usr/bin/tee', '/etc/sudoers.d/evil'],
    ['btrfs', 'filesystem', 'show'],                 # relative path
    ['/tmp/btrfs', 'filesystem', 'show'],            # not a system dir
    ['/opt/alvaos/bin/btrfs', 'filesystem', 'show'],
])
def test_shells_and_unknown_binaries_are_denied(argv):
    denied(*argv)


def test_newlines_in_arguments_are_denied():
    denied('/usr/bin/hostnamectl', 'set-hostname', 'nas\nevil')


# ── Users and groups ─────────────────────────────────────────────────────────

def test_user_management_commands_used_by_the_backend():
    allowed('/usr/sbin/useradd', '-M', '-s', '/usr/sbin/nologin', 'newuser')
    allowed('/usr/sbin/usermod', '-s', '/usr/sbin/nologin', 'tim')
    allowed('/usr/sbin/userdel', 'tim')
    allowed('/usr/bin/smbpasswd', '-a', '-s', 'tim')
    allowed('/usr/bin/smbpasswd', '-x', 'tim')
    allowed('/usr/sbin/groupadd', '-f', 'share_new')
    allowed('/usr/bin/gpasswd', '-a', 'tim', 'share_media')
    allowed('/usr/bin/gpasswd', '-d', 'nobody', 'share_media')


@pytest.mark.parametrize('argv', [
    ['/usr/sbin/userdel', 'root'],
    ['/usr/sbin/userdel', 'alvaos'],
    ['/usr/sbin/useradd', '-o', '-u', '0', 'evil'],
    ['/usr/sbin/useradd', '-M', '-s', '/usr/sbin/nologin', 'root'],
    ['/usr/sbin/useradd', '-m', '-s', '/bin/bash', 'newuser'],      # share accounts get no shell
    ['/usr/sbin/usermod', '-s', '/bin/bash', 'tim'],
    ['/usr/sbin/usermod', '-s', '/usr/sbin/nologin', 'root'],
    ['/usr/sbin/usermod', '-aG', 'sudo', 'tim'],
    ['/usr/bin/gpasswd', '-a', 'tim', 'sudo'],
    ['/usr/bin/gpasswd', '-a', 'tim', 'docker'],
    ['/usr/sbin/groupdel', 'sudo'],
    ['/usr/bin/smbpasswd', '-a', '-s', 'root'],
])
def test_privileged_accounts_are_protected(argv):
    denied(*argv)


def test_chpasswd_input_is_checked():
    plan = allowed('/usr/sbin/chpasswd')
    plan.stdin_check(b'root:new-secret\n')
    plan.stdin_check(b'tim:abc\n')
    with pytest.raises(p.PolicyError):
        plan.stdin_check(b'alvaos:pw\n')
    with pytest.raises(p.PolicyError):
        plan.stdin_check(b'not a pair\n')


# ── Files and permissions ────────────────────────────────────────────────────

def test_share_permission_commands():
    allowed('/usr/bin/chgrp', '-R', 'share_media', '/mnt/alvaos/main/media')
    allowed('/usr/bin/chmod', '-R', '2770', '/mnt/alvaos/main/media')
    allowed('/usr/bin/chmod', '-R', '0777', '/mnt/alvaos/main/public')
    allowed('/usr/bin/chmod', '-R', 'u+rwX,g+rwX', '/var/lib/alvaos/buddy-streams/abc')
    allowed('/usr/bin/chown', '-R', '998:998', '/mnt/alvaos/main/.alvaos-buddy-streams/x')


@pytest.mark.parametrize('argv', [
    ['/usr/bin/chmod', '-R', '4755', '/mnt/alvaos/main/x'],       # setuid
    ['/usr/bin/chmod', '-R', 'u+s', '/mnt/alvaos/main/x'],
    ['/usr/bin/chmod', '-R', '0777', '/etc'],
    ['/usr/bin/chmod', '4755', '/usr/bin/find'],
    ['/usr/bin/chown', '-R', '0:0', '/mnt/alvaos/main/x'],       # to root
    ['/usr/bin/chown', '-R', 'tim:tim', '/etc/shadow'],
    ['/usr/bin/chown', '-R', 'tim', '/mnt/alvaos'],              # the root itself
    ['/usr/bin/chgrp', '-R', 'sudo', '/mnt/alvaos/main/x'],
    ['/usr/bin/chown', '-R', '998:998', '/mnt/alvaos/../../etc'],
    ['/usr/bin/mv', '/etc/passwd', '/mnt/alvaos/main/p'],
    ['/usr/bin/mkdir', '-p', '/etc/cron.d/x'],
])
def test_file_ops_outside_data_dirs_are_denied(argv):
    denied(*argv)


def test_symlinks_out_of_the_data_dirs_are_followed_and_denied():
    system = FakeSystem(links={'/mnt/alvaos/main/evil': '/etc'})
    denied('/usr/bin/chown', '-R', '998:998', '/mnt/alvaos/main/evil/sudoers.d', system=system)


def test_resolved_path_is_what_gets_executed():
    system = FakeSystem(links={'/mnt/alvaos/main/link': '/mnt/alvaos/main/real'})
    plan = p.validate(['/usr/bin/chmod', '-R', '2770', '/mnt/alvaos/main/link'], system)   # rewritten on purpose
    assert plan.argv[-1] == '/mnt/alvaos/main/real'


# ── Config files ─────────────────────────────────────────────────────────────

DEBIAN_SMB_CONF = b"""[global]
   workgroup = WORKGROUP
   log file = /var/log/samba/log.%m
   panic action = /usr/share/samba/panic-action %d
   passwd program = /usr/bin/passwd %u
"""


def smb_plan(current=DEBIAN_SMB_CONF):
    system = FakeSystem(files={'/etc/samba/smb.conf': current})
    return allowed('/usr/bin/tee', '/etc/samba/smb.conf', system=system)


def test_smb_conf_keeps_existing_lines_and_accepts_normal_shares():
    plan = smb_plan()
    plan.stdin_check(DEBIAN_SMB_CONF + b"""
[media]
   path = /mnt/alvaos/main/media
   valid users = @share_media
   read only = no
   force group = share_media
   create mask = 0660
""")


@pytest.mark.parametrize('evil', [
    b'[x]\n   root preexec = /bin/sh -c "id > /tmp/pwn"\n',
    b'[x]\n   preexec = /tmp/evil\n',
    b'[x]\n   magic script = run.sh\n',
    b'[global]\n   add user script = /tmp/x %u\n',
    b'[global]\n   panic action = /tmp/evil\n',                 # changed value
    b'[global]\n   include = /mnt/alvaos/main/evil.conf\n',
    b'[root]\n   path = /\n   force user = root\n',
    b'[etc]\n   path = /etc\n',
    b'[x]\n   path = /mnt/alvaos/main/x\n   admin users = root\n',
])
def test_smb_conf_rejects_command_execution_and_root_shares(evil):
    with pytest.raises(p.PolicyError):
        smb_plan().stdin_check(DEBIAN_SMB_CONF + evil)


def test_tee_only_targets_managed_config_files():
    denied('/usr/bin/tee', '/etc/shadow')
    denied('/usr/bin/tee', '-a', '/etc/crontab')
    denied('/usr/bin/tee', '/etc/exports', '/etc/shadow')


def test_sshd_dropin_only_allows_known_options():
    plan = allowed('/usr/bin/tee', '/etc/ssh/sshd_config.d/00-alvaos-security.conf')
    plan.stdin_check(b'# AlvaOS\nPermitRootLogin yes\nPasswordAuthentication yes\nPermitEmptyPasswords no\n')
    with pytest.raises(p.PolicyError):
        plan.stdin_check(b'AuthorizedKeysCommand /tmp/x\nAuthorizedKeysCommandUser root\n')
    with pytest.raises(p.PolicyError):
        plan.stdin_check(b'ForceCommand /tmp/x\n')


DROPIN = '/etc/ssh/sshd_config.d/00-alvaos-security.conf'


def test_sshd_dropin_written_by_the_settings_page_is_allowed():
    import api_system
    for enabled, port, password in ((True, 2222, False), (False, 22, True)):
        allowed('/usr/bin/tee', DROPIN).stdin_check(api_system._ssh_config(enabled, port, password).encode())


@pytest.mark.parametrize('line', [
    # The admin keys must not apply to every account with a shell.
    'AuthorizedKeysFile /etc/ssh/alvaos-admin-authorized-keys',
    'AuthorizedKeysFile /etc/ssh/alvaos-authorized-keys-root',
    'AuthorizedKeysFile /tmp/keys',
    'AuthorizedKeysFile .ssh/authorized_keys /home/%u/../../tmp/keys',
    'Match User root',
    'Include /tmp/evil.conf',
    'AuthorizedKeysCommand /tmp/x',
    'PermitUserEnvironment yes',
    'PermitRootLogin forced-commands-only',
    'PasswordAuthentication maybe',
    'Port 0',
    'Port 70000',
    'Port 22x',
    'PermitRootLogin',
])
def test_sshd_dropin_refuses(line):
    with pytest.raises(p.PolicyError):
        allowed('/usr/bin/tee', DROPIN).stdin_check(f'PermitRootLogin yes\n{line}\n'.encode())


def test_admin_ssh_keys_are_only_root_s_and_only_ed25519_public_keys():
    plan = allowed('/usr/bin/tee', '/etc/ssh/alvaos-authorized-keys-root')
    plan.stdin_check(b'')
    plan.stdin_check(b'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl tim@laptop\n')
    for bad in (b'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ tim\n',
                b'command="/bin/sh" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqq\n',
                b'ssh-ed25519 AAAA tim@laptop extra words\n',
                b'-----BEGIN OPENSSH PRIVATE KEY-----\n'):
        with pytest.raises(p.PolicyError):
            plan.stdin_check(bad)
    # No key file for any other account, and the old file for all accounts is gone.
    denied('/usr/bin/tee', '/etc/ssh/alvaos-authorized-keys-anna')
    denied('/usr/bin/tee', '/etc/ssh/alvaos-admin-authorized-keys')
    allowed('/usr/bin/cat', '/etc/ssh/alvaos-admin-authorized-keys')


def test_sshd_may_only_check_its_configuration():
    allowed('/usr/sbin/sshd', '-t')
    for args in ([], ['-t', '-f', '/tmp/x'], ['-f', '/tmp/x'], ['-o', 'AuthorizedKeysCommand=/tmp/x', '-t'],
                 ['-d'], ['-D', '-p', '2222'], ['-T']):
        denied('/usr/sbin/sshd', *args)
    allowed('/usr/bin/systemctl', 'reload', 'ssh')


def test_dpkg_may_finish_an_interrupted_configuration_and_nothing_else():
    allowed('/usr/bin/dpkg', '--configure', '-a')
    for args in (['--configure', 'nvidia-driver'], ['--configure', '-a', '--force-all'], ['--purge', 'openssh-server'],
                 ['-a', '--configure'], ['--remove', '-a'], ['-i', '/tmp/evil.deb']):
        denied('/usr/bin/dpkg', *args)


def test_exports_only_share_data_dirs():
    plan = allowed('/usr/bin/tee', '-a', '/etc/exports')
    plan.stdin_check(b'/mnt/alvaos/main/media *(rw,sync,no_subtree_check)\n')
    with pytest.raises(p.PolicyError):
        plan.stdin_check(b'/ *(rw,no_root_squash)\n')
    with pytest.raises(p.PolicyError):  # remote root must stay squashed, even on data dirs
        plan.stdin_check(b'/mnt/alvaos/main/media *(rw,no_root_squash)\n')


def test_hosts_file():
    plan = allowed('/usr/bin/tee', '/etc/hosts')
    plan.stdin_check(b'127.0.0.1\tlocalhost\n127.0.1.1\talvaos\n::1 localhost ip6-localhost\n')
    with pytest.raises(p.PolicyError):
        plan.stdin_check(b'127.0.0.1 $(id)\n')


def test_apt_sources_only_official_debian():
    plan = allowed('/usr/bin/tee', '/etc/apt/sources.list')
    plan.stdin_check(
        b'deb http://deb.debian.org/debian trixie main contrib non-free non-free-firmware\n'
        b'deb http://security.debian.org/debian-security trixie-security main\n'
    )
    with pytest.raises(p.PolicyError):
        plan.stdin_check(b'deb [trusted=yes] http://evil.example/debian trixie main\n')


def test_cat_reads_only_managed_files():
    allowed('/usr/bin/cat', '/etc/samba/smb.conf')
    denied('/usr/bin/cat', '/etc/shadow')


# ── Storage ──────────────────────────────────────────────────────────────────

def test_pool_lifecycle_commands():
    allowed('/usr/sbin/mkfs.btrfs', '-f', '-L', 'main', '-d', 'raid1', '-m', 'raid1', '/dev/sdb', '/dev/sdc')
    allowed('/usr/bin/mkdir', '-p', '/mnt/alvaos/main')
    pool_mount('/usr/bin/mount', '/dev/sdb', '/mnt/alvaos/main')
    pool_mount('/usr/bin/mount', '-U', '0b6c7d3e-1234-4d5e-8f90-abcdef012345', '/mnt/alvaos/main')
    allowed('/usr/bin/umount', '/mnt/alvaos/main')
    allowed('/usr/bin/umount', '-l', '/dev/sdb1')
    allowed('/usr/bin/rmdir', '/mnt/alvaos/main')
    allowed('/usr/sbin/wipefs', '-a', '-f', '/dev/sdb')
    allowed('/usr/sbin/wipefs', '-a', '/dev/sdb1')
    allowed('/usr/sbin/partprobe', '/dev/sdb')
    allowed('/usr/bin/btrfs', 'device', 'add', '/dev/sdd', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'device', 'remove', 'missing', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'balance', 'start', '-dconvert=raid1', '-mconvert=raid1', '/mnt/alvaos/main')
    allowed('/usr/sbin/smartctl', '-H', '-A', '-d', 'sat', '-j', '/dev/sdb')
    allowed('/usr/sbin/blkid', '-s', 'UUID', '-o', 'value', '/dev/sdb')
    allowed('/usr/bin/lsblk', '-nrpo', 'NAME,TYPE,MOUNTPOINT', '/dev/sdb')


def test_pool_maintenance_commands():
    allowed('/usr/bin/btrfs', 'replace', 'start', '-B', '2', '/dev/sdd', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'replace', 'start', '-B', '/dev/sdb', '/dev/sdd', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'replace', 'status', '-1', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'scrub', 'start', '-B', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'scrub', 'start', '-B', '-c', '3', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'scrub', 'status', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'scrub', 'cancel', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'balance', 'status', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'device', 'stats', '/mnt/alvaos/main')


@pytest.mark.parametrize('argv', [
    ['/usr/bin/btrfs', 'replace', 'start', '-B', '2', '/dev/sda', '/mnt/alvaos/main'],   # onto the system disk
    ['/usr/bin/btrfs', 'replace', 'start', '-B', '2', '/dev/sdd', '/'],                  # system pool
    ['/usr/bin/btrfs', 'replace', 'start', '-B', '-f', '2', '/dev/sdd', '/mnt/alvaos/main'],
    ['/usr/bin/btrfs', 'replace', 'start', '-B', '0; id', '/dev/sdd', '/mnt/alvaos/main'],
    ['/usr/bin/btrfs', 'scrub', 'start', '/etc'],
    ['/usr/bin/btrfs', 'scrub', 'start', '-B', '-c', '1', '/mnt/alvaos/main'],
    ['/usr/bin/btrfs', 'scrub', 'start', '-B', '-c', '3', '/etc'],
    ['/usr/bin/btrfs', 'device', 'stats', '-z', '/mnt/alvaos/main'],
])
def test_pool_maintenance_abuse_is_denied(argv):
    denied(*argv)


def test_a_replacement_disk_must_be_idle():
    system = FakeSystem(busy={'sdd': 'mounted at /media/usb'})
    with pytest.raises(p.PolicyError, match='Refusing to erase'):
        p.validate(['/usr/bin/btrfs', 'replace', 'start', '-B', '2', '/dev/sdd', '/mnt/alvaos/main'], system)


@pytest.mark.parametrize('argv', [
    ['/usr/sbin/wipefs', '-a', '-f', '/dev/sda'],
    ['/usr/sbin/wipefs', '-a', '/dev/sda2'],
    ['/usr/sbin/mkfs.btrfs', '-f', '/dev/sdb', '/dev/sda'],
    ['/usr/bin/btrfs', 'device', 'add', '/dev/sda3', '/mnt/alvaos/main'],
    ['/usr/bin/mount', '/dev/sdb', '/etc'],
    ['/usr/bin/mount', '--bind', '/mnt/alvaos/main/x', '/etc'],
    ['/usr/bin/mount', '/dev/sdb', '/mnt/alvaos/main/nested'],
    ['/usr/bin/umount', '/'],
    ['/usr/bin/umount', '/boot'],
    ['/usr/sbin/mkfs.ext4', '/dev/sdb'],
])
def test_system_disk_and_mount_abuse_is_denied(argv):
    denied(*argv)


def test_nvme_system_disk_partitions_are_protected():
    system = FakeSystem(system_disks=('nvme0n1',))
    with pytest.raises(p.PolicyError):
        p.validate(['/usr/sbin/wipefs', '-a', '/dev/nvme0n1p2'], system)
    p.validate(['/usr/sbin/wipefs', '-a', '/dev/nvme1n1'], system)


@pytest.mark.parametrize('argv', [
    ['/usr/sbin/wipefs', '-a', '-f', '/dev/sdb'],
    ['/usr/sbin/wipefs', '-a', '/dev/sdc'],
    ['/usr/sbin/mkfs.btrfs', '-f', '-L', 'new', '/dev/sdd', '/dev/sdc'],
    ['/usr/bin/btrfs', 'device', 'add', '/dev/sdb', '/mnt/alvaos/main'],
])
def test_disks_in_use_are_never_erased(argv):
    system = FakeSystem(busy={'sdb': 'mounted at /mnt/alvaos/main', 'sdc': 'part of a mounted Btrfs pool'})
    with pytest.raises(p.PolicyError, match='Refusing to erase'):
        p.validate(argv, system)


def test_mounting_and_unmounting_a_busy_disk_is_still_allowed():
    system = FakeSystem(busy={'sdb': 'mounted at /mnt/alvaos/main'})
    p.validate(['/usr/bin/mount', '/dev/sdb', '/mnt/alvaos/main'], system)
    p.validate(['/usr/bin/umount', '/mnt/alvaos/main'], system)
    p.validate(['/usr/sbin/wipefs', '-a', '/dev/sdd'], system)


def _block(root, name, parent=None, holders=()):
    """One entry of a fake /sys/class/block (partitions live below their disk)."""
    real = root / 'devices' / (parent or '') / name
    (real / 'holders').mkdir(parents=True)
    for holder in holders:
        (real / 'holders' / holder).write_text('')
    if parent:
        (real / 'partition').write_text('1')
    (root / 'class' / name).symlink_to(real)


def test_busy_devices_reads_mounts_swap_btrfs_members_and_holders(tmp_path):
    proc = tmp_path / 'proc'
    proc.mkdir()
    (proc / 'mounts').write_text(
        'sysfs /sys sysfs rw 0 0\n'
        '/dev/sdb1 /mnt/my\\040disk ext4 rw 0 0\n'
        '/dev/sdd /mnt/alvaos/main btrfs rw 0 0\n'
    )
    (proc / 'swaps').write_text('Filename Type Size Used Priority\n/dev/sdf partition 1024 0 -2\n')
    btrfs = tmp_path / 'btrfs'
    (btrfs / '0b6c7d3e-1234-4d5e-8f90-abcdef012345' / 'devices' / 'sdd').mkdir(parents=True)
    (btrfs / '0b6c7d3e-1234-4d5e-8f90-abcdef012345' / 'devices' / 'sde').mkdir(parents=True)
    (btrfs / 'features').mkdir()
    block = tmp_path / 'block'
    (block / 'class').mkdir(parents=True)
    for name in ('sdb', 'sdc', 'sdd', 'sde', 'sdf', 'sdg'):
        _block(block, name)
    _block(block, 'sdb1', parent='sdb')
    _block(block, 'sdc1', parent='sdc', holders=('dm-0',))

    system = p.System()
    system.proc_root, system.sys_block, system.sys_btrfs = str(proc), str(block / 'class'), str(btrfs)
    busy = system.busy_devices()

    assert busy['sdb1'] == 'mounted at /mnt/my disk'
    assert busy['sdb'] == 'sdb1 is mounted at /mnt/my disk'
    assert busy['sdc'] == 'sdc1 is in use by dm-0'
    assert busy['sdd'] == 'mounted at /mnt/alvaos/main'
    assert busy['sde'] == 'part of a mounted Btrfs pool'  # second pool member, not in /proc/mounts
    assert busy['sdf'] == 'used as swap'
    assert 'sdg' not in busy and 'features' not in busy


def test_busy_devices_fails_closed_without_a_mount_table(tmp_path):
    system = p.System()
    system.proc_root = str(tmp_path / 'missing')
    with pytest.raises(p.PolicyError):
        system.busy_devices()


def test_usb_scan_mount_is_forced_harmless():
    plan = p.validate(['/usr/bin/mount', '-o', 'ro', '/dev/sdc1', '/run/alvaos-scan/sdc1'], SYS)   # rewritten on purpose
    assert plan.argv[1:3] == ['-o', 'ro,nosuid,nodev,noexec']
    assert plan.make_dirs == ['/run/alvaos-scan/sdc1']
    denied('/usr/bin/mount', '-o', 'ro', '/dev/sdc1', '/tmp/alvaos_scan_sdc1')
    denied('/usr/bin/mount', '-o', 'rw', '/dev/sdc1', '/run/alvaos-scan/sdc1')


def test_btrfs_snapshot_and_backup_commands():
    allowed('/usr/bin/btrfs', 'subvolume', 'create', '/mnt/alvaos/main/apps/jellyfin')
    allowed('/usr/bin/btrfs', 'subvolume', 'delete', '/mnt/alvaos/main/apps/jellyfin')
    allowed('/usr/bin/btrfs', 'subvolume', 'snapshot', '-r', '/', '/.alvaos-send-root-20260101')
    allowed('/usr/bin/btrfs', 'subvolume', 'snapshot', '-r', '/mnt/alvaos/main/media',
            '/mnt/alvaos/main/.snapshots/media-1')
    allowed('/usr/bin/btrfs', 'subvolume', 'delete', '/.alvaos-send-root-20260101')
    allowed('/usr/bin/btrfs', 'send', '-f', '/var/lib/alvaos/buddy-send-x.stream', '/.alvaos-send-root')
    allowed('/usr/bin/btrfs', 'send', '/mnt/alvaos/main/.alvaos-buddy-media-1')   # to stdout
    allowed('/usr/bin/btrfs', 'send', '-p', '/mnt/alvaos/main/.alvaos-buddy-media-1',
            '/mnt/alvaos/main/.alvaos-buddy-media-2')                               # delta to stdout
    allowed('/usr/bin/btrfs', 'receive', '-f', '/var/lib/alvaos/x.stream', '/mnt/alvaos/main/restore')
    allowed('/usr/bin/btrfs', 'receive', '/mnt/alvaos/main/restore')   # from stdin
    allowed('/usr/bin/btrfs', 'subvolume', 'set-default', '256', '/')
    allowed('/usr/bin/btrfs', 'subvolume', 'list', '-o', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'subvolume', 'show', '/')
    allowed('/usr/bin/btrfs', 'filesystem', 'show')
    allowed('/usr/bin/btrfs', 'filesystem', 'usage', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'quota', 'enable', '/mnt/alvaos/main')
    allowed('/usr/bin/btrfs', 'qgroup', 'limit', '107374182400', '/mnt/alvaos/main/anna')
    allowed('/usr/bin/btrfs', 'qgroup', 'limit', 'none', '/mnt/alvaos/main/anna')
    allowed('/usr/bin/btrfs', 'qgroup', 'show', '-reF', '--raw', '/mnt/alvaos/main/anna')


@pytest.mark.parametrize('argv', [
    ['/usr/bin/btrfs', 'subvolume', 'delete', '/'],
    ['/usr/bin/btrfs', 'subvolume', 'delete', '/mnt/alvaos/main'],   # pool root
    ['/usr/bin/btrfs', 'subvolume', 'delete', '/home'],
    ['/usr/bin/btrfs', 'subvolume', 'snapshot', '/', '/etc/x'],
    ['/usr/bin/btrfs', 'receive', '-f', '/var/lib/alvaos/x', '/etc'],
    ['/usr/bin/btrfs', 'receive', '/etc'],
    ['/usr/bin/btrfs', 'receive', '-e', '/mnt/alvaos/main/x'],
    ['/usr/bin/btrfs', 'send', '-f', '/etc/x', '/'],
    ['/usr/bin/btrfs', 'send', '-p', 'x', '/y'],
    ['/usr/bin/btrfs', 'send', '-p', '/x', '-f', '/etc/y', '/z'],
    ['/usr/bin/btrfs', 'send', '-c', '/x', '/y'],
    ['/usr/bin/btrfs', 'send', '../x'],
    ['/usr/bin/btrfs', 'property', 'set', '/', 'ro', 'true'],
    ['/usr/bin/btrfs', 'rescue', 'zero-log', '/dev/sda1'],
    ['/usr/bin/btrfs', 'quota', 'disable', '/mnt/alvaos/main'],
    ['/usr/bin/btrfs', 'quota', 'enable', '/'],
    ['/usr/bin/btrfs', 'quota', 'enable', '/mnt/alvaos/main/anna'],
    ['/usr/bin/btrfs', 'qgroup', 'limit', '0', '/mnt/alvaos/main/anna'],
    ['/usr/bin/btrfs', 'qgroup', 'limit', '10G', '/mnt/alvaos/main/anna'],
    ['/usr/bin/btrfs', 'qgroup', 'limit', '-e', '10', '/mnt/alvaos/main/anna'],
    ['/usr/bin/btrfs', 'qgroup', 'limit', 'none', '/'],
    ['/usr/bin/btrfs', 'qgroup', 'show', '/'],
    ['/usr/bin/btrfs', 'qgroup', 'destroy', '0/257', '/mnt/alvaos/main'],
])
def test_btrfs_abuse_is_denied(argv):
    denied(*argv)


# ── System ───────────────────────────────────────────────────────────────────

def test_system_settings_commands():
    allowed('/usr/bin/hostnamectl', 'set-hostname', 'alvaos-nas')
    allowed('/usr/bin/timedatectl', 'set-timezone', 'Europe/Zurich')
    allowed('/usr/bin/timedatectl', 'set-ntp', 'true')
    allowed('/usr/bin/timedatectl', 'show', '--property=Timezone', '--value')
    allowed('/usr/sbin/reboot')
    allowed('/usr/sbin/poweroff')
    allowed('/usr/bin/systemctl', 'restart', 'smbd')
    allowed('/usr/bin/systemctl', 'restart', 'ssh')
    allowed('/usr/bin/tail', '-n', '50', '/var/log/syslog')
    allowed('/usr/bin/journalctl', '-n', '50', '--no-pager', '--output=short')
    allowed('/usr/sbin/exportfs', '-ra')
    allowed('/usr/bin/df', '-h', '/')
    allowed('/usr/bin/mountpoint', '/')


@pytest.mark.parametrize('argv', [
    ['/usr/bin/hostnamectl', 'set-hostname', '$(id)'],
    ['/usr/bin/timedatectl', 'set-timezone', '../../etc/shadow'],
    ['/usr/sbin/reboot', '--force'],
    ['/usr/bin/systemctl', 'start', 'evil.service'],
    ['/usr/bin/systemctl', 'enable', 'ssh'],
    ['/usr/bin/systemctl', 'edit', 'ssh'],
    ['/usr/bin/tail', '-n', '50', '/etc/shadow'],
    ['/usr/bin/journalctl', '--file', '/etc/shadow'],
])
def test_system_abuse_is_denied(argv):
    denied(*argv)


# ── Packages ─────────────────────────────────────────────────────────────────

def test_apt_commands_used_for_updates():
    allowed('/usr/bin/apt-get', '-o', 'Dpkg::Lock::Timeout=120', 'update')
    allowed('/usr/bin/apt-get', '-o', 'Dpkg::Lock::Timeout=120', 'upgrade', '-y')
    keep = ['-o', 'Dpkg::Options::=--force-confdef', '-o', 'Dpkg::Options::=--force-confold']
    allowed('/usr/bin/apt-get', '-o', 'Dpkg::Lock::Timeout=120', *keep, 'upgrade', '-y', '--with-new-pkgs')
    allowed('/usr/bin/apt-get', '-o', 'Dpkg::Lock::Timeout=120', 'install', '-y', 'samba', 'python3-pyotp')
    allowed('/usr/bin/apt-get', 'install', '-y', '--no-install-recommends', 'python3-pyotp')
    allowed('/usr/bin/apt-get', '-o', 'Dpkg::Lock::Timeout=120', 'install', '-f', '-y')
    plan = allowed(
        '/usr/bin/apt-get', '-o', 'Dpkg::Lock::Timeout=120', '--allow-releaseinfo-change',
        '-o', 'Dir::Etc::sourcelist=/var/lib/alvaos/updates/debian-upgrade-0123abcd.list',
        '-o', 'Dir::Etc::sourceparts=-', 'full-upgrade', '-y',
    )
    assert plan.stage == {4: 'apt-sources-option'}


@pytest.mark.parametrize('argv', [
    ['/usr/bin/apt-get', '-o', 'APT::Update::Pre-Invoke::=/bin/sh -c id', 'update'],
    ['/usr/bin/apt-get', '-o', 'Dpkg::Pre-Invoke::=id', 'install', 'x'],
    ['/usr/bin/apt-get', 'install', '-y', '/tmp/evil.deb'],
    ['/usr/bin/apt-get', 'install', '-y', './evil.deb'],
    ['/usr/bin/apt-get', 'source', 'bash'],
    ['/usr/bin/apt-get', '-o', 'Dpkg::Options::=--force-all', 'upgrade', '-y'],
    ['/usr/bin/apt-get', '-o', 'Dpkg::Options::=--pre-invoke=id', 'upgrade', '-y'],
    ['/usr/bin/apt-get', '-o', 'Dir::Etc::sourcelist=/tmp/x.list', 'update'],
    ['/usr/bin/dpkg', '-i', '/tmp/evil.deb'],
    ['/usr/bin/dpkg', '--force-all', '-i', '/var/lib/alvaos/updates/x.deb'],
    ['/usr/bin/dpkg', '-i', '/var/lib/alvaos/updates/../../../tmp/x.deb'],
])
def test_package_abuse_is_denied(argv):
    denied(*argv)


def test_dpkg_never_installs_a_package():
    # a package's own scripts run as root, so a .deb the backend can write is a root shell
    denied('/usr/bin/dpkg', '-i', '/var/lib/alvaos/updates/offline/tool.deb')


# ── Docker ───────────────────────────────────────────────────────────────────

def test_docker_commands_used_by_the_backend():
    allowed('/usr/bin/docker', 'ps', '--format', '{{json .}}', '-a')
    allowed('/usr/bin/docker', 'inspect', 'abc123')
    allowed('/usr/bin/docker', 'image', 'inspect', 'nginx:latest', '--format', '{{json .RepoDigests}}')
    allowed('/usr/bin/docker', 'start', 'jellyfin')
    allowed('/usr/bin/docker', 'stop', '-t', '10', 'jellyfin')
    allowed('/usr/bin/docker', 'rm', '-f', 'jellyfin')
    allowed('/usr/bin/docker', 'logs', '--tail', '100', 'jellyfin')
    allowed('/usr/bin/docker', 'stats', '--no-stream', '--format', '{{json .}}', 'jellyfin')
    allowed('/usr/bin/docker', 'pull', 'ghcr.io/immich-app/immich-server:release')
    allowed('/usr/bin/docker', 'exec', '-u', 'www-data', 'nextcloud', '/bin/sh', '-lc', 'php occ status')


@pytest.mark.parametrize('argv', [
    ['/usr/bin/docker', 'run', '-v', '/:/host', 'alpine'],
    ['/usr/bin/docker', 'run', '--privileged', 'alpine'],
    ['/usr/bin/docker', 'create', 'alpine'],
    ['/usr/bin/docker', 'exec', '--privileged', 'x', '/bin/sh', '-lc', 'id'],
    ['/usr/bin/docker', 'cp', 'x:/etc/shadow', '/etc/shadow'],
    ['/usr/bin/docker', '-H', 'tcp://evil:2375', 'ps'],
    ['/usr/bin/docker', 'plugin', 'install', 'evil'],
])
def test_docker_abuse_is_denied(argv):
    denied(*argv)


def test_compose_only_from_compose_dir():
    plan = allowed('/usr/bin/docker-compose', '-f', '/var/lib/alvaos/compose/alvaos-jellyfin-x.yml',
                   '-p', 'alvaos-jellyfin', 'up', '-d')
    assert plan.stage == {1: 'compose'}
    allowed('/usr/bin/docker-compose', '-f', '/var/lib/alvaos/compose/a.yml', '-p', 'alvaos-a', 'pull')
    denied('/usr/bin/docker-compose', '-f', '/tmp/tmpabc.yml', '-p', 'x', 'up', '-d')
    denied('/usr/bin/docker-compose', '-f', '/var/lib/alvaos/compose/a.yml', '-p', 'x', 'run', 'svc', 'sh')
    denied('/usr/bin/docker-compose', '-f', '/var/lib/alvaos/compose/a.yml', '-p', 'x', 'exec', 'svc', 'sh')


def test_catalog_apps_pass_the_compose_check():
    """Every app in the store must still be installable under the policy."""
    import yaml

    catalog_path = os.path.join(os.path.dirname(__file__), '..', '..', 'apps', 'catalog.json')
    with open(catalog_path, encoding='utf-8') as f:
        catalog = json.load(f)
    for app in catalog.values():
        compose = json.loads(json.dumps(app['docker_compose']).replace('${POOL_PATH}', '/mnt/alvaos/main/apps/x'))
        p.check_compose(yaml.safe_dump(compose).encode())


@pytest.mark.parametrize('service', [
    {'image': 'alpine', 'privileged': True},
    {'image': 'alpine', 'volumes': ['/:/host']},
    {'image': 'alpine', 'volumes': ['/etc:/x:ro']},
    {'image': 'alpine', 'volumes': ['/var/run/docker.sock:/var/run/docker.sock']},
    {'image': 'alpine', 'volumes': ['/var/lib/alvaos:/state']},
    {'image': 'alpine', 'volumes': ['../../../../etc:/x']},
    {'image': 'alpine', 'volumes': [{'type': 'bind', 'source': '/root', 'target': '/x'}]},
    {'image': 'alpine', 'pid': 'host'},
    {'image': 'alpine', 'cap_add': ['SYS_ADMIN']},
    {'image': 'alpine', 'cap_add': ['ALL']},
    {'image': 'alpine', 'devices': ['/dev/sda:/dev/sda']},
    {'image': 'alpine', 'security_opt': ['apparmor:unconfined']},
])
def test_compose_escapes_are_denied(service):
    import yaml

    with pytest.raises(p.PolicyError):
        p.check_compose(yaml.safe_dump({'services': {'x': service}}).encode())


def test_compose_allows_normal_app_settings():
    import yaml

    p.check_compose(yaml.safe_dump({'services': {'jellyfin': {
        'image': 'jellyfin/jellyfin',
        'volumes': ['/mnt/alvaos/main/apps/jellyfin/config:/config', '/mnt/alvaos/main/media:/media:ro', 'cache:/cache'],
        'devices': ['/dev/dri:/dev/dri'],
        'cap_add': ['NET_ADMIN'],
    }}}).encode())


# ── WireGuard ────────────────────────────────────────────────────────────────

def test_wireguard_commands():
    # Only the old buddy tunnel can be taken down (AlvaOS Link replaced it); nothing is brought up any more.
    plan = allowed('/usr/bin/wg-quick', 'down', '/var/lib/alvaos/wireguard/buddy0.conf')
    assert plan.stage == {1: 'wg'}
    denied('/usr/bin/wg-quick', 'up', '/var/lib/alvaos/wireguard/buddy0.conf')
    denied('/usr/bin/wg-quick', 'down', '/tmp/evil.conf')
    denied('/usr/bin/wg-quick', 'down', '/var/lib/alvaos/wireguard/remote0.conf')
    denied('/usr/bin/wg', 'show', 'buddy0')


def test_wg_config_rejects_hooks():
    good = (b'[Interface]\nPrivateKey = abc=\nAddress = 10.0.0.1/24\nListenPort = 51820\n\n'
            b'[Peer]\nPublicKey = def=\nAllowedIPs = 10.0.0.2/32\nEndpoint = 1.2.3.4:51820\n'
            b'PersistentKeepalive = 25\n')
    p.check_wg_config(good)
    for hook in (b'PostUp = id > /tmp/x\n', b'PreUp = id\n', b'PostDown = id\n', b'SaveConfig = true\n'):
        with pytest.raises(p.PolicyError):
            p.check_wg_config(good + hook)


# ── Named operations and environment ─────────────────────────────────────────

def test_sysfs_writes_only_battery_thresholds():
    p.validate_sysfs_write('/sys/class/power_supply/BAT0/charge_control_end_threshold', '80')
    with pytest.raises(p.PolicyError):
        p.validate_sysfs_write('/sys/kernel/uevent_helper', '/tmp/x')
    with pytest.raises(p.PolicyError):
        p.validate_sysfs_write('/sys/class/power_supply/BAT0/charge_control_end_threshold', '80\n')


def test_update_package_must_come_from_cache():
    assert p.validate_update_package('/var/lib/alvaos/updates/alvaos.deb', SYS)
    with pytest.raises(p.PolicyError):
        p.validate_update_package('/tmp/alvaos.deb', SYS)


def test_only_known_environment_is_forwarded():
    assert p.validate_env(['DEBIAN_FRONTEND=noninteractive']) == {'DEBIAN_FRONTEND': 'noninteractive'}
    for bad in ('LD_PRELOAD=/tmp/x.so', 'PATH=/tmp', 'DEBIAN_FRONTEND=readline', 'PYTHONPATH=/tmp'):
        with pytest.raises(p.PolicyError):
            p.validate_env([bad])


def test_smart_self_tests_and_logs():
    allowed('/usr/sbin/smartctl', '-t', 'short', '/dev/sdb')
    allowed('/usr/sbin/smartctl', '-t', 'long', '-d', 'sat', '/dev/sdb')
    allowed('/usr/sbin/smartctl', '-n', 'standby', '-H', '-A', '-l', 'selftest', '-j', '/dev/sdb')
    allowed('/usr/sbin/smartctl', '-n', 'standby', '-H', '-A', '-d', 'sat', '-j', '/dev/sdb')
    # Only the read-only test kinds; no aborting, offline or vendor tests.
    denied('/usr/sbin/smartctl', '-t', 'offline', '/dev/sdb')
    denied('/usr/sbin/smartctl', '-X', '/dev/sdb')
    denied('/usr/sbin/smartctl', '-t', '/dev/sdb')
    denied('/usr/sbin/smartctl', '-l', 'error', '-s', 'off', '/dev/sdb')
    denied('/usr/sbin/smartctl', '-n', 'never', '-H', '/dev/sdb')
    denied('/usr/sbin/smartctl', '-t', 'short', '/etc/passwd')


def test_a_pool_member_can_only_grow_to_its_disk():
    allowed('/usr/bin/btrfs', 'filesystem', 'resize', '2:max', '/mnt/alvaos/main')
    denied('/usr/bin/btrfs', 'filesystem', 'resize', 'max', '/mnt/alvaos/main')
    denied('/usr/bin/btrfs', 'filesystem', 'resize', '2:-100g', '/mnt/alvaos/main')
    denied('/usr/bin/btrfs', 'filesystem', 'resize', '2:10g', '/mnt/alvaos/main')
    denied('/usr/bin/btrfs', 'filesystem', 'resize', '2:max', '/')
    denied('/usr/bin/btrfs', 'filesystem', 'resize', '2:max', '/etc')


def test_restore_points_can_be_listed_and_copied_from():
    fmt = p.FIND_LIST_FORMAT
    allowed('/usr/bin/find', '/mnt/alvaos/main/.alvaos-snapshots/media/x', '-mindepth', '1', '-maxdepth', '1',
            '-printf', fmt)
    allowed('/usr/bin/cp', '-a', '--reflink=auto', '--no-clobber', '--',
            '/mnt/alvaos/main/.alvaos-snapshots/media/x/a.jpg', '/mnt/alvaos/main/media/a.jpg')


@pytest.mark.parametrize("argv", [
    ['/usr/bin/find', '/etc', '-mindepth', '1', '-maxdepth', '1', '-printf', p.FIND_LIST_FORMAT],
    ['/usr/bin/find', '/mnt/alvaos/main', '-delete'],
    ['/usr/bin/find', '/mnt/alvaos/main', '-exec', 'sh', '{}', ';'],
    ['/usr/bin/find', '/mnt/alvaos/main', '-mindepth', '1', '-maxdepth', '1', '-printf', '%p'],
    ['/usr/bin/cp', '-a', '--reflink=auto', '--no-clobber', '--', '/etc/shadow', '/mnt/alvaos/main/x'],
    ['/usr/bin/cp', '-a', '--reflink=auto', '--no-clobber', '--', '/mnt/alvaos/main/x', '/etc/cron.d/x'],
    ['/usr/bin/cp', '-a', '--reflink=auto', '--', '/mnt/alvaos/main/x', '/mnt/alvaos/main/y'],
    ['/usr/bin/cp', '-a', '--reflink=auto', '--no-clobber', '--', '/mnt/alvaos/main/../../etc/x', '/mnt/alvaos/main/y'],
])
def test_listing_and_copying_stay_in_the_data_directories(argv):
    denied(*argv)


def test_degraded_mount_and_soft_conversion():
    pool_mount('/usr/bin/mount', '-o', 'degraded', '-U', '12345678-1234-1234-1234-123456789abc', '/mnt/alvaos/main')
    denied('/usr/bin/mount', '-o', 'degraded,rw', '-U', '12345678-1234-1234-1234-123456789abc', '/mnt/alvaos/main')
    denied('/usr/bin/mount', '-o', 'degraded', '-U', '12345678-1234-1234-1234-123456789abc', '/etc')
    allowed('/usr/bin/btrfs', 'balance', 'start', '-dconvert=raid1,soft', '-mconvert=raid1,soft', '/mnt/alvaos/main')
    denied('/usr/bin/btrfs', 'balance', 'start', '-dconvert=raid1,soft,limit=1', '/mnt/alvaos/main')


def test_files_app_service_can_be_switched_and_nothing_else():
    for args in (("enable", "--now"), ("disable", "--now"), ("is-enabled",), ("is-active",)):
        allowed('/usr/bin/systemctl', *args, 'alvaos-files.service')
    denied('/usr/bin/systemctl', 'enable', '--now', 'ssh.service')
    denied('/usr/bin/systemctl', 'disable', '--now', 'alvaos.service')


def test_backup_transfers_give_way_to_people():
    assert allowed('/usr/bin/btrfs', 'send', '/mnt/alvaos/main/.alvaos-buddy-media-1').background
    assert allowed('/usr/bin/btrfs', 'receive', '/mnt/alvaos/main/restore').background
    assert not allowed('/usr/bin/btrfs', 'subvolume', 'show', '/').background


def test_big_numbers_for_uploads_over_ten_gigabytes():
    assert p._int_arg("53687091200", 0, 10**15) == "53687091200"     # 50 GB offset
    with pytest.raises(p.PolicyError):
        p._int_arg("12345678901234567", 0, 10**17)                    # more than 16 digits


def test_backup_disk_copies_are_allowed():
    allowed('/usr/bin/btrfs', 'send', '-p', '/mnt/alvaos/main/.alvaos-snapshots/x/a', '/mnt/alvaos/main/.alvaos-snapshots/x/b')
    assert allowed('/usr/bin/btrfs', 'receive', '/mnt/alvaos/usb/.alvaos-copies/main__Family').background
    pool_mount('/usr/bin/mount', '-U', '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0', '/mnt/alvaos/usb')
    allowed('/usr/bin/umount', '/mnt/alvaos/usb')
    allowed('/usr/bin/btrfs', 'subvolume', 'delete', '/mnt/alvaos/usb/.alvaos-copies/main__Family/a')
    denied('/usr/bin/btrfs', 'receive', '/etc')


# ── Virtual machines ─────────────────────────────────────────────────────────

def test_virtual_machine_units_can_be_started_stopped_and_enabled_by_id_only():
    unit = 'alvaos-vm@0a1b2c3d.service'
    for action in (('start',), ('stop',), ('restart',), ('enable',), ('disable',), ('is-enabled',),
                   ('kill', '--signal=SIGKILL')):
        allowed('/usr/bin/systemctl', *action, unit)
    allowed('/usr/bin/systemctl', 'is-active', unit)
    for bad in ('alvaos-vm@../x.service', 'alvaos-vm@0a1b2c3.service', 'alvaos-vm@0A1B2C3D.service',
                'alvaos-vm@0a1b2c3d.service.evil', 'ssh.service', 'alvaos-vm@.service'):
        denied('/usr/bin/systemctl', 'start', bad)
    denied('/usr/bin/systemctl', 'kill', '--signal=SIGKILL', 'ssh.service')
    denied('/usr/bin/systemctl', 'kill', '--kill-whom=all', unit)
    denied('/usr/bin/systemctl', 'edit', unit)
    denied('/usr/bin/systemctl', 'set-property', unit, 'CPUQuota=1%')


def test_the_share_sections_alvaos_writes_pass_the_smb_conf_check():
    # A writable share gets the trash (vfs objects = recycle): creating shares
    # failed on real machines because the check refused that line.
    from shares_manager import render_smb_share_config
    for read_only, guest, perms in ((False, False, {}), (False, False, {'anna': 'write', 'tim': 'read'}),
                                    (True, True, {'anna': 'read'}), (False, True, {})):
        section = render_smb_share_config('Family', '/mnt/alvaos/main/Family', read_only, guest, perms).encode()
        p.check_smb_conf(DEBIAN_SMB_CONF + section, DEBIAN_SMB_CONF)
    for bad in (b'[x]\n vfs objects = /tmp/evil.so\n', b'[x]\n vfs objects = recycle full_audit\n'):
        with pytest.raises(p.PolicyError):
            p.check_smb_conf(DEBIAN_SMB_CONF + bad, DEBIAN_SMB_CONF)


# ── Escapes found in the security review ─────────────────────────────────────

def test_btrfs_receive_and_default_follow_symlinks_to_the_real_target():
    # The backend can make a symlink under its own data directory. btrfs follows it,
    # so the check must look where the target really is, not at the string.
    links = {'/var/lib/alvaos/restore': '/etc'}
    system = FakeSystem(links=links)
    denied('/usr/bin/btrfs', 'receive', '/var/lib/alvaos/restore', system=system)
    denied('/usr/bin/btrfs', 'receive', '-f', '/var/lib/alvaos/x.stream', '/var/lib/alvaos/restore', system=system)
    denied('/usr/bin/btrfs', 'subvolume', 'set-default', '256', '/var/lib/alvaos/restore', system=system)


def test_mount_by_uuid_never_takes_the_system_disk():
    # The UUID is only a name; the device it points to decides. Mounting the
    # system disk under /mnt/alvaos would let the backend read its files.
    uuid = '0b6c7d3e-1234-4d5e-8f90-abcdef012345'
    system = FakeSystem(links={f'/dev/disk/by-uuid/{uuid}': '/dev/sda2'}, system_disks=('sda',))
    denied('/usr/bin/mount', '-U', uuid, '/mnt/alvaos/main', system=system)
    pool = FakeSystem(links={f'/dev/disk/by-uuid/{uuid}': '/dev/sdb1'}, system_disks=('sda',))
    pool_mount('/usr/bin/mount', '-U', uuid, '/mnt/alvaos/main', system=pool)


def test_samba_wins_hook_runs_a_program_and_is_denied():
    with pytest.raises(p.PolicyError):
        p.check_smb_conf(b'[media]\n    path = /mnt/alvaos/main/media\n    wins hook = /var/lib/alvaos/evil.sh\n')


@pytest.mark.parametrize('service', [
    {'image': 'alpine', 'devices': ['/dev/dri/../sda:/dev/sda']},
    {'image': 'alpine', 'network_mode': 'host'},
    {'image': 'alpine', 'device_cgroup_rules': ['b 8:0 rwm']},
    {'image': 'alpine', 'env_file': '/etc/shadow'},
    {'image': 'alpine', 'build': {'context': '/'}},
    {'image': 'alpine', 'extends': {'file': '/etc/evil.yml', 'service': 'x'}},
    {'image': 'alpine', 'secrets': ['host_shadow']},
])
def test_compose_host_access_through_other_keys_is_denied(service):
    import yaml

    with pytest.raises(p.PolicyError):
        p.check_compose(yaml.safe_dump({'services': {'x': service}}).encode())


def test_compose_include_and_top_level_secrets_are_denied():
    import yaml

    base = {'services': {'x': {'image': 'alpine'}}}
    for extra in ({'include': ['/root/evil.yml']}, {'secrets': {'shadow': {'file': '/etc/shadow'}}}):
        with pytest.raises(p.PolicyError):
            p.check_compose(yaml.safe_dump({**base, **extra}).encode())


def test_apt_purge_only_the_leftovers_of_a_refused_nvidia_install():
    allowed('/usr/bin/apt-get', '-y', 'purge', 'nvidia-legacy-check', 'glx-alternative-nvidia', 'nvidia-support')
    denied('/usr/bin/apt-get', '-y', 'purge', 'openssh-server')
    denied('/usr/bin/apt-get', '-y', 'purge', 'alvaos-system')
    denied('/usr/bin/apt-get', '-y', 'purge')


@pytest.mark.parametrize('volume', ['/:/h', '/var:/h', '/var/lib:/h', '/opt:/h', '/tmp:/h', '/etc:/h', './x:/h'])
def test_compose_bind_mounts_only_come_from_data_folders(volume):
    with pytest.raises(p.PolicyError):
        p.check_compose(f'services:\n  a:\n    image: x\n    volumes: ["{volume}"]\n'.encode(), lambda x: x)


def test_compose_bind_mounts_need_a_mounted_pool_for_the_helper():
    text = b'services:\n  a:\n    image: x\n    volumes: ["/mnt/alvaos/main/a:/h"]\n'
    p.check_compose(text, lambda x: x, mounted=lambda pool: pool == '/mnt/alvaos/main')
    with pytest.raises(p.PolicyError):
        p.check_compose(text, lambda x: x, mounted=lambda pool: False)


@pytest.mark.parametrize('text', [
    'services:\n  a:\n    image: x\n    post_start: [{command: id, privileged: true}]\n',
    'services:\n  a:\n    image: x\n    use_api_socket: true\n',
    'services:\n  a:\n    image: x\n    volumes: ["v:/h"]\nvolumes:\n  v: {driver_opts: {o: bind, device: etc}}\n',
])
def test_compose_newer_keys_and_relative_volume_devices_are_denied(text):
    with pytest.raises(p.PolicyError):
        p.check_compose(text.encode(), lambda x: x)


@pytest.mark.parametrize('evil', [
    b'[x]\n   root pre exec = /bin/sh\n', b'[x]\n   roo t pree xec = /bin/sh\n',
    b'[x]\n   vfs object = /mnt/alvaos/main/evil\n', b'[global]\n   passdb backend = /mnt/alvaos/main/evil.so\n',
    b'[x]\n   comment = a \\\n',
])
def test_smb_conf_takes_only_alvaos_settings_however_they_are_spelled(evil):
    with pytest.raises(p.PolicyError):
        smb_plan().stdin_check(DEBIAN_SMB_CONF + evil)


@pytest.mark.parametrize('line', [
    b'/mnt/alvaos/main/a *(rw,no_root_\\\nsquash)\n', b'/mnt/alvaos/main/a *(rw,all_squash,anonuid=0)\n',
    b'"/mnt/alvaos/main/a b/../../../../etc" *(rw)\n',
])
def test_exports_cannot_be_disguised(line):
    with pytest.raises(p.PolicyError):
        p.check_exports(line, b'', lambda x: x)


def test_password_hashes_cannot_be_asked_for():
    denied('/usr/bin/getent', 'shadow')
    denied('/usr/bin/getent', 'gshadow', 'root')


def test_a_stream_is_only_received_where_setuid_does_not_work():
    class Unmounted(FakeSystem):
        def is_mounted(self, path):
            return False

    denied('/usr/bin/btrfs', 'receive', '/var/lib/alvaos/x')
    denied('/usr/bin/btrfs', 'receive', '/srv/x')
    denied('/usr/bin/btrfs', 'receive', '/mnt/alvaos/notapool', system=Unmounted())
