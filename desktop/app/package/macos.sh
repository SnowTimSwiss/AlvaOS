#!/usr/bin/env bash
# The macOS package: AlvaOS.app for Apple silicon and Intel in one .dmg, into desktop/out/.
#   rustup target add aarch64-apple-darwin x86_64-apple-darwin; ./macos.sh VERSION
set -euo pipefail
version=${1:?usage: macos.sh VERSION}
cd "$(dirname "$0")/../.."
target=${CARGO_TARGET_DIR:-$PWD/target}
export CARGO_TARGET_DIR=$target MACOSX_DEPLOYMENT_TARGET=11.0
for arch in aarch64-apple-darwin x86_64-apple-darwin; do
    cargo build --release --locked -p alvaos-desktop --target "$arch"
done
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
app=$dir/AlvaOS.app/Contents
mkdir -p "$app/MacOS" "$app/Resources" out
lipo -create -output "$app/MacOS/alvaos" "$target/aarch64-apple-darwin/release/alvaos" "$target/x86_64-apple-darwin/release/alvaos"
cp app/icons/icon.icns "$app/Resources/icon.icns"
cp app/package/LICENCES.txt "$app/Resources/LICENCES.txt"
cat > "$app/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
    <key>CFBundleName</key><string>AlvaOS</string>
    <key>CFBundleDisplayName</key><string>AlvaOS</string>
    <key>CFBundleIdentifier</key><string>uk.timserver.alvaos.desktop</string>
    <key>CFBundleExecutable</key><string>alvaos</string>
    <key>CFBundleIconFile</key><string>icon.icns</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>$version</string>
    <key>CFBundleVersion</key><string>$version</string>
    <key>LSMinimumSystemVersion</key><string>11.0</string>
    <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --deep --sign - "$dir/AlvaOS.app"     # ad hoc: Apple silicon runs nothing unsigned
cp app/package/LICENCES.txt "$dir/Licences.txt"
ln -s /Applications "$dir/Applications"
hdiutil create -volname AlvaOS -srcfolder "$dir" -ov -format UDZO "out/AlvaOS_${version}_universal.dmg"
