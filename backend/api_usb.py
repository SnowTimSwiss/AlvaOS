#!/usr/bin/env python3
"""Importing photos from a plugged-in SD card or USB drive (usb_import.py).

Only the admin sees drives or starts anything.
"""

from flask import Blueprint, jsonify, request

import usb_import
from auth_manager import _get_current_session, require_auth
from common import run_sudo_command
from shares_manager import load_shares_state
from storage_manager import load_pools_state

bp = Blueprint('usb_import', __name__)

importer = usb_import.UsbImport(run_sudo_command, load_pools_state, load_shares_state)


def _user() -> str:
    session = _get_current_session() or {}
    return str(session.get('username') or '')


def _answer(problem: str = ''):
    if problem:
        return jsonify({'error': problem}), 409
    return jsonify({'success': True, **importer.status(_user())})


@bp.route('/api/v1/usb-import', methods=['GET'])
@require_auth(require_admin=True)
def status():
    return _answer()


@bp.route('/api/v1/usb-import/destination', methods=['POST'])
@require_auth(require_admin=True)
def destination():
    data = request.get_json(silent=True) or {}
    importer.reset()   # what was counted was compared with the old folder
    return _answer(importer.set_destination(_user(), str(data.get('destination') or '')))


@bp.route('/api/v1/usb-import/look', methods=['POST'])
@require_auth(require_admin=True)
def look():
    data = request.get_json(silent=True) or {}
    return _answer(importer.scan(_user(), str(data.get('volume') or '')))


@bp.route('/api/v1/usb-import/start', methods=['POST'])
@require_auth(require_admin=True)
def start():
    return _answer(importer.start(_user()))


@bp.route('/api/v1/usb-import/cancel', methods=['POST'])
@require_auth(require_admin=True)
def cancel():
    importer.cancel()
    return _answer()
