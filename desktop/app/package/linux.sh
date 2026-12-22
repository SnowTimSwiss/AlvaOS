#!/usr/bin/env bash
# The Linux packages: .deb, .rpm and .AppImage with the names the releases have always had,
# into desktop/out/. Run from anywhere; the version is the first argument.
#   cargo install cargo-deb@3.8.0 cargo-generate-rpm@0.21.1 --locked
set -euo pipefail
version=${1:?usage: linux.sh VERSION}
cd "$(dirname "$0")/../.."
out=$PWD/out
target=${CARGO_TARGET_DIR:-$PWD/target}
mkdir -p "$out"
export CARGO_TARGET_DIR=$target
cargo build --release --locked -p alvaos-desktop

cargo deb --no-build --no-strip -p alvaos-desktop --deb-version "$version" -o "$out/AlvaOS_${version}_amd64.deb"
cargo generate-rpm -p app --set-metadata "version=\"$version\"" -o "$out/AlvaOS-${version}-1.x86_64.rpm"

# The AppImage: the program, its desktop file and icon. The libraries of the window and the desktop
# come from the computer (graphics drivers must).
tool=$target/appimagetool
if [ ! -x "$tool" ]; then
    curl -sSfL -o "$tool" https://github.com/AppImage/appimagetool/releases/download/1.9.0/appimagetool-x86_64.AppImage
    echo "46fdd785094c7f6e545b61afcfb0f3d98d8eab243f644b4b17698c01d06083d1  $tool" | sha256sum -c -
    chmod +x "$tool"
fi
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
install -Dm755 "$target/release/alvaos" "$dir/usr/bin/alvaos"
install -Dm644 app/package/AlvaOS.desktop "$dir/AlvaOS.desktop"
install -Dm644 app/package/LICENCES.txt "$dir/usr/share/doc/alva-os/LICENCES.txt"
install -Dm644 app/icons/128x128.png "$dir/alvaos.png"
printf '#!/bin/sh\nexec "$(dirname "$(readlink -f "$0")")/usr/bin/alvaos" "$@"\n' > "$dir/AppRun"
chmod +x "$dir/AppRun"
ARCH=x86_64 "$tool" --appimage-extract-and-run --no-appstream "$dir" "$out/AlvaOS_${version}_amd64.AppImage"
ls -l "$out"
