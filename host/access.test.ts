import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { PHONE_NEEDS } from "./access";
import { HostEngine } from "./engine";
import { parseRights } from "./relay/commands";
import { createHostRpc } from "./server";
import { HostStore, PHONE_RIGHTS, type PhoneRight } from "./store";

const home = vi.hoisted(() => ({ path: "" }));
vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  return { ...os, homedir: () => home.path || os.homedir() };
});

/** Everything "Full control" gives. */
const FULL = PHONE_RIGHTS.filter((right) => right !== "clients");

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  home.path = "";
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
  const phone = (rights: readonly PhoneRight[] = FULL, name = "Phone") => {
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

it("lets a phone with full control add projects, but shows no hidden folder", async () => {
  const { store, engine, folder, repo, phone, directory } = setup();
  const secret = repo("work", "private", "secret");
  secret.git("remote", "add", "origin", "git@github.com:Client/Shop.git");
  repo("work", "private", "group", "tools");
  const open = folder("work", "open");
  symlinkSync(secret.path, join(directory, "work", "link"));
  store.setHiddenFolders([join(directory, "work", "private")]);
  const { call } = phone();
  expect((await call("environment.describe")).result.capabilities).toEqual(
    expect.arrayContaining(["projects.browse", "projects.clone", "terminal"]));
  const less = (await phone(["edit"]).call("environment.describe")).result.capabilities;
  for (const name of ["projects.browse", "projects.clone", "terminal"]) expect(less).not.toContain(name);
  expect(await phone(["edit"]).call("terminal.list")).toEqual({
    status: 403, error: "This phone is not allowed to add projects or use the terminal",
  });

  const work = join(directory, "work");
  expect((await call("projects.browse", { path: work })).result).toEqual({
    path: work, parent: directory, entries: [{ name: "open", path: open }],
  });
  // The same words for a hidden folder as for one that isn't there.
  const missing = { status: 400, error: "Folder not found on this machine" };
  for (const path of [secret.path, join(work, "private"), join(work, "link"), join(work, "private", "nothing"), join(work, "nothing")]) {
    expect(await call("projects.browse", { path }), path).toEqual(missing);
    expect(await call("projects.open", { cwd: path }), path).toEqual(missing);
    expect(await call("projects.create", { folder: path, name: "new" }), path).toEqual(missing);
    expect(await call("projects.clone", { folder: path, from: "me/app" }), path).toEqual(missing);
  }
  for (const from of ["client/shop", "https://github.com/Client/Shop.git", "me/tools"]) {
    expect((await call("projects.clone", { folder: work, from })).error, from).toContain("can't open that repository");
  }
  expect(await call("projects.create", { folder: work, name: "private" })).toMatchObject({ status: 400 });
  expect((await call("projects.open", { cwd: ["x"] })).error).toBe("Invalid request");

  // What it adds shows up in the window here too.
  const opened = (await call("projects.open", { cwd: open })).result;
  const fresh = { folder: work, name: "fresh", commandId: "tap-1" };
  const made = (await call("projects.create", fresh)).result;
  // Its answer got lost, so it is asked for again.
  expect((await call("projects.create", fresh)).result).toEqual(made);
  expect(await call("projects.create", { ...fresh, commandId: "tap-2" })).toMatchObject({ status: 400 });
  expect(engine.store.projects()).toMatchObject([
    { id: made.id, cwd: join(work, "fresh"), origin: "cli" }, { id: opened.id, cwd: open, origin: "cli" },
  ]);
  expect((await call("projects.clones")).result).toEqual([]);
  // One that was hidden while it was being copied.
  vi.spyOn(engine.sources, "stop").mockResolvedValue();
  vi.spyOn(engine.sources, "clones").mockReturnValue(["private", "shown"].map((name) => (
    { id: name, name, cwd: join(work, name), state: "running" as const })));
  for (const method of ["projects.clones", "projects.cloneStop"]) {
    expect((await call(method, { id: "other" })).result, method).toMatchObject([{ id: "shown" }]);
  }
});

it("knows a hidden repository however its address is written", async () => {
  const { store, engine, folder, repo, phone, directory } = setup();
  const written = [
    ["https://git.example.com/Our Team/web app.git", "https://git.example.com/our%20team/web%20app"],
    ["https://git.example.com/Plain%20Team/api", "git@git.example.com:plain%20team/api.git"],
    ["git@git.example.com:Third Team/api.git", "https://git.example.com/third%20team/api"],
    ["https://git.example.com/Büro/app", "https://git.example.com/bu\u0308ro/app"],
    ["https://git.example.com/B%C3%A4r/app", "https://git.example.com/bär/app"],
    ["https://git.example.com//Double//slash", "https://git.example.com/double/slash"],
    ["ssh://git@git.example.com:7999/~me/tool.git/", "git@git.example.com:~me/tool"],
    ["https://git.example.com/@scope/kit", "https://git.example.com/@scope/kit"],
    ["git@[fd7a::5]:acme/tool.git", "git@[fd7a::5]:acme/tool.git"],
    ["ssh://git@[fd7a::5]:22/acme/other.git", "git@[fd7a::5]:acme/other.git"],
    ["https://dev.example.com/org/Client/_git/site", "git@ssh.dev.example.com:v3/org/Client/site"],
    ["git@ssh.dev.example.com:v3/org/Client/shop", "https://dev.example.com/org/Client/_git/shop"],
    ["C:/mirrors/acme.git", "me/copy12"],
    ["https://dev.example.com/org/Maps/_git/maps", "https://dev.example.com/org/_GIT/maps"],
    ["https://dev.example.com/org/_git/bills", "git@ssh.dev.example.com:v3/org/bills/bills"],
    ["https://git.example.com/tfs/All/_git/desk", "https://git.example.com/tfs/All/desk/_git/desk"],
    ["https://org.example.com/_git/plans", "https://org.example.com/plans/_git/plans"],
    ["git@git.example.com:alone.git", "https://git.example.com/alone"],
    ["https://someone@git.example.com/Quoted/one;two", "https://git.example.com/quoted/one;two"],
  ];
  written.forEach(([origin], at) => repo("private", `copy${at}`).git("remote", "add", "origin", origin));
  store.setHiddenFolders([join(directory, "private")]);
  const work = folder("work");
  const clone = vi.spyOn(engine.sources, "running" as never);
  const { call } = phone();
  for (const [origin, from] of written) {
    expect((await call("projects.clone", { folder: work, from, name: "here" })).error, origin).toContain("can't open that repository");
  }
  expect(clone).toHaveBeenCalledTimes(written.length);
});

it("never repeats a discard after the phone fills the answer cache or the host reopens its database", async () => {
  const { directory, engine, repo, phone } = setup();
  const { path } = repo("work");
  const { id: projectId } = await engine.openProject(path);
  const { call, device } = phone();
  const params = { projectId, action: "discardAll", commandId: "discard" };
  const note = join(path, "note.txt");
  writeFileSync(note, "discard me");
  expect(await call("git.action", params)).toEqual({ status: 200, result: null });
  expect(readFileSync(note, "utf8")).toBe("hello");
  writeFileSync(note, "keep me");
  for (let i = 0; i < 200; i++) {
    expect((await call("projects.create", { commandId: String(i) })).status).toBe(400);
  }
  expect(await call("git.action", params)).toEqual({ status: 200, result: null });
  expect(readFileSync(note, "utf8")).toBe("keep me");

  const store = new HostStore(join(directory, "host.db"));
  const next = new HostEngine(store, {});
  try {
    const answer = await createHostRpc(next, [])(
      { version: 1, environmentId: store.environmentId, method: "git.action", params },
      { device: () => store.phone({ id: device.id }) }, new AbortController().signal,
    );
    expect(JSON.parse(answer.body)).toEqual({ result: null });
    expect(readFileSync(note, "utf8")).toBe("keep me");
  } finally {
    await next.close();
    store.close();
  }
});

it.skipIf(process.platform === "win32")("checks the whole Git hook error before replaying it to a phone", async () => {
  const { engine, repo, phone, folder, store } = setup();
  const { path, git } = repo("work");
  const { id: projectId } = await engine.openProject(path);
  const hidden = folder("hidden");
  const hooks = folder("hooks");
  git("config", "core.hooksPath", hooks);
  git("config", "user.name", "test");
  git("config", "user.email", "test@example.com");
  writeFileSync(join(hooks, "pre-commit"), `#!/bin/sh\necho '${hidden}'\necho '${"x".repeat(5000)}private details'\nexit 1\n`,
    { mode: 0o755 });
  writeFileSync(join(path, "note.txt"), "changed");
  git("add", "note.txt");
  const { call } = phone();
  const step = { projectId, action: "commit", message: "check", commandId: "commit" };
  expect((await call("git.action", step)).error).toContain("private details");
  store.setHiddenFolders([hidden]);
  expect((await call("git.action", step)).error).toBe("This didn't work. The computer can show why");
  expect((await call("git.action", { ...step, commandId: undefined })).error)
    .toBe("This didn't work. The computer can show why");
  const desktop = await createHostRpc(engine, [])(
    { version: 1, environmentId: store.environmentId, method: "git.action", params: step },
    { device: () => ({ id: "window", name: "Window" }) }, new AbortController().signal,
  );
  expect(JSON.parse(desktop.body).error).toHaveLength(4_000);
});

it("starts one copy for one tap, also when it is asked again", async () => {
  const { engine, folder, phone } = setup();
  const work = folder("work");
  const clone = vi.spyOn(engine.sources, "clone").mockImplementation(async () => (
    { id: `copy-${clone.mock.calls.length}`, name: "app", cwd: join(work, "app"), state: "running" }));
  const { call } = phone();
  const tap = { folder: work, from: "me/app", commandId: "tap-1" };
  const answers = [...await Promise.all([call("projects.clone", tap), call("projects.clone", tap)]), await call("projects.clone", tap)];
  expect(answers.map(({ result }) => result.id)).toEqual(["copy-1", "copy-1", "copy-1"]);
  expect((await call("projects.clone", { ...tap, commandId: "tap-2" })).result.id).toBe("copy-2");
  // Another phone's ids are its own.
  expect((await phone().call("projects.clone", tap)).result.id).toBe("copy-3");
});

it("knows a hidden folder by every path that leads to it", async () => {
  const { store, engine, folder, repo, phone, directory } = setup();
  const secret = repo("private", "acme");
  folder("private", "other");
  const open = folder("open");
  symlinkSync(secret.path, join(open, "link"));
  store.setHiddenFolders([join(directory, "private")]);
  const { call } = phone();
  // For the disk ".." comes after the link, so this is private/other. As text it is open/other.
  const paths = [`${open}/link/../other`, `${open}/../private/acme`, `${directory}//private//acme`];
  if (process.platform === "darwin") {
    const { dev, ino } = statSync(directory);
    const inner = statSync(secret.path).ino;
    paths.push(`/System/Volumes/Data${secret.path}`, `/system/volumes/data${secret.path}`,
      `/.vol/${dev}/${ino}/private/acme`, `/.vol/${dev}/${inner}`, `//.VOL/${dev}/${inner}`);
  }
  const missing = { status: 400, error: "Folder not found on this machine" };
  for (const path of paths) {
    expect(await call("projects.browse", { path }), path).toEqual(missing);
    expect(await call("projects.open", { cwd: path }), path).toEqual(missing);
    expect(await call("projects.create", { folder: path, name: "new" }), path).toEqual(missing);
    expect(await call("projects.clone", { folder: path, from: "me/app" }), path).toEqual(missing);
  }
  expect(engine.store.projects()).toEqual([]);
  // What is checked is also what opens.
  folder("open", "other");
  expect((await call("projects.open", { cwd: `${open}/link/../other` })).result.cwd).toBe(join(open, "other"));
  expect((await call("projects.open", { cwd: `${open}/./other/` })).result.cwd).toBe(join(open, "other"));

  // A project that was opened by its second name on the Mac is still one with a hidden folder in it.
  if (process.platform === "darwin") {
    const around = repo("around");
    store.setHiddenFolders([folder("around", "inside")]);
    const { id } = await engine.openProject(`/System/Volumes/Data${around.path}`);
    expect(engine.store.project(id).cwd).toBe(around.path);
    expect((await call("files.list", { projectId: id })).status).toBe(403);
  }
});

it("tells the phone to retry when the terminal input queue is full", async () => {
  const { engine, folder, phone } = setup();
  const { device, call } = phone();
  const { id } = engine.terminals.open(device.id, { projectId: "p", cwd: folder("app") }, 80, 24);
  const part = "x".repeat(32 * 1024);
  for (let i = 0; i < 32; i++) engine.terminals.write(device.id, id, part);
  expect(await call("terminal.write", { id, data: "x", writer: "phone", seq: 1 }))
    .toEqual({ status: 503, error: expect.stringMatching(/input.*full/i) });
});

it("keeps a terminal to its phone, for as long as that one may have it", async () => {
  const { store, engine, folder, phone } = setup();
  const project = await engine.openProject(folder("app"));
  const { call, device, key } = phone();
  const other = phone();
  const size = { cols: 80, rows: 24 };
  const start = async () => (await call("terminal.open", { projectId: project.id, ...size })).result.id as string;
  const closed = { status: 400, error: "This terminal is closed" };
  const id = await start();
  expect(await call("terminal.write", { id, data: "echo it-$((40+2))\n" })).toEqual({ status: 200, result: {} });
  let text = "";
  for (let from = 0; !text.includes("it-42");) {
    const { result } = await call("terminal.read", { id, from, timeoutMs: 5_000 });
    text += result.data;
    from = result.next;
  }
  expect((await call("terminal.list")).result).toMatchObject([{ id, projectId: project.id, cwd: project.cwd }]);
  const tap = { projectId: project.id, ...size, commandId: "tap" };
  const asked = [await call("terminal.open", tap), await call("terminal.open", tap)].map(({ result }) => result.id);
  expect(asked[1]).toBe(asked[0]);
  expect((await call("terminal.list")).result).toHaveLength(2);
  await call("terminal.close", { id: asked[0] });
  expect((await other.call("terminal.list")).result).toEqual([]);
  expect(await other.call("terminal.read", { id, from: 0, timeoutMs: 0 })).toEqual(closed);
  expect((await call("terminal.open", { projectId: project.id, cwd: folder("elsewhere"), ...size })).error)
    .toBe("Choose an available worktree of this project");

  // Hidden since: gone from the phone, and ended.
  store.setHiddenFolders([project.cwd]);
  expect((await call("terminal.list")).result).toEqual([]);
  expect(await call("terminal.write", { id, data: "x" })).toEqual(closed);
  store.setHiddenFolders([]);
  expect((await call("terminal.list")).result).toEqual([]);

  // The right was taken away while the phone waits for output.
  const second = await start();
  let from = 0;
  for (let quiet = false; !quiet;) {
    const { result } = await call("terminal.read", { id: second, from, timeoutMs: 700 });
    quiet = result.next === from;
    from = result.next;
  }
  const waiting = call("terminal.read", { id: second, from, timeoutMs: 20_000 });
  store.setPhoneRights(device.id, ["chat"]);
  engine.endUnallowed();
  expect(await waiting).toEqual({ status: 403, error: "This phone is not allowed to add projects or use the terminal" });
  expect((await call("terminal.read", { id: second, from, timeoutMs: 0 })).status).toBe(403);

  // The command line only changes the database.
  store.setPhoneRights(device.id, FULL);
  await start();
  store.revokeDevice(device.id);
  engine.endUnallowed();
  expect(engine.terminals.devices()).toEqual([]);
  expect(store.phone({ key })).toBeUndefined();
}, 30_000);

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
      // These name a folder or a terminal instead.
      if (need === "full" && method !== "terminal.open") continue;
      const answer = await call(method, { projectId: id, sessionId: visible, path: "note.txt" });
      expect(answer, `${name}: ${method}`).toMatchObject({ status: 400, error: "Project is not registered on this machine" });
    }
  }
  for (const sessionId of chats) {
    for (const method of ["sessions.get", "sessions.sync", "events.read", "attachments.read", "commands.dispatch", "sessions.update"]) {
      expect(await call(method, { sessionId, type: "send", commandId: "x", text: "hi" }), method)
        .toMatchObject({ status: 400, error: "Session not found on this machine" });
    }
  }
  // A list with one id turns into that id when a method makes it text.
  expect(await call("sessions.get", { sessionId: [chats[0]] })).toMatchObject({ status: 400, error: "Invalid request" });
  expect(await call("files.read", { projectId: [hidden[0].id], path: "note.txt" })).toMatchObject({ status: 400, error: "Invalid request" });
  expect((await call("sessions.get", { sessionId: visible })).status).toBe(200);
  expect((await call("files.read", { projectId: shown.id, path: "note.txt" })).status).toBe(200);
});

it("shows client projects only to a phone that may see them, and never a folder hidden by hand", async () => {
  const { store, engine, repo, phone, chat, directory } = setup();
  home.path = directory;
  const upwork = join(directory, "Documents", "projects", "upwork");
  const acme = repo("Documents", "projects", "upwork", "acme");
  acme.git("remote", "add", "origin", "git@github.com:Client/Shop.git");
  const secret = repo("Documents", "projects", "upwork", "secret");
  store.setHiddenFolders([secret.path]);
  const project = await engine.openProject(acme.path);
  const hidden = await engine.openProject(secret.path);
  const sessionId = await chat(project.id);
  const { call } = phone();
  const { call: sees } = phone(PHONE_RIGHTS);

  expect((await call("projects.list")).result).toEqual([]);
  expect((await sees("projects.list")).result.map(({ id }: { id: string }) => id)).toEqual([project.id]);
  expect((await call("projects.browse", { path: join(directory, "Documents", "projects") })).result.entries).toEqual([]);
  expect((await sees("projects.browse", { path: upwork })).result.entries).toEqual([{ name: "acme", path: acme.path }]);
  const size = { cols: 80, rows: 24 };
  for (const [method, need] of Object.entries(PHONE_NEEDS)) {
    if (need === "never" || ["environment.describe", "projects.list", "sync.get", "sync.put", "devices.revokeSelf"].includes(method)) continue;
    if (need === "full" && method !== "terminal.open") continue;
    const ask = { projectId: project.id, path: "note.txt", query: "note", ...size, known: {}, timeoutMs: 0 };
    expect(await call(method, ask), method).toMatchObject({ status: 400, error: "Project is not registered on this machine" });
    expect((await sees(method, ask)).error, method).not.toBe("Project is not registered on this machine");
    expect(await sees(method, { ...ask, projectId: hidden.id }), method)
      .toMatchObject({ status: 400, error: "Project is not registered on this machine" });
  }
  expect((await sees("files.read", { projectId: project.id, path: "note.txt" })).result).toBe("hello");
  expect((await call("sessions.get", { sessionId })).status).toBe(400);
  expect((await sees("sessions.get", { sessionId })).status).toBe(200);
  expect((await call("projects.open", { cwd: acme.path })).status).toBe(400);
  expect((await sees("projects.open", { cwd: acme.path })).status).toBe(200);
  expect((await sees("projects.open", { cwd: secret.path })).status).toBe(400);
});

it("answers with what the phone may see at the end of its request", async () => {
  const { store, engine, repo, phone, directory } = setup();
  home.path = directory;
  const project = await engine.openProject(repo("Documents", "projects", "upwork", "acme").path);
  const { device, call } = phone(PHONE_RIGHTS);
  for (const [method, params] of [["projects.list", {}], ["files.read", { projectId: project.id, path: "note.txt" }]] as const) {
    store.setPhoneRights(device.id, PHONE_RIGHTS);
    const answer = call(method, params);
    store.setPhoneRights(device.id, FULL);
    const { result, error } = await answer;
    expect(result ?? error, method).toEqual(method === "projects.list" ? [] : "Project is not registered on this machine");
  }
  // Nor does what went wrong name a place it may not see, or what was made there.
  const parent = join(directory, "Documents/projects/upwork");
  for (const [method, params] of [
    ["files.read", { projectId: project.id, path: "gone.txt" }],
    ["projects.create", { folder: parent, name: "fresh", commandId: "make-1" }],
  ] as const) {
    store.setPhoneRights(device.id, PHONE_RIGHTS);
    const answer = call(method, params);
    store.setPhoneRights(device.id, FULL);
    const { result, error } = await answer;
    expect(result, method).toBeUndefined();
    expect(error, method).not.toContain("upwork");
  }
  // The answer is kept for who asks again, but not for another request with its id.
  const open = await engine.openProject(repo("open").path);
  const { result } = await call("terminal.open", { projectId: open.id, commandId: "make-1", cols: 80, rows: 24 });
  expect(result.cwd).toBe(open.cwd);
});

it("doesn't let full control stand for seeing client projects", () => {
  expect(parseRights("full")).toEqual(["chat", "files", "edit", "full"]);
  expect(parseRights("chat,clients")).toEqual(["chat", "clients"]);
  expect(parseRights("full,clients")).toEqual([...PHONE_RIGHTS]);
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

it("answers a guessed folder the same, with or without a hidden folder in it", async () => {
  const { store, engine, folder, phone, directory } = setup();
  folder("clients", "secret");
  folder("other");
  const project = await engine.openProject(folder("mine"));
  store.setHiddenFolders([join(directory, "clients", "secret")]);
  const { call } = phone();
  const answers = await Promise.all(["clients", "clients/secret", "other", "missing"].map((name) =>
    call("files.list", { projectId: project.id, cwd: join(directory, name), path: "" })));
  for (const { status, error } of answers) {
    expect({ status, error }).toEqual({ status: 400, error: "Choose an available worktree of this project" });
  }
});

it("finds a hidden folder in every checkout of a repository", async () => {
  const { store, engine, repo, phone, directory, folder } = setup();
  const all = repo("all");
  folder("all", "private", "deep");
  folder("all", "part");
  writeFileSync(join(all.path, "private", "secret.txt"), "secret");
  writeFileSync(join(all.path, "part", "note.txt"), "note");
  all.git("add", ".");
  all.git("commit", "-qm", "second");
  const copy = join(directory, "copy");
  all.git("worktree", "add", "-q", copy);
  const main = await engine.openProject(all.path);
  const other = await engine.openProject(copy);
  const inside = await engine.openProject(join(copy, "private"));
  const part = await engine.openProject(join(copy, "part"));
  const { call } = phone();
  const read = (projectId: string, cwd?: string) => call("files.read", { projectId, cwd, path: "private/secret.txt" });
  for (const answer of [await read(main.id, copy), await read(other.id, all.path)]) expect(answer.status).toBe(200);

  for (const hidden of [join(all.path, "private"), join(copy, "private")]) {
    store.setHiddenFolders([hidden]);
    for (const [projectId, cwd] of [[main.id], [other.id], [main.id, copy], [other.id, all.path], [part.id]] as const) {
      expect((await read(projectId, cwd)).status, `${hidden} from ${cwd ?? projectId}`).toBe(403);
      expect((await call("files.write", { projectId, cwd, path: "private/secret.txt", expected: "secret", content: "x" })).status).toBe(403);
    }
    const ids = (await call("projects.list")).result.map((project: { id: string }) => project.id);
    expect(ids.sort()).toEqual([main.id, other.id, part.id].sort());
    expect((await read(inside.id)).error).toBe("Project is not registered on this machine");
  }
  // One hidden checkout says nothing about the others.
  store.setHiddenFolders([copy]);
  expect((await read(main.id)).status).toBe(200);
  expect((await read(main.id, copy)).error).toBe("Choose an available worktree of this project");
});

it("answers a watch for a hidden chat like one that isn't there", async () => {
  const { store, engine, folder, phone, chat, directory } = setup();
  const shown = await chat((await engine.openProject(folder("a"))).id);
  const hidden = await chat((await engine.openProject(folder("b"))).id);
  const { call } = phone();
  const watch = (known: Record<string, number>, more = {}) => call("sessions.watch", { known, timeoutMs: 0, ...more });
  const revisions = Object.fromEntries((await watch({ [shown]: -9, [hidden]: -9 })).result.changed
    .map((entry: { id: string; revision: number }) => [entry.id, entry.revision]));
  const { bootId, listRevision } = (await watch({})).result;
  store.setHiddenFolders([join(directory, "b")]);
  for (const revision of [revisions[hidden], 0, 7]) {
    const { result } = await watch({ ...revisions, [hidden]: revision, gone: revision });
    expect(result.changed).toEqual([{ id: hidden, revision: -1 }, { id: "gone", revision: -1 }]);
  }
  const quiet = await watch({ [shown]: revisions[shown], [hidden]: -1, gone: -1 }, { bootId, listRevision });
  expect(quiet.result).toMatchObject({ changed: [], timedOut: true });
  for (const sessionId of [hidden, "gone"]) {
    expect((await call("sessions.syncChunk", { sessionId, transfer: "x", offset: 0 })).error)
      .toBe("Session transfer expired; reload the session");
  }
  const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`id${i}`, 0]));
  const place = vi.spyOn(store, "sessionPlace");
  for (const known of [many, { ["long".repeat(40)]: 0 }, { a: "x" }, [], null, "text"]) {
    expect((await call("sessions.watch", { known })).error).toBe("Invalid known session revisions");
  }
  expect(place).not.toHaveBeenCalled();
});

it("refuses a folder or id longer than a real one at once", async () => {
  const { engine, folder, phone } = setup();
  const project = await engine.openProject(folder("a"));
  const { call } = phone();
  const long = "/a".repeat(2_000_000);
  const start = performance.now();
  for (const params of [{ cwd: long }, { worktreeCwd: long }, { sessionId: long }, { projectId: long }]) {
    expect(await call("files.list", { projectId: project.id, ...params })).toMatchObject({ status: 400, error: "Invalid request" });
  }
  expect(performance.now() - start).toBeLessThan(1_000);
});

it("doesn't tell whether a folder is hidden", async () => {
  const { store, engine, folder, phone, chat, directory } = setup();
  const project = await engine.openProject(folder("a"));
  const sessionId = await chat(project.id);
  store.setHiddenFolders([folder("private")]);
  const { call } = phone();
  const asks: [method: string, params: Record<string, unknown>][] = [
    ["environment.describe", {}], ["projects.list", {}], ["sessions.list", { projectId: project.id }],
    ["sessions.get", { sessionId }], ["sessions.watch", { known: {}, timeoutMs: 0 }], ["files.list", {}],
    ["files.list", { projectId: project.id }], ["files.list", { projectId: "gone" }], ["git.diff", { sessionId }],
    ["commands.dispatch", { type: "create", commandId: "x", harness: "codex", model: "m", runtimeMode: "supervised" }],
  ];
  for (const [method, params] of asks) {
    for (const key of ["cwd", "worktreeCwd"]) {
      const [hidden, missing] = [await call(method, { ...params, [key]: join(directory, "private") }),
        await call(method, { ...params, [key]: join(directory, "nothing") })];
      const plain = (answer: object) => JSON.stringify(answer).replace(/"lastSeenAt":\d+/g, "");
      expect(plain(hidden), `${method} ${key}`).toBe(plain(missing));
    }
  }
});

it("doesn't let git name a hidden checkout", async () => {
  const { store, engine, repo, phone, directory, folder } = setup();
  const open = repo("open");
  folder("private");
  open.git("worktree", "add", "-q", "-b", "taken", join(directory, "private", "copy"));
  const project = await engine.openProject(open.path);
  const { call } = phone();
  const change = () => call("git.switch", { projectId: project.id, branch: "taken" });
  expect((await change()).error).toContain(join(directory, "private"));
  store.setHiddenFolders([join(directory, "private")]);
  expect(await change()).toMatchObject({ status: 400, error: "This didn't work. The computer can show why" });
});

it("keeps one unused code, and stops it when asked", () => {
  const { store } = setup();
  const all = store.addPhoneCode(["chat", "files", "edit"]);
  expect(all.lasts).toBe(5 * 60_000);
  const less = store.addPhoneCode(["chat"]);
  expect(store.usePhoneCode(all.secret, "a", "Early")).toBeUndefined();
  expect(store.cancelPhoneCode(less.secret)).toBeNull();
  expect(store.usePhoneCode(less.secret, "a", "Late")).toBeUndefined();

  // The phone was first: it stays, and may still ask again for its lost answer.
  const used = store.addPhoneCode(["chat"]);
  const phone = store.usePhoneCode(used.secret, "a", "One")!;
  expect(store.cancelPhoneCode(used.secret)).toEqual(phone);
  store.addPhoneCode(["chat"]);
  expect(store.usePhoneCode(used.secret, "a", "One")).toEqual(phone);

  // Who used a code can be asked for as long as that phone is here.
  const start = Date.now();
  vi.useFakeTimers({ now: start + 6 * 60_000 });
  const newer = store.addPhoneCode(["chat"]);
  expect(store.phoneCodeUse(used.secret)).toEqual(phone);
  expect(store.phoneCodes()).toEqual([newer.secret]);
  store.removePhone(phone.id);
  store.addPhoneCode(["chat"]);
  expect(store.phoneCodeUse(used.secret)).toBeUndefined();
  // Whoever passed it on may only ask now, and has to hear that the phone left again.
  expect(store.cancelPhoneCode(used.secret)).toEqual({ id: phone.id, name: "" });
  vi.setSystemTime(start + 100 * 24 * 3_600_000);
  store.addPhoneCode(["chat"]);
  expect(store.cancelPhoneCode(used.secret)).toBeNull();
  vi.useRealTimers();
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
  // Who used a code is still told after it expired; an unused one is just gone.
  expect(store.phoneCodeUse(store.addPhoneCode(["chat"], -1).secret)).toBeUndefined();
  vi.useFakeTimers({ now: Date.now() + 24 * 3_600_000 });
  expect(store.phoneCodeUse(secret)).toEqual(first);
  vi.useRealTimers();
  // A phone has no token, and removing it also ends its code.
  expect(store.deviceOf(`phone:${first.id}`)).toBeUndefined();
  expect(store.revokeDevice(first.id)).toBe(true);
  expect(store.phone({ key: "a" })).toBeUndefined();
  expect(store.usePhoneCode(secret, "a", "One")).toBeUndefined();
});

it("keeps one entry for a phone that scans again, with the new code's rights", () => {
  const { store } = setup();
  const first = store.usePhoneCode(store.addPhoneCode(["chat"]).secret, "a", "One")!;
  const second = store.addPhoneCode(["chat", "files"]);
  expect(store.usePhoneCode(second.secret, "a", "New name")).toEqual({ id: first.id, name: "New name", rights: ["chat", "files"] });
  expect(store.phoneCodeUse(second.secret)?.id).toBe(first.id);
  expect(store.devices()).toHaveLength(1);
  // Other machines remember it by its id, so it is the same one after it left too.
  store.removePhone(first.id);
  expect(store.usePhoneCode(store.addPhoneCode(["chat"]).secret, "a", "One")!.id).toBe(first.id);
  expect(store.usePhoneCode(store.addPhoneCode(["chat"]).secret, "b", "Two")!.id).not.toBe(first.id);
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

/** A running chat that waits for one approval, without a provider turn. */
function waiting(store: HostStore, id: string, updatedAt: number, decided?: "allow") {
  const value = store.session(id);
  store.save({
    ...value, revision: value.revision + 1, status: "running", runId: "turn", updatedAt,
    session: { ...value.session, blocks: [{ id: "a", role: "approval", text: "Run?", approval: { requestId: 1, decided } }] },
  }, { type: "test" });
}

it("allows icon reads only for projects this phone can read, including node ids", async () => {
  const { engine, store, folder, phone } = setup();
  const cwd = folder("private");
  const { id } = await engine.openProject(cwd);
  await engine.publish({ nodeId: "other", projects: [{ id: "p", name: "shop", cwd }], sessions: [] });
  const { call } = phone([]);
  const read = (projectId: string) => call("projects.icon", { projectId, icon: "0".repeat(64) });
  for (const projectId of [id, "node:other:p"]) {
    expect(await read(projectId)).toMatchObject({ status: 200, result: { data: null } });
  }
  store.setHiddenFolders([cwd]);
  for (const projectId of [id, "node:other:p"]) expect((await read(projectId)).status).toBe(400);
});

it("checks missing folders on each list and skips their chats before the cut", async () => {
  const { engine, store, folder, phone, chat } = setup();
  const shown = await chat((await engine.openProject(folder("a"))).id);
  const gone = await engine.openProject(folder("b"));
  for (let i = 0; i < 100; i++) waiting(store, await chat(gone.id), Date.now() + 1000 + i);
  const { call } = phone();
  expect((await call("projects.list")).result).toHaveLength(2);
  rmSync(gone.cwd, { recursive: true });
  expect((await call("projects.list")).result).toHaveLength(1);
  expect((await call("chats.list")).result.ids).toEqual([shown]);
  folder("b");
  expect((await call("chats.list")).result.ids).toHaveLength(100);
});

it("lists no trace of a hidden project's chats", async () => {
  const { store, engine, folder, phone, chat, directory } = setup();
  const open = await engine.openProject(folder("a"));
  const secret = await engine.openProject(folder("b"));
  const shown = await chat(open.id);
  const hidden = await chat(secret.id);
  waiting(store, hidden, Date.now());
  store.setHiddenFolders([join(directory, "b")]);
  const { result } = await phone().call("chats.list");
  expect(result.ids).toEqual([shown]);
  expect(result.chats.map(({ id }: { id: string }) => id)).toEqual([shown]);
  expect(result.projects.map(({ id }: { id: string }) => id)).toEqual([open.id]);
  expect(JSON.stringify(result)).not.toContain(secret.id);
});

it("doesn't let hidden chats push a visible one out of the list", async () => {
  const { store, engine, folder, phone, chat, directory } = setup();
  const shown = await chat((await engine.openProject(folder("a"))).id);
  const secret = await engine.openProject(folder("b"));
  for (let i = 0; i < 100; i++) waiting(store, await chat(secret.id), Date.now() + 1000 + i);
  store.setHiddenFolders([join(directory, "b")]);
  expect((await phone().call("chats.list")).result.ids).toEqual([shown]);
});

it("leaves out what the phone already has, until it changes", async () => {
  const { store, engine, folder, phone, chat } = setup();
  const project = await engine.openProject(folder("a"));
  const quiet = await chat(project.id);
  const asking = await chat(project.id);
  waiting(store, asking, 1);
  const { call } = phone();
  const first = (await call("chats.list")).result;
  // What needs the person comes first, however old.
  expect(first.ids).toEqual([asking, quiet]);
  expect(first.chats[0]).toMatchObject({ line: "Run?", request: { kind: "approval", runId: "turn", requestId: 1, title: "Run?" } });
  const known = Object.fromEntries(first.chats.map((row: { id: string; revision: number }) => [row.id, row.revision]));
  expect((await call("chats.list", { known })).result).toMatchObject({ ids: [asking, quiet], chats: [] });

  waiting(store, asking, 2, "allow");
  const { chats } = (await call("chats.list", { known })).result;
  expect(chats).toMatchObject([{ id: asking, needsInput: false }]);
  expect(chats[0]).not.toHaveProperty("request");

  // A summary from before the list is written again.
  store.db.prepare("UPDATE sessions SET summary=NULL WHERE id=?").run(quiet);
  expect((await call("chats.list")).result.ids).toHaveLength(2);
  for (const bad of [null, [], "x", { a: "1" }, { a: -2 }, { ["a".repeat(129)]: 1 },
    Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`id${i}`, 0]))]) {
    expect(await call("chats.list", { known: bad })).toMatchObject({ status: 400, error: "Invalid request" });
  }
});
