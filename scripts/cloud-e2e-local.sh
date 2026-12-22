#!/bin/sh
# Local end-to-end check of the cloud machine setup, no Hetzner account
# needed. Boots a throwaway Ubuntu 24.04 VM in OrbStack with the same
# cloud-init MonoCode sends to Hetzner, then runs the real SSH steps against it
# (pinned host key, ready wait, Claude token, optional host bootstrap).
#
#   scripts/cloud-e2e-local.sh            # cloud-init, SSH, token
#   BOOTSTRAP=1 scripts/cloud-e2e-local.sh  # also install MonoCode Host (run npm run host:build first)
#   KEEP=1 ...                             # keep the VM afterwards
set -eu
# A name per run, so two runs never share (or delete) one VM.
NAME=${NAME:-mc-cloud-e2e-$$}
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
# The space in the name mirrors macOS "Application Support".
DIR=$(mktemp -d "${TMPDIR:-/tmp}/mc cloud e2e.XXXXXX")
export MONOCODE_CLOUD_E2E_DIR="$DIR"

CREATED=0
cleanup() {
  if [ "${KEEP:-0}" != 1 ]; then
    # Only the VM this run created, never one that was already there.
    if [ "$CREATED" = 1 ]; then
      orb delete -f "$NAME" >/dev/null 2>&1 || true
    fi
    rm -rf "$DIR"
  fi
}
trap cleanup EXIT

if orb list -q 2>/dev/null | grep -qx "$NAME"; then
  echo "A machine named $NAME already exists; delete it or set NAME." >&2
  exit 1
fi

cd "$ROOT/src-tauri"
cargo test --lib cloud_machines::tests::e2e_write_cloud_init -- --ignored --exact >/dev/null

START=$(date +%s)
if ! orb create -c "$DIR/user-data" ubuntu:noble "$NAME" >/dev/null; then
  echo "orb create failed; check orb list for a half-made $NAME." >&2
  exit 1
fi
CREATED=1
IP=$(orb run -m "$NAME" sh -c "hostname -I | awk '{print \$1}'")
echo "VM $NAME up at $IP after $(( $(date +%s) - START ))s"

export MONOCODE_CLOUD_E2E_IP="$IP"
if [ "${BOOTSTRAP:-0}" = 1 ]; then
  export MONOCODE_CLOUD_E2E_BOOTSTRAP=1
fi
cargo test --lib cloud_machines::tests::e2e_connect_and_configure -- --ignored --exact --nocapture
echo "Total $(( $(date +%s) - START ))s"
