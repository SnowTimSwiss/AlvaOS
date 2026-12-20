"""AlvaOS Link (Settings › Remote access): on or off, and who is connected. See link_daemon.py."""

from flask import Blueprint, jsonify, request

import link_client
from auth_manager import require_auth

bp = Blueprint('link', __name__)


def _public(status):
    """What the page needs; the peers' addresses on the loopback network stay inside."""
    if status is None:
        return {'available': False, 'enabled': False, 'running': False, 'node_id': '', 'online': False, 'peers': []}
    peers = [{'id': p['id'], 'kind': p.get('kind'), 'name': p.get('name'), 'user': p.get('user', ''),
              'connected': bool(p.get('connected')), 'last_seen': p.get('last_seen')} for p in status.get('peers', [])]
    return {'available': True, 'enabled': bool(status.get('enabled')), 'running': bool(status.get('running')),
            'node_id': status.get('node_id', ''), 'online': bool(status.get('relay')), 'peers': peers,
            'relay': status.get('relay', ''), 'own_relay': status.get('own_relay', '')}


@bp.route('/api/v1/link', methods=['GET'])
@require_auth(require_admin=True)
def link_status():
    return jsonify(_public(link_client.status()))


@bp.route('/api/v1/link', methods=['POST'])
@require_auth(require_admin=True)
def link_switch():
    """{"enabled": bool}: Link on or off. Off closes the way in for every phone and buddy at once.
    {"relay": "https://..." or ""}: an own relay instead of the default ones."""
    data = request.get_json(silent=True)
    data = data if isinstance(data, dict) else {}
    if 'relay' in data:
        relay = data['relay']
        if not isinstance(relay, str):
            return jsonify({'error': 'Give the relay as an https:// address, or nothing for the default ones.'}), 400
        answer = link_client.set_relay(relay.strip())
        if answer is None:
            return jsonify({'error': 'AlvaOS Link is not running on this NAS. Restart the NAS or reinstall the update.'}), 503
        if answer.get('error'):
            return jsonify({'error': answer['error']}), 400
        return jsonify({'success': True, **_public(answer)})
    enabled = data.get('enabled')
    if not isinstance(enabled, bool):
        return jsonify({'error': 'Say whether Link should be on.'}), 400
    answer = link_client.set_enabled(enabled)
    if answer is None:
        return jsonify({'error': 'AlvaOS Link is not running on this NAS. Restart the NAS or reinstall the update.'}), 503
    return jsonify({'success': True, **_public(answer)})
