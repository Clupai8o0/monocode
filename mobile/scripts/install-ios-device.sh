#!/bin/sh
# Builds the Release app and installs it on a cabled iPhone.
# Usage: TEAM=<Apple team id> [DEVICE=<udid>] [NO_APP_GROUP=1] sh scripts/install-ios-device.sh
# NO_APP_GROUP=1 drops the widget's app group, for when the group isn't
# registered on the team yet (Live Activities stay off in that build).
set -eu

cd "$(dirname "$0")/.."
: "${TEAM:?set TEAM to your Apple team id}"
if [ -z "${DEVICE:-}" ]; then
  DEVICE=$(xcrun devicectl list devices 2>/dev/null |
    awk '/physical/ && (/available/ || /connected/) && !/unavailable/ { for (i = 1; i <= NF; i++) if ($i ~ /^[0-9A-F]{8}-[0-9A-F]{16}$/) { print $i; exit } }')
fi
: "${DEVICE:?no paired iPhone found; plug it in and unlock it}"

[ -d node_modules ] || npm ci --no-audit --no-fund
node scripts/build-native-link.mjs ios --device-only
CI=1 npx expo prebuild --platform ios
if [ "${NO_APP_GROUP:-}" = 1 ]; then
  for f in ios/MonoCode/MonoCode.entitlements ios/ExpoWidgetsTarget/ExpoWidgetsTarget.entitlements; do
    plutil -remove com\\.apple\\.security\\.application-groups "$f" 2>/dev/null || true
  done
fi

xcodebuild -workspace ios/MonoCode.xcworkspace -scheme MonoCode -configuration Release \
  -destination "id=$DEVICE" -derivedDataPath ios/build/dd -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_STYLE=Automatic build

xcrun devicectl device install app --device "$DEVICE" ios/build/dd/Build/Products/Release-iphoneos/MonoCode.app
xcrun devicectl device process launch --device "$DEVICE" com.clupai.monocode
