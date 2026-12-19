#!/usr/bin/env node
// Pair the Android app on the connected device with the smoke hub and approve
// the Mac's waiting question from the phone, with Maestro.
//   node tests/phone-hub/android.mjs --url URL --token TOKEN --out DIR
// Needs a device on adb (`stacks.py up android-lite`) and a built debug APK.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const app = "com.clupai.monocode";
const repo = resolve(import.meta.dirname, "../..");
const apk = join(repo, "phone/app/build/outputs/apk/debug/app-debug.apk");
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

const { url, token, out } = options(process.argv.slice(2));
if (!existsSync(apk)) {
  throw new Error(`No APK at ${apk}; run ./gradlew :app:assembleDebug in phone/`);
}
const port = new URL(url).port;
mkdirSync(out, { recursive: true });
run("adb", ["install", "-r", apk], 180_000);
run("adb", ["shell", "pm", "clear", app]);
run("adb", ["shell", "cmd", "package", "compile", "-m", "speed", "-f", app]);
run("adb", ["reverse", `tcp:${port}`, `tcp:${port}`]);
const link = `monocode://pair?url=${encodeURIComponent(`http://127.0.0.1:${port}`)}&token=${encodeURIComponent(token)}&name=hub`;
run("adb", ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `'${link}'`, app]);
const maestro = existsSync(join(homedir(), ".local/bin/maestro")) ? join(homedir(), ".local/bin/maestro") : "maestro";
const started = Date.now();
const hubProject = process.env.PHONE_HUB_PROJECT || "hub-project";
run(maestro, ["test", "-e", `HUB_PROJECT=${hubProject}`, "--test-output-dir", join(resolve(out), "maestro"), flow], 240_000);
console.log(`approved on the phone in ${Date.now() - started} ms`);
