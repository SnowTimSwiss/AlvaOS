#!/bin/bash
# Builds the ready system image the installer unpacks instead of downloading
# and installing every package on the NAS: build-rootfs.sh OUTPUT.squashfs
# Runs as root on the build machine (debootstrap, squashfs-tools).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT=$(readlink -f "${1:?usage: build-rootfs.sh OUTPUT.squashfs}")
MIRROR=http://deb.debian.org/debian
ROOT=$(mktemp -d "${TMPDIR:-/var/tmp}/alvaos-rootfs.XXXXXX")
# Mounts below ROOT live in a private namespace (unshare) and end with it, so
# this only ever removes the image's own files.
trap 'rm -rf --one-file-system "${ROOT:?}"' EXIT
chmod 755 "$ROOT"
# A TMPDIR of the build machine does not exist inside the image.
unset TMPDIR

debootstrap --arch=amd64 trixie "$ROOT" "$MIRROR"

cat > "$ROOT/etc/apt/sources.list" << SOURCES
deb $MIRROR trixie main contrib non-free non-free-firmware
deb $MIRROR trixie-updates main contrib non-free non-free-firmware
deb http://security.debian.org/debian-security trixie-security main contrib non-free non-free-firmware
SOURCES
cp -L /etc/resolv.conf "$ROOT/etc/resolv.conf"
printf '#!/bin/sh\nexit 101\n' > "$ROOT/usr/sbin/policy-rc.d"
chmod 755 "$ROOT/usr/sbin/policy-rc.d"

packages=$(grep -v '^#' "$SCRIPT_DIR/packages.list" | tr '\n' ' ')
# The boot loader parts of both firmware kinds; the installer adds the small
# package that matches the machine from /var/cache/alvaos-boot.
boot="grub-efi-amd64-bin grub-efi-amd64-signed grub-pc-bin grub2-common shim-signed efibootmgr"

unshare --mount --pid --fork bash -euo pipefail -c '
    root=$1; shift
    mount -t proc proc "$root/proc"
    mount --rbind /dev "$root/dev"; mount --make-rslave "$root/dev"
    mount --rbind /sys "$root/sys"; mount --make-rslave "$root/sys"
    in_root() { chroot "$root" env DEBIAN_FRONTEND=noninteractive "$@"; }
    in_root apt-get -o Acquire::Retries=3 update
    in_root apt-get -o Acquire::Retries=3 install -y "$@"
    mkdir -p "$root/var/cache/alvaos-boot"
    in_root sh -c "cd /var/cache/alvaos-boot && apt-get -o APT::Sandbox::User=root download grub-efi-amd64 grub-pc"
    in_root apt-get clean
' build "$ROOT" $packages $boot

# Nothing that must differ from machine to machine stays in the image; the
# installer makes these again (new_machine_identity in install-system.sh).
: > "$ROOT/etc/machine-id"
rm -f "$ROOT"/etc/ssh/ssh_host_* "$ROOT"/var/lib/dbus/machine-id \
    "$ROOT"/var/lib/systemd/random-seed "$ROOT"/var/lib/systemd/credential.secret \
    "$ROOT"/etc/ssl/private/ssl-cert-snakeoil.key "$ROOT"/etc/ssl/certs/ssl-cert-snakeoil.pem \
    "$ROOT"/etc/docker/key.json "$ROOT"/var/lib/NetworkManager/secret_key
[ ! -d "$ROOT/var/lib/samba" ] || find "$ROOT/var/lib/samba" -type f \( -name '*.tdb' -o -name '*.ldb' \) -delete
rm -rf "${ROOT:?}"/var/lib/docker "${ROOT:?}"/var/lib/apt/lists/* "${ROOT:?}"/var/log/journal/*
find "$ROOT/var/log" -type f -delete
rm -f "${ROOT:?}/usr/sbin/policy-rc.d" "${ROOT:?}/etc/resolv.conf"

rm -f "${OUT:?}" "${OUT:?}.sha256"
mksquashfs "$ROOT" "$OUT" -comp zstd -Xcompression-level 19 -b 1M -noappend -wildcards -e 'proc/*' 'sys/*' 'dev/*' 'run/*' 'tmp/*'
(cd "$(dirname "$OUT")" && sha256sum "$(basename "$OUT")" > "$(basename "$OUT").sha256")
