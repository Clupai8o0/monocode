#!/bin/sh
# Local end-to-end check of setting up a Linux machine someone already has (a
# laptop, a Pi), with no real machine needed. Makes a throwaway Ubuntu 24.04
# machine in OrbStack with sshd and one user, then runs what the app sends over
# SSH: the install, an update that waits for a running chat, the same update
# once the chat is over, starting a stopped engine, and a restart of the machine.
#
#   npm run host:build && scripts/machine-setup-e2e-local.sh
#   KEEP=1 ...   # keep the machine afterwards
set -eu
# A name per run, so two runs never share (or delete) one machine.
NAME=${NAME:-mc-setup-e2e-$$}
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
# The space in the name mirrors macOS "Application Support".
DIR=$(mktemp -d "${TMPDIR:-/tmp}/mc setup e2e.XXXXXX")
LOGIN=mono

CREATED=0
cleanup() {
  if [ "${KEEP:-0}" != 1 ]; then
    # Only the machine this run created, never one that was already there.
    if [ "$CREATED" = 1 ] && orb list -q 2>/dev/null | grep -qx "$NAME"; then
      orb delete -f "$NAME" >/dev/null 2>&1 ||
        echo "Could not delete the test machine $NAME. Remove it with: orb delete -f $NAME" >&2
    fi
    rm -rf "$DIR"
  fi
}
trap cleanup EXIT

if [ ! -f "$ROOT/build/host/monocode-host.mjs" ]; then
  echo "Run npm run host:build first." >&2
  exit 1
fi
if orb list -q 2>/dev/null | grep -qx "$NAME"; then
  echo "A machine named $NAME already exists; delete it or set NAME." >&2
  exit 1
fi

ssh-keygen -q -t ed25519 -N '' -C monocode-setup-e2e -f "$DIR/id_ed25519"
# A second build of the engine, so the update has something newer to install.
mkdir -p "$DIR/newer/host"
cp "$ROOT/build/host/provider-guard.mjs" "$DIR/newer/host/"
{ cat "$ROOT/build/host/monocode-host.mjs"; printf '\n// A newer build, for the end-to-end check.\n'; } \
  > "$DIR/newer/host/monocode-host.mjs"
# The fake agent stands in for Claude, run by the engine's own Node: the machine has no other.
mkdir "$DIR/agent"
cp "$ROOT"/tests/fake-agent/*.mjs "$DIR/agent/"
cat > "$DIR/agent/claude" <<'SH'
#!/bin/sh
exec "$(cat "$HOME/.monocode-next-host/runtime-path")/bin/node" "$HOME/fake-agent/fake-claude.mjs" "$@"
SH

START=$(date +%s)
# No machine had this name a moment ago, so from here one that has it is this run's: also one
# left half-made by a create that failed.
CREATED=1
if ! orb create ubuntu:noble "$NAME" >/dev/null; then
  echo "orb create failed." >&2
  exit 1
fi
# What a Pi or a home server already has: sshd, one user who may use sudo, curl and git.
orb run -m "$NAME" -u root sh -s "$LOGIN" <<'SH' >/dev/null
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq openssh-server curl ca-certificates git >/dev/null
useradd -m -s /bin/bash "$1"
printf '%s ALL=(ALL) NOPASSWD: ALL\n' "$1" > "/etc/sudoers.d/90-$1"
chmod 440 "/etc/sudoers.d/90-$1"
systemctl enable --now ssh >/dev/null 2>&1
SH
# Files go in through stdin: the machine is not given the Mac's folders to read.
tar -C "$DIR" -cf - id_ed25519.pub agent | orb run -m "$NAME" -u root sh -c "
set -eu
home=/home/$LOGIN
tmp=\$(mktemp -d)
tar -C \"\$tmp\" -xf -
install -d -m 700 \"\$home/.ssh\" \"\$home/proj\"
install -d \"\$home/.local/bin\" \"\$home/fake-agent\"
install -m 600 \"\$tmp/id_ed25519.pub\" \"\$home/.ssh/authorized_keys\"
install -m 644 \"\$tmp\"/agent/*.mjs \"\$home/fake-agent/\"
install -m 755 \"\$tmp/agent/claude\" \"\$home/.local/bin/claude\"
git -C \"\$home/proj\" init -q
chown -R $LOGIN:$LOGIN \"\$home\"
rm -rf \"\$tmp\"
"

address() {
  IP=$(orb run -m "$NAME" sh -c "hostname -I | awk '{print \$1}'")
  tries=0
  until ssh-keyscan -T 5 -t ed25519 "$IP" > "$DIR/known_hosts" 2>/dev/null && [ -s "$DIR/known_hosts" ]; do
    tries=$((tries + 1))
    if [ "$tries" -ge 20 ]; then
      echo "sshd on $NAME did not answer." >&2
      exit 1
    fi
    sleep 2
  done
  export MONOCODE_SETUP_E2E_TARGET="$LOGIN@$IP"
}
address
echo "Machine $NAME up at $IP after $(( $(date +%s) - START ))s"

export MONOCODE_SETUP_E2E_KEY="$DIR/id_ed25519"
export MONOCODE_SETUP_E2E_KNOWN_HOSTS="$DIR/known_hosts"
export MONOCODE_SETUP_E2E_NEWER="$DIR/newer"
export MONOCODE_SETUP_E2E_PAIRING="$DIR/pairing"
export MONOCODE_SETUP_E2E_PROJECT="/home/$LOGIN/proj"
cd "$ROOT/src-tauri"
cargo test --lib remote_ssh::tests::e2e_machine_is_set_up_updated_only_when_idle_and_started_again -- --ignored --exact --nocapture

# After a restart nobody logs in: the engine has to come back by itself.
orb restart "$NAME" >/dev/null
PORT=$(cut -d' ' -f1 "$DIR/pairing")
tries=0
until orb run -m "$NAME" -u root sh -c "ss -ltn | grep -q ':$PORT '" 2>/dev/null; do
  tries=$((tries + 1))
  if [ "$tries" -ge 45 ]; then
    echo "The engine did not come back after the restart." >&2
    exit 1
  fi
  sleep 2
done
echo "Engine listening again after the restart, with nobody logged in"
address
cargo test --lib remote_ssh::tests::e2e_machine_answers_again_after_a_restart -- --ignored --exact --nocapture
echo "Total $(( $(date +%s) - START ))s"
