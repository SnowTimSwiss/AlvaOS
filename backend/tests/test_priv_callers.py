"""What the backend itself asks of the privilege helper must pass its rules.

Each test takes what a real caller writes or runs and hands it to the policy, so a
tightened rule cannot quietly break a normal function."""

import json
import os
from types import SimpleNamespace

import pytest
import yaml

import api_system
import gpu_manager
import priv_policy as p
import shares_manager
from app_store import AppStore
from fakes import FakeSystem
from update_manager import UpdateManager

DEBIAN_SMB = """[global]
   workgroup = WORKGROUP
   log file = /var/log/samba/log.%m
   server role = standalone server
   panic action = /usr/share/samba/panic-action %d
[homes]
   comment = Home Directories
   browseable = no
[printers]
   path = /var/tmp
   printable = yes
"""


@pytest.fixture
def samba(monkeypatch):
    """shares_manager against an smb.conf in memory; every write goes through the policy."""
    conf = {'text': DEBIAN_SMB}

    def check(content):
        system = FakeSystem(files={'/etc/samba/smb.conf': conf['text'].encode()})
        p.validate(['/usr/bin/tee', '/etc/samba/smb.conf'], system).stdin_check(content.encode())
        conf['text'] = content

    class Tee:
        returncode = 0

        def __init__(self, cmd, **kwargs):
            pass

        def communicate(self, input=None, timeout=None):
            check(input)
            return '', ''

    monkeypatch.setattr(shares_manager.platform, 'system', lambda: 'Linux')
    monkeypatch.setattr(shares_manager.os.path, 'exists', lambda path: True)
    monkeypatch.setattr(shares_manager.subprocess, 'Popen', Tee)
    monkeypatch.setattr(shares_manager, 'run_sudo_command',
                        lambda cmd, **kw: (SimpleNamespace(stdout=conf['text'], returncode=0), None))
    conf['check'] = check
    return conf


def test_every_share_the_nas_writes_is_still_allowed(samba):
    shares_manager.ensure_samba_global_settings(True)
    shares_manager.disable_samba_homes_share()
    for name, args in {'family': (False, False, {'anna': 'write', 'ben': 'read'}),
                       'public': (False, True, {}), 'docs': (True, False, {}),
                       'mixed': (True, True, {'anna': 'write', 'ben': 'read'})}.items():
        section = shares_manager.render_smb_share_config(name, f'/mnt/alvaos/main/{name}', *args)
        samba['check'](samba['text'] + section)
    shares_manager.update_samba_share_section(
        'family', shares_manager.render_smb_share_config('family', '/mnt/alvaos/main/family', False, False, {}))
    assert 'recycle:repository' in samba['text'] and 'path = /mnt/alvaos/main/family' in samba['text']
    # A line an administrator added by hand stays, also though AlvaOS would never write it.
    samba['text'] += '\n[own]\n   path = /mnt/alvaos/main/own\n   inherit acls = yes\n'
    shares_manager.update_samba_share_section(
        'docs', shares_manager.render_smb_share_config('docs', '/mnt/alvaos/main/docs', True, False, {}))


@pytest.mark.parametrize('hosts,read_only', [('*', False), ('192.168.1.0/24 10.0.0.5', True), ('nas.local', False)])
def test_every_export_the_nas_writes_is_still_allowed(hosts, read_only):
    content = shares_manager.render_nfs_export('media', '/mnt/alvaos/main/media', hosts, read_only)
    p.check_exports(content.encode(), b'', lambda x: x)


@pytest.mark.parametrize('codename', ['trixie', 'forky'])
def test_the_debian_sources_of_an_upgrade_are_still_allowed(codename):
    p.check_apt_sources(UpdateManager._build_debian_sources(None, codename).encode())


def test_the_ssh_settings_are_still_allowed():
    for enabled, port, password in ((True, 22, True), (True, 2222, False), (False, 22, False)):
        p.check_sshd_dropin(api_system._ssh_config(enabled, port, password).encode())


def test_the_nvidia_source_is_still_allowed():
    p.check_nvidia_source(gpu_manager.NVIDIA_SOURCE.encode())


with open(os.path.join(os.path.dirname(__file__), '..', '..', 'apps', 'catalog.json')) as f:
    _catalog = json.load(f)
CATALOG = _catalog.get('apps', _catalog)
APPS = list(CATALOG.values()) if isinstance(CATALOG, dict) else CATALOG


@pytest.mark.parametrize('app', APPS, ids=lambda a: str(a.get('id') or a.get('name')))
def test_every_app_of_the_store_still_starts(app):
    env = {}
    for service in app['docker_compose']['services'].values():
        items = service.get('environment') or {}
        for item in items if isinstance(items, list) else [f'{k}={v}' for k, v in items.items()]:
            key, _, value = str(item).partition('=')
            if str(value).strip().upper() in AppStore.PLACEHOLDER_SECRETS:
                env[key] = 'chosen-by-the-owner'
    config = AppStore._build_compose_config(AppStore.__new__(AppStore), app, environment_vars=env)
    text = yaml.safe_dump(config).replace('${POOL_PATH}', '/mnt/alvaos/main/apps/x')
    p.check_compose(text.encode(), lambda x: x, mounted=lambda pool: pool == '/mnt/alvaos/main')


def test_an_older_custom_app_can_still_be_stopped_and_removed():
    old = b'services:\n  a:\n    image: x\n    volumes: ["/var/data:/d"]\n'
    with pytest.raises(p.PolicyError):
        p.check_compose(old, lambda x: x)
    p.check_compose(old, lambda x: x, binds=False)
    with pytest.raises(p.PolicyError):          # everything else is still checked
        p.check_compose(b'services:\n  a:\n    image: x\n    privileged: true\n', binds=False)


@pytest.mark.parametrize('argv', [
    # storage_manager, api_storage, backup_copy
    ['/usr/bin/mount', '-U', '0b6c7d3e-1234-4d5e-8f90-abcdef012345', '/mnt/alvaos/main'],
    ['/usr/bin/mount', '-o', 'degraded', '-U', '0b6c7d3e-1234-4d5e-8f90-abcdef012345', '/mnt/alvaos/main'],
    ['/usr/bin/mount', '/dev/sdb', '/mnt/alvaos/main'],
    # update_manager's look at a USB stick
    ['/usr/bin/mount', '-o', 'ro', '/dev/sdb1', '/run/alvaos-scan/sdb1'],
    # gpu_manager
    ['/usr/bin/dpkg', '--configure', '-a'],
    ['/usr/bin/apt-get', '-y', 'install', '--no-install-recommends', 'qemu-system-x86'],
    # backup_copy, buddy restore, restore points
    ['/usr/bin/btrfs', 'receive', '/mnt/alvaos/usb/.alvaos-copies/main__Family'],
    ['/usr/bin/btrfs', 'receive', '/mnt/alvaos/main'],
    ['/usr/bin/btrfs', 'receive', '-f', '/var/lib/alvaos/x.stream', '/mnt/alvaos/main/.alvaos-snapshots/m'],
])
def test_the_commands_the_backend_runs_are_still_allowed(argv):
    p.validate(argv, FakeSystem())


def test_only_stopping_skips_the_folder_rule(tmp_path, monkeypatch):
    """A service called "down" must not switch the folder check off for `up`."""
    from importlib.machinery import SourceFileLoader
    from importlib.util import module_from_spec, spec_from_loader
    loader = SourceFileLoader('alvaos_priv_cli', os.path.join(os.path.dirname(__file__), '..', 'alvaos-priv'))
    helper = module_from_spec(spec_from_loader(loader.name, loader))
    loader.exec_module(helper)
    compose = tmp_path / 'x.yml'
    compose.write_text('services:\n  down:\n    image: x\n    volumes: ["/etc:/d"]\n')
    monkeypatch.setattr(helper.policy, 'STAGING_DIR', str(tmp_path / 'stage'))
    monkeypatch.setattr(helper, '_stage_copy',
                        lambda original, base, root, **kw: os.makedirs(root, exist_ok=True) or original)

    def run(*action):
        helper.stage_files(p.Plan(argv=['docker-compose', '-f', str(compose), '-p', 'down', *action],
                                  stage={1: 'compose'}), [])

    run('down')
    with pytest.raises(p.PolicyError):
        run('up', '-d')


def _with_folder(folder):
    return f'services:\n  a:\n    image: x\n    volumes: ["{folder}:/d"]\n'.encode()


@pytest.mark.parametrize('folder', ['/srv/media', '/srv', '/media/disk/films', '/mnt/other', '/mnt/alvaos',
                                    '/mnt/alvaos/main/apps/x'])
def test_folders_people_used_in_their_own_compose_files_stay_usable(folder):
    p.check_compose(_with_folder(folder), lambda x: x, mounted=lambda pool: True)


@pytest.mark.parametrize('folder', ['/', '/var', '/var/lib', '/var/lib/alvaos', '/opt', '/opt/data', '/etc/localtime',
                                    '/tmp/x', '/home/anna', '/run/docker.sock', '/srvx'])
def test_refused_folders_are_named_with_what_is_allowed(folder):
    with pytest.raises(p.PolicyError, match='/mnt, /media or /srv. This one is refused: ' + folder):
        p.check_compose(_with_folder(folder), lambda x: x, mounted=lambda pool: True)


def test_an_update_that_is_refused_stops_nothing(monkeypatch, tmp_path):
    """The rule is checked on `pull`, the first step: `up` is never reached."""
    import docker_manager
    ran = []

    def run(cmd, **kwargs):
        ran.append(cmd[-1])
        return SimpleNamespace(returncode=126, stdout='', stderr='alvaos-priv: denied: refused: /var/data')

    monkeypatch.setattr(docker_manager, 'write_compose_file', lambda text, name: str(tmp_path / 'x.yml'))
    monkeypatch.setattr(docker_manager.subprocess, 'run', run)
    manager = docker_manager.DockerManager.__new__(docker_manager.DockerManager)
    manager.compose_cmd = '/usr/bin/docker-compose'
    ok, error = manager.update_container_from_compose({'services': {}}, 'x', '/mnt/alvaos/main/x')
    assert not ok and '/var/data' in error and ran == ['pull']
