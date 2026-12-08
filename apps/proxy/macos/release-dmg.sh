#!/bin/bash
# End-to-end Developer ID Direct Distribution packager for CWS Proxy on macOS:
#   1. Archives Release CWS Proxy without App Sandbox (direct usbmuxd + ADB USB, virtual HID)
#   2. Exports signed CWS Proxy.app using "Developer ID Application" + "CWS Proxy Developer ID"
#   3. Optionally submits to Apple Notary Service + staples ticket when CWS_NOTARY_PROFILE is set
#   4. Builds and signs apps/proxy/dist/CWS-Proxy-<version>-arm64.dmg
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
PROXY="$ROOT/apps/proxy"
DIST="$PROXY/dist"
EXPORT_DIR="$DIST/export"
PROFILE_NAME="${CWS_PROVISIONING_PROFILE_NAME:-CWS Proxy Developer ID}"
TEAM_ID="${CWS_TEAM_ID:-K897VVZW77}"
NOTARY_PROFILE="${CWS_NOTARY_PROFILE:-}"

export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"

ARCHIVE_PATH="${CWS_ARCHIVE_PATH:-$DIST/CWSProxy-Direct.xcarchive}"
rm -rf "$ARCHIVE_PATH" "$EXPORT_DIR"
mkdir -p "$DIST"

CWS_ARCHIVE_PATH="$ARCHIVE_PATH" bash "$PROXY/macos/archive-direct.sh"

cat > "$DIST/ExportOptions-Direct.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>developer-id</string>
  <key>signingStyle</key>
  <string>manual</string>
  <key>teamID</key>
  <string>${TEAM_ID}</string>
  <key>signingCertificate</key>
  <string>Developer ID Application</string>
  <key>provisioningProfiles</key>
  <dict>
    <key>hk.ysk.cws.proxy</key>
    <string>${PROFILE_NAME}</string>
  </dict>
</dict>
</plist>
PLIST

xcodebuild -exportArchive \
  -archivePath "$ARCHIVE_PATH" \
  -exportOptionsPlist "$DIST/ExportOptions-Direct.plist" \
  -exportPath "$EXPORT_DIR"

APP_PATH="$EXPORT_DIR/CWS Proxy.app"

if [[ -n "$NOTARY_PROFILE" ]]; then
  ZIP_PATH="$DIST/CWSProxy-notarize.zip"
  rm -f "$ZIP_PATH"
  ditto -c -k --keepParent "$APP_PATH" "$ZIP_PATH"
  echo "Submitting CWS Proxy.app to Apple Notary Service (profile: $NOTARY_PROFILE) ..."
  xcrun notarytool submit "$ZIP_PATH" --keychain-profile "$NOTARY_PROFILE" --wait
  rm -f "$ZIP_PATH"
  xcrun stapler staple "$APP_PATH"
  bash "$PROXY/macos/make-dmg.sh" "$APP_PATH"
  VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP_PATH/Contents/Info.plist")"
  DMG_OUT="${CWS_DMG_OUT:-$DIST/CWS-Proxy-${VERSION}-arm64.dmg}"
  echo "Notarizing and stapling DMG ..."
  xcrun notarytool submit "$DMG_OUT" --keychain-profile "$NOTARY_PROFILE" --wait
  xcrun stapler staple "$DMG_OUT"
  xcrun stapler validate "$DMG_OUT"
else
  echo ""
  echo "Signed CWS Proxy.app exported to: $APP_PATH"
  echo "To auto-notarize from CLI, store credentials once:"
  echo "  xcrun notarytool store-credentials cws-notary --team-id $TEAM_ID --apple-id <apple-id>"
  echo "and re-run with CWS_NOTARY_PROFILE=cws-notary, OR notarize in Xcode Organizer and run:"
  echo "  yarn workspace @cws/proxy dmg \"/path/to/Notarized/CWS Proxy.app\""
fi
