"""Boot upkeep (scripts/boot): the restore swap, fstab, the loader copy, and what
the web side does around a restore. Booting itself was tried in virtual machines."""

import hashlib
import json
import os
import shutil
import subprocess

import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BOOT = os.path.join(ROOT, "scripts", "boot")

pytestmark = pytest.mark.skipif(os.name != "posix" or not shutil.which("bash"), reason="needs bash")

# "mv --exchange -T A B" for hosts whose coreutils are older than Debian's.
FAKE_MV = """#!/bin/sh
if [ "$1" = --exchange ]; then
    mv "$3" "$3.swap" && mv "$4" "$3" && exec mv "$3.swap" "$4"
fi
exec mv "$@"
"""

# btrfs on ordinary folders: a snapshot is a copy.
FAKE_BTRFS = """#!/bin/sh
case "$2" in
    snapshot) shift 2; [ "$1" = -r ] && shift; cp -a "$1" "$2" ;;
    delete) rm -rf "${3:?}" ;;
esac
"""


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def read(name):
    with open(os.path.join(ROOT, name), encoding="utf-8") as handle:
        return handle.read()


def sh(script, *args, env=None):
    return subprocess.run(["bash", "-c", script, "bash", *map(str, args)], capture_output=True,
                          text=True, env={**os.environ, **(env or {})})


@pytest.fixture
def system(tmp_path):
    tools = tmp_path / "tools"
    for name, script in (("btrfs", FAKE_BTRFS), ("fake-mv", FAKE_MV)):
        write(tools / name, script)
        os.chmod(tools / name, 0o755)
    top = tmp_path / "top"
    point = top / "system-snapshots" / "20260101-000000-before-update"
    for base, version in ((point, "old"), (top / "@", "new")):
        write(base / "etc" / "fstab", f"fstab {version}\n")
        write(base / "boot" / "grub" / "x86_64-efi" / "normal.mod", f"modules {version}\n")
        write(base / "opt" / "version", version)
        write(base / "var" / "lib" / "alvaos" / "backup_snapshots.json", f'["{version}"]')
        write(base / "var" / "lib" / "alvaos" / "update_state.json", '{"status": "installing"}')
    env = {"PATH": f"{tools}:{os.environ['PATH']}"}
    return top, point, env


def restore(top, name, env):
    return sh(f'. "{BOOT}/system-restore.sh"; alvaos_restore "$1" "$2" fake-mv', top, name, env=env)


def test_restore_swaps_the_system_and_keeps_what_belongs_to_today(system):
    top, point, env = system
    result = restore(top, point.name, env)
    assert result.returncode == 0, result.stdout + result.stderr
    root = top / "@"
    assert (root / "opt" / "version").read_text() == "old"
    # GRUB's modules, fstab and the list of restore points stay as they are now.
    assert (root / "boot" / "grub" / "x86_64-efi" / "normal.mod").read_text() == "modules new\n"
    assert (root / "etc" / "fstab").read_text() == "fstab new\n"
    assert (root / "var" / "lib" / "alvaos" / "backup_snapshots.json").read_text() == '["new"]'
    assert json.loads((root / "var" / "lib" / "alvaos" / "update_state.json").read_text())["status"] == "idle"
    assert (root / "var" / "lib" / "alvaos" / "system_restored").read_text().startswith(point.name)
    # The restore point itself is untouched, and the previous system is kept once.
    assert (point / "opt" / "version").read_text() == "old"
    assert len(list(top.glob("@alvaos-before-restore-*"))) == 1

    # Choosing it again is safe.
    assert restore(top, point.name, env).returncode == 0
    assert (root / "opt" / "version").read_text() == "old"
    assert len(list(top.glob("@alvaos-before-restore-*"))) == 1


@pytest.mark.parametrize("name", ["", "..", "../@", "a/b", "x;reboot", "20260101-000000-missing"])
def test_restore_refuses_what_is_not_a_restore_point(system, name):
    top, _, env = system
    assert restore(top, name, env).returncode != 0
    assert (top / "@" / "opt" / "version").read_text() == "new"


def test_fstab_gets_nofail_once_and_nothing_else_changes(tmp_path):
    fstab = tmp_path / "fstab"
    fstab.write_text("UUID=a  /  btrfs  defaults,subvol=@  0  1\n"
                     "UUID=a  /var/lib/alvaos/system-snapshots  btrfs  defaults,subvol=system-snapshots  0  2\n"
                     "UUID=b  /boot/efi  vfat  defaults  0  2\n")
    env = {"ALVAOS_FSTAB": str(fstab), "ALVAOS_BOOT_LOG": str(tmp_path / "log")}
    for _ in range(2):
        assert sh(f'. "{BOOT}/alvaos-boot"; fix_fstab', env=env).returncode == 0
    lines = fstab.read_text().splitlines()
    assert lines[0].endswith("defaults,subvol=@  0  1")
    assert lines[1].split()[3] == "defaults,subvol=system-snapshots,nofail"
    assert lines[2].split()[3] == "defaults,nofail,x-systemd.device-timeout=30s"


def test_the_newer_boot_loader_is_copied_to_the_other_disk(tmp_path):
    first, second = tmp_path / "first", tmp_path / "second"
    write(first / "EFI" / "BOOT" / "BOOTX64.EFI", "loader 2")
    write(first / "EFI" / "AlvaOS" / "grub.cfg", "stub")
    second.mkdir()
    env = {"ALVAOS_BOOT_LOG": str(tmp_path / "log")}
    script = f'. "{BOOT}/alvaos-boot"; loader_time "$2"; copy_loader "$1" "$2"; copy_loader "$1" "$2"'
    result = sh(script, first, second, env=env)
    assert result.returncode == 0, result.stderr
    assert result.stdout.split() == ["0", "EFI/BOOT/BOOTX64.EFI", "EFI/AlvaOS/grub.cfg"] or \
        result.stdout.split() == ["0", "EFI/AlvaOS/grub.cfg", "EFI/BOOT/BOOTX64.EFI"]
    assert (second / "EFI" / "BOOT" / "BOOTX64.EFI").read_text() == "loader 2"


def test_the_package_and_the_installer_carry_the_boot_files():
    def read(path):
        with open(os.path.join(ROOT, path)) as f:
            return f.read()

    assert 'cp -r "${REPO_ROOT}/scripts/boot"' in read("scripts/package/build-deb.sh")
    assert 'cp -r "${SCRIPT_DIR}/../scripts/boot"' in read("installer/build.sh")
    assert "/opt/alvaos/boot/alvaos-boot setup" in read("installer/install-system.sh")
    assert "restore-point" in read("scripts/apply_update.sh")


# ── The web side ─────────────────────────────────────────────────────────────

@pytest.fixture
def backup(tmp_path, monkeypatch):
    monkeypatch.setenv("ALVAOS_STATE_DIR", str(tmp_path))
    from backup_manager import BackupManager
    manager = BackupManager(lambda *a, **k: (None, "no commands in tests"), dict)
    yield manager
    manager._stop_event.set()


def test_a_restore_done_at_boot_shows_in_the_status(tmp_path, monkeypatch, backup):
    from backup_manager import BackupManager
    backup._save_status({"system_pending_reboot": True, "system_pending_snapshot_path": "/x"})
    (tmp_path / "system_restored").write_text("20260101-000000-before-update\n2026-01-02T03:04:05+00:00\n")
    again = BackupManager(lambda *a, **k: (None, ""), dict)
    again._stop_event.set()
    status = again.get_status()
    assert status["system_pending_reboot"] is False
    assert status["system_last_rollback_at"] == "2026-01-02T03:04:05+00:00"
    assert status["system_last_restored_name"] == "20260101-000000-before-update"
    assert not (tmp_path / "system_restored").exists()


def test_the_web_rollback_asks_the_helper_to_swap_the_system(monkeypatch, backup):
    point = "/var/lib/alvaos/system-snapshots/20260101-000000-manual"
    called = []
    monkeypatch.setattr("backup_manager.platform.system", lambda: "Linux")
    monkeypatch.setattr(backup, "_path_exists_or_is_subvolume", lambda p: True)
    monkeypatch.setattr(backup, "list_system_snapshots", lambda: [{"snapshot_path": point}])
    monkeypatch.setattr(backup, "_restore_system", lambda name: (called.append(name), (True, ""))[1])
    ok, payload = backup.rollback_system_snapshot(point)
    assert ok and payload["reboot_required"]
    assert called == ["20260101-000000-manual"]
    assert backup.get_status()["system_pending_reboot"] is True


@pytest.mark.skipif(not (shutil.which("mksquashfs") and shutil.which("unsquashfs")), reason="needs squashfs-tools")
def test_installer_uses_only_an_undamaged_system_image(tmp_path):
    """A damaged or absent image means installing from the internet instead."""
    script = read("installer/install-system.sh")
    function = script[script.index("root_image_usable() {"):script.index("\nunpack_with_progress()")]
    (tmp_path / "root").mkdir()
    (tmp_path / "root" / "file").write_text("x")
    image = tmp_path / "rootfs.squashfs"
    subprocess.run(["mksquashfs", str(tmp_path / "root"), str(image), "-noappend", "-quiet"],
                   check=True, stdout=subprocess.DEVNULL)

    def usable():
        return subprocess.run(["bash", "-c", f"{function}\nroot_image_usable"], check=False,
                              env={"PATH": os.environ["PATH"], "ROOT_IMAGE": str(image),
                                   "INSTALL_LOG": str(tmp_path / "log")}).returncode == 0

    assert usable()
    digest = hashlib.sha256(image.read_bytes()).hexdigest()
    checksum = tmp_path / "rootfs.squashfs.sha256"
    checksum.write_text(f"{digest}  rootfs.squashfs\n")
    assert usable()
    checksum.write_text(f"{'0' * 64}  rootfs.squashfs\n")
    assert not usable()
    image.unlink()
    assert not usable()


def test_updates_never_walk_into_the_restore_points():
    """Restore points are whole read-only systems: not chowned, copied or deleted."""
    package = read("scripts/package/build-deb.sh")
    assert "chown -R alvaos:alvaos /var/lib/alvaos" not in package
    update = read("scripts/apply_update.sh")
    assert "chown -R alvaos:alvaos /var/lib/alvaos" not in update
    for line in update.splitlines():
        if "find /var/lib/alvaos " in line or "rsync -a" in line:
            assert "system-snapshots" in line or "! -name 'updates' ! -name 'system-snapshots'" in line, line
