#!/bin/bash
# Build a Release xcarchive of CWS Proxy for Direct Distribution (.dmg / Developer ID)
# without App Sandbox so Wired USB (usbmuxd on iOS, ADB on Android) works directly
# without running `yarn usb-forward`.
set -euo pipefail

cd "$(dirname "$0")/.."
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"

DATE_DIR="$(date +%Y-%m-%d)"
STAMP="$(date +%H-%M-%S)"
DEFAULT_ARCHIVE="$HOME/Library/Developer/Xcode/Archives/$DATE_DIR/CWS Proxy Direct $STAMP.xcarchive"
ARCHIVE_PATH="${CWS_ARCHIVE_PATH:-$DEFAULT_ARCHIVE}"
mkdir -p "$(dirname "$ARCHIVE_PATH")"

xcodebuild archive \
  -project macos/CWSProxy/CWSProxy.xcodeproj \
  -scheme "CWS Proxy" \
  -configuration Release \
  -destination "generic/platform=macOS" \
  -derivedDataPath macos/CWSProxy/DerivedData \
  -archivePath "$ARCHIVE_PATH" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=YES \
  ENABLE_DEBUG_DYLIB=NO \
  ENABLE_PREVIEWS=NO \
  ENABLE_APP_SANDBOX=NO \
  CODE_SIGN_ENTITLEMENTS=CWSProxy/CWSProxy-Direct.entitlements \
  CODE_SIGN_INJECT_BASE_ENTITLEMENTS=NO

echo "Direct Distribution archive ready:"
echo "  $ARCHIVE_PATH"

if [[ "${1:-}" == "--open" ]]; then
  open -a Xcode "$ARCHIVE_PATH"
fi
