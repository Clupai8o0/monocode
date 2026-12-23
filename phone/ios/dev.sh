#!/bin/sh
set +x
set -eu
cd "$(dirname "$0")"
D=${PHONE_HOST_DIR:-/tmp/phone-host}
PORT=${PHONE_HOST_PORT:-3790}
BUNDLE=com.clupai.monocode.next
if [ ! -s "$D/token" ]; then
    echo "Start the dev host with phone/dev.sh host first." >&2
    exit 1
fi

./build-core.sh
/opt/homebrew/bin/xcodegen generate
DEVICE=$(xcrun simctl list devices booted --json | python3 -c '
import json, sys
devices = [d for group in json.load(sys.stdin)["devices"].values() for d in group]
if len(devices) != 1 or ".iPhone-" not in devices[0].get("deviceTypeIdentifier", ""):
    sys.exit("Expected one booted iPhone simulator.")
print(devices[0]["udid"])
')
xcodebuild -project MonoCode.xcodeproj -scheme MonoCode -configuration Debug \
    -destination "platform=iOS Simulator,id=$DEVICE" -derivedDataPath "$PWD/build" build
xcrun simctl install booted "$PWD/build/Build/Products/Debug-iphonesimulator/MonoCode.app"
xcrun simctl launch booted "$BUNDLE"
T=$(cat "$D/token")
if ! xcrun simctl openurl booted "monocode://pair?url=http://127.0.0.1:$PORT&token=$T&name=dev" >/dev/null 2>&1; then
    echo "Could not open the pairing link." >&2
    exit 1
fi
echo "Opened the pairing link for 127.0.0.1:$PORT."
