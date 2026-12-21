"""Graphics cards and their drivers (backend/gpu_manager.py)."""

import os
import subprocess
import time

import pytest

import gpu_manager as gm
import priv_policy
from fakes import FakeSystem

PCI_IDS = """# test database
10de  NVIDIA Corporation
\t1280  GK208B [GeForce GT 710]
\t1c82  GP107 [GeForce GTX 1050 Ti]
\t1f82  TU117 [GeForce GTX 1650]
\t2484  GA104 [GeForce RTX 3070]
\t2504  GA106 [GeForce RTX 3060 Lite Hash Rate]
\t1380  GM107 [GeForce GTX 750 Ti]
\t\t1043 87b8  a subsystem line
1002  Advanced Micro Devices, Inc. [AMD/ATI]
\t73bf  Navi 21 [Radeon RX 6800/6800 XT / 6900 XT]
8086  Intel Corporation
\t4680  AlderLake-S GT1 [UHD Graphics 770]
"""


def card(sys_root, slot, vendor, device, driver="", render=False, cls="0x030000", boot_vga="0"):
    dev = sys_root / "bus/pci/devices" / slot
    dev.mkdir(parents=True)
    (dev / "class").write_text(cls + "\n")
    (dev / "vendor").write_text(vendor + "\n")
    (dev / "device").write_text(device + "\n")
    (dev / "boot_vga").write_text(boot_vga + "\n")
    if driver:
        target = sys_root / "bus/pci/drivers" / driver
        target.mkdir(parents=True, exist_ok=True)
        os.symlink(target, dev / "driver")
    if render:
        (dev / "drm/renderD128").mkdir(parents=True)


def machine(tmp_path):
    sys_root = tmp_path / "sys"
    card(sys_root, "0000:00:02.0", "0x8086", "0x4680", driver="i915", render=True, boot_vga="1")
    card(sys_root, "0000:01:00.0", "0x10de", "0x2484", driver="nouveau", render=True)
    card(sys_root, "0000:03:00.0", "0x1002", "0x73bf")
    card(sys_root, "0000:00:1f.3", "0x8086", "0x7ad0", cls="0x040300")          # sound: not a graphics card
    ids = tmp_path / "pci.ids"
    ids.write_text(PCI_IDS)
    return sys_root, (str(ids),)


def test_cards_are_found_with_their_names_and_drivers(tmp_path):
    sys_root, ids = machine(tmp_path)
    cards = {c["vendor"]: c for c in gm.detect(str(sys_root), ids)}
    assert set(cards) == {"intel", "nvidia", "amd"}
    assert cards["intel"]["model"] == "AlderLake-S GT1 [UHD Graphics 770]" and cards["intel"]["screen"]
    assert cards["intel"]["render_node"] == "/dev/dri/renderD128" and cards["intel"]["driver"] == "i915"
    assert cards["nvidia"]["model"] == "GA104 [GeForce RTX 3070]" and cards["nvidia"]["driver"] == "nouveau"
    assert cards["amd"]["driver"] == "" and cards["amd"]["vendor_name"] == "AMD"
    assert gm.detect(str(sys_root), ("/missing/pci.ids",))[0]["model"].startswith("Graphics card")


def test_each_card_says_what_it_needs(tmp_path):
    sys_root, ids = machine(tmp_path)
    have = {"firmware-misc-nonfree": True, "intel-media-va-driver-non-free": True, "vainfo": True}
    gpu = gm.GpuManager(None, installed=lambda pkgs: {p: have.get(p, False) for p in pkgs},
                        sys_root=str(sys_root), restart_flag=str(tmp_path / "restart"), pci_ids=ids)
    cards = {c["vendor"]: c for c in gpu.status()["cards"]}
    assert cards["intel"]["state"] == "ready" and cards["intel"]["missing"] == []
    assert cards["nvidia"]["state"] == "missing" and "nouveau" in cards["nvidia"]["advice"]
    assert "nvidia-driver" in cards["nvidia"]["missing"]
    assert cards["amd"]["state"] == "missing" and "firmware-amd-graphics" in cards["amd"]["missing"]


def test_installing_runs_apt_with_the_fixed_list_and_asks_for_a_restart(tmp_path):
    sys_root, ids = machine(tmp_path)
    ran = []

    written = []

    def run(cmd, timeout=30, extra_env=None, input=None):
        if cmd[0].endswith("/tee"):
            written.append((cmd, input))
        else:
            ran.append((cmd, extra_env))
        return subprocess.CompletedProcess(cmd, 0, "ok", ""), None

    flag = tmp_path / "restart"
    gpu = gm.GpuManager(run, installed=lambda pkgs: dict.fromkeys(pkgs, False), sys_root=str(sys_root),
                        restart_flag=str(flag), pci_ids=ids, available=lambda p: True)
    assert not gpu.install("matrox")[0]
    ok, message = gpu.install("nvidia")
    assert ok and "NVIDIA" in message
    for _ in range(100):
        if not gpu.status()["job"]["running"]:
            break
        time.sleep(0.02)
    assert ran[0][0][1:] == ["update"]
    headers = f"linux-headers-{os.uname().release}"
    assert ran[1][0][1:] == ["-y", "install", "linux-headers-amd64", headers, "nvidia-driver", "firmware-misc-nonfree",
                              "nvidia-container-toolkit"]
    assert priv_policy.validate(ran[1][0], FakeSystem()).argv == ran[1][0]   # the helper runs it as is
    assert ran[1][1] == {"DEBIAN_FRONTEND": "noninteractive"}
    # NVIDIA's own source first (the toolkit is not in Debian), exactly as the helper allows it.
    [(tee, source)] = written
    plan = priv_policy.validate(tee, FakeSystem())
    plan.stdin_check(source.encode())
    assert flag.exists() and gpu.status()["restart_needed"]
    gpu.clear_after_boot(boot_time=time.time() - 3600)          # started before the install: still needed
    assert flag.exists()
    gpu.clear_after_boot(boot_time=time.time() + 5)               # started after it: done
    assert not flag.exists()


def test_missing_headers_for_the_running_kernel_are_explained_not_retried(tmp_path):
    # After a kernel update Debian no longer offers the old kernel's headers.
    sys_root, ids = machine(tmp_path)
    ran = []

    def run(cmd, timeout=30, extra_env=None, input=None):
        if not cmd[0].endswith("/tee"):
            ran.append(cmd)
        return subprocess.CompletedProcess(cmd, 0, "ok", ""), None

    flag = tmp_path / "restart"
    gpu = gm.GpuManager(run, installed=lambda pkgs: dict.fromkeys(pkgs, False), sys_root=str(sys_root),
                        restart_flag=str(flag), pci_ids=ids, available=lambda p: False)
    assert gpu.install("nvidia")[0]
    for _ in range(100):
        if not gpu.status()["job"]["running"]:
            break
        time.sleep(0.02)
    job = gpu.status()["job"]
    assert [c[1:] for c in ran] == [["update"]]          # no apt install that cannot work
    assert "Updates page" in job["error"] and "restart the NAS" in job["error"]
    assert not flag.exists()
    assert "Updates page" in gm._apt_problem("E: Unable to locate package linux-headers-6.1.0-9-amd64")


def test_a_card_that_is_not_there_is_not_installed_for(tmp_path):
    sys_root = tmp_path / "sys"
    card(sys_root, "0000:00:02.0", "0x8086", "0x4680", driver="i915", render=True)
    gpu = gm.GpuManager(None, installed=lambda pkgs: {}, sys_root=str(sys_root), pci_ids=())
    assert gpu.install("nvidia") == (False, "There is no NVIDIA graphics card in this NAS.")


def test_apt_failures_are_explained():
    assert "non-free" in gm._apt_problem("E: Unable to locate package nvidia-driver")
    assert "Another installation" in gm._apt_problem("E: Could not get lock /var/lib/dpkg/lock-frontend")
    assert gm._apt_problem("dpkg: error\nE: Sub-process returned an error code (1)").endswith("error code (1)")


def test_secure_boot_is_read_from_efi(tmp_path):
    efivars = tmp_path / "sys/firmware/efi/efivars"
    efivars.mkdir(parents=True)
    var = efivars / "SecureBoot-8be4df61-93ca-11d2-aa0d-00e098032b8c"
    var.write_bytes(b"\x06\x00\x00\x00\x01")
    assert gm.secure_boot(str(tmp_path / "sys"))
    var.write_bytes(b"\x06\x00\x00\x00\x00")
    assert not gm.secure_boot(str(tmp_path / "sys"))


def test_every_package_is_checked_against_debian_in_ci():
    listed = open(os.path.join(os.path.dirname(__file__), "../../scripts/ci/optional-packages.txt")).read().split()
    for packages in gm.PACKAGES.values():
        assert set(packages) - {gm.TOOLKIT} <= set(listed)   # the toolkit comes from NVIDIA's source


def test_only_nvidias_signed_source_may_be_added():
    check = priv_policy.CONFIG_CHECKS[priv_policy.NVIDIA_SOURCE_FILE]
    check(gm.NVIDIA_SOURCE.encode())
    for bad in ("deb [trusted=yes] https://nvidia.github.io/libnvidia-container/stable/deb/amd64 /\n",
                "deb [signed-by=/tmp/k.asc] https://nvidia.github.io/libnvidia-container/stable/deb/amd64 /\n",
                gm.NVIDIA_SOURCE + "deb http://evil.example/ /\n", ""):
        with pytest.raises(priv_policy.PolicyError):
            check(bad.encode())
    key = open(os.path.join(os.path.dirname(__file__), "..", "..", "keys", "nvidia-container-toolkit.asc")).read()
    assert key.startswith("-----BEGIN PGP PUBLIC KEY BLOCK-----")


REAL_LOG = """The following NEW packages will be installed:
  glx-alternative-nvidia nvidia-legacy-check nvidia-support
*** The following unsupported devices are present in the machine:
*** 01:00.0 10de:128b GK208B [GeForce GT 710]
*** Aborting nvidia driver installation.
dpkg: error processing archive /var/cache/apt/archives/nvidia-legacy-check_550.163.01-2_amd64.deb (--unpack):
 new nvidia-legacy-check package pre-installation script subprocess returned error exit status 1
E: Sub-process /usr/bin/dpkg returned an error code (1)"""


def old_card_machine(tmp_path, device="0x1280"):
    sys_root = tmp_path / "sys"
    card(sys_root, "0000:01:00.0", "0x10de", device, driver="nouveau", render=True)
    ids = tmp_path / "pci.ids"
    ids.write_text(PCI_IDS)
    return sys_root, (str(ids),)


def test_old_nvidia_cards_are_legacy_newer_ones_are_not(tmp_path):
    for device, legacy in (("0x1280", True), ("0x1f82", False), ("0x2504", False), ("0x1380", False), ("0x1c82", False)):
        sys_root, ids = old_card_machine(tmp_path / device, device)
        [c] = gm.detect(str(sys_root), ids)
        assert c["legacy"] is legacy, c["model"]


def test_a_legacy_card_is_unsupported_and_gets_no_install(tmp_path):
    sys_root, ids = old_card_machine(tmp_path)
    ran = []
    gpu = gm.GpuManager(lambda *a, **k: ran.append(a), installed=lambda pkgs: dict.fromkeys(pkgs, False),
                        sys_root=str(sys_root), pci_ids=ids)
    [c] = gpu.status()["cards"]
    assert c["state"] == "unsupported" and c["advice"] == gm.UNSUPPORTED_ADVICE and c["missing"] == []
    assert gpu.install("nvidia") == (False, gm.UNSUPPORTED_ADVICE)
    assert not ran
    card(sys_root, "0000:00:02.0", "0x8086", "0x4680", driver="i915", render=True)
    cards = {c["vendor"]: c for c in gpu.status()["cards"]}
    assert cards["nvidia"]["advice"] == gm.UNSUPPORTED_ADVICE + " Your Intel graphics can convert video instead."


def test_nvidia_legacy_check_abort_is_not_a_dkms_failure():
    assert gm._apt_problem(REAL_LOG) == gm.UNSUPPORTED_ADVICE
    assert "DKMS" not in gm._apt_problem("dpkg: error\nE: bad return status for foo")
    assert "DKMS" in gm._apt_problem("Error! Bad return status for module build (dkms)")


def test_failed_legacy_check_purges_the_leftovers_allowed_by_the_helper(tmp_path):
    sys_root, ids = machine(tmp_path)
    ran = []

    def run(cmd, timeout=30, extra_env=None, input=None):
        ran.append(cmd)
        if cmd[1:3] == ["-y", "install"]:
            return subprocess.CompletedProcess(cmd, 100, "", REAL_LOG), None
        return subprocess.CompletedProcess(cmd, 0, "", ""), None

    left = {"nvidia-legacy-check": "unpacked", "nvidia-support": "half-installed", "openssh-server": "installed"}
    gpu = gm.GpuManager(run, installed=lambda pkgs: dict.fromkeys(pkgs, False), sys_root=str(sys_root),
                        restart_flag=str(tmp_path / "r"), pci_ids=ids, available=lambda p: True,
                        states=lambda pkgs: {p: left.get(p, "not-installed") for p in pkgs})
    assert gpu.install("nvidia")[0]
    for _ in range(100):
        if not gpu.status()["job"]["running"]:
            break
        time.sleep(0.02)
    assert gpu.status()["job"]["error"] == gm.UNSUPPORTED_ADVICE
    purge = [c for c in ran if "purge" in c]
    assert [c[1:] for c in purge] == [["-y", "purge", "nvidia-legacy-check", "nvidia-support"]]
    assert priv_policy.validate(purge[0], FakeSystem()).argv == purge[0]
    assert ran[-1][1:] == ["--configure", "-a"]


def test_repair_purges_a_half_installed_legacy_check(tmp_path):
    ran = []

    def run(cmd, timeout=30, extra_env=None, input=None):
        ran.append(cmd)
        return subprocess.CompletedProcess(cmd, 0, "", ""), None

    gpu = gm.GpuManager(run, sys_root=str(tmp_path), pci_ids=(),
                        states=lambda pkgs: {p: "half-installed" if p == "nvidia-legacy-check" else "not-installed"
                                             for p in pkgs})
    assert gpu.repair()[0]
    for _ in range(100):
        if not gpu.status()["job"]["running"]:
            break
        time.sleep(0.02)
    assert ran[0][1:] == ["-y", "purge", "nvidia-legacy-check"]
    assert ran[-1][1:] == ["--configure", "-a"]
