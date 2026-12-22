"""Fake NAS data for scripts/dev/preview_server.py.

Every function returns the JSON the real backend would answer for one /api/v1
endpoint, for a believable home NAS: "alvanas", one btrfs pool "tank" (two 4 TB
disks, mirrored, about 38% full) and an unused 1 TB SSD. Numbers that change on a
real NAS (CPU, memory, network) vary a little per call.
"""

from __future__ import annotations

import json
import math
import os
import random
import time
from datetime import UTC, datetime, timedelta
from typing import Any

VERSION = "1.0.0"
NEXT_VERSION = "1.0.1"
HOSTNAME = "alvanas"
IP = "192.168.1.20"
GIB = 1024**3
TIB = 1024**4
BOOT = time.time() - (9 * 86400 + 4 * 3600)
CATALOG_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "apps", "catalog.json")
HOST_PATH = "/mnt/alvaos/tank"


def now() -> datetime:
    return datetime.now(UTC)


def iso(delta: timedelta = timedelta(0)) -> str:
    return (now() + delta).isoformat(timespec="seconds")


def at(days_ago: int, hour: int = 2, minute: int = 0) -> str:
    """A time of day, some days back (backups run at night)."""
    day = now() - timedelta(days=days_ago)
    return day.replace(hour=hour, minute=minute, second=0, microsecond=0).isoformat(timespec="seconds")


def local_iso(delta: timedelta = timedelta(0)) -> str:
    return (datetime.now() + delta).isoformat(timespec="seconds")


# ── Storage ────────────────────────────────────────────────────────────────

POOL_TOTAL = int(3.64 * TIB)
POOL_USED = int(POOL_TOTAL * 0.38)


def _disk(name: str, model: str, size_bytes: int, size: str, serial: str, transport: str, temp: int, usage: dict,
          removable: bool = False) -> dict[str, Any]:
    return {
        "name": name, "path": f"/dev/{name}", "model": model, "size": size, "size_bytes": size_bytes,
        "serial": serial, "transport": transport, "is_removable": removable, "temp": temp,
        "rotational": not name.startswith("nvme") and "SSD" not in model and "MX500" not in model,
        "smart_status": "healthy", "usage": usage,
        "self_test": {"running": False, "last_short": iso(timedelta(days=-3)), "last_long": iso(timedelta(days=-12)),
                      "last": {"passed": True}},
    }


def disks(setup: bool = False) -> dict[str, Any]:
    in_pool = {"role": "pool", "pool_id": "tank", "pool_name": "tank", "can_add_to_pool": False, "can_erase": False,
               "summary": "Part of the pool tank"}
    free = {"role": "empty", "can_add_to_pool": True, "can_erase": False, "summary": "Empty and ready for a pool."}
    system = {"role": "system", "can_add_to_pool": False, "can_erase": False, "summary": "Runs AlvaOS. It cannot be erased or added to a pool."}
    return {"success": True, "disks": [
        _disk("nvme0n1", "Samsung SSD 980 250GB", 250 * 10**9, "233 GB", "S64DNX0R812345A", "nvme", 38, system),
        _disk("sda", "WDC WD40EFPX-68C6CN0", 4 * 10**12, "3.6 TB", "WD-WX12D4512345", "sata", 34, free if setup else in_pool),
        _disk("sdb", "WDC WD40EFPX-68C6CN0", 4 * 10**12, "3.6 TB", "WD-WX12D4598765", "sata", 35, free if setup else in_pool),
        {**_disk("sdc", "Crucial MX500 1TB", 10**12, "931.5 GB", "2147E5F1A0B2", "sata", 31, free), "asleep": True},
    ] + (_setup_extra_disks() if setup else [])}


def _setup_extra_disks() -> list[dict[str, Any]]:
    """A fresh NAS in the wizard also has an old disk that reports errors and a
    USB disk with files from another computer on it."""
    tired = _disk("sdd", "ST2000DM008-2FR102", 2 * 10**12, "1.8 TB", "ZFL0A7Q3", "sata", 41,
                  {"role": "empty", "can_add_to_pool": True, "can_erase": False, "summary": "Empty and ready for a pool."})
    tired["smart_status"] = "failed"
    tired["self_test"]["problem"] = {"severity": "critical", "text": "The disk reports that it is failing. Replace it soon."}
    usb = _disk("sde", "WD Elements 25A3", 2 * 10**12, "1.8 TB", "WX52A81CJ7PN", "usb", 30,
                {"role": "other", "can_add_to_pool": False, "can_erase": True,
                 "summary": "NTFS, 1.2 TB of files from another computer"}, removable=True)
    usb["smart_status"] = "unknown"
    return [tired, usb]


def disk_smart(name: str) -> dict[str, Any]:
    nvme = name.startswith("nvme")
    out: dict[str, Any] = {"smart_status": {"passed": True}, "temperature": {"current": 35},
                           "power_on_time": {"hours": 7421}}
    if nvme:
        out["nvme_smart_health_information_log"] = {"temperature": 38, "power_on_hours": 3120}
        return out
    names = [(1, "Raw_Read_Error_Rate", 0), (5, "Reallocated_Sector_Ct", 0), (9, "Power_On_Hours", 7421),
             (12, "Power_Cycle_Count", 41), (194, "Temperature_Celsius", 35), (197, "Current_Pending_Sector", 0),
             (198, "Offline_Uncorrectable", 0)]
    out["ata_smart_attributes"] = {"table": [{"id": i, "name": n, "value": 100, "raw": {"value": v}} for i, n, v in names]}
    return out


def pools(setup: bool = False) -> dict[str, Any]:
    if setup:
        return {"success": True, "pools": []}
    members = [
        {"devid": 1, "path": "/dev/sda", "size": "3.6 TB", "used": "1.4 TB", "size_bytes": 4 * 10**12, "missing": False},
        {"devid": 2, "path": "/dev/sdb", "size": "3.6 TB", "used": "1.4 TB", "size_bytes": 4 * 10**12, "missing": False},
    ]
    return {"success": True, "pools": [{
        "id": "tank", "name": "tank", "uuid": "9c1f4b7a-6e2d-4a53-b0c8-3d7e5f1a2b90", "raid_level": "raid1",
        "metadata_profile": "raid1", "status": "healthy", "mounted": True, "mount_point": HOST_PATH,
        "is_managed": True, "is_system_pool": False, "is_backup_disk": False, "missing_count": 0, "unprotected": {},
        "devices": ["/dev/sda", "/dev/sdb"], "members": members,
        "total_bytes": POOL_TOTAL, "used_bytes": POOL_USED, "free_bytes": POOL_TOTAL - POOL_USED,
        "used_percent": 38, "total_size": "3.6 TB", "used_size": "1.4 TB", "free_size": "2.2 TB",
    }, _system_pool()]}


def _system_pool() -> dict[str, Any]:
    """The disk AlvaOS runs from, as the backend lists it (named System, space read at /)."""
    total, used = 250 * 10**9, 21 * 10**9
    return {"id": "system", "name": "System", "uuid": "1b2c3d4e-0000-4a53-b0c8-3d7e5f1a2b91", "raid_level": "single",
            "metadata_profile": "dup", "status": "healthy", "mounted": True, "mount_point": "/",
            "is_managed": False, "is_system_pool": True, "is_backup_disk": False, "missing_count": 0, "unprotected": {},
            "devices": ["/dev/nvme0n1p2"], "members": [
                {"devid": 1, "path": "/dev/nvme0n1p2", "size": "232 GB", "used": "21 GB", "size_bytes": total, "missing": False}],
            "total_bytes": total, "used_bytes": used, "free_bytes": total - used, "used_percent": 8,
            "total_size": "233 GB", "used_size": "20 GB", "free_size": "213 GB"}


def pool_activity() -> dict[str, Any]:
    return {
        "scrub": {"state": "finished", "started": "Dec 1, 2026", "errors": 0, "uncorrectable": 0, "percent": 100},
        "balance": {"state": "none"}, "replace": {"state": "none"},
        "device_stats": {"/dev/sda": {}, "/dev/sdb": {}},
    }


def pool_space() -> dict[str, Any]:
    return {"state": "done", "error": "", "finished_at": iso(timedelta(hours=-5)), "result": {
        "folders": [{"name": "Media", "bytes": int(640 * GIB)}, {"name": "Photos", "bytes": int(412 * GIB)},
                    {"name": "Documents", "bytes": int(38 * GIB)}, {"name": "Backups", "bytes": int(120 * GIB)}],
        "apps": [{"name": "Jellyfin", "bytes": int(6 * GIB)}, {"name": "Immich", "bytes": int(22 * GIB)},
                 {"name": "Home Assistant", "bytes": int(3 * GIB)}],
        "restore_points": {"count": 14, "exclusive_bytes": int(18 * GIB), "items": [
            {"source_path": f"{HOST_PATH}/Photos", "created_at": iso(timedelta(days=-2)),
             "snapshot_path": f"{HOST_PATH}/.alvaos-snapshots/Photos-1", "exclusive_bytes": int(6 * GIB)},
            {"source_path": f"{HOST_PATH}/Documents", "created_at": iso(timedelta(days=-5)),
             "snapshot_path": f"{HOST_PATH}/.alvaos-snapshots/Documents-1", "exclusive_bytes": int(2 * GIB)}]},
    }}


def subvolumes() -> dict[str, Any]:
    return {"success": True, "subvolumes": [
        {"name": n, "path": f"{HOST_PATH}/{n}", "id": 256 + i} for i, n in enumerate(["Documents", "Photos", "Media", "Backups"])]}


def health_checks() -> dict[str, Any]:
    return {"success": True, "settings": {"scrub": "monthly", "start_hour": 3, "smart": "standard"}}


def shares() -> dict[str, Any]:
    def share(i: int, name: str, perms: dict[str, str], guest: bool = False, quota: int = 0, used: int = 0) -> dict[str, Any]:
        item = {"id": f"share-{i}", "name": name, "protocol": "smb", "path": f"{HOST_PATH}/{name}",
                "pool_id": "tank", "guest_access": guest, "read_only": False, "smb_permissions": perms}
        if quota:
            item.update(quota_bytes=quota, used_bytes=used)
        return item
    return {"success": True, "shares": [
        share(1, "Documents", {"anna": "write", "ben": "write"}),
        share(2, "Photos", {"anna": "write", "ben": "read"}, quota=600 * GIB, used=412 * GIB),
        share(3, "Media", {}, guest=True),
        share(4, "Backups", {"admin": "write"}),
        {**share(5, "anna", {"anna": "write"}, quota=200 * 10**9, used=48 * 10**9), "personal_for": "anna"},
    ]}


def users() -> dict[str, Any]:
    return {"users": [{"username": u, "created_at": iso(timedelta(days=-d)), "system_exists": True, "files_ready": True}
                      for u, d in (("admin", 40), ("anna", 38), ("ben", 21))]}


# ── Apps ───────────────────────────────────────────────────────────────────

_INSTALLED = [("jellyfin", "Jellyfin", "running", 8096, "10.10.3"), ("immich", "Immich", "running", 2283, "v1.123.0"),
              ("nextcloud", "Nextcloud", "exited", 8080, "30.0.4"),
              ("homeassistant", "Home Assistant", "running", 8123, "2025.1.2")]


def catalog() -> dict[str, Any]:
    with open(CATALOG_PATH, encoding="utf-8") as handle:
        return json.load(handle)


def _needs(app: dict[str, Any]) -> dict[str, Any]:
    schema = app.get("config_schema") or {}
    ports = [{"port": p["external"], "protocol": str(p.get("protocol") or "tcp"), "description": str(p.get("description") or "")}
             for p in schema.get("ports") or [] if isinstance(p.get("external"), int)]
    folders = [str(v.get("description") or v.get("container_path") or "") for v in schema.get("volumes") or []]
    return {"ports": ports, "folders": folders}


def apps_available() -> dict[str, Any]:
    out = []
    for app_id, app in catalog().items():
        if app.get("internal"):
            continue
        out.append({"id": app_id, "name": app.get("name", app_id), "description": app.get("description", ""),
                    "icon": app.get("icon", ""), "category": app.get("category", "Other"),
                    "version": app.get("version", "latest"), "needs": _needs(app)})
    return {"apps": out}


def apps_installed() -> dict[str, Any]:
    cat = catalog()
    apps = []
    for app_id, name, _state, _port, version in _INSTALLED:
        gpu = {"possible": False}
        if cat.get(app_id, {}).get("gpu"):
            gpu = {"possible": True, "on": app_id == "jellyfin", "card": "Intel UHD Graphics (N100)", "why_not": "",
                   "after": str(cat[app_id]["gpu"].get("after") or ""), "choices": [], "chosen": "",
                   "auto": "Intel UHD Graphics (N100)"}
        apps.append({
            "app_id": app_id, "name": name, "source": "catalog", "installed_version": version,
            "catalog_version": version, "update_available": app_id == "immich", "update_status": "available" if app_id == "immich" else "up_to_date",
            "update_source": "catalog", "storage_path": f"{HOST_PATH}/apps/{app_id}", "pool_path": HOST_PATH,
            "parent_subvolume": None, "port_mappings": {}, "volume_mappings": {}, "environment_vars": {},
            "installed_at": iso(timedelta(days=-30)), "updated_at": iso(timedelta(days=-9)), "gpu": gpu,
        })
    return {"apps": apps}


def containers() -> dict[str, Any]:
    out = []
    for i, (app_id, _name, state, port, _v) in enumerate(_INSTALLED):
        running = state == "running"
        out.append({
            "ID": f"c0ffee{i:06d}", "Names": f"alvaos-{app_id}-{app_id}-1", "Image": f"{app_id}:latest",
            "State": state, "Status": "Up 9 days" if running else "Exited (0) 2 days ago",
            "Ports": f"0.0.0.0:{port}->{port}/tcp" if running else "",
            "Labels": f"com.docker.compose.project=alvaos-{app_id}",
        })
    return {"containers": out}


def app_update_status(app_id: str) -> dict[str, Any]:
    update = app_id == "immich"
    return {"source": "catalog", "installed_version": "v1.123.0", "catalog_version": "v1.124.0" if update else "v1.123.0",
            "update_available": update, "update_status": "available" if update else "up_to_date", "update_source": "catalog"}


# ── Backup ─────────────────────────────────────────────────────────────────

def backup_settings() -> dict[str, Any]:
    return {"success": True, "settings": {
        "pool_backup": {"enabled": True, "interval_minutes": 1440, "keep_last": 30, "retention": "smart",
                        "sources": [f"{HOST_PATH}/Documents", f"{HOST_PATH}/Photos"], "target_path": HOST_PATH},
        "system_backup": {"enabled": True, "interval_minutes": 10080, "keep_last": 10,
                          "target_path": "/var/lib/alvaos/system-snapshots"}},
        "status": backup_status()["status"]}


def backup_status() -> dict[str, Any]:
    return {"status": {
        "pool_last_run_at": at(1), "pool_next_run_at": at(-1),
        "pool_last_status": "ok", "pool_last_error": "",
        "system_last_run_at": at(3, 3), "system_next_run_at": at(-4, 3),
        "system_last_status": "ok", "system_last_error": "", "system_last_snapshot_at": at(3, 3),
        "system_last_rollback_at": None, "system_pending_reboot": False, "system_pending_snapshot_path": None},
        "system": {"supported": True, "root_subvolume_id": 256, "default_subvolume_id": 256}}


def backup_sources() -> dict[str, Any]:
    return {"sources": [{"pool_id": "tank", "pool_name": "tank", "name": f"tank: {n}", "path": f"{HOST_PATH}/{n}",
                         "kind": "subvolume"} for n in ("Backups", "Documents", "Media", "Photos")]}


def backup_targets() -> dict[str, Any]:
    return {"targets": [{"name": "Pool: tank", "path": HOST_PATH, "kind": "pool"},
                        {"name": "System Default: /var/lib/alvaos/system-snapshots",
                         "path": "/var/lib/alvaos/system-snapshots", "kind": "system"}]}


def snapshots(system: bool = False) -> dict[str, Any]:
    out = []
    if system:
        for i in range(3):
            out.append({"snapshot_path": f"/var/lib/alvaos/system-snapshots/root-{i}", "snapshot_class": "system",
                        "source_path": "/", "created_at": at(3 + 7 * i, 3)})
        return {"snapshots": out}
    for i, folder in enumerate(["Photos", "Documents", "Photos", "Documents", "Photos", "Documents"]):
        day = i // 2
        out.append({"snapshot_path": f"{HOST_PATH}/.alvaos-snapshots/{folder}-{i}", "snapshot_name": f"{folder}-{i}",
                    "snapshot_class": "data", "source_path": f"{HOST_PATH}/{folder}",
                    "created_at": at(1 + day)})
    return {"snapshots": out}


def backup_copy() -> dict[str, Any]:
    return {"success": True, "enabled": False, "pool_id": "", "pool_name": "", "connected": False, "mounted": False,
            "stale": False, "running": False, "ejected": False, "last_copy_at": "", "enabled_at": "", "last_error": "",
            "choices": []}


def buddy_status() -> dict[str, Any]:
    return {"supported": True, "identity": {"node_id": "alvanas-4f2a91", "name": HOSTNAME, "public_key": ""},
            "peers": [], "tunnel": {"state": "up", "peers": []},
            "settings": buddy_settings()["settings"], "transfer": {"last_sync_status": "idle", "per_peer": {}},
            "mode": "transfer-ready", "requirements": {"linux": True, "link": True}}


def buddy_settings() -> dict[str, Any]:
    return {"success": True, "settings": {
        "enabled": False, "incoming_path": "", "incoming_quota_gb": 200, "outgoing_sources": [], "interval_minutes": 1440,
        "keep_last": 30, "recursive_retention": True, "peer_policies": {}, "encryption_enabled": False,
        "encryption_password_set": False}}


# ── System ─────────────────────────────────────────────────────────────────

_rng = random.Random()


def system_info() -> dict[str, Any]:
    t = time.time()
    cpu = max(2.0, 9 + 6 * math.sin(t / 7) + _rng.uniform(-2, 3))
    mem_used = 5.1 + 0.15 * math.sin(t / 30) + _rng.uniform(-0.05, 0.05)
    elapsed = t - BOOT
    return {
        "version": VERSION, "timestamp": local_iso(),
        "cpu": {"cores": 4, "threads": 8, "usage_percent": round(cpu, 1), "frequency_mhz": 2400.0,
                "model": "Intel(R) N100", "temperature_c": round(46 + 4 * math.sin(t / 20) + _rng.uniform(-1, 1), 1)},
        "memory": {"total_gb": 15.5, "used_gb": round(mem_used, 2), "available_gb": round(15.5 - mem_used, 2),
                   "percent": round(mem_used / 15.5 * 100, 1)},
        "disk": {"total_gb": 233.0, "used_gb": 31.4, "free_gb": 201.6, "percent": 13.5},
        "storage_pools": [{
            "id": "tank", "name": "tank", "mount_point": HOST_PATH, "mounted": True, "is_backup_disk": False,
            "last_check": {"state": "finished", "started_at": iso(timedelta(days=-18)), "errors": 0, "uncorrectable": 0},
            "total_gb": round(POOL_TOTAL / GIB, 2), "used_gb": round(POOL_USED / GIB, 2),
            "free_gb": round((POOL_TOTAL - POOL_USED) / GIB, 2), "percent": 38.0}],
        "network": {"hostname": HOSTNAME, "ip_address": IP},
        "io": {"net_bytes_sent": int(elapsed * 41000 + t % 97 * 90000), "net_bytes_recv": int(elapsed * 83000 + t % 89 * 160000),
               "disk_read_bytes": int(elapsed * 120000 + t % 83 * 400000),
               "disk_write_bytes": int(elapsed * 95000 + t % 79 * 300000)},
        "system": {"os": "Linux", "os_version": "6.12.9-alvaos", "architecture": "x86_64", "python_version": "3.12.8",
                   "uptime_hours": round(elapsed / 3600, 1),
                   "boot_time": datetime.fromtimestamp(BOOT).strftime("%Y-%m-%d %H:%M:%S"),
                   "effective_user": "alvaos", "is_root": False},
    }


def system_history() -> dict[str, Any]:
    """Three hours of made-up load for the Monitoring page."""
    t = time.time()
    samples = []
    for i in range(360, 0, -1):
        at_time = t - i * 30
        busy = max(0.0, math.sin(at_time / 900)) ** 6
        samples.append({"ts": int(at_time * 1000), "cpu": round(7 + 4 * math.sin(at_time / 200) + 55 * busy + _rng.uniform(-2, 2), 1),
                        "mem": round(33 + 3 * math.sin(at_time / 1500) + 9 * busy, 1),
                        "net_rx": round(90_000 + 22_000_000 * busy + _rng.uniform(0, 60_000)),
                        "net_tx": round(40_000 + 3_000_000 * busy + _rng.uniform(0, 30_000)),
                        "disk_read": round(60_000 + 5_000_000 * busy + _rng.uniform(0, 40_000)),
                        "disk_write": round(120_000 + 19_000_000 * busy + _rng.uniform(0, 80_000)),
                        "temp": round(44 + 2 * math.sin(at_time / 500) + 14 * busy + _rng.uniform(-0.5, 0.5), 1)})
    return {"success": True, "interval": 30, "samples": samples}


def alerts() -> dict[str, Any]:
    return {"alerts": [], "summary": {"critical": 0, "warning": 0, "info": 0, "total": 0}, "generated_at": iso()}


def notifications() -> dict[str, Any]:
    items = [
        ("info", "AlvaOS 1.0.1 is available", "A small update with fixes is ready to install.", "updates.html", 3, False),
        ("success", "Backup finished", "Documents and Photos were backed up yesterday at 02:00.", "backup.html", 26, True),
        ("info", "Immich has an update", "A new version of Immich is ready in Apps.", "apps.html", 50, False),
    ]
    out = [{"id": f"n{i}", "ts": iso(timedelta(hours=-h)), "severity": sev, "title": title, "message": msg,
            "source": "system", "link": link, "read": read, "dismissed": False, "dismissible": True}
           for i, (sev, title, msg, link, h, read) in enumerate(items)]
    return {"notifications": out, "unread_count": sum(1 for n in out if not n["read"])}


def network() -> dict[str, Any]:
    return {"interface": "enp2s0", "ip_address": IP, "subnet_mask": "255.255.255.0", "gateway": "192.168.1.1",
            "dns": ["192.168.1.1", "1.1.1.1"], "hostname": HOSTNAME}


def logs() -> dict[str, Any]:
    stamp = datetime.now().strftime("%b %d")
    lines = [f"{stamp} 06:{m:02d}:12 {HOSTNAME} {src}: {msg}" for m, src, msg in (
        (1, "alvaos-backend", "Started AlvaOS Backend."), (1, "smbd", "smbd version 4.19 started."),
        (2, "dockerd", "API listen on /run/docker.sock"), (4, "alvaos-backend", "Pool tank mounted."),
        (30, "CRON", "(root) CMD (alvaos-update-checker)"))]
    return {"logs": lines}


def alert_settings() -> dict[str, Any]:
    return {"success": True, "settings": {
        "telegram": {"enabled": False, "bot_token_configured": False, "paired": False, "paired_chat": "", "paired_at": None},
        "pairing": {"active": False, "code": "", "command": "", "expires_at": None}}}


def alerts_email() -> dict[str, Any]:
    return {"success": True, "email": {"enabled": False, "configured": False, "provider": "gmail", "recipient": "",
                                       "host": "", "port": 587, "password_set": False}, "report": {"weekly": False}}


def watchdog() -> dict[str, Any]:
    svc = [("Network shares (Samba)", "smbd"), ("Apps (Docker)", "docker"), ("AlvaOS Files", "alvaos-files"),
           ("AlvaOS Link", "alvaos-link"), ("Backup scheduler", "alvaos-backend")]
    return {"services": [{"label": a, "name": b, "active": True, "enabled": True} for a, b in svc],
            "last_check": iso(timedelta(minutes=-4)), "recoveries": []}


def tls() -> dict[str, Any]:
    return {"success": True, "ready": True, "https_only": False, "authority": "AlvaOS alvanas local authority",
            "fingerprint": "5A:1C:9E:42:B7:03:D8:6F:AA:21:7C:90:4E:E5:13:68:0B:CD:92:F4:3A:77:81:EE:5D:29:C0:B4:16:8F:A3:70",
            "names": [HOSTNAME, f"{HOSTNAME}.local"], "addresses": [IP], "ports": {"web": 8443, "files": 8444, "dav": 8445}}


def ups() -> dict[str, Any]:
    return {"success": True, "settings": {"enabled": False, "name": "", "shutdown_after_minutes": 0}, "detected": [],
            "live": {}, "on_battery_since": None, "job": {"running": False, "step": "", "error": ""},
            "shutdown_choices": [0, 1, 5, 10, 30]}


def power_ups() -> dict[str, Any]:
    return {"success": True, "settings": {"enabled": False, "charge_limit_percent": 80, "shutdown_percent": 20},
            "status": {"battery_present": False, "on_ac_power": True, "charge_limit_supported": False}}


def gpu() -> dict[str, Any]:
    return {"success": True, "restart_needed": False, "secure_boot": False, "job": {"running": False, "error": ""},
            "cards": [{"vendor": "intel", "vendor_name": "Intel", "model": "UHD Graphics (N100)", "driver": "i915",
                       "render_node": "/dev/dri/renderD128", "screen": False, "state": "ready", "missing": [],
                       "advice": "Ready. Jellyfin and Immich can use this card for video and photo work."}]}


def gpu_stats(setup: bool = False) -> dict[str, Any]:
    cards = [{"name": "Intel UHD Graphics (N100)", "vendor": "intel", "ready": True, "integrated": True, "usage": round(_rng.uniform(1, 9), 1),
              "vram_total": None, "vram_used": None, "freq_mhz": 450, "temp_c": None, "power_w": None}]
    if True:  # a card that still needs its driver
        cards.append({"name": "NVIDIA GK208B [GeForce GT 710]", "vendor": "nvidia", "ready": False, "integrated": False, "usage": None,
                      "vram_total": None, "vram_used": None, "freq_mhz": None, "temp_c": None, "power_w": None})
    return {"cards": cards}


def link() -> dict[str, Any]:
    return {"success": True, "available": True, "enabled": True, "running": True, "online": True,
            "node_id": "7f3a9c21d84b50e6a1c2f93b0d4e8a57", "own_relay": "", "relay": "relay.alvaos.example",
            "peers": [{"kind": "phone", "name": "Anna's iPhone", "user": "anna", "connected": True, "last_seen": int(time.time())},
                      {"kind": "phone", "name": "Ben's Pixel", "user": "ben", "connected": False,
                       "last_seen": int(time.time()) - 6 * 3600}]}


def hub_qr() -> str:
    """A real code for a made-up address; '' without python3-qrcode, as on the NAS."""
    try:
        import base64
        import io

        import qrcode
        import qrcode.image.svg
    except ImportError:
        return ""
    buf = io.BytesIO()
    qrcode.make("http://192.168.1.20:8090/", image_factory=qrcode.image.svg.SvgPathFillImage, border=4).save(buf)
    return "data:image/svg+xml;base64," + base64.b64encode(buf.getvalue()).decode()


def hub() -> dict[str, Any]:
    def app(app_id: str, name: str, icon: str, desc: str, enabled: bool = True, **extra: Any) -> dict[str, Any]:
        return {"id": app_id, "name": name, "icon": icon, "description": desc, "needs": extra.pop("needs", []),
                "personal": extra.pop("personal", None), "libraries": extra.pop("libraries", False),
                "models_choice": False, "feature": False, "enabled": enabled, "people": None, **extra}
    return {
        "success": True, "name": "AlvaOS Hub", "enabled": True, "running": True, "port": 8090, "https_port": 8444,
        "people_without_password": [], "people": ["admin", "anna", "ben"], "storage": {"cache_pool": "tank"},
        "cache_on_system_disk": False, "pools": [{"id": "tank", "name": "tank"}], "libraries_to_choose": ["Documents", "Media", "Photos"],
        "personal_folders": {"admin": "admin", "anna": "anna", "ben": "ben"}, "needs_personal_folder": [],
        "chat_service": {"available": False}, "store_apps": [], "office": {"state": "off"}, "message": "",
        "apps": [
            app("files", "Files", "folder", "The shared folders in the browser: open, upload, share links, trash and previous versions."),
            app("photos", "Photos", "image", "Everyone's own photos and the family's photo libraries, newest first, by month.",
                needs=["files"], personal="Photos", libraries=["Photos"], libraries_automatic=True, location={"mode": "personal"}),
            app("calendar", "Calendar", "calendar", "Everyone's own calendars and tasks, and family calendars in shared folders.",
                personal=".alvaos/calendar", libraries=[], location={"mode": "personal"}),
            app("contacts", "Contacts", "contact", "Everyone's address book, and shared ones for the household.",
                personal=".alvaos/contacts", libraries=[], location={"mode": "personal"}),
            app("chat", "Chat", "message-circle", "Chat with an AI model, like ChatGPT.", enabled=False,
                personal=".alvaos/chat", location={"mode": "personal"}, models_choice=True, keep_days=30, daily_limit=0,
                access={"mode": "all", "items": []}, people_access={}, search_people=None),
            app("office", "Office", "file-text", "Edit documents, spreadsheets and presentations in the browser.",
                enabled=False, needs=["files"], feature=True),
        ],
    }


def files_app() -> dict[str, Any]:
    return {"success": True, "enabled": True, "running": True, "port": 8090, "https_port": 8444, "people_without_password": []}


def ai_settings() -> dict[str, Any]:
    return {"success": True, "enabled": False, "level": "read", "key_set": False, "connections": [], "providers": {
        "ollama-local": {"label": "Ollama on your network", "base_url": "http://localhost:11434/v1", "needs_key": False, "model": "llama3.1"},
        "ollama-cloud": {"label": "Ollama Cloud", "base_url": "https://ollama.com/v1", "needs_key": True, "model": "gpt-oss:20b"},
        "openai": {"label": "OpenAI", "base_url": "https://api.openai.com/v1", "needs_key": True, "model": "gpt-4o-mini"},
        "other": {"label": "Another OpenAI-compatible service", "base_url": "", "needs_key": False, "model": ""}}}


def ai_settings_ready() -> dict[str, Any]:
    """The assistant set up: one service on the home network, turned on."""
    data = ai_settings()
    data.update(enabled=True, model="llama3.1", assistant={"connection": "home-ollama"}, search={"enabled": True},
                connections=[{"id": "home-ollama", "name": "Ollama at home", "provider": "ollama-local",
                              "base_url": "http://192.168.1.60:11434/v1", "models": ["llama3.1", "qwen2.5"],
                              "key_set": False, "thinking": {}}])
    return data


def sessions() -> dict[str, Any]:
    return {"sessions": [
        {"id": "s1", "device": "Chrome on Linux", "ip": "192.168.1.31", "current": True, "last_seen_at": iso(),
         "created_at": iso(timedelta(hours=-2))},
        {"id": "s2", "device": "Safari on iPhone", "ip": "192.168.1.44", "current": False,
         "last_seen_at": iso(timedelta(days=-1)), "created_at": iso(timedelta(days=-6))}]}


def disk_power() -> dict[str, Any]:
    return {"success": True, "spindown_minutes": 20, "disks": ["sda", "sdb"], "failed": []}


# ── Updates ────────────────────────────────────────────────────────────────

RELEASE_NOTES = """- Faster loading of the Photos page on large libraries
- Fixed: the data check sometimes showed "unknown date"
- Small improvements to the first-time setup
"""


def update_check() -> dict[str, Any]:
    return {"success": True, "current_version": VERSION, "latest_version": NEXT_VERSION, "update_available": True,
            "release": {"tag_name": f"v{NEXT_VERSION}", "published_at": iso(timedelta(days=-2)), "body": RELEASE_NOTES,
                        "assets": [{"name": f"alvaos_{NEXT_VERSION}_amd64.deb", "browser_download_url": "https://example.invalid/alvaos.deb"}]}}


def debian_check() -> dict[str, Any]:
    return {"success": True, "updates": [
        {"package": "openssl", "version": "3.0.15-1~deb12u1"}, {"package": "libssl3", "version": "3.0.15-1~deb12u1"},
        {"package": "linux-image-amd64", "version": "6.1.123-1"}],
        "os_upgrade": {"available": False, "current": {"version": "12", "codename": "bookworm"}}}


def update_history() -> dict[str, Any]:
    return {"history": [
        {"type": "alvaos", "version": VERSION, "timestamp": iso(timedelta(days=-9))},
        {"type": "debian", "packages": ["curl", "libcurl4"], "timestamp": iso(timedelta(days=-16))}]}


def update_rollback() -> dict[str, Any]:
    return {"success": True, "current_version": VERSION, "way_back_ready": True, "versions": []}


# ── VMs ────────────────────────────────────────────────────────────────────

def vms(setup: bool = False) -> dict[str, Any]:
    vm = {"id": "vm1", "name": "Windows 11", "os": "windows11", "os_name": "Windows 11", "state": "running", "image": None,
          "cpus": 4, "memory_mb": 8192, "disk_gb": 80, "disk_used_bytes": 31 * GIB, "autostart": False,
          "iso": "", "iso2": "", "iso_name": "", "iso2_name": "", "problem": ""}
    return {"success": True, "ready": True, "problem": "", "job": {"running": False, "error": ""}, "missing_packages": [],
            "account": True, "store": f"{HOST_PATH}/VMs", "host": {"supported": True, "reason": "", "cpus": 4, "memory_mb": 15872},
            "limits": {"cpus": 4, "memory_mb": 12288},
            "os_types": [{"id": "windows11", "name": "Windows 11", "tpm": True, "image": False},
                         {"id": "linux", "name": "Linux", "tpm": False, "image": False}],
            "pools": [{"id": "tank", "name": "tank"}], "vms": [vm]}


def vm_isos() -> dict[str, Any]:
    return {"success": True, "isos": [{"name": "debian-12.8.0-amd64-netinst.iso", "size": 650 * 2**20}]}


# ── Catalog icons ──────────────────────────────────────────────────────────

def icon_svg(name: str) -> str:
    colors = ["#2563eb", "#7c3aed", "#db2777", "#ea580c", "#059669", "#0891b2", "#4f46e5", "#ca8a04"]
    color = colors[sum(map(ord, name)) % len(colors)]
    letter = (name[:1] or "?").upper()
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="{color}"/>'
            f'<text x="32" y="43" font-family="sans-serif" font-size="32" font-weight="700" fill="#fff" text-anchor="middle">{letter}</text></svg>')


# ── Setup wizard scenarios (preview_server.py --setup, open setup.html?scenario=...) ──
# oldpool: two disks still hold storage from an earlier install; two: only two
# empty disks; fail: creating storage fails with a raw backend error.

SETUP_OLD_POOL_ID = "8d2e6f10-4b7a-4c1e-9a55-0f3b2c7d9e41"


def setup_scenario_disks(data: dict[str, Any], scenario: str) -> dict[str, Any]:
    disks_ = data.get("disks", [])
    if scenario == "two":
        data["disks"] = [d for d in disks_ if d["name"] in ("nvme0n1", "sda", "sdb")]
    elif scenario == "oldpool":
        old = {"role": "other_pool", "pool_id": SETUP_OLD_POOL_ID, "pool_name": "mainpool", "can_add_to_pool": False,
               "can_erase": True, "summary": 'Holds the Btrfs pool "mainpool". Import it to keep the data, '
                                            'or erase the disk to reuse it.'}
        data["disks"] = [dict(d, usage=dict(old)) if d["name"] in ("sda", "sdb") else d
                         for d in disks_ if d["name"] in ("nvme0n1", "sda", "sdb", "sdc")]
    return data


def setup_scenario_pools(scenario: str, imported: bool) -> dict[str, Any]:
    if scenario != "oldpool":
        return {"success": True, "pools": []}
    total = 3 * 10**12
    return {"success": True, "pools": [{
        "id": SETUP_OLD_POOL_ID, "name": "mainpool", "uuid": SETUP_OLD_POOL_ID, "raid_level": "raid1",
        "status": "healthy", "mounted": imported, "mount_point": "/mnt/alvaos/mainpool" if imported else "",
        "is_managed": imported, "is_system_pool": False, "is_backup_disk": False,
        "devices": ["/dev/sda", "/dev/sdb"], "total_bytes": total, "used_bytes": int(total * 0.4),
        "free_bytes": int(total * 0.6),
    }, _system_pool()]}


SETUP_FAIL_ERROR = ("Failed to create mount point: Command failed (1): sudo -n /opt/alvaos/bin/alvaos-priv -- "
                    "/usr/bin/mkdir -p /mnt/alvaos/main: mkdir: cannot create directory '/mnt/alvaos': Read-only file system")


# ── Running tasks in the top bar (GET /api/v1/jobs; preview_server.py --jobs) ──
# One task runs to the end in about 40 s after the server starts, so the toast
# and the finished state can be seen too.

JOBS_SINCE = time.time()


def jobs(demo: bool) -> dict[str, Any]:
    if not demo:
        return {"jobs": []}
    elapsed = time.time() - JOBS_SINCE
    started = iso(-timedelta(seconds=elapsed))
    app_progress = min(100, int(elapsed * 2.5))
    app = {"id": "job-jellyfin", "kind": "app", "title": "Updating Jellyfin", "link": "apps.html",
           "started_at": started, "updated_at": iso(), "error": "", "done_text": "Jellyfin is updated."}
    if app_progress < 100:
        app.update(state="running", progress=app_progress, finished_at="",
                   step="Downloading" if app_progress < 60 else "Starting")
    else:
        app.update(state="done", progress=100, step="", finished_at=iso(-timedelta(seconds=elapsed - 40)))
    return {"jobs": [
        {"id": "job-gpu", "kind": "gpu", "title": "Installing the NVIDIA driver", "state": "running",
         "progress": None, "step": "Downloading and installing. This takes a few minutes.",
         "link": "apps.html#graphics", "done_text": "", "error": "", "started_at": iso(-timedelta(minutes=3)),
         "updated_at": iso(), "finished_at": ""},
        app,
        {"id": "job-scrub", "kind": "scrub", "title": "Checking the data on tank", "state": "done", "progress": 100,
         "step": "", "link": "storage.html", "done_text": "The data check is done. Everything is fine.", "error": "",
         "started_at": iso(-timedelta(minutes=50)), "updated_at": iso(-timedelta(minutes=12)),
         "finished_at": iso(-timedelta(minutes=12))},
        {"id": "job-immich", "kind": "app", "title": "Installing Immich", "state": "failed", "progress": 30,
         "step": "", "link": "apps.html", "done_text": "",
         "error": "Failed to create containers. The Apps page has the details.",
         "started_at": iso(-timedelta(minutes=20)), "updated_at": iso(-timedelta(minutes=19)),
         "finished_at": iso(-timedelta(minutes=19))},
    ]}


def updating_job() -> dict[str, Any]:
    """An AlvaOS update that is running and knows no percent."""
    return {"id": "job-update", "kind": "update", "title": "Updating AlvaOS", "state": "running", "progress": None,
            "step": "Installing", "link": "updates.html", "done_text": "AlvaOS is up to date.", "error": "",
            "started_at": iso(-timedelta(minutes=1)), "updated_at": iso(), "finished_at": ""}


def disk_temps() -> list[dict[str, Any]]:
    return [{"name": "sda", "model": "WD Red Plus 4TB", "temp": 34, "asleep": False},
            {"name": "sdb", "model": "WD Red Plus 4TB", "temp": None, "asleep": True}]


def usb_import() -> dict[str, Any]:
    """Nothing plugged in."""
    return {"success": True, "volumes": [], "run": {"phase": "idle"}, "destination": None, "destinations": []}
