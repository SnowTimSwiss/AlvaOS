"""Tailscale and Cloudflare Tunnel as catalog apps, and keeping their secrets."""

import json
import os

import priv_policy
import yaml
from api_tailscale import sign_in_state
from app_store import AppStore

with open(os.path.join(os.path.dirname(__file__), '..', '..', 'apps', 'catalog.json')) as f:
    CATALOG = json.load(f)


def build(app_id, env):
    config = AppStore._build_compose_config(AppStore.__new__(AppStore), CATALOG[app_id], environment_vars=env)
    text = yaml.safe_dump(config).replace('${POOL_PATH}', '/mnt/alvaos/main/apps/x')
    priv_policy.check_compose(text.encode())
    return config


def test_the_helper_accepts_both_apps():
    ts = build('tailscale', {'TS_ROUTES': '192.168.1.20/32'})['services']['tailscale']
    assert ts['environment']['TS_ROUTES'] == '192.168.1.20/32'
    assert not ts.get('ports') and not ts.get('cap_add') and not ts.get('network_mode')
    cf = build('cloudflared', {'TUNNEL_TOKEN': 'eyJhIjoiYWJjIn0='})['services']['cloudflared']
    assert cf['environment'] == {'TUNNEL_TOKEN': 'eyJhIjoiYWJjIn0='} and not cf.get('ports')


def test_nothing_is_shared_unless_asked():
    env = build('tailscale', {})['services']['tailscale']['environment']
    assert 'TS_ROUTES' not in env and 'TS_AUTHKEY' not in env


def test_values_are_checked():
    check = AppStore.__new__(AppStore)
    check.PLACEHOLDER_SECRETS = AppStore.PLACEHOLDER_SECRETS
    assert check._validate_required_environment(CATALOG['cloudflared'], {})
    assert check._validate_required_environment(CATALOG['tailscale'], {}) is None
    for bad in ('0.0.0.0/0', '192.168.1.0/24', 'nas.local'):
        assert check._validate_required_environment(CATALOG['tailscale'], {'TS_ROUTES': bad})


def test_sign_in_link():
    link = 'To authenticate, visit:\n\n\thttps://login.tailscale.com/a/abc123\n'
    assert sign_in_state('boot') == {'state': 'starting', 'url': ''}
    assert sign_in_state(link)['url'] == 'https://login.tailscale.com/a/abc123'
    assert sign_in_state(link + 'Startup complete, waiting for shutdown signal')['state'] == 'connected'
    assert sign_in_state('Startup complete\n' + link)['state'] == 'signin'
