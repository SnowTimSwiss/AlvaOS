"""The NAS's settings in the Buddy Backup (buddy_config.py, buddy_restore.py), from the old NAS
to a fresh one.

Two state folders are the old and the new NAS, a third manager is the buddy. The vault is a real
folder; mkdir, cp and subvolume create/delete act on it, and every one of those commands is also
put to the privilege policy, with the folders renamed to where they are on a NAS.
"""

import base64
import json
import os
import re
import shutil
import zlib
from datetime import datetime, timedelta, UTC

import pytest

pytest.importorskip("flask")

import buddy_backup_manager as bbm
import buddy_config as bc
import buddy_vault as bv
import files_server
import hub_data
import hub_proof
import link_client
import password_utils
import priv_policy
from fakes import FakeSystem

PASSWORD = "a backup password"
BUDDY_ID = "abcdef0123456789"
SHARE_PATH = "/mnt/alvaos/main/media"
PHONE_KEY = "ab" * 32
LINK_KEY_OLD, LINK_KEY_NEW = "11" * 32, "22" * 32


class Done:
    def __init__(self, stdout="", returncode=0):
        self.stdout, self.returncode, self.stderr = stdout, returncode, ""


class FakeNas:
    """What a restore does to the system, recorded."""

    def __init__(self, folders=()):
        self.users, self.shares, self.folders, self.finished = {}, {}, set(folders), 0

    def uid_of(self, name):
        return self.users.get(name)

    def create_user(self, name):
        self.users.setdefault(name, 1000 + len(self.users))
        return ""

    def folder_ready(self, path):
        return path in self.folders

    def apply_share(self, share):
        self.shares[share["name"]] = share

    def finish_shares(self, state):
        self.finished += 1


class World:
    def __init__(self, tmp_path, monkeypatch):
        self.tmp, self.mp = tmp_path, monkeypatch
        self.vault = tmp_path / "vault"
        self.vault.mkdir()
        self.commands = []
        self.links = {}          # state folder -> its Link key and peers
        self.current = None
        monkeypatch.setattr(link_client, "node_id", lambda: self.links[self.current]["key"])
        monkeypatch.setattr(link_client, "secret_key", lambda: self.links[self.current]["key"])
        monkeypatch.setattr(link_client, "import_secret_key",
                            lambda s: self.links[self.current].update(key=s) or True)
        monkeypatch.setattr(link_client, "status", lambda: {"peers": self.links[self.current]["peers"]})
        monkeypatch.setattr(link_client, "add_phone", self._add_phone)
        self.buddy = self.node("buddy", "33" * 32)

    def _add_phone(self, key, device, name, user):
        self.links[self.current]["peers"].append({"id": key, "kind": "phone", "device": device,
                                                  "name": name, "user": user})
        return True

    def node(self, name, link_key, folders=()):
        state = self.tmp / name
        state.mkdir()
        self.mp.setattr(bbm.BuddyBackupManager, "_resolve_state_dir", lambda _self: str(state))
        self.links[name] = {"key": link_key, "peers": []}
        self.current = name
        node = bbm.BuddyBackupManager(self._runner(str(state)))
        node.state = state
        node.nas = FakeNas(folders)
        node.config_backup.system = node.nas
        self.mp.setattr(node, "sync_link", lambda: (True, {}))
        self.mp.setattr(node, "_btrfs_cmd", lambda: "/usr/bin/btrfs")
        self.mp.setattr(node, "_list_btrfs_subvolume_names_under",
                        lambda path: sorted(os.listdir(path)) if os.path.isdir(path) else [])
        self.mp.setattr(node, "_mkdir_p", lambda path: (True, ""))
        self.mp.setattr(node, "_peer_request", self._peer_request)
        node.vault.helper = lambda args, stdin: (True, {"mountpoint": str(self.vault)})
        return node

    def _peer_request(self, peer, method, path, timeout=60, **kwargs):
        store = self.buddy.vault_store
        owner = self.owner_id
        try:
            if path.endswith("/key"):
                store.store_key(owner, kwargs["json"]["key_blob"])
                return 200, {"success": True}
            return 200, store.ensure(owner) if method == "POST" else store.info(owner)
        except bv.VaultError as exc:
            return 400, {"error": str(exc)}

    def _runner(self, state):
        def run(cmd, timeout=30):
            self.commands.append(cmd)
            # As the NAS would see it: the policy must allow every command.
            real = [a.replace(str(self.vault), "/run/alvaos-vault/v0000").replace(state, "/var/lib/alvaos")
                    for a in cmd]
            priv_policy.validate(real, FakeSystem())
            name, args = os.path.basename(cmd[0]), cmd[1:]
            if name == "mkdir":
                os.makedirs(args[-1], exist_ok=True)
            elif name == "cp":
                if not os.path.exists(args[-2]):
                    return Done(returncode=1), "cp: no such file"
                if not os.path.exists(args[-1]):
                    shutil.copy2(args[-2], args[-1])
            elif args[:2] == ["subvolume", "create"]:
                os.mkdir(args[2])
            elif args[:2] == ["subvolume", "delete"]:
                shutil.rmtree(args[2])
            elif args[:2] == ["subvolume", "list"]:
                return Done(), None
            return Done(), None
        return run

    def use(self, node):
        self.current = node.state.name
        for attr, name in (("SESSIONS_FILE", "files_sessions.json"), ("USERS_FILE", "users.json"),
                           ("AUTH_FILE", "auth.json")):
            self.mp.setattr(files_server, attr, str(node.state / name))
        self.mp.setattr(files_server, "STATE_DIR", str(node.state))
        self.mp.setitem(hub_data._hooks, "state_dir", lambda: str(node.state))
        return node


def write(node, name, data):
    path = node.state / name
    path.parent.mkdir(exist_ok=True)
    path.write_text(data if isinstance(data, str) else json.dumps(data))


@pytest.fixture
def world(tmp_path, monkeypatch):
    w = World(tmp_path, monkeypatch)
    old = w.node("old", LINK_KEY_OLD)
    w.old = w.use(old)
    w.owner_id = old._identity_public()["node_id"]
    old._save_peers({BUDDY_ID: {"node_id": BUDDY_ID, "name": "Buddy", "public_key": "33" * 32,
                                "api_secret": "s" * 32, "tunnel_ip": "127.95.1.8"}})
    w.mp.setattr(w.buddy, "_owner_quota_bytes", lambda owner: 1024 * 1024)
    ok, result = old.save_settings({"encryption_enabled": True, "encryption_password": PASSWORD})
    assert ok, result

    old.nas.users = {"anna": 1001, "tim": 1000}
    write(old, "auth.json", password_utils.hash_password("admin password 1"))
    write(old, "users.json", {n: {"username": n, "files_auth": password_utils.hash_password(f"{n}-password")}
                              for n in ("anna", "tim")})
    write(old, "shares.json", {"share-0a0a0a0a": {
        "id": "share-0a0a0a0a", "name": "media", "path": SHARE_PATH, "protocol": "smb",
        "read_only": False, "guest_access": False, "smb_permissions": {"anna": "write", "tim": "read"}}})
    write(old, "hub.json", {"apps": {"calendar": True}})
    write(old, "ai.json", {"api_key": "sk-very-secret-key"})
    write(old, "apps_state.json", {
        "jellyfin": {"storage_path": "/mnt/alvaos/main/apps/jellyfin", "port_mappings": {"8096": 8096}},
        "mine": {"storage_path": "/mnt/alvaos/main/apps/mine", "source": "custom_compose"}})
    write(old, "pools.json", {"uuid-1": {"name": "main", "mount_point": "/mnt/alvaos/main"}})
    write(old, "tls/ca.crt", "CA CERT")
    write(old, "tls/ca.key", "CA KEY very secret")

    w.phone = files_server._new_session("anna", "user", device={"id": "d1", "name": "Anna's phone"})
    w.browser = files_server._new_session("tim", "user")
    w.proof_key = hub_proof.key_for("0f" * 12)          # what the phone was given
    for name in ("calendar_shares.json", "media_folders.json", "media_positions.json"):
        write(old, name, {"shares": [], "user:anna": {}})
    w.links["old"]["peers"] = [{"id": PHONE_KEY, "kind": "phone", "device": "d1", "name": "Anna's phone",
                                "user": "anna"}, {"id": "44" * 32, "kind": "buddy", "name": "Buddy"}]
    return w


def backup(w, sources=("/mnt/alvaos/main/media",)):
    """A scheduled send of the old NAS (the folders themselves are tested in test_buddy_vault)."""
    w.use(w.old)
    w.mp.setattr(w.old.vault, "replicate_source",
                 lambda peer, mountpoint, source: {"source_path": source, "snapshot_name": "x"})
    w.mp.setattr(w.old.vault, "prune", lambda *a, **k: [])
    ok, result = w.old.sync_to_peer(BUDDY_ID, sources=list(sources))
    assert ok, result
    return result


def fresh(w, folders=(SHARE_PATH, "/mnt/alvaos/main/apps/jellyfin")):
    """A new install that has taken over the old identity with the recovery kit."""
    w.use(w.old)
    ok, kit = w.old.export_recovery_kit("kit password 1")
    assert ok, kit
    new = w.use(w.node("new", LINK_KEY_NEW, folders))
    write(new, "auth.json", password_utils.hash_password("setup password 9"))
    ok, result = new.import_recovery_kit(kit["kit"], "kit password 1", old_nas_gone=True)
    assert ok, result
    return new


def newest(w, new):
    ok, result = new.config_backup.copies(BUDDY_ID, PASSWORD)
    assert ok and result["copies"], result
    return result["copies"][0]["id"]


def state_of(node):
    return {str(p.relative_to(node.state)): p.read_bytes() for p in node.state.rglob("*") if p.is_file()}


# ── The way through ──────────────────────────────────────────────────────────

def test_every_backup_carries_the_settings_and_only_sealed(world):
    result = backup(world)
    assert result["status"] == "success" and result["settings_sent"]
    [copy] = list(world.vault.rglob("bundle.bin"))
    blob = copy.read_bytes()
    assert blob.startswith(bc.MAGIC)
    for secret in (b"sk-very-secret-key", b"CA KEY", b"password_hash", LINK_KEY_OLD.encode(), b"anna"):
        assert secret not in blob
    assert not [p for p in world.old.state.iterdir() if p.name.startswith(".config-")]     # nothing left over
    # The buddy holds only the sealed vault key, never the key itself.
    key = world.old.vault._load_keys()[BUDDY_ID]["key"]
    assert key not in world.buddy.vault_store.info(world.owner_id)["key_blob"]


def test_old_nas_to_fresh_nas_everything_is_there(world):
    backup(world)
    new = fresh(world)
    entry = newest(world, new)

    ok, shown = new.config_backup.preview(BUDDY_ID, entry, PASSWORD)
    assert ok, shown
    assert shown["accounts"] == ["tim", "anna"]                  # in the order of their old numbers
    assert shown["devices"] == ["Anna's phone"] and shown["apps"] == ["jellyfin", "mine"]
    assert shown["waiting"] == [] and not shown["needs_replace"]
    assert not (new.state / "users.json").exists()              # looking changes nothing

    ok, result = new.config_backup.restore(BUDDY_ID, entry, PASSWORD, old_nas_gone=True)
    assert ok, result
    assert result["problems"] == [], result
    for name in ("auth.json", "users.json", "hub.json", "ai.json", "buddy_identity.json",
                 "buddy_settings.json", "buddy_encryption_key.json", "tls/ca.crt", "tls/ca.key",
                 "calendar_shares.json", "media_folders.json", "media_positions.json", "nas_proof.key"):
        assert (new.state / name).read_bytes() == (world.old.state / name).read_bytes(), name
    assert (new.state / "ai.json").stat().st_mode & 0o077 == 0
    assert (new.state / "nas_proof.key").stat().st_mode & 0o777 == 0o600
    assert (new.state / "tls" / "ca.key").stat().st_mode & 0o077 == 0
    assert set(new.nas.users) == {"anna", "tim"}
    assert new.nas.shares["media"]["smb_permissions"] == {"anna": "write", "tim": "read"}
    assert new.nas.shares["media"]["smb_group"] == "alvaos_share-0a0a0a0a" and new.nas.finished == 1
    assert result["apps_ready"] == ["jellyfin"] and result["apps_missing"] == ["mine"]
    assert set(json.loads((new.state / "apps_state.json").read_text())) == {"jellyfin"}
    assert not (new.state / "pools.json").exists()               # the new NAS has pools of its own
    assert world.links["new"]["key"] == LINK_KEY_OLD
    assert [p["id"] for p in world.links["new"]["peers"]] == [PHONE_KEY]

    # The phone signs in with what it has; the browser of the old NAS does not.
    world.use(new)
    assert files_server.device_session(world.phone)["user"] == "anna"
    assert files_server._load_sessions().get(files_server._key(world.browser)) is None
    assert files_server.device_session("not the token") is None
    assert hub_proof.key_for("0f" * 12) == world.proof_key       # the phone recognises it at home
    assert new.verify_encryption_passphrase(PASSWORD)            # the backup password is the same
    assert not [p for p in new.state.iterdir() if p.name.startswith(".config-")]


def test_a_new_password_still_ends_the_restored_phone(world):
    backup(world)
    new = fresh(world)
    ok, result = new.config_backup.restore(BUDDY_ID, newest(world, new), PASSWORD, old_nas_gone=True)
    assert ok, result
    users = json.loads((new.state / "users.json").read_text())
    users["anna"]["files_auth"] = password_utils.hash_password("changed now")
    write(new, "users.json", users)
    world.use(new)
    assert files_server.device_session(world.phone) is None


def test_phones_can_be_left_out(world):
    backup(world)
    new = fresh(world)
    ok, result = new.config_backup.restore(BUDDY_ID, newest(world, new), PASSWORD, old_nas_gone=True,
                                           devices=False)
    assert ok and result["devices"] == 0
    assert not (new.state / "nas_proof.key").exists()
    world.use(new)
    assert files_server.device_session(world.phone) is None and world.links["new"]["peers"] == []


def test_folders_that_are_not_back_yet_wait(world):
    backup(world)
    new = fresh(world, folders=())
    ok, result = new.config_backup.restore(BUDDY_ID, newest(world, new), PASSWORD, old_nas_gone=True)
    assert ok, result
    assert result["shares_waiting"] == ["media"] and result["shares"] == [] and new.nas.shares == {}
    assert result["apps_missing"] == ["jellyfin", "mine"] and not (new.state / "apps_state.json").exists()
    assert "share-0a0a0a0a" in json.loads((new.state / "shares.json").read_text())
    # Once the folder is back, restoring again applies it.
    new.nas.folders.add(SHARE_PATH)
    ok, result = new.config_backup.restore(BUDDY_ID, newest(world, new), PASSWORD, old_nas_gone=True,
                                           replace=True)
    assert ok and result["shares"] == ["media"], result


# ── Refusals ─────────────────────────────────────────────────────────────────

def test_the_old_nas_must_be_gone_and_a_used_nas_asks(world):
    backup(world)
    new = fresh(world)
    entry = newest(world, new)
    before = state_of(new)
    ok, result = new.config_backup.restore(BUDDY_ID, entry, PASSWORD)
    assert not ok and result["needs_old_gone"]
    write(new, "users.json", {"bob": {"username": "bob"}})
    ok, result = new.config_backup.restore(BUDDY_ID, entry, PASSWORD, old_nas_gone=True)
    assert not ok and result["needs_confirmation"]
    assert {k: v for k, v in state_of(new).items() if k != "users.json"} == before


def test_wrong_password_changes_nothing(world):
    backup(world)
    new = fresh(world)
    before = state_of(new)
    ok, result = new.config_backup.copies(BUDDY_ID, "not the password")
    assert not ok and "password" in result["error"].lower()
    ok, result = new.config_backup.restore(BUDDY_ID, "c-20260101-000000-abcd", "not the password",
                                           old_nas_gone=True)
    assert not ok and "password" in result["error"].lower()
    after = state_of(new)
    assert {k for k in after if k not in before} == set() and after == before


def test_damaged_and_newer_bundles_are_refused(world):
    backup(world)
    new = fresh(world)
    entry = newest(world, new)
    path = world.vault / "alvaos-config" / entry / "bundle.bin"
    good = path.read_bytes()
    before = state_of(new)

    for bad in (good[:-1] + bytes([good[-1] ^ 1]), good[:40], b"", b"garbage" * 10):
        path.write_bytes(bad)
        ok, result = new.config_backup.restore(BUDDY_ID, entry, PASSWORD, old_nas_gone=True)
        assert not ok and "damaged" in result["error"], result

    key = bytes.fromhex(new.vault._load_keys()[BUDDY_ID]["key"])
    data = bc.unseal(good, key)
    path.write_bytes(bc.seal({**data, "v": bc.VERSION + 1}, key))
    ok, result = new.config_backup.restore(BUDDY_ID, entry, PASSWORD, old_nas_gone=True)
    assert not ok and "newer AlvaOS" in result["error"], result
    # Only somebody with the vault key can make a bundle that is accepted.
    path.write_bytes(bc.seal(data, b"\x07" * 32))
    ok, result = new.config_backup.restore(BUDDY_ID, entry, PASSWORD, old_nas_gone=True)
    assert not ok and "damaged" in result["error"]
    after = state_of(new)
    assert set(after) - set(before) <= {"buddy_vault_keys.json"}
    assert all(after[k] == v for k, v in before.items() if k != "buddy_vault_keys.json")


def test_a_manipulated_bundle_writes_only_its_targets(world):
    backup(world)
    new = fresh(world)
    entry = newest(world, new)
    path = world.vault / "alvaos-config" / entry / "bundle.bin"
    key = bytes.fromhex(new.vault._load_keys()[BUDDY_ID]["key"])
    data = bc.unseal(path.read_bytes(), key)
    evil = base64.b64encode(b"pwned").decode()
    for name in ("../../etc/passwd", "/etc/shadow", "tls/../../x", "setup_complete.json", "link/key"):
        data["files"][name] = evil
    data["files"]["shares.json"] = base64.b64encode(json.dumps({
        "share-0000aaaa": {"name": "x]\n[global", "path": "/mnt/alvaos/main", "protocol": "smb",
                           "guest_access": True},
        "share-0000bbbb": {"name": "root", "path": "/etc", "protocol": "smb", "guest_access": True},
        "share-0000cccc": {"name": "up", "path": "/mnt/alvaos/../../etc", "protocol": "smb",
                           "guest_access": True},
        "share-0000dddd": {"name": "nfs", "path": "/mnt/alvaos/main", "protocol": "nfs",
                           "allowed_hosts": "*(rw,no_root_squash)"},
        "../../x": {"name": "ok", "path": "/mnt/alvaos/main", "protocol": "smb", "guest_access": True},
    }).encode()).decode()
    path.write_bytes(bc.seal(data, key))
    outside = sorted(p.name for p in world.tmp.iterdir())

    ok, result = new.config_backup.restore(BUDDY_ID, entry, PASSWORD, old_nas_gone=True)
    assert ok, result
    assert new.nas.shares == {} and len(result["problems"]) == 5
    assert json.loads((new.state / "shares.json").read_text()) == {}
    assert sorted(p.name for p in world.tmp.iterdir()) == outside
    assert not [p for p in new.state.rglob("*") if p.is_file() and p.read_bytes() == b"pwned"]

    # An account name that could reach a command is refused before anything is written.
    for name in ("root", "-o", "a b"):
        users = base64.b64encode(json.dumps({name: {}}).encode()).decode()
        path.write_bytes(bc.seal({**data, "files": {**data["files"], "users.json": users}}, key))
        ok, result = new.config_backup.restore(BUDDY_ID, entry, PASSWORD, old_nas_gone=True, replace=True)
        assert not ok and "account name" in result["error"], result


def test_a_proof_key_of_the_wrong_length_is_refused(world):
    backup(world)
    new = fresh(world)
    entry = newest(world, new)
    path = world.vault / "alvaos-config" / entry / "bundle.bin"
    key = bytes.fromhex(new.vault._load_keys()[BUDDY_ID]["key"])
    data = bc.unseal(path.read_bytes(), key)
    for bad in (b"x" * 31, b"x" * 33, b""):
        data["files"]["nas_proof.key"] = base64.b64encode(bad).decode()
        path.write_bytes(bc.seal(data, key))
        ok, result = new.config_backup.restore(BUDDY_ID, entry, PASSWORD, old_nas_gone=True)
        assert not ok and "damaged" in result["error"], result
    assert not (new.state / "nas_proof.key").exists() and not (new.state / "users.json").exists()


def test_every_state_file_is_in_the_bundle_or_left_out_on_purpose():
    """Finds the state files by their names in the code."""
    backend = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    named = re.compile(r"""['"](?:/var/lib/alvaos/(?:link/)?)?\.?(?:alvaos/[a-z]+/)?"""
                       r"""([a-z][a-z0-9_-]*\.(?:json|jsonl|key|secret|db))['"]""")
    found = set()
    for name in os.listdir(backend):
        if name.endswith(".py") and name != "buddy_config.py":
            with open(os.path.join(backend, name), encoding="utf-8") as f:
                found |= set(named.findall(f.read()))
    listed = set(bc.JSON_FILES) | set(bc.SPECIAL_FILES) | {bc.SECRET_FILE, bc.PROOF_FILE} | set(bc.TLS_FILES)
    assert {"users.json", "calendar_shares.json", "media_positions.json", "nas_proof.key"} <= found
    assert found - listed - bc.LEFT_OUT - {"vault.key"} == set(), "add it to buddy_config.py"
    assert not listed & bc.LEFT_OUT


def test_an_oversized_bundle_is_refused():
    key = b"k" * 32
    nonce = b"n" * 12
    bomb = zlib.compress(b"0" * (bc.MAX_PLAIN + 10), 9)
    blob = bc.MAGIC + nonce + bc._cipher(key).encrypt(nonce, bomb, bc.MAGIC)
    with pytest.raises(bc.BundleError, match="too large"):
        bc.unseal(blob, key)


def test_a_failed_copy_of_the_settings_is_said(world, monkeypatch):
    monkeypatch.setattr(world.old.config_backup, "_build", lambda: (_ for _ in ()).throw(OSError("denied")))
    result = backup(world)
    assert result["status"] == "partial" and not result["settings_sent"]
    assert "settings were not saved" in world.old._load_runtime()["per_peer"][BUDDY_ID]["last_sync_error"]
    assert not list(world.vault.rglob("bundle.bin"))


def test_old_copies_of_the_settings_are_thinned_but_recent_ones_stay(world):
    folder = world.vault / "alvaos-config"
    old = datetime.now(UTC) - timedelta(days=800)
    for i in range(45):
        (folder / f"c-{old + timedelta(seconds=i):%Y%m%d-%H%M%S}-{i:04x}").mkdir(parents=True)
    backup(world)
    backup(world)
    names = sorted(p.name for p in folder.iterdir())
    assert len(names) == 30 and not any(n.endswith(("-0000", "-000f")) for n in names)
    assert len([n for n in names if not n.startswith(f"c-{old:%Y%m%d}")]) == 2     # both of today


def test_copies_of_alvaos_itself_are_refused_but_kept(world):
    name = ".alvaos-buddy-source-20250101-000000-abcd"
    sid = f"{bv.source_dir_name('/')}/{name}"
    ok, result = world.old.restore_from_remote_snapshot(BUDDY_ID, sid, encryption_passphrase=PASSWORD)
    assert not ok and "cannot be put back" in result["error"]
    ok, result = world.old.restore_from_remote_snapshot(BUDDY_ID, sid, source_path="/mnt/alvaos/main/x")
    assert not ok and "cannot be put back" in result["error"]
    ok, result = world.old.sync_to_peer(BUDDY_ID, sources=["/"])
    assert not ok and "cannot be put back" in result["error"]

    listed = [{"id": f"{bv.source_dir_name('/')}/{name}", "source_path": "/", "snapshot_name": name,
               "created_at": "2020-01-01T00:00:00+00:00"},
              {"id": f"{bv.source_dir_name('/')}/b", "source_path": "/", "snapshot_name": "b",
               "created_at": "2019-01-01T00:00:00+00:00"}]
    world.mp.setattr(world.old.vault, "list_snapshots", lambda mountpoint: listed)
    world.mp.setattr(world.old.vault, "usage", lambda mountpoint: (100, 0))
    keep = {"keep_daily": 1, "keep_weekly": 0, "keep_monthly": 0}
    assert world.old.vault.prune(str(world.vault), keep, set()) == []


def test_a_password_alone_no_longer_locks_local_restores(world):
    assert not world.old.requires_encryption_passphrase()
    ok, _ = world.old.save_settings({"ask_before_restore": True})
    assert ok and world.old.requires_encryption_passphrase()


def test_a_password_set_before_this_setting_still_locks_local_restores(world):
    stored = json.loads((world.old.state / "buddy_settings.json").read_text())
    del stored["ask_before_restore"]
    write(world.old, "buddy_settings.json", stored)
    assert world.old.requires_encryption_passphrase()
