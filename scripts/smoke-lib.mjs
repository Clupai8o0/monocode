import { homedir } from "node:os";
import { basename, join } from "node:path";

export const SMOKE_BUNDLE_ID = "com.monocode.smoke";

export function smokeDataPaths(home = homedir()) {
  return [
    join(home, "Library/Application Support", SMOKE_BUNDLE_ID),
    join(home, "Library/WebKit", SMOKE_BUNDLE_ID),
    join(home, "Library/Caches", SMOKE_BUNDLE_ID),
  ];
}

export function assertSmokeDataPath(path) {
  if (!path.endsWith(SMOKE_BUNDLE_ID)) {
    throw new Error(`refusing unsafe data path: ${path}`);
  }
}

export function parseSmokeArgs(argv) {
  const args = [...argv];
  const scriptPath = args.shift();
  if (!scriptPath) {
    throw new Error("usage: node scripts/smoke.mjs <script.json> [--out DIR] [--no-build] [--keep-data]");
  }

  let outDir;
  let noBuild = false;
  let keepData = false;
  let realAgents = false;
  let project;

  while (args.length > 0) {
    const flag = args.shift();
    if (flag === "--no-build") {
      noBuild = true;
      continue;
    }
    if (flag === "--real-agents") {
      realAgents = true;
      continue;
    }
    if (flag === "--project") {
      project = args.shift();
      if (!project) throw new Error("--project requires a directory");
      continue;
    }
    if (flag === "--keep-data") {
      keepData = true;
      continue;
    }
    if (flag === "--out") {
      const value = args.shift();
      if (!value) throw new Error("--out requires a directory");
      outDir = value;
      continue;
    }
    throw new Error(`unknown argument: ${flag}`);
  }

  if (realAgents && (!project || !project.includes("scratch-realtest"))) {
    throw new Error("--real-agents runs billed agents: it needs --project DIR with scratch-realtest in the path");
  }
  if (project && !realAgents) throw new Error("--project is only for --real-agents");
  return { scriptPath, outDir, noBuild, keepData, realAgents, project };
}

export function defaultOutDir(scriptName, cwd = process.cwd()) {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return join(cwd, ".claude", "proof", scriptName, stamp);
}

export function smokeTauriConfigOverride() {
  return JSON.stringify({
    identifier: SMOKE_BUNDLE_ID,
    productName: "MonoCode Smoke",
    // Updater artifacts need the release signing key; smoke builds never ship.
    bundle: { createUpdaterArtifacts: false },
  });
}

export function smokeAppPaths(root = process.cwd()) {
  const bundleRoot = join(
    root,
    // The Cargo workspace puts build output in the repo-root target/.
    "target/debug/bundle/macos/MonoCode Smoke.app",
  );
  return {
    appBundle: bundleRoot,
    executable: join(bundleRoot, "Contents/MacOS/monocode"),
  };
}

export function killTimeoutMs(timeoutMs) {
  return timeoutMs + 30_000;
}
/**
 * Fills `{{repo}}` with this checkout's path (`{{repoName}}`: its folder name), so scripts can point the app at
 * files in the repo (the fake agents) from any worktree. Paths with quotes or
 * backslashes are refused: they would need escaping at more than one level.
 */
export function expandRepo(raw, root) {
  if (/["\\]/.test(root)) {
    throw new Error(`repo path cannot hold quotes or backslashes: ${root}`);
  }
  return raw
    .replaceAll("{{repoName}}", basename(root))
    .replaceAll("{{repo}}", root);
}

/** Opt-in real-agent runs use the dev app's id, so they share the dev engine
 * and data folder with the `monocode` CLI and never touch smoke data. */
export const REAL_BUNDLE_ID = "com.monocode.next.dev";
export const REAL_PRODUCT = "MonoCode Realtest";

export function realTauriConfigOverride() {
  return JSON.stringify({
    identifier: REAL_BUNDLE_ID,
    productName: REAL_PRODUCT,
    bundle: { createUpdaterArtifacts: false },
  });
}

/** Agent CLIs a real run may launch; each is linked into one folder that
 * stands in for the fake-agent folder, so resolvers find the real ones. */
export const REAL_AGENT_NAMES = ["claude", "codex", "cursor-agent", "agent", "agy", "agy_acp_server.par", "grok", "opencode"];
