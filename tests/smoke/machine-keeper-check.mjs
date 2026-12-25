#!/usr/bin/env node
// Asks the test machine which engine build it runs, for the machine-keeper smokes.
//   save FILE     writes the build down, and checks the engine starts at boot
//   changed FILE  fails unless the machine now runs another build than the one saved
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [mode, file] = process.argv.slice(2);
const machine = process.env.MONOCODE_KEEPER_MACHINE ?? "mc-keeper";

function onMachine(script) {
  return execFileSync(
    "ssh",
    ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", `${machine}@orb`, script],
    { encoding: "utf8", timeout: 40_000, stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

// The installer names each engine's folder after its build.
const build = onMachine('basename "$(cat "$HOME/.monocode-next-host/runtime-path")"');
if (!/^[\w.+-]+-[0-9a-f]{12}$/.test(build)) {
  throw new Error(`unexpected engine build on ${machine}: ${build}`);
}

if (mode === "save") {
  // Nobody stays logged in on a real machine, so the engine has to start by itself.
  const service = onMachine(
    'systemctl --user is-enabled monocode-next-host.service; loginctl show-user "$(id -un)" -p Linger',
  );
  if (!service.includes("enabled") || !service.includes("Linger=yes")) {
    throw new Error(`the engine would not start at boot: ${service}`);
  }
  writeFileSync(file, `${build}\n`);
  console.log(`engine ${build}, starts at boot`);
} else if (mode === "changed") {
  const before = readFileSync(file, "utf8").trim();
  if (build === before) throw new Error(`still on ${before}`);
  console.log(`engine ${before} -> ${build}`);
} else {
  throw new Error("usage: machine-keeper-check.mjs save|changed FILE");
}
