import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { hostname, homedir } from "node:os";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { version } from "../package.json";
import {
  HOST_PROTOCOL_VERSION,
  isRemoteProvider,
  SESSION_WATCH_MAX_MS,
  type HostChat,
  type HostChats,
  type HostDescriptor,
  type HostModelCatalog,
  type HostProjectClone,
  type RemoteProvider,
  type SessionWatchParams,
} from "../src/features/connections/model/protocol";
import { NotAllowed, PhoneAccess } from "./access";
import type { RelayLink } from "./relay/link";
import { answerPhones } from "./relay/phones";
import { HostEngine } from "./engine";
import { PHONE_RIGHTS, type HostDevice } from "./store";
import { MAX_PUBLISH_BODY } from "../src/features/phoneHub/model/limits";
import { readCliSettings, requireCliSettingKey, writeCliSetting } from "./cli-settings";
import { listAccounts } from "./accounts";
import { isSecretName, isSecretRef } from "./secrets";
import { writeAttachmentChunk, readAttachmentChunk } from "./attachments";
import type { LinkedWorkItem } from "../src/features/sessions/model/session";
import { parseGithubWorkItemUrl } from "../src/features/sessions/model/sessionWorkItem";
import { SyncTransfers } from "./sync-transfer";
import { browseHostDirectories } from "./browse";
import type { SourceLimits } from "./project-sources";
import { TerminalInputFull, TERMINALS_WORK } from "./terminals";
import {
  createHostBranch,
  hostBranches,
  switchHostBranch,
} from "./git-branches";
import {
  createHostWorktree,
  hostWorktrees,
  resolveHostWorktreeAsync,
} from "./git-worktrees";
import {
  createHostPath,
  GitActionError,
  hostFileDiff,
  hostGitAction,
  hostGitIndex,
  hostGitPatch,
  indexHostFiles,
  listHostFiles,
  readHostFile,
  searchHostContent,
  searchHostFiles,
  writeHostFile,
} from "./workspace";
import { changesWorkspace, WorkspaceCommands } from "./workspace-commands";
import { discoverCodexModels } from "../src/integrations/harness/providers/codex/codexCatalog";
import { discoverClaudeModels } from "../src/integrations/harness/providers/claude/claudeCatalog";
import { discoverCursorModels } from "../src/integrations/harness/providers/cursor/cursorCatalog";
import { discoverGrokModels } from "../src/integrations/harness/providers/grok/grokCatalog";
import { discoverOpenCodeModels } from "../src/integrations/harness/providers/opencode/opencodeCatalog";
import { discoverPiModels, discoverOmpModels } from "../src/integrations/harness/providers/pi/piCatalog";
import { discoverFxModels } from "../src/integrations/harness/providers/fx/fxCatalog";
import { discoverHermesModels } from "../src/integrations/harness/providers/hermes/hermesCatalog";
import { discoverAntigravityModels } from "../src/integrations/harness/providers/antigravity/antigravityCatalog";
import { discoverDevinModels } from "../src/integrations/harness/providers/devin/devinCatalog";
import { setHarnessModels, type AgentModel } from "../src/features/sessions/model/models";
import {
  resolveAntigravityBinary,
  resolveClaudeBinary,
  resolveCodexBinary,
  resolveCursorBinary,
  resolveDevinBinary,
  resolveFxBinary,
  resolveGrokBinary,
  resolveHermesBinary,
  resolveOmpBinary,
  resolveOpenCodeBinary,
  resolvePiBinary,
} from "../src/integrations/harness/core/child";

const exec = promisify(execFile);
// Providers also add models server-side, without a CLI update.
const CATALOG_MAX_AGE_MS = 5 * 60_000;
const resolveBinary: Record<RemoteProvider, () => Promise<{ path: string }>> = {
  codex: () => resolveCodexBinary(),
  claude: () => resolveClaudeBinary(),
  cursor: () => resolveCursorBinary(),
  grok: () => resolveGrokBinary(),
  opencode: () => resolveOpenCodeBinary(),
  pi: () => resolvePiBinary(),
  omp: () => resolveOmpBinary(),
  fx: () => resolveFxBinary(),
  hermes: () => resolveHermesBinary(),
  antigravity: () => resolveAntigravityBinary(),
  devin: () => resolveDevinBinary(),
};
// A 1 MiB text file can expand to 6 MiB when JSON escapes control characters.
// Existing files.write sends both the original and replacement contents.
const MAX_BODY = 16 * 1024 * 1024;
/** For how long a phone can ask again for an answer that got lost. It can be in a pocket for most of a day. */
const KEEP_ANSWER_MS = 24 * 3600_000;
const KEEP_ANSWERS = 200;
// Chat command IDs cannot contain a NUL. These receipts use signature for their expiry.
const STEP_PREFIX = "\0step:";
const UNSURE = JSON.stringify({ error: "This may already have been done. Look at the project before trying again" });
const MAX_ANSWER_BYTES = 32 * 1024;
const discoverModels: Record<RemoteProvider, (cwd: string) => Promise<AgentModel[]>> = {
  codex: discoverCodexModels,
  claude: discoverClaudeModels,
  cursor: discoverCursorModels,
  grok: discoverGrokModels,
  opencode: discoverOpenCodeModels,
  pi: discoverPiModels,
  omp: discoverOmpModels,
  fx: discoverFxModels,
  hermes: discoverHermesModels,
  antigravity: discoverAntigravityModels,
  devin: discoverDevinModels,
};

async function body(
  request: IncomingMessage,
): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("Request is too large");
    chunks.push(chunk);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid request");
  const input = value as Record<string, unknown>;
  if (input.method === "node.publish" && size > MAX_PUBLISH_BODY) {
    throw new Error("Node publish is too large (8 MB maximum)");
  }
  return input;
}

/** Identifies each installed provider CLI. An update changes its real path or
 * modification time, which invalidates the catalog the old version reported. */
async function providerBinaries(providers: RemoteProvider[]): Promise<string> {
  const binaries = await Promise.all(
    providers.map(async (provider) => {
      try {
        const file = await realpath((await resolveBinary[provider]()).path);
        return `${file}:${(await stat(file)).mtimeMs}`;
      } catch {
        return "";
      }
    }),
  );
  return binaries.join("\n");
}

const NO_LIMITS: SourceLimits = { hides: () => false, hidesRepo: () => false };

type HostRpcOptions = {
  prewarmModels?: boolean;
  unavailableProviders?: Partial<Record<RemoteProvider, string>>;
  build?: HostDescriptor["build"];
  /** This machine's connection to its phones. */
  phones?: () => RelayLink | undefined;
};
/** Who is asking. It is looked up again while a request runs, because the
 * device may be revoked in the meantime. */
export type HostCaller = { device(): HostDevice | undefined };
/** Answers one request, whichever way it came in: local HTTP or the relay. */
export type HostRpc = (
  input: Record<string, unknown>,
  caller: HostCaller,
  signal: AbortSignal,
) => Promise<{ status: number; body: string }>;

export function createHostRpc(
  engine: HostEngine,
  providers: RemoteProvider[],
  options: HostRpcOptions = {},
): HostRpc {
  const catalogs = new Map<
    string,
    { binaries: string; probed: number; catalog: Promise<HostModelCatalog> }
  >();
  const transfers = new SyncTransfers();
  const workspace = new WorkspaceCommands(
    engine.store,
    (projectId, action, folder) => engine.withIdleProject(projectId, action, folder),
  );
  // A project's models can differ (project-local extensions), so the stored
  // list is kept per folder as well as per harness.
  const cacheKey = (harness: RemoteProvider, cwd: string) => `modelcache:${harness}:${cwd}`;
  const keepModels = (harness: RemoteProvider, cwd: string, discovered: unknown[]) => {
    try {
      engine.store.db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)")
        .run(cacheKey(harness, cwd), JSON.stringify({ at: Date.now(), models: discovered }));
    } catch {
      // The list is only a head start; a store hiccup must not fail discovery.
    }
  };
  const models = async (projectId?: unknown) => {
    const cwd =
      typeof projectId === "string"
        ? engine.store.project(projectId).cwd
        : homedir();
    const binaries = await providerBinaries(providers);
    const cached = catalogs.get(cwd);
    let catalog =
      cached?.binaries === binaries &&
      Date.now() - cached.probed < CATALOG_MAX_AGE_MS
        ? cached.catalog
        : undefined;
    if (!catalog) {
      catalog = (async () => {
        const result: HostModelCatalog = { models: {}, errors: { ...options.unavailableProviders } };
        await Promise.all(
          providers.map(async (provider) => {
            try {
              const discovered = await discoverModels[provider](cwd);
              result.models[provider] = discovered;
              if (discovered.length) {
                setHarnessModels(provider, discovered);
                keepModels(provider, cwd, discovered);
              }
            } catch (error) {
              result.errors[provider] =
                error instanceof Error ? error.message : String(error);
            }
          }),
        );
        return result;
      })().then(
        (result) => {
          if (
            providers.some((provider) => result.errors[provider] !== undefined) &&
            catalogs.get(cwd)?.catalog === catalog
          )
            catalogs.delete(cwd);
          return result;
        },
        (error) => {
          if (catalogs.get(cwd)?.catalog === catalog) catalogs.delete(cwd);
          throw error;
        },
      );
      catalogs.set(cwd, { binaries, probed: Date.now(), catalog });
    }
    return catalog;
  };
  // One harness only (the `monocode` CLI picking a default model): the last
  // list kept in the store (shown at once, refreshed in the background when
  // old), else probe just that provider. It never waits on a full discovery,
  // which could be slowed by an unrelated provider.
  const refreshing = new Set<string>();
  const discoverOne = async (cwd: string, harness: RemoteProvider) => {
    const discovered = await discoverModels[harness](cwd);
    if (discovered.length) {
      setHarnessModels(harness, discovered);
      keepModels(harness, cwd, discovered);
    }
    return discovered;
  };
  const storedModels = (harness: RemoteProvider, cwd: string) => {
    try {
      const row = engine.store.db.prepare("SELECT value FROM metadata WHERE key=?")
        .get(cacheKey(harness, cwd));
      const entry = row ? JSON.parse(String(row.value)) : undefined;
      return Array.isArray(entry?.models) && entry.models.length && typeof entry.at === "number"
        ? entry as { at: number; models: HostModelCatalog["models"][RemoteProvider] & unknown[] }
        : undefined;
    } catch {
      return undefined;
    }
  };
  const harnessModels = async (projectId: unknown, harness: RemoteProvider) => {
    const unavailable = options.unavailableProviders?.[harness];
    if (unavailable !== undefined) {
      return { models: {}, errors: { [harness]: unavailable } } as HostModelCatalog;
    }
    const cwd =
      typeof projectId === "string"
        ? engine.store.project(projectId).cwd
        : homedir();
    const stored = storedModels(harness, cwd);
    if (stored) {
      const refreshKey = cacheKey(harness, cwd);
      if (Date.now() - stored.at >= CATALOG_MAX_AGE_MS && !refreshing.has(refreshKey)) {
        refreshing.add(refreshKey);
        void discoverOne(cwd, harness).catch(() => {}).finally(() => refreshing.delete(refreshKey));
      }
      return { models: { [harness]: stored.models }, errors: {} } as HostModelCatalog;
    }
    const result: HostModelCatalog = { models: {}, errors: {} };
    try {
      result.models[harness] = await discoverOne(cwd, harness);
    } catch (error) {
      result.errors[harness] = error instanceof Error ? error.message : String(error);
    }
    return result;
  };
  // Background runs pick workers and reviewers without the window asking first.
  engine.control.catalog = () => models();
  // The headless engine has no window asking for models, so a first CLI start
  // would wait for discovery. Look once, in the background, as the app does.
  // Per project folder, for the first few, since a list is kept per folder.
  if (options.prewarmModels) {
    setTimeout(() => void (async () => {
      let left = 8;
      for (const project of engine.store.projects()) {
        // Nothing can start in a folder that is gone, so asking there only fails.
        if (!(await stat(project.cwd).then((found) => found.isDirectory(), () => false))) continue;
        await models(project.id).catch(() => {});
        if (--left === 0) break;
      }
    })(), 0).unref?.();
  }
  /** A phone knows this machine by the name in its code. */
  const nameFor = (device: HostDevice) =>
    (device.rights && options.phones?.()?.status().name) || hostname();
  /** This machine's projects and the mirrored ones, as this caller sees them. */
  const projectRows = async (device: HostDevice) => {
    const machine = {
      id: engine.store.environmentId, name: nameFor(device), online: true, lastSeenAt: Date.now(),
    };
    // This computer's own window doesn't need its chats back; a phone does.
    const phone = !!device.rights;
    return [
      ...(phone ? await engine.phoneProjects() : engine.store.projects()),
      ...(phone ? engine.store.windowProjects().filter(({ id }) => engine.mirror.windowSummaries(id).length) : []),
    ].map((project) => ({ ...project, machine })).concat(engine.mirror.projects(phone));
  };
  /** Slow steps by the id their asker gave them. One whose answer got lost is asked for again, and must not run twice.
   * `about` is part of it, so an id can't bring back the answer of another request. */
  const steps = new Map<string, { device: string; expires: number; answer: Promise<unknown> }>();
  let nextSweep = 0;
  const born = Date.now();
  const once = (
    { id: device, rights }: HostDevice, about: unknown[], id: unknown, run: () => Promise<unknown>,
    /** Whether an answer from before a restart says something that isn't so any more. Then the step runs again. */
    stale: (result: unknown) => boolean = () => false,
  ): Promise<unknown> => {
    const durable = about[0] !== "terminal.open";
    const start = () => run().catch((error) => {
      if (!durable || !(error instanceof Error)) throw error;
      // A partial error could lose the path that tells trimError to hide it.
      const message = rights && error instanceof GitActionError ? error.output : error.message;
      if (Buffer.byteLength(JSON.stringify({ error: message })) > MAX_ANSWER_BYTES) {
        throw new Error("This didn't work. The computer can show why");
      }
      // A sliced or trimmed string can keep all of Git's output alive in the cache.
      if (error instanceof GitActionError) throw new Error(Buffer.from(message, "utf16le").toString("utf16le"));
      throw error;
    });
    if (id === undefined) return rights ? start() : run();
    if (typeof id !== "string" || !id || id.length > 64) throw new Error("Invalid request");
    const key = STEP_PREFIX + createHash("sha256").update(JSON.stringify([device, ...about, id])).digest("hex");
    const now = Date.now();
    const known = steps.get(key);
    if (known && known.expires > now) return known.answer;
    const { db } = engine.store;
    const until = now + KEEP_ANSWER_MS;
    if (durable) {
      // Sweep on demand so no timer holds on to a stopped engine.
      if (now >= nextSweep) {
        db.prepare("DELETE FROM receipts WHERE id >= ? AND id < ? AND CAST(signature AS INTEGER) <= ?")
          .run(STEP_PREFIX, STEP_PREFIX + "\uffff", now);
        nextSweep = now + 3600_000;
      }
      // Claim the step before it can change anything. Only an expired claim can be replaced.
      const claimed = db.prepare(`INSERT INTO receipts VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET signature=excluded.signature, receipt=excluded.receipt
        WHERE CAST(signature AS INTEGER) <= ?`).run(key, until, UNSURE, now);
      if (!claimed.changes) {
        const row = db.prepare("SELECT signature, receipt FROM receipts WHERE id=?").get(key)!;
        const saved = JSON.parse(String(row.receipt));
        if (saved.error !== undefined) throw new Error(saved.error);
        const before = Number(row.signature) - KEEP_ANSWER_MS < born;
        if (!before || !stale(saved.result)) return Promise.resolve(saved.result);
        db.prepare("UPDATE receipts SET signature=?, receipt=? WHERE id=?").run(until, UNSURE, key);
      }
    }
    const step = { device, expires: Infinity, answer: start() };
    steps.set(key, step);
    const over = (answer: { result: unknown } | { error: string }) => {
      const finished = Date.now();
      step.expires = finished + KEEP_ANSWER_MS;
      if (durable) {
        try {
          const text = JSON.stringify(answer);
          db.prepare("UPDATE receipts SET signature=?, receipt=? WHERE id=? AND signature=?")
            .run(step.expires, Buffer.byteLength(text) <= MAX_ANSWER_BYTES ? text : UNSURE, key, until);
        } catch {
          // The first receipt still prevents a retry from repeating the action.
        }
      }
      const old: string[] = [];
      for (const [key, one] of steps) {
        if (one.expires <= finished) steps.delete(key);
        else if (one.device === device && one.expires !== Infinity) old.push(key);
      }
      for (const key of old.slice(0, -KEEP_ANSWERS)) steps.delete(key);
    };
    step.answer.then((result) => over({ result }), (error) => over({
      error: error instanceof Error ? error.message : "Host request failed",
    }));
    return step.answer;
  };

  const dispatch = async (
    method: unknown,
    params: Record<string, unknown>,
    device: HostDevice,
    caller: HostCaller,
    signal: AbortSignal,
    access?: PhoneAccess,
    /** The same, with what changed since the request came in. */
    current: () => PhoneAccess | undefined = () => access,
  ): Promise<unknown> => {
    let result: unknown;
    switch (method) {
      case "secrets.list":
        result = engine.store.listSecretRefs();
        break;
      case "secrets.set":
      case "secrets.remove": {
        if (!isSecretName(params.name)) throw new Error("Invalid or reserved secret name");
        if (method === "secrets.set") {
          if (!isSecretRef(params.ref)) throw new Error("Invalid 1Password reference");
          engine.store.setSecretRef(params.name, params.ref);
        } else {
          engine.store.removeSecretRef(params.name);
        }
        engine.secrets.clear();
        result = { ok: true };
        break;
      }
      case "secrets.check":
        result = await engine.secrets.check(engine.store.listSecretRefs());
        break;
      case "sync.get":
      case "sync.put": {
        const { name, body, baseRev } = params;
        if (typeof name !== "string" || !/^[a-z0-9-]{1,40}$/.test(name)) {
          throw new Error("Invalid sync document name");
        }
        if (method === "sync.get") {
          result = engine.store.syncGet(name);
          break;
        }
        if (typeof baseRev !== "number" || !Number.isSafeInteger(baseRev) || baseRev < 0) {
          throw new Error("Invalid sync revision");
        }
        if (typeof body !== "string" || Buffer.byteLength(body) > 2 * 1024 * 1024) {
          throw new Error("Sync document must be JSON text up to 2 MB");
        }
        try {
          JSON.parse(body);
        } catch {
          throw new Error("Invalid sync document JSON");
        }
        result = engine.store.syncPut(name, body, baseRev, device.id);
        break;
      }
      case "environment.describe":
        result = {
          protocolVersion: HOST_PROTOCOL_VERSION,
          environmentId: engine.store.environmentId,
          name: nameFor(device),
          platform: process.platform,
          build: options.build ?? { version },
          boot: engine.boot,
          // Older clients validate this list against Codex and Claude only.
          providers: providers.filter((provider) =>
            Array.isArray(params.supportedProviders)
              ? params.supportedProviders.includes(provider)
              : provider === "codex" || provider === "claude"
          ),
          capabilities: [
            "sessions",
            "accounts",
            "secrets",
            "sessions.watch",
            "chats.list",
            "projects.browse",
            "projects.origin",
            "settings",
            "models.list",
            "approvals",
            "questions",
            "diff",
            "git.branches",
            "git.switch",
            "git.createBranch",
            "git.worktrees",
            "git.worktreeCreate",
            "files.read",
            "files.list",
            "files.index",
            "workspace.run",
            "files.search",
            "files.searchContent",
            "files.create",
            "files.write",
            "git.index",
            "git.fileDiff",
            "git.patch",
            "git.action",
            "attachments.upload",
            "attachments.read",
            "sessions.draft",
            "sessions.plan",
            "sessions.queue",
            // Leads call back through the app's CLI, so only an engine
            // started with --cli-path (the app's own) can run them.
            ...(engine.control.options.cliPath ? ["sessions.orchestrate"] : []),
            ...(options.phones ? ["phones"] : []),
            "projects.clone",
            ...(TERMINALS_WORK ? ["terminal"] : []),
          ],
        };
        break;
      case "accounts.list": {
        try {
          result = listAccounts(engine.store.directory).map(({ id, provider, label }) => ({ id, provider, label }));
        } catch (error) {
          console.error("Could not list host accounts:", error);
          throw new Error("Could not read accounts.json on this host; check its format and permissions");
        }
        break;
      }
      // Any full device may publish: pairings have no trusted device role.
      case "node.publish":
        result = await engine.publish(params);
        break;
      case "node.ack":
        result = engine.mirror.ack(params);
        break;
      case "projects.list":
        result = await projectRows(device);
        break;
      case "projects.icon": {
        const { projectId, icon } = params;
        if (typeof projectId !== "string" || typeof icon !== "string" || !/^[0-9a-f]{64}$/.test(icon))
          throw new Error("Invalid request");
        const cwd = !projectId.startsWith("node:") && device.rights ? engine.store.project(projectId).cwd : undefined;
        const answer = engine.mirror.icon(projectId, icon, cwd);
        // `trim` needs the folders to decide what a phone may have, and takes them out.
        result = device.rights ? answer : { data: answer.data };
        break;
      }
      case "chats.list": {
        const known = (params.known === undefined ? {} : params.known) as Record<string, number>;
        if (!known || typeof known !== "object" || Array.isArray(known) || Object.keys(known).length > 500 ||
          Object.entries(known).some(([id, revision]) =>
            !id || id.length > 128 || !Number.isSafeInteger(revision) || revision < -1)) {
          throw new Error("Invalid request");
        }
        // Read before the rows, so a change in between is seen by the next watch.
        const position = engine.listPosition();
        const projects = await projectRows(device);
        const shown = new Set(projects.map(project => project.id));
        // Before the cut, so hidden chats don't take the place of others.
        const sees = (id: string, projectId: string) => !access || (shown.has(projectId) && access.sees(id));
        const rows = [
          ...engine.store.recentSummaries(100, sees),
          ...engine.mirror.recentSummaries(!!device.rights).filter(({ id, projectId }) => sees(id, projectId)),
        ].sort((a, b) => Number(!!b.needsInput) - Number(!!a.needsInput) || b.updatedAt - a.updatedAt)
          .slice(0, 100);
        result = {
          ...position,
          projects: projects.map(({ id, name, cwd, machine }) =>
            ({ id, name, cwd, machine: { id: machine.id, name: machine.name, online: machine.online } })),
          ids: rows.map(({ id }) => id),
          chats: rows.filter(({ id, revision }) => known[id] !== revision).map((row): HostChat => ({
            id: row.id,
            projectId: row.projectId,
            title: row.title,
            harness: row.harness,
            model: row.model,
            status: row.status,
            revision: row.revision,
            runId: row.runId,
            updatedAt: row.updatedAt,
            pinned: row.pinned,
            needsInput: row.needsInput,
            draft: row.draft,
            runtimeMode: row.runtimeMode,
            line: row.line,
            request: row.request,
          })),
          ...(device.rights && options.phones?.()?.offers.links(device.id).length ? { offers: true as const } : {}),
          rights: [...device.rights ?? PHONE_RIGHTS],
        } satisfies HostChats;
        break;
      }
      case "phones.get":
      case "phones.setup":
      case "phones.code":
      case "phones.used":
      case "phones.cancel":
      case "phones.remove":
      case "phones.allow":
      case "phones.offer":
      case "phones.checked":
      case "phones.removed":
      case "phones.hide":
        result = answerPhones(engine.store, options.phones?.(), method, params);
        if (method === "phones.remove" || method === "phones.allow" || method === "phones.hide") engine.endUnallowed();
        if (method === "phones.hide" || method === "phones.offer" || method === "phones.allow") engine.listsChanged();
        break;
      case "phones.machines": {
        const offers = options.phones?.()?.offers;
        if (!device.rights || !offers) throw new Error("This is only for phones");
        if (params.have !== undefined) offers.took(device.id, params.have);
        result = { links: offers.links(device.id) };
        break;
      }
      case "projects.browse":
        result = await browseHostDirectories(params.path);
        break;
      case "projects.open":
        if (params.origin !== undefined && params.origin !== "cli") {
          throw new Error("Invalid project origin");
        }
        result = await engine.openProject(String(params.cwd ?? ""), params.origin);
        break;
      case "projects.sources":
        result = await engine.sources.sources(
          [...engine.store.projects(), ...engine.store.windowProjects()].map(({ cwd }) => cwd), () => current() ?? NO_LIMITS);
        break;
      case "projects.clone":
        result = await once(device, [method, params.projectId], params.commandId, () => engine.sources.clone(
          device.id, { from: params.from, folder: params.folder, name: params.name }, access ?? NO_LIMITS),
        // A copy ends with the engine, and what it had is removed.
        (result) => {
          const { state, id } = result as HostProjectClone;
          return state === "running" && !engine.sources.copying(id);
        });
        break;
      case "projects.clones":
        result = engine.sources.clones(device.id);
        break;
      case "projects.cloneStop":
        await engine.sources.stop(device.id, params.id);
        result = engine.sources.clones(device.id);
        break;
      case "projects.create":
        result = await once(device, [method, params.projectId], params.commandId, () => engine.sources.create(
          { folder: params.folder, name: params.name }, access ?? NO_LIMITS));
        break;
      case "terminal.open": {
        const project = engine.store.project(String(params.projectId ?? ""));
        result = await once(device, [method, params.projectId], params.commandId, async () => {
          const cwd = await resolveHostWorktreeAsync(project.cwd, params.cwd);
          return engine.terminals.open(
            device.id, { projectId: project.id, cwd }, params.cols, params.rows, params.reuse === true);
        });
        break;
      }
      case "terminal.list":
        result = engine.terminals.list(device.id);
        break;
      case "terminal.read":
      case "terminal.write":
      case "terminal.resize":
      case "terminal.close": {
        // Its folder may have been hidden since, or while a read waits.
        const { cwd } = engine.terminals.find(device.id, params.id);
        if (access?.hides(cwd)) {
          engine.terminals.close(device.id, params.id);
          throw new Error("This terminal is closed");
        }
        if (method === "terminal.read") {
          const news = await engine.terminals.read(device.id, params.id, params.from, params.timeoutMs, signal);
          result = current()?.hides(cwd) ? { data: "", next: Number(params.from), ended: true } : news;
          break;
        }
        if (method === "terminal.write") {
          engine.terminals.write(device.id, params.id, params.data, params.writer, params.seq);
        } else if (method === "terminal.resize") {
          await engine.terminals.resize(device.id, params.id, params.cols, params.rows);
        } else {
          engine.terminals.close(device.id, params.id);
        }
        result = {};
        break;
      }
      case "settings.get": {
        const settings = readCliSettings(engine.store);
        if (params.key === undefined) {
          result = settings;
        } else {
          const key = requireCliSettingKey(params.key);
          result = { key, value: settings[key] };
        }
        break;
      }
      case "settings.set": {
        const key = requireCliSettingKey(params.key);
        result = { key, value: writeCliSetting(engine.store, key, params.value) };
        break;
      }
      case "models.list":
        if (params.harness !== undefined) {
          if (!isRemoteProvider(params.harness) ||
            (!providers.includes(params.harness) && options.unavailableProviders?.[params.harness] === undefined))
            throw new Error("Unknown harness for models.list");
          result = await harnessModels(params.projectId, params.harness as RemoteProvider);
        } else {
          result = await models(params.projectId);
        }
        break;
      case "sessions.list": {
        const projectId = String(params.projectId ?? "");
        if (projectId.startsWith("node:")) {
          result = engine.mirror.summaries(projectId);
          break;
        }
        const project = engine.store.project(projectId);
        const summaries = engine.store.summaries(projectId);
        const paths = [...new Set(summaries.map((session) => session.cwd ?? project.cwd))];
        const branches = new Map(await Promise.all(paths.map(async (cwd) => {
          const branch = await exec("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
            cwd, timeout: 2_000,
          }).then(({ stdout }) => stdout.trim()).catch(() => "");
          return [cwd, branch] as const;
        })));
        const own = summaries.map((session) => ({
          ...session,
          repo: project.name,
          branch: branches.get(session.cwd ?? project.cwd) || undefined,
          worktreeCwd: session.cwd && session.cwd !== project.cwd
            ? session.cwd : undefined,
        }));
        result = device.rights
          ? [...own, ...engine.mirror.windowSummaries(projectId).map((session) => ({ ...session, repo: project.name }))]
            .sort((a, b) => b.updatedAt - a.updatedAt)
          : own;
        break;
      }
      case "sessions.update": {
        const sessionId = String(params.sessionId ?? "");
        const current = engine.store.session(sessionId);
        if (current.projectId !== params.projectId)
          throw new Error("Session does not belong to this project");
        const patch: { title?: string; archived?: boolean; pinned?: boolean; linkedWorkItem?: LinkedWorkItem | null } = {};
        if (params.title !== undefined) {
          if (typeof params.title !== "string") throw new Error("Invalid session title");
          patch.title = params.title;
        }
        if (params.archived !== undefined) {
          if (typeof params.archived !== "boolean") throw new Error("Invalid archive value");
          patch.archived = params.archived;
        }
        if (params.pinned !== undefined) {
          if (typeof params.pinned !== "boolean") throw new Error("Invalid pin value");
          patch.pinned = params.pinned;
        }
        if (params.linkedWorkItem !== undefined) {
          const item = params.linkedWorkItem;
          const parsed = item && typeof item === "object" && !Array.isArray(item)
            ? parseGithubWorkItemUrl(String((item as LinkedWorkItem).url ?? ""))
            : null;
          if (item !== null && (
            typeof item !== "object" || Array.isArray(item) ||
            !parsed ||
            parsed.kind !== (item as LinkedWorkItem).kind ||
            parsed.repo !== (item as LinkedWorkItem).repo ||
            parsed.number !== (item as LinkedWorkItem).number ||
            parsed.url !== (item as LinkedWorkItem).url
          )) throw new Error("Invalid linked work item");
          patch.linkedWorkItem = item as LinkedWorkItem | null;
        }
        if (Object.keys(patch).length === 0) throw new Error("No session changes supplied");
        result = engine.updateSession(sessionId, patch);
        break;
      }
      case "sessions.delete": {
        const sessionId = String(params.sessionId ?? "");
        const current = engine.store.session(sessionId);
        if (current.projectId !== params.projectId)
          throw new Error("Session does not belong to this project");
        engine.deleteSession(sessionId);
        result = { deleted: true };
        break;
      }
      case "sessions.sync": {
        const sessionId = String(params.sessionId ?? "");
        const revision = Number.isSafeInteger(params.revision) ? Number(params.revision) : undefined;
        result = transfers.respond(
          sessionId,
          sessionId.startsWith("node:")
            ? engine.mirror.sync(sessionId, revision)
            : engine.store.sync(sessionId, revision),
          sessionId.startsWith("node:") ? engine.mirror.folders({ sessionId }) : engine.store.sessionPlace(sessionId),
        );
        break;
      }
      case "node.commands":
        result = await engine.mirror.commands(params, signal, () => !!caller.device());
        break;
      case "sessions.watch":
        result = await engine.watch(params as SessionWatchParams, signal);
        break;
      case "sessions.syncChunk":
        result = transfers.chunk(
          String(params.sessionId ?? ""),
          String(params.transfer ?? ""),
          Number(params.offset),
          (folder) => !!access?.hides(folder),
        );
        break;
      case "sessions.get": {
        const value = engine.store.session(String(params.sessionId ?? ""));
        result = value.revision === params.revision ? null : value;
        break;
      }
      case "events.read": {
        if (!Number.isSafeInteger(params.after) || Number(params.after) < 0)
          throw new Error("Invalid event cursor");
        result = engine.store.events(
          String(params.sessionId ?? ""),
          Number(params.after),
        );
        break;
      }
      case "commands.dispatch":
        if ((typeof params.sessionId === "string" && params.sessionId.startsWith("node:")) ||
          (params.type === "create" && typeof params.projectId === "string" && params.projectId.startsWith("node:"))) {
          result = await engine.mirror.dispatch(params, () => {
            try {
              const now = caller.device();
              if (!now) return false;
              if (now.rights) {
                // A link may lead somewhere else even when the list of hidden folders hasn't changed.
                new PhoneAccess(engine.store, engine.mirror, now.rights).check("commands.dispatch", params);
              }
              return true;
            } catch {
              return false;
            }
          });
          break;
        }
        // A new chat may only use a harness this host found at startup;
        // others would start and fail at once (seen in the s7 smoke run).
        if (
          params.type === "create" &&
          !providers.includes(params.harness as RemoteProvider)
        )
          throw new Error(
            `${String(params.harness)} is not available on this host; choose ${providers.join(" or ") || "another harness"}`,
          );
        result = engine.command(params);
        break;
      case "attachments.upload":
        result = writeAttachmentChunk(engine.store, params);
        break;
      case "attachments.read":
        result = readAttachmentChunk(engine.store, params);
        break;
      case "devices.revokeSelf":
        // Only the caller's own credential. Sessions and other devices
        // are unaffected; the host keeps running. A phone that leaves this
        // machine keeps the others it is on: only `phones.remove` ends those.
        result = { revoked: engine.store.revokeDevice(device.id) };
        engine.endUnallowed();
        break;
      case "git.diff": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        const diff = await exec(
          "git",
          [
            "-c",
            "core.pager=cat",
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "HEAD",
            "--",
          ],
          {
            cwd: await resolveHostWorktreeAsync(project.cwd, params.cwd),
            timeout: 10_000,
            maxBuffer: 2 * 1024 * 1024,
          },
        );
        result = diff.stdout;
        break;
      }
      case "git.branches": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        result = await hostBranches(
          await resolveHostWorktreeAsync(project.cwd, params.cwd),
        );
        break;
      }
      case "git.switch": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        const cwd = await resolveHostWorktreeAsync(project.cwd, params.cwd);
        result = await engine.withIdleProject(project.id, () =>
          switchHostBranch(cwd, params.branch, params.remote),
          cwd,
        );
        break;
      }
      case "git.createBranch": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        const cwd = await resolveHostWorktreeAsync(project.cwd, params.cwd);
        result = await engine.withIdleProject(project.id, () =>
          createHostBranch(cwd, params.branch),
          cwd,
        );
        break;
      }
      case "git.worktrees": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        result = await hostWorktrees(project.cwd);
        break;
      }
      case "git.worktreeCreate": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        const cwd = await resolveHostWorktreeAsync(project.cwd, params.cwd);
        result = await engine.withIdleProject(project.id, () =>
          createHostWorktree(
            project.cwd,
            params.branch,
            params.base,
            params.existing,
            cwd,
          ),
        );
        workspace.invalidateRoots();
        break;
      }
      case "files.read": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        result = await readHostFile(
          await resolveHostWorktreeAsync(project.cwd, params.cwd),
          params.path,
        );
        break;
      }
      case "files.list": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        result = await listHostFiles(
          await resolveHostWorktreeAsync(project.cwd, params.cwd),
          params.path,
        );
        break;
      }
      case "files.index": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        result = await indexHostFiles(
          await resolveHostWorktreeAsync(project.cwd, params.cwd),
        );
        break;
      }
      case "workspace.run":
        // What changes files or a repository is work an update waits for.
        result = (await (changesWorkspace(params.command)
          ? engine.whileBusy(() => workspace.run(params.command, params.args))
          : workspace.run(params.command, params.args))) ?? null;
        break;
      case "files.search": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        result = await searchHostFiles(
          await resolveHostWorktreeAsync(project.cwd, params.cwd),
          params.query,
        );
        break;
      }
      case "files.searchContent": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        result = await searchHostContent(
          await resolveHostWorktreeAsync(project.cwd, params.cwd),
          params,
        );
        break;
      }
      case "files.create": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        result = await engine.whileBusy(async () => createHostPath(
          await resolveHostWorktreeAsync(project.cwd, params.cwd),
          params.parent,
          params.name,
          params.isDir,
        ));
        break;
      }
      case "files.write": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        // A stop half way through would leave a cut-off file.
        result =
          (await engine.whileBusy(async () => writeHostFile(
            await resolveHostWorktreeAsync(project.cwd, params.cwd),
            params.path,
            params.expected,
            params.content,
          ))) ?? null;
        break;
      }
      case "git.index": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        result = await hostGitIndex(
          await resolveHostWorktreeAsync(project.cwd, params.cwd),
        );
        break;
      }
      case "git.fileDiff": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        result = await hostFileDiff(
          await resolveHostWorktreeAsync(project.cwd, params.cwd),
          params.path,
          params.staged === true,
        );
        break;
      }
      case "git.patch": {
        const project = engine.store.project(String(params.projectId ?? ""));
        result = await hostGitPatch(await resolveHostWorktreeAsync(project.cwd, params.cwd), params.path);
        break;
      }
      case "git.action": {
        const project = engine.store.project(
          String(params.projectId ?? ""),
        );
        const act = (cwd: string) => hostGitAction(cwd, params.action, params.path, params.message,
          params.action === "commitAll" ? params.stamp : params.content);
        // These two leave the folder as it is, so nobody has to wait for them.
        const shares = params.action === "push" || params.action === "createPr";
        result = await once(device, [method, params.projectId], params.commandId, async () => {
          const cwd = await resolveHostWorktreeAsync(project.cwd, params.cwd);
          return (await (shares
            ? engine.whileBusy(() => act(cwd))
            : engine.withIdleProject(project.id, () => act(cwd), cwd))) ?? null;
        });
        break;
      }
      default:
        throw new Error("Unsupported host method");
    }
    return result;
  };
  return async (input, caller, signal) => {
    const refused = { status: 401, body: JSON.stringify({ error: "Device credential is invalid or revoked" }) };
    const device = caller.device();
    if (!device) return refused;
    let access: PhoneAccess | undefined;
    const limits = (rights: HostDevice["rights"]) => JSON.stringify([rights, engine.store.hiddenFolders()]);
    let known = device.rights && limits(device.rights);
    /** What the phone may see now. It can change while its request runs, for 25 seconds in a watch. */
    const current = () => {
      const rights = access && caller.device()?.rights;
      const now = rights && limits(rights);
      if (now && now !== known) {
        known = now;
        access = new PhoneAccess(engine.store, engine.mirror, rights);
      }
      return access;
    };
    try {
      if (input.version !== HOST_PROTOCOL_VERSION)
        throw new Error("Incompatible protocol version");
      if (
        input.method !== "environment.describe" &&
        input.environmentId !== engine.store.environmentId
      )
        throw new Error(
          "Host identity changed; reconnect this machine explicitly",
        );
      let params =
        input.params &&
        typeof input.params === "object" &&
        !Array.isArray(input.params)
          ? (input.params as Record<string, unknown>)
          : {};
      const asked = params;
      // The methods turn these into text, so a list with one id would slip past the checks.
      for (const id of [params.projectId, params.sessionId]) {
        if (id != null && typeof id !== "string") throw new Error("Invalid request");
      }
      if (device.rights) {
        access = new PhoneAccess(engine.store, engine.mirror, device.rights);
        params = access.check(input.method, params);
      } else if (engine.mirror.isHere(params.projectId) || engine.mirror.isHere(params.sessionId)) {
        throw new Error("Not found on this machine");
      }
      const before = access;
      let result = await dispatch(input.method, params, device, caller, signal, access, current);
      if (access) {
        const now = caller.device();
        if (input.method !== "devices.revokeSelf" && !now) return refused;
        if (current() !== before) access.check(input.method, asked);
        result = access.trim(input.method, result);
      }
      return { status: 200, body: JSON.stringify({ result }) };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Host request failed";
      return {
        status: error instanceof NotAllowed ? 403 : error instanceof TerminalInputFull ? 503 : 400,
        body: JSON.stringify({ error: current()?.trimError(message) ?? message }),
      };
    }
  };
}

export function createHostServer(
  engine: HostEngine,
  providers: RemoteProvider[],
  lifecycle?: (request: IncomingMessage, response: ServerResponse) => void,
  options: HostRpcOptions = {},
  rpc = createHostRpc(engine, providers, options),
) {
  return createServer(
    // requestTimeout bounds request input; keepAliveTimeout applies only after
    // a response. Neither should cut short an active 25-second watch response.
    { requestTimeout: SESSION_WATCH_MAX_MS + 10_000, headersTimeout: 10_000,
      keepAliveTimeout: 5_000, maxHeaderSize: 8192 },
    async (request, response) => {
      if (request.url === "/lifecycle" && lifecycle) {
        lifecycle(request, response);
        return;
      }
      // IncomingMessage.close also fires when its body finishes normally.
      // ServerResponse.close tracks the lifetime of this response/socket.
      const controller = new AbortController();
      response.once("close", () => controller.abort());
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      try {
        // Desktop native HTTP supplies credentials. This endpoint intentionally
        // accepts no browser origin and provides no permissive CORS escape hatch.
        if (
          request.headers.origin ||
          request.method !== "POST" ||
          request.url !== "/rpc"
        ) {
          response
            .writeHead(403)
            .end(
              JSON.stringify({ error: "Unsupported request origin or route" }),
            );
          return;
        }
        const token = request.headers.authorization?.match(
          /^Bearer ([A-Za-z0-9_-]{43})$/,
        )?.[1];
        const caller = { device: () => (token ? engine.store.deviceOf(token) : undefined) };
        if (!caller.device()) {
          response.writeHead(401).end(
            JSON.stringify({
              error: "Device credential is invalid or revoked",
            }),
          );
          return;
        }
        const { status, body: answer } = await rpc(await body(request), caller, controller.signal);
        if (!response.destroyed) response.writeHead(status).end(answer);
      } catch (error) {
        if (!response.destroyed)
          response.writeHead(400).end(
            JSON.stringify({
              error:
                error instanceof Error ? error.message : "Host request failed",
            }),
          );
      }
    },
  );
}
