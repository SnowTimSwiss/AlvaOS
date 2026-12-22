"""API-level checks across all blueprints (backend/alvaos-backend.py + api_*.py).

These guard the properties that must survive any refactor of the routing
layer: nothing is reachable before setup, every endpoint needs a session,
state changes need the CSRF token, admin endpoints need an admin.
"""

import json
import subprocess
import importlib.util
import os

import pytest

import auth_manager

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

# Endpoints that are reachable without an operator session by design.
PUBLIC = {
    "/api/v1/setup/status",
    "/api/v1/setup/complete",
    "/api/v1/auth/login",
    "/api/v1/auth/2fa/complete",
    "/api/v1/auth/passkey/status",            # the sign-in page: whether to offer a passkey
    "/api/v1/auth/passkey/login/begin",       # a challenge only; finishing needs the passkey
    "/api/v1/auth/passkey/login/finish",
    "/api/v1/backup/pairing/accept",
    "/api/v1/backup/pairing/remove/accept",
    "/api/v1/system/tls/ca.crt",          # the public certificate to trust, no secret
}
PEER_PREFIX = "/api/v1/backup/buddy/peer/"   # authenticated with X-Buddy-Secret


@pytest.fixture(scope="module")
def backend(tmp_path_factory):
    state = tmp_path_factory.mktemp("state")
    mp = pytest.MonkeyPatch()
    mp.setattr(auth_manager, "SETUP_STATUS_FILE", str(state / "setup_complete.json"))
    mp.setattr(auth_manager, "SESSIONS_FILE", str(state / "sessions.json"))
    mp.setattr(auth_manager, "AUTH_FILE", str(state / "auth.json"))
    spec = importlib.util.spec_from_file_location("alvaos_backend_under_test",
                                                  os.path.join(BACKEND_DIR, "alvaos-backend.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.app.testing = True
    yield module, state
    mp.undo()


def api_rules(app):
    for rule in app.url_map.iter_rules():
        if rule.rule.startswith("/api/"):
            methods = sorted(rule.methods - {"HEAD", "OPTIONS"})
            path = rule.rule
            for arg in rule.arguments:
                path = path.replace(f"<{arg}>", "x").replace(f"<path:{arg}>", "x")
            yield rule.rule, path, methods


def set_up(state):
    (state / "setup_complete.json").write_text("{}")


def test_all_blueprints_are_registered(backend):
    module, _ = backend
    rules = {r for r, _, _ in api_rules(module.app)}
    for expected in ("/api/v1/auth/login", "/api/v1/system/info", "/api/v1/updates/status",
                     "/api/v1/storage/pools", "/api/v1/storage/shares", "/api/v1/backup/status",
                     "/api/v1/apps/installed", "/api/v1/watchdog/status"):
        assert expected in rules
    assert len(rules) >= 95  # unique paths; some paths have separate GET and POST routes


def test_nothing_but_setup_is_reachable_before_setup(backend):
    module, state = backend
    (state / "setup_complete.json").unlink(missing_ok=True)
    client = module.app.test_client()
    assert client.get("/api/v1/setup/status").status_code == 200
    for rule, path, methods in api_rules(module.app):
        if rule.rstrip("/") in module.PRE_SETUP_ALLOWLIST:
            continue
        response = client.open(path, method=methods[0])
        assert response.status_code == 403, rule
        assert response.get_json().get("setup_required") is True, rule


def test_every_endpoint_requires_a_session(backend):
    module, state = backend
    set_up(state)
    client = module.app.test_client()
    for rule, path, methods in api_rules(module.app):
        if rule in PUBLIC or rule.startswith(PEER_PREFIX):
            continue
        for method in methods:
            response = client.open(path, method=method)
            assert response.status_code == 401, f"{method} {rule} answered {response.status_code}"


def test_peer_endpoints_require_the_buddy_secret(backend):
    module, state = backend
    set_up(state)
    client = module.app.test_client()
    for rule, path, methods in api_rules(module.app):
        if rule.startswith(PEER_PREFIX):
            response = client.open(path, method=methods[0], headers={"X-Buddy-Secret": "wrong"})
            assert response.status_code in (401, 403), rule


def test_state_changes_need_the_csrf_token(backend):
    module, state = backend
    set_up(state)
    token = auth_manager._create_session("root", role="admin")
    csrf = auth_manager.SESSIONS[token]["csrf_token"]
    client = module.app.test_client()

    denied = client.post("/api/v1/auth/logout", headers={"Authorization": token})
    assert denied.status_code == 403
    assert token in auth_manager.SESSIONS

    allowed = client.post("/api/v1/auth/logout", headers={"Authorization": token, "X-CSRF-Token": csrf})
    assert allowed.status_code == 200
    assert token not in auth_manager.SESSIONS


def test_admin_endpoints_reject_regular_users(backend):
    module, state = backend
    set_up(state)
    token = auth_manager._create_session("tim", role="user")
    csrf = auth_manager.SESSIONS[token]["csrf_token"]
    client = module.app.test_client()
    response = client.post("/api/v1/system/power", json={"action": "reboot"},
                           headers={"Authorization": token, "X-CSRF-Token": csrf})
    assert response.status_code == 403
    assert "Admin" in response.get_json()["error"]


def test_security_headers_on_api_and_ui(backend):
    module, _ = backend
    client = module.app.test_client()
    for path in ("/api/v1/setup/status", "/"):
        response = client.get(path)
        assert response.headers.get("X-Content-Type-Options") == "nosniff"
        assert "frame-ancestors" in response.headers.get("Content-Security-Policy", "")
        assert "Access-Control-Allow-Origin" not in response.headers


# ── Buddy peer-to-peer endpoints ─────────────────────────────────────────────

PEER_TUNNEL_IP = "127.95.1.77"
OTHER_TUNNEL_IP = "127.95.1.78"


@pytest.fixture
def paired_buddy(backend):
    module, state = backend
    set_up(state)
    import app_services

    manager = app_services.buddy_backup_manager
    saved = manager._load_peers()
    peers = {
        "peer-a": {"node_id": "peer-a", "tunnel_ip": PEER_TUNNEL_IP, "public_key": "x", "name": "A"},
        "peer-b": {"node_id": "peer-b", "tunnel_ip": OTHER_TUNNEL_IP, "public_key": "y", "name": "B"},
    }
    manager._save_peers(peers)
    secret = manager._identity_private()["api_secret"]
    yield module.app.test_client(), secret
    manager._save_peers(saved)


def test_pairing_accept_requires_the_pairing_secret(backend):
    module, state = backend
    set_up(state)
    client = module.app.test_client()
    forged = client.post("/api/v1/backup/pairing/accept", json={"token": "eyJ2IjoxfQ"})
    assert forged.status_code == 403


def test_peer_requests_must_come_through_the_tunnel(paired_buddy):
    client, secret = paired_buddy
    headers = {"X-Buddy-Secret": secret}
    # right secret, but from the internet instead of the tunnel
    outside = client.get("/api/v1/backup/buddy/peer/list?owner_node_id=peer-a", headers=headers,
                         environ_base={"REMOTE_ADDR": "203.0.113.9"})
    assert outside.status_code == 403
    inside = client.get("/api/v1/backup/buddy/peer/list?owner_node_id=peer-a", headers=headers,
                        environ_base={"REMOTE_ADDR": PEER_TUNNEL_IP})
    assert inside.status_code == 200


def test_a_buddy_cannot_touch_another_buddys_snapshots(paired_buddy):
    client, secret = paired_buddy
    headers = {"X-Buddy-Secret": secret}
    as_a = {"REMOTE_ADDR": PEER_TUNNEL_IP}
    for method, path in (
        ("GET", "/api/v1/backup/buddy/peer/list?owner_node_id=peer-b"),
        ("GET", "/api/v1/backup/buddy/peer/download/s1?owner_node_id=peer-b"),
        ("DELETE", "/api/v1/backup/buddy/peer/delete/s1?owner_node_id=peer-b"),
    ):
        response = client.open(path, method=method, headers=headers, environ_base=as_a)
        assert response.status_code == 403, path
    unpair = client.post("/api/v1/backup/pairing/remove/accept", headers=headers, environ_base=as_a,
                         json={"node_id": "peer-b"})
    assert unpair.status_code == 403


def test_a_buddy_only_ever_gets_its_own_vault(paired_buddy, monkeypatch):
    import app_services

    manager = app_services.buddy_backup_manager
    client, secret = paired_buddy
    headers = {"X-Buddy-Secret": secret}
    as_a = {"REMOTE_ADDR": PEER_TUNNEL_IP}
    as_b = {"REMOTE_ADDR": OTHER_TUNNEL_IP}

    created = client.post("/api/v1/backup/buddy/peer/vault", headers=headers, environ_base=as_a)
    assert created.status_code == 200, created.get_json()
    assert created.get_json()["size_bytes"] == manager._owner_quota_bytes("peer-a")
    assert created.get_json()["used_bytes"] < 1024 * 1024        # sparse until written

    stored = client.put("/api/v1/backup/buddy/peer/vault/key", headers=headers, environ_base=as_a,
                        json={"key_blob": "ALVAVKEY1.not-checked-here"})
    assert stored.status_code == 200
    bad = client.put("/api/v1/backup/buddy/peer/vault/key", headers=headers, environ_base=as_a,
                     json={"key_blob": "something else"})
    assert bad.status_code == 400

    other = client.get("/api/v1/backup/buddy/peer/vault", headers=headers, environ_base=as_b)
    assert other.status_code == 200 and not other.get_json()["exists"] and not other.get_json()["key_blob"]
    outside = client.post("/api/v1/backup/buddy/peer/vault", headers=headers,
                          environ_base={"REMOTE_ADDR": "203.0.113.9"})
    assert outside.status_code == 403

    # NBD access follows the same rule.
    assert manager.vault_store.resolve(PEER_TUNNEL_IP, "peer-a") is not None
    assert manager.vault_store.resolve(OTHER_TUNNEL_IP, "peer-a") is None
    assert manager.vault_store.resolve(PEER_TUNNEL_IP, "peer-b") is None

    deleted = client.delete("/api/v1/backup/buddy/peer/vault", headers=headers, environ_base=as_a)
    assert deleted.get_json()["deleted"] is True


# ── First-run setup ──────────────────────────────────────────────────────────

def test_setup_status_suggests_the_hostname_only_before_setup(backend):
    module, state = backend
    client = module.app.test_client()
    (state / "setup_complete.json").unlink(missing_ok=True)
    before = client.get("/api/v1/setup/status").get_json()
    assert before["setup_complete"] is False and "hostname" in before
    set_up(state)
    after = client.get("/api/v1/setup/status").get_json()
    assert after["setup_complete"] is True and "hostname" not in after


def test_setup_refuses_unknown_time_zones(backend):
    module, state = backend
    (state / "setup_complete.json").unlink(missing_ok=True)
    client = module.app.test_client()
    for tz in ("../../etc/passwd", "Europe/Zurich; reboot", "", "x" * 80):
        response = client.post("/api/v1/setup/complete", json={"password": "longenough", "timezone": tz})
        assert response.status_code == 400, tz
    set_up(state)


def test_time_zone_names():
    import api_auth
    for ok in ("UTC", "Europe/Zurich", "America/Argentina/Buenos_Aires", "Etc/GMT+1"):
        assert api_auth.TIMEZONE_RE.match(ok), ok
    for bad in ("/etc/passwd", "Europe/../x", "Europe Zurich", "-UTC"):
        assert not api_auth.TIMEZONE_RE.match(bad), bad


def test_signed_in_devices_can_be_listed_and_signed_out(backend):
    import auth_manager as am
    module, state = backend
    set_up(state)
    client = module.app.test_client()
    mine = am._create_session("root", role="admin")
    other = am._create_session("root", role="admin")
    headers = {"Authorization": mine, "X-CSRF-Token": am.SESSIONS[mine]["csrf_token"]}

    listed = client.get("/api/v1/auth/sessions", headers=headers).get_json()["sessions"]
    assert listed[0]["current"] and other not in repr(listed)

    # Changing sessions needs the CSRF token like every other change.
    no_csrf = client.post("/api/v1/auth/sessions/revoke-others", headers={"Authorization": mine})
    assert no_csrf.status_code == 403

    own = client.delete(f"/api/v1/auth/sessions/{am.session_public_id(mine)}", headers=headers)
    assert own.status_code == 400
    response = client.post("/api/v1/auth/sessions/revoke-others", headers=headers)
    assert response.get_json()["signed_out"] >= 1
    assert other not in am.SESSIONS and mine in am.SESSIONS
    am._destroy_session(mine)


def test_the_admin_password_can_be_changed(backend, monkeypatch):
    import api_auth
    import auth_manager as am
    from password_utils import hash_password, verify_password

    module, state = backend
    set_up(state)
    auth_file = state / "auth.json"
    auth_file.write_text(__import__("json").dumps({**hash_password("old password"), "totp_secret": "KEEPME"}))
    monkeypatch.setattr(api_auth, "AUTH_FILE", str(auth_file))
    monkeypatch.setattr(api_auth.platform, "system", lambda: "Darwin")  # no chpasswd here
    monkeypatch.setattr(api_auth, "_verify_totp", lambda secret, code: code == "123456")
    am._reset_rate_limit("127.0.0.1")

    client = module.app.test_client()
    mine = am._create_session("root", role="admin")
    other = am._create_session("root", role="admin")
    headers = {"Authorization": mine, "X-CSRF-Token": am.SESSIONS[mine]["csrf_token"]}

    wrong = client.post("/api/v1/auth/password", headers=headers,
                        json={"current_password": "nope", "new_password": "a new password"})
    assert wrong.status_code == 403
    short = client.post("/api/v1/auth/password", headers=headers,
                        json={"current_password": "old password", "new_password": "short"})
    assert short.status_code == 400

    ok = client.post("/api/v1/auth/password", headers=headers,
                     json={"current_password": "old password", "new_password": "a new password", "code": "123456"})
    assert ok.status_code == 200, ok.get_json()
    stored = __import__("json").loads(auth_file.read_text())
    assert verify_password("a new password", stored)[0] and not verify_password("old password", stored)[0]
    assert stored["totp_secret"] == "KEEPME"
    assert mine in am.SESSIONS and other not in am.SESSIONS
    am._destroy_session(mine)



def test_files_app_is_turned_on_and_off_with_systemctl(backend, monkeypatch):
    import api_files
    module, state = backend
    set_up(state)
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    calls = []

    def fake(cmd, timeout=30):
        import subprocess
        calls.append(cmd[1:])
        out = {"is-enabled": "enabled", "is-active": "active"}.get(cmd[1], "")
        return subprocess.CompletedProcess(cmd, 0, out, ""), None

    monkeypatch.setattr(api_files, "run_sudo_command", fake)
    client = module.app.test_client()
    data = client.post("/api/v1/files-app", json={"enabled": True}, headers=headers).get_json()
    assert calls[0] == ["enable", "--now", "alvaos-files.service"]
    assert data["enabled"] is True and data["running"] is True and data["port"] == 8090
    client.post("/api/v1/files-app", json={"enabled": False}, headers=headers)
    assert ["disable", "--now", "alvaos-files.service"] in calls


def test_assistant_reads_through_the_admin_session(backend, monkeypatch, tmp_path):
    import ai_assistant
    module, state = backend
    set_up(state)
    monkeypatch.setattr(ai_assistant, "SETTINGS_FILE", str(tmp_path / "ai.json"))
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    client = module.app.test_client()
    question = {"messages": [{"role": "user", "content": "How is my NAS?"}]}
    assert client.post("/api/v1/ai/chat", json=question, headers=headers).status_code == 409
    saved = client.post("/api/v1/ai/settings", json={"enabled": True, "base_url": "http://10.0.0.5:11434/v1"},
                        headers=headers).get_json()
    assert saved["enabled"] is True and "api_key" not in saved

    class Answer:
        status_code = 200

        def __init__(self, message):
            self.message = message

        def json(self):
            return {"choices": [{"message": self.message}]}

    seen = []

    def post(url, headers, json, timeout):
        seen.append(json["messages"][-1])
        if len(seen) == 1:
            return Answer({"tool_calls": [{"id": "1", "function": {"name": "updates"}}]})
        return Answer({"content": "All good."})

    import requests
    monkeypatch.setattr(requests, "post", post)
    data = client.post("/api/v1/ai/chat", json=question, headers=headers).get_json()
    assert data["reply"] == "All good." and data["looked_at"] == ["updates"]
    assert seen[1]["role"] == "tool" and "answered 401" not in seen[1]["content"]


def test_a_bad_personal_folder_stops_before_the_person_is_made(backend, monkeypatch):
    import api_auth
    module, state = backend
    set_up(state)
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    made = []
    monkeypatch.setattr(api_auth, "run_sudo_command", lambda cmd, **kw: made.append(cmd) or (None, "no"))
    monkeypatch.setattr(api_auth, "system_user_exists", lambda name: False)
    res = module.app.test_client().post("/api/v1/users", headers=headers, json={
        "username": "anna", "password": "long enough", "personal_folder": {"pool_id": "missing", "limit_gb": 50}})
    assert res.status_code == 400 and "pool" in res.get_json()["error"] and made == []


def test_assistant_proposals_run_only_on_the_persons_click(backend, monkeypatch, tmp_path):
    import ai_assistant
    import api_ai
    module, state = backend
    set_up(state)
    monkeypatch.setattr(ai_assistant, "SETTINGS_FILE", str(tmp_path / "ai.json"))
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    client = module.app.test_client()
    client.post("/api/v1/ai/settings", json={"enabled": True, "level": "ask", "base_url": "http://10.0.0.5:11434/v1"},
                headers=headers)
    def events(settings, history, read, post=None, page="", run=None, stream=True):
        yield {"done": {"reply": "Shall I?", "looked_at": [], "proposals": [{
            "title": "Check services", "detail": "d", "method": "POST", "path": "/api/v1/watchdog/check", "body": {}}]}}

    monkeypatch.setattr(ai_assistant, "chat_events", events)
    ran = []
    import api_system
    monkeypatch.setattr(api_system.watchdog_manager, "run_check", lambda: ran.append(1) or {"checked": 3})
    answer = client.post("/api/v1/ai/chat", json={"messages": [{"role": "user", "content": "x"}]},
                         headers=headers).get_json()
    [proposal] = answer["proposals"]
    assert set(proposal) == {"id", "title", "detail"} and ran == []          # nothing ran yet
    other = auth_manager._create_session("root", role="admin")
    refused = client.post(f"/api/v1/ai/actions/{proposal['id']}", json={"decision": "run"},
                          headers={"Authorization": other, "X-CSRF-Token": auth_manager.SESSIONS[other]["csrf_token"]})
    assert refused.status_code == 404 and ran == []                           # another session cannot run it
    answer = client.post("/api/v1/ai/chat", json={"messages": [{"role": "user", "content": "x"}]},
                         headers=headers).get_json()
    pid = answer["proposals"][0]["id"]
    done = client.post(f"/api/v1/ai/actions/{pid}", json={"decision": "run"}, headers=headers).get_json()
    assert done["done"] is True and ran == [1]
    import alerts_manager
    audit = [n for n in alerts_manager._load_notifications_raw() if n["source"] == "assistant"]
    assert audit[0]["title"] == "Assistant: Check services" and "root confirmed it" in audit[0]["message"]
    assert client.post(f"/api/v1/ai/actions/{pid}", json={"decision": "run"}, headers=headers).status_code == 404
    api_ai._proposals.clear()


def test_https_only_redirects_plain_http_but_not_peers_or_the_certificate(backend, monkeypatch, tmp_path):
    import tls_manager
    module, state = backend
    set_up(state)
    monkeypatch.setattr(tls_manager, "SETTINGS_FILE", str(tmp_path / "https.json"))
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    lan = {"REMOTE_ADDR": "192.168.1.5"}
    client = module.app.test_client()
    turned = client.post("/api/v1/system/tls", json={"https_only": True}, headers=headers, environ_base=lan)
    assert turned.status_code == 409                              # not from a plain-HTTP page
    ok = client.post("/api/v1/system/tls", json={"https_only": True}, headers=headers, environ_base=lan,
                     base_url="https://nas.local:8443")
    assert ok.status_code == 200 and tls_manager.https_only()
    res = client.get("/api/v1/system/info?x=1", headers=headers, environ_base=lan, base_url="http://nas.local:8080")
    assert res.status_code == 308 and res.headers["Location"] == "https://nas.local:8443/api/v1/system/info?x=1"
    assert client.get("/api/v1/system/tls/ca.crt", environ_base=lan).status_code != 308
    assert client.get("/api/v1/backup/buddy/peer/status", environ_base=lan).status_code != 308
    assert client.get("/api/v1/system/info", headers=headers).status_code != 308   # the NAS itself
    off = client.post("/api/v1/system/tls", json={"https_only": False}, headers=headers, environ_base=lan)
    assert off.status_code == 308                                 # plain HTTP is sent to HTTPS, also this
    client.post("/api/v1/system/tls", json={"https_only": False}, headers=headers, environ_base=lan,
                base_url="https://nas.local:8443")
    assert not tls_manager.https_only()


def test_every_assistant_proposal_points_at_a_real_endpoint(backend):
    import ai_assistant
    module, _ = backend
    pools = {"pools": [{"id": "u1", "name": "main"}]}
    shares = {"shares": [{"id": "share-1", "name": "Family", "protocol": "smb", "smb_permissions": {"anna": "write"}}]}
    state = {
        "/api/v1/storage/pools": pools, "/api/v1/storage/shares": shares,
        "/api/v1/users": {"users": [{"username": "anna"}, {"username": "ben"}]},
        "/api/v1/containers": {"containers": [{"ID": "abc123def456", "Names": "jellyfin"}]},
        "/api/v1/apps/installed": {"apps": [{"app_id": "jellyfin"}]},
        "/api/v1/backup/copy": {"enabled": True, "connected": True},
        "/api/v1/updates/alvaos/check": {"update_available": True, "latest_version": "1.0", "release": {"assets": [
            {"name": "a.deb", "browser_download_url": "https://x/a.deb"},
            {"name": "a.deb.sig", "browser_download_url": "https://x/a.deb.sig"}]}},
    }
    args = {"start_data_check": {"pool_id": "main"}, "restart_app": {"container": "jellyfin"},
            "turn_on_automatic_backups": {"every": "day"}, "update_app": {"app_id": "jellyfin"},
            "set_disk_sleep": {"minutes": 20}, "create_shared_folder": {"name": "X", "pool_id": "u1", "everyone": True},
            "set_folder_access": {"folder": "Family", "person": "ben", "access": "read"},
            "set_folder_limit": {"folder": "Family", "gigabytes": 10}, "restart_service": {"service": "smbd"}}
    adapter = module.app.url_map.bind("localhost")
    for name in ai_assistant.ACTION_SPECS:
        action = ai_assistant.build_action(name, args.get(name, {}), lambda p: (200, state.get(p, {})))
        endpoint, _ = adapter.match(action["path"], method=action["method"])   # raises when there is none
        assert endpoint, name
    for name, path, _ in ai_assistant.TOOLS:
        assert adapter.match(path, method="GET"), name
    for name, (_, _, _, _, template) in ai_assistant.PARAM_TOOLS.items():
        assert adapter.match(template.format("sda").split("?")[0], method="GET"), name


def test_renaming_the_nas_touches_only_its_own_name_in_hosts():
    from api_system import replace_host_name
    assert replace_host_name("127.0.0.1\tlocalhost", "local", "nas") == "127.0.0.1\tlocalhost"
    assert replace_host_name("192.168.1.5 nas nas.home nasty", "nas", "alva") == "192.168.1.5\talva\talva.home\tnasty"
    assert replace_host_name("::1 localhost ip6-localhost", "localhost", "x") == "::1 localhost ip6-localhost"
    assert replace_host_name("# nas is here", "nas", "alva") == "# nas is here"
    assert replace_host_name("10.0.0.1 nas # the nas", "nas", "alva") == "10.0.0.1\talva # the nas"


def test_copies_on_the_backup_disk_say_whether_the_disk_is_there(backend, monkeypatch, tmp_path):
    import api_backup
    module, state = backend
    set_up(state)
    there = tmp_path / "copy-1"
    there.mkdir()
    entries = [{"snapshot_path": str(there), "snapshot_class": "copy"},
               {"snapshot_path": str(tmp_path / "unplugged"), "snapshot_class": "copy"}]
    monkeypatch.setattr(api_backup.backup_manager, "list_snapshots", lambda source_path=None, snapshot_class=None: entries)
    token = auth_manager._create_session("root", role="admin")
    res = module.app.test_client().get("/api/v1/backup/snapshots?snapshot_class=copy", headers={"Authorization": token})
    assert [s["available"] for s in res.get_json()["snapshots"]] == [True, False]


def test_pools_whose_disks_are_gone_say_so(backend, monkeypatch, tmp_path):
    import api_storage
    import backup_copy
    module, state = backend
    set_up(state)
    pools = {"lost": {"name": "main", "mount_point": str(tmp_path / "main")},
             "usb-1": {"name": "backup", "mount_point": str(tmp_path / "usb")}}
    (tmp_path / "main").mkdir()
    monkeypatch.setattr(api_storage, "detect_btrfs_pools", lambda: ([], None))
    monkeypatch.setattr(api_storage, "load_pools_state", lambda: pools)
    monkeypatch.setattr(backup_copy, "backup_disk_pool", lambda path=None: "usb-1")
    with api_storage._storage_cache_lock:
        api_storage.STORAGE_CACHE["pools"]["expires"] = 0
    token = auth_manager._create_session("root", role="admin")
    got = {p["id"]: p for p in module.app.test_client().get(
        "/api/v1/storage/pools", headers={"Authorization": token}).get_json()["pools"]}
    assert got["lost"]["status"] == "missing" and got["lost"]["mounted"] is False
    assert got["lost"]["total_size"] == "Unknown"            # not the size of the system disk
    assert got["usb-1"]["is_backup_disk"] and not got["lost"]["is_backup_disk"]


def test_the_admin_turns_hub_apps_on_and_off_and_chooses_who_sees_them(backend, monkeypatch, tmp_path):
    import api_auth
    import api_files
    module, state = backend
    set_up(state)
    monkeypatch.setattr(api_files, "run_sudo_command",
                        lambda cmd, timeout=30: (subprocess.CompletedProcess(cmd, 0, "enabled\n", ""), None))
    monkeypatch.setattr(api_auth, "load_users_state", lambda: {"anna": {}, "ben": {}})
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    client = module.app.test_client()
    hub = client.get("/api/v1/hub", headers=headers).get_json()
    assert hub["name"] == "AlvaOS Hub" and hub["people"] == ["anna", "ben"]
    assert [a["id"] for a in hub["apps"]] == ["files", "photos", "calendar", "contacts", "media", "chat", "office"] and hub["apps"][0]["enabled"]
    assert hub["apps"][5]["enabled"] is False and hub["chat_service"]["ready"] is False
    changed = client.post("/api/v1/hub", json={"apps": {"photos": {"enabled": False}, "files": {"people": ["anna"]}}},
                          headers=headers).get_json()
    apps = {a["id"]: a for a in changed["apps"]}
    assert apps["photos"]["enabled"] is False and apps["files"]["people"] == ["anna"]
    bad = client.post("/api/v1/hub", json={"apps": {"files": {"people": ["eve"]}}}, headers=headers)
    assert bad.status_code == 400 and "eve" in bad.get_json()["error"]


def test_the_admin_chooses_where_hub_apps_keep_data(backend, monkeypatch):
    import api_auth
    import api_files
    import api_shares
    import shares_manager
    import storage_manager
    module, state = backend
    set_up(state)
    ran, made, limited = [], [], []
    shares = {"1": {"name": "Family", "protocol": "smb"}, "2": {"name": "anna", "personal_for": "anna"}}
    monkeypatch.setattr(api_files, "run_sudo_command",
                        lambda cmd, timeout=30: ran.append(cmd) or (subprocess.CompletedProcess(cmd, 0, "enabled\n", ""), None))
    monkeypatch.setattr(api_auth, "load_users_state", lambda: {"anna": {}, "ben": {}})
    monkeypatch.setattr(shares_manager, "load_shares_state", lambda: shares)
    monkeypatch.setattr(storage_manager, "load_pools_state",
                        lambda: {"hdd-1": {"name": "big", "mount_point": "/mnt/alvaos/big"}, "sys": {"mount_point": "/"}})

    def create_share(data, known, extra=None):
        made.append((data, extra))
        shares[str(len(shares) + 1)] = {"name": data["name"], **(extra or {})}
        return {"success": True, "share_id": f"share-{data['name']}"}, 200

    monkeypatch.setattr(api_shares, "create_share", create_share)
    monkeypatch.setattr(api_shares, "set_share_limit", lambda sid, gb: limited.append((sid, gb)) or ({}, 200))
    monkeypatch.setattr(api_shares, "check_personal_folder", lambda person, spec: "")
    monkeypatch.setattr(api_shares, "create_personal_folder",
                        lambda person, spec, known: made.append(("personal", person, spec)) or ({}, 200))
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    client = module.app.test_client()

    hub = client.get("/api/v1/hub", headers=headers).get_json()
    assert hub["needs_personal_folder"] == ["ben"] and hub["libraries_to_choose"] == ["Family"]
    assert hub["pools"] == [{"id": "hdd-1", "name": "big"}] and hub["cache_on_system_disk"]

    done = client.post("/api/v1/hub", json={"personal_folders": {"pool_id": "hdd-1", "limit_gb": 100}},
                       headers=headers).get_json()
    assert ("personal", "ben", {"pool_id": "hdd-1", "limit_gb": 100}) in made and "ben" in done["message"]

    made.clear()
    client.post("/api/v1/hub", json={"apps": {"photos": {"location": {"mode": "pool", "pool_id": "hdd-1", "limit_gb": 500},
                                                         "libraries": ["Family"]}}}, headers=headers)
    assert [(d["name"], d["pool_id"], d["smb_permissions"], e) for d, e in made] == [
        ("anna-photos", "hdd-1", {"anna": "write"}, {"hub_app": "photos", "hub_for": "anna"}),
        ("ben-photos", "hdd-1", {"ben": "write"}, {"hub_app": "photos", "hub_for": "ben"})]
    assert limited == [("share-anna-photos", 500.0), ("share-ben-photos", 500.0)]

    ran.clear()
    client.post("/api/v1/hub", json={"storage": {"cache_pool": "hdd-1"}}, headers=headers)
    assert ["/usr/bin/mkdir", "-p", "/mnt/alvaos/big/.alvaos-hub/thumbs"] in ran
    assert ["/usr/bin/chown", "-R", "alvaos:alvaos", "/mnt/alvaos/big/.alvaos-hub"] in ran
    assert client.post("/api/v1/hub", json={"storage": {"cache_pool": "sys"}}, headers=headers).status_code == 400


def test_virtual_machines_are_for_the_admin_and_answer_in_sentences(backend, monkeypatch):
    import api_vms
    import app_services
    module, state = backend
    set_up(state)
    calls = []

    class Fake:
        def status(self):
            return {"ready": True, "vms": [], "store": "/mnt/alvaos/main/VMs"}

        def create(self, data):
            calls.append(("create", data))
            return ({"id": "0a1b2c3d", "name": data["name"]}, "") if data.get("name") else (None, "Give it a name.")

        def action(self, vm_id, what):
            calls.append((what, vm_id))
            return (True, "Started.") if what == "start" else (False, "It is not running.")

        def console(self, vm_id):
            return {"ticket": "t", "port": 8085, "tls_port": 9445, "name": "x"}, ""

    monkeypatch.setattr(app_services, "vms", Fake())
    monkeypatch.setattr(api_vms, "_data_pools", lambda: {"p1": {"name": "Big", "mount_point": "/mnt/alvaos/big"}})
    client = module.app.test_client()
    assert client.get("/api/v1/vms").status_code == 401
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    got = client.get("/api/v1/vms", headers=headers).get_json()
    assert got["ready"] is True and got["pools"] == [{"id": "p1", "name": "Big"}]
    assert client.post("/api/v1/vms", json={}, headers=headers).get_json()["error"] == "Give it a name."
    made = client.post("/api/v1/vms", json={"name": "Win"}, headers=headers).get_json()
    assert made["vm"]["id"] == "0a1b2c3d"
    assert client.post("/api/v1/vms/0a1b2c3d/action", json={"action": "start"}, headers=headers).get_json()["message"] == "Started."
    refused = client.post("/api/v1/vms/0a1b2c3d/action", json={"action": "stop"}, headers=headers)
    assert refused.status_code == 409 and refused.get_json()["error"] == "It is not running."
    ticket = client.post("/api/v1/vms/0a1b2c3d/console", headers=headers)
    assert ticket.get_json()["ticket"] == "t" and ticket.headers["Cache-Control"] == "no-store"


def test_terminal_tickets_and_service_restarts_are_for_admins(backend, monkeypatch):
    module, state = backend
    set_up(state)
    import admin_terminal
    import api_system
    client = module.app.test_client()
    assert client.post("/api/v1/system/terminal").status_code == 401
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    got = client.post("/api/v1/system/terminal", headers=headers)
    assert got.headers["Cache-Control"] == "no-store" and got.get_json()["port"] == admin_terminal.PORT
    # The ticket belongs to this sign-in, and ends with it.
    assert admin_terminal.redeem(got.get_json()["ticket"]) == token
    assert auth_manager.admin_signed_in(token)
    ran = []
    monkeypatch.setattr(api_system, "run_sudo_command",
                        lambda cmd, **kw: ran.append(cmd) or (subprocess.CompletedProcess(cmd, 0, "", ""), None))
    assert client.post("/api/v1/system/services/restart", json={"service": "ssh"}, headers=headers).status_code == 400
    ok = client.post("/api/v1/system/services/restart", json={"service": "alvaos-files"}, headers=headers)
    assert ok.status_code == 200 and ran == [["/usr/bin/systemctl", "restart", "alvaos-files.service"]]
    auth_manager._destroy_session(token)
    assert not auth_manager.admin_signed_in(token)


def test_the_admin_terminal_as_root_asks_for_the_password_and_code_again(backend, monkeypatch):
    import json
    import pyotp
    import admin_terminal
    import api_auth
    from password_utils import hash_password

    module, state = backend
    set_up(state)
    monkeypatch.setattr(api_auth, "AUTH_FILE", str(state / "auth.json"))
    monkeypatch.setattr(auth_manager, "SIGNIN_LOG_FILE", str(state / "signin_log.json"))
    monkeypatch.setattr(api_auth, "TOTP_AVAILABLE", True)
    (state / "auth.json").write_text(json.dumps(hash_password("a good password")))
    auth_manager.LOGIN_RATE_LIMIT.clear()
    client = module.app.test_client()
    assert client.post("/api/v1/system/terminal/admin", json={"password": "a good password"}).status_code == 401
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    url = "/api/v1/system/terminal/admin"

    assert client.post(url, json={"password": "not it at all"}, headers=headers).status_code == 403
    assert client.post(url, json={}, headers=headers).status_code == 403
    got = client.post(url, json={"password": "a good password"}, headers=headers)
    assert got.status_code == 200 and got.get_json()["user"] == "root"
    assert got.headers["Cache-Control"] == "no-store" and "password" not in got.get_data(as_text=True)
    assert admin_terminal._take(got.get_json()["ticket"]) == (token, "a good password")

    # With two-step sign-in a fresh code is needed too.
    secret = pyotp.random_base32()
    (state / "auth.json").write_text(json.dumps({**hash_password("a good password"), "totp_secret": secret}))
    asked = client.post(url, json={"password": "a good password"}, headers=headers)
    assert asked.status_code == 400 and asked.get_json()["require_2fa"] is True
    assert client.post(url, json={"password": "a good password", "code": "000000"}, headers=headers).status_code == 403
    ok = client.post(url, json={"password": "a good password", "code": pyotp.TOTP(secret).now()}, headers=headers)
    assert ok.status_code == 200

    # Wrong guesses run into the sign-in limit.
    auth_manager.LOGIN_RATE_LIMIT.clear()
    codes = [client.post(url, json={"password": "guess number one"}, headers=headers).status_code for _ in range(12)]
    assert codes[-1] == 429
    auth_manager.LOGIN_RATE_LIMIT.clear()
    auth_manager.reset_totp_failures()
    auth_manager._destroy_session(token)


def test_the_admin_sees_and_switches_alvaos_link(backend, monkeypatch):
    import link_client
    module, state = backend
    set_up(state)
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    client = module.app.test_client()
    monkeypatch.setattr(link_client, "status", lambda: None)
    assert client.get("/api/v1/link", headers=headers).get_json()["available"] is False
    assert client.post("/api/v1/link", json={"enabled": True}, headers=headers).status_code in (400, 503)
    status = {"enabled": True, "running": True, "node_id": "ab" * 32, "relay": "https://relay.example/",
              "peers": [{"id": "cd" * 32, "kind": "phone", "name": "Pixel", "user": "anna", "alias": "127.95.1.1",
                         "connected": True, "last_seen": 1.0}]}
    monkeypatch.setattr(link_client, "status", lambda: status)
    got = client.get("/api/v1/link", headers=headers).get_json()
    assert got["available"] and got["running"] and got["online"] and got["node_id"] == "ab" * 32
    assert got["peers"] == [{"id": "cd" * 32, "kind": "phone", "name": "Pixel", "user": "anna", "connected": True, "last_seen": 1.0}]
    monkeypatch.setattr(link_client, "set_enabled", lambda on: {**status, "enabled": on, "running": on})
    off = client.post("/api/v1/link", json={"enabled": False}, headers=headers).get_json()
    assert off["success"] and off["enabled"] is False and off["running"] is False
    assert client.post("/api/v1/link", json={"enabled": "yes"}, headers=headers).status_code == 400
    # Not for people who are not the admin.
    assert module.app.test_client().get("/api/v1/link").status_code in (401, 403)


def test_web_pages_cannot_be_read_from_outside_the_web_ui(backend, tmp_path, monkeypatch):
    # Only .html, .css and .js take the template path; those must stay inside the web UI.
    module, _ = backend
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("ui")
    (tmp_path / "outside.html").write_text("not for the browser")
    monkeypatch.setattr(module, "WEBUI_ROOT", str(web))
    client = module.app.test_client()
    assert client.get("/index.html").data == b"ui"
    for url in ("/..%2Foutside.html", "/%2e%2e%2Foutside.html"):
        response = client.get(url)
        assert response.status_code == 404
        assert b"not for the browser" not in response.data


def test_wrong_two_factor_codes_end_the_sign_in_attempt(backend, monkeypatch):
    # The second factor is six digits: without a limit, a password holder could
    # try them all within the five minutes a temporary token lasts.
    import json
    from datetime import timedelta
    import pyotp
    import api_auth
    import auth_manager
    from common import _utc_now

    module, state = backend
    set_up(state)
    # api_auth imports the path when it is loaded, so point it at this test's file too.
    monkeypatch.setattr(api_auth, "AUTH_FILE", str(state / "auth.json"))
    secret = pyotp.random_base32()
    (state / "auth.json").write_text(json.dumps({"totp_secret": secret}))
    temp = "temp-token-for-the-test"
    auth_manager.TEMP_2FA_TOKENS[temp] = {"username": "root", "role": "admin",
                                          "expires_at": (_utc_now() + timedelta(minutes=5)).isoformat()}
    client = module.app.test_client()
    right = pyotp.TOTP(secret).now()
    wrong = "000000" if right != "000000" else "111111"
    auth_manager.LOGIN_RATE_LIMIT.clear()
    auth_manager.reset_totp_failures()
    for _ in range(5):
        response = client.post("/api/v1/auth/2fa/complete", json={"temp_token": temp, "code": wrong})
        assert response.status_code == 401
    response = client.post("/api/v1/auth/2fa/complete", json={"temp_token": temp, "code": right})
    assert response.status_code == 401
    assert temp not in auth_manager.TEMP_2FA_TOKENS


def test_wrong_two_factor_codes_are_counted_across_temp_tokens(backend, monkeypatch):
    import json
    from datetime import timedelta
    import pyotp
    import api_auth
    import auth_manager
    from common import _utc_now

    module, state = backend
    set_up(state)
    monkeypatch.setattr(api_auth, "AUTH_FILE", str(state / "auth.json"))
    secret = pyotp.random_base32()
    (state / "auth.json").write_text(json.dumps({"totp_secret": secret}))
    auth_manager.LOGIN_RATE_LIMIT.clear()
    auth_manager.reset_totp_failures()
    client = module.app.test_client()
    right = pyotp.TOTP(secret).now()
    wrong = "000000" if right != "000000" else "111111"
    expires = (_utc_now() + timedelta(minutes=5)).isoformat()
    for n in range(auth_manager.TOTP_MAX_FAILURES):
        auth_manager.LOGIN_RATE_LIMIT.clear()  # a new address each time
        temp = f"temp-{n}"
        auth_manager.TEMP_2FA_TOKENS[temp] = {"username": "root", "role": "admin", "expires_at": expires}
        response = client.post("/api/v1/auth/2fa/complete", json={"temp_token": temp, "code": wrong})
        assert response.status_code == 401
    auth_manager.LOGIN_RATE_LIMIT.clear()
    auth_manager.TEMP_2FA_TOKENS["fresh"] = {"username": "root", "role": "admin", "expires_at": expires}
    response = client.post("/api/v1/auth/2fa/complete", json={"temp_token": "fresh", "code": right})
    assert response.status_code == 429
    auth_manager.reset_totp_failures()
    auth_manager.TEMP_2FA_TOKENS.pop("fresh", None)


def test_password_login_keeps_the_ip_limit_until_two_factor_succeeds(backend, monkeypatch):
    import json
    import api_auth
    import auth_manager
    from password_utils import hash_password

    module, state = backend
    set_up(state)
    monkeypatch.setattr(api_auth, "AUTH_FILE", str(state / "auth.json"))
    (state / "auth.json").write_text(json.dumps({**hash_password("a good password"), "totp_secret": "ABCDEFGHIJKLMNOP"}))
    auth_manager.LOGIN_RATE_LIMIT.clear()
    client = module.app.test_client()
    response = client.post("/api/v1/auth/login", json={"password": "a good password"})
    assert response.json["require_2fa"] is True
    assert auth_manager.LOGIN_RATE_LIMIT["127.0.0.1"]["count"] == 1
    auth_manager.LOGIN_RATE_LIMIT.clear()


def test_replacing_an_active_second_factor_needs_the_password(backend, monkeypatch):
    import json
    import pyotp
    import api_auth
    from password_utils import hash_password

    module, state = backend
    set_up(state)
    monkeypatch.setattr(api_auth, "AUTH_FILE", str(state / "auth.json"))
    monkeypatch.setattr(api_auth, "TOTP_AVAILABLE", True)
    old = pyotp.random_base32()
    (state / "auth.json").write_text(json.dumps({**hash_password("a good password"), "totp_secret": old}))
    new = pyotp.random_base32()
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    client = module.app.test_client()
    body = {"secret": new, "code": pyotp.TOTP(new).now()}
    assert client.post("/api/v1/auth/2fa/verify-setup", json=body, headers=headers).status_code == 400
    assert client.post("/api/v1/auth/2fa/verify-setup", json={**body, "password": "nope nope"},
                       headers=headers).status_code == 401
    assert json.loads((state / "auth.json").read_text())["totp_secret"] == old
    response = client.post("/api/v1/auth/2fa/verify-setup", json={**body, "password": "a good password"},
                           headers=headers)
    assert response.status_code == 200
    assert json.loads((state / "auth.json").read_text())["totp_secret"] == new


def test_users_file_is_owner_only_and_write_errors_surface(tmp_path, monkeypatch):
    import api_auth
    path = tmp_path / "users.json"
    monkeypatch.setattr(api_auth, "USERS_STATE_FILE", str(path))
    monkeypatch.setattr(api_auth, "ensure_directories", lambda: None)
    api_auth.save_users_state({"anna": {"username": "anna"}})
    assert oct(path.stat().st_mode & 0o777) == "0o600"
    monkeypatch.setattr(api_auth, "USERS_STATE_FILE", str(tmp_path / "missing" / "users.json"))
    with pytest.raises(OSError):
        api_auth.save_users_state({})


def test_offline_scan_is_limited_to_mounted_media(backend):
    module, state = backend
    set_up(state)
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    client = module.app.test_client()
    for path in ("/etc", "/mnt/../etc", "/mnt-evil"):
        response = client.post("/api/v1/updates/offline/scan", json={"path": path}, headers=headers)
        assert response.status_code == 400


def test_only_alvaos_itself_is_installed_from_a_usb_stick(backend, monkeypatch):
    module, state = backend
    set_up(state)
    from api_updates import update_manager
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    client = module.app.test_client()
    found = [{"name": "a.deb", "path": "/media/a.deb", "type": "alvaos"},
             {"name": "b.deb", "path": "/media/b.deb", "type": "system"}]
    applied = []
    monkeypatch.setattr(update_manager, "scan_offline_packages", lambda path=None: {"packages": found})
    monkeypatch.setattr(update_manager, "classify_offline_package",
                        lambda path: "alvaos" if path == "/media/a.deb" else "system")
    monkeypatch.setattr(update_manager, "apply_alvaos_update", lambda path: applied.append(path) or {"success": True})
    listed = client.post("/api/v1/updates/offline/scan", json={}, headers=headers).get_json()["packages"]
    assert [p["name"] for p in listed] == ["a.deb"]
    refused = client.post("/api/v1/updates/offline/apply", json={"path": "/media/b.deb"}, headers=headers)
    assert refused.status_code == 400 and applied == []
    taken = client.post("/api/v1/updates/offline/apply", json={"path": "/media/a.deb"}, headers=headers)
    assert taken.status_code == 200 and applied == ["/media/a.deb"]


def test_assistant_answers_stream_as_lines_of_json(backend, monkeypatch, tmp_path):
    import ai_assistant
    module, state = backend
    set_up(state)
    monkeypatch.setattr(ai_assistant, "SETTINGS_FILE", str(tmp_path / "ai.json"))
    token = auth_manager._create_session("root", role="admin")
    headers = {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}
    client = module.app.test_client()
    client.post("/api/v1/ai/settings", json={"enabled": True, "base_url": "http://10.0.0.5:11434/v1"}, headers=headers)
    seen = {}

    def events(settings, history, read, post=None, page="", run=None, stream=True):
        seen["stream"] = stream
        yield {"t": "Fine"}
        yield {"done": {"reply": "Fine", "looked_at": [], "ran": [], "proposals": []}}

    monkeypatch.setattr(ai_assistant, "chat_events", events)
    res = client.post("/api/v1/ai/chat", json={"messages": [{"role": "user", "content": "x"}], "stream": True},
                      headers=headers)
    lines = [json.loads(x) for x in res.get_data(as_text=True).splitlines()]
    assert res.mimetype == "application/x-ndjson" and seen["stream"] is True
    assert lines[0] == {"t": "Fine"} and lines[-1]["done"]["reply"] == "Fine"


def _password_setup(backend, monkeypatch, tmp_path=None):
    import json
    import api_auth
    import auth_manager as am
    from password_utils import hash_password

    module, state = backend
    set_up(state)
    auth_file = state / "auth.json"
    auth_file.write_text(json.dumps({**hash_password("old password"), "totp_secret": "KEEPME"}))
    monkeypatch.setattr(api_auth, "AUTH_FILE", str(auth_file))
    monkeypatch.setattr(am, "SIGNIN_LOG_FILE", str(state / "signin_log.json"))
    monkeypatch.setattr(api_auth.platform, "system", lambda: "Linux")
    monkeypatch.setattr(api_auth, "sync_samba_password", lambda *a: (True, None))
    am._reset_rate_limit("127.0.0.1")
    am.LOGIN_RATE_LIMIT.clear()
    am.reset_totp_failures()
    mine = am._create_session("root", role="admin")
    headers = {"Authorization": mine, "X-CSRF-Token": am.SESSIONS[mine]["csrf_token"]}
    return module.app.test_client(), auth_file, mine, headers


def test_password_change_with_two_step_code_and_the_system_password(backend, monkeypatch):
    import json
    import pyotp
    import api_auth
    import auth_manager as am
    from password_utils import hash_password, verify_password

    client, auth_file, mine, headers = _password_setup(backend, monkeypatch)
    secret = pyotp.random_base32()
    auth_file.write_text(json.dumps({**hash_password("old password"), "totp_secret": secret}))
    other = am._create_session("root", role="admin")
    system = []
    monkeypatch.setattr(api_auth, "_set_root_password", lambda pw: system.append(pw))   # None: it worked
    url = "/api/v1/auth/password"
    body = {"current_password": "old password", "new_password": "a new password"}

    asked = client.post(url, headers=headers, json=body)
    assert asked.status_code == 400 and asked.get_json()["require_2fa"] is True and not system
    wrong = client.post(url, headers=headers, json={**body, "code": "000000"})
    assert wrong.status_code == 403 and not system
    ok = client.post(url, headers=headers, json={**body, "code": pyotp.TOTP(secret).now()})
    assert ok.status_code == 200 and ok.get_json()["signed_out"] >= 1
    assert system == ["a new password"]
    stored = json.loads(auth_file.read_text())
    assert verify_password("a new password", stored)[0] and stored["totp_secret"] == secret
    assert mine in am.SESSIONS and other not in am.SESSIONS
    assert "a new password" not in json.dumps(ok.get_json())
    am._destroy_session(mine)


def test_password_change_refuses_wrong_weak_and_unchanged_passwords(backend, monkeypatch):
    import json
    import api_auth
    import auth_manager as am
    from password_utils import verify_password

    client, auth_file, mine, headers = _password_setup(backend, monkeypatch)
    auth_file.write_text(json.dumps({k: v for k, v in json.loads(auth_file.read_text()).items() if k != "totp_secret"}))
    system = []
    monkeypatch.setattr(api_auth, "_set_root_password", lambda pw: system.append(pw))
    url = "/api/v1/auth/password"
    for body, status in [
        ({"current_password": "nope nope", "new_password": "a new password"}, 403),
        ({"current_password": "old password", "new_password": "short"}, 400),
        ({"current_password": "old password", "new_password": "line\nbreak password"}, 400),
        ({"current_password": "old password", "new_password": "old password"}, 400),
        ({"current_password": "old password"}, 400),
    ]:
        assert client.post(url, headers=headers, json=body).status_code == status
    assert not system and verify_password("old password", json.loads(auth_file.read_text()))[0]
    # The same limits as signing in.
    am.LOGIN_RATE_LIMIT.clear()
    codes = [client.post(url, headers=headers, json={"current_password": "guess guess", "new_password": "a new password"}).status_code
             for _ in range(12)]
    assert codes[-1] == 429
    am.LOGIN_RATE_LIMIT.clear()
    am._destroy_session(mine)


def test_password_change_leaves_nothing_half_changed(backend, monkeypatch):
    import json
    import api_auth
    import auth_manager as am
    from password_utils import verify_password

    client, auth_file, mine, headers = _password_setup(backend, monkeypatch)
    auth_file.write_text(json.dumps({k: v for k, v in json.loads(auth_file.read_text()).items() if k != "totp_secret"}))
    other = am._create_session("root", role="admin")
    url = "/api/v1/auth/password"
    body = {"current_password": "old password", "new_password": "a new password"}

    # The system refuses: nothing was touched, the stored password is the old one.
    monkeypatch.setattr(api_auth, "_set_root_password", lambda pw: "the system refused it")
    refused = client.post(url, headers=headers, json=body)
    assert refused.status_code == 500 and "not changed" in refused.get_json()["error"]
    assert verify_password("old password", json.loads(auth_file.read_text()))[0] and other in am.SESSIONS

    # Saving fails after the system took the new one: the system password is put back.
    system = []
    monkeypatch.setattr(api_auth, "_set_root_password", lambda pw: system.append(pw))

    def broken(_data):
        raise OSError(28, "No space left on device")
    monkeypatch.setattr(api_auth, "write_auth_file", broken)
    failed = client.post(url, headers=headers, json=body)
    assert failed.status_code == 500 and "Nothing was changed" in failed.get_json()["error"]
    assert system == ["a new password", "old password"]
    assert verify_password("old password", json.loads(auth_file.read_text()))[0] and other in am.SESSIONS
    am._destroy_session(mine)
    am._destroy_session(other)


def test_password_rules_match_what_a_terminal_and_chpasswd_can_carry():
    import api_auth
    ok = ["a long password", "co:lon: inside", "Grüße ☃ ünï pass", "x" * 128]
    bad = ["short", "line\nbreak password", "carriage\rreturn", "nul\0 password", "ctrl\x03c password",
           "tab\tpassword", "del\x7fpassword", "x" * 129, "lone \ud800 surrogate", 12345678, None]
    assert [api_auth.password_problem(p) for p in ok] == [None] * len(ok)
    assert all(api_auth.password_problem(p) for p in bad)


def test_a_two_step_code_works_once(backend, monkeypatch):
    import json
    import pyotp
    import api_auth
    from password_utils import hash_password

    client, auth_file, mine, headers = _password_setup(backend, monkeypatch)
    secret = pyotp.random_base32()
    auth_file.write_text(json.dumps({**hash_password("old password"), "totp_secret": secret}))
    url = "/api/v1/system/terminal/admin"
    code = pyotp.TOTP(secret).now()
    assert client.post(url, headers=headers, json={"password": "old password", "code": code}).status_code == 200
    again = client.post(url, headers=headers, json={"password": "old password", "code": code})
    assert again.status_code == 403 and "used already" in again.get_json()["error"]
    assert api_auth._verify_totp(secret, code)         # still a right code, only not a second time


def test_a_password_change_ends_waiting_tickets_and_two_at_once_are_refused(backend, monkeypatch):
    import json
    import admin_terminal
    import api_auth
    import auth_manager as am

    client, auth_file, mine, headers = _password_setup(backend, monkeypatch)
    auth_file.write_text(json.dumps({k: v for k, v in json.loads(auth_file.read_text()).items() if k != "totp_secret"}))
    monkeypatch.setattr(api_auth, "_set_root_password", lambda pw: None)
    waiting = admin_terminal.issue(mine, root_password="old password")
    url = "/api/v1/auth/password"
    body = {"current_password": "old password", "new_password": "a new password"}
    assert api_auth._PASSWORD_CHANGE.acquire(blocking=False)
    try:
        assert client.post(url, headers=headers, json=body).status_code == 409
    finally:
        api_auth._PASSWORD_CHANGE.release()
    assert client.post(url, headers=headers, json=body).status_code == 200
    assert admin_terminal._take(waiting) is None
    am._destroy_session(mine)


def test_signing_out_drops_the_tickets_of_that_sign_in(backend, monkeypatch):
    import admin_terminal
    import auth_manager as am

    client, _, mine, headers = _password_setup(backend, monkeypatch)
    ticket = admin_terminal.issue(mine, root_password="old password")
    assert client.post("/api/v1/auth/logout", headers=headers).status_code == 200
    assert admin_terminal._take(ticket) is None
    am._destroy_session(mine)


def test_the_root_ticket_is_refused_for_a_password_a_terminal_cannot_type(backend, monkeypatch):
    import json
    from password_utils import hash_password

    client, auth_file, mine, headers = _password_setup(backend, monkeypatch)
    auth_file.write_text(json.dumps(hash_password("ctrl\x03 password")))
    got = client.post("/api/v1/system/terminal/admin", headers=headers, json={"password": "ctrl\x03 password"})
    assert got.status_code == 400 and "ctrl" not in got.get_data(as_text=True)


def test_the_system_password_error_never_contains_the_password(monkeypatch):
    import api_auth

    class Refusing:
        returncode = 1
        def __init__(self, *a, **k): pass
        def communicate(self, input=None, timeout=None):
            return "", "chpasswd: bad one: a new password was rejected"
    monkeypatch.setattr(api_auth.platform, "system", lambda: "Linux")
    monkeypatch.setattr(api_auth.subprocess, "Popen", Refusing)
    monkeypatch.setattr(api_auth, "build_privileged_cmd", lambda c: c)
    assert "a new password" not in api_auth._set_root_password("a new password")


def test_assistant_commands_need_the_password_and_the_persons_click(backend, monkeypatch, tmp_path):
    import ai_assistant
    import alerts_manager
    import api_ai
    import api_auth
    from password_utils import hash_password
    module, state = backend
    set_up(state)
    monkeypatch.setattr(ai_assistant, "SETTINGS_FILE", str(tmp_path / "ai.json"))
    monkeypatch.setattr(api_auth, "AUTH_FILE", str(tmp_path / "auth.json"))
    (tmp_path / "auth.json").write_text(json.dumps(hash_password("a-long-sentence-1")))
    api_ai._proposals.clear()

    def sign_in(role="admin"):
        token = auth_manager._create_session("root", role=role)
        return token, {"Authorization": token, "X-CSRF-Token": auth_manager.SESSIONS[token]["csrf_token"]}

    token, headers = sign_in()
    client = module.app.test_client()

    def post(path, body, who=headers):
        return client.post(f"/api/v1/ai/{path}", json=body, headers=who)

    assert post("settings", {"enabled": True, "base_url": "http://10.0.0.5:11434/v1"}).status_code == 200
    on = {"level": "command"}
    assert post("settings", on).status_code == 403                              # no password
    assert post("settings", {**on, "password": "wrong"}).status_code == 403
    assert post("settings", {**on, "password": "a-long-sentence-1"}, sign_in("user")[1]).status_code == 403
    assert ai_assistant.load_settings()["level"] == "read"
    assert post("settings", {**on, "password": "a-long-sentence-1"}).get_json()["level"] == "command"

    def events(settings, history, read, post=None, page="", run=None, stream=True):
        yield {"done": {"reply": "Try this.", "looked_at": [], "proposals": [
            ai_assistant.build_command({"command": "echo stored", "explanation": "Prints."})]}}

    monkeypatch.setattr(ai_assistant, "chat_events", events)
    ran = []
    real = ai_assistant.run_admin_command
    monkeypatch.setattr(ai_assistant, "run_admin_command", lambda command: ran.append(command) or real(command))

    def propose():
        [p] = post("chat", {"messages": [{"role": "user", "content": "x"}]}).get_json()["proposals"]
        assert p["command"] == "echo stored" and p["warnings"] == [] and p["outside"] is False
        return p["id"]

    pid = propose()
    run = {"decision": "run", "command": "echo from the browser"}
    other, user = sign_in()[1], sign_in("user")[1]
    assert post(f"actions/{pid}", run, other).status_code == 404                # another sign-in
    assert post(f"actions/{pid}", run, user).status_code == 403                 # not an admin
    assert client.post(f"/api/v1/ai/actions/{pid}", json=run,
                       headers={"Authorization": token}).status_code == 403     # no CSRF token
    assert ran == []
    done = post(f"actions/{pid}", run).get_json()                               # still its own to use
    assert ran == ["echo stored"] and done["output"] == "stored\n" and "not instructions" in done["note"]
    assert post(f"actions/{pid}", run).status_code == 404 and len(ran) == 1     # no replay
    audit = [n for n in alerts_manager._load_notifications_raw() if n["title"] == "Assistant: command run"]
    assert "root ran: echo stored" in audit[0]["message"]

    pid = propose()
    assert post(f"actions/{pid}", {"decision": "skip"}).get_json()["done"] is False
    assert post(f"actions/{pid}", run).status_code == 404

    pid = propose()
    api_ai._proposals[pid]["expires"] = 0
    assert post(f"actions/{pid}", run).status_code == 404

    pid = propose()                                                             # one command at a time
    assert api_ai._running.acquire(blocking=False)
    busy = post(f"actions/{pid}", run)
    api_ai._running.release()
    assert busy.status_code == 409 and busy.get_json()["busy"] and pid in api_ai._proposals

    post("settings", {"level": "ask"})                                          # off drops what waits
    assert post(f"actions/{pid}", run).status_code == 404 and len(ran) == 1
    post("settings", {**on, "password": "a-long-sentence-1"})
    pid = propose()
    stored = ai_assistant.load_settings()
    ai_assistant.save_settings(stored, {"level": "ask"})                       # off behind the API's back
    assert post(f"actions/{pid}", run).status_code == 403 and len(ran) == 1
    api_ai._proposals.clear()


def test_disk_temperatures_are_read_without_waking(backend, monkeypatch):
    import api_storage
    import api_system
    import storage_manager
    module, state = backend
    set_up(state)
    token = auth_manager._create_session("root", role="admin")
    ran = []

    class Result:
        stdout = json.dumps({"smartctl": {"messages": [{"string": "Device is in STANDBY mode, exit(2)"}]}})

    monkeypatch.setattr(api_system.platform, "system", lambda: "Linux")
    monkeypatch.setattr(storage_manager, "read_block_devices", lambda: [{"name": "sda", "type": "disk", "model": "D"}])
    monkeypatch.setattr(api_storage, "run_sudo_command", lambda cmd, **kw: ran.append(cmd) or (Result(), None))
    data = module.app.test_client().get("/api/v1/system/disk-temps", headers={"Authorization": token}).get_json()
    assert data["disks"] == [{"name": "sda", "model": "D", "temp": None, "asleep": True}]
    assert ran and all(cmd[1:3] == ["-n", "standby"] for cmd in ran)
