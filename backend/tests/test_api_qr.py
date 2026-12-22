"""The QR code with the Hub address (backend/api_qr.py)."""

import base64
import socket
from types import SimpleNamespace

import pytest
from flask import Flask

import api_qr
import auth_manager


@pytest.fixture
def at(monkeypatch):
    monkeypatch.setattr(api_qr, 'lan_ip', lambda: '192.168.1.20')
    monkeypatch.setattr(api_qr.tls_manager, 'https_only', lambda: False)


def test_address_is_the_lan_ip_and_https_only_when_required(at, monkeypatch):
    assert api_qr.hub_url() == 'http://192.168.1.20:8090/'
    monkeypatch.setattr(api_qr.tls_manager, 'https_only', lambda: True)
    assert api_qr.hub_url() == 'https://192.168.1.20:9443/'


def test_without_a_route_the_network_card_is_used_and_virtual_ones_are_not(monkeypatch):
    def no_socket(*_a):
        raise OSError('no route')

    def card(ip):
        return [SimpleNamespace(family=socket.AF_INET, address=ip)]

    psutil = pytest.importorskip('psutil')
    monkeypatch.setattr(api_qr.socket, 'socket', no_socket)
    monkeypatch.setattr(psutil, 'net_if_addrs', lambda: {'docker0': card('172.17.0.1'), 'enp1s0': card('10.0.0.5')})
    assert api_qr.lan_ip() == '10.0.0.5'
    monkeypatch.setattr(psutil, 'net_if_addrs', lambda: {'lo': card('127.0.0.1')})
    assert api_qr.lan_ip() == ''


def test_only_the_admin_and_the_code_is_an_svg(at, monkeypatch):
    app = Flask(__name__)
    app.register_blueprint(api_qr.bp)
    client = app.test_client()
    monkeypatch.setattr(auth_manager, '_get_current_session', lambda: None)
    assert client.get('/api/v1/hub/qr').status_code == 401
    monkeypatch.setattr(auth_manager, '_get_current_session', lambda: {'role': 'user'})
    assert client.get('/api/v1/hub/qr').status_code == 403
    monkeypatch.setattr(auth_manager, '_get_current_session', lambda: {'role': 'admin'})
    pytest.importorskip('qrcode')
    answer = client.get('/api/v1/hub/qr?text=evil').get_json()
    head, data = answer['qr'].split(',', 1)
    assert head == 'data:image/svg+xml;base64' and b'<svg' in base64.b64decode(data)


def test_no_address_no_code(monkeypatch):
    monkeypatch.setattr(api_qr, 'lan_ip', lambda: '')
    assert api_qr.hub_url() == ''
