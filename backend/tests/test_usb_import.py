"""Importing photos from a card or USB drive (backend/usb_import.py) and the helper's mount rule."""

import io
import json
import os
import shutil

import pytest

import files_manager
import files_ops
import priv_policy as p
import usb_import as u
from fakes import FakeSystem


class CardSystem(FakeSystem):
    def __init__(self, removable=('sdb1', 'mmcblk1p1'), **kw):
        super().__init__(**kw)
        self._removable = set(removable)

    def removable(self, name):
        return name in self._removable


# ── The helper's mount rule ──────────────────────────────────────────────

def mount(system, fs='vfat', dev='/dev/sdb1', target='/mnt/alvaos-import/sdb1'):
    return p.validate(['/usr/bin/mount', '-r', '-t', fs, dev, target], system)


def test_the_helper_sets_the_options_itself():
    plan = mount(CardSystem())
    assert plan.argv[1:] == ['-t', 'vfat', '-o', 'ro,nosuid,nodev,noexec,uid=998,gid=998,umask=0077',
                             '/dev/sdb1', '/mnt/alvaos-import/sdb1']
    assert plan.make_dirs == ['/mnt/alvaos-import', '/mnt/alvaos-import/sdb1']
    assert mount(CardSystem(), fs='ext4').argv[4] == 'ro,nosuid,nodev,noexec,noload'


@pytest.mark.parametrize('kwargs, system', [
    ({'dev': '/dev/sda1'}, CardSystem(removable=('sda1',))),                      # the system disk
    ({'dev': '/dev/sdc1'}, CardSystem()),                                         # an internal disk
    ({}, CardSystem(busy={'sdb1': 'part of a mounted Btrfs pool'})),              # in a pool
    ({}, CardSystem(busy={'sdb1': 'mounted at /srv'})),
    ({'fs': 'btrfs'}, CardSystem()),
    ({'fs': 'auto'}, CardSystem()),
    ({'target': '/mnt/alvaos/main'}, CardSystem()),
    ({'target': '/mnt/alvaos-import/../../etc'}, CardSystem()),
    ({'target': '/etc'}, CardSystem()),
    ({'dev': '/dev/../etc/passwd'}, CardSystem()),
])
def test_refused_mounts(kwargs, system):
    with pytest.raises(p.PolicyError):
        mount(system, **kwargs)


@pytest.mark.parametrize('args', [
    ['-o', 'rw', '-t', 'vfat', '/dev/sdb1', '/mnt/alvaos-import/sdb1'],
    ['-r', '-t', 'vfat', '/dev/sdb1', '/mnt/alvaos-import/sdb1', '-o', 'exec'],
])
def test_no_other_options(args):
    with pytest.raises(p.PolicyError):
        p.validate(['/usr/bin/mount', *args], CardSystem())


def test_removable_reads_sysfs(tmp_path):
    system = p.System()
    system.sys_block = str(tmp_path / 'class')
    os.makedirs(tmp_path / 'class')
    usb = tmp_path / 'devices/pci0/usb2/2-1/host6/block/sdb/sdb1'
    sata = tmp_path / 'devices/pci0/ata1/host0/block/sdc/sdc1'
    for node in (usb, sata):
        node.mkdir(parents=True)
        os.symlink(node, tmp_path / 'class' / node.name)
    for name, kind in (('mmcblk0', 'MMC'), ('mmcblk1', 'SD')):
        (tmp_path / 'class' / name / 'device').mkdir(parents=True)
        (tmp_path / 'class' / name / 'device' / 'type').write_text(kind + '\n')
        (tmp_path / 'class' / f'{name}p1').mkdir()
    assert system.removable('sdb1') and system.removable('mmcblk1p1')
    assert not system.removable('sdc1')
    assert not system.removable('mmcblk0p1')   # built-in eMMC
    assert not system.removable('nope')


# ── Which drives are offered ─────────────────────────────────────────────

def part(name, **kw):
    return {'name': name, 'type': 'part', 'size': 64 * 10**9, 'fstype': 'exfat', 'uuid': f'u-{name}',
            'label': None, 'mountpoint': None, **kw}


def disk(name, *parts, **kw):
    return {'name': name, 'type': 'disk', 'size': 64 * 10**9, 'fstype': None, 'model': 'SD Card Reader',
            'children': list(parts), **kw}


def importer(tmp_path, drives, pools=None, **kw):
    return u.UsbImport(lambda *a, **k: (None, 'no'), lambda: pools or {}, dict,
                       system=CardSystem(), lsblk=lambda: drives, settings_path=str(tmp_path / 's.json'), **kw)


def test_a_camera_card_is_offered(tmp_path):
    found = importer(tmp_path, [disk('sdb', part('sdb1', label='EOS'))]).volumes()
    assert [(v['id'], v['kind'], v['driver'], v['label']) for v in found] == [('sdb1', 'SD card', 'exfat', 'EOS')]


@pytest.mark.parametrize('drive, pools', [
    (disk('sda', part('sda1')), None),                                                  # system disk
    (disk('sdb', part('sdb1', fstype='btrfs')), None),                                  # a NAS disk
    (disk('sdb', part('sdb1'), part('sdb2', fstype='btrfs')), None),                    # ... next to it
    (disk('sdb', part('sdb1', uuid='abc')), {'abc': {}}),                               # pool member
    (disk('sdb', part('sdb1'), part('sdb2', mountpoint='/srv')), None),                 # in use
    (disk('sdb', part('sdb1', fstype='swap')), None),
    (disk('sdb', part('sdb1', fstype='crypto_LUKS')), None),
    (disk('sdb', part('sdb1', children=[{'name': 'md0', 'type': 'raid1'}])), None),
    (disk('sdc', part('sdc1')), None),                                                  # not removable
    (disk('sdb', part('sdb1', size=50 * 10**6)), None),                                 # boot partition
    (disk('sdb', part('sdb1', fstype='iso9660')), None),
    (disk('sdb'), None),                                                                # empty reader
])
def test_never_offered(tmp_path, drive, pools):
    assert importer(tmp_path, [drive], pools).volumes() == []


def test_nothing_without_a_click(tmp_path):
    ran = []
    imp = importer(tmp_path, [disk('sdb', part('sdb1'))])
    imp.run = lambda *a, **k: ran.append(a) or (None, 'no')
    imp.status('tim')
    assert ran == [] and imp.start('tim') == 'Look at the drive first.' and ran == []


# ── Names from the card ──────────────────────────────────────────────────

@pytest.mark.parametrize('name, want', [
    ('../../etc/passwd', '_.._etc_passwd'), ('.htaccess', 'htaccess'), ('a\nb.jpg', 'a_b.jpg'),
    ('\u202egpj.exe', '_gpj.exe'), ('...', 'file'), ('bad\udcff.jpg', 'bad_.jpg'),
])
def test_names_are_cleaned(name, want):
    got = u.clean_name(name)
    assert '/' not in got and not got.startswith('.')
    assert got == want or (name.startswith('bad') and got.endswith('.jpg'))


def test_long_names_are_cut():
    assert len(u.clean_name('ü' * 400 + '.jpg').encode()) <= 200


def test_links_on_the_card_are_not_followed(tmp_path):
    secret = tmp_path / 'secret.jpg'
    secret.write_bytes(b'secret')
    card = tmp_path / 'card'
    (card / 'DCIM').mkdir(parents=True)
    (card / 'DCIM' / 'a.jpg').write_bytes(b'a')
    os.symlink(secret, card / 'DCIM' / 'link.jpg')
    os.symlink(tmp_path, card / 'loop')
    os.mkfifo(card / 'DCIM' / 'pipe.jpg')
    (card / '.Trashes').mkdir()
    (card / '.Trashes' / 'old.jpg').write_bytes(b'x')
    assert [f[0] for f in u.walk_card(str(card))] == ['DCIM/a.jpg']
    with pytest.raises(OSError):
        u.CardReader(str(card / 'DCIM' / 'link.jpg'))


# ── A whole import, with the real file operations on temporary folders ──

@pytest.fixture
def nas(tmp_path, monkeypatch):
    share = tmp_path / 'pool' / 'Family'
    share.mkdir(parents=True)
    card = tmp_path / 'card'
    (card / 'DCIM' / '100').mkdir(parents=True)
    root = str(tmp_path / 'pool')
    ops = {
        'files-tree': lambda a: files_ops.tree(a[0], root),
        'files-mkdir': lambda a: files_ops.make_dir(a[0], a[1], root),
        'files-part-abort': lambda a: files_ops.part_abort(a[0], a[1], root),
        'files-part-finish-dated': lambda a: files_ops.part_finish(a[0], a[1], int(a[2]), root, mtime=int(a[3])),
    }

    def run_helper(args, timeout=600, user=None):
        try:
            return ops[args[0]](args[1:]) or {}, ''
        except (files_ops.FileOpError, OSError) as e:
            return None, str(e)

    def pipe_helper(args, stream, chunk=1024 * 1024, user=None):
        data = io.BytesIO()
        try:
            shutil.copyfileobj(stream, data, chunk)
        except OSError:
            pass
        data.seek(0)
        try:
            return {'size': files_ops.part_write(args[1], args[2], 0, data, root)}, ''
        except (files_ops.FileOpError, OSError) as e:
            return None, str(e)

    monkeypatch.setattr(files_manager, 'run_helper', run_helper)
    monkeypatch.setattr(files_manager, 'pipe_helper', pipe_helper)
    monkeypatch.setattr(files_manager, 'list_entries',
                        lambda path, user=None: (files_ops.list_dir(path, root), ''))
    monkeypatch.setattr(files_manager, 'open_stream',
                        lambda path, *a, **k: (iter([open(path, 'rb').read()]), ''))

    class Done:
        returncode = 0

    ran = []
    plugged = {'sdb1': True}

    def run(cmd, timeout=30):
        ran.append(cmd)
        return Done(), None

    imp = u.UsbImport(run, dict, lambda: {'1': {'name': 'Family', 'path': str(share)}},
                      system=CardSystem(), lsblk=lambda: [disk('sdb', part('sdb1'))] if plugged['sdb1'] else [],
                      settings_path=str(tmp_path / 's.json'), mount_base=str(tmp_path / 'mnt'),
                      device_exists=lambda name: plugged['sdb1'], free_bytes=lambda path: 10**12)
    # "Mounting" shows the card folder at the mount point.
    (tmp_path / 'mnt').mkdir()
    os.symlink(card, tmp_path / 'mnt' / 'sdb1')
    assert imp.set_destination('tim', 'share:Family') == ''
    return imp, card, share, ran, plugged


def finish(imp):
    imp.thread.join(timeout=30)
    return imp.status('tim')['run']


def files_below(path):
    return sorted(str(f.relative_to(path)) for f in path.rglob('*') if f.is_file())


def test_only_new_files_are_copied_and_nothing_is_overwritten(nas):
    imp, card, share, ran, _ = nas
    photos = share / 'Photos'
    (photos / 'old').mkdir(parents=True)
    (photos / 'old' / 'renamed.jpg').write_bytes(b'same picture')
    month = photos / '2024' / '2024-07'
    month.mkdir(parents=True)
    (month / 'IMG_1.jpg').write_bytes(b'another one!')
    dcim = card / 'DCIM' / '100'
    for name, data in (('IMG_0.jpg', b'same picture'), ('IMG_1.jpg', b'brand new one'),
                       ('IMG_2.mp4', b'a video'), ('copy.mp4', b'a video'), ('notes.txt', b'no')):
        (dcim / name).write_bytes(data)
        os.utime(dcim / name, (1720000000, 1720000000))
    before = {f: f.read_bytes() for f in card.rglob('*') if f.is_file()}

    assert imp.scan('tim', 'sdb1') == ''
    ready = finish(imp)
    assert (ready['phase'], ready['new'], ready['already']) == ('ready', 2, 2)
    assert files_below(photos) == ['2024/2024-07/IMG_1.jpg', 'old/renamed.jpg']   # looking copies nothing

    assert imp.start('tim') == ''
    done = finish(imp)
    assert (done['phase'], done['done'], done['failed'], done['unplug']) == ('done', 2, [], True)
    assert (month / 'IMG_1.jpg').read_bytes() == b'another one!'
    assert (month / 'IMG_1 (2).jpg').read_bytes() == b'brand new one'
    assert int((month / 'IMG_1 (2).jpg').stat().st_mtime) == 1720000000
    assert len(files_below(photos)) == 4 and not list(share.rglob('*.part'))
    assert {f: f.read_bytes() for f in card.rglob('*') if f.is_file()} == before
    assert [c[0].rsplit('/', 1)[-1] for c in ran] == ['mount', 'umount', 'mount', 'umount']
    # A second look finds nothing new.
    imp.scan('tim', 'sdb1')
    assert finish(imp)['new'] == 0


def test_pulled_out_card_stops_cleanly(nas, monkeypatch):
    imp, card, share, _, plugged = nas
    for i in range(3):
        (card / f'{i}.jpg').write_bytes(bytes([i]) * (10 + i))
    imp.scan('tim', 'sdb1')
    finish(imp)
    real = files_manager.pipe_helper

    def yank(args, stream, *a, **k):
        plugged['sdb1'] = False
        stream.failed = True
        return real(args, io.BytesIO(b'half'), *a, **k)

    monkeypatch.setattr(files_manager, 'pipe_helper', yank)
    imp.start('tim')
    run = finish(imp)
    assert run['phase'] == 'stopped' and 'pulled out' in run['message'] and run['done'] == 0
    assert files_below(share) == []


def test_full_target(nas):
    imp, card, share, _, _ = nas
    (card / 'a.jpg').write_bytes(b'abc')
    imp.free_bytes = lambda path: 10
    imp.scan('tim', 'sdb1')
    assert finish(imp)['enough_room'] is False
    assert imp.start('tim') == 'There is not enough room in that folder.'
    imp.free_bytes = lambda path: 10**12
    imp.scan('tim', 'sdb1')
    finish(imp)
    imp.free_bytes = lambda path: 10
    imp.start('tim')
    run = finish(imp)
    assert run['phase'] == 'stopped' and 'full' in run['message']


def test_a_chosen_folder_that_is_gone_is_not_replaced(nas):
    imp = nas[0]
    with open(imp.settings_path, 'w') as f:
        json.dump({'destination': 'share:Gone'}, f)
    assert imp.destination('tim') is None
    assert imp.scan('tim', 'sdb1') == 'Choose the folder for the photos first.'
    assert imp.set_destination('tim', 'share:Nope')
