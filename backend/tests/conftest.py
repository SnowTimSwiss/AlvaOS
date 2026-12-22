"""Pytest bootstrap: make the backend package importable from the tests.

Adds the ``backend/`` directory to ``sys.path`` so tests can simply
``import password_utils`` / ``import common`` regardless of the working
directory pytest is invoked from.
"""

import os
import sys

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

# The backup and buddy managers are made when app_services is imported; keep
# what they write out of /var/lib/alvaos (a developer machine, or a NAS).
if not os.environ.get("ALVAOS_STATE_DIR"):
    import tempfile
    os.environ["ALVAOS_STATE_DIR"] = tempfile.mkdtemp(prefix="alvaos-test-state-")
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)


import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def _private_sessions_file(tmp_path, monkeypatch):
    """Never write test sessions to /var/lib/alvaos/sessions.json on a
    developer machine (or a NAS someone runs the tests on)."""
    import hub_activity
    import hub_albums
    import hub_chat
    import hub_lists
    monkeypatch.setattr(hub_chat, "USAGE_FILE", str(tmp_path / "chat_usage.json"))
    monkeypatch.setattr(hub_albums, "SHARED_FILE", str(tmp_path / "shared_albums.json"))
    hub_albums._shared_cache.clear()
    monkeypatch.setattr(hub_activity, "ACTIVITY_FILE", str(tmp_path / "files_activity.jsonl"))
    monkeypatch.setattr(hub_lists, "LISTS_FILE", str(tmp_path / "hub_lists.json"))
    import passkeys
    monkeypatch.setattr(passkeys, "PASSKEYS_FILE", str(tmp_path / "passkeys.json"))
    passkeys._challenges.clear()
    try:
        import auth_manager
    except ImportError:  # Flask missing: those tests are skipped anyway
        return
    monkeypatch.setattr(auth_manager, "SESSIONS_FILE", str(tmp_path / "sessions.json"))
    monkeypatch.setattr(auth_manager, "SIGNIN_LOG_FILE", str(tmp_path / "signin_log.json"))
    try:
        import alerts_manager
    except Exception:  # noqa: BLE001 - a missing optional dependency
        return
    monkeypatch.setattr(alerts_manager, "NOTIFICATIONS_STATE_FILE", str(tmp_path / "notifications.json"))
    monkeypatch.setattr(alerts_manager, "ALERTS_STATE_FILE", str(tmp_path / "alerts.json"))
    import hub_apps
    monkeypatch.setattr(hub_apps, "SETTINGS_FILE", str(tmp_path / "hub.json"))
    import ai_assistant
    monkeypatch.setattr(ai_assistant, "SETTINGS_FILE", str(tmp_path / "ai.json"))
    import api_auth
    monkeypatch.setattr(api_auth, "USERS_STATE_FILE", str(tmp_path / "users.json"))
