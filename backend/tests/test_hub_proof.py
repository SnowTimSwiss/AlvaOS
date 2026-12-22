"""The NAS proves who it is before a phone sends its session (hub_proof.py)."""

import os
import sys

import pytest
from flask import Flask, jsonify

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))

import hub_data  # noqa: E402
import hub_proof  # noqa: E402

NONCE = 'ab' * 16
ID = '0123456789abcdef01234567'


@pytest.fixture()
def nas(tmp_path, monkeypatch):
    signed_in = {'yes': True}

    def need_session(_app):
        if signed_in['yes']:
            return {'user': 'anna', 'role': 'user'}, None
        return None, (jsonify({'error': 'Please sign in.'}), 401)

    monkeypatch.setattr(hub_data, '_hooks', {'need_session': need_session, 'state_dir': lambda: str(tmp_path)})
    hub_proof._asked.clear()
    app = Flask(__name__)
    app.register_blueprint(hub_proof.bp)
    return app.test_client(), signed_in, tmp_path


def ask(client, key_id=ID, nonce=NONCE, address='192.168.1.30', host='192.168.1.20:8090'):
    return client.get(f'/api/nas-proof?id={key_id}&nonce={nonce}', headers={'Host': host},
                      environ_base={'REMOTE_ADDR': address})


def test_a_phone_with_its_key_can_check_the_answer(nas):
    client, _, state = nas
    got = client.post('/api/devices/proof-key').get_json()
    key = bytes.fromhex(got['key'])
    answer = ask(client, got['id']).get_json()
    assert answer['client'] == '192.168.1.30'
    assert answer['proof'] == hub_proof.proof(key, NONCE, '192.168.1.20:8090', '192.168.1.30')
    assert os.stat(state / hub_proof.SECRET_FILE).st_mode & 0o777 == 0o600
    # Another phone's key, another address or another number give another answer.
    other = client.post('/api/devices/proof-key').get_json()
    assert other['key'] != got['key']
    assert ask(client, got['id'], address='192.168.1.31').get_json()['proof'] != answer['proof']
    assert ask(client, got['id'], host='10.0.0.1:8090').get_json()['proof'] != answer['proof']


def test_a_signed_out_phone_still_hears_from_the_real_nas(nas):
    client, signed_in, _ = nas
    signed_in['yes'] = False
    assert ask(client).status_code == 200
    assert client.post('/api/devices/proof-key').status_code == 401


def test_the_same_vector_as_the_app():
    # core/src/test/kotlin/org/alvaos/photos/NasProofTest.kt checks the very same.
    got = hub_proof.proof(bytes(range(32)), NONCE, '192.168.1.20:8090', '192.168.1.30')
    assert got == 'efaaebd93ac8336153181fe6d1ec0d8189abbcbcdc815bbb5f5c6925cd2bd86b'


@pytest.mark.parametrize('address', ['8.8.8.8', '2001:4860:4860::8888', '::ffff:8.8.8.8', ''])
def test_not_answered_from_the_internet(nas, address):
    assert ask(nas[0], address=address).status_code == 403


@pytest.mark.parametrize('address', ['10.1.2.3', '100.100.0.7', 'fd00::5', 'fe80::1%eth0', '::ffff:192.168.1.30'])
def test_answered_from_home_networks(nas, address):
    assert ask(nas[0], address=address).status_code == 200


def test_only_well_formed_questions_and_not_too_many(nas):
    client = nas[0]
    assert ask(client, key_id='x').status_code == 400
    assert ask(client, nonce='zz').status_code == 400
    hub_proof._asked.clear()
    for _ in range(hub_proof.PER_ADDRESS):
        assert ask(client).status_code == 200
    assert ask(client).status_code == 429
    assert ask(client, address='192.168.1.99').status_code == 200


def test_the_hub_serves_it():
    import files_server
    rules = {r.rule for r in files_server.app.url_map.iter_rules()}
    assert {'/api/nas-proof', '/api/devices/proof-key'} <= rules
