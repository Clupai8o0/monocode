#!/bin/sh
# Run the phone app against a throwaway local host with the fake agent, over USB.
#   ./dev.sh host     start the host on 127.0.0.1:3790 (data in /tmp/phone-host), pair a device, open a project
#   ./dev.sh install  build the debug app, install it, adb reverse the port, pair through the deep link
#   ./dev.sh stop     stop the host started by `host`
#   ./dev.sh machine  install the app on the USB phone and pair it with the engine on another machine of yours:
#                     MACHINE_SSH is its ssh name, MACHINE_URL the https address its engine is reached at
# With more than one device on adb, name one: ANDROID_SERIAL=<serial> ./dev.sh install
# Your own addresses go in dev.env beside this file (not in git), one NAME=value per line.
set -eu
cd "$(dirname "$0")"
ROOT=$(cd .. && pwd)
# dev.env first, then what was already set goes back over it: the command line wins.
if [ -f dev.env ]; then
    GIVEN=$(export -p)
    set -a
    . ./dev.env
    set +a
    eval "$GIVEN"
fi
D=${PHONE_HOST_DIR:-/tmp/phone-host}
PORT=${PHONE_HOST_PORT:-3790}
export JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@17}

# adb refuses to choose between devices, and its own message doesn't say how to.
one_device()
{
    [ -n "${ANDROID_SERIAL:-}" ] && return 0
    N=$(adb devices | awk 'NR > 1 && $2 == "device"' | wc -l | tr -d ' ')
    if [ "$N" != 1 ]; then
        echo "$N devices on adb. Name one: ANDROID_SERIAL=<serial> ./dev.sh $1" >&2
        adb devices >&2
        exit 1
    fi
}

case "${1:-}" in
host)
    [ -f "$ROOT/build/host/monocode-host.mjs" ] || (cd "$ROOT" && npm run host:build)
    mkdir -p "$D/data" "$D/proj"
    if [ ! -d "$D/proj/.git" ]; then
        git -C "$D/proj" init -q
        echo "Phone test project" > "$D/proj/README.md"
        git -C "$D/proj" add . && git -C "$D/proj" -c user.email=dev@local -c user.name=dev commit -qm init
    fi
    if [ ! -f "$D/token" ]; then
        node "$ROOT/build/host/monocode-host.mjs" pair --name phone-dev --data-dir "$D/data" 2>/dev/null \
            | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s.slice(s.indexOf("{")));require("fs").writeFileSync(process.argv[1],j.token)})' "$D/token"
    fi
    if [ -f "$D/pid" ] && kill -0 "$(cat "$D/pid")" 2>/dev/null; then
        echo "host already running (pid $(cat "$D/pid"))"
    else
        PATH="$ROOT/tests/fake-agent/bin:$PATH" nohup node "$ROOT/build/host/monocode-host.mjs" serve \
            --data-dir "$D/data" --port "$PORT" > "$D/host.log" 2>&1 &
        echo $! > "$D/pid"
        sleep 2
    fi
    T=$(cat "$D/token")
    E=$(curl -s -X POST "127.0.0.1:$PORT/rpc" -H "Authorization: Bearer $T" -H 'Content-Type: application/json' \
        -d '{"version":1,"method":"environment.describe","params":{}}' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).result.environmentId))')
    curl -s -X POST "127.0.0.1:$PORT/rpc" -H "Authorization: Bearer $T" -H 'Content-Type: application/json' \
        -d "{\"version\":1,\"environmentId\":\"$E\",\"method\":\"projects.open\",\"params\":{\"cwd\":\"$D/proj\"}}" > /dev/null
    echo "host on 127.0.0.1:$PORT, token in $D/token"
    ;;
install)
    one_device install
    ./gradlew -q :app:assembleDebug
    adb install -r app/build/outputs/apk/debug/app-debug.apk
    # Run compiled, not from the APK, or cold starts read slow.
    adb shell cmd package compile -m speed -f com.clupai.monocode > /dev/null
    adb reverse "tcp:$PORT" "tcp:$PORT"
    T=$(cat "$D/token")
    adb shell am start -a android.intent.action.VIEW \
        -d "'monocode://pair?url=http://127.0.0.1:$PORT&token=$T&name=dev'" com.clupai.monocode > /dev/null
    echo "installed and paired with 127.0.0.1:$PORT"
    ;;
machine)
    one_device machine
    # The engine listens on 127.0.0.1:3775 there; MACHINE_URL is whatever fronts it for the phone.
    URL=${MACHINE_URL:?"set MACHINE_URL to the https address of the engine on that machine"}
    SSH=${MACHINE_SSH:?"set MACHINE_SSH to the ssh name of that machine"}
    ./gradlew -q :app:assembleDebug
    adb install -r app/build/outputs/apk/debug/app-debug.apk
    adb shell cmd package compile -m speed -f com.clupai.monocode > /dev/null
    T=$(ssh "$SSH" '~/.monocode-next-host/bin/monocode-host pair --name phone --json' \
        | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).token))')
    adb shell am start -a android.intent.action.VIEW \
        -d "'monocode://pair?url=$URL&token=$T&name=$SSH'" com.clupai.monocode > /dev/null
    echo "installed and paired with $SSH"
    ;;
stop)
    [ -f "$D/pid" ] && kill "$(cat "$D/pid")" 2>/dev/null && rm -f "$D/pid" && echo stopped || echo "not running"
    ;;
*)
    sed -n '2,9p' "$0"
    exit 1
    ;;
esac
