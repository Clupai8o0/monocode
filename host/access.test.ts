import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { PHONE_NEEDS } from "./access";
import { HostEngine } from "./engine";
import { createHostRpc } from "./server";
import { HostStore, PHONE_RIGHTS, type PhoneRight } from "./store";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function setup() {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "monocode-access-")));
  const store = new HostStore(join(directory, "host.db"));
  const engine = new HostEngine(store, {
    codex: { send: async () => {}, stop: async () => {}, cancel: async () => {}, bind() {}, approve() {}, answer() {} },
  });
  const rpc = createHostRpc(engine, ["codex"]);
  cleanups.push(async () => {
    await engine.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const folder = (...parts: string[]) => {
    const path = join(directory, ...parts);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const repo = (...parts: string[]) => {
    const path = folder(...parts);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: path });
    git("init", "-q");
    writeFileSync(join(path, "note.txt"), "hello");
    git("add", ".");
    git("commit", "-qm", "first");
    return { path, git };
  };
  const phone = (rights: readonly PhoneRight[] = PHONE_RIGHTS, name = "Phone") => {
    const key = `key-${Math.random()}`;
    const device = store.usePhoneCode(store.addPhoneCode(rights).secret, key, name)!;
    const call = async (method: string, params: unknown = {}) => {
      const answer = await rpc(
        { version: 1, environmentId: store.environmentId, method, params },
        { device: () => store.phone({ key }) },
        new AbortController().signal,
      );
      return { status: answer.status, ...(JSON.parse(answer.body) as { result?: any; error?: string }) };
    };
    return { device, key, call };
  };
  const chat = async (projectId: string, worktreeCwd?: string) => {
    const receipt = engine.command({
      type: "create", commandId: `c-${Math.random()}`, projectId, worktreeCwd, harness: "codex", model: "m", runtimeMode: "supervised",
    });
    return receipt.sessionId!;
  };
  return { directory, store, engine, folder, repo, phone, chat };
}

it("has a decision for every method the engine answers", () => {
  const source = readFileSync(join(import.meta.dirname, "server.ts"), "utf8");
  const methods = [...source.matchAll(/^ {6}case "([\w.]+)":/gm)].map((match) => match[1]);
  expect(methods.length).toBeGreaterThan(40);
  expect(Object.keys(PHONE_NEEDS).sort()).toEqual([...new Set(methods)].sort());
});

it("refuses everything about the computer itself, and methods it does not know", async () => {
  const { call } = setup().phone();
  const never = Object.keys(PHONE_NEEDS).filter((method) => PHONE_NEEDS[method] === "never");
  for (const method of [...never, "made.up", "toString", "__proto__"]) {
    expect(await call(method), method).toMatchObject({ status: 403, error: "This can only be done on the computer" });
  }
  expect((await call("commands.dispatch", { type: "retire" })).status).toBe(403);
  expect((await call("sync.get", { name: "profile" })).status).toBe(403);
  expect((await call("sync.get", { name: "learn-deck" })).status).toBe(200);
});

it("gives each right only its own methods", async () => {
  const { phone, engine, repo } = setup();
  const { path } = repo("code");
  const project = await engine.openProject(path);
  for (const rights of [[], ["chat"], ["files"], ["edit"]] as PhoneRight[][]) {
    const { call } = phone(rights);
    for (const [method, need] of Object.entries(PHONE_NEEDS)) {
      if (need === "never" || method === "devices.revokeSelf" || method === "models.list") continue;
      const { status } = await call(method, { projectId: project.id, name: "learn-deck", known: {}, timeoutMs: 0 });
      expect(status === 403, `${rights}: ${method}`).toBe(need !== "read" && !rights.includes(need));
    }
  }
});

it("tells a phone what it may do", async () => {
  const { result } = await setup().phone(["chat"]).call("environment.describe");
  expect(result.rights).toEqual(["chat"]);
  expect(result.capabilities).toContain("sessions.watch");
  expect(result.capabilities).not.toContain("workspace.run");
});

it("never shows a hidden folder, however it is reached", async () => {
  const { store, engine, folder, repo, phone, chat, directory } = setup();
  const secret = repo("private", "secret");
  const open = repo("open");
  symlinkSync(secret.path, join(directory, "link"));
  secret.git("worktree", "add", "-q", join(directory, "secret-copy"));
  folder("privateer");
  const shown = await engine.openProject(open.path);
  const similar = await engine.openProject(join(directory, "privateer"));
  // openProject stores the real path; older rows may hold a link.
  const hidden = [
    await engine.openProject(secret.path),
    store.addProject(join(directory, "link"), "link"),
    await engine.openProject(join(directory, "secret-copy")),
    store.addProject("/gone/Documents/Projects/Upwork/client", "client"),
  ];
  if (process.platform === "darwin") hidden.push(store.addProject(join(directory, "PRIVATE", "secret"), "case"));
  const chats = [await chat(hidden[0].id), await chat(hidden[2].id)];
  const visible = await chat(shown.id);
  store.setHiddenFolders([join(directory, "private")]);

  const { call } = phone();
  const ids = (await call("projects.list")).result.map((project: { id: string }) => project.id);
  expect(ids.sort()).toEqual([shown.id, similar.id].sort());
  for (const { id, name } of hidden) {
    for (const [method, need] of Object.entries(PHONE_NEEDS)) {
      if (need === "never" || ["environment.describe", "projects.list", "sync.get", "sync.put", "devices.revokeSelf"].includes(method)) continue;
      const answer = await call(method, { projectId: id, sessionId: visible, path: "note.txt" });
      expect(answer, `${name}: ${method}`).toMatchObject({ status: 400, error: "Project is not registered on this machine" });
    }
  }
  for (const sessionId of chats) {
    for (const method of ["sessions.get", "sessions.sync", "sessions.syncChunk", "events.read", "attachments.read", "commands.dispatch", "sessions.update"]) {
      expect(await call(method, { sessionId, type: "send", commandId: "x", text: "hi" }), method)
        .toMatchObject({ status: 400, error: "Session not found on this machine" });
    }
    expect((await call("sessions.watch", { known: { [sessionId]: 0 }, timeoutMs: 0 })).status).toBe(400);
  }
  // A list with one id turns into that id when a method makes it text.
  expect(await call("sessions.get", { sessionId: [chats[0]] })).toMatchObject({ status: 400, error: "Invalid request" });
  expect(await call("files.read", { projectId: [hidden[0].id], path: "note.txt" })).toMatchObject({ status: 400, error: "Invalid request" });
  expect((await call("sessions.get", { sessionId: visible })).status).toBe(200);
  expect((await call("files.read", { projectId: shown.id, path: "note.txt" })).status).toBe(200);
});

it("hides a worktree and its chats inside a hidden folder of a visible project", async () => {
  const { store, engine, repo, phone, chat, directory, folder } = setup();
  const open = repo("open");
  folder("private");
  const inside = join(directory, "private", "copy");
  open.git("worktree", "add", "-q", inside);
  const project = await engine.openProject(open.path);
  const sessionId = await chat(project.id, inside);
  const { call } = phone();
  expect((await call("sessions.list", { projectId: project.id })).result).toHaveLength(1);
  store.setHiddenFolders([join(directory, "private")]);
  expect((await call("sessions.list", { projectId: project.id })).result).toEqual([]);
  expect((await call("sessions.get", { sessionId })).status).toBe(400);
  expect((await call("files.list", { projectId: project.id, cwd: inside })).status).toBe(400);
  expect((await call("commands.dispatch", {
    type: "create", commandId: "n", projectId: project.id, worktreeCwd: inside, harness: "codex", model: "m", runtimeMode: "supervised",
  })).status).toBe(400);
  expect((await call("git.worktrees", { projectId: project.id })).result.worktrees.map((tree: { path: string }) => tree.path))
    .toEqual([open.path]);
});

it("keeps the files of a project that has a hidden folder in it", async () => {
  const { store, engine, repo, phone, directory, folder } = setup();
  const all = repo("all");
  folder("all", "part");
  folder("all", "private");
  const whole = await engine.openProject(all.path);
  const part = await engine.openProject(join(all.path, "part"));
  store.setHiddenFolders([join(directory, "all", "private")]);
  const { call } = phone();
  expect((await call("projects.list")).result).toHaveLength(2);
  for (const project of [whole, part]) {
    expect((await call("files.search", { projectId: project.id, query: "note" })).status).toBe(403);
    expect((await call("git.diff", { projectId: project.id })).status).toBe(403);
    expect((await call("sessions.list", { projectId: project.id })).status).toBe(200);
  }
});

it("lets a code add one phone, and that phone again while the code lasts", () => {
  const { store } = setup();
  const { secret } = store.addPhoneCode(["chat"]);
  expect(store.phoneCodes()).toEqual([secret]);
  expect(store.phoneCodeUse(secret)).toBeNull();
  const first = store.usePhoneCode(secret, "a", "One")!;
  expect(first).toMatchObject({ name: "One", rights: ["chat"] });
  expect(store.usePhoneCode(secret, "a", "One")).toEqual(first);
  expect(store.usePhoneCode(secret, "b", "Two")).toBeUndefined();
  expect(store.phoneCodeUse(secret)).toEqual(first);
  expect(store.usePhoneCode(store.addPhoneCode(["chat"], -1).secret, "c", "Late")).toBeUndefined();
  expect(store.usePhoneCode("nope", "c", "Guess")).toBeUndefined();
  // A phone has no token, and removing it also ends its code.
  expect(store.deviceOf(`phone:${first.id}`)).toBeUndefined();
  expect(store.revokeDevice(first.id)).toBe(true);
  expect(store.phone({ key: "a" })).toBeUndefined();
  expect(store.usePhoneCode(secret, "a", "One")).toBeUndefined();
});

it("stops a phone at once, also in the middle of a request", async () => {
  const { store, phone } = setup();
  const { call, device } = phone();
  const { bootId, listRevision } = (await call("sessions.watch", { known: {} })).result;
  const waiting = call("sessions.watch", { known: {}, bootId, listRevision, timeoutMs: 200 });
  store.revokeDevice(device.id);
  expect((await waiting).status).toBe(401);
  expect((await call("projects.list")).status).toBe(401);
});

it("lets a phone remove itself", async () => {
  const { store, phone } = setup();
  const { call, device } = phone([]);
  expect(await call("devices.revokeSelf")).toEqual({ status: 200, result: { revoked: true } });
  expect(store.devices().map(({ id }) => id)).not.toContain(device.id);
});
