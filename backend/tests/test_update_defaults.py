"""System security updates: on unless somebody saved otherwise."""

import json

from update_manager import UpdateManager


def _manager(tmp_path):
    manager = UpdateManager()
    manager.state_dir = str(tmp_path)
    manager.settings_file = str(tmp_path / 'update_settings.json')
    manager.ensure_dirs = lambda: None
    return manager


def test_on_for_a_nas_that_never_saved_settings(tmp_path):
    manager = _manager(tmp_path)
    assert manager.get_settings()['auto_apply_debian'] is True
    assert not (tmp_path / 'update_settings.json').exists()   # reading does not decide for them


def test_a_saved_off_stays_off(tmp_path):
    manager = _manager(tmp_path)
    (tmp_path / 'update_settings.json').write_text(json.dumps(
        {'auto_check': True, 'auto_apply': False, 'auto_apply_debian': False, 'channel': 'stable'}))
    assert manager.get_settings()['auto_apply_debian'] is False
