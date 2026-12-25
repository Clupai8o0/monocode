#!/bin/sh
# Release build of the iPhone app, on the one iPhone connected to this Mac.
#   ./run-on-iphone.sh build     build and sign only; touches no phone
#   ./run-on-iphone.sh install   build, install and open it
#   ./run-on-iphone.sh pair      open it with a new pairing for the engine on another machine of yours:
#                                MACHINE_SSH is its ssh name, MACHINE_URL the https address its engine is reached at
#   ./run-on-iphone.sh speed     like install, with timings on, printed here until Ctrl-C
# The iPhone must be unlocked, with Developer Mode on; `pair` also needs that address to work from it.
# Your own addresses go in ../dev.env (not in git), one NAME=value per line.
set +x
set -eu
cd "$(dirname "$0")"
BUNDLE=com.clupai.monocode.next
TEAM=${APPLE_TEAM:-QL7UNKBS7B}
# dev.env first, then what was already set goes back over it: the command line wins.
if [ -f ../dev.env ]; then
    GIVEN=$(export -p)
    set -a
    . ../dev.env
    set +a
    eval "$GIVEN"
fi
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
    if [ -z "${MACHINE_SSH:-}" ] || [ -z "${MACHINE_URL:-}" ]; then
        echo "Set MACHINE_SSH and MACHINE_URL, for example in phone/dev.env." >&2
        exit 1
    fi
    D=$(iphone)
    T=$(ssh "$MACHINE_SSH" '~/.monocode-next-host/bin/monocode-host pair --name iphone --json' \
        | python3 -c 'import json, sys; print(json.load(sys.stdin)["token"])')
    # devicectl repeats its arguments when it fails, and they hold the token.
    if ! xcrun devicectl device process launch --device "$D" \
        --payload-url "monocode://pair?url=$MACHINE_URL&token=$T&name=$MACHINE_SSH" "$BUNDLE" > /dev/null 2>&1; then
        echo "Could not open the pairing link. Is the iPhone unlocked and the app installed?" >&2
        exit 1
    fi
    echo "opened the pairing for $MACHINE_SSH"
    ;;
speed)
    D=$(iphone)
    build 'SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) SPEED_LOG'
    xcrun devicectl device install app --device "$D" "$APP" > /dev/null
    xcrun devicectl device process launch --device "$D" --terminate-existing --console \
        --environment-variables '{"OS_ACTIVITY_DT_MODE":"enable"}' "$BUNDLE" 2>&1 | grep --line-buffered -o "speed .*"
    ;;
*)
    sed -n '2,9p' "$0"
    exit 1
    ;;
esac
