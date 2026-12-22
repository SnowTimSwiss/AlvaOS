#!/bin/bash
set -euo pipefail

# AlvaOS .deb Package Builder
# Builds the alvaos-system package for distribution

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
BUILD_DIR="${REPO_ROOT}/build/package"
VERSION="${ALVAOS_VERSION:-$(cat "${REPO_ROOT}/VERSION")}"

to_debian_version() {
    local raw="$1"
    local deb_version

    # Remove optional tag prefix.
    raw="${raw#v}"
    # "beta-v0.1.0": the stage first, then the number. Debian wants the
    # number first, the stage after "~" (sorts before 0.1.0 itself).
    if [[ "${raw}" =~ ^([Aa]lpha|[Bb]eta|[Rr][Cc]|[Pp]re)[._-]*v?([0-9][0-9.]*)$ ]]; then
        raw="${BASH_REMATCH[2]}~${BASH_REMATCH[1],,}"
    fi

    # Convert common prerelease wording to Debian-friendly form.
    deb_version="$(printf '%s' "${raw}" | sed -E \
        -e 's/[Rr]elease[._-]*[Cc]andidate[._-]*([0-9]+)/~rc\1/g' \
        -e 's/[Aa]lpha[._-]*([0-9]*)/~alpha\1/g' \
        -e 's/[Bb]eta[._-]*([0-9]*)/~beta\1/g' \
        -e 's/[Pp]re[._-]*([0-9]*)/~pre\1/g')"

    # Debian versions do not allow '_' and treat '-' specially.
    deb_version="${deb_version//_/.}"
    deb_version="${deb_version//-/\~}"   # quoted: a bare ~ would become $HOME
    deb_version="$(printf '%s' "${deb_version}" | sed -E 's/[^0-9A-Za-z.+:~]/./g')"
    deb_version="$(printf '%s' "${deb_version}" | sed -E 's/\.+/./g; s/~+/~/g; s/^\.//; s/\.$//')"

    if [[ -z "${deb_version}" ]]; then
        error "Could not derive a Debian version from '${raw}'"
    fi

    # Basic version format validation (alphanumeric, dots, colons, plus, tildes, hyphens)
    if ! [[ "${deb_version}" =~ ^[0-9A-Za-z.+:~_-]+$ ]]; then
        error "Derived Debian version '${deb_version}' contains invalid characters (from '${raw}')"
    fi

    printf '%s\n' "${deb_version}"
}

# Colors
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m'

log() {
    echo -e "${GREEN}[Package]${NC} $1"
}

error() {
    echo -e "${RED}[ERROR]${NC} $1" >&2
    exit 1
}

warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

DEB_VERSION="$(to_debian_version "${VERSION}")"

log "Building AlvaOS system package ${VERSION}"
if [ "${DEB_VERSION}" != "${VERSION}" ]; then
    warn "Using Debian package version '${DEB_VERSION}' (source version: '${VERSION}')"
fi

# Clean previous build
if [ -d "${BUILD_DIR}" ]; then
    log "Cleaning previous build..."
    rm -rf "${BUILD_DIR}"
fi

mkdir -p "${BUILD_DIR}"

# Create package directory structure
PKG_DIR="${BUILD_DIR}/alvaos-system_${DEB_VERSION}_amd64"
mkdir -p "${PKG_DIR}/DEBIAN"
mkdir -p "${PKG_DIR}/opt/alvaos/bin"
mkdir -p "${PKG_DIR}/opt/alvaos/webui"
mkdir -p "${PKG_DIR}/opt/alvaos/scripts"
mkdir -p "${PKG_DIR}/etc/alvaos"
mkdir -p "${PKG_DIR}/etc/systemd/system"
# Data roots that must exist at every boot (pools are mounted below /mnt/alvaos).
mkdir -p "${PKG_DIR}/usr/lib/tmpfiles.d"
printf 'd /mnt/alvaos 0755 root root -\n' > "${PKG_DIR}/usr/lib/tmpfiles.d/alvaos.conf"

log "Copying backend and frontend..."
# Copy backend modules
cp "${REPO_ROOT}/backend/"*.py "${PKG_DIR}/opt/alvaos/bin/"
chmod +x "${PKG_DIR}/opt/alvaos/bin/alvaos-backend.py"
# Privilege helper: the only command the alvaos user may run via sudo.
cp "${REPO_ROOT}/backend/alvaos-priv" "${PKG_DIR}/opt/alvaos/bin/alvaos-priv"
chmod 755 "${PKG_DIR}/opt/alvaos/bin/alvaos-priv"

# Update signing public key (see docs/RELEASE.md). Without it the system
# refuses to install AlvaOS updates, which is the safe default.
if [ -f "${REPO_ROOT}/keys/update-signing.pub" ]; then
    mkdir -p "${PKG_DIR}/opt/alvaos/keys"
    cp "${REPO_ROOT}/keys/update-signing.pub" "${PKG_DIR}/opt/alvaos/keys/update-signing.pub"
    chmod 644 "${PKG_DIR}/opt/alvaos/keys/update-signing.pub"
else
    log "WARNING: keys/update-signing.pub missing; installed systems will reject updates"
fi
# NVIDIA's apt key, for its container toolkit (backend/gpu_manager.py NVIDIA_SOURCE).
mkdir -p "${PKG_DIR}/opt/alvaos/keys"
cp "${REPO_ROOT}/keys/nvidia-container-toolkit.asc" "${PKG_DIR}/opt/alvaos/keys/nvidia-container-toolkit.asc"
chmod 644 "${PKG_DIR}/opt/alvaos/keys/nvidia-container-toolkit.asc"

# AlvaOS Link (iroh): the Python library of the Link daemon comes along inside the package
# (a wheel with its own native library; checked against the hash before it is used).
IROH_WHEEL="iroh-1.1.0-py3-none-manylinux_2_28_x86_64.whl"
IROH_SHA256="4989c7b8f6ab2ebe7afc0c2cf55b7608f7fd05f02bffee1af8d937e05de0e768"
mkdir -p "${BUILD_DIR}/wheels" "${PKG_DIR}/opt/alvaos/vendor"
if [ ! -f "${BUILD_DIR}/wheels/${IROH_WHEEL}" ]; then
    python3 -m pip download "iroh==1.1.0" --no-deps --only-binary=:all: --platform manylinux_2_28_x86_64 \
        --python-version 3.11 -d "${BUILD_DIR}/wheels"
fi
echo "${IROH_SHA256}  ${BUILD_DIR}/wheels/${IROH_WHEEL}" | sha256sum -c - >/dev/null \
    || error "The iroh wheel does not match its checksum"
python3 -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' \
    "${BUILD_DIR}/wheels/${IROH_WHEEL}" "${PKG_DIR}/opt/alvaos/vendor"

# Passkeys (backend/passkeys.py): python3-fido2 comes along the same way, not as a
# dependency: updates install with dpkg -i, which cannot fetch one. Pure Python;
# it needs python3-cryptography (>=2.6, !=35, <45; Debian 13 has 43).
FIDO2_WHEEL="fido2-1.2.0-py3-none-any.whl"
FIDO2_SHA256="f7c8ee62e359aa980a45773f9493965bb29ede1b237a9218169dbfe60c80e130"
if [ ! -f "${BUILD_DIR}/wheels/${FIDO2_WHEEL}" ]; then
    python3 -m pip download "fido2==1.2.0" --no-deps --only-binary=:all: -d "${BUILD_DIR}/wheels"
fi
echo "${FIDO2_SHA256}  ${BUILD_DIR}/wheels/${FIDO2_WHEEL}" | sha256sum -c - >/dev/null \
    || error "The fido2 wheel does not match its checksum"
python3 -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' \
    "${BUILD_DIR}/wheels/${FIDO2_WHEEL}" "${PKG_DIR}/opt/alvaos/vendor"
cp "${REPO_ROOT}/scripts/alvaos-link.service" "${PKG_DIR}/etc/systemd/system/"
cp "${REPO_ROOT}/scripts/alvaos-link.service" "${PKG_DIR}/opt/alvaos/scripts/"

# Boot loader, boot menu and restore points (scripts/boot/alvaos-boot)
cp -r "${REPO_ROOT}/scripts/boot" "${PKG_DIR}/opt/alvaos/boot"
chmod 755 "${PKG_DIR}/opt/alvaos/boot/alvaos-boot"

# Copy frontend
cp -r "${REPO_ROOT}/frontend/"* "${PKG_DIR}/opt/alvaos/webui/"

# Copy app catalog
mkdir -p "${PKG_DIR}/opt/alvaos/apps/icons"
cp "${REPO_ROOT}/apps/catalog.json" "${PKG_DIR}/opt/alvaos/apps/"

# Copy VERSION
cp "${REPO_ROOT}/VERSION" "${PKG_DIR}/etc/alvaos/VERSION"

# Copy update scripts
cp "${REPO_ROOT}/scripts/update_checker.sh" "${PKG_DIR}/opt/alvaos/scripts/"
cp "${REPO_ROOT}/scripts/apply_update.sh" "${PKG_DIR}/opt/alvaos/scripts/"
cp "${REPO_ROOT}/scripts/setup_sudoers.sh" "${PKG_DIR}/opt/alvaos/scripts/"
cp "${REPO_ROOT}/scripts/sudoers.alvaos" "${PKG_DIR}/opt/alvaos/scripts/"
chmod +x "${PKG_DIR}/opt/alvaos/scripts/update_checker.sh" "${PKG_DIR}/opt/alvaos/scripts/apply_update.sh" "${PKG_DIR}/opt/alvaos/scripts/setup_sudoers.sh"

# Copy update checker and watchdog units (each run by its timer)
cp "${REPO_ROOT}/scripts/alvaos-update-checker.service" "${PKG_DIR}/etc/systemd/system/"
cp "${REPO_ROOT}/scripts/alvaos-update-checker.timer" "${PKG_DIR}/etc/systemd/system/"
cp "${REPO_ROOT}/backend/alvaos-watchdog.service" "${PKG_DIR}/etc/systemd/system/"
cp "${REPO_ROOT}/backend/alvaos-watchdog.timer" "${PKG_DIR}/etc/systemd/system/"
# AlvaOS Files: installed, but off until it is turned on under Apps.
cp "${REPO_ROOT}/scripts/alvaos-files.service" "${PKG_DIR}/etc/systemd/system/"
cp "${REPO_ROOT}/scripts/alvaos-files.service" "${PKG_DIR}/opt/alvaos/scripts/"
cp "${REPO_ROOT}/scripts/alvaos-vm@.service" "${PKG_DIR}/etc/systemd/system/"
cp "${REPO_ROOT}/scripts/alvaos-vm@.service" "${PKG_DIR}/opt/alvaos/scripts/"

log "Creating configuration files..."
# Create version file
cat > "${PKG_DIR}/etc/alvaos/version.json" << EOF
{
  "alvaos_version": "${VERSION}",
  "build_date": "$(date -Iseconds)",
  "update_channel": "stable"
}
EOF

log "Creating systemd unit file..."
cat > "${PKG_DIR}/etc/systemd/system/alvaos.service" << 'EOF'
[Unit]
Description=AlvaOS Web Interface
After=network.target network-manager.service

[Service]
Type=simple
User=alvaos
Group=alvaos
WorkingDirectory=/opt/alvaos/bin
ExecStart=/usr/bin/python3 /opt/alvaos/bin/alvaos-backend.py
Restart=always
RestartSec=10
Environment="PYTHONUNBUFFERED=1"

[Install]
WantedBy=multi-user.target
EOF

log "Creating sudoers rules..."
mkdir -p "${PKG_DIR}/etc/sudoers.d"
cp "${REPO_ROOT}/scripts/sudoers.alvaos" "${PKG_DIR}/etc/sudoers.d/alvaos"
chmod 440 "${PKG_DIR}/etc/sudoers.d/alvaos"

log "Creating package control file..."
cat > "${PKG_DIR}/DEBIAN/control" << EOF
Package: alvaos-system
Version: ${DEB_VERSION}
Architecture: amd64
Maintainer: AlvaOS Team <dev@alvaos.org>
Depends: python3, python3-yaml, python3-cryptography, python3-flask, python3-waitress, python3-psutil, python3-requests, python3-pyotp, python3-qrcode, python3-pil, python3-h11, docker.io, docker-compose, btrfs-progs, wireguard-tools, nbd-client, cryptsetup, systemd, smartmontools, hdparm, nfs-kernel-server, samba, samba-vfs-modules, miniupnpc, pciutils, network-manager
Recommends: ffmpeg, libheif-examples, poppler-utils
Section: admin
Priority: optional
Homepage: https://github.com/SnowTimSwiss/AlvaOS
Description: AlvaOS NAS operating system
 Features:
  - Btrfs storage pools with easy expansion
  - RAID status monitoring and warnings
  - Network shares (NFS/SMB)
  - Docker container management
  - Clean web-based management UI
EOF

log "Creating pre-install script..."
cat > "${PKG_DIR}/DEBIAN/preinst" << 'PREINST'
#!/bin/bash
# The first update that brings restore points has nobody to make one before it:
# do it here, so "Go back to before the last update" works for this one too.
# On a NAS the installer set up, the first update is an "install" for dpkg: the
# installer copies the files without registering the package. Never fails the update.
snapshots=/var/lib/alvaos/system-snapshots
# Older versions' update script copied the restore points (whole systems) into
# its settings backup. Only that copy goes; the restore points stay.
rm -rf --one-file-system /var/lib/alvaos.bak/system-snapshots 2>/dev/null || true
if { [ "$1" = upgrade ] || [ "$1" = install ]; } && [ -f /opt/alvaos/bin/alvaos-backend.py ] \
        && [ ! -x /usr/local/lib/alvaos-boot/alvaos-boot ] \
        && [ "$(findmnt -no FSROOT /)" = /@ ] && mountpoint -q "$snapshots"; then
    name="$(date -u +%Y%m%d-%H%M%S)-before-update"
    if btrfs subvolume snapshot / "$snapshots/$name" >/dev/null; then
        # dpkg has already noted this update as half done. The restore point is
        # from before it: without this, apt would be broken after going back.
        grep -lx 'Package: alvaos-system' "$snapshots/$name"/var/lib/dpkg/updates/[0-9]* 2>/dev/null \
            | xargs -r rm -f
        btrfs property set -ts "$snapshots/$name" ro true || true
        python3 - "$snapshots" "$name" <<'PY' || true
import json, os, secrets, sys
from datetime import datetime, timezone

folder, name = sys.argv[1], sys.argv[2]
path = os.path.join(os.path.dirname(folder), "backup_snapshots.json")
try:
    with open(path) as f:
        entries = json.load(f)
    owner = os.stat(path)
except FileNotFoundError:
    entries, owner = [], os.stat(os.path.dirname(path))
now = datetime.now(timezone.utc)
entries.append({"id": f"sys-{now:%Y%m%d%H%M%S}-{secrets.token_hex(3)}", "source_path": "/",
                "snapshot_name": name, "snapshot_path": os.path.join(folder, name),
                "target_root": folder, "target_base_path": folder, "created_at": now.isoformat(),
                "trigger": "before-update", "snapshot_class": "system"})
with open(path + ".tmp", "w") as f:
    json.dump(entries, f, indent=2)
os.chown(path + ".tmp", owner.st_uid, owner.st_gid)
os.replace(path + ".tmp", path)
PY
    fi
fi
exit 0
PREINST
chmod +x "${PKG_DIR}/DEBIAN/preinst"

log "Creating post-install script..."
cat > "${PKG_DIR}/DEBIAN/postinst" << 'EOF'
#!/bin/bash
set -e

echo "Configuring AlvaOS..."

# Create alvaos system user if it doesn't exist
if ! id alvaos >/dev/null 2>&1; then
    useradd -r -s /usr/sbin/nologin -d /var/lib/alvaos -M alvaos
fi
# Virtual machines run as their own account (backend/vm_ops.py)
if ! id alvaos-vm >/dev/null 2>&1; then
    useradd -r -g alvaos -s /usr/sbin/nologin -d /nonexistent -M alvaos-vm
fi

# Create necessary directories
mkdir -p /var/log/alvaos
mkdir -p /var/lib/alvaos
mkdir -p /etc/alvaos
mkdir -p /mnt/alvaos
mkdir -p /var/lib/alvaos/compose /var/lib/alvaos/updates
# VPN apps get the host's WireGuard module instead of CAP_SYS_MODULE.
echo wireguard > /etc/modules-load.d/alvaos-wireguard.conf
modprobe wireguard 2>/dev/null || true
# Buddy Backup attaches the encrypted vault on a buddy as a network block device.
echo nbd > /etc/modules-load.d/alvaos-nbd.conf
echo "options nbd nbds_max=16 max_part=0" > /etc/modprobe.d/alvaos-nbd.conf
modprobe nbd nbds_max=16 max_part=0 2>/dev/null || true

# Repair critical root-owned system files if a previous broken package/update
# left the system unable to use sudo. postinst runs as root, so this is the
# safest place to recover.
if [ -e /usr/bin/sudo ]; then
    chown root:root /usr/bin/sudo
    chmod 4755 /usr/bin/sudo
fi

# Set permissions. Code is root-owned and read-only for the service user:
# the watchdog, apply_update.sh and the privilege helper run as root, so a
# service-writable /opt/alvaos would be a direct path to root.
chown -R root:root /opt/alvaos
chmod -R go-w /opt/alvaos
# Not into the system restore points: they are read-only snapshots, and one
# failing chown would fail the whole update.
find /var/lib/alvaos -path /var/lib/alvaos/system-snapshots -prune -o -exec chown -h alvaos:alvaos {} +
chown -R alvaos:alvaos /var/log/alvaos
# Read-only for the service: it only reads the version (the same as the code).
chown -R root:root /etc/alvaos

# Ensure sudoers rules are repaired/updated on both fresh install and deb upgrades
mkdir -p /etc/sudoers.d
if [ -x /opt/alvaos/scripts/setup_sudoers.sh ]; then
    /opt/alvaos/scripts/setup_sudoers.sh
else
    chown root:root /etc/sudoers.d/alvaos
    chmod 440 /etc/sudoers.d/alvaos
    visudo -c -f /etc/sudoers.d/alvaos >/dev/null
fi

# Reload systemd
systemctl daemon-reload

# Enable services
systemctl enable alvaos.service
# The update checker used to run only at boot; a timer now runs it daily.
systemctl disable alvaos-update-checker.service >/dev/null 2>&1 || true
systemctl enable --now alvaos-update-checker.timer || true
systemctl enable --now alvaos-watchdog.timer || true
# AlvaOS Link: phones and buddies reach this NAS without a router setting.
systemctl enable --now alvaos-link.service || true
systemctl try-restart alvaos-link.service || true
# AlvaOS Files (the Hub) keeps running after an update when it was on, and stays off otherwise.
# "try-restart" is not enough: the old package's prerm has just stopped it, and try-restart
# leaves a stopped service stopped, so the Hub stayed "starting" until it was turned off and on.
if systemctl is-enabled --quiet alvaos-files.service 2>/dev/null; then
    systemctl restart alvaos-files.service || true
fi

# Boot loader on both system disks, the boot menu and its restore entries. It
# changes nothing on a system it does not recognise and never fails the update.
/opt/alvaos/boot/alvaos-boot setup || true

echo "AlvaOS system package installed successfully!"
echo "To start services: sudo systemctl start alvaos"

exit 0
EOF
chmod +x "${PKG_DIR}/DEBIAN/postinst"

log "Creating pre-remove script..."
cat > "${PKG_DIR}/DEBIAN/prerm" << 'EOF'
#!/bin/bash
set -e

# An update (upgrade) stops and starts them itself; only a removal needs them stopped here.
case "$1" in
    upgrade|deconfigure|failed-upgrade) exit 0 ;;
esac

echo "Stopping AlvaOS services..."
systemctl stop alvaos.service || true
systemctl stop alvaos-backend.service || true
systemctl stop alvaos-ui.service || true
systemctl stop alvaos-files.service || true
systemctl stop alvaos-link.service || true

exit 0
EOF
chmod +x "${PKG_DIR}/DEBIAN/prerm"

log "Building .deb package..."
dpkg-deb --root-owner-group --build "${PKG_DIR}"

DEB_FILE="${BUILD_DIR}/alvaos-system_${DEB_VERSION}_amd64.deb"
log "Package created: ${DEB_FILE}"
log "Package size: $(du -h "${DEB_FILE}" | cut -f1)"

log "Generating SHA256 checksum..."
(cd "${BUILD_DIR}" && sha256sum "alvaos-system_${DEB_VERSION}_amd64.deb" > checksums.txt)

log "╔═══════════════════════════════════════╗"
log "║   Package build complete!             ║"
log "╚═══════════════════════════════════════╝"
log ""
log "To install locally:"
log "  sudo apt install ${DEB_FILE}"
log ""
log "To upload to GitHub Release:"
log "  gh release upload ${VERSION} ${DEB_FILE} ${BUILD_DIR}/checksums.txt"
