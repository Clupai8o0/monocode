set -eu
umask 077
BASE="$HOME/@@HOST_DIR_NAME@@"
ROOT="$BASE/runtime"
ENTRY="$BASE/bin/monocode-host"
VERSION=@@VERSION@@
PAYLOAD_SHA256=@@PAYLOAD_SHA256@@
FORCE_UPGRADE=${MONOCODE_HOST_FORCE_UPGRADE:-0}
# Set by updates nobody asked for: they wait instead of cutting off running turns.
ONLY_IF_IDLE=${MONOCODE_HOST_ONLY_IF_IDLE:-0}
HOST_PORT=${MONOCODE_HOST_PORT:-@@DEFAULT_PORT@@}
HEALTH_TIMEOUT=${MONOCODE_HOST_HEALTH_TIMEOUT:-30}
# How long a person's setup waits for another one on this machine to finish.
LOCK_WAIT=${MONOCODE_HOST_LOCK_WAIT:-90}
if [ "$ONLY_IF_IDLE" = 1 ]; then LOCK_WAIT=0; fi

# The desktop can go away while this runs (a cancelled setup, a dropped
# connection), and the script carries on. A line nobody is left to read must not
# end it halfway through a restart: the write fails instead of killing the shell.
# A subshell does the writing, because sh on macOS (an old bash) keeps a line it
# could not write and puts it into the next file the script writes.
trap '' PIPE
note() {
  ( echo "$1" >&2 ) || :
}

fail() {
  note "$1"
  exit 1
}

# An update the app began by itself is dropped once the app has let go of it:
# the connection it wrote to is gone. Someone else may be waiting for this
# machine. Only asked while nothing here has changed yet.
called_off() {
  [ "$ONLY_IF_IDLE" = 1 ] && ! ( echo >&2 )
}

# Keep these pins in sync with host/package.mjs (checked by bootstrap.test.ts).
NODE_VERSION=24.21.0
case "$(uname -s)" in
  Darwin) OS=darwin; DECODE=-D ;;
  Linux) OS=linux; DECODE=-d ;;
  *) fail 'MonoCode Host supports Linux and macOS.' ;;
esac
case "$(uname -m)" in
  arm64|aarch64) ARCH=arm64 ;;
  x86_64|amd64) ARCH=x64 ;;
  *) fail 'Unsupported host architecture.' ;;
esac
TARGET="$OS-$ARCH"
case "$TARGET" in
  darwin-arm64) NODE_SHA256=bed7eea5325e1108f32ce5228ddd6a5f0f08a499ee42aa7442aea583702f6057 ;;
  darwin-x64) NODE_SHA256=1462cb3b3046b815cf8ea436d3da450ec1a9f11dac7e5a46b0ada5305d7e8097 ;;
  linux-arm64) NODE_SHA256=724282c3b43aec998aa9527380465b45d229e021b58035f5f4f63095eabfe5d5 ;;
  linux-x64) NODE_SHA256=6e1db87ef58b8819e5d5402eff1536491b18edd8eb7bee5ef7897876e88dc5ff ;;
  *) fail 'Unsupported Node runtime.' ;;
esac

verify() {
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum < "$1")
  elif command -v shasum >/dev/null 2>&1; then
    actual=$(shasum -a 256 < "$1")
  else
    fail 'Install shasum or sha256sum on this host and reconnect.'
  fi
  [ "${actual%% *}" = "$2" ] || fail "$3 checksum mismatch."
}

download() {
  if command -v curl >/dev/null 2>&1; then
    curl --proto '=https' --proto-redir '=https' -fLsS --connect-timeout 15 --max-time 180 "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget --https-only --timeout=180 --tries=1 -q -O "$2" "$1"
  else
    fail 'Install curl or wget on this host and reconnect.'
  fi
}

same_node() {
  [ -x "$1" ] && [ "$("$1" --version 2>/dev/null)" = "v$NODE_VERSION" ]
}

install_node() {
  for node in "$ROOT"/*/bin/node; do
    if same_node "$node"; then
      mkdir "$STAGE/bin"
      cp "$node" "$STAGE/bin/node"
      return
    fi
  done
  stem="node-v$NODE_VERSION-$TARGET"
  if called_off; then exit 1; fi
  download "https://nodejs.org/dist/v$NODE_VERSION/$stem.tar.gz" "$TMP/node.tar.gz" ||
    fail "Could not download Node.js $NODE_VERSION for $TARGET."
  verify "$TMP/node.tar.gz" "$NODE_SHA256" 'Node.js'
  tar -xzf "$TMP/node.tar.gz" -C "$STAGE" --strip-components=1 "$stem/bin/node"
  same_node "$STAGE/bin/node" || fail 'Node.js version mismatch.'
}

verified_runtime() {
  [ -x "$DEST/monocode-host" ] || return 1
  for file in host.mjs provider-guard.mjs version.json monocode-host; do
    cmp -s "$STAGE/$file" "$DEST/$file" || return 1
  done
  same_node "$DEST/bin/node"
}

# A stale development bundle can have the same version and own another service.
# Check before publishing any files or taking over a manual installation.
check_host() {
  help_text=$("$1" --help) || fail 'Could not identify the host bundle.'
  case "$help_text" in
    *"~/@@HOST_DIR_NAME@@"*) ;;
    *) fail 'This bundle is not a MonoCode Next host. Rebuild the desktop host.' ;;
  esac
  if [ -z "$PREVIOUS" ] && [ -f "$BASE/running.json" ] && "$1" connection-info >/dev/null 2>&1; then
    fail 'A Next host is already running outside this installer. Stop it before installing the service.'
  fi
}

point_at() {
  printf '%s\n' "$1" > "$TMP/runtime-path" && mv -f "$TMP/runtime-path" "$BASE/runtime-path"
}

# Keep the active runtime, its rollback target, and the newest remaining folders.
prune() {
  keep=2
  if [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "$DEST" ]; then keep=1; fi
  # Only simple runtime names are eligible, never arbitrary paths from ls.
  # shellcheck disable=SC2012
  LC_ALL=C ls -1t "$ROOT" | while IFS= read -r name; do
    case "$name" in ''|.*|*[!a-zA-Z0-9._+-]*) continue ;; esac
    folder="$ROOT/$name"
    [ -d "$folder" ] && [ "$folder" != "$DEST" ] && [ "$folder" != "$PREVIOUS" ] || continue
    if [ "$keep" -gt 0 ]; then
      keep=$((keep - 1))
    else
      rm -rf "$folder"
    fi
  done
}

# macOS lacks GNU timeout. Bound even a hung CLI, targeting only our own probe.
bounded() {
  "$@" > "$TMP/probe" 2>/dev/null &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      kill -KILL "$pid" 2>/dev/null || :
      wait "$pid" 2>/dev/null || :
      return 1
    fi
    sleep 0.1
  done
  wait "$pid"
}

probe() {
  bounded "$ENTRY" "$@"
}

# For an update nobody asked for. The running engine itself says whether a turn
# is running, and stops taking commands in the same step when none is, so no
# turn can start in between. The new runtime's CLI asks, because the old one may
# not know how. An engine that cannot say (one from before the question, or one
# too loaded to answer) is left running: a person's own Update is the way on.
stop_if_idle() {
  code=0
  "$DEST/monocode-host" service uninstall --reason update --only-if-idle >/dev/null 2>"$TMP/idle-stop" || code=$?
  case "$code" in
    0) return 0 ;;
    75) why='MONOCODE_HOST_BUSY: chats are running on this machine, so it was not updated.' ;;
    76) why='MONOCODE_HOST_UNSURE: this machine could not say whether chats are running, so it was not updated.' ;;
    *)
      cat "$TMP/idle-stop" >&2 || :
      # The asking itself broke, so nobody knows whether the engine stopped.
      # Starting it does nothing to one still running, and it is never stopped
      # here: that would cut off its turns. One that is on its way down is not
      # started by the first try, which waits for it; the second starts it.
      # Each try has a time limit: one that hangs on an engine too loaded to
      # answer would keep this machine's setup lock from a person's own setup.
      for try in 1 2; do
        deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
        if bounded "$ENTRY" service install --port "$HOST_PORT"; then break; fi
      done
      fail 'The running engine could not be stopped for the update.' ;;
  esac
  # Nothing on the machine has changed; the unpacked runtime stays for the next try.
  prune || :
  note "$why"
  exit 75
}

healthy() {
  probe connection-info --require-current &&
    info=$(cat "$TMP/probe") && [ -n "$info" ] &&
    probe --version && [ "$(cat "$TMP/probe")" = "$VERSION" ]
}

wait_for_host() {
  deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if healthy; then return 0; fi
    sleep 1
  done
  return 1
}

# Puts a database copy back while holding the engine's data-folder lock
# (owner.db), so it never replaces files under a running engine, and the
# maintenance lock that pairing and revoking take. Devices paired or revoked
# during the failed update are carried into the copy; if they cannot be, the
# copy is not put back. host.db is never missing:
# the failed files are linked into backups first, and the copy replaces host.db
# in one rename.
RESTORE_JS='
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const [base, copy, stamp] = process.argv.slice(1);
const refuse = (message) => {
  console.error(message);
  process.exit(3);
};
const owned = "An engine still owns the data folder.";
const owner = new DatabaseSync(path.join(base, "owner.db"));
try {
  owner.exec("BEGIN EXCLUSIVE");
} catch {
  refuse(owned);
}
// Engines from before the owner.db lock only wrote their process id here.
let lock = null;
try {
  lock = fs.readFileSync(path.join(base, "owner.lock"), "utf8");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
if (lock !== null) {
  let modern = false;
  try {
    modern = JSON.parse(lock)?.version === 2;
  } catch {}
  if (!modern) {
    const pid = Number(lock);
    let alive = true;
    if (Number.isSafeInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        alive = error.code !== "ESRCH";
      }
    }
    if (alive) refuse(owned);
  }
}
const maintenance = new DatabaseSync(path.join(base, "maintenance.db"), { timeout: 15000 });
try {
  maintenance.exec("BEGIN EXCLUSIVE");
} catch {
  refuse("A pairing change on this machine is still running.");
}
const db = path.join(base, "host.db");
const backups = path.join(base, "backups");
const staged = path.join(base, ".host.db.restoring");
for (const suffix of ["", "-journal", "-wal", "-shm"]) fs.rmSync(staged + suffix, { force: true });
fs.copyFileSync(path.join(backups, copy), staged);
const restored = new DatabaseSync(staged);
restored.exec("PRAGMA journal_mode=DELETE");
try {
  restored.prepare("ATTACH DATABASE ? AS failed").run(db);
  const holds = (database, table) => restored.prepare("SELECT 1 FROM " + database + ".sqlite_master WHERE name = ?").get(table);
  const phones = holds("main", "phones") && holds("failed", "phones");
  restored.exec("BEGIN; DELETE FROM main.devices; INSERT INTO main.devices (id, name, hash) SELECT id, name, hash FROM failed.devices");
  if (phones) {
    restored.exec("DELETE FROM main.phones; INSERT INTO main.phones (device, key, rights, created_at, last_seen) SELECT device, key, rights, created_at, last_seen FROM failed.phones");
  } else {
    // An engine from before phones would list them as full devices.
    restored.prepare("DELETE FROM main.devices WHERE hash LIKE ?").run("phone:%");
  }
  // A code used since the copy was made would work again.
  if (holds("main", "phone_codes")) restored.exec("DELETE FROM main.phone_codes");
  // A folder hidden from phones meanwhile stays hidden.
  if (holds("main", "metadata") && holds("failed", "metadata")) {
    restored.prepare("INSERT OR REPLACE INTO main.metadata (key, value) SELECT key, value FROM failed.metadata WHERE key = ?").run("phoneHidden");
  }
  restored.exec("COMMIT");
} catch (error) {
  // Restoring without them could bring back a revoked desktop.
  restored.close();
  fs.rmSync(staged, { force: true });
  console.error("Devices paired or revoked during the update could not be carried over (" + error.message + "), so the copy was not put back.");
  process.exit(4);
}
restored.close();
const fd = fs.openSync(staged, "r+");
fs.fsyncSync(fd);
fs.closeSync(fd);
for (const suffix of ["", "-wal", "-shm"]) {
  const from = db + suffix;
  if (!fs.existsSync(from)) continue;
  const to = path.join(backups, "failed-update-" + stamp + ".db" + suffix);
  try {
    fs.linkSync(from, to);
  } catch {
    fs.copyFileSync(from, to);
  }
}
// The journal belongs to the failed database; drop it before the swap.
fs.rmSync(db + "-wal", { force: true });
fs.rmSync(db + "-shm", { force: true });
fs.renameSync(staged, db);
try {
  const dir = fs.openSync(base, "r");
  try {
    fs.fsyncSync(dir);
  } finally {
    fs.closeSync(dir);
  }
} catch {}
maintenance.exec("ROLLBACK");
maintenance.close();
owner.exec("ROLLBACK");
owner.close();
'

# The new engine copies the database to backups/host-v<from>-<time>.db before
# its first migration. If it then failed, the previous engine would refuse the
# migrated database, so put the copy back. Only a copy made during this attempt
# counts; the database the failed engine left is kept beside the copies.
# Returns non-zero if a copy needed restoring and could not be.
restore_database() {
  copy=
  # Names hold a fixed-width timestamp, so name order is creation order.
  for path in "$BASE"/backups/host-v*.db; do
    [ -f "$path" ] || continue
    name=${path##*/}
    if ! grep -qxF "$name" "$TMP/backups-before"; then copy=$name; break; fi
  done
  [ -n "$copy" ] || return 0
  if ! "$PREVIOUS/bin/node" --no-warnings -e "$RESTORE_JS" "$BASE" "$copy" "$(date +%Y%m%dT%H%M%S)"; then
    return 1
  fi
  note "Restored the engine database from before the update ($copy)."
}

# The service managers register absolute paths into the selected runtime.
# After restoring the pointer, use the known-good CLI even if the new one broke.
rollback() {
  # There is no paired machine to request an upgrade after a failed first
  # install. Allow Add Machine to retry with a corrected desktop build.
  if [ -z "$PREVIOUS" ]; then
    "$ENTRY" service uninstall --reason update >/dev/null || :
    rm -f "$BASE/runtime-path" "$ENTRY"
    if [ "$NEW_RUNTIME" = 1 ]; then rm -rf "$DEST"; fi
    return
  fi
  if ! point_at "$PREVIOUS"; then
    note 'Update failed and the previous runtime could not be restored.'
    return
  fi
  "$ENTRY" service uninstall --reason update >/dev/null || :
  if ! restore_database; then
    note "Update failed, and the engine database could not be put back as it was before the update, so the previous engine was not started. The copy from before the update is in $BASE/backups."
    return
  fi
  if "$ENTRY" service install --port "$HOST_PORT" >/dev/null && "$ENTRY" connection-info --require-current >/dev/null; then
    note 'Update failed; the previous engine is running again.'
    if [ "$NEW_RUNTIME" = 1 ] && [ "$DEST" != "$PREVIOUS" ]; then rm -rf "$DEST"; fi
  else
    note 'Update failed; the previous runtime was restored but did not start.'
  fi
}

cleanup() {
  trap - EXIT
  trap '' HUP INT TERM
  if [ "$ROLLBACK" = 1 ]; then rollback; fi
  if [ -n "$TMP" ]; then rm -rf "$TMP"; fi
  drop_lock
}

for path in "$BASE" "$BASE/bin" "$ROOT" "$BASE/runtime-path"; do
  [ ! -L "$path" ] || fail 'The Next host installation must not be a symlink.'
done
mkdir -p "$BASE/bin" "$ROOT"
# lock:begin (the script that only starts the engine runs this part too; see remote_ssh.rs)
# One setup at a time on a machine, whichever desktop or job it comes from.
# Prefer locks that recover after a reboot.
if command -v flock >/dev/null 2>&1; then
  exec 9>> "$BASE/install.lock"
  lock_type=fd
elif command -v shlock >/dev/null 2>&1; then
  lock_type=pid
else
  lock_type=directory
fi
take_lock() {
  case "$lock_type" in
    fd) flock -n 9 ;;
    pid) shlock -p "$$" -f "$BASE/install.pid" ;;
    *)
      if mkdir "$BASE/install.lock.d" 2>/dev/null; then return 0; fi
      # Nothing clears this kind after a power cut. One far older than any
      # setup takes was left behind, and would block this machine for good.
      left_behind "$BASE/install.lock.d" || return 1
      # It is taken over by one waiter at a time: a second one would remove
      # the lock the first had just made. A waiter cut off in the middle
      # leaves its marker; that one is cleared by its age as well.
      if ! mkdir "$BASE/install.lock.old" 2>/dev/null; then
        if left_behind "$BASE/install.lock.old"; then rmdir "$BASE/install.lock.old" 2>/dev/null || :; fi
        return 1
      fi
      taken=1
      if left_behind "$BASE/install.lock.d"; then
        rmdir "$BASE/install.lock.d" 2>/dev/null || :
        if mkdir "$BASE/install.lock.d" 2>/dev/null; then taken=0; fi
      fi
      rmdir "$BASE/install.lock.old" 2>/dev/null || :
      return "$taken" ;;
  esac
}
left_behind() {
  [ -n "$(find "$1" -prune -mmin +30 2>/dev/null)" ]
}
drop_lock() {
  if [ "$lock_type" = pid ]; then rm -f "$BASE/install.pid"; fi
  if [ "$lock_type" = directory ]; then rmdir "$BASE/install.lock.d"; fi
}
# What the app does unasked gives way at once. A person's own setup waits for
# one that is still finishing, such as upkeep the app has just called off: the
# desktop let go of it, but its script here runs to the end.
until take_lock; do
  if [ "$LOCK_WAIT" -le 0 ]; then
    ( echo 'Another host installation is running. Try again shortly.' >&2 ) || :
    exit 1
  fi
  LOCK_WAIT=$((LOCK_WAIT - 1))
  sleep 1
done
# lock:end
TMP=
ROLLBACK=0
NEW_RUNTIME=0
trap cleanup EXIT
trap 'exit 130' HUP INT TERM
TMP=$(mktemp -d "$BASE/.install.XXXXXXXX")
PREVIOUS=
if [ -f "$BASE/runtime-path" ]; then
  PREVIOUS=$(cat "$BASE/runtime-path")
  [ "${PREVIOUS%/*}" = "$ROOT" ] || fail 'Invalid Next host runtime path.'
fi
DEST="$ROOT/$VERSION-$(printf '%.12s' "$PAYLOAD_SHA256")"
if [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "$DEST" ]; then
  if [ "$FORCE_UPGRADE" = 1 ] && { [ ! -x "$PREVIOUS/monocode-host" ] || [ ! -x "$PREVIOUS/bin/node" ]; }; then
    # A damaged runtime of ours cannot run or be rolled back to: replace it.
    note 'The installed host runtime is damaged; installing a fresh one.'
    PREVIOUS=
  else
    check_host "$PREVIOUS/monocode-host"
  fi
fi

# A normal connection must never switch a working service to another build.
if [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "$DEST" ] && [ "$FORCE_UPGRADE" != 1 ]; then
  "$ENTRY" service install --port "$HOST_PORT" >/dev/null
  "$ENTRY" connection-info
  exit 0
fi

base64 "$DECODE" > "$TMP/host.tar.gz" <<'PAYLOAD'
@@PAYLOAD@@
PAYLOAD
verify "$TMP/host.tar.gz" "$PAYLOAD_SHA256" 'MonoCode Host'
STAGE="$TMP/unpacked"
mkdir "$STAGE"
tar -xzf "$TMP/host.tar.gz" -C "$STAGE"
printf '{"version":"%s","nodeVersion":"%s","target":"%s"}' "$VERSION" "$NODE_VERSION" "$TARGET" > "$STAGE/version.json"
cat > "$STAGE/monocode-host" <<'SH'
#!/bin/sh
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$DIR/bin/node" "$DIR/host.mjs" "$@"
SH
chmod 755 "$STAGE/monocode-host"

if verified_runtime; then
  check_host "$DEST/monocode-host"
  deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
  if [ "$PREVIOUS" = "$DEST" ] && healthy; then
    printf '%s\n' "$info"
    exit 0
  fi
else
  install_node
  check_host "$STAGE/monocode-host"
  # A damaged copy with this same digest must not become a nested directory.
  if [ -e "$DEST" ]; then mv "$DEST" "$TMP/damaged"; fi
  if ! mv "$STAGE" "$DEST"; then
    if [ -d "$TMP/damaged" ]; then mv "$TMP/damaged" "$DEST"; fi
    fail 'Could not publish the host runtime.'
  fi
  NEW_RUNTIME=1
fi

cat > "$TMP/launcher" <<'SH'
#!/bin/sh
set -eu
BASE=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
RUNTIME=$(cat "$BASE/runtime-path")
exec "$RUNTIME/monocode-host" "$@"
SH
chmod 700 "$TMP/launcher"
mv -f "$TMP/launcher" "$ENTRY"

# Parse the entire switch before changing anything: a truncated SSH stream
# must not leave the machine halfway through a restart.
activate() {
  : > "$TMP/backups-before"
  for path in "$BASE"/backups/host-v*.db; do
    if [ -f "$path" ]; then printf '%s\n' "${path##*/}" >> "$TMP/backups-before"; fi
  done
  stopped=0
  if [ "$ONLY_IF_IDLE" = 1 ] && [ -n "$PREVIOUS" ] && [ "$FORCE_UPGRADE" = 1 ]; then
    if called_off; then exit 1; fi
    # A signal while the engine is being asked waits for its answer. Putting the
    # previous engine "back" before then would restart one that is busy.
    signalled=0
    trap 'signalled=1' HUP INT TERM
    stop_if_idle
    # The engine is down from here, so a failure puts the previous one back.
    ROLLBACK=1
    stopped=1
    trap 'exit 130' HUP INT TERM
    if [ "$signalled" = 1 ]; then exit 130; fi
  fi
  point_at "$DEST"
  if [ -z "$PREVIOUS" ]; then
    ROLLBACK=1
  elif [ "$FORCE_UPGRADE" = 1 ]; then
    ROLLBACK=1
    if [ "$stopped" = 0 ]; then "$ENTRY" service uninstall --reason update >/dev/null; fi
  fi
  "$ENTRY" service install --port "$HOST_PORT" --no-wait >/dev/null
  wait_for_host || fail 'The installed host did not report the expected version in time.'
  ROLLBACK=0
  prune || note 'Could not prune older host runtimes.'
  printf '%s\n' "$info"
}
activate
