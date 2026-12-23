#!/usr/bin/env node
// Pair the iPhone app on the booted simulator with the smoke hub and approve
// the Mac's waiting question from the phone, with Maestro.
//   node tests/phone-hub/ios.mjs --url URL --token TOKEN --out DIR
// Needs one booted iPhone simulator (`stacks.py up ios`, queue `sim:ios`) and a
// built app (`phone/ios/dev.sh` builds it).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const app = "com.clupai.monocode.next";
const repo = resolve(import.meta.dirname, "../..");
const bundle = join(repo, "phone/ios/build/Build/Products/Debug-iphonesimulator/MonoCode.app");
const pairFlow = join(repo, "phone/ios/maestro/pair.yaml");
const flow = join(repo, "phone/maestro/hub-approve.yaml");

function options(argv)
{
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    out[argv[i].replace(/^--/, "")] = argv[i + 1];
  }
  for (const key of ["url", "token", "out"]) {
    if (!out[key]) {
      throw new Error(`--${key} is required`);
    }
  }
  return out;
}

function run(cmd, args, timeout = 120_000)
{
  return execFileSync(cmd, args, { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] });
}

function bootedIphone()
{
  const groups = JSON.parse(run("xcrun", ["simctl", "list", "devices", "booted", "--json"])).devices;
  const devices = Object.values(groups).flat().filter((d) => (d.deviceTypeIdentifier || "").includes(".iPhone-"));
  if (devices.length !== 1) {
    throw new Error(`Expected one booted iPhone simulator, found ${devices.length}`);
  }
  return devices[0].udid;
}

const { url, token, out } = options(process.argv.slice(2));
if (!existsSync(bundle)) {
  throw new Error(`No app at ${bundle}; run phone/ios/dev.sh`);
}
const port = new URL(url).port;
const device = bootedIphone();
mkdirSync(out, { recursive: true });
try {
  run("xcrun", ["simctl", "terminate", device, app]);
} catch {
  // Not running.
}
run("xcrun", ["simctl", "install", device, bundle], 180_000);
run("xcrun", ["simctl", "launch", device, app]);
const link = `monocode://pair?url=${encodeURIComponent(`http://127.0.0.1:${port}`)}&token=${encodeURIComponent(token)}&name=hub`;
try {
  run("xcrun", ["simctl", "openurl", device, link]);
} catch {
  // The failed command's text holds the token; never pass it on.
  throw new Error("Could not open the pairing link in the simulator");
}
const maestro = existsSync(join(homedir(), ".local/bin/maestro")) ? join(homedir(), ".local/bin/maestro") : "maestro";
const output = join(resolve(out), "maestro");
// The simulator keeps the Keychain across installs, so an old pairing may ask to be replaced.
run(maestro, ["--udid", device, "test", "--test-output-dir", output, pairFlow], 120_000);
const started = Date.now();
const hubProject = process.env.PHONE_HUB_PROJECT || "hub-project";
run(maestro, [
  "--udid", device, "test", "-e", `APP_ID=${app}`, "-e", `HUB_PROJECT=${hubProject}`,
  "--test-output-dir", output, flow,
], 240_000);
console.log(`approved on the phone in ${Date.now() - started} ms`);
