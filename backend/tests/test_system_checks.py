"""Small checks of the system modules (apps, updates, alerts, UPS settings)."""

import os

import alert_delivery as ad
import app_store as store_module
import docker_manager
import power_ups_manager
import update_manager


def test_read_only_mount_keeps_its_mode_when_the_folder_is_chosen():
    s = object.__new__(store_module.AppStore)
    compose = {'services': {'web': {'volumes': ['/default:/config:ro', '/media', '/default2:/data']}}}
    out = s._build_compose_config({'docker_compose': compose}, volume_mappings={'/config': '/mnt/a', '/data': '/mnt/b'})
    assert out['services']['web']['volumes'] == ['/mnt/a:/config:ro', '/media', '/mnt/b:/data']


def test_ups_settings_keep_only_known_keys(tmp_path):
    manager = power_ups_manager.PowerUpsManager(state_file=str(tmp_path / 'ups.json'))
    saved = manager.save_settings({'charge_limit_percent': 90, 'junk': 'x'})
    assert saved['charge_limit_percent'] == 90 and 'junk' not in saved


def test_a_container_command_cannot_hold_a_line_break():
    manager = object.__new__(docker_manager.DockerManager)
    result, error = manager.exec_in_container('web', 'ls\nrm -rf x')
    assert result is None and 'invalid' in error.lower()


def test_offline_scan_ignores_links_to_other_files(tmp_path):
    (tmp_path / 'real.deb').write_bytes(b'x')
    os.symlink('/etc/hostname', tmp_path / 'link.deb')
    manager = object.__new__(update_manager.UpdateManager)
    manager.classify_offline_package = lambda path: 'system'
    names = [p['name'] for p in manager._scan_path(str(tmp_path))['packages']]
    assert names == ['real.deb']


class _Smtp:
    def __init__(self, *a, **k):
        raise AssertionError('must not connect')


class _Module:
    SMTP = SMTP_SSL = _Smtp


def test_a_mail_password_is_not_sent_in_plain_text_across_the_internet():
    email = {'host': 'smtp.example.com', 'port': 25, 'security': 'none', 'username': 'u', 'password': 'p',
             'sender': '', 'recipient': 'a@example.com'}
    ok, error = ad.send_email(email, 's', 'b', smtp_module=_Module)
    assert not ok and 'unencrypted' in error
