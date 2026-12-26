// What the MonoCode window on this computer shares with the engine here, and
// how it manages the phones that then see it.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { HostEngine } from "./engine";
import { saveRelayConfig } from "./relay/config";
import { RelayLink } from "./relay/link";
import { createHostRpc } from "./server";
import { HostStore, type HostDevice } from "./store";

const home = vi.hoisted(() => ({ path: "" }));
vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  return { ...os, homedir: () => home.path || os.homedir() };
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function setup() {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "monocode-window-")));
  home.path = directory;
  const store = new HostStore(join(directory, "host.db"));
  const start = () => {
    const engine = new HostEngine(store, {
      codex: { send: async () => {}, stop: async () => {}, cancel: async () => {}, bind() {}, approve() {}, answer() {} },
    });
    let link: RelayLink | undefined;
    const rpc = createHostRpc(engine, ["codex"], { phones: () => link });
    link = new RelayLink(store, rpc);
    const as = (device: () => HostDevice | undefined) => async (method: string, params: unknown = {}) => {
      const { status, body } = await rpc(
        { version: 1, environmentId: store.environmentId, method, params }, { device }, new AbortController().signal,
      );
      const { result, error } = JSON.parse(body) as { result?: any; error?: string };
      if (error) throw Object.assign(new Error(error), { status });
      return result;
    };
    const phone = store.usePhoneCode(store.addPhoneCode(["chat", "files"]).secret, `key-${Math.random()}`, "Phone")!;
    return { engine, link, as, window: as(() => ({ id: "window", name: "Window" })), phone: as(() => store.phone({ id: phone.id })) };
  };
  let running = start();
  cleanups.push(async () => {
    running.link.stop();
    await running.engine.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const folder = (name: string) => {
    mkdirSync(join(directory, name), { recursive: true });
    return join(directory, name);
  };
  const restart = async () => {
    await running.engine.close();
    running = start();
    return running;
  };
  return { directory, store, folder, restart, ...running };
}

/** One project with one chat, the way publisher.ts sends it. */
function shared(cwd: string, change: Record<string, unknown> = {}) {
  const meta = { projectId: "p", revision: 5, createdAt: 1, updatedAt: 5, status: "running", runId: "turn-1", ...change };
  const summary = { ...meta, id: "chat", title: "Fix", harness: "claude", cwd, needsInput: true };
  const session = {
    id: "chat", title: "Fix", harness: "claude", cwd, worktreeCwd: change.worktreeCwd, model: "opus", modelSettings: {},
    runtimeMode: "supervised", blocks: [],
  };
  return {
    nodeId: "here", name: "Mac", here: true, projects: [{ id: "p", name: "Shop", cwd }],
    sessions: [{ summary, contentKey: `v${meta.updatedAt}`, content: { ...meta, session } }],
  };
}

it("shows a phone the window's chats in the engine's own project, and the window nothing new", async () => {
  const { window, phone, folder, engine, store } = setup();
  const cwd = folder("shop");
  await window("node.publish", shared(cwd));
  expect(await window("projects.list")).toEqual([]);
  expect(store.projects()).toEqual([]);

  const [project, ...others] = await phone("projects.list");
  expect(others).toEqual([]);
  expect(project).toMatchObject({ name: "shop", cwd, machine: { id: store.environmentId, online: true } });
  expect(await phone("sessions.list", { projectId: project.id }))
    .toMatchObject([{ id: "node:here:chat", projectId: project.id, repo: "shop", status: "running", needsInput: true }]);
  expect(await phone("sessions.sync", { sessionId: "node:here:chat" }))
    .toMatchObject({ kind: "snapshot", value: { projectId: project.id, status: "running", runId: "turn-1" } });

  // Starting a chat there needs no window, and makes it a project like any other.
  const { sessionId } = await phone("commands.dispatch", {
    type: "create", commandId: "new", projectId: project.id, harness: "codex", model: "m", runtimeMode: "supervised",
  });
  expect((await phone("sessions.list", { projectId: project.id })).map(({ id }: { id: string }) => id).sort())
    .toEqual([sessionId, "node:here:chat"].sort());
  expect(await window("projects.list")).toMatchObject([{ id: project.id, cwd }]);
  expect((await window("sessions.list", { projectId: project.id })).map(({ id }: { id: string }) => id)).toEqual([sessionId]);
  await window("node.publish", shared(cwd));
  expect(await phone("projects.list")).toHaveLength(1);
  expect(engine.store.windowProjects()).toEqual([]);
});

const style = { color: "#123abc", sprite: "0123456789abcdef" };
const empty = { nodeId: "here", here: true, projects: [], sessions: [] };

const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const icon = createHash("sha256").update(Buffer.from(data, "base64")).digest("hex");

it("matches local looks by real folder even without chats and keeps computers' names", async () => {
  const { window, phone, folder, directory, restart, store } = setup();
  const cwd = folder("shop");
  const { id } = await window("projects.open", { cwd });
  const alias = join(directory, "link");
  symlinkSync(cwd, alias);
  const looks = [{ cwd: alias, name: "Market", ...style, icon }, { cwd: folder("rail"), ...style }];
  await window("node.publish", { ...empty, looks, seen: [id], icons: { [icon]: data } });
  const expected = [{ id, name: "Market", cwd, look: { ...style, icon } }];
  expect(await phone("projects.list")).toMatchObject(expected);
  expect((await phone("chats.list")).projects).toMatchObject(expected);
  expect(await phone("projects.icon", { projectId: id, icon })).toEqual({ data });
  expect(store.windowProjects()).toEqual([]);
  expect((await window("projects.list"))[0]).not.toHaveProperty("look");
  expect((await window("chats.list")).projects[0].name).toBe("shop");
  const next = await restart();
  expect((await next.phone("chats.list")).projects).toMatchObject(expected);
  expect(await next.phone("projects.icon", { projectId: id, icon })).toEqual({ data: null });
  await next.window("node.publish", empty);
  expect(await next.phone("projects.list")).toMatchObject([{ id, name: "shop" }]);
});

it("keeps remote looks on their own node and ignores another computer's seen ids", async () => {
  const { window, phone, folder } = setup();
  const cwd = folder("shop");
  const { id } = await window("projects.open", { cwd });
  const looks = [{ cwd, name: "Other", ...style, icon }];
  await window("node.publish", { ...shared(cwd), here: false, looks, seen: [id], icons: { [icon]: data } });
  const expected = [{ name: "shop", id }, { id: "node:here:p", name: "Other", look: { ...style, icon } }];
  expect(await phone("projects.list")).toMatchObject(expected);
  expect((await phone("chats.list")).projects).toMatchObject(expected);
  expect((await window("projects.list"))[1].name).toBe("Shop");
  expect(await phone("projects.icon", { projectId: "node:here:p", icon })).toEqual({ data });
  expect(await phone("projects.icon", { projectId: id, icon })).toEqual({ data: null });
});

it("remembers removal across restarts and heartbeats until a project is opened or a chat is used", async () => {
  const { window, phone, folder, restart, engine } = setup();
  vi.useFakeTimers();
  const cwd = folder("shop");
  const one = await window("projects.open", { cwd });
  const two = await window("projects.open", { cwd: folder("second") });
  const create = (commandId: string, projectId: string) => ({
    type: "create", commandId, projectId, harness: "codex", model: "m", runtimeMode: "supervised",
  });
  const { sessionId } = await window("commands.dispatch", create("old", one.id));
  await window("node.publish", empty);
  const first = engine.listPosition();
  const update = { ...empty, looks: [], seen: [one.id, two.id] };
  await vi.advanceTimersByTimeAsync(10);
  await window("node.publish", update);
  expect(engine.listPosition().listRevision).toBeGreaterThan(first.listRevision);
  const removed = engine.listPosition();
  await vi.advanceTimersByTimeAsync(10);
  await window("node.publish", update);
  expect(engine.listPosition()).toEqual(removed);
  expect(await phone("chats.list", { known: { [sessionId]: 1 } })).toMatchObject({ projects: [], ids: [] });
  expect((await window("chats.list")).ids).toEqual([sessionId]);
  const next = await restart();
  expect(await next.phone("projects.list")).toEqual([]);
  const before = next.engine.listPosition();
  const reopened = await next.window("projects.open", { cwd });
  expect(reopened.createdAt).toBeGreaterThan(one.createdAt);
  expect(next.engine.listPosition().listRevision).toBeGreaterThan(before.listRevision);
  expect((await next.phone("chats.list")).ids).toEqual([sessionId]);
  await next.window("commands.dispatch", create("new", two.id));
  await vi.advanceTimersByTimeAsync(10);
  await next.window("node.publish", update);
  expect(await next.phone("projects.list")).toHaveLength(2);
  await next.window("node.publish", { ...update, looks: [{ cwd, ...style }] });
  await next.window("node.publish", update);
  expect(await next.phone("projects.list")).toMatchObject([{ id: two.id }]);
  await next.window("node.publish", empty);
  expect(await next.phone("projects.list")).toHaveLength(2);
});

it("strips client looks, including aliases, before requesting or saving icons", async () => {
  const { window, folder, directory } = setup();
  const client = folder("Documents/projects/upwork/acme");
  const alias = join(directory, "link");
  symlinkSync(client, alias);
  const looks = [client, alias].map(cwd => ({ cwd, name: "Private", ...style, icon: "a".repeat(64) }));
  expect(await window("node.publish", { ...empty, looks })).toEqual({ need: [] });
  expect(readFileSync(join(directory, "node-mirror.json"), "utf8")).not.toContain("Private");
});

it("keeps a client's label and icon out of another phone's view of the same real folder", async () => {
  const { window, phone, folder, store, as } = setup();
  const cwd = folder("shared");
  const alias = join(folder("Documents/projects/upwork"), "client");
  symlinkSync(cwd, alias);
  const { id: projectId } = await window("projects.open", { cwd });
  const other = store.usePhoneCode(store.addPhoneCode(["clients"]).secret, "allowed", "Other")!;
  const allowed = as(() => store.phone({ id: other.id }));
  const looks = [{ cwd: alias, name: "Private", ...style, icon }];
  await window("node.publish", { ...empty, looks, icons: { [icon]: data } });
  expect((await allowed("projects.list"))[0].name).toBe("Private");
  expect(await allowed("projects.icon", { projectId, icon })).toEqual({ data });
  expect((await phone("projects.list"))[0].name).toBe("shared");
  expect((await phone("chats.list")).projects[0]).not.toHaveProperty("look");
  expect(await phone("projects.icon", { projectId, icon })).toEqual({ data: null });
  const pending = [allowed("projects.list"), allowed("chats.list"), allowed("projects.icon", { projectId, icon })];
  store.setPhoneRights(other.id, []);
  const [projects, chats, reply] = await Promise.all(pending);
  expect(projects[0].name).toBe("shared");
  expect(chats.projects[0]).not.toHaveProperty("look");
  expect(reply).toEqual({ data: null });
});

it("keeps one project for a folder the engine already has, also through a link", async () => {
  const { window, phone, folder, directory } = setup();
  const cwd = folder("shop");
  const own = await window("projects.open", { cwd });
  symlinkSync(cwd, join(directory, "link"));
  await window("node.publish", shared(join(directory, "link")));
  expect((await phone("projects.list")).map(({ id }: { id: string }) => id)).toEqual([own.id]);
  expect(await phone("sessions.list", { projectId: own.id })).toHaveLength(1);
});

it("still matches a stored project after its path becomes a link", async () => {
  const { window, phone, folder } = setup();
  const old = folder("old");
  const { id } = await window("projects.open", { cwd: old });
  rmSync(old, { recursive: true });
  const cwd = folder("new");
  symlinkSync(cwd, old);
  const looks = [{ cwd, name: "Market", ...style }];
  await window("node.publish", { ...empty, looks, seen: [id] });
  expect(await phone("projects.list")).toMatchObject([{ id, name: "Market", look: style }]);
  await window("node.publish", { ...shared(cwd), looks, seen: [id] });
  expect((await phone("chats.list")).chats).toMatchObject([{ projectId: id }]);
});

it("keeps both projects of a folder that moved and was opened again", async () => {
  const { window, phone, folder } = setup();
  const old = folder("old");
  const one = await window("projects.open", { cwd: old });
  rmSync(old, { recursive: true });
  const cwd = folder("new");
  const two = await window("projects.open", { cwd });
  symlinkSync(cwd, old);
  await window("node.publish", { ...empty, looks: [{ cwd, ...style }], seen: [one.id, two.id] });
  const kept = await phone("projects.list");
  expect(kept.map(({ id }: { id: string }) => id).sort()).toEqual([one.id, two.id].sort());
  expect(kept).toMatchObject([{ look: style }, { look: style }]);
  await window("node.publish", { ...empty, looks: [], seen: [one.id, two.id] });
  expect(await phone("projects.list")).toEqual([]);
});

it("takes out a removed project whose old chat is still open on the Mac", async () => {
  const { window, phone, folder } = setup();
  const cwd = folder("shop");
  const { id } = await window("projects.open", { cwd });
  await window("node.publish", { ...shared(cwd), looks: [{ cwd, ...style }], seen: [id] });
  expect((await phone("chats.list")).chats).toHaveLength(1);
  await window("node.publish", { ...shared(cwd), looks: [{ cwd, ...style, offRail: true }], seen: [id] });
  expect(await phone("chats.list")).toMatchObject({ projects: [], chats: [] });
});

it("tells phones when a folder that was gone is opened again", async () => {
  const { window, phone, folder, engine } = setup();
  const cwd = folder("shop");
  await window("projects.open", { cwd });
  rmSync(cwd, { recursive: true });
  expect(await phone("projects.list")).toEqual([]);
  folder("shop");
  const before = engine.listPosition().listRevision;
  await window("projects.open", { cwd });
  expect(engine.listPosition().listRevision).toBeGreaterThan(before);
  const after = engine.listPosition().listRevision;
  await window("projects.open", { cwd });
  expect(engine.listPosition().listRevision).toBe(after);
});

it("answers a guessed project of another computer like a hidden one", async () => {
  const { phone } = setup();
  await expect(phone("projects.icon", { projectId: "node:here:guess", icon })).rejects.toThrow("Project not found on this machine");
});

it("keeps a client's look to itself when a link that led there now leads elsewhere", async () => {
  const { window, phone, folder, store, as, engine } = setup();
  const old = folder("old");
  const { id: projectId } = await window("projects.open", { cwd: old });
  rmSync(old, { recursive: true });
  const client = folder("Documents/projects/upwork/acme");
  await window("projects.open", { cwd: client });
  symlinkSync(client, old);
  const other = store.usePhoneCode(store.addPhoneCode(["clients"]).secret, "allowed", "Other")!;
  const allowed = as(() => store.phone({ id: other.id }));
  const open = folder("open");
  const looks = [{ cwd: client, name: "Private", ...style, icon }, { cwd: open, name: "Open", ...style }];
  await window("node.publish", { ...empty, looks, icons: { [icon]: data } });
  expect((await allowed("projects.list"))[0].name).toBe("Private");
  rmSync(old);
  symlinkSync(open, old);
  expect(JSON.stringify([await phone("projects.list"), await phone("chats.list")])).not.toContain("Private");
  expect(await phone("projects.icon", { projectId, icon })).toEqual({ data: null });
  const before = engine.listPosition().listRevision;
  await window("node.publish", { ...empty, looks });
  expect(engine.listPosition().listRevision).toBeGreaterThan(before);
  expect((await phone("projects.list"))[0].name).toBe("Open");
});

it("lets a phone still read the chats of a folder that is gone", async () => {
  const { window, phone, directory } = setup();
  await window("node.publish", shared(join(directory, "gone")));
  expect(await window("projects.list")).toEqual([]);
  expect(await phone("projects.list")).toMatchObject([{ id: "node:here:p", name: "Shop", machine: { name: "Mac", online: true } }]);
  expect(await phone("sessions.list", { projectId: "node:here:p" })).toHaveLength(1);
});

it("drops a window's project from the phone once its chats are gone", async () => {
  const { window, phone, folder } = setup();
  const update = shared(folder("shop"));
  await window("node.publish", update);
  const [{ id: projectId, cwd }] = await phone("projects.list");
  expect(await phone("files.list", { projectId, path: "" })).toBeDefined();
  await window("node.publish", { ...update, projects: [], sessions: [] });
  expect(await phone("projects.list")).toEqual([]);
  // Knowing its id is no longer enough.
  await expect(phone("files.list", { projectId, path: "" })).rejects.toThrow("Project is not registered on this machine");
  await window("projects.open", { cwd });
  expect(await phone("files.list", { projectId, path: "" })).toBeDefined();
});

it("ends the window's turns with the window, also when the engine restarts", async () => {
  const { window, phone, folder, restart } = setup();
  const cwd = folder("shop");
  vi.useFakeTimers();
  await window("node.publish", shared(cwd));
  const [{ id: projectId }] = await phone("projects.list");
  const chat = async (ask = phone) => (await ask("sessions.list", { projectId }))[0];
  const before = await chat();
  await vi.advanceTimersByTimeAsync(46_000);
  const after = await chat();
  expect(after).toMatchObject({ status: "interrupted", runId: null, needsInput: false });
  expect(after.revision).toBeGreaterThan(before.revision);
  expect(await phone("sessions.sync", { sessionId: after.id, revision: before.revision }))
    .toMatchObject({ kind: "snapshot", value: { status: "interrupted", runId: null } });
  await expect(phone("commands.dispatch", { type: "send", commandId: "late", sessionId: after.id, text: "hi" }))
    .rejects.toThrow("needs the MonoCode window");

  // It was only asleep: the same chat, without its text again, is running as before.
  const update = shared(cwd);
  await window("node.publish", { ...update, sessions: update.sessions.map(({ content: _content, ...entry }) => entry) });
  expect(await chat()).toMatchObject({ status: "running", runId: "turn-1", needsInput: true });
  expect(await phone("sessions.sync", { sessionId: after.id })).toMatchObject({ value: { status: "running", runId: "turn-1" } });

  const next = await restart();
  expect(await chat(next.phone)).toMatchObject({ status: "interrupted", needsInput: false });
});

it("hides the window's chats like the engine's own", async () => {
  const { window, phone, folder, store, directory } = setup();
  const cwd = folder("private/shop");
  await window("node.publish", shared(cwd));
  const [{ id: projectId }] = await phone("projects.list");
  const known = { "node:here:chat": 1 };
  store.setHiddenFolders([join(directory, "private")]);
  const gone = async () => {
    await expect(phone("sessions.sync", { sessionId: "node:here:chat" })).rejects.toThrow("Session not found on this machine");
    await expect(phone("commands.dispatch", { type: "send", commandId: "x", sessionId: "node:here:chat", text: "hi" }))
      .rejects.toThrow("Session not found on this machine");
    expect((await phone("sessions.watch", { known, timeoutMs: 0 })).changed).toEqual([{ id: "node:here:chat", revision: -1 }]);
  };
  expect(await phone("projects.list")).toEqual([]);
  await expect(phone("sessions.list", { projectId })).rejects.toThrow("Project is not registered on this machine");
  await gone();

  // Only the chat's own worktree is hidden.
  store.setHiddenFolders([folder("trees")]);
  await window("node.publish", shared(cwd, { worktreeCwd: folder("trees/fix"), updatedAt: 6 }));
  expect(await phone("sessions.list", { projectId })).toEqual([]);
  await gone();

  // The same for what another computer shares.
  store.setHiddenFolders(["/elsewhere/private"]);
  await window("node.publish", { ...shared("/elsewhere/private/shop"), nodeId: "other", here: undefined });
  expect(await window("projects.list")).toMatchObject([{ id: "node:other:p" }]);
  expect((await phone("projects.list")).map(({ id }: { id: string }) => id)).toEqual([projectId]);
  await expect(phone("sessions.list", { projectId: "node:other:p" })).rejects.toThrow("Project not found on this machine");
  await expect(phone("sessions.sync", { sessionId: "node:other:chat" })).rejects.toThrow("Session not found on this machine");
});

it("keeps a chat hidden when the window no longer says which worktree it is in", async () => {
  const { window, phone, folder, store } = setup();
  const cwd = folder("shop");
  store.setHiddenFolders([folder("trees")]);
  await window("node.publish", shared(cwd, { worktreeCwd: folder("trees/fix") }));
  const [{ id: projectId }] = await phone("projects.list");
  expect(await phone("sessions.list", { projectId })).toEqual([]);
  // A row from the history: a newer version, without its text.
  const update = shared(cwd, { updatedAt: 9 });
  await window("node.publish", { ...update, sessions: update.sessions.map(({ content: _content, ...entry }) => entry) });
  expect(await phone("sessions.list", { projectId })).toEqual([]);
  await expect(phone("sessions.sync", { sessionId: "node:here:chat" })).rejects.toThrow("Session not found on this machine");
});

it("hides a folder another computer writes with a ~", async () => {
  const { window, phone, store } = setup();
  await window("node.publish", { ...shared("~/private/shop"), nodeId: "other", here: undefined });
  expect(await phone("projects.list")).toHaveLength(1);
  store.setHiddenFolders([join(homedir(), "private")]);
  expect(await phone("projects.list")).toEqual([]);
  await expect(phone("sessions.sync", { sessionId: "node:other:chat" })).rejects.toThrow("Session not found on this machine");
});

it("has a phone ask again once a folder is hidden", async () => {
  const { window, phone, folder } = setup();
  const cwd = folder("shop");
  await window("node.publish", shared(cwd));
  for (const hidden of [true, false]) {
    const { bootId, listRevision } = await phone("sessions.watch", { known: {} });
    const waiting = phone("sessions.watch", { known: {}, bootId, listRevision, timeoutMs: 5_000 });
    await window("phones.hide", { folder: cwd, hidden });
    expect(await waiting).toMatchObject({ timedOut: false, listRevision: listRevision + 1 });
    expect(await phone("projects.list")).toHaveLength(hidden ? 0 : 1);
  }
});

it("never hands the window what a removed phone asked for", async () => {
  const { window, phone, folder, store } = setup();
  await window("node.publish", shared(folder("shop")));
  const send = (commandId: string) => phone("commands.dispatch", { type: "send", commandId, sessionId: "node:here:chat", text: "hi" });
  const first = send("one");
  expect((await window("node.commands", { nodeId: "here", timeoutMs: 0 })).commands).toMatchObject([{ commandId: "one" }]);
  await window("node.ack", { nodeId: "here", commandId: "one", receipt: { accepted: true } });
  expect(await first).toMatchObject({ commandId: "one" });
  const second = expect(send("two")).rejects.toThrow();
  await setImmediate();
  await window("phones.remove", { id: store.devices()[0].id });
  expect((await window("node.commands", { nodeId: "here", timeoutMs: 0 })).commands).toEqual([]);
  await second;
});

it.each(["chat", "clients", "folder", "link"])("checks %s access again before handing a command to the window", async (change) => {
  const { window, phone, folder, store } = setup();
  const [{ id }] = store.devices();
  const cwd = folder(change === "clients" ? "Documents/projects/upwork/acme" : "shop");
  if (change === "clients") await window("phones.allow", { id, clients: true });
  if (change === "link") store.setHiddenFolders([folder("private")]);
  await window("node.publish", shared(cwd));
  const answer = phone("commands.dispatch", {
    type: "send", commandId: "waiting", sessionId: "node:here:chat", text: "hi",
  }).catch((error: Error) => error.message);
  if (change === "link") {
    rmSync(cwd, { recursive: true });
    symlinkSync(folder("private"), cwd);
  } else if (change === "folder") {
    store.setHiddenFolders([cwd]);
  } else {
    store.setPhoneRights(id, change === "chat" ? [] : ["chat"]);
  }
  expect((await window("node.commands", { nodeId: "here", timeoutMs: 0 })).commands).toEqual([]);
  expect(await answer).toContain("no longer allowed");
});

it("never makes a project of a client's folder", async () => {
  const { window, folder, store, directory, engine } = setup();
  const client = folder("Documents/projects/upwork/acme");
  symlinkSync(client, join(directory, "link"));
  // Left out, not refused: the window may not have heard yet that it was switched off.
  expect(await window("node.publish", shared(client))).toEqual({ need: [] });
  expect(await window("node.publish", { ...shared(folder("open"), { worktreeCwd: client }) })).toEqual({ need: [] });
  expect(engine.mirror.windowChats()).toEqual([]);
  await expect(window("node.publish", { ...shared(client), here: undefined })).rejects.toThrow("Client projects cannot be mirrored");
  await window("node.publish", shared(join(directory, "link")));
  expect(store.windowProjects().map(({ cwd }) => cwd)).toEqual([join(directory, "open")]);
});

it("shows the window's client chats only to a phone that may see them, until it may not", async () => {
  const { window, phone, folder, store, restart } = setup();
  const client = folder("Documents/projects/upwork/acme");
  const [first] = store.devices();
  const other = store.usePhoneCode(store.addPhoneCode(["chat", "files", "edit", "full"]).secret, "key-other", "Other")!;
  await window("phones.allow", { id: first.id, clients: true });
  expect(await window("node.publish", shared(client))).toEqual({ need: [], clients: true });
  const list = await phone("chats.list");
  expect(list.projects).toMatchObject([{ cwd: client }]);
  expect(list.ids).toHaveLength(1);
  expect((await phone("sessions.sync", { sessionId: list.ids[0] })).kind).toBe("snapshot");
  expect(await phone("files.list", { projectId: list.projects[0].id, path: "" })).toBeTruthy();

  // It also comes back from the disk, for the same phone alone.
  const next = await restart();
  const as = (id: string) => next.engine && next.as(() => store.phone({ id }));
  expect((await as(first.id)("chats.list")).ids).toEqual(list.ids);
  expect((await as(other.id)("chats.list"))).toMatchObject({ projects: [], ids: [] });
  await expect(as(other.id)("sessions.sync", { sessionId: list.ids[0] })).rejects.toThrow("Session not found");

  // The ids are for phones, so another computer that has one gets nothing for it.
  for (const params of [{ sessionId: list.ids[0] }, { projectId: "node:here:p" }]) {
    await expect(next.window(params.sessionId ? "sessions.sync" : "sessions.list", params)).rejects.toThrow("Not found");
  }
  await expect(next.window("sessions.sync", { sessionId: [list.ids[0]] })).rejects.toThrow("Invalid request");

  // Full control changes nothing about it. What the phone waits for when it is switched off doesn't arrive.
  expect((await next.window("phones.allow", { id: first.id, allow: ["full"] })).phones
    .find((item: { id: string }) => item.id === first.id).rights).toEqual(["chat", "files", "edit", "full", "clients"]);
  const place = { projectId: list.projects[0].id, cols: 80, rows: 24 };
  const { id: terminal } = await as(first.id)("terminal.open", place);
  let from = 0;
  for (let quiet = false; !quiet;) {
    const read = await as(first.id)("terminal.read", { id: terminal, from, timeoutMs: 700 });
    quiet = read.next === from;
    from = read.next;
  }
  const output = as(first.id)("terminal.read", { id: terminal, from, timeoutMs: 20_000 });
  await as(first.id)("terminal.write", { id: terminal, data: "echo secret\n" });
  while (next.engine.terminals.find(first.id, terminal).length === from) await setImmediate();
  // Something was said already, and the read only waits for the rest of it.
  const restarted = vi.spyOn(next.link, "restart");
  await next.window("phones.allow", { id: first.id, clients: false });
  expect(restarted.mock.calls).toEqual([[first.id]]);
  expect(await output).toEqual({ data: "", next: from, ended: true });
  expect(next.engine.terminals.devices()).toEqual([]);
  expect((await as(first.id)("chats.list"))).toMatchObject({ projects: [], ids: [] });
  await expect(as(first.id)("sessions.sync", { sessionId: list.ids[0] })).rejects.toThrow("Session not found");
  await expect(as(first.id)("files.list", { projectId: list.projects[0].id, path: "" })).rejects.toThrow("Project is not registered");
  expect(await next.window("node.publish", shared(client))).toEqual({ need: [] });
  expect(next.engine.mirror.windowChats()).toEqual([]);
});

it("records a step before starting it and warns if the engine stopped before recording the answer", async () => {
  const { window, folder, engine, restart } = setup();
  const { id: projectId } = await window("projects.open", { cwd: folder("shop") });
  const step = { projectId, action: "discardAll", commandId: "tap" };
  let finish!: () => void;
  vi.spyOn(engine, "withIdleProject").mockImplementation(() => new Promise<void>((done) => { finish = done; }));
  const running = window("git.action", step);
  await setImmediate();
  const next = await restart();
  const run = vi.spyOn(next.engine, "withIdleProject").mockResolvedValue(undefined);
  const retry = next.window("git.action", step);
  finish();
  await expect(retry).rejects.toThrow(/may already have been done.*look.*before trying again/i);
  await running;
  expect(run).not.toHaveBeenCalled();
});

it("checks a saved answer against what the phone can see after a restart", async () => {
  const { window, phone, store, folder, restart } = setup();
  const [{ id }] = store.devices();
  await window("phones.allow", { id, allow: ["full"] });
  const step = { folder: folder("work"), name: "app", commandId: "tap" };
  const made = await phone("projects.create", step);
  const next = await restart();
  const again = next.as(() => store.phone({ id }));
  store.setHiddenFolders([made.cwd]);
  await expect(again("projects.create", step)).rejects.toThrow("Folder not found on this machine");
  store.setHiddenFolders([]);
  expect(await again("projects.create", step)).toEqual(made);
});

it("copies again when the engine stopped halfway, and only then", async () => {
  const { window, engine, restart } = setup();
  const running = { id: "job", name: "app", cwd: "/work/app", state: "running" as const };
  vi.spyOn(engine.sources, "clone").mockResolvedValueOnce(running)
    .mockResolvedValueOnce({ ...running, id: "other", state: "done", projectId: "made" });
  const step = { from: "https://example.com/a/app", folder: "/work" };
  expect(await window("projects.clone", { ...step, commandId: "cut" })).toEqual(running);
  await window("projects.clone", { ...step, commandId: "done" });
  // Stopped by the person, and so many steps later that only the database still knows it.
  vi.spyOn(engine.sources, "create").mockResolvedValue({ id: "made" });
  for (let i = 0; i < 201; i++) await window("projects.create", { commandId: String(i) });
  expect(await window("projects.clone", { ...step, commandId: "cut" })).toEqual(running);
  await new Promise((done) => setTimeout(done, 5));
  const next = await restart();
  const clone = vi.spyOn(next.engine.sources, "clone").mockResolvedValue({ ...running, id: "new" });
  expect(await next.window("projects.clone", { ...step, commandId: "done" })).toMatchObject({ state: "done" });
  expect(clone).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++) {
    expect(await next.window("projects.clone", { ...step, commandId: "cut" })).toMatchObject({ id: "new" });
  }
  expect(clone).toHaveBeenCalledTimes(1);
});

it("dates what is left to remove from when the person removed the phone", async () => {
  const { window, store } = setup();
  const [{ id }] = store.devices();
  store.setPhonePlaces(id, { machines: [{ room: "there", device: "x" }], unsure: [] });
  await expect(window("phones.remove", { id, age: -1 })).rejects.toThrow("Invalid age");
  const [{ age }] = (await window("phones.remove", { id, age: 60_000 })).removals!;
  expect(age).toBeGreaterThanOrEqual(60_000);
  expect(age).toBeLessThan(70_000);
});

it("replays a long Git error after a restart without exposing the tail of a hidden one", async () => {
  const { window, engine, folder, restart, store, phone } = setup();
  const [{ id }] = store.devices();
  store.setPhoneRights(id, ["edit"]);
  const { id: projectId } = await window("projects.open", { cwd: folder("shop") });
  const step = { projectId, action: "stageAll" };
  const hidden = folder("hidden");
  const message = "x".repeat(20_000) + "File is locked";
  vi.spyOn(engine, "withIdleProject").mockRejectedValueOnce(new Error(`${hidden}/${message.repeat(2)}`))
    .mockRejectedValueOnce(new Error(message));
  store.setHiddenFolders([hidden]);
  const ask = (call: typeof phone, commandId: string) => call("git.action", { ...step, commandId })
    .catch((error: Error) => error.message);
  const refused = "This didn't work. The computer can show why";
  expect(await ask(phone, "private")).toEqual(refused);
  expect(await ask(phone, "long")).toEqual(message);
  const next = await restart();
  const again = next.as(() => store.phone({ id }));
  expect(await ask(again, "private")).toEqual(refused);
  expect(await ask(again, "long")).toEqual(message);
});

it("sweeps successful and failed steps together after a day and leaves chat receipts alone", async () => {
  const { window, store, engine } = setup();
  const chat = { commandId: "tap", sessionId: "chat", revision: 1 };
  store.recordReceipt("signature", chat);
  const create = vi.spyOn(engine.sources, "create").mockResolvedValue({ id: "made" })
    .mockRejectedValueOnce(new Error("Taken"));
  vi.useFakeTimers();
  const before = vi.getTimerCount();
  const ask = (commandId: string) => window("projects.create", { commandId });
  await expect(ask("tap")).rejects.toThrow("Taken");
  for (let i = 0; i < 4; i++) await ask(String(i));
  expect(vi.getTimerCount() - before).toBeLessThanOrEqual(1);
  vi.setSystemTime(Date.now() + 24 * 3600_000 - 1);
  await expect(ask("tap")).rejects.toThrow("Taken");
  vi.setSystemTime(Date.now() + 1);
  expect(await ask("tap")).toEqual({ id: "made" });
  expect(create).toHaveBeenCalledTimes(6);
  expect(store.receipt("tap", "signature")).toEqual(chat);
  expect(store.db.prepare("SELECT count(*) AS n FROM receipts").get()!.n).toBe(2);
});

it("types each terminal write once per writer and still takes unnumbered input", async () => {
  vi.stubEnv("SHELL", "/bin/sh");
  const { window, phone, folder, store } = setup();
  vi.unstubAllEnvs();
  await window("phones.allow", { id: store.devices()[0].id, allow: ["full"] });
  const project = await window("projects.open", { cwd: folder("shop") });
  const open = { projectId: project.id, cols: 80, rows: 24, commandId: "open" };
  const { id } = await phone("terminal.open", open);
  expect((await phone("terminal.open", open)).id).toBe(id);
  expect(store.db.prepare("SELECT count(*) AS n FROM receipts").get()!.n).toBe(0);
  const write = (data: string, writer?: unknown, seq?: unknown) => phone("terminal.write", { id, data, writer, seq });
  await write("echo typed-$((0", "first", 1);
  await write("+1", "first", 2);
  expect(await write("+1", "first", 2)).toEqual({});
  await write("+2", "first", 1);
  await write("+4", "next", 1);
  await write("+2", "first", 1);
  await write("))\r");
  let text = "";
  for (let from = 0; !/typed-\d+/.test(text);) {
    const news = await phone("terminal.read", { id, from, timeoutMs: 5_000 });
    text += news.data;
    from = news.next;
    if (news.ended || !news.data) break;
  }
  expect(text).toContain("typed-5");
  for (const [writer, seq] of [["a"], [undefined, 1], ["", 1], ["a".repeat(65), 1], [42, 1],
    ["a", null], ["a", 0], ["a", 1.5], ["a", Number.MAX_SAFE_INTEGER + 1]]) {
    await expect(write("x", writer, seq)).rejects.toThrow("Invalid request");
  }
});

it("manages phones for the window", async () => {
  const { window, phone, store, directory, folder } = setup();
  const [{ id, name }] = store.devices();
  expect((await window("environment.describe")).capabilities).toContain("phones");
  expect((await phone("environment.describe")).capabilities).not.toContain("phones");
  expect(await window("phones.get")).toEqual({
    state: "off", hidden: [], removals: [], phones: [{ id, name, rights: ["chat", "files"], online: false, age: expect.any(Number) }],
  });
  await expect(window("phones.code", { allow: ["chat"] })).rejects.toThrow("switched off");
  await expect(window("phones.setup", { relay: "http://example.com" })).rejects.toThrow("https://");
  await expect(window("phones.setup", { off: "yes" })).rejects.toThrow("Invalid switch");

  // Nothing listens there, so it only tries.
  saveRelayConfig(directory, { relay: "http://127.0.0.1:9", name: "Test Mac" });
  expect(await window("phones.setup", { join: "key" })).toMatchObject({ state: "connecting", relay: "http://127.0.0.1:9", name: "Test Mac", join: true });
  const code = await window("phones.code", { allow: ["edit"] });
  expect(new URL(code.link).searchParams.get("s")).toBe(code.secret);
  expect(await window("phones.used", { secret: code.secret })).toBeNull();
  const used = store.usePhoneCode(code.secret, "another-key", "New phone")!;
  expect(await window("phones.used", { secret: code.secret })).toEqual({ id: used.id, name: "New phone" });
  expect(used.rights).toEqual(["files", "edit"]);
  await expect(window("phones.used", { secret: "nope" })).rejects.toThrow("no longer valid");
  expect(await window("phones.cancel", { secret: code.secret })).toEqual({ id: used.id, name: "New phone" });
  const unseen = await window("phones.code", { allow: ["chat"] });
  expect(await window("phones.cancel", { secret: unseen.secret })).toBeNull();
  await expect(window("phones.used", { secret: unseen.secret })).rejects.toThrow("no longer valid");
  await expect(window("phones.code", { allow: ["admin"] })).rejects.toThrow('Unknown right "admin"');
  expect(JSON.stringify(await window("phones.setup", { off: true }))).not.toContain('"key"');

  expect((await window("phones.remove", { id })).phones.map((left: { id: string }) => left.id)).toEqual([used.id]);
  await expect(phone("projects.list")).rejects.toThrow("revoked");
  await expect(window("phones.remove", { id })).rejects.toThrow("already gone");

  const secret = folder("secret");
  expect((await window("phones.hide", { folder: secret })).hidden).toEqual([secret]);
  await expect(window("phones.hide", { folder: `${secret}s` })).rejects.toThrow("Folder not found");
  expect((await window("phones.hide", { folder: secret, hidden: false })).hidden).toEqual([]);
});

it("passes the codes of other machines on to a phone, once", async () => {
  const { window, phone, store } = setup();
  const [{ id }] = store.devices();
  const other = store.usePhoneCode(store.addPhoneCode(["chat"]).secret, "other-key", "Other phone")!;
  const [room, key, secret, elsewhere] = ["r", "m", "s", "e"].map((letter) => letter.repeat(43));
  const link = (at: string) => `monocode://connect?v=1&r=https%3A%2F%2Frelay.example&i=${at}&m=${key}&s=${secret}&n=Pi`;
  expect(await phone("phones.machines")).toEqual({ links: [] });
  const before = await phone("chats.list");
  expect(before).not.toHaveProperty("offers");

  for (const bad of ["https://example.com", link("short"), link(room).replace("https", "http"), link(room).replace("v=1", "v=2"), 4]) {
    await expect(window("phones.offer", { id, link: bad, lasts: 1_000, allow: ["chat", "files"] })).rejects.toThrow(/Invalid code|https/);
  }
  await expect(window("phones.offer", { id, link: link(room), lasts: 86_400_000, allow: ["chat", "files"] })).rejects.toThrow("Invalid time");
  await expect(window("phones.offer", { id: "gone", link: link(room), lasts: 1_000, allow: [] })).rejects.toThrow("already gone");
  // A code with rights the phone has had until just now.
  await expect(window("phones.offer", { id, link: link(room), lasts: 60_000, allow: ["full"] })).rejects.toThrow("something else now");
  await window("phones.offer", { id, link: link(room), lasts: 60_000, allow: ["files", "chat"] });

  // The list moved, so a phone that is waiting for news looks again.
  const after = await phone("chats.list");
  expect(after.offers).toBe(true);
  expect(after.listRevision).toBeGreaterThan(before.listRevision);
  expect(await window("chats.list")).not.toHaveProperty("offers");
  expect(await phone("phones.machines")).toEqual({ links: [link(room)] });
  await expect(window("phones.machines")).rejects.toThrow("only for phones");
  await expect(phone("phones.offer", { id, link: link(room), lasts: 1_000 })).rejects.toThrow("only be done on the computer");

  // A phone can't make up machines: only the one it was offered counts, and only once a window looked there.
  const [device, truth] = ["1", "2"].map((digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`);
  const mine = async () => (await window("phones.get")).phones.find((one: { id: string }) => one.id === id);
  await expect(phone("phones.machines", { have: [{ room, device: "mine" }] })).rejects.toThrow("Invalid machines");
  expect(await phone("phones.machines", { have: [{ room, device: truth }] })).toEqual({ links: [link(room)] });
  expect(await phone("phones.machines", { have: [{ room, device }, { room: elsewhere, device }] })).toEqual({ links: [link(room)] });
  const code = { room, code: secret, until: expect.any(Number) };
  expect(await mine()).toMatchObject({ unsure: [code, { room, device }] });
  expect(await mine()).not.toHaveProperty("machines");
  await expect(phone("phones.checked", { id, clue: { room, device }, device })).rejects.toThrow("only be done on the computer");
  await expect(window("phones.checked", { id, clue: { room } })).rejects.toThrow("Invalid place");
  await window("phones.checked", { id, clue: { room, device } });
  expect((await mine()).unsure).toEqual([code]);
  // It isn't there, so it still needs the code: it was removed there and hadn't heard yet.
  expect((await phone("chats.list")).offers).toBe(true);

  // Removed before the window knew who used the code: the code itself leads there.
  await window("phones.offer", { id: other.id, link: link(elsewhere), lasts: 1_000, allow: ["chat"] });
  expect((await window("phones.remove", { id: other.id })).removals).toEqual([
    { ...code, room: elsewhere, at: expect.any(Number), age: expect.any(Number) },
  ]);
  await window("phones.checked", { id: other.id, clue: { room: elsewhere, code: secret }, device });
  expect((await window("phones.removed", { clue: { room, code: secret } })).removals).toHaveLength(1);
  expect((await window("phones.removed", { clue: { room: elsewhere, code: secret } })).removals).toEqual([]);

  await window("phones.checked", { id, clue: { room, device: truth }, device: truth });
  expect(await phone("chats.list")).not.toHaveProperty("offers");
  expect(await phone("phones.machines")).toEqual({ links: [] });
  await window("phones.checked", { id, clue: { room, code: secret }, device: truth });
  await window("phones.checked", { id, clue: { room, code: secret }, device: truth });
  expect(await mine()).toMatchObject({ machines: [{ room, device: truth }] });
  expect(await mine()).not.toHaveProperty("unsure");
  expect((await window("phones.remove", { id })).removals).toEqual([
    { room, device: truth, at: expect.any(Number), age: expect.any(Number) },
  ]);
});

it("stops passing on a code whose time is over, and still hears who used it", async () => {
  const { window, phone, store } = setup();
  const [{ id }] = store.devices();
  const room = "r".repeat(43);
  vi.useFakeTimers({ toFake: ["Date"] });
  await window("phones.offer", {
    id, lasts: 1_000, allow: ["chat", "files"], link: `monocode://connect?v=1&r=https://relay.example&i=${room}&m=${room}&s=${room}`,
  });
  vi.setSystemTime(Date.now() + 1_001);
  expect(await phone("chats.list")).not.toHaveProperty("offers");
  expect(await phone("phones.machines", { have: [{ room, device: id }] })).toEqual({ links: [] });
  expect((await window("phones.get")).phones[0].unsure).toHaveLength(2);

  // Here a day later: this machine still knows who used its own code, until that phone is gone.
  const own = store.addPhoneCode(["chat"]);
  const used = store.usePhoneCode(own.secret, "a-key", "Phone")!;
  vi.setSystemTime(Date.now() + 86_400_000);
  store.addPhoneCode(["chat"]);
  expect(await window("phones.cancel", { secret: own.secret })).toEqual({ id: used.id, name: "Phone" });
  await window("phones.remove", { id: used.id });
  expect(await window("phones.cancel", { secret: own.secret })).toEqual({ id: used.id, name: "" });
});

it("tells where a phone said it is from where only its code led", async () => {
  const { window, phone, store } = setup();
  const [{ id }] = store.devices();
  const [room, code] = ["r".repeat(43), "s".repeat(43)];
  const [first, second] = ["1", "2"].map((digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`);
  const mine = async () => (await window("phones.get")).phones.find((one: { id: string }) => one.id === id).machines;
  await window("phones.checked", { id, clue: { room, code }, device: first, guess: true });
  expect(await mine()).toEqual([{ room, device: first, guess: true }]);
  // Its own word for the same place makes it sure.
  await phone("phones.machines", { have: [{ room, device: first }] });
  await window("phones.checked", { id, clue: { room, device: first }, device: first });
  await window("phones.checked", { id, clue: { room, code }, device: first, guess: true });
  expect(await mine()).toEqual([{ room, device: first }]);

  // It got there with another code: what the first one left there has to go.
  store.setPhonePlaces(id, { machines: [{ room, device: first, guess: true }], unsure: [{ room, device: second }] });
  await window("phones.checked", { id, clue: { room, device: second }, device: second });
  expect(await mine()).toEqual([{ room, device: second }]);
  expect((await window("phones.get")).removals).toMatchObject([{ room, device: first }]);
});

it("changes what a phone may do", async () => {
  const { window, phone, store } = setup();
  const [{ id }] = store.devices();
  const before = await phone("chats.list");
  expect(before.rights).toEqual(["chat", "files"]);
  expect((await window("chats.list")).rights).toEqual(["chat", "files", "edit", "full", "clients"]);
  expect((await window("phones.allow", { id, allow: ["full"] })).phones[0].rights).toEqual(["chat", "files", "edit", "full"]);
  // Its list moved, so a phone that is waiting for news hears it.
  const after = await phone("chats.list");
  expect(after.rights).toEqual(["chat", "files", "edit", "full"]);
  expect(after.listRevision).toBeGreaterThan(before.listRevision);
  await expect(phone("phones.allow", { id, allow: ["full"] })).rejects.toThrow("only be done on the computer");
  await expect(window("phones.allow", { id, allow: "full" })).rejects.toThrow("Invalid rights");
  await expect(window("phones.allow", { id })).rejects.toThrow("Invalid rights");
  await expect(window("phones.allow", { id, clients: "yes" })).rejects.toThrow("Invalid rights");
  await expect(window("phones.allow", { id, allow: ["admin"] })).rejects.toThrow('Unknown right "admin"');
  await expect(window("phones.allow", { id: "gone", allow: [] })).rejects.toThrow("already gone");
  expect((await window("phones.allow", { id, allow: [] })).phones[0].rights).toEqual([]);
});

it("keeps a machine for a phone that was connected here twice", async () => {
  const { window, store } = setup();
  const [{ id }] = store.devices();
  const again = store.usePhoneCode(store.addPhoneCode(["chat"]).secret, "new-key", "Same phone")!;
  const place = { room: "r".repeat(43), device: "11111111-1111-4111-8111-111111111111" };
  store.setPhonePlaces(id, { machines: [place, { ...place, room: "old" }], unsure: [] });
  store.setPhonePlaces(again.id, { machines: [], unsure: [place] });
  expect((await window("phones.remove", { id })).removals).toEqual([
    { ...place, room: "old", at: expect.any(Number), age: expect.any(Number) },
  ]);
  expect((await window("phones.remove", { id: again.id })).removals).toMatchObject([{ ...place, room: "old" }, place]);
});

it("lists a window chat's waiting approval for a phone, not for a computer", async () => {
  const { window, phone, folder } = setup();
  const update = shared(folder("shop"));
  const block = { id: "a", role: "approval", text: "Run tests", approval: { requestId: 3 } };
  (update.sessions[0].content.session.blocks as object[]).push(block);
  await window("node.publish", update);
  const list = await phone("chats.list");
  expect(list.ids).toEqual(["node:here:chat"]);
  expect(list.chats).toMatchObject([{
    projectId: list.projects[0].id, line: "Run tests",
    request: { kind: "approval", runId: "turn-1", requestId: 3, title: "Run tests", count: 1 },
  }]);
  expect(await window("chats.list")).toMatchObject({ projects: [], ids: [], chats: [] });
});

it("moves a chat a phone already has once its folder is back", async () => {
  const { window, phone, folder, directory } = setup();
  const update = shared(join(directory, "shop"));
  await window("node.publish", update);
  const before = await phone("chats.list");
  const known = { "node:here:chat": before.chats[0].revision };
  const cwd = folder("shop");
  await window("node.publish", update);
  const after = await phone("chats.list", { known });
  expect(after.projects).toMatchObject([{ cwd }]);
  expect(after.projects[0].id).not.toBe(before.projects[0].id);
  expect(after.chats).toMatchObject([{ id: "node:here:chat", projectId: after.projects[0].id }]);
  known["node:here:chat"] = after.chats[0].revision;
  await window("node.publish", update);
  expect((await phone("chats.list", { known })).chats).toEqual([]);
});

it("switches no branch under a chat running in the window", async () => {
  const { window, phone, folder, engine } = setup();
  const cwd = folder("shop");
  await window("node.publish", shared(cwd));
  const [{ id }] = await phone("projects.list");
  const action = vi.fn(async () => {});
  await expect(engine.withIdleProject(id, action, cwd)).rejects.toThrow("Wait for running host sessions");
  expect(action).not.toHaveBeenCalled();

  // A new worktree, or another one than the chat's, is not in its way.
  const other = folder("shop-worktrees/fix");
  await engine.withIdleProject(id, action);
  await engine.withIdleProject(id, action, other);
  expect(action).toHaveBeenCalledTimes(2);
  await window("node.publish", shared(cwd, { worktreeCwd: other, updatedAt: 6 }));
  await expect(engine.withIdleProject(id, action, other)).rejects.toThrow("Wait for running host sessions");
  await engine.withIdleProject(id, action, cwd);

  // Deeper in the same checkout still counts.
  for (const repo of [cwd, other]) mkdirSync(join(repo, ".git"));
  await window("node.publish", shared(cwd, { worktreeCwd: folder("shop/src"), updatedAt: 7 }));
  await expect(engine.withIdleProject(id, action, cwd)).rejects.toThrow("Wait for running host sessions");

  // So does a chat in another project of the window, in a folder of the same checkout.
  const inside = folder("shop/packages/app");
  await window("node.publish", shared(inside, { updatedAt: 8 }));
  await expect(engine.withIdleProject(id, action, cwd)).rejects.toThrow("Wait for running host sessions");
  await engine.withIdleProject(id, action, other);
  await window("node.publish", shared(inside, { status: "idle", updatedAt: 9 }));
  await engine.withIdleProject(id, action, cwd);
  expect(action).toHaveBeenCalledTimes(5);
});
