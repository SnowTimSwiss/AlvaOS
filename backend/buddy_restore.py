#!/usr/bin/env python3
"""
The Buddy Backup's copy of the NAS settings (buddy_config.py): putting it into the vault with
every backup, listing what is there, and restoring it on a new install.
"""

import json
import os
import re
import secrets
import subprocess
from datetime import datetime, UTC
from typing import TYPE_CHECKING, Any

import buddy_config
import link_client
import shares_manager
from buddy_config import BundleError
from buddy_vault import VaultError, retention_keep
from common import CMD, _now_iso, build_privileged_cmd, is_root_user

if TYPE_CHECKING:
    from buddy_backup_manager import BuddyBackupManager

FOLDER = "alvaos-config"
ENTRY_RE = re.compile(r"^c-(\d{8}-\d{6})-[0-9a-f]{4}$")
FILE = "bundle.bin"
# Besides the retention of the snapshots: the copies are tiny, and several of one day keep a bad
# change (or a half set-up replacement) from being all that is left of it.
KEEP_NEWEST = 30


class System:
    """What a restore does to the running system; replaced in tests."""

    def __init__(self, manager: "BuddyBackupManager"):
        self.m = manager

    def uid_of(self, name: str) -> int | None:
        try:
            import pwd
            return pwd.getpwnam(name).pw_uid
        except (ImportError, KeyError):
            return None

    def create_user(self, name: str) -> str:
        """A share account as AlvaOS makes them (no login, no home). '' or an error."""
        if self.uid_of(name) is not None:
            return ""
        res, err = self.m.run_command([CMD["USERADD"], "-M", "-s", "/usr/sbin/nologin", name])
        return "" if res is not None and res.returncode == 0 and not err else (err or "could not be created")

    def folder_ready(self, path: str) -> bool:
        return os.path.isdir(path) and not self.m._path_on_system_disk(path)

    def apply_share(self, share: dict) -> None:
        name, path = share["name"], share["path"]
        if share["protocol"] == "nfs":
            line = shares_manager.render_nfs_export(name, path, share["allowed_hosts"], share["read_only"])
            res, err = self.m.run_command([CMD["CAT"], "/etc/exports"])
            if res is not None and not err and f"# AlvaOS Share: {name}\n" not in res.stdout:
                subprocess.run(build_privileged_cmd([CMD["TEE"], "-a", "/etc/exports"]), input=line, text=True,
                               capture_output=True, check=True, env={"LC_ALL": "C"})
                self.m.run_command([CMD["EXPORTFS"], "-ra"])
            return
        shares_manager.ensure_samba_conf_exists()
        shares_manager.ensure_samba_global_settings(share["guest_access"])
        shares_manager.disable_samba_homes_share()
        shares_manager.update_samba_share_section(name, shares_manager.render_smb_share_config(
            name, path, share["read_only"], share["guest_access"], share["smb_permissions"]))
        shares_manager.apply_smb_permissions_to_fs(path, share["smb_group"], share["smb_permissions"],
                                                   share["guest_access"])

    def finish_shares(self, shares_state: dict) -> None:
        shares_manager.reconcile_samba_guest_settings(shares_state)
        self.m.run_command([CMD["SYSTEMCTL"], "restart", "smbd"])


class ConfigBackup:
    def __init__(self, manager: "BuddyBackupManager"):
        self.m = manager
        self.system: System = System(manager)

    # ── Into the vault ───────────────────────────────────────────────────

    def _build(self) -> dict:
        secret = link_client.secret_key()
        status = link_client.status() or {}
        from app_services import VERSION
        return buddy_config.collect(self.m.state_dir, secret, status.get("peers") or [], self.system.uid_of,
                                    VERSION, self.m._hostname())

    def _run(self, cmd: list[str], what: str) -> None:
        res, err = self.m.run_command(cmd, timeout=120)
        if err or res is None or res.returncode != 0:
            raise VaultError(f"{what}: {err or 'failed'}")

    def _vault_key(self, peer_id: str) -> bytes:
        entry = self.m.vault._load_keys().get(peer_id)
        if not entry:
            raise VaultError("The key of this buddy's vault is missing")
        return bytes.fromhex(entry["key"])

    def entries(self, mountpoint: str) -> list[dict]:
        """The copies of the settings in an open vault, newest first."""
        found = []
        for name in self.m._list_btrfs_subvolume_names_under(os.path.join(mountpoint, FOLDER)):
            match = ENTRY_RE.match(name)
            if match:
                stamp = datetime.strptime(match.group(1), "%Y%m%d-%H%M%S").replace(tzinfo=UTC)
                found.append({"id": name, "created_at": stamp.isoformat()})
        return sorted(found, key=lambda item: item["id"], reverse=True)

    def store(self, peer: dict, mountpoint: str, retention: dict) -> None:
        """One sealed copy into the open vault; old ones go as old snapshots do."""
        try:
            blob = buddy_config.seal(self._build(), self._vault_key(str(peer["node_id"])))
        except (OSError, BundleError) as exc:
            raise VaultError(f"Could not collect the settings: {exc}") from exc
        folder = os.path.join(mountpoint, FOLDER)
        name = f"c-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(2)}"
        target = os.path.join(folder, name)
        temp = os.path.join(self.m.state_dir, f".config-{secrets.token_hex(6)}.sealed")
        buddy_config.write_file(temp, blob)        # ciphertext only
        try:
            self._run([CMD["MKDIR"], "-p", folder], "Could not prepare the vault")
            self._run([CMD["BTRFS"], "subvolume", "create", target], "Could not prepare the vault")
            try:
                self._run([CMD["CP"], "-a", "--reflink=auto", "--no-clobber", "--", temp,
                           os.path.join(target, FILE)], "Could not write the settings to the vault")
            except VaultError:
                self.m.run_command([CMD["BTRFS"], "subvolume", "delete", target], timeout=120)
                raise
        finally:
            os.remove(temp)
        entries = self.entries(mountpoint)
        keep = retention_keep([(e["id"], datetime.fromisoformat(e["created_at"])) for e in entries],
                              retention["keep_daily"], retention["keep_weekly"], retention["keep_monthly"],
                              datetime.now(UTC)) | {name} | {e["id"] for e in entries[:KEEP_NEWEST]}
        for entry in entries:
            if entry["id"] not in keep:
                self.m.run_command([CMD["BTRFS"], "subvolume", "delete", os.path.join(folder, entry["id"])],
                                   timeout=120)

    # ── Out of the vault ─────────────────────────────────────────────────

    def _peer(self, node_id: str) -> dict:
        peer = self.m._load_peers().get(str(node_id or "").strip())
        if not isinstance(peer, dict):
            raise VaultError("Buddy not found")
        return peer

    def copies(self, node_id: str, passphrase: str = "") -> tuple[bool, dict]:
        try:
            with self.m._transfer_lock:
                with self.m.vault.session(self._peer(node_id), "ro", passphrase) as mountpoint:
                    return True, {"copies": self.entries(mountpoint)}
        except VaultError as exc:
            return False, {"error": str(exc)}

    def _fetch(self, node_id: str, entry_id: str, passphrase: str) -> dict:
        if not ENTRY_RE.match(str(entry_id or "")):
            raise VaultError("Unknown copy of the settings")
        peer = self._peer(node_id)
        temp = os.path.join(self.m.state_dir, f".config-{secrets.token_hex(6)}.sealed")
        with self.m._transfer_lock:
            with self.m.vault.session(peer, "ro", passphrase) as mountpoint:
                try:
                    self._run([CMD["CP"], "-a", "--reflink=auto", "--no-clobber", "--",
                               os.path.join(mountpoint, FOLDER, entry_id, FILE), temp],
                              "Could not read the settings from the vault")
                    if not is_root_user():       # the copy kept the old NAS's owner number
                        self._run([CMD["CHOWN"], "-R", "alvaos:alvaos", temp], "Could not read the settings")
                    with open(temp, "rb") as f:
                        blob = f.read(buddy_config.MAX_SEALED + 1)
                except OSError as exc:
                    raise VaultError(f"Could not read the settings: {exc}") from exc
                finally:
                    try:
                        os.remove(temp)
                    except OSError:
                        pass
        return buddy_config.check(buddy_config.unseal(blob, self._vault_key(str(peer["node_id"]))))

    def preview(self, node_id: str, entry_id: str, passphrase: str = "") -> tuple[bool, dict]:
        """What restoring this copy would bring back. Changes nothing."""
        try:
            found = self._fetch(node_id, entry_id, passphrase)
        except (VaultError, BundleError) as exc:
            return False, {"error": str(exc)}
        names = {str(s.get("device", {}).get("id") or ""): str(s["device"].get("name") or "Phone")
                 for s in found["sessions"].values()}
        for phone in found["phones"]:
            names.setdefault(phone["device"], phone["name"] or "Phone")
        shares = [s for s in found["shares"].values() if isinstance(s, dict)]
        return True, {
            "created_at": found["created_at"], "hostname": found["hostname"],
            "accounts": found["accounts"], "devices": sorted(names.values()),
            "shares": [str(s.get("name") or "") for s in shares],
            "waiting": [str(s.get("name") or "") for s in shares
                        if not self.system.folder_ready(str(s.get("path") or ""))],
            "apps": sorted(found["apps"]),
            "needs_replace": self._in_use(),
        }

    # ── Restoring ────────────────────────────────────────────────────────

    def _in_use(self) -> bool:
        state = self.m.state_dir
        return bool(buddy_config.read_json(os.path.join(state, "users.json"))
                    or buddy_config.read_json(os.path.join(state, "shares.json")))

    def restore(self, node_id: str, entry_id: str, passphrase: str = "", old_nas_gone: bool = False,
                devices: bool = True, replace: bool = False) -> tuple[bool, dict]:
        if old_nas_gone is not True:
            return False, {"error": "Switch the old NAS off for good first. Two NAS with the same identity "
                                    "get in each other's way.", "needs_old_gone": True}
        if self._in_use() and not replace:
            return False, {"error": "This NAS already has people or shared folders. Restoring replaces "
                                    "its accounts and settings.", "needs_confirmation": True}
        try:
            found = self._fetch(node_id, entry_id, passphrase)
        except (VaultError, BundleError) as exc:
            return False, {"error": str(exc)}
        try:
            return True, self._apply(found, devices)
        except OSError as exc:
            return False, {"error": f"Restoring stopped: {exc}. Try again; nothing is lost on your buddy."}

    def _apply(self, found: dict, devices: bool) -> dict:
        state = self.m.state_dir
        problems: list[str] = []
        files = dict(found["files"])

        # Vault keys already opened on this NAS stay.
        keys_path = os.path.join(state, "buddy_vault_keys.json")
        current_keys = buddy_config.read_json(keys_path)
        for name, content in files.items():
            buddy_config.write_file(os.path.join(state, name), content)
        if current_keys:
            merged = {**buddy_config.read_json(keys_path), **current_keys}
            buddy_config.write_file(keys_path, json.dumps(merged).encode())

        if found["ca"].get("ca.crt") and found["ca"].get("ca.key"):
            tls = os.path.join(state, "tls")
            buddy_config.write_file(os.path.join(tls, "ca.key"), found["ca"]["ca.key"])
            buddy_config.write_file(os.path.join(tls, "ca.crt"), found["ca"]["ca.crt"], 0o644)
            for name in ("server.crt", "server.key"):     # made again, signed by the restored authority
                try:
                    os.remove(os.path.join(tls, name))
                except FileNotFoundError:
                    pass

        made = []
        for user in found["accounts"]:
            error = self.system.create_user(user)
            if error:
                problems.append(f"Account {user}: {error}")
            else:
                made.append(user)

        applied, waiting = self._apply_shares(found, problems)
        apps_ready, apps_missing = self._apply_apps(found)

        phones = 0
        if found["link_secret"] and not link_client.import_secret_key(found["link_secret"]):
            problems.append("AlvaOS Link did not take over the old address. Switch Link on, then restore again.")
        if devices:
            phones = self._apply_devices(found, problems)

        ok, result = self.m.sync_link()
        if not ok:
            problems.append(f"Buddies: {result.get('error', 'AlvaOS Link is not ready')}")
        return {"restored_at": _now_iso(), "accounts": made, "shares": applied, "shares_waiting": waiting,
                "apps_ready": apps_ready, "apps_missing": apps_missing, "devices": phones,
                "problems": problems}

    def _apply_shares(self, found: dict, problems: list[str]) -> tuple[list[str], list[str]]:
        """Shares are checked like new ones before they reach Samba or NFS."""
        applied: list[str] = []
        waiting: list[str] = []
        clean: dict[str, dict] = {}
        for share_id, share in found["shares"].items():
            if not isinstance(share, dict) or not re.fullmatch(r"share-[0-9a-f]{4,16}", str(share_id)):
                problems.append("A shared folder in the copy was not readable and is left out.")
                continue
            permissions = shares_manager.normalize_smb_permissions(share.get("smb_permissions", {}))
            permissions = {u: r for u, r in permissions.items() if u in found["users"]}
            checked, problem = shares_manager.validate_share_request(
                {**share, "path": share.get("path"), "pool_id": None, "smb_permissions": permissions},
                {"all": {"mount_point": "/mnt/alvaos"}}, {}, set(found["users"]))
            if checked is None or "\n" in str(share.get("path")):
                problems.append(f"Shared folder {str(share.get('name'))[:64]!r} is left out: {problem}")
                continue
            checked.pop("new_folder")
            entry = {**share, **checked, "id": share_id, "smb_group": f"alvaos_{share_id}"}
            limit = entry.get("quota_bytes")
            if limit is not None and not isinstance(limit, int):
                entry.pop("quota_bytes")
            clean[share_id] = entry
        path = os.path.join(self.m.state_dir, "shares.json")
        buddy_config.write_file(path, json.dumps(clean, indent=2).encode(), 0o644)
        for entry in clean.values():
            if not self.system.folder_ready(entry["path"]):
                waiting.append(entry["name"])
                continue
            try:
                self.system.apply_share(entry)
                applied.append(entry["name"])
            except Exception as exc:  # noqa: BLE001 - one share must not stop the others
                problems.append(f"Shared folder {entry['name']}: {exc}")
        if applied:
            self.system.finish_shares(clean)
        return applied, waiting

    def _apply_apps(self, found: dict) -> tuple[list[str], list[str]]:
        """An app is put back on the list only where its data folder is still there (the pool
        survived); otherwise it would show as installed with nothing behind it."""
        ready: dict[str, dict] = {}
        missing = []
        for app_id, app in found["apps"].items():
            folder = str(app.get("storage_path") or "")
            if app.get("source") != "custom_compose" and folder.startswith("/mnt/alvaos/") \
                    and ".." not in folder.split("/") and self.system.folder_ready(folder):
                ready[app_id] = app
            else:
                missing.append(app_id)
        if ready:
            path = os.path.join(self.m.state_dir, "apps_state.json")
            current = buddy_config.read_json(path)
            buddy_config.write_file(path, json.dumps({**ready, **current}, indent=2).encode(), 0o644)
        return sorted(ready), sorted(missing)

    def _apply_devices(self, found: dict, problems: list[str]) -> int:
        """The phones and computers with the app: their sessions (only hashes of their
        tokens) and their Link keys. A password changed since ends them, as always."""
        path = os.path.join(self.m.state_dir, "files_sessions.json")
        sessions: dict[str, Any] = buddy_config.read_json(path)
        sessions.update(found["sessions"])
        buddy_config.write_file(path, json.dumps(sessions).encode())
        # So the phones recognise this NAS at home too; read again at every question.
        if found["proof"]:
            buddy_config.write_file(os.path.join(self.m.state_dir, buddy_config.PROOF_FILE), found["proof"], 0o600)
        failed = 0
        for phone in found["phones"]:
            if not link_client.add_phone(phone["key"], phone["device"], phone["name"], phone["user"]):
                failed += 1
        if failed:
            problems.append(f"{failed} phone(s) can only connect at home until AlvaOS Link is on; "
                            "restore again then.")
        return len({s["device"].get("id") for s in found["sessions"].values()})
