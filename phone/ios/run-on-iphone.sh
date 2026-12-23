#!/bin/sh
# Release build of the iPhone app, on the one iPhone connected to this Mac.
#   ./run-on-iphone.sh build     build and sign only; touches no phone
#   ./run-on-iphone.sh install   build, install and open it
#   ./run-on-iphone.sh pair      open it with a new pairing for the Vivobook's hub
#   ./run-on-iphone.sh speed     like install, with timings on, printed here until Ctrl-C
# The iPhone must be unlocked, with Developer Mode on; `pair` also needs Tailscale signed in on it.
set +x
set -eu
cd "$(dirname "$0")"
BUNDLE=com.clupai.monocode.next
TEAM=${APPLE_TEAM:-QL7UNKBS7B}
URL=${VIVOBOOK_URL:-https://clupai-vivobook.tail4b2925.ts.net:8775}
APP="$PWD/build/device/Build/Products/Release-iphoneos/MonoCode.app"

iphone()
{
    list=$(mktemp)
    xcrun devicectl list devices --quiet --json-output "$list" > /dev/null
    python3 - "$list" <<'EOF'
import json, sys
found = [d for d in json.load(open(sys.argv[1]))["result"]["devices"]
         if d["hardwareProperties"].get("reality") == "physical"
         and d["hardwareProperties"].get("deviceType") == "iPhone"
         and d["connectionProperties"].get("pairingState") == "paired"]
if len(found) != 1:
    sys.exit(f"Expected one iPhone paired with this Mac, found {len(found)}.")
print(found[0]["identifier"])
EOF
    rm -f "$list"
}

build()
{
    ./build-core.sh release
    /opt/homebrew/bin/xcodegen generate --quiet
    xcodebuild -quiet -project MonoCode.xcodeproj -scheme MonoCode -configuration Release \
        -destination "generic/platform=iOS" -derivedDataPath "$PWD/build/device" \
        DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_STYLE=Automatic "$@" build
    echo "built $APP"
}

case "${1:-}" in
build)
    build
    ;;
install)
    D=$(iphone)
    build
    xcrun devicectl device install app --device "$D" "$APP" > /dev/null
    xcrun devicectl device process launch --device "$D" --terminate-existing "$BUNDLE" > /dev/null
    echo "installed and opened"
    ;;
pair)
    D=$(iphone)
    T=$(ssh vivobook '~/.monocode-next-host/bin/monocode-host pair --name iphone --json' \
        | python3 -c 'import json, sys; print(json.load(sys.stdin)["token"])')
    # devicectl repeats its arguments when it fails, and they hold the token.
    if ! xcrun devicectl device process launch --device "$D" \
        --payload-url "monocode://pair?url=$URL&token=$T&name=vivobook" "$BUNDLE" > /dev/null 2>&1; then
        echo "Could not open the pairing link. Is the iPhone unlocked and the app installed?" >&2
        exit 1
    fi
    echo "opened the pairing for $URL"
    ;;
speed)
    D=$(iphone)
    build 'SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) SPEED_LOG'
    xcrun devicectl device install app --device "$D" "$APP" > /dev/null
    xcrun devicectl device process launch --device "$D" --terminate-existing --console \
        --environment-variables '{"OS_ACTIVITY_DT_MODE":"enable"}' "$BUNDLE" 2>&1 | grep --line-buffered -o "speed .*"
    ;;
*)
    sed -n '2,7p' "$0"
    exit 1
    ;;
esac
