// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { HostCommand, RemoteMachine } from "../../connections/model/protocol";
import { rememberRemoteProject } from "../../connections/model/remoteProjects";
import { savePinnedProjects } from "../../projects/model/recents";
import { notifyTabGroupLogosChanged, saveTabGroupLabel } from "../../workspace/model/tabGroups";
import { ensureRuntime, resetRuntimes, type AppTurnHooks } from "../../sessions/runtime/appRuntimes";
import type { TurnSink } from "../../sessions/runtime/runtimeTypes";
import { SessionStateStore } from "../../sessions/model/sessionStateStore";
import type { Session } from "../../sessions/model/session";
import { listSessionsByProject, peekSession, type SessionSummary } from "../../sessions/data/sessionStore";
import { PhoneHubSettings } from "../ui/PhoneHubSettings";
import { usePhoneHub } from "./usePhoneHub";
import { configurePhoneHub } from "./settings";
import type { HubEntry } from "./phoneHub";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../../platform/tauri/platform", () => ({
  IS_MAC: true, IS_WIN: false, IS_LINUX: false, MOD: "⌘", ALT: "⌥", SHIFT: "⇧",
}));
vi.mock("../../sessions/data/sessionStore", () => ({
  listSessionsByProject: vi.fn(), peekSession: vi.fn(),
}));
const local = { id: "local-engine", name: "Local", endpoint: "", environmentId: "local" };
const hub = { id: "hub", name: "Vivobook", endpoint: "", environmentId: "remote" };
const row: SessionSummary = {
  id: "live", cwd: "/work/live", model: "test", title: "Live", runtimeMode: "supervised",
  harness: "claude", createdAt: Date.now(), updatedAt: Date.now(),
};
const saved = { ...row, id: "saved", cwd: "/work/saved" };
const chat: Session = { ...row, modelSettings: {}, blocks: [{ id: "m", role: "user", text: "Hi" }] };
const recents = [row, saved].map(({ cwd }) => ({ path: cwd, openedAt: Date.now() }));
const loaded = new Set([row.cwd]);
let store: SessionStateStore;
let root: Root;
let container: HTMLDivElement;
let history: SessionSummary[];
let machines: RemoteMachine[];
let publications: { nodeId: string; sessions: HubEntry[]; looks: { cwd: string; name?: string }[]; seen?: string[] }[];
let failNextPublish: boolean;
let aliases: Set<string>;
let deliver: (result: { commands: HostCommand[] }) => void;
function Workspace() {
  usePhoneHub(store, history, recents, loaded, true);
  return createElement(PhoneHubSettings, { machines, loaded: true });
}
const render = () => act(async () => root.render(createElement(Workspace)));
const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]')!;
const click = async () => {
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label^="Phone hub:"]');
  if (trigger && !trigger.getAttribute("aria-label")?.includes("Vivobook")) {
    await act(async () => trigger.click());
    const option = [...document.querySelectorAll('[role="option"]')].find(item =>
      item.textContent?.includes("Vivobook")) as HTMLButtonElement | undefined;
    if (!option) throw new Error("missing Vivobook in the phone hub menu");
    await act(async () => option.click());
  }
  await act(async () => toggle().click());
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  localStorage.clear();
  machines = [local, hub];
  history = [row];
  publications = [];
  failNextPublish = false;
  aliases = new Set(["/alias"]);
  store = new SessionStateStore([chat]);
  vi.mocked(invoke).mockImplementation(async (cmd, input) => {
    if (cmd === "remote_machines") return machines;
    if (cmd === "home_dir") return "/Users/me";
    if (cmd === "sync_project_origins") return ["Laptop", {}, {}];
    if (cmd === "operator_path_canonical") {
      const { path } = input as { path: string };
      const resolved = path.replace(/\/\.$/, "");
      if (resolved === "/broken") return path; // Native fallback on canonicalize error.
      if (resolved === "/unreadable") throw new Error("permission denied");
      return aliases.has(resolved) ? "/Users/me/Documents/projects/upwork/client" : resolved;
    }
    if (cmd !== "remote_request") throw new Error(cmd);
    const { machineId, method, params } = input as { machineId: string; method: string; params: typeof publications[number] };
    if (machineId !== hub.id && machineId !== local.id) throw new Error("Unexpected machine");
    if (method === "node.publish") {
      publications.push(params);
      if (failNextPublish) {
        failNextPublish = false;
        throw new Error("Hub unavailable");
      }
      return { need: [] };
    }
    if (method === "node.commands") return new Promise(resolve => { deliver = resolve; });
    if (method === "node.ack") return { ok: true };
    throw new Error(method);
  });
  vi.mocked(listSessionsByProject).mockResolvedValue([saved]);
  vi.mocked(peekSession).mockResolvedValue({ ...chat, ...saved });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.querySelectorAll("[data-dialog-popover]").forEach(node => node.parentElement?.remove());
  resetRuntimes();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("delivers a hidden window's approval without waiting for any polling timer", async () => {
  Object.defineProperty(document, "hidden", { value: true, configurable: true });
  const allow = vi.fn();
  let turn!: TurnSink;
  const hooks: AppTurnHooks = {
    startTurn: (_, __, sink) => new Promise(() => { turn = sink; }),
    cancelTurn: async () => undefined, killTurn: async () => undefined,
    steerTurn: async () => undefined, respondApproval: allow,
    respondQuestion: () => undefined, changed: () => undefined,
  };
  const runtime = ensureRuntime(chat, () => hooks);
  runtime.dispatch({ type: "send", message: { id: "message", text: "Hi", attachments: [] } });
  turn.accepted();
  await render();
  await click();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500);
    turn.event({ type: "approval.requested", requestId: 11, title: "Run tests" });
    store.update([{ ...chat, blocks: [
      ...chat.blocks, { role: "approval", text: "Run tests", id: "a", approval: { requestId: 11 } },
    ] }]);
  });
  const ask = publications[1].sessions.find(entry => entry.summary.id === chat.id)!;
  expect(ask.summary).toMatchObject({ needsInput: true, status: "running", runId: "turn-1" });
  expect(ask.content?.session.blocks.at(-1)?.approval?.requestId).toBe(11);
  await act(async () => {
    deliver({ commands: [{
      type: "approve", sessionId: chat.id, requestId: 11, decision: "allow",
      runId: ask.summary.runId!, commandId: "allow",
    }] });
  });
  expect(allow).toHaveBeenCalledExactlyOnceWith(chat.id, 11, "allow");
  expect(invoke).toHaveBeenCalledWith("remote_request", {
    machineId: "hub", method: "node.ack", params: {
      commandId: "allow", nodeId: publications[0].nodeId, receipt: { accepted: true },
    },
  });
  Reflect.deleteProperty(document, "hidden");
});

it("does no hub work until this Mac is switched on", async () => {
  machines = [local];
  await render();
  expect(toggle().disabled).toBe(false);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(container.textContent).toContain("This Mac");
  expect(container.textContent).toContain(
    "Your phone sees recent chats from this window while MonoCode is open.",
  );
  expect(invoke).not.toHaveBeenCalled();
});

it("publishes stored and live chats, observes text-only changes and persists the opt-in and UUID", async () => {
  await render();
  await click();
  expect(publications).toHaveLength(1);
  const first = publications[0];
  expect(first.nodeId).toMatch(/^[a-f0-9-]{36}$/);
  expect(first.sessions.map(entry => entry.summary.id).sort()).toEqual(["live", "saved"]);
  expect(container.textContent).toMatch(/Last sent .* · 2 chats/);
  await act(async () => {
    store.update([{ ...chat, blocks: [...chat.blocks, { id: "new", role: "assistant", text: "Reply" }] }], true);
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(publications[1].sessions.find(entry => entry.summary.id === "live")?.content?.session.blocks).toHaveLength(2);
  expect(peekSession).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
  root = createRoot(container);
  await render();
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(publications[2].nodeId).toBe(first.nodeId);
  await click();
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  // Switching off sends one last, empty list. Closing the window did not.
  expect(publications).toHaveLength(4);
  expect(publications[3]).toMatchObject({ nodeId: first.nodeId, projects: [], sessions: [] });
});

it("takes its chats off the old hub when another is chosen", async () => {
  await render();
  await click();
  await act(async () => configurePhoneHub("local-engine", false));
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(publications).toHaveLength(2);
  expect(publications[1]).toMatchObject({ projects: [], sessions: [] });
});

it("publishes safe recents, pins and chat folders, refreshing on rail, label and logo changes", async () => {
  history.push({ ...row, id: "extra", cwd: "/extra" });
  store.update([chat, { ...chat, id: "extra", cwd: "/extra" }]);
  savePinnedProjects(["/pin", "/alias", "/broken", "remote://other/work", "~/Documents/projects/upwork/client"]);
  await render();
  await click();
  expect(publications[0].looks.map(item => item.cwd).sort()).toEqual(["/extra", "/pin", row.cwd, saved.cwd]);
  expect(publications[0].seen).toBeUndefined();
  for (const change of [
    () => savePinnedProjects(["/new"]),
    () => saveTabGroupLabel("/new", "Personal"),
    notifyTabGroupLogosChanged,
  ]) {
    await act(async () => {
      change();
      await vi.advanceTimersByTimeAsync(1000);
    });
  }
  expect(publications).toHaveLength(4);
  expect(publications[3].looks).toContainEqual(expect.objectContaining({ cwd: "/new", name: "Personal" }));
  expect(publications[3].looks.some(item => item.cwd === "/pin")).toBe(false);
});

it("only sends ids seen on this engine, without the environment prefix", async () => {
  const ids = Array.from({ length: 1001 }, (_, i) => "local:" + i);
  localStorage.setItem("monocode.cli-projects-seen.v1", JSON.stringify(["remote:x", "local2:y", ...ids]));
  configurePhoneHub(local.id, true);
  await render();
  expect(publications[0].seen).toHaveLength(1000);
  expect(publications[0].seen!.every(id => /^\d+$/.test(id))).toBe(true);
});

it("doesn't report a pin beyond the 200 looks as removed", async () => {
  const pins = Array.from({ length: 201 }, (_, i) => "/work/pin" + i);
  savePinnedProjects(pins);
  rememberRemoteProject(local.environmentId, { id: "last", cwd: pins[200], name: "last" });
  localStorage.setItem("monocode.cli-projects-seen.v1", JSON.stringify(["local:last", "local:deleted"]));
  configurePhoneHub(local.id, true);
  await render();
  expect(publications[0].looks).toHaveLength(200);
  expect(publications[0].seen).toEqual(["deleted"]);
});

it("keeps archived and aliased client chats off the wire, including their projects", async () => {
  aliases.add("/Users/me/shortcut");
  history = [
    { ...row, archived: true },
    { ...row, id: "alias", cwd: "/alias" },
    { ...row, id: "relative", worktreeCwd: "~/shortcut" },
  ];
  await render();
  await click();
  // The folder itself is still on the rail, even with its chat archived.
  expect(JSON.stringify(publications.map(({ looks: _, ...rest }) => rest))).not.toMatch(/live|alias/);
  expect(JSON.stringify(publications)).not.toContain("/alias");
  expect(peekSession).toHaveBeenCalledExactlyOnceWith("saved");
});

it("rechecks a live path after a symlink is pointed at a client project", async () => {
  await render();
  await click();
  expect(publications[0].sessions.some(entry => entry.summary.id === "live")).toBe(true);
  aliases.add(row.cwd);
  await act(async () => {
    store.update([{ ...chat, title: "private" }]);
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(JSON.stringify(publications[1])).not.toMatch(/live|private/);
});

it.each(["/broken", "/unreadable"])("isolates canonicalization failures at %s", async path => {
  history.push({ ...row, id: "private", cwd: path }, { ...row, id: "tree", worktreeCwd: path });
  vi.mocked(peekSession).mockResolvedValue({ ...chat, ...saved, worktreeCwd: path });
  await render();
  await click();
  expect(publications[0]?.sessions.map(entry => entry.summary.id)).toEqual(["live"]);
});

it("rechecks a live worktree absent from history after the chat unloads", async () => {
  store.update([{ ...chat, worktreeCwd: "/tree" }]);
  await render();
  await click();
  expect(publications[0].sessions.some(entry => entry.summary.id === "live")).toBe(true);
  aliases.add("/tree");
  await act(async () => {
    store.update([]);
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(publications[1].sessions.map(entry => entry.summary.id)).toEqual(["saved"]);
});

it("remembers a newly private live worktree if the removal fails and the chat unloads", async () => {
  await render();
  await click();
  failNextPublish = true;
  await act(async () => {
    store.update([{ ...chat, worktreeCwd: "/alias" }]);
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(publications[1].sessions.map(entry => entry.summary.id)).toEqual(["saved"]);
  await act(async () => {
    store.update([]);
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(publications[2].sessions.map(entry => entry.summary.id)).toEqual(["saved"]);
});

it("revalidates a saved worktree absent from history on a summary-only heartbeat", async () => {
  vi.mocked(peekSession).mockResolvedValue({ ...chat, ...saved, worktreeCwd: "/tree" });
  await render();
  await click();
  expect(publications[0].sessions.some(entry => entry.summary.id === "saved")).toBe(true);
  aliases.add("/tree");
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(publications[1].sessions.map(entry => entry.summary.id)).toEqual(["live"]);
});

it("keeps a transcript-only client worktree out of retries until the hub accepts its removal", async () => {
  vi.mocked(peekSession).mockResolvedValue({ ...chat, ...saved, worktreeCwd: "/tree" });
  await render();
  await click();
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  const first = publications[0].sessions.find(entry => entry.summary.id === saved.id)!;
  expect(first.content?.session.worktreeCwd).toBe("/tree");
  expect(publications[1].sessions.find(entry => entry.summary.id === saved.id)?.contentKey).toBe(first.contentKey);
  expect(peekSession).toHaveBeenCalledTimes(1);

  aliases.add("/tree");
  failNextPublish = true;
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(container.textContent).toContain("Hub unavailable");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(publications).toHaveLength(4);
  for (const attempt of publications.slice(2)) {
    expect(attempt.sessions.map(entry => entry.summary.id)).toEqual(["live"]);
    const { looks: _, ...publishedChats } = attempt;
    expect(JSON.stringify(publishedChats)).not.toContain(saved.cwd);
    expect(JSON.stringify(attempt)).not.toContain("/tree");
  }
  expect(container.textContent).toContain("1 chat");

  // Once the removal succeeds, a new, safe transcript can replace the old path.
  vi.mocked(peekSession).mockResolvedValue({ ...chat, ...saved, worktreeCwd: "/new" });
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(publications[4].sessions.find(entry => entry.summary.id === saved.id)?.content?.session.worktreeCwd)
    .toBe("/new");
});
