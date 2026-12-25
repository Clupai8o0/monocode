#!/bin/sh
# Real-app check of the machine keeper, with no real machine needed. Makes a
# throwaway Ubuntu 24.04 machine in OrbStack, then drives the smoke app twice:
#   a  adds the machine in Settings; the app installs its engine over SSH
#   b  opens with a newer engine build; the app updates the machine by itself
#
#   scripts/machine-keeper-smoke.sh
#   KEEP=1 ...   # keep the machine afterwards
#
# The machine is reached as mc-keeper@orb, through the SSH config OrbStack
# adds, so no key or known-hosts entry of yours is touched. Its user can read
# this Mac's home folder, as in every OrbStack machine: no chat is run on it.
# With the lid closed, set `orb config set power.pause_in_sleep false` and
# restart OrbStack first, or the machine stops answering.
set -eu
NAME=mc-keeper
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
HOST="$ROOT/build/host/monocode-host.mjs"
DIR=$(mktemp -d "${TMPDIR:-/tmp}/mc-keeper-smoke.XXXXXX")

CREATED=0
cleanup() {
  # Put the engine back the way the build made it.
  if [ -f "$DIR/monocode-host.mjs" ]; then
    cp "$DIR/monocode-host.mjs" "$HOST"
  fi
  if [ "${KEEP:-0}" != 1 ]; then
    # Only the machine this run created, never one that was already there.
    if [ "$CREATED" = 1 ] && orb list -q 2>/dev/null | grep -qx "$NAME"; then
      orb delete -f "$NAME" >/dev/null 2>&1 ||
        echo "Could not delete the test machine $NAME. Remove it with: orb delete -f $NAME" >&2
    fi
  fi
  rm -rf "$DIR"
}
trap cleanup EXIT

if orb list -q 2>/dev/null | grep -qx "$NAME"; then
  echo "A machine named $NAME already exists; delete it first (orb delete -f $NAME)." >&2
  exit 1
fi

START=$(date +%s)
# No machine had this name a moment ago, so from here one that has it is this run's.
CREATED=1
if ! orb create ubuntu:noble "$NAME" >/dev/null; then
  echo "orb create failed." >&2
  exit 1
fi
tries=0
until ssh -T -o BatchMode=yes -o ConnectTimeout=10 "$NAME@orb" true </dev/null 2>/dev/null; do
  tries=$((tries + 1))
  if [ "$tries" -ge 20 ]; then
    echo "$NAME did not answer over SSH." >&2
    exit 1
  fi
  sleep 2
done
echo "Machine $NAME up after $(( $(date +%s) - START ))s"

cd "$ROOT"
node scripts/smoke.mjs tests/smoke/machine-keeper-a.json "$@"

# A second build of the engine, so the app that opens next carries a newer one.
cp "$HOST" "$DIR/monocode-host.mjs"
printf '\n// A newer build, for the machine-keeper smoke.\n' >> "$HOST"
node scripts/smoke.mjs tests/smoke/machine-keeper-b.json --no-build --keep-data
echo "Total $(( $(date +%s) - START ))s"
