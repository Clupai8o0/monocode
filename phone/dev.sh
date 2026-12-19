#!/bin/sh
# Run the phone app against a throwaway local host with the fake agent, over USB.
#   ./dev.sh host     start the host on 127.0.0.1:3790 (data in /tmp/phone-host), pair a device, open a project
#   ./dev.sh install  build the debug app, install it, adb reverse the port, pair through the deep link
#   ./dev.sh stop     stop the host started by `host`
#   ./dev.sh vivobook install the app on the USB phone and pair it with the Vivobook's Next engine (Tailscale)
set -eu
cd "$(dirname "$0")"
ROOT=$(cd .. && pwd)
D=${PHONE_HOST_DIR:-/tmp/phone-host}
PORT=${PHONE_HOST_PORT:-3790}
export JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@17}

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
vivobook)
    # The engine listens on 127.0.0.1:3775; Tailscale Serve fronts it, tailnet only.
    URL=${VIVOBOOK_URL:-https://clupai-vivobook.tail4b2925.ts.net:8775}
    ./gradlew -q :app:assembleDebug
    adb install -r app/build/outputs/apk/debug/app-debug.apk
    adb shell cmd package compile -m speed -f com.clupai.monocode > /dev/null
    T=$(ssh vivobook '~/.monocode-next-host/bin/monocode-host pair --name phone --json' \
        | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).token))')
    adb shell am start -a android.intent.action.VIEW \
        -d "'monocode://pair?url=$URL&token=$T&name=vivobook'" com.clupai.monocode > /dev/null
    echo "installed and paired with $URL"
    ;;
stop)
    [ -f "$D/pid" ] && kill "$(cat "$D/pid")" 2>/dev/null && rm -f "$D/pid" && echo stopped || echo "not running"
    ;;
*)
    sed -n '2,7p' "$0"
    exit 1
    ;;
esac
