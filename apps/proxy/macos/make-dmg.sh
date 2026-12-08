#!/bin/bash
# Package an exported (and notarized) CWS Proxy.app into a distributable macOS .dmg
# Usage:
#   yarn workspace @cws/proxy dmg "/path/to/CWS Proxy.app"
#   (or pass the folder exported by Xcode Organizer -> Direct Distribution)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
PROXY="$ROOT/apps/proxy"
DIST="$PROXY/dist"

INPUT_PATH="${1:-$DIST/export/CWS Proxy.app}"
if [[ -d "$INPUT_PATH/CWS Proxy.app" ]]; then
  APP_PATH="$INPUT_PATH/CWS Proxy.app"
else
  APP_PATH="$INPUT_PATH"
fi

if [[ ! -d "$APP_PATH" ]]; then
  echo "error: CWS Proxy.app not found at: $APP_PATH" >&2
  echo "Usage: yarn workspace @cws/proxy dmg \"/path/to/CWS Proxy.app\"" >&2
  exit 1
fi

echo "Verifying code signature on $APP_PATH ..."
codesign --verify --deep --strict "$APP_PATH"

ENT_XML="$(codesign -d --entitlements :- "$APP_PATH" 2>/dev/null || true)"
if ! grep -q "com.apple.developer.hid.virtual.device" <<<"$ENT_XML"; then
  echo "error: $APP_PATH is missing com.apple.developer.hid.virtual.device entitlement" >&2
  exit 1
fi
if grep -q "<key>com.apple.security.app-sandbox</key>" <<<"$ENT_XML"; then
  echo "warning: $APP_PATH still has com.apple.security.app-sandbox enabled." >&2
  echo "         Build with 'yarn workspace @cws/proxy archive:direct' for zero-CLI direct USB." >&2
fi

if xcrun stapler validate "$APP_PATH" >/dev/null 2>&1; then
  echo "Notarization staple verified on CWS Proxy.app."
else
  if [[ "${CWS_ALLOW_UNNOTARIZED_DMG:-0}" != "1" ]]; then
    echo "error: $APP_PATH does not have a stapled Apple Notarization ticket yet." >&2
    echo "       In Xcode Organizer: Distribute App -> Direct Distribution -> Distribute -> Export Notarized App." >&2
    echo "       (Set CWS_ALLOW_UNNOTARIZED_DMG=1 only for local testing.)" >&2
    exit 1
  fi
  echo "warning: packaging unnotarized app because CWS_ALLOW_UNNOTARIZED_DMG=1" >&2
fi

VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP_PATH/Contents/Info.plist")"
STAGE="$DIST/dmg-stage"
DMG_OUT="${CWS_DMG_OUT:-$DIST/CWS-Proxy-${VERSION}-arm64.dmg}"

rm -rf "$STAGE" "$DMG_OUT"
mkdir -p "$STAGE" "$DIST"
ditto "$APP_PATH" "$STAGE/CWS Proxy.app"
ln -s /Applications "$STAGE/Applications"

echo "Creating $DMG_OUT ..."
hdiutil create \
  -volname "CWS Proxy" \
  -srcfolder "$STAGE" \
  -ov \
  -format UDZO \
  "$DMG_OUT" >/dev/null

rm -rf "$STAGE"

DEVID_CERT="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Developer ID Application:[^"]*\)".*/\1/p' | head -n 1 || true)"
if [[ -n "$DEVID_CERT" ]]; then
  echo "Signing DMG with $DEVID_CERT ..."
  codesign --force --sign "$DEVID_CERT" --timestamp "$DMG_OUT"
fi

SHA256="$(shasum -a 256 "$DMG_OUT" | awk '{print $1}')"
echo ""
echo "DMG ready:"
echo "  File:   $DMG_OUT"
echo "  SHA256: $SHA256"
