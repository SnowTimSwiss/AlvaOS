#!/bin/sh
# Every package an installation takes (installer/packages.list, and the boot
# loader packages) must exist in the Debian release it installs (run inside that
# release, after apt-get update). One wrong name stops the whole installation.
set -eu
cd "$(dirname "$0")/../.."
packages=$(grep -v '^#' installer/packages.list | tr ' ' '\n' | grep -v '^$')
packages="$packages
$(printf '%s\n' grub-efi-amd64 grub-pc grub-efi-amd64-bin grub-efi-amd64-signed grub-pc-bin shim-signed efibootmgr squashfs-tools)"
# And the ones installed later on request (scripts/ci/optional-packages.txt).
packages="$packages
$(grep -v -E '^(#|$)' scripts/ci/optional-packages.txt || true)"
# And the .deb's own Depends line, where a wrong name breaks installing the package.
depends=$(sed -n 's/^Depends: //p' scripts/package/build-deb.sh | tr ',' '\n' | tr -d ' ' | grep -E '^[a-z0-9][a-z0-9.+-]+$' || true)
packages="$packages
$depends"
packages=$(echo "$packages" | grep -v '^$' | sort -u)
missing=""
for p in $packages; do
    apt-cache show "$p" >/dev/null 2>&1 || missing="$missing $p"
done
if [ -n "$missing" ]; then
    echo "Not in this Debian release:$missing"
    exit 1
fi
echo "All $(echo "$packages" | wc -l) installer packages exist:" $packages
