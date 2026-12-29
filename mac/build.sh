#!/bin/bash
# Builds Snapfold Sync.app for every Mac (Apple and Intel), and Snapfold.dmg to download.
#
#   bash mac/build.sh            → mac/build/Snapfold Sync.app and Snapfold.dmg
#   bash mac/build.sh --test     → run mac/Tests first
#
# Needs only Apple's command line tools. The app is not signed by a paid Apple
# developer account, so macOS asks people to allow it once (see mac/README.md).
set -euo pipefail
cd "$(dirname "$0")"
VERSION="$(cat VERSION)"
OUT="$PWD/build"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FLAGS=(-swift-version 5 -O -module-cache-path "$WORK/cache")

# Some installs of the command line tools carry the same module map twice, and
# then nothing compiles. Hide the spare one from the compiler; touch nothing.
TOOLS="$(xcode-select -p)/usr/include/swift"
if [ -f "$TOOLS/module.modulemap" ] && [ -f "$TOOLS/bridging.modulemap" ]; then
  : >"$WORK/empty.modulemap"
  printf '{"version":0,"case-sensitive":"false","roots":[{"type":"directory","name":"%s","contents":[{"type":"file","name":"module.modulemap","external-contents":"%s"}]}]}' \
    "$TOOLS" "$WORK/empty.modulemap" >"$WORK/overlay.yaml"
  FLAGS+=(-vfsoverlay "$WORK/overlay.yaml" -Xcc -ivfsoverlay -Xcc "$WORK/overlay.yaml")
fi
SDK="${SNAPFOLD_SDK:-$(ls -d "$(xcode-select -p)"/SDKs/MacOSX15*.sdk 2>/dev/null | tail -1 || true)}"
[ -n "$SDK" ] || SDK="$(xcrun --show-sdk-path)"

if [ "${1:-}" = "--test" ]; then
  swiftc "${FLAGS[@]}" -sdk "$SDK" -target "$(uname -m)-apple-macos13.0" Sources/Core.swift Tests/main.swift -o "$WORK/test"
  # A pretend Snapfold on this Mac only; no real site is touched.
  node Tests/server.mjs "$WORK/test"
fi

for arch in arm64 x86_64; do
  nice swiftc "${FLAGS[@]}" -sdk "$SDK" -target "$arch-apple-macos13.0" Sources/*.swift -o "$WORK/$arch"
done

rm -rf "$OUT"
APP="$OUT/Snapfold Sync.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
lipo -create "$WORK/arm64" "$WORK/x86_64" -output "$APP/Contents/MacOS/Snapfold"
cp Snapfold.icns coinpoker-log.js "$APP/Contents/Resources/"
cat >"$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Snapfold Sync</string>
  <key>CFBundleIdentifier</key><string>app.snapf0ld.mac</string>
  <key>CFBundleExecutable</key><string>Snapfold</string>
  <key>CFBundleIconFile</key><string>Snapfold</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$APP"
codesign --verify --strict "$APP"

mkdir "$WORK/dmg"
cp -R "$APP" "$WORK/dmg/"
ln -s /Applications "$WORK/dmg/Applications"
hdiutil create -quiet -volname Snapfold -srcfolder "$WORK/dmg" -format UDZO "$OUT/Snapfold.dmg"
echo "Built $APP and $OUT/Snapfold.dmg ($VERSION)"
