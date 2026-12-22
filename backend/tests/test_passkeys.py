"""Passkeys (backend/passkeys.py): every way a registration or sign-in is refused,
and the routes of the admin interface and the Hub. A small software
authenticator stands in for the device."""

import base64
import hashlib
import json
import secrets
import socket

import pytest

pytest.importorskip("flask")
pytest.importorskip("fido2")

from cryptography.hazmat.primitives import hashes  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec, ed25519, padding, rsa  # noqa: E402
from fido2 import cbor  # noqa: E402

import api_auth  # noqa: E402
import auth_manager  # noqa: E402
import files_server as fs  # noqa: E402
import passkeys  # noqa: E402
from password_utils import hash_password  # noqa: E402

CTX = {"rp_id": "alvanas.local", "origin": "https://alvanas.local:8443"}
UP, UV, AT = 0x01, 0x04, 0x40


def b64(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def unb64(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class Device:
    """One discoverable credential."""

    def __init__(self, alg=-7, credential_id=None):
        self.alg = alg
        self.id = credential_id or secrets.token_bytes(20)
        self.count = 0
        self.handle = b""
        if alg == -7:
            self.key = ec.generate_private_key(ec.SECP256R1())
            numbers = self.key.public_key().public_numbers()
            self.cose = {1: 2, 3: -7, -1: 1, -2: numbers.x.to_bytes(32, "big"), -3: numbers.y.to_bytes(32, "big")}
        elif alg == -257:
            self.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
            numbers = self.key.public_key().public_numbers()
            self.cose = {1: 3, 3: -257, -1: numbers.n.to_bytes(256, "big"), -2: numbers.e.to_bytes(3, "big")}
        else:
            self.key = ed25519.Ed25519PrivateKey.generate()
            self.cose = {1: 1, 3: -8, -1: 6, -2: self.key.public_key().public_bytes_raw()}

    def sign(self, data):
        if self.alg == -7:
            return self.key.sign(data, ec.ECDSA(hashes.SHA256()))
        if self.alg == -257:
            return self.key.sign(data, padding.PKCS1v15(), hashes.SHA256())
        return self.key.sign(data)

    def client_data(self, kind, options, origin, extra=None):
        data = {"type": kind, "challenge": options["challenge"], "origin": origin, "crossOrigin": False}
        data.update(extra or {})
        return json.dumps(data).encode()

    def create(self, options, origin=CTX["origin"], rp=None, flags=UP | UV | AT, kind="webauthn.create", extra=None):
        self.handle = unb64(options["user"]["id"])
        client = self.client_data(kind, options, origin, extra)
        auth = (hashlib.sha256((rp or options["rp"]["id"]).encode()).digest() + bytes([flags])
                + self.count.to_bytes(4, "big") + b"\0" * 16 + len(self.id).to_bytes(2, "big") + self.id
                + cbor.encode(self.cose))
        obj = cbor.encode({"fmt": "none", "attStmt": {}, "authData": auth})
        return {"id": b64(self.id), "response": {"clientDataJSON": b64(client), "attestationObject": b64(obj)}}

    def get(self, options, origin=CTX["origin"], rp=None, flags=UP | UV, count=None, kind="webauthn.get",
            extra=None, handle=None):
        client = self.client_data(kind, options, origin, extra)
        auth = (hashlib.sha256((rp or options["rpId"]).encode()).digest() + bytes([flags])
                + (self.count if count is None else count).to_bytes(4, "big"))
        signature = self.sign(auth + hashlib.sha256(client).digest())
        return {"id": b64(self.id), "response": {
            "clientDataJSON": b64(client), "authenticatorData": b64(auth), "signature": b64(signature),
            "userHandle": b64(self.handle if handle is None else handle)}}


@pytest.fixture(autouse=True)
def nas_name(monkeypatch):
    monkeypatch.setattr(socket, "gethostname", lambda: "AlvaNas")
    monkeypatch.setattr(passkeys, "ENABLED", True)   # off in 1.0, still tested


def register(device=None, account="admin", tag="", **wrong):
    device = device or Device()
    options = passkeys.register_begin(account, account, CTX, "bind", "1.1.1.1")
    passkeys.register_finish(account, CTX, "bind", device.create(options, **wrong), "Laptop", tag)
    return device


def login(device, realm="admin", ctx=CTX, account_ok=None, **wrong):
    options = passkeys.login_begin(realm, ctx, "1.1.1.1")
    return passkeys.login_finish(realm, ctx, device.get(options, **wrong), account_ok)


def refused(reason, call, *args, **kwargs):
    with pytest.raises(passkeys.PasskeyError) as caught:
        call(*args, **kwargs)
    assert caught.value.reason == reason


@pytest.mark.parametrize("alg", [-7, -257, -8])
def test_register_and_sign_in_with_each_key_kind(alg):
    device = register(Device(alg))
    record = login(device)
    assert record["account"] == "admin" and record["last_used_at"]


def test_the_name_must_be_local_and_https():
    class Request:
        def __init__(self, host, secure=True):
            self.host, self.is_secure = host, secure

    assert passkeys.context(Request("alvanas.local:8443")) == {
        "rp_id": "alvanas.local", "origin": "https://alvanas.local:8443"}
    assert passkeys.context(Request("ALVANAS.local:8443"))["origin"] == "https://alvanas.local:8443"
    for request in (Request("192.168.1.5:8443"), Request("alvanas:8443"), Request("alvanas.local.evil.example"),
                    Request("alvanas.local:8443", secure=False), Request("127.0.0.1:18090", secure=False),
                    Request("[fe80::1]:8443"), Request("alvanas.local:x")):
        assert passkeys.context(request) is None, request.host


@pytest.mark.parametrize("wrong, reason", [
    ({"origin": "https://evil.example"}, "origin"),
    ({"origin": "http://alvanas.local:8443"}, "origin"),
    ({"origin": "https://alvanas.local:9999"}, "origin"),
    ({"extra": {"crossOrigin": True}}, "origin"),
    ({"extra": {"topOrigin": "https://evil.example"}}, "origin"),
    ({"rp": "other.local"}, "rp_id"),
    ({"flags": UV | AT}, "user_presence"),
    ({"flags": UP | AT}, "user_verification"),
    ({"kind": "webauthn.get"}, "type"),
])
def test_registration_refusals(wrong, reason):
    refused(reason, register, **wrong)
    assert passkeys.records() == []


@pytest.mark.parametrize("wrong, reason", [
    ({"origin": "https://evil.example"}, "origin"),
    ({"rp": "other.local"}, "rp_id"),
    ({"flags": UV}, "user_presence"),
    ({"flags": UP}, "user_verification"),
    ({"kind": "webauthn.create"}, "type"),
    ({"handle": b"someone else"}, "user_handle"),
    ({"handle": b""}, "malformed"),
    ({"extra": {"challenge": b64(b"x" * 32)}}, "challenge"),
])
def test_sign_in_refusals(wrong, reason):
    device = register()
    refused(reason, login, device, **wrong)


def test_a_challenge_works_once_and_only_for_its_flow():
    device = register()
    options = passkeys.login_begin("admin", CTX, "c")
    answer = device.get(options)
    passkeys.login_finish("admin", CTX, answer)
    refused("challenge", passkeys.login_finish, "admin", CTX, answer)
    # a challenge for the Hub does not work on the admin page, and the other way round
    for made, used in (("hub", "admin"), ("admin", "hub")):
        options = passkeys.login_begin(made, CTX, "c")
        refused("challenge", passkeys.login_finish, used, CTX, device.get(options))
    # a registration challenge bound to another session
    options = passkeys.register_begin("admin", "admin", CTX, "session-a", "c")
    refused("challenge", passkeys.register_finish, "admin", CTX, "session-b", Device().create(options), "x")
    # a login challenge is not a registration challenge
    login_options = passkeys.login_begin("admin", CTX, "c")
    options = {**options, "challenge": login_options["challenge"]}
    refused("challenge", passkeys.register_finish, "admin", CTX, "admin", Device().create(options), "x")


def test_each_service_takes_only_its_own_port():
    class Request:
        def __init__(self, host):
            self.host, self.is_secure = host, True

    for host in ("alvanas.local", "alvanas.local:443", "alvanas.local:9444", "alvanas.local:9443"):
        assert passkeys.context(Request(host), "web") is None
    for host in ("alvanas.local", "alvanas.local:9444", "alvanas.local:8443"):
        assert passkeys.context(Request(host), "files") is None
    assert passkeys.context(Request("alvanas.local:9443"), "files")["origin"] == "https://alvanas.local:9443"


def test_a_challenge_runs_out(monkeypatch):
    device = register()
    options = passkeys.login_begin("admin", CTX, "c")
    for entry in passkeys._challenges.values():
        entry["expires"] -= passkeys.CHALLENGE_SECONDS + 1
    refused("challenge", passkeys.login_finish, "admin", CTX, device.get(options))


def test_one_address_cannot_fill_the_memory():
    for _ in range(passkeys.MAX_CHALLENGES_PER_CLIENT * 3):
        passkeys.login_begin("admin", CTX, "noisy")
    assert len(passkeys._challenges) == passkeys.MAX_CHALLENGES_PER_CLIENT
    for n in range(passkeys.MAX_CHALLENGES + 20):
        passkeys.login_begin("admin", CTX, f"c{n}")
    assert len(passkeys._challenges) == passkeys.MAX_CHALLENGES


def test_a_wrong_signature_and_a_foreign_credential():
    device = register()
    other = Device(credential_id=device.id)
    other.handle = device.handle
    refused("signature", login, other)
    stranger = Device()
    stranger.handle = device.handle
    refused("unknown_credential", login, stranger)


def test_a_person_cannot_sign_in_as_admin():
    anna = register(account="user:anna")
    refused("wrong_account", login, anna)
    assert login(anna, "hub")["account"] == "user:anna"
    refused("account_gone", login, anna, "hub", account_ok=lambda record: False)


def test_the_counter_may_not_go_back():
    device = register()
    assert login(device, count=5)["sign_count"] == 5
    refused("counter", login, device, count=5)
    refused("counter", login, device, count=3)
    refused("counter", login, device, count=0)
    assert login(device, count=6)["sign_count"] == 6
    silent = register()                       # authenticators that do not count
    login(silent, count=0)
    login(silent, count=0)


def test_renaming_the_nas_ends_the_passkeys(monkeypatch):
    device = register()
    monkeypatch.setattr(socket, "gethostname", lambda: "newname")
    assert passkeys.listing("admin")[0]["works"] is False
    new = {"rp_id": "newname.local", "origin": "https://newname.local:8443"}
    assert passkeys.usable("admin", new) is False
    refused("unknown_credential", login, device, ctx=new, origin=new["origin"])


def test_bad_keys_and_bad_input_are_refused():
    weak = Device(-257)
    weak.key = rsa.generate_private_key(public_exponent=65537, key_size=1024)
    weak.cose[-1] = weak.key.public_key().public_numbers().n.to_bytes(128, "big")
    refused("algorithm", register, weak)
    off_curve = Device()
    off_curve.cose[-2] = b"\1" * 32
    refused("algorithm", register, off_curve)
    other = Device()
    other.cose[3] = -35
    refused("algorithm", register, other)
    options = passkeys.register_begin("admin", "admin", CTX, "bind", "c")
    good = Device().create(options)
    for bad in (None, "x", [], {}, {"id": 5, "response": {}}, {**good, "id": "!!!"},
                {**good, "response": {**good["response"], "clientDataJSON": b64(b"not json")}},
                {**good, "response": {**good["response"], "clientDataJSON": b64(b"[1]")}},
                {**good, "response": {**good["response"], "clientDataJSON": "A" * 20000}},
                {**good, "response": {"clientDataJSON": good["response"]["clientDataJSON"]}}):
        refused("malformed", passkeys.register_finish, "admin", CTX, "bind", bad, "x")
    for broken in (b"\xff" * 10, cbor.encode({"fmt": "none"}), cbor.encode([1, 2]),
                   cbor.encode({"fmt": "none", "attStmt": {}, "authData": b"short"})):
        options = passkeys.register_begin("admin", "admin", CTX, "bind", "c")
        answer = Device().create(options)
        answer["response"]["attestationObject"] = b64(broken)
        refused("malformed", passkeys.register_finish, "admin", CTX, "bind", answer, "x")
    device = register()
    options = passkeys.login_begin("admin", CTX, "c")
    answer = device.get(options)
    answer["response"]["authenticatorData"] = b64(b"short")
    refused("malformed", passkeys.login_finish, "admin", CTX, answer)


def test_the_credential_id_must_match_and_is_not_added_twice():
    device = register()
    options = passkeys.register_begin("user:anna", "anna", CTX, "bind", "c")
    refused("already_registered", passkeys.register_finish, "user:anna", CTX, "bind", device.create(options), "x")
    options = passkeys.register_begin("admin", "admin", CTX, "bind", "c")
    answer = Device().create(options)
    answer["id"] = b64(b"another id")
    refused("credential_id", passkeys.register_finish, "admin", CTX, "bind", answer, "x")


def test_no_credentials_are_listed_to_strangers_and_the_existing_ones_excluded():
    device = register()
    assert passkeys.login_begin("admin", CTX, "c")["allowCredentials"] == []
    options = passkeys.register_begin("admin", "admin", CTX, "bind", "c")
    assert options["excludeCredentials"] == [{"type": "public-key", "id": b64(device.id)}]
    assert options["attestation"] == "none"
    assert options["authenticatorSelection"]["userVerification"] == "required"


def test_the_file_is_private_and_a_damaged_one_is_kept(tmp_path):
    register()
    path = passkeys.PASSKEYS_FILE
    import os
    assert oct(os.stat(path).st_mode & 0o777) == "0o600"
    with open(path, "w") as f:
        f.write("{ not json")
    assert passkeys.records() == [] and passkeys.usable("admin", CTX) is False
    register()
    assert len(passkeys.records()) == 1
    with open(f"{path}.damaged") as f:
        assert f.read() == "{ not json"


def test_without_the_library_nothing_is_offered(monkeypatch):
    monkeypatch.setattr(passkeys, "_library", lambda: None)
    assert passkeys.available() is False

    class Request:
        host, is_secure = "alvanas.local:8443", True

    assert passkeys.context(Request()) is None


# ── The routes ───────────────────────────────────────────────────────────────

BASE = "https://alvanas.local:8443"
HUB = "https://alvanas.local:9443"


@pytest.fixture
def admin(tmp_path, monkeypatch):
    """The admin API on temp files. The test client's requests look like HTTPS under the NAS's name."""
    auth = tmp_path / "auth.json"
    auth.write_text(json.dumps(hash_password("admin-pass-1")))
    monkeypatch.setattr(api_auth, "AUTH_FILE", str(auth))
    monkeypatch.setattr(auth_manager, "AUTH_FILE", str(auth))
    monkeypatch.setattr(api_auth, "is_setup_complete", lambda: True)
    monkeypatch.setattr(api_auth, "ensure_directories", lambda: None)
    monkeypatch.setattr(auth_manager, "ensure_directories", lambda: None)
    auth_manager.LOGIN_RATE_LIMIT.clear()
    from flask import Flask
    app = Flask(__name__)
    app.register_blueprint(api_auth.bp)
    client = app.test_client()
    token = auth_manager._create_session("root", role="admin")
    client.signed = {"Authorization": token}
    yield client
    auth_manager.LOGIN_RATE_LIMIT.clear()


def add_admin_passkey(client, device):
    begin = client.post("/api/v1/auth/passkeys/register/begin", json={"password": "admin-pass-1"},
                        headers=client.signed, base_url=BASE)
    assert begin.status_code == 200, begin.get_json()
    done = client.post("/api/v1/auth/passkeys/register/finish",
                       json={"credential": device.create(begin.get_json()["options"]), "name": "Laptop"},
                       headers=client.signed, base_url=BASE)
    assert done.status_code == 200, done.get_json()


def test_admin_adds_uses_and_removes_a_passkey(admin):
    assert admin.get("/api/v1/auth/passkey/status", base_url=BASE).get_json() == {"offer": False}
    assert admin.post("/api/v1/auth/passkey/login/begin", base_url=BASE).status_code == 404
    device = Device()
    add_admin_passkey(admin, device)
    assert admin.get("/api/v1/auth/passkey/status", base_url=BASE).get_json() == {"offer": True}
    for url in ("http://alvanas.local:8080", "https://192.168.1.2:8443"):
        assert admin.get("/api/v1/auth/passkey/status", base_url=url).get_json() == {"offer": False}
    options = admin.post("/api/v1/auth/passkey/login/begin", base_url=BASE).get_json()["options"]
    done = admin.post("/api/v1/auth/passkey/login/finish", json={"credential": device.get(options)}, base_url=BASE)
    assert done.status_code == 200
    token = done.get_json()["token"]
    assert auth_manager.SESSIONS[token]["role"] == "admin" and "last_signin" in done.get_json()
    listed = admin.get("/api/v1/auth/passkeys", headers=admin.signed, base_url=BASE).get_json()
    assert listed["can_add"] and listed["passkeys"][0]["name"] == "Laptop" and listed["passkeys"][0]["last_used_at"]
    assert admin.get("/api/v1/auth/passkeys", headers=admin.signed).get_json()["can_add"] is False
    url = f"/api/v1/auth/passkeys/{listed['passkeys'][0]['id']}/remove"
    assert admin.post(url, json={"password": "no"}, headers=admin.signed).status_code == 403
    assert admin.post(url, json={"password": "admin-pass-1"}, headers=admin.signed).status_code == 200
    assert admin.post(url, json={"password": "admin-pass-1"}, headers=admin.signed).status_code == 404


def test_the_list_says_whether_anyone_has_a_passkey(admin):
    def listed():
        return admin.get("/api/v1/auth/passkeys", headers=admin.signed, base_url=BASE).get_json()

    assert listed()["anyone"] is False
    register(account="user:anna")
    assert listed()["anyone"] is True and listed()["passkeys"] == []


def test_adding_needs_the_session_password_and_a_secure_address(admin):
    url = "/api/v1/auth/passkeys/register/begin"
    assert admin.post(url, json={"password": "admin-pass-1"}, base_url=BASE).status_code == 401
    assert admin.post(url, json={"password": "wrong"}, headers=admin.signed, base_url=BASE).status_code == 403
    assert admin.post(url, json={"password": "admin-pass-1"}, headers=admin.signed).status_code == 400


def test_adding_and_removing_ask_for_the_2fa_code(admin):
    pyotp = pytest.importorskip("pyotp")
    secret = pyotp.random_base32()
    data = json.loads(open(api_auth.AUTH_FILE).read())
    auth_manager.write_auth_file({**data, "totp_secret": secret})
    url = "/api/v1/auth/passkeys/register/begin"
    ask = admin.post(url, json={"password": "admin-pass-1"}, headers=admin.signed, base_url=BASE)
    assert ask.status_code == 400 and ask.get_json()["require_2fa"]
    ok = admin.post(url, json={"password": "admin-pass-1", "code": pyotp.TOTP(secret).now()},
                    headers=admin.signed, base_url=BASE)
    assert ok.status_code == 200
    # ...but signing in with it asks for no code
    device = register()
    options = admin.post("/api/v1/auth/passkey/login/begin", base_url=BASE).get_json()["options"]
    done = admin.post("/api/v1/auth/passkey/login/finish", json={"credential": device.get(options)}, base_url=BASE)
    assert done.status_code == 200 and "token" in done.get_json()


def test_failed_passkey_sign_ins_are_limited_and_logged(admin):
    device = register()
    for _ in range(auth_manager.LOGIN_MAX_ATTEMPTS):
        options = admin.post("/api/v1/auth/passkey/login/begin", base_url=BASE).get_json()["options"]
        done = admin.post("/api/v1/auth/passkey/login/finish",
                          json={"credential": device.get(options, flags=UP)}, base_url=BASE)
        assert done.status_code == 401
    assert auth_manager._read_signin_log()["failed"]
    assert admin.post("/api/v1/auth/passkey/login/finish", json={}, base_url=BASE).status_code == 429
    # the same limit as passwords
    assert admin.post("/api/v1/auth/login", json={"password": "admin-pass-1"}).status_code == 429


def test_changing_the_password_keeps_passkeys_unless_asked(admin, monkeypatch):
    monkeypatch.setattr(api_auth, "_set_root_password", lambda p: None)
    monkeypatch.setattr(api_auth, "sync_samba_password", lambda *a: (True, None))
    monkeypatch.setattr(api_auth, "_note_password_change", lambda *a, **k: None)
    register()
    url = "/api/v1/auth/password"
    body = {"current_password": "admin-pass-1", "new_password": "admin-pass-2"}
    assert admin.post(url, json=body, headers=admin.signed).status_code == 200
    assert len(passkeys.records("admin")) == 1
    body = {"current_password": "admin-pass-2", "new_password": "admin-pass-3", "remove_passkeys": True}
    assert admin.post(url, json=body, headers=admin.signed).status_code == 200
    assert passkeys.records("admin") == []


@pytest.fixture
def hub(tmp_path, monkeypatch):
    users = {"anna": {"files_auth": hash_password("anna-pass-1")}}
    for name, data in (("users.json", users), ("shares.json", {}), ("auth.json", hash_password("admin-pass-1"))):
        (tmp_path / name).write_text(json.dumps(data))
    for attr, name in (("USERS_FILE", "users.json"), ("SHARES_FILE", "shares.json"), ("AUTH_FILE", "auth.json"),
                       ("SESSIONS_FILE", "files_sessions.json")):
        monkeypatch.setattr(fs, attr, str(tmp_path / name))
    monkeypatch.setattr(fs, "STATE_DIR", str(tmp_path))
    fs._attempts.clear()
    yield fs.app.test_client()
    fs._attempts.clear()


H = {"X-AlvaOS-Files": "1"}


def add_hub_passkey(client, device, user="anna", password="anna-pass-1"):
    assert client.post("/api/login", json={"username": user, "password": password}, base_url=HUB).status_code == 200
    begin = client.post("/api/passkeys/register/begin", json={"password": password}, headers=H, base_url=HUB)
    assert begin.status_code == 200, begin.get_json()
    done = client.post("/api/passkeys/register/finish", headers=H, base_url=HUB, json={
        "credential": device.create(begin.get_json()["options"], origin=HUB), "name": "Phone"})
    assert done.status_code == 200, done.get_json()


def hub_login(client, device):
    options = client.post("/api/passkey/login/begin", headers=H, base_url=HUB).get_json()["options"]
    return client.post("/api/passkey/login/finish", json={"credential": device.get(options, origin=HUB)},
                       headers=H, base_url=HUB)


def test_a_person_adds_and_signs_in_with_a_passkey_in_the_hub(hub):
    device = Device()
    add_hub_passkey(hub, device)
    hub.post("/api/logout", headers=H, base_url=HUB)
    assert hub.get("/api/passkey/status", base_url=HUB).get_json() == {"offer": True}
    done = hub_login(hub, device)
    assert done.status_code == 200 and done.get_json()["user"] == "anna"
    cookie = done.headers["Set-Cookie"]
    assert "HttpOnly" in cookie and "Secure" in cookie and "SameSite=Strict" in cookie
    assert hub.get("/api/me", base_url=HUB).get_json()["user"] == "anna"
    listed = hub.get("/api/passkeys", base_url=HUB).get_json()
    assert listed["passkeys"][0]["works"]
    url = f"/api/passkeys/{listed['passkeys'][0]['id']}/remove"
    assert hub.post(url, json={"password": "bad"}, headers=H, base_url=HUB).status_code == 403
    assert hub.post(url, json={"password": "anna-pass-1"}, headers=H, base_url=HUB).status_code == 200


def test_hub_requests_from_other_sites_and_unsigned_people_are_refused(hub):
    assert hub.post("/api/passkey/login/begin", base_url=HUB).status_code == 404
    assert hub.get("/api/passkeys", base_url=HUB).status_code == 401
    hub.post("/api/login", json={"username": "anna", "password": "anna-pass-1"}, base_url=HUB)
    assert hub.post("/api/passkeys/register/begin", json={"password": "anna-pass-1"},
                    base_url=HUB).status_code == 403
    hub.post("/api/login", json={"username": "anna", "password": "anna-pass-1"})     # plain HTTP
    assert hub.post("/api/passkeys/register/begin", json={"password": "anna-pass-1"}, headers=H).status_code == 400


def test_a_new_password_or_a_removed_person_ends_the_passkey(hub, tmp_path):
    device = Device()
    add_hub_passkey(hub, device)
    hub.post("/api/logout", headers=H, base_url=HUB)
    users = tmp_path / "users.json"
    users.write_text(json.dumps({"anna": {"files_auth": hash_password("something-else")}}))
    assert hub_login(hub, device).status_code == 401
    users.write_text("{}")
    assert hub_login(hub, device).status_code == 401
    assert hub.get("/api/me", base_url=HUB).status_code == 401


def test_the_admin_uses_one_passkey_for_both(hub):
    device = register()                        # as added on the admin page
    done = hub.post("/api/passkey/login/begin", headers=H, base_url=HUB)
    options = done.get_json()["options"]
    signed = hub.post("/api/passkey/login/finish", json={"credential": device.get(options, origin=HUB)},
                      headers=H, base_url=HUB)
    assert signed.status_code == 200 and signed.get_json()["user"] == "admin"


def test_the_admin_removing_or_resetting_a_person_removes_their_passkeys(admin, tmp_path, monkeypatch):
    users = tmp_path / "users.json"
    users.write_text(json.dumps({"anna": {"username": "anna"}, "ben": {"username": "ben"}}))

    class Done:
        returncode = 0

        def __init__(self, *a, **k):
            pass

        def communicate(self, **k):
            return "", ""

    monkeypatch.setattr(api_auth.subprocess, "Popen", Done)
    monkeypatch.setattr(api_auth, "sync_samba_password", lambda *a: (True, None))
    monkeypatch.setattr(api_auth, "run_sudo_command", lambda *a, **k: (Done(), None))
    monkeypatch.setattr(api_auth, "load_shares_state", dict)
    register(account="user:anna")
    register(account="user:ben")
    assert admin.patch("/api/v1/users/anna", json={"password": "a-new-password"},
                       headers=admin.signed).status_code == 200
    assert [r["account"] for r in passkeys.records()] == ["user:ben"]
    assert admin.delete("/api/v1/users", json={"username": "ben"}, headers=admin.signed).status_code == 200
    assert passkeys.records() == []


def test_switched_off_nothing_is_offered_or_accepted(monkeypatch):
    device = register()
    monkeypatch.setattr(passkeys, "ENABLED", False)
    from types import SimpleNamespace
    ctx = passkeys.context(SimpleNamespace(is_secure=True, host="alvanas.local:8443"))
    assert passkeys.available() is False
    assert ctx is None
    assert not passkeys.usable(passkeys.ADMIN, ctx)
    assert device


def test_passkeys_are_off_unless_the_code_is_changed():
    import ast
    import inspect
    tree = ast.parse(inspect.getsource(passkeys))
    values = [n.value.value for n in tree.body if isinstance(n, ast.Assign)
              and n.targets[0].id == "ENABLED"]   # type: ignore[attr-defined]
    assert values == [False]
