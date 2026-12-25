// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MESSAGE_LOG_KEY, MESSAGE_LOG_MAX, markMessagesSeen, messageLog, messagesSeenAt,
  recordMessage, recordPeerReceive, recordPeerSend, resetMessageLogForTest,
  subscribeMessageLog, unseenCount, visibleMessages, type MessageEntry,
} from "./messageLog";

const from = { name: "West", sessionId: "w", cwd: "/home" };
const to = { name: "East", sessionId: "e", cwd: "/other" };
const send = { from, toName: "East", body: "Hi there", at: 100, ok: true };
const receive = { to, fromName: "West", body: " Hi \n there  ", at: 200 };
const app = { from, to, text: "hello", kind: "app" as const, at: 150 };
const seenKey = "monocode.messageLog.seenAt";

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  resetMessageLogForTest();
  vi.restoreAllMocks();
});

describe("peer pairing", () => {
  it("updates the sent row, retaining its position and refreshing the unseen count", () => {
    const sent = recordPeerSend({ ...send, from: { name: "West", cwd: "/home" } });
    expect(sent).toMatchObject({ status: "sent", to: { name: "East" }, key: "Hi there", paired: { send: true } });
    const other = recordMessage(app);
    markMessagesSeen(150);
    expect(unseenCount(messageLog(), messagesSeenAt())).toBe(0);
    const delivered = recordPeerReceive({ ...receive, fromSessionId: "w" });
    expect(delivered).toMatchObject({
      id: sent.id, from, to, at: 100, updatedAt: 200, status: "delivered", paired: { send: true, receive: true },
    });
    expect(messageLog()).toEqual([other, delivered]);
    expect(sent.status).toBe("sent");
    expect(unseenCount(messageLog(), messagesSeenAt())).toBe(1);
    recordPeerReceive(receive);
    expect(messageLog()).toHaveLength(3);
  });

  it("merges the send into an earlier receive only for a matching or unknown sender", () => {
    const first = recordPeerReceive({ ...receive, fromSessionId: "other" });
    const second = recordPeerReceive({ ...receive, fromName: "alias" });
    expect(second).toMatchObject({ status: "delivered", paired: { receive: true } });
    const paired = recordPeerSend({ ...send, at: 300 });
    expect(paired).toMatchObject({ id: second.id, from, to, updatedAt: 300, status: "delivered" });
    expect(recordPeerSend(send).status).toBe("sent");
    const match = recordPeerSend({ ...send, from: { sessionId: "other" } });
    expect(match.id).toBe(first.id);
    expect(match.from.name).toBe("West");
    expect(messageLog()).toHaveLength(3);
  });

  it("never pairs failed sends in either direction", () => {
    const failed = { ...send, ok: false, error: "offline" };
    expect(recordPeerSend(failed)).toMatchObject({ status: "failed", error: "offline" });
    recordPeerReceive(receive);
    recordPeerSend(failed);
    expect(messageLog()).toHaveLength(3);
  });

  it("disambiguates identical text from different sessions without swapping projects", () => {
    const personal = recordPeerSend(send);
    const client = recordPeerSend({ ...send, from: { sessionId: "client", cwd: "/work" }, at: 110 });
    expect(recordPeerReceive({ ...receive, fromSessionId: "w" }).id).toBe(personal.id);
    expect(recordPeerReceive({ ...receive, fromSessionId: "client", to: { cwd: "/work" } }).id).toBe(client.id);
    expect(visibleMessages(messageLog(), "/home", (path) => path === "/work").map((row) => row.id))
      .toEqual([personal.id]);
  });

  it("limits matching by key and time in both directions", () => {
    const key = "x".repeat(160);
    const sent = recordPeerSend({ ...send, body: key + "A" });
    expect(sent.key).toBe(key);
    expect(recordPeerReceive({ ...receive, body: key + "B", at: 600_100 }).id).toBe(sent.id);
    recordPeerSend(send);
    recordPeerReceive({ ...receive, body: "different" });
    recordPeerReceive({ ...receive, at: 600_101 });
    recordPeerSend(send);
    expect(messageLog()).toHaveLength(5);
  });
});

describe("message storage", () => {
  it("stores 500 newest entries in descending order and clips names and text", () => {
    for (let i = 0; i < 501; i++) {
      recordMessage({ ...app, at: i });
    }
    const entry = recordMessage({ ...app, at: 700, text: "a".repeat(400), from: { name: "n".repeat(160) } });
    const full = messageLog();
    const notify = vi.fn();
    subscribeMessageLog(notify);
    recordMessage({ ...app, at: 0 });
    expect(messageLog()).toBe(full);
    expect(notify).not.toHaveBeenCalled();
    expect(entry.text).toHaveLength(300);
    expect(entry.from.name).toHaveLength(120);
    const saved = messageLog();
    expect(saved).toHaveLength(500);
    expect(saved).toHaveLength(MESSAGE_LOG_MAX);
    expect(saved[0]).toBe(entry);
    expect(saved[499].at).toBe(2);
    expect(JSON.parse(localStorage.getItem(MESSAGE_LOG_KEY)!)).toEqual(saved);
    resetMessageLogForTest();
    expect(messageLog()).toEqual(saved);
  });

  it.each(["{", "null", "12", "{}"])("treats corrupt storage %s as empty", (raw) => {
    localStorage.setItem(MESSAGE_LOG_KEY, raw);
    localStorage.setItem(seenKey, "oops");
    expect(messageLog()).toEqual([]);
    expect(messagesSeenAt()).toBe(0);
  });

  it("keeps only good rows, sorts and caps a pre-existing list on first read", () => {
    const row = { ...app, id: "a", status: "sent", updatedAt: 10 };
    const rows = Array.from({ length: 501 }, (_, at) => ({ ...row, id: String(at), at }));
    const bad = { ...row, at: 1000 };
    localStorage.setItem(MESSAGE_LOG_KEY, JSON.stringify([
      null, 3, {}, ...rows, { ...bad, kind: "unknown" }, { ...bad, from: [] }, { ...bad, to: { cwd: 4 } },
      { ...bad, status: "wrong" }, { ...bad, updatedAt: "no" }, { ...bad, paired: { send: 1 } },
    ]));
    expect(messageLog()).toHaveLength(500);
    expect(messageLog()[0]).toEqual(rows[500]);
    expect(messageLog()[499]).toEqual(rows[1]);
  });

  it("notifies only for changes and keeps the array stable for seen changes", () => {
    const notify = vi.fn();
    const stop = subscribeMessageLog(notify);
    const before = messageLog();
    const row = recordMessage(app);
    const after = messageLog();
    expect(after).not.toBe(before);
    markMessagesSeen(150);
    markMessagesSeen(150);
    expect(localStorage.getItem(seenKey)).toBe("150");
    expect(messageLog()).toBe(after);
    expect(notify).toHaveBeenCalledTimes(2);
    const storage = (key: string | null, newValue: string | null) =>
      window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
    const next = JSON.stringify([{ ...row, text: "another window" }]);
    storage("other", next);
    storage(MESSAGE_LOG_KEY, next);
    const synced = messageLog();
    storage(MESSAGE_LOG_KEY, next);
    storage(seenKey, "302");
    storage(seenKey, "302");
    expect(messageLog()).toBe(synced);
    expect(synced[0].text).toBe("another window");
    expect(messagesSeenAt()).toBe(302);
    expect(notify).toHaveBeenCalledTimes(4);
    stop();
    storage(null, null);
    expect(messageLog()).toEqual([]);
    expect(messagesSeenAt()).toBe(0);
    expect(notify).toHaveBeenCalledTimes(4);
  });

  it("pairs with another window's write before its storage event arrives", () => {
    const sent = recordPeerSend(send);
    const raw = localStorage.getItem(MESSAGE_LOG_KEY);
    resetMessageLogForTest();
    localStorage.clear();
    expect(messageLog()).toEqual([]);
    localStorage.setItem(MESSAGE_LOG_KEY, raw!);
    expect(recordPeerReceive(receive).id).toBe(sent.id);
    const paired = messageLog();
    window.dispatchEvent(new StorageEvent("storage", {
      key: MESSAGE_LOG_KEY, newValue: raw, storageArea: localStorage,
    }));
    expect(messageLog()).toBe(paired);
    expect(messageLog()[0].status).toBe("delivered");
    expect(JSON.parse(localStorage.getItem(MESSAGE_LOG_KEY)!)).toEqual(paired);
  });

  it("recovers concurrent appends without echoing the merged event", () => {
    const local = recordMessage(app);
    const other = { ...local, id: "elsewhere", text: "another window", at: 200, updatedAt: 200 };
    const raw = JSON.stringify([other]);
    const oldValue = localStorage.getItem(MESSAGE_LOG_KEY);
    // The other window also read an empty list before either write finished.
    localStorage.setItem(MESSAGE_LOG_KEY, raw);
    const notify = vi.fn();
    subscribeMessageLog(notify);
    const event = new StorageEvent("storage", {
      key: MESSAGE_LOG_KEY, newValue: raw, oldValue, storageArea: localStorage,
    });
    window.dispatchEvent(event);
    expect(messageLog()).toEqual([other, local]);
    expect(JSON.parse(localStorage.getItem(MESSAGE_LOG_KEY)!)).toEqual([other, local]);
    window.dispatchEvent(event);
    expect(notify).toHaveBeenCalledTimes(1);
    localStorage.removeItem(MESSAGE_LOG_KEY);
    window.dispatchEvent(new StorageEvent("storage", { key: MESSAGE_LOG_KEY, storageArea: localStorage }));
    expect(messageLog()).toEqual([]);
  });

  it.each([true, false])("pairs separately written peer halves across windows (send locally: %s)", (localSend) => {
    const remote = localSend ? recordPeerReceive(receive) : recordPeerSend(send);
    resetMessageLogForTest();
    localStorage.clear();
    const local = localSend ? recordPeerSend(send) : recordPeerReceive(receive);
    const raw = JSON.stringify([remote]);
    localStorage.setItem(MESSAGE_LOG_KEY, raw);
    window.dispatchEvent(new StorageEvent("storage", {
      key: MESSAGE_LOG_KEY, storageArea: localStorage, oldValue: JSON.stringify([local]), newValue: raw,
    }));
    expect(messageLog()).toHaveLength(1);
    expect(messageLog()[0]).toMatchObject({
      id: remote.id, from, to, status: "delivered", paired: { send: true, receive: true },
    });
    expect(JSON.parse(localStorage.getItem(MESSAGE_LOG_KEY)!)).toEqual(messageLog());
  });

  it("retains the in-memory log when localStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(messageLog()).toEqual([]);
    const row = recordMessage(app);
    expect(messageLog()).toEqual([row]);
  });
});

it("hides mixed parties from both sides and requires a known cwd for a client viewer", () => {
  const row = (a?: string, b?: string): MessageEntry => recordMessage({ ...app, from: { cwd: a }, to: { cwd: b } });
  const personal = row("/home", "/other");
  const unknown = row();
  const client = row("/work/a/", "/work/a");
  const incoming = row(undefined, "/work/a");
  const entries = [personal, unknown, client, incoming, row("/work/a", "/home"), row("/work/b", "/work/a")];
  const isClient = (path: string) => path.startsWith("/work/");
  expect(visibleMessages(entries, undefined, isClient)).toEqual([personal, unknown]);
  expect(visibleMessages(entries, "/home", isClient)).toEqual([personal, unknown]);
  expect(visibleMessages(entries, "/work/a", isClient)).toEqual([client, incoming]);
});

it("counts only newer peer, app and handback entries", () => {
  recordMessage(app);
  recordMessage({ ...app, kind: "handback" });
  recordMessage({ ...app, kind: "all", at: 300 });
  recordPeerReceive(receive);
  expect(unseenCount(messageLog(), 149)).toBe(3);
  expect(unseenCount(messageLog(), 150)).toBe(1);
  expect(unseenCount(messageLog(), 200)).toBe(0);
});

describe("review fixes", () => {
  it("never pairs a receive with a send from a different known session", async () => {
    const log = await import("./messageLog");
    log.resetMessageLogForTest();
    log.recordPeerSend({ from: { sessionId: "a", cwd: "/p" }, toName: "c", body: "same text", ok: true, at: 1_000 });
    log.recordPeerReceive({ to: { sessionId: "c", cwd: "/p" }, fromName: "b", fromSessionId: "b", body: "same text", at: 2_000 });
    expect(log.messageLog()).toHaveLength(2);
  });

  it("uses the session's project folder when it knows it", async () => {
    const log = await import("./messageLog");
    log.setMessageProjectResolver((id) => (id === "s" ? "/project" : undefined));
    expect(log.messageProject("s", "/project-worktrees/w")).toBe("/project");
    expect(log.messageProject("t", "/elsewhere")).toBe("/elsewhere");
    log.setMessageProjectResolver(() => undefined);
  });
});

describe("the sender's project", () => {
  it("is stored on a receive, so a client sender stays out of personal feeds", async () => {
    const log = await import("./messageLog");
    log.resetMessageLogForTest();
    log.setMessageProjectResolver((id) => (id === "c" ? "/Users/x/Documents/projects/upwork/acme" : undefined));
    log.recordPeerReceive({ to: { sessionId: "p", cwd: "/Users/x/Documents/projects/mine" }, fromName: "c", fromSessionId: "c", body: "secret" });
    log.setMessageProjectResolver(() => undefined);
    const isClient = (path: string) => path.includes("/upwork/");
    expect(log.visibleMessages(log.messageLog(), "/Users/x/Documents/projects/mine", isClient)).toHaveLength(0);
  });
});

describe("a receiver known by name", () => {
  const isClient = (path: string) => path.startsWith("/clients/");
  const send = (toName: string, at: number) =>
    recordPeerSend({ from: { sessionId: "p", cwd: "/work" }, toName, body: "same", ok: true, at });

  beforeEach(async () => {
    const chats: Record<string, string> = { A: "/work", B: "/clients/b" };
    (await import("./messageLog")).setMessageReceiverResolver((name) =>
      name === "Twin" ? { maybe: Object.values(chats) } : chats[name] ? { sessionId: name, cwd: chats[name] } : {});
  });
  afterEach(async () => (await import("./messageLog")).setMessageReceiverResolver(() => ({})));

  it("is noted when sent, so a client chat stays hidden after it is renamed or closed", async () => {
    send("B", 100);
    expect(messageLog()[0].to).toEqual({ name: "B", sessionId: "B", cwd: "/clients/b" });
    expect((await import("./messageLog")).visibleMessages(messageLog(), "/work", isClient)).toHaveLength(0);
    send("Twin", 150);
    resetMessageLogForTest();
    expect(messageLog()[0].to.maybe).toEqual(["/work", "/clients/b"]);
    expect((await import("./messageLog")).visibleMessages(messageLog(), "/work", isClient)).toHaveLength(0);
    expect(send("Elsewhere", 200).to).toEqual({ name: "Elsewhere" });
  });

  it("pairs a receipt with the send to that chat, not a newer one with the same text", () => {
    const first = send("B", 100);
    const second = send("A", 200);
    recordPeerReceive({ to: { sessionId: "B", cwd: "/clients/b" }, fromName: "P", fromSessionId: "p", body: "same", at: 300 });
    expect(messageLog()).toHaveLength(2);
    expect(messageLog().find(({ id }) => id === first.id)?.status).toBe("delivered");
    expect(messageLog().find(({ id }) => id === second.id)?.status).toBe("sent");
  });

  it("never moves a send by address, or by another sender, to a different chat", async () => {
    recordPeerSend({ from: { sessionId: "p", cwd: "/work" }, toName: "uds:/tmp/1.sock", toSessionId: "B", body: "same", ok: true, at: 100 });
    recordPeerReceive({ to: { sessionId: "A", cwd: "/work" }, fromName: "P", fromSessionId: "p", body: "same", at: 200 });
    expect(messageLog()).toHaveLength(2);
    resetMessageLogForTest();
    localStorage.clear();
    send("B", 100);
    recordPeerReceive({ to: { sessionId: "A", cwd: "/work" }, fromName: "Outside", body: "same", at: 200 });
    expect(messageLog()).toHaveLength(2);
    expect((await import("./messageLog")).visibleMessages(messageLog(), "/work", isClient)).toHaveLength(1);
  });

  // Another window knows the sender's process, not its chat.
  const personal = { sessionId: "A", cwd: "/work" };
  const client = { sessionId: "B", cwd: "/clients/b" };
  const guess = (from: typeof personal, toName: string) =>
    recordPeerSend({ from: { ...from, pid: 7 }, toName, body: "same", ok: true, at: 100 });
  const receipt = (to: typeof personal, fromPid: number) =>
    recordPeerReceive({ to, fromName: "P", fromPid, body: "same", at: 200 });

  it.each([
    ["a client chat got what was guessed to be a personal one", { sessionId: "p", cwd: "/work" }, "A", { ...client, sessionId: "B2" }],
    ["a personal chat got what a client chat sent", client, "B", { ...personal, sessionId: "A2" }],
  ])("corrects a wrong guess from another window and stays hidden: %s", async (_, from, toName, to) => {
    const { visibleMessages } = await import("./messageLog");
    for (const receiptFirst of [false, true]) {
      resetMessageLogForTest();
      localStorage.clear();
      if (receiptFirst) {
        receipt(to, 7);
      }
      guess(from, toName);
      if (!receiptFirst) {
        receipt(to, 7);
      }
      expect(messageLog()).toHaveLength(1);
      expect(messageLog()[0]).toMatchObject({ from, to, status: "delivered" });
      expect(visibleMessages(messageLog(), "/work", isClient)).toHaveLength(0);
    }
  });

  it("corrects a guess when two windows' logs are merged", () => {
    receipt({ ...client, sessionId: "B2" }, 7);
    const other = localStorage.getItem(MESSAGE_LOG_KEY)!;
    resetMessageLogForTest();
    localStorage.clear();
    guess({ sessionId: "p", cwd: "/work" }, "A");
    localStorage.setItem(MESSAGE_LOG_KEY, other);
    window.dispatchEvent(new StorageEvent("storage", { key: MESSAGE_LOG_KEY, newValue: other, storageArea: localStorage }));
    expect(messageLog()).toHaveLength(1);
    expect(messageLog()[0]).toMatchObject({ to: { sessionId: "B2" }, status: "delivered" });
  });

  it("keeps another process's message apart", () => {
    guess({ sessionId: "p", cwd: "/work" }, "B");
    receipt(personal, 8);
    expect(messageLog()).toHaveLength(2);
  });
});
