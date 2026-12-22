#!/usr/bin/env python3
"""Dev preview of the AlvaOS admin web UI with fake data, no NAS needed.

    python3 scripts/dev/preview_server.py [--port 8099] [--host 127.0.0.1] [--setup]

Serves frontend/ like the real backend does ("/" is the dashboard, {{VERSION}} is
filled in) and answers every /api/v1/* call with a believable fake: a home NAS
called "alvanas" with a mirrored pool, four shares, three people, four apps, a
VM, a finished backup and an update to 1.0.1. You are signed in as admin.

With --setup the NAS looks brand new (setup not done, three empty disks), so
setup.html can be walked through; opening setup.html starts the wizard again,
and every other page then sends you to it until the wizard is finished.
Changes are not kept: POST, PUT and DELETE
calls just answer success. Only the Python standard library is used.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import preview_fixtures as fx  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "frontend"))
STATE: dict[str, Any] = {"setup": False, "setup_done": False, "wiped": set(), "scenario": "", "imported": False}

SIGN_IN = ("<script>try{if(!localStorage.getItem('alvaos_token'))localStorage.setItem('alvaos_token','preview-token')}"
           "catch(e){}</script>")

Handler = Any  # (query, body) -> JSON-able value, or (value, status)


def _get_routes() -> list[tuple[str, Handler]]:
    """(path regex, handler) for GET requests; the first match wins."""
    setup = STATE["setup"]

    def fresh() -> bool:
        return setup and not STATE["setup_done"]

    def apps_installed(*_a: Any) -> Any:
        return {"apps": []} if setup else fx.apps_installed()

    def containers(*_a: Any) -> Any:
        return {"containers": []} if setup else fx.containers()

    return [
        (r"/setup/status", lambda *_a: ({"setup_complete": False, "version": fx.VERSION, "hostname": "alvaos"}
                                        if fresh() else {"setup_complete": True, "version": fx.VERSION})),
        (r"/auth/csrf-token", lambda *_a: {"csrf_token": "preview-csrf"}),
        (r"/auth/sessions", lambda *_a: fx.sessions()),
        (r"/auth/passkey/status", lambda *_a: {"offer": False}),
        (r"/auth/passkeys", lambda *_a: {"available": True, "can_add": False, "passkeys": [],
                                         "address": f"https://{fx.HOSTNAME}.local:8443/"}),
        (r"/auth/2fa/status", lambda *_a: {"success": True, "enabled": bool(STATE.get("tfa")), "totp_available": True}),
        (r"/users", lambda *_a: {"users": []} if setup else fx.users()),
        (r"/system/info", lambda *_a: fx.system_info()),
        (r"/system/history", lambda *_a: fx.system_history()),
        (r"/system/disk-temps", lambda *_a: {"success": True, "disks": [] if setup else fx.disk_temps()}),
        (r"/usb-import", lambda *_a: fx.usb_import()),
        (r"/alerts", lambda *_a: fx.alerts()),
        (r"/alerts/settings", lambda *_a: fx.alert_settings()),
        (r"/alerts/email", lambda *_a: fx.alerts_email()),
        (r"/notifications", lambda *_a: {"notifications": [], "unread_count": 0} if setup else fx.notifications()),
        (r"/system/network", lambda *_a: fx.network()),
        (r"/system/time", lambda *_a: {"success": True, "timezone": "Europe/Berlin", "ntp_enabled": True}),
        (r"/system/logs", lambda *_a: fx.logs()),
        (r"/system/power/ups", lambda *_a: fx.power_ups()),
        (r"/system/ups", lambda *_a: fx.ups()),
        (r"/system/ssh", lambda *_a: {"success": True, "available": True, "enabled": False, "port": 22,
                                      "password_login": True, "keys": []}),
        (r"/system/tls", lambda *_a: fx.tls()),
        (r"/system/gpu/stats", lambda *_a: fx.gpu_stats(setup)),
        (r"/system/gpu", lambda *_a: fx.gpu()),
        (r"/system/permissions/check", lambda *_a: {"success": True, "ok": True, "problems": []}),
        (r"/watchdog/status", lambda *_a: fx.watchdog()),
        (r"/link", lambda *_a: fx.link()),
        (r"/hub", lambda *_a: fx.hub()),
        (r"/hub/qr", lambda *_a: {"qr": fx.hub_qr()}),
        (r"/files-app", lambda *_a: fx.files_app()),
        (r"/ai/settings", lambda *_a: _ai_settings()),
        (r"/storage/disks/([^/]+)/smart", lambda _q, _b, name: fx.disk_smart(name)),
        (r"/storage/disks", lambda *_a: _wiped(fx.setup_scenario_disks(fx.disks(setup), STATE["scenario"]))),
        (r"/storage/pools/([^/]+)/subvolumes", lambda *_a: fx.subvolumes()),
        (r"/storage/pools/([^/]+)/activity", lambda *_a: fx.pool_activity()),
        (r"/storage/pools/([^/]+)/space", lambda *_a: fx.pool_space()),
        (r"/storage/pools", lambda *_a: fx.setup_scenario_pools(STATE["scenario"], STATE["imported"]) if setup else fx.pools()),
        (r"/storage/shares", lambda *_a: {"shares": []} if setup else fx.shares()),
        (r"/storage/health-checks", lambda *_a: fx.health_checks()),
        (r"/storage/disk-power", lambda *_a: fx.disk_power()),
        (r"/storage/available-paths", lambda *_a: {"paths": [fx.HOST_PATH]}),
        (r"/apps/available/([^/]+)", lambda _q, _b, app_id: fx.catalog().get(app_id, {"error": "not found"})),
        (r"/apps/available", lambda *_a: fx.apps_available()),
        (r"/apps/installed", apps_installed),
        (r"/apps/install/status", lambda *_a: {"status": "idle"}),
        (r"/apps/([^/]+)/update-status", lambda _q, _b, app_id: fx.app_update_status(app_id)),
        (r"/containers", containers),
        (r"/containers/([^/]+)/logs", lambda *_a: {"success": True, "logs": "2026-12-19 06:01:12 Server started\n2026-12-19 06:01:13 Ready\n"}),
        (r"/containers/([^/]+)", lambda *_a: {"State": {"Status": "running"}}),
        (r"/docker/status", lambda *_a: {"running": True, "error": None}),
        (r"/backup/settings", lambda *_a: fx.backup_settings()),
        (r"/backup/status", lambda *_a: fx.backup_status()),
        (r"/backup/sources", lambda *_a: fx.backup_sources()),
        (r"/backup/targets", lambda *_a: fx.backup_targets()),
        (r"/backup/copy", lambda *_a: fx.backup_copy()),
        (r"/backup/snapshots/browse", lambda *_a: {"success": True, "entries": [], "path": ""}),
        (r"/backup/snapshots", lambda q, *_a: fx.snapshots() if "copy" not in q.get("snapshot_class", []) else {"snapshots": []}),
        (r"/backup/system/snapshots", lambda *_a: fx.snapshots(system=True)),
        (r"/backup/pairing/status", lambda *_a: fx.buddy_status()),
        (r"/backup/buddy/settings", lambda *_a: fx.buddy_settings()),
        (r"/backup/buddy/remote/snapshots", lambda *_a: {"success": True, "snapshots": [], "vaults": []}),
        (r"/backup/buddy/recovery-kit", lambda *_a: {"success": True, "exists": False}),
        (r"/updates/alvaos/check", lambda *_a: fx.update_check()),
        (r"/updates/debian/check", lambda *_a: fx.debian_check()),
        (r"/updates/status", lambda *_a: ({"status": "installing", "message": "Installing AlvaOS update", "details": {}}
                                           if STATE.get("updating") else {"status": "idle"})),
        (r"/updates/history", lambda *_a: fx.update_history()),
        (r"/updates/rollback", lambda *_a: fx.update_rollback()),
        (r"/updates/settings", lambda *_a: {"success": True, "auto_check": True, "auto_apply": False,
                                            "auto_apply_debian": True, "channel": "stable"}),
        (r"/vms/isos", lambda *_a: fx.vm_isos()),
        (r"/vms/devices", lambda *_a: {"success": True, "usb": [], "pci": []}),
        (r"/vms/([^/]+)/snapshots", lambda *_a: {"success": True, "snapshots": []}),
        (r"/vms", lambda *_a: fx.vms(setup)),
        (r"/jobs", lambda *_a: ({"jobs": [fx.updating_job()]} if STATE.get("updating") else fx.jobs(bool(STATE.get("jobs"))))),
    ]


def _wiped(data: dict[str, Any]) -> dict[str, Any]:
    """Disks erased in this preview run look empty afterwards."""
    for disk in data.get("disks", []):
        if disk["name"] in STATE["wiped"]:
            disk["usage"] = {"role": "empty", "can_add_to_pool": True, "can_erase": False, "summary": "Empty and ready for a pool."}
    return data


def _ai_settings() -> dict[str, Any]:
    """Settings › Assistant keeps what was saved in this preview run."""
    if "ai" not in STATE:
        STATE["ai"] = fx.ai_settings()
    return STATE["ai"]


def _ai_save(body: dict[str, Any]) -> dict[str, Any]:
    data = _ai_settings()
    if "connections" in body:
        data["connections"] = [{**c, "id": c.get("id") or f"svc{i + 1}", "key_set": bool(c.get("api_key")),
                                "thinking": {}} for i, c in enumerate(body["connections"])]
        if data["connections"] and not data.get("assistant"):
            first = data["connections"][0]
            data["assistant"] = {"connection": first["id"]}
            data["model"] = (first.get("models") or [""])[0]
    for key in ("enabled", "level"):
        if key in body:
            data[key] = body[key]
    if "search" in body:
        data["search"] = body["search"]
    if "assistant" in body:
        data["assistant"] = {"connection": body["assistant"]["connection"]}
        data["model"] = body["assistant"]["model"]
    return data


def _post_result(method: str, path: str, body: Any) -> Any:
    """Answer for POST/PUT/PATCH/DELETE: success, plus what the page reads from it."""
    body = body if isinstance(body, dict) else {}
    if path == "/ai/settings":
        return _ai_save(body)
    if path == "/ai/test":
        return {"success": True, "reply": "Hello! Your NAS is doing fine."}
    if path == "/watchdog/check":
        return fx.watchdog()
    if path == "/auth/password":
        if body.get("current_password") != "a-long-sentence-1":
            return {"error": "The current password is not right."}, 403
        if STATE.get("tfa") and not body.get("code"):
            return {"error": "Type the code from your authenticator app.", "require_2fa": True}, 400
        return {"success": True, "signed_out": 1}
    if path == "/system/terminal/admin":
        if body.get("password") != "a-long-sentence-1":
            return {"error": "The password is not right."}, 403
        return {"error": "Preview only: there is no terminal here."}, 503
    if path == "/setup/complete":
        STATE["setup_done"] = True
        return {"success": True, "token": "preview-token", "csrf_token": "preview-csrf"}
    if path == "/auth/login":
        return {"success": True, "token": "preview-token", "csrf_token": "preview-csrf"}
    wipe = re.fullmatch(r"/storage/disks/([^/]+)/wipe", path)
    if wipe:
        STATE["wiped"].add(wipe.group(1))
        return {"success": True}
    if path == "/storage/pools/import" and method == "POST":
        STATE["imported"] = True
        return {"success": True}
    if path == "/storage/pools" and method == "POST" and STATE["scenario"] == "fail":
        return {"error": fx.SETUP_FAIL_ERROR}, 500
    if path == "/storage/pools" and method == "POST":
        return {"success": True, "pool_id": body.get("name") or "main", "mount_point": f"/mnt/alvaos/{body.get('name') or 'main'}"}
    if path == "/storage/shares" and method == "POST":
        return {"success": True, "share_id": "share-new"}
    if path == "/updates/alvaos/apply" or path.startswith("/updates/debian/"):
        return {"success": True, "message": "Started."}
    if path == "/system/hostname":
        return {"success": True, "hostname": body.get("hostname", fx.HOSTNAME)}
    if path in ("/ai/models",):
        return {"success": True, "models": ["llama3.1"]}
    if path.startswith("/system/power"):
        return {"success": True, "message": "Preview only: nothing was restarted."}
    return {"success": True, "message": "Done (preview)."}


class PreviewHandler(BaseHTTPRequestHandler):
    server_version = "AlvaOSPreview/1.0"

    def log_message(self, fmt: str, *args: Any) -> None:
        if os.environ.get("PREVIEW_VERBOSE"):
            sys.stderr.write(f"{self.address_string()} {fmt % args}\n")

    # ── helpers ──
    def _send(self, status: int, data: bytes, mimetype: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", mimetype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def _json(self, value: Any, status: int = 200) -> None:
        self._send(status, json.dumps(value).encode(), "application/json")

    def _body(self) -> Any:
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        try:
            return json.loads(raw) if raw else {}
        except ValueError:
            return {}

    # ── static files ──
    def _static(self, path: str) -> None:
        name = unquote(path).lstrip("/") or "index.html"
        if name == "setup.html" and STATE["setup"]:
            STATE["setup_done"] = False   # opening the wizard starts it again
            STATE["wiped"] = set()
            STATE["imported"] = False
            STATE["scenario"] = parse_qs(urlsplit(self.path).query).get("scenario", [""])[0]
        query = parse_qs(urlsplit(self.path).query)
        if name == "system.html":   # ?ai=ready / ?ai=none and ?tfa=1 pick what Settings shows
            if query.get("ai") == ["ready"]:
                STATE["ai"] = fx.ai_settings_ready()
            elif query.get("ai") == ["none"]:
                STATE["ai"] = fx.ai_settings()
            if "tfa" in query:
                STATE["tfa"] = query["tfa"] == ["1"]
        if name.startswith("apps/icons/"):
            self._send(200, fx.icon_svg(os.path.splitext(os.path.basename(name))[0]).encode(), "image/svg+xml")
            return
        full = os.path.abspath(os.path.join(ROOT, name))
        if not (full == ROOT or full.startswith(ROOT + os.sep)) or not os.path.isfile(full):
            self._send(404, f"File not found: {name}".encode(), "text/plain")
            return
        with open(full, "rb") as handle:
            data = handle.read()
        mimetype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if full.endswith((".html", ".css", ".js")):
            text = data.decode("utf-8").replace("{{VERSION}}", fx.VERSION)
            if full.endswith(".html") and os.path.basename(full) not in ("login.html", "setup.html"):
                # Preview only: be signed in without visiting the login page first.
                text = text.replace("<head>", "<head>" + SIGN_IN, 1)
            data = text.encode()
            mimetype = {"html": "text/html", "css": "text/css", "js": "application/javascript"}[full.rsplit(".", 1)[1]]
            mimetype += "; charset=utf-8"
        self._send(200, data, mimetype)

    # ── API ──
    def _api(self, method: str) -> None:
        parts = urlsplit(self.path)
        path = parts.path[len("/api/v1"):] or "/"
        query = parse_qs(parts.query)
        body = self._body() if method not in ("GET", "HEAD") else {}
        if method in ("GET", "HEAD"):
            for pattern, handler in _get_routes():
                match = re.fullmatch(pattern, path)
                if match:
                    self._json(handler(query, body, *match.groups()))
                    return
            sys.stderr.write(f"[preview] no fake for GET /api/v1{path}\n")
            self._json({"error": "No fake data for this endpoint in the preview."}, 404)
            return
        result = _post_result(method, path, body)
        if isinstance(result, tuple):   # (value, status) for a fake failure
            self._json(result[0], result[1])
            return
        self._json(result)

    def _handle(self, method: str) -> None:
        if urlsplit(self.path).path.startswith("/api/v1/"):
            self._api(method)
        elif method in ("GET", "HEAD"):
            self._static(urlsplit(self.path).path)
        else:
            self._send(405, b"Method not allowed", "text/plain")

    def do_GET(self) -> None:  # noqa: N802 - http.server naming
        self._handle("GET")

    def do_HEAD(self) -> None:  # noqa: N802
        self._handle("HEAD")

    def do_POST(self) -> None:  # noqa: N802
        self._handle("POST")

    def do_PUT(self) -> None:  # noqa: N802
        self._handle("PUT")

    def do_PATCH(self) -> None:  # noqa: N802
        self._handle("PATCH")

    def do_DELETE(self) -> None:  # noqa: N802
        self._handle("DELETE")


def main() -> None:
    parser = argparse.ArgumentParser(description="AlvaOS admin UI preview with fake data")
    parser.add_argument("--port", type=int, default=8099)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--setup", action="store_true", help="act like a fresh NAS that is not set up yet")
    parser.add_argument("--updating", action="store_true", help="an AlvaOS update is running (no percent known)")
    parser.add_argument("--jobs", action="store_true", help="show running tasks in the top bar")
    args = parser.parse_args()
    STATE["setup"] = args.setup
    STATE["jobs"] = args.jobs
    STATE["updating"] = args.updating
    server = ThreadingHTTPServer((args.host, args.port), PreviewHandler)
    mode = "fresh NAS (setup wizard)" if args.setup else "set up NAS, signed in as admin"
    print(f"AlvaOS preview ({mode}): http://{args.host}:{args.port}/")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
