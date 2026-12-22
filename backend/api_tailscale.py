#!/usr/bin/env python3
"""The sign-in link of the Tailscale app.

Without an auth key Tailscale prints a link to sign in with, only in the app's
log. This picks it out so nobody has to read logs. Admin only: whoever opens
the link joins this NAS to their own Tailscale account.
"""

import re

from flask import Blueprint, jsonify

from app_services import docker_manager
from app_store import compose_project_of
from auth_manager import require_auth

bp = Blueprint('tailscale', __name__)

PROJECT = 'alvaos-tailscale'
LINK_RE = re.compile(r'https://login\.tailscale\.com/a/[A-Za-z0-9]+')
CONNECTED = 'Startup complete'   # the image's start script says this once it is signed in


def sign_in_state(logs: str) -> dict:
    """{'state': 'signin'|'connected'|'starting', 'url': the newest link or ''}."""
    links = list(LINK_RE.finditer(logs or ''))
    connected = (logs or '').rfind(CONNECTED)
    if connected >= 0 and (not links or connected > links[-1].start()):
        return {'state': 'connected', 'url': ''}
    if links:
        return {'state': 'signin', 'url': links[-1].group(0)}
    return {'state': 'starting', 'url': ''}


@bp.route('/api/v1/tailscale/sign-in', methods=['GET'])
@require_auth(require_admin=True)
def sign_in():
    containers, error = docker_manager.list_containers(all_containers=True)
    if error:
        return jsonify({'error': 'The apps cannot be asked right now.'}), 503
    found = next((c for c in containers or [] if compose_project_of(c) == PROJECT), None)
    if not found:
        return jsonify({'error': 'Tailscale is not running. Start the app first.'}), 409
    logs, error = docker_manager.get_container_logs(str(found.get('ID') or found.get('Names')), lines=200)
    if error or logs is None:
        return jsonify({'error': 'The sign-in link could not be read.'}), 503
    return jsonify(sign_in_state(logs))
