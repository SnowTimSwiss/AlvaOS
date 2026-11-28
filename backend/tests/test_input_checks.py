"""Small input checks of the API and assistant modules."""

import ai_assistant
import api_auth
import app_store
import auth_manager
import common
import password_utils as pw


def test_password_with_a_line_break_is_refused():
    assert api_auth.password_problem('correct horse') is None
    assert api_auth.password_problem('short') is not None
    assert api_auth.password_problem('longenough\nbob:hacked') is not None
    assert api_auth.password_problem(None) is not None


def test_corrupt_hash_does_not_raise():
    data = pw.hash_password('s3cret!!')
    data['password_hash'] = 'café'
    assert pw.verify_password('s3cret!!', data) == (False, False)
    assert pw.verify_password('s3cret!!', {'password_hash': 'café', 'salt': 'ab'}) == (False, False)


def test_expired_login_windows_are_dropped(monkeypatch):
    monkeypatch.setattr(auth_manager, 'LOGIN_RATE_LIMIT', {'1.1.1.1': {'count': 3, 'window_start': 0.0}})
    auth_manager._check_rate_limit('2.2.2.2')
    assert list(auth_manager.LOGIN_RATE_LIMIT) == ['2.2.2.2']


def test_privileged_command_keeps_its_arguments(monkeypatch):
    monkeypatch.setattr(common, 'is_root_user', lambda: True)
    assert common.build_privileged_cmd(['ls', '-n']) == ['ls', '-n']


def test_a_key_is_not_sent_over_http_across_the_internet():
    local = {'name': 'Ollama', 'api_key': 'k', 'base_url': 'http://192.168.1.20:11434/v1'}
    assert ai_assistant.key_problem(local) == ''
    assert ai_assistant.key_problem({**local, 'base_url': 'http://nas.local:11434/v1'}) == ''
    assert ai_assistant.key_problem({**local, 'base_url': 'http://localhost:11434/v1'}) == ''
    assert 'https://' in ai_assistant.key_problem({**local, 'base_url': 'http://api.example.com/v1'})
    assert ai_assistant.key_problem({**local, 'base_url': 'https://api.example.com/v1'}) == ''
    assert ai_assistant.key_problem({**local, 'base_url': 'http://api.example.com/v1', 'api_key': ''}) == ''


def test_model_list_may_be_a_plain_list():
    class Answer:
        status_code = 200

        def json(self):
            return ['llama3.1', 'qwen2.5']

    found, problem = ai_assistant.list_models({'base_url': 'http://192.168.1.5:11434/v1', 'api_key': ''},
                                              get=lambda *a, **k: Answer())
    assert found == ['llama3.1', 'qwen2.5'] and problem == ''


def test_parent_folder_stays_below_the_pool():
    assert app_store.check_parent_subvolume(None) is None
    assert app_store.check_parent_subvolume('apps') is None
    assert app_store.check_parent_subvolume('/etc') is not None
    assert app_store.check_parent_subvolume('a/../..') is not None
