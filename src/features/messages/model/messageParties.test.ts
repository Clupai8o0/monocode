import { describe, expect, it } from "vitest";
import type { MessageEntry, MessageParty } from "./messageLog";
import { nameParties, type KnownSession } from "./messageParties";

const open: KnownSession = { id: "a", title: "claude · Fix login", cwd: "/work/tempo", harness: "claude" };
const saved: KnownSession = { id: "b", title: "codex · API review", cwd: "/work/yap", harness: "codex" };
const entry = (to: MessageParty, kind: MessageEntry["kind"] = "peer"): MessageEntry =>
  ({ id: "1", kind, at: 1, updatedAt: 1, from: { sessionId: "a" }, to, text: "Hi", status: "sent" });
const to = (party: MessageParty, sessions = [open, saved], kind?: MessageEntry["kind"]) =>
  nameParties([entry(party, kind)], sessions)[0].to;

describe("nameParties", () => {
  it("names a chat by id, without the provider prefix", () => {
    expect(nameParties([entry({ sessionId: "b", name: "Old" })], [open, saved])[0]).toMatchObject({
      from: { name: "Fix login", cwd: "/work/tempo", harness: "claude" },
      to: { name: "API review", cwd: "/work/yap", harness: "codex" },
    });
  });

  it("matches a receiver known only by name, with or without its ref", () => {
    for (const name of ["API review", "API review [dda107]"]) {
      expect(to({ name })).toEqual({ sessionId: "b", name: "API review", cwd: "/work/yap", harness: "codex" });
    }
  });

  it("does not guess between two chats with one title, but counts a repeated id once", () => {
    expect(to({ name: "API review" }, [saved, { ...saved, id: "c", cwd: "/work/x" }]).sessionId).toBeUndefined();
    expect(to({ name: "API review" }, [saved, saved]).sessionId).toBe("b");
  });

  it("keeps the stored project and reads the provider of a chat that is gone", () => {
    expect(to({ sessionId: "gone", name: "grok · Old chat", cwd: "/work/old" }, [], "app"))
      .toEqual({ sessionId: "gone", name: "Old chat", cwd: "/work/old", harness: "grok" });
    expect(to({ name: "Somewhere" }, [], "app").harness).toBeUndefined();
  });

  it("never shows a socket address, and leaves You alone", () => {
    expect(to({ name: "uds:/tmp/cc-socks/97.sock" })).toMatchObject({ name: undefined, harness: "claude" });
    const all = { ...entry({ sessionId: "b" }, "all"), from: { name: "You", cwd: "/work/yap" } };
    expect(nameParties([all], [open, saved])[0].from).toEqual({ name: "You", cwd: "/work/yap" });
  });
});
