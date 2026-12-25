// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFeatureSwitchTestOverride, forceAllFeaturesOn, setFeatureOn } from "../../switches/model/featureSwitches";
import {
  MESSAGE_LOG_KEY, messageLog, messagesSeenAt, recordMessage, resetMessageLogForTest,
} from "../model/messageLog";
import { saveTabGroupLabel } from "../../workspace/model/tabGroups";
import type { SendCandidate } from "../model/sendToAll";
import { MessagesChip } from "./MessagesChip";

const policy = { version: 1, clientFolders: ["/clients"], projects: {} };
const operator = vi.hoisted(() => vi.fn());
vi.mock("../../agent-app/hooks/useOperatorPolicy", () => ({ useOperatorPolicy: operator }));
// Real locations: /work/linked is a symlink into the client folder.
// /gone has no real location at all; /slow never answers.
const realPath = vi.hoisted(() => (path: string): string | Promise<string> => {
  if (path.startsWith("/slow")) {
    return new Promise<string>(() => {});
  }
  if (path.startsWith("/gone")) {
    throw new Error("No such folder");
  }
  return path.replace(/^\/work\/linked/, "/clients/linked");
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (_command: string, args: { path: string }) => realPath(args.path)),
}));
const known = [
  { id: "w", title: "claude · New title", cwd: "/home", harness: "claude" as const },
  { id: "c", title: "claude · Client chat", cwd: "/clients/one", harness: "claude" as const },
  { id: "t1", title: "claude · Twin", cwd: "/clients/one", harness: "claude" as const },
  { id: "t2", title: "claude · Twin", cwd: "/work/yap", harness: "claude" as const },
  { id: "p", title: "codex · Peer", cwd: "/work/yap", harness: "codex" as const },
];
const settle = () => act(async () => {});

let container: HTMLDivElement;
let root: Root;
const client = "/clients/one";
const upwork = "/Users/user/Documents/projects/upwork/job";
const from = { sessionId: "w", name: "West", cwd: "/home" };
const to = { sessionId: "e", name: "East", cwd: "/home" };
const app = { kind: "app" as const, from, to, text: "Hi", at: 10 };
const candidates = vi.fn<() => SendCandidate[]>();
const submit = vi.fn<(id: string, text: string, requestId: string) => Promise<boolean>>();
const panel = () => document.querySelector<HTMLElement>("[data-messages-panel]")!;
const chip = () => container.querySelector<HTMLButtonElement>("[data-messages-button]")!;
const rows = () => Array.from(document.querySelectorAll<HTMLButtonElement>("[data-message-row]"));
const button = (label: string) =>
  Array.from(panel().querySelectorAll("button")).find((el) => el.textContent === label)!;
const click = (el: HTMLButtonElement) => act(() => el.click());

function render(project = "/home")
{
  act(() => root.render(
    <MessagesChip
      project={project}
      sendToAll={{ candidates, submit }}
      sessions={() => known}
    />,
  ));
}

function typeMessage(text: string)
{
  const box = panel().querySelector<HTMLTextAreaElement>('textarea[aria-label="Message to send"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return box;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  operator.mockReturnValue({ policy, error: null });
  candidates.mockReset().mockReturnValue([]);
  submit.mockReset().mockResolvedValue(true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetMessageLogForTest();
  forceAllFeaturesOn(true);
  vi.unstubAllGlobals();
});

describe("Messages", () => {
  it("waits for policy before showing or marking messages when opened during startup", () => {
    recordMessage(app);
    recordMessage({ ...app, from: { cwd: client }, to: {}, text: "private" });
    operator.mockReturnValue({ policy: null, error: null });
    render();
    click(chip());
    expect(chip().querySelector("[data-messages-unseen]")).toBeNull();
    expect(rows()).toHaveLength(0);
    expect(messagesSeenAt()).toBe(0);
    operator.mockReturnValue({ policy, error: null });
    render();
    expect(rows()).toHaveLength(1);
    expect(panel().textContent).not.toContain("private");
    expect(messagesSeenAt()).toBeGreaterThan(10);
  });

  it("hides the chip immediately when switched off", () => {
    clearFeatureSwitchTestOverride();
    render();
    expect(chip()).not.toBeNull();
    act(() => setFeatureOn("messages", false));
    expect(chip()).toBeNull();
  });

  it("opens 50 newest rows from 500, then shows older pages", () => {
    const entries = Array.from({ length: 500 }, (_, at) => ({
      ...app, id: String(at), text: `preview ${at}`, status: "delivered", at, updatedAt: at,
    }));
    localStorage.setItem(MESSAGE_LOG_KEY, JSON.stringify(entries));
    render();
    // Use the median so a single pause in the parallel test runner doesn't
    // dominate this DOM check. The desktop smoke measures first open separately.
    const durations = [];
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      click(chip());
      durations.push(performance.now() - start);
      expect(rows()).toHaveLength(50);
      if (i < 2) {
        click(chip());
      }
    }
    expect(panel().closest('[role="dialog"]')?.getAttribute("aria-label")).toBe("Messages");
    expect(rows()[0].textContent).toContain("preview 499");
    expect(rows()[49].textContent).toContain("preview 450");
    expect(durations.sort((a, b) => a - b)[1]).toBeLessThan(250);
    click(button("Show older"));
    expect(rows()).toHaveLength(100);
  });

  it("filters the count and feed, marks seen, and opens the recipient by id", () => {
    recordMessage(app);
    for (const cwd of [client, upwork]) {
      recordMessage({ ...app, to: { cwd }, text: "private" });
    }
    render();
    expect(chip().querySelector("[data-messages-unseen]")?.textContent).toBe("1");
    expect(candidates).not.toHaveBeenCalled();
    click(chip());
    expect(candidates).toHaveBeenCalled();
    expect(messagesSeenAt()).toBeGreaterThan(10);
    expect(chip().querySelector("[data-messages-unseen]")).toBeNull();
    expect(rows()).toHaveLength(1);
    const row = rows()[0];
    expect(row.dataset.messageKind).toBe("app");
    expect(row.dataset.messageStatus).toBe("delivered");
    for (const word of ["New title", "East", "App send", "Delivered", "Hi"]) {
      expect(row.textContent).toContain(word);
    }
    const open = vi.fn();
    window.addEventListener("monocode:open-session", open, { once: true });
    click(row);
    expect(open.mock.calls[0][0].detail).toEqual({ sessionId: "e" });
    expect(chip().getAttribute("aria-expanded")).toBe("false");
    expect(panel()).toBeNull();
  });

  it("names each side's project, renames included, and leaves out what it doesn't know", async () => {
    saveTabGroupLabel("/work/yap", "Yap app");
    recordMessage({ ...app, from: { ...from, cwd: "/work/tempo" }, to: { ...to, cwd: "/work/yap" }, at: 30 });
    recordMessage({ ...app, to: { name: "Peer" }, at: 20 });
    recordMessage({ ...app, kind: "all", from: { name: "You", cwd: "/home" }, at: 10 });
    recordMessage({ ...app, from: { name: "Mono", cwd: "/Users/me" }, to: { name: "Coach", cwd: "~" }, at: 5 });
    render("/work/tempo");
    click(chip());
    await settle();
    const sides = rows().map((row) => row.firstElementChild!.textContent);
    expect(sides).toEqual([
      expect.stringContaining("tempo / New title→Yap app / East"),
      expect.stringContaining("home / New title→Yap app / Peer"),
      expect.stringMatching(/^You→home \/ East/),
      expect.stringMatching(/^Mono→Coach/),
    ]);
    expect(rows()[0].querySelector('[title="Yap app / East"]')).not.toBeNull();
    const icons = (row: Element) =>
      Array.from(row.querySelectorAll<HTMLElement>("[data-message-harness]"), (el) => el.dataset.messageHarness);
    expect(icons(rows()[1])).toEqual(["claude", "codex"]);
    expect(rows()[1].querySelector('[role="img"][aria-label="Codex"]')).not.toBeNull();
    expect(rows()[3].querySelectorAll("[data-message-project]")).toHaveLength(0);
  });

  it("hides a message sent by name to a chat in a client project", async () => {
    recordMessage({ ...app, to: { name: "Client chat" }, text: "private" });
    // One of two chats with this title is a client's, so it could be that one.
    recordMessage({ ...app, to: { name: "Twin" }, text: "private too" });
    recordMessage(app);
    render();
    click(chip());
    await settle();
    expect(rows()).toHaveLength(1);
    expect(panel().textContent).not.toContain("private");
  });

  it("stops counting a client message once that project's saved chats load", async () => {
    recordMessage({ ...app, to: { name: "Client chat" }, text: "private" });
    const show = (sessions: () => typeof known) => act(async () => root.render(
      <MessagesChip project="/home" sendToAll={{ candidates, submit }} sessions={sessions} />));
    await show(() => []);
    expect(chip().querySelector("[data-messages-unseen]")).not.toBeNull();
    await show(() => known);
    expect(chip().querySelector("[data-messages-unseen]")).toBeNull();
  });

  it("updates an empty open panel on storage events and falls back to the sender", () => {
    render();
    click(chip());
    expect(panel().textContent).toContain("No messages between sessions yet.");
    const incoming = { ...app, to: {}, id: "1", updatedAt: messagesSeenAt() + 1, status: "failed", error: "Offline" };
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: MESSAGE_LOG_KEY, newValue: JSON.stringify([incoming]) }));
    });
    expect(rows()[0].textContent).toContain("Outside session");
    expect(rows()[0].querySelector('[title="Offline"]')?.textContent).toBe("Failed");
    expect(chip().querySelector("[data-messages-unseen]")?.textContent).toBe("1");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "monocode.messageLog.seenAt", newValue: String(incoming.updatedAt) }));
    });
    expect(chip().querySelector("[data-messages-unseen]")).toBeNull();
    const open = vi.fn();
    window.addEventListener("monocode:open-session", open, { once: true });
    click(rows()[0]);
    expect(open.mock.calls[0][0].detail).toEqual({ sessionId: "w" });
  });
});

describe("Send to all", () => {
  const idle = { id: "a", title: "Alpha", cwd: "/home", started: true };
  const sessions = [
    idle, idle, { ...idle, id: "b", title: "Beta" },
    { ...idle, id: "c", title: "Gamma", busy: true },
    { ...idle, id: "d", title: "Delta", draft: true },
    { ...idle, id: "e", title: "Extra", cwd: "/other" },
    { ...idle, id: "f", title: "Private", cwd: client },
    { ...idle, id: "g", title: "Upwork", cwd: upwork },
  ];

  it("names recipients and skips, submits once per idle id and logs both outcomes", async () => {
    candidates.mockReturnValue(sessions);
    submit.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("Offline"));
    render();
    click(chip());
    click(button("Send to all"));
    const box = panel().querySelector("[data-send-to-all]")!;
    expect(box.textContent).toContain("Gets it (2): Alpha, Beta");
    expect(Array.from(box.querySelectorAll("[data-send-skipped]"), (el) => el.textContent))
      .toEqual(["Gamma: busy", "Delta: unsent draft"]);
    expect(button("This project").getAttribute("aria-pressed")).toBe("true");
    const send = button("Send to 2 sessions");
    expect(send.disabled).toBe(true);
    typeMessage("  ");
    expect(send.disabled).toBe(true);
    const area = typeMessage("Hello");
    expect(send.disabled).toBe(false);
    await act(async () => send.click());
    expect(submit).toHaveBeenCalledTimes(2);
    const batch = submit.mock.calls[0][2].slice(0, -2);
    expect(batch).toMatch(/^all-.+/);
    expect(submit.mock.calls).toEqual([["a", "Hello", batch + "-a", "/home"], ["b", "Hello", batch + "-b", "/home"]]);
    expect(area.value).toBe("");
    expect(box.textContent).toContain("Sent to 1, 1 failed");
    expect(messageLog()).toHaveLength(2);
    expect(messageLog()).toContainEqual(expect.objectContaining({
      from: { name: "You", cwd: "/home" }, to: { name: "Alpha", sessionId: "a", cwd: "/home" },
      text: "Hello", kind: "all", status: "delivered",
    }));
    expect(messageLog()).toContainEqual(expect.objectContaining({ kind: "all", status: "failed", error: "Offline" }));
    expect(chip().querySelector("[data-messages-unseen]")).toBeNull();
  });

  it("disables the submit button while waiting for a session", async () => {
    candidates.mockReturnValue([idle]);
    let finish!: (ok: boolean) => void;
    submit.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render();
    click(chip());
    click(button("Send to all"));
    typeMessage("Once");
    const send = panel().querySelector<HTMLButtonElement>("[data-send-to-all-submit]")!;
    click(send);
    expect(send.disabled).toBe(true);
    click(send);
    await act(async () => finish(true));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(messageLog()).toHaveLength(1);
  });

  it("refreshes the plan on scope change and again when sending", async () => {
    candidates.mockReturnValue([idle]);
    render();
    click(chip());
    click(button("Send to all"));
    candidates.mockReturnValue(sessions);
    click(button("All projects"));
    await settle();
    expect(panel().textContent).toContain("Gets it (3): Alpha, Beta, Extra");
    expect(panel().textContent).not.toMatch(/Private|Upwork/);
    candidates.mockReturnValue([idle, { ...sessions[2], busy: true }]);
    typeMessage("Ping");
    await act(async () => button("Send to 3 sessions").click());
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith("a", "Ping", expect.any(String), "/home");
    expect(panel().querySelector('[role="status"]')?.textContent).toBe("Sent to 1");
  });

  it("keeps all projects within the current client and disables send with no recipients", () => {
    candidates.mockReturnValue(sessions);
    render(client);
    click(chip());
    click(button("Send to all"));
    click(button("All projects"));
    expect(panel().textContent).toContain("Gets it (1): Private");
    expect(panel().textContent).not.toMatch(/Alpha|Gamma|Upwork/);
    candidates.mockReturnValue([]);
    click(button("This project"));
    typeMessage("Hello");
    expect(button("Send to 0 sessions").disabled).toBe(true);
  });

  it("leaves out a client project reached through a symlink, in the feed and in Send to all", async () => {
    const linked = { sessionId: "l", name: "Linked", cwd: "/work/linked/app" };
    recordMessage({ ...app, from: linked, text: "linked-secret" });
    recordMessage({ ...app, text: "plain" });
    candidates.mockReturnValue([
      { id: "a", title: "Alpha", cwd: "/home", busy: false, hidden: false, mono: false,
        orchestration: false, needsInput: false, draft: false, started: true },
      { id: "l", title: "Linked", cwd: "/work/linked/app", busy: false, hidden: false, mono: false,
        orchestration: false, needsInput: false, draft: false, started: true },
    ]);
    render();
    await settle();
    click(chip());
    expect(panel().textContent).toContain("plain");
    expect(panel().textContent).not.toContain("linked-secret");
    click(button("Send to all"));
    click(button("All projects"));
    await settle();
    expect(panel().textContent).toContain("Gets it (1): Alpha");
    expect(panel().textContent).not.toContain("Linked");
  });

  it("keeps a folder out of the feed when its real location cannot be checked", async () => {
    recordMessage({ ...app, from: { sessionId: "g", name: "Gone", cwd: "/gone/app" }, text: "gone-note" });
    recordMessage({ ...app, text: "plain" });
    render();
    await settle();
    click(chip());
    expect(panel().textContent).toContain("plain");
    expect(panel().textContent).not.toContain("gone-note");
  });

  it("leaves out a personal chat whose checkout sits in a client folder", async () => {
    candidates.mockReturnValue([
      { id: "a", title: "Alpha", cwd: "/home", busy: false, hidden: false, mono: false,
        orchestration: false, needsInput: false, draft: false, started: true },
      { id: "w", title: "Walled", cwd: "/home2", checkout: "/clients/wt", busy: false, hidden: false,
        mono: false, orchestration: false, needsInput: false, draft: false, started: true },
    ]);
    render();
    click(chip());
    click(button("Send to all"));
    click(button("All projects"));
    await settle();
    expect(panel().textContent).toContain("Gets it (1): Alpha");
    expect(panel().textContent).not.toContain("Walled");
  });

  it("leaves out another project's chat while its checkout's folder check is still pending", async () => {
    candidates.mockReturnValue([
      { id: "w", title: "Pending", cwd: "/home2", checkout: "/slow/wt", busy: false, hidden: false,
        mono: false, orchestration: false, needsInput: false, draft: false, started: true },
    ]);
    render();
    click(chip());
    click(button("Send to all"));
    click(button("All projects"));
    await settle();
    expect(panel().textContent).not.toContain("Pending");
  });
});
