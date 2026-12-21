"""Running tasks for the top bar (backend/jobs.py) and the tasks that report into it."""

import json
import subprocess
import threading
import time
from datetime import UTC, datetime, timedelta

import pytest

import jobs


@pytest.fixture(autouse=True)
def fresh_jobs(tmp_path, monkeypatch):
    monkeypatch.setenv("ALVAOS_STATE_DIR", str(tmp_path))
    jobs.reset()
    yield tmp_path
    jobs.reset()


def only(kind=None):
    listed = [j for j in jobs.listing() if kind is None or j["kind"] == kind]
    assert len(listed) == 1, listed
    return listed[0]


def test_a_task_reports_progress_and_finishes():
    job = jobs.start("gpu", "Installing the NVIDIA driver", step="Starting", link="apps.html#graphics")
    listed = only()
    assert listed["state"] == "running" and listed["progress"] is None and listed["step"] == "Starting"
    job.update(progress=140, step="Downloading")
    assert only()["progress"] == 100
    job.update(progress=None)
    assert only()["progress"] is None and only()["step"] == "Downloading"
    job.finish(done_text="The NVIDIA driver is installed.")
    listed = only()
    assert listed["state"] == "done" and listed["progress"] == 100 and listed["finished_at"]
    assert listed["done_text"] == "The NVIDIA driver is installed."
    job.update(progress=3)               # finished stays finished
    job.finish(error="late")
    assert only()["state"] == "done" and only()["progress"] == 100


def test_a_failed_task_keeps_its_sentence():
    jobs.start("app", "Installing Jellyfin").finish(error="It did not start.")
    listed = only()
    assert listed["state"] == "failed" and listed["error"] == "It did not start."


def test_the_same_key_is_one_task():
    first = jobs.start("app", "Installing Jellyfin", key="app:jellyfin")
    again = jobs.start("app", "Installing Jellyfin", key="app:jellyfin")
    assert first.id == again.id and jobs.find("app:jellyfin").id == first.id
    first.finish()
    assert jobs.find("app:jellyfin") is None
    assert jobs.start("app", "Updating Jellyfin", key="app:jellyfin").id != first.id


def test_running_tasks_come_first_and_old_finished_ones_go():
    old = jobs.start("app", "Old")
    old.finish()
    jobs._jobs[old.id]["finished_at"] = (datetime.now(UTC) - timedelta(hours=2)).isoformat()
    done = jobs.start("app", "Done")
    done.finish()
    jobs.start("app", "Running")
    assert [j["title"] for j in jobs.listing()] == ["Running", "Done"]


def test_the_list_survives_a_restart_and_orphans_are_stopped(fresh_jobs):
    jobs.start("gpu", "Installing the AMD driver")
    jobs.start("update", "Updating AlvaOS", key="update")
    saved = json.loads((fresh_jobs / "jobs.json").read_text())
    for job in saved:
        job["run"] = "an earlier backend"
    (fresh_jobs / "jobs.json").write_text(json.dumps(saved))
    jobs.reset()
    followed = []
    jobs.register_syncer("update", lambda job: followed.append(job.title))
    try:
        listed = {j["kind"]: j for j in jobs.listing()}
    finally:
        jobs._syncers.pop("update", None)
    assert listed["gpu"]["state"] == "failed" and listed["gpu"]["error"] == jobs.INTERRUPTED
    assert listed["update"]["state"] == "running" and followed == ["Updating AlvaOS"]


def test_many_threads_can_report_at_once():
    def work(n):
        job = jobs.start("app", f"Task {n}")
        for p in range(0, 101, 10):
            job.update(progress=p, step=str(p))
        job.finish()
    threads = [threading.Thread(target=work, args=(n,)) for n in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(jobs.listing()) == 8 and all(j["state"] == "done" for j in jobs.listing())


# ── The tasks that report ────────────────────────────────────────────────────

def test_an_alvaos_update_is_one_task_from_download_to_the_script(tmp_path):
    from update_manager import UpdateManager
    um = UpdateManager()
    um.state_file = str(tmp_path / "update_state.json")
    um.set_update_state("checking", "Checking stable channel")
    assert jobs.listing() == []                        # looking for updates is no task
    um.update_progress("downloading", "Downloading 1.1.0", 50, {})
    job = only()
    assert job["title"] == "Updating AlvaOS" and job["progress"] == 20 and job["step"] == "Downloading"
    um.set_update_state("idle", "Download complete", {})
    um.set_update_state("installing", "Installing AlvaOS update", {})
    assert only()["progress"] == 20                    # no number given: the bar stays
    um.update_progress("installing", "Starting update service", 10, {})
    assert only()["progress"] == 46
    # The script writes the rest to the state file; the list reads it back.
    um.update_progress("installing", "Running migrations", 85, {})
    assert only()["step"] == "Updating the settings"
    um.set_update_state("idle", "Check complete", {})  # a check meanwhile does not end it
    assert only()["state"] == "running"
    um.set_update_state("idle", "Install complete", {})
    assert only()["state"] == "done" and only()["done_text"] == "AlvaOS is up to date."


def test_system_updates_without_a_number_and_their_failure(tmp_path):
    from update_manager import UpdateManager
    um = UpdateManager()
    um.state_file = str(tmp_path / "update_state.json")
    um.set_update_state("installing", "Applying Debian updates")
    job = only()
    assert job["title"] == "Installing system updates" and job["progress"] is None
    um.set_update_state("error", "Install failed", {"error": "E: dpkg was interrupted"})
    job = only()
    assert job["state"] == "failed" and "Updates page" in job["error"] and "dpkg" not in job["error"]


def test_the_update_script_is_followed_through_the_state_file(tmp_path, monkeypatch):
    import api_jobs
    import app_services
    um = app_services.update_manager
    monkeypatch.setattr(um, "state_file", str(tmp_path / "update_state.json"))
    um.set_update_state("installing", "Installing AlvaOS update", {})
    # apply_update.sh writes the file itself, without the backend.
    (tmp_path / "update_state.json").write_text(json.dumps(
        {"status": "idle", "message": "Install complete", "progress": {"percent": 100}}))
    jobs.register_syncer("update", api_jobs._follow_update)
    assert only()["state"] == "done"


def test_an_app_install_reports_its_steps(monkeypatch, tmp_path):
    from app_store import AppStore
    store = AppStore.__new__(AppStore)
    store._status_lock = threading.RLock()
    store._active_install_status = None
    store._last_status_write = 0.0
    store.install_status_file = str(tmp_path / "status.json")
    monkeypatch.setattr(store, "get_app_details", lambda app_id: ({"name": "Jellyfin"}, None), raising=False)
    store._update_install_status("jellyfin", "starting", 0, "Initializing...", [], action="install")
    store._update_install_status("jellyfin", "installing", 40, "Pulling images: abc123 Downloading", [])
    job = only()
    assert job["title"] == "Installing Jellyfin" and job["step"] == "Downloading" and job["progress"] == 40
    store._update_install_status("jellyfin", "error", 0, "Failed to create containers: port 8096 in use", [])
    job = only()
    assert job["state"] == "failed"
    assert job["error"] == "Failed to create containers. The Apps page has the details."


def test_a_driver_install_reports_and_finishes(tmp_path):
    import gpu_manager as gm
    from test_gpu_manager import machine
    sys_root, ids = machine(tmp_path)

    def run(cmd, timeout=30, extra_env=None, input=None):
        return subprocess.CompletedProcess(cmd, 0, "ok", ""), None

    gpu = gm.GpuManager(run, installed=lambda pkgs: dict.fromkeys(pkgs, False), sys_root=str(sys_root),
                        restart_flag=str(tmp_path / "restart"), pci_ids=ids, available=lambda p: True)
    assert gpu.install("amd")[0]
    for _ in range(100):
        if not gpu.status()["job"]["running"]:
            break
        time.sleep(0.02)
    job = only("gpu")
    assert job["title"] == "Installing the AMD driver" and job["state"] == "done"
    assert job["link"] == gm.TASK_LINK


def test_the_list_needs_a_session_and_answers_with_it(tmp_path, monkeypatch):
    import importlib.util
    import os
    import auth_manager
    monkeypatch.setattr(auth_manager, "SETUP_STATUS_FILE", str(tmp_path / "setup_complete.json"))
    monkeypatch.setattr(auth_manager, "AUTH_FILE", str(tmp_path / "auth.json"))
    (tmp_path / "setup_complete.json").write_text("{}")
    spec = importlib.util.spec_from_file_location(
        "alvaos_backend_jobs", os.path.join(os.path.dirname(jobs.__file__), "alvaos-backend.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    client = module.app.test_client()
    assert client.get("/api/v1/jobs").status_code == 401
    jobs.start("app", "Installing Jellyfin", progress=30)
    token = auth_manager._create_session("someone", role="user")
    response = client.get("/api/v1/jobs", headers={"Authorization": token})
    assert response.status_code == 200
    [listed] = response.get_json()["jobs"]
    assert listed["title"] == "Installing Jellyfin" and listed["progress"] == 30 and "run" not in listed


def test_a_worker_that_raises_never_leaves_a_task_running():
    job = jobs.start("app", "Installing Jellyfin", key="app:jellyfin")

    def worker(app_id):
        job.update(progress=30)
        raise RuntimeError("boom with /secret/path")

    errors = []
    thread = threading.Thread(target=lambda: _run_quietly(jobs.guarded(lambda a: f"app:{a}", worker), "jellyfin", errors))
    thread.start()
    thread.join()
    assert len(errors) == 1                      # still raised, not swallowed
    listed = only("app")
    assert listed["state"] == "failed"
    assert listed["error"] == jobs.CRASHED
    assert "boom" not in listed["error"] and "secret" not in listed["error"]


def _run_quietly(fn, arg, errors):
    try:
        fn(arg)
    except RuntimeError as exc:
        errors.append(exc)


# ── An update whose script dies ──────────────────────────────────────────────

def _update_manager(tmp_path, monkeypatch, *, unit_active, age, status="installing"):
    import app_services
    um = app_services.update_manager
    monkeypatch.setattr(um, "state_file", str(tmp_path / "update_state.json"))
    monkeypatch.setattr(um, "updater_active", lambda: unit_active)
    jobs.register_syncer("update", __import__("api_jobs")._follow_update)
    um.set_update_state(status, "Installing package", {})
    state = json.loads((tmp_path / "update_state.json").read_text())
    state["updated_at"] = (datetime.now(UTC) - timedelta(seconds=age)).isoformat()
    (tmp_path / "update_state.json").write_text(json.dumps(state))
    jobs.find("update")   # the task exists from set_update_state
    return um


def test_a_dead_update_script_ends_the_task_as_failed(tmp_path, monkeypatch):
    _update_manager(tmp_path, monkeypatch, unit_active=False, age=900)
    job = only()
    assert job["state"] == "failed"
    assert "stopped before it finished" in job["error"]


def test_a_slow_but_living_update_stays_running(tmp_path, monkeypatch):
    _update_manager(tmp_path, monkeypatch, unit_active=True, age=7200)
    assert only()["state"] == "running"


def test_a_quiet_moment_after_the_last_step_is_not_a_failure(tmp_path, monkeypatch):
    _update_manager(tmp_path, monkeypatch, unit_active=False, age=20)
    assert only()["state"] == "running"


def test_a_backend_restart_in_the_middle_of_an_update_keeps_it_running(tmp_path, monkeypatch):
    _update_manager(tmp_path, monkeypatch, unit_active=True, age=60)
    jobs._save(force=True)
    jobs._jobs.clear()
    jobs._loaded = False
    assert only()["state"] == "running"     # read back from the file, unit still alive


def test_a_normal_update_still_finishes(tmp_path, monkeypatch):
    um = _update_manager(tmp_path, monkeypatch, unit_active=True, age=5)
    (tmp_path / "update_state.json").write_text(json.dumps(
        {"status": "idle", "message": "Install complete", "progress": {"percent": 100}}))
    assert only()["state"] == "done"
    assert um.get_update_state()["status"] == "idle"


def test_the_update_page_state_is_fixed_too(tmp_path, monkeypatch):
    um = _update_manager(tmp_path, monkeypatch, unit_active=False, age=900)
    state = um.get_update_state()
    assert state["status"] == "error" and state["message"] == um.DEAD_MESSAGE
