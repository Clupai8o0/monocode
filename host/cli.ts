import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  configureChildBackend,
  acquireHarnessBridge,
} from "../src/integrations/harness/core/child";
import { HostChildBackend } from "./child-backend";
import { DEFAULT_PORT, HOST_DIR_NAME } from "./identity";
import { HostStore } from "./store";
import { addAccount, listAccounts, removeAccount } from "./accounts";
import { acquireHostOwner, holdMaintenanceLock } from "./owner";
import { HostEngine } from "./engine";
import { hostProviders } from "./providers";
import { createHostRpc, createHostServer } from "./server";
import { answerRelayCommand, runConnect, runRelay } from "./relay/commands";
import { RelayLink } from "./relay/link";
import {
  REMOTE_PROVIDERS,
  type RemoteProvider,
} from "../src/features/connections/model/protocol";
import { connectionInfo, installService, uninstallService } from "./service";
import { version } from "../package.json";
import { protectWindowsDirectory } from "./windows";
import { recordHostBoot, recordHostStop } from "./boot";
import {
  HOST_BUSY_EXIT, HOST_UNSURE_EXIT, askHost, engineIdentity, idleStopInTime, parseStopReason, requestLifecycle,
  stopIfIdle, waitForHostStop, type StopReason,
} from "./lifecycle";
import { startControlServer } from "./control-server";

process.umask(0o077);
// npm-based providers can launch Node subprocesses without a separate Node
// installation. Keep the packaged runtime first in the host's own PATH.
process.env.PATH = [dirname(process.execPath), process.env.PATH ?? ""].join(
  delimiter,
);
const args = process.argv.slice(2);
const command = args[0] ?? "help";
const openRouterStdin = args.includes("--openrouter-stdin");
const option = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  if (!args[i + 1] || args[i + 1].startsWith("--"))
    throw new Error(`Missing --${name} value`);
  return args[i + 1];
};
const directory = resolve(
  option("data-dir", join(homedir(), HOST_DIR_NAME)),
);
const port = Number(option("port", String(DEFAULT_PORT)));
const cliPath = option("cli-path", "");
const operatorPolicyPath = option("operator-policy", "");
const statePath = join(directory, "running.json");
const build = { version, entry: fileURLToPath(import.meta.url) };
type Running = { pid: number; port: number; secret: string; enginePublicKey?: string };
/** Installed engines run from <data>/runtime/<build>. A command or engine
 * from a build that stopped being the active one while it waited for a lock (a
 * rolled-back update) must not open, and so migrate, the restored database. */
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};
// Resolved before any lock wait, and from the path alone if the folder is
// already gone: a rollback deletes the failed build's folder.
const installedBuild = (() => {
  const own = real(dirname(build.entry)) ?? dirname(build.entry);
  const runtimes = join(directory, "runtime");
  return dirname(own) === runtimes || dirname(own) === real(runtimes)
    ? own
    : undefined;
})();
const assertActiveBuild = () => {
  if (!installedBuild) return;
  let pointer = "";
  try {
    pointer = readFileSync(join(directory, "runtime-path"), "utf8").trim();
  } catch {
    /* no active build */
  }
  if (!pointer || real(pointer) !== installedBuild || !existsSync(installedBuild))
    throw new Error(
      "This engine build stopped being the active one while the command waited; run it again",
    );
};
const readRunning = (): Running | undefined => {
  if (!existsSync(statePath)) return;
  return JSON.parse(readFileSync(statePath, "utf8")) as Running;
};
async function main() {
  if (command === "--version") {
    console.log(version);
    return;
  }
  if (command === "help" || command === "--help") {
    console.log(`MonoCode Next Host (experimental; Node 24+; Windows/Linux/macOS)
  serve                 Run in foreground on 127.0.0.1
  start                 Run detached from this terminal
  service install       Install/start the persistent user service (--no-wait skips readiness checks)
  service uninstall     Stop the host and remove its service; keeps data
                        (--only-if-idle leaves it running, exit 75, while turns run)
  connection-info       Print the running host's port (JSON, --require-current checks the build)
  status                Check the running host
  busy                  Print how many turns are running (JSON); exits 2 if the host cannot say
  stop                  Stop the host and interrupt its running turns
  pair --name <device>  Issue a device credential (shown once)
  devices               List paired devices and phones
  revoke <device-id>    Revoke a device credential, or remove a phone
  connect --relay <address>  Show a code that connects a phone from anywhere
    [--join <key>] [--name <this computer>] [--allow read,chat,files,edit,full] [--json]
  relay status|on|off   Show or switch the connection phones use
  hide <folder>         Keep a folder off every phone (hidden, unhide <folder>)
  accounts list         Print named host accounts (JSON)
  accounts add <id> --provider claude|codex --home <dir> [--label <text>]
  accounts remove <id>  Remove a named account; keeps its home
Options: --data-dir <directory> (default ~/${HOST_DIR_NAME}) --port <port> (default ${DEFAULT_PORT})
Background agents: --cli-path <app executable> --operator-policy <policy file>
Stop/uninstall: --reason stopped|update (default stopped)
Connect another computer using an SSH forward to the loopback port.`);
    return;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid port");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") await protectWindowsDirectory(directory);
  else chmodSync(directory, 0o700);
  if (command === "accounts") {
    if (args[1] === "list") {
      console.log(JSON.stringify(listAccounts(directory)));
    } else if (args[1] === "add" || args[1] === "remove") {
      const id = args[2];
      if (!id || id.startsWith("--")) {
        throw new Error("Provide an account ID");
      }
      if (args[1] === "remove") {
        removeAccount(directory, id);
      } else {
        const provider = option("provider", "");
        if (provider !== "claude" && provider !== "codex") {
          throw new Error("Invalid account provider; use claude or codex");
        }
        addAccount(directory, { id, provider, home: option("home", ""), label: option("label", id) });
      }
    } else {
      throw new Error("Use: accounts list, accounts add, or accounts remove");
    }
    return;
  }
  if (command === "connection-info") {
    const expected = args.includes("--require-current") ? build : undefined;
    console.log(JSON.stringify(await connectionInfo(directory, expected)));
    return;
  }
  if (command === "service" && args[1] === "uninstall") {
    const reason = parseStopReason(option("reason", "stopped"));
    // Send the reason before the service manager can deliver SIGTERM.
    const state = readRunning();
    if (state && args.includes("--only-if-idle")) {
      // An update nobody asked for: the service stays as it is unless the
      // engine itself says no turn is running.
      const outcome = await stopIfIdle(state, reason);
      if (outcome === "lost") {
        // Neither "left running" nor "stopped" is known to be true, so it is reported as neither.
        throw new Error("The host was asked to stop if no turn is running, and did not answer.");
      }
      if (outcome === "busy" || outcome === "unsure") {
        console.error(
          outcome === "busy"
            ? "Turns are running, so the host was not stopped."
            : "The host did not say whether turns are running, so it was not stopped.",
        );
        process.exitCode = outcome === "busy" ? HOST_BUSY_EXIT : HOST_UNSURE_EXIT;
        return;
      }
    } else if (state) {
      await requestLifecycle(state, "stop", reason).catch((error) => {
        console.error("Could not stop via lifecycle; removing the service:", error);
      });
    }
    const notes = await uninstallService();
    if (state) {
      await waitForHostStop(directory, reason);
    }
    console.log(
      [
        existsSync(statePath)
          ? "The host service was removed, but the host is still running. Run stop, or end its process."
          : "The host is stopped and will not start automatically.",
        `Sessions, logs and device credentials are kept in ${directory}. Delete that directory only if you want to erase them.`,
        ...notes,
      ].join("\n"),
    );
    return;
  }
  if (command === "service") {
    if (args[1] !== "install")
      throw new Error("Use: service install, or service uninstall");
    const info = await installService(
      { directory, port, executable: process.execPath, entry: build.entry },
      !args.includes("--no-wait"),
    );
    if (info) console.log(JSON.stringify(info));
    return;
  }
  if (command === "status" || command === "stop") {
    const reason = command === "stop" ? parseStopReason(option("reason", "stopped")) : undefined;
    const state = readRunning();
    if (!state) {
      console.log("Host is stopped");
      return;
    }
    await requestLifecycle(state, command, reason);
    if (command === "stop") {
      await waitForHostStop(directory, reason!);
    }
    console.log(
      command === "stop"
        ? "Host is stopping"
        : `Host is running (PID ${state.pid}, port ${state.port})`,
    );
    return;
  }
  if (command === "busy") {
    const state = readRunning();
    let busy: unknown = 0;
    if (state) {
      // An engine from before this question refuses it; so does one that died.
      busy = await askHost(state, { action: "busy" }).then(
        (answer) => (JSON.parse(answer) as { busy?: unknown }).busy,
        () => undefined,
      );
    }
    if (typeof busy !== "number" || !Number.isInteger(busy) || busy < 0) {
      console.error("The host did not say whether it is busy.");
      process.exitCode = 2;
      return;
    }
    console.log(JSON.stringify({ busy }));
    return;
  }
  if (command === "relay") {
    await runRelay(readRunning(), directory, args[1]);
    return;
  }
  if (command === "connect") {
    const state = readRunning();
    if (!state) throw new Error("Start the host first");
    await runConnect(state, directory, {
      relay: option("relay", "") || undefined,
      join: args.includes("--join") ? option("join", "") : undefined,
      name: option("name", "") || undefined,
      allow: option("allow", "chat,files,edit"),
      json: args.includes("--json"),
    });
    return;
  }
  if (command === "start") {
    const log = openSync(join(directory, "host.log"), "a", 0o600);
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        "serve",
        "--data-dir",
        directory,
        "--port",
        String(port),
        ...(cliPath ? ["--cli-path", cliPath] : []),
        ...(operatorPolicyPath ? ["--operator-policy", operatorPolicyPath] : []),
        ...(openRouterStdin ? ["--openrouter-stdin"] : []),
      ],
      {
        detached: true,
        windowsHide: true,
        stdio: [openRouterStdin ? 0 : "ignore", log, log],
        env: process.env,
      },
    );
    child.unref();
    closeSync(log);
    for (let i = 0; i < (process.platform === "win32" ? 150 : 50); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const state = readRunning();
      if (state && state.pid === child.pid) {
        console.log(
          `Host started on 127.0.0.1:${state.port}. It will continue after this terminal closes.`,
        );
        return;
      }
    }
    throw new Error(`Host did not start. See ${join(directory, "host.log")}`);
  }
  // A serving engine owns the data folder before it opens (and may migrate) the
  // database. A failed update's rollback (remote_bootstrap.sh) puts the old
  // database back only while it can take this same lock.
  const edits = ["pair", "devices", "revoke", "hide", "unhide", "hidden"].includes(command);
  if (command !== "serve" && !edits)
    throw new Error("Unknown command; run with --help");
  const ownsDirectory =
    command === "serve" ? await acquireHostOwner(directory) : undefined;
  // Command-line changes to the database wait out a failed update's restore.
  const maintenance = edits ? holdMaintenanceLock(directory) : undefined;
  let store: HostStore;
  try {
    if (ownsDirectory || maintenance) assertActiveBuild();
    store = new HostStore(join(directory, "host.db"));
  } catch (error) {
    ownsDirectory?.();
    maintenance?.();
    throw error;
  }
  if (maintenance) {
    try {
      if (command === "pair") {
        const device = store.issueDevice(option("name", "Desktop"));
        console.log(
          JSON.stringify(
            { ...device, environmentId: store.environmentId },
            null,
            args.includes("--json") ? undefined : 2,
          ),
        );
      } else if (command === "devices") {
        console.log(JSON.stringify(store.devices(), null, 2));
      } else if (command !== "revoke") {
        const folder = args[1] && !args[1].startsWith("--") ? resolve(args[1]) : undefined;
        const hidden = store.hiddenFolders();
        if (command !== "hidden") {
          if (!folder) throw new Error(`Give a folder to ${command}`);
          if (command === "hide" && !real(folder)) throw new Error("Folder not found");
          if (command === "unhide" && !hidden.includes(folder)) throw new Error("This folder is not hidden");
          store.setHiddenFolders(command === "hide" ? [...hidden, folder] : hidden.filter((path) => path !== folder));
        }
        console.log(JSON.stringify(store.hiddenFolders(), null, 2));
      } else {
        if (!args[1] || args[1].startsWith("--"))
          throw new Error("Provide a device ID to revoke");
        if (!store.removePhone(args[1])) throw new Error("Device not found");
        console.log("Device revoked");
      }
    } finally {
      store.close();
      maintenance();
    }
    return;
  }
  const openRouterKey = openRouterStdin ? readFileSync(0, "utf8") : process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  const releaseOwner = ownsDirectory!;
  const backend = new HostChildBackend(
    {}, directory, (id) => engine?.control.childEnv(id) ?? {}, openRouterKey,
    async () => engine ? engine.secrets.resolve(store.listSecretRefs()) : { env: {}, errors: {} },
  );
  let cleaned = false;
  let stopping = false;
  let stopRequested = false;
  let ready = false;
  let engine: HostEngine | undefined;
  let server: ReturnType<typeof createHostServer> | undefined;
  let relay: RelayLink | undefined;
  let controlServer: Awaited<ReturnType<typeof startControlServer>> | undefined;
  let release = () => {};
  const onSignal = () => {
    stopRequested = true;
    if (ready) {
      void stop();
    }
  };
  const cleanup = () => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
    rmSync(statePath, { force: true });
    store.close();
    releaseOwner();
  };
  const stop = async (reason: StopReason = "stopped") => {
    if (stopping) {
      return;
    }
    stopping = true;
    try {
      relay?.stop();
      server?.close();
      server?.closeAllConnections();
      await controlServer?.close();
      controlServer = undefined;
      await engine?.close(reason);
      await backend.close();
      release();
    } finally {
      // A provider that fails to stop must not turn a clean stop into a crash.
      recordHostStop(directory, reason);
      cleanup();
    }
  };
  // Signals during discovery are honored at the next startup await boundary,
  // before another resource is opened or the running state is published.
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
  try {
    const boot = recordHostBoot(directory);
    configureChildBackend(backend);
    release = await acquireHarnessBridge();
    if (stopRequested) {
      await stop();
      return;
    }
    const available: RemoteProvider[] = [];
    const unavailableProviders: Partial<Record<RemoteProvider, string>> = {};
    for (const provider of REMOTE_PROVIDERS) {
      try {
        await backend.resolve(provider);
        available.push(provider);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        unavailableProviders[provider] = reason;
        console.debug(`[monocode] ${provider} unavailable during discovery: ${reason}`);
      }
      if (stopRequested) {
        await stop();
        return;
      }
    }
    engine = new HostEngine(store, hostProviders, boot, {
      cliPath: cliPath || undefined,
      operatorPolicyPath: operatorPolicyPath || undefined,
      availableProviders: available,
    });
    await engine.control.ready;
    const control = engine.control;
    controlServer = await startControlServer(control.grants, (call, signal) => control.handle(call, signal));
    control.endpoint = controlServer.endpoint;
    console.debug(`[monocode] control listening on ${controlServer.endpoint}`);
    const secret = randomBytes(32).toString("base64url");
    const identity = engineIdentity();
    const runtime = installedBuild && basename(installedBuild);
    const buildId =
      runtime?.startsWith(`${build.version}-`) &&
      /^[0-9a-f]{12}$/.test(runtime.slice(build.version.length + 1))
        ? runtime
        : undefined;
    const options = {
      prewarmModels: true,
      unavailableProviders,
      build: { version: build.version, id: buildId },
      phones: () => relay,
    };
    // Phones and local clients share it: one model list, one set of transfers.
    const rpc = createHostRpc(engine, available, options);
    const link = relay = new RelayLink(store, rpc);
    // A separate local administrative credential cannot be used as a paired
    // client credential, and is never sent to the desktop.
    server = createHostServer(engine, available, (request, response) => {
      if (request.method === "GET" && !request.headers.origin) {
        const proof = identity.proof(request.headers["x-monocode-challenge"]);
        if (proof) {
          response.setHeader("Cache-Control", "no-store");
          response.end(proof);
          return;
        }
      }
      if (
        request.method !== "POST" ||
        request.headers.origin ||
        request.headers.authorization !== `Bearer ${secret}`
      ) {
        response.writeHead(403).end();
        return;
      }
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
        if (body.length > 1024) request.destroy();
      });
      request.on("end", () => {
        try {
          const command = JSON.parse(body) as Record<string, unknown>;
          const { action, reason } = command;
          if (typeof action === "string" && action.startsWith("relay.")) {
            let answer: { result?: unknown; error?: string };
            try {
              answer = { result: answerRelayCommand(link, (secret) => store.phoneCodeUse(secret), command) };
            } catch (error) {
              answer = { error: error instanceof Error ? error.message : String(error) };
            }
            response.end(JSON.stringify(answer));
            return;
          }
          if (action === "busy") {
            // `idleStop` says a stop with `ifIdle` is honoured here, not taken as a plain stop.
            response.end(JSON.stringify({ busy: engine?.busyCount ?? 0, idleStop: true }));
            return;
          }
          if (action !== "status" && action !== "stop") {
            response.writeHead(400).end();
            return;
          }
          const parsedReason = action === "stop" ? parseStopReason(reason) : undefined;
          if (action === "stop" && command.ifIdle === true) {
            // Read too late, the asker has given up and said the engine was left running.
            if (!idleStopInTime(command.before)) {
              response.end(JSON.stringify({ late: true }));
              return;
            }
            // Checked and closed in one step: a turn cannot start in between.
            if (engine && !engine.closeIfIdle()) {
              response.end(JSON.stringify({ busy: engine.busyCount }));
              return;
            }
            response.end(JSON.stringify({ stopping: true }));
            void stop(parsedReason);
            return;
          }
          response.end("{}");
          if (action === "stop") void stop(parsedReason);
        } catch (error) {
          console.error("Invalid host lifecycle request:", error);
          response.writeHead(400).end();
        }
      });
    }, options, rpc);
    const listeningServer = server;
    await new Promise<void>((resolve, reject) => {
      listeningServer.once("error", reject);
      listeningServer.listen(port, "127.0.0.1", resolve);
    });
    if (stopRequested) {
      await stop();
      return;
    }
    writeFileSync(
      statePath,
      JSON.stringify({ pid: process.pid, port, secret, enginePublicKey: identity.publicKey, ...build }),
      { mode: 0o600 },
    );
    ready = true;
    link.reload();
    console.log(
      `MonoCode Host ${store.environmentId} listening on 127.0.0.1:${port}`,
    );
    console.log(
      `Providers: ${available.join(", ") || "none found; install and authenticate a supported provider on this host"}`,
    );
  } catch (error) {
    if (stopRequested) {
      await stop();
      return;
    }
    await controlServer?.close();
    await engine?.close();
    await backend.close();
    cleanup();
    throw error;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
