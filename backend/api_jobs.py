"""Running tasks for the tasks button in the top bar. See jobs.py."""

from flask import Blueprint, jsonify

import jobs
from auth_manager import require_auth

bp = Blueprint('jobs', __name__)


def _follow_update(job):
    """An AlvaOS update finishes in apply_update.sh, which restarts the backend:
    the steps it writes to the update state are read back here."""
    from app_services import update_manager
    state = update_manager.get_update_state() or {}
    percent = (state.get('progress') or {}).get('percent') if isinstance(state.get('progress'), dict) else None
    update_manager.report_job(state.get('status'), state.get('message'), percent, state.get('details'))


jobs.register_syncer('update', _follow_update)


@bp.route('/api/v1/jobs', methods=['GET'])
@require_auth
def list_jobs():
    """Running tasks, then those finished in the last hour:
    {jobs: [{id, kind, title, state: running|done|failed, progress: 0-100 or null,
             step, link, done_text, error, started_at, updated_at, finished_at}]}"""
    return jsonify({'jobs': jobs.listing()})
