import { describe, expect, it } from "vitest";
import type { MessageEntry, MessageParty } from "./messageLog";
import { nameParties, peerReceiver, type KnownSession } from "./messageParties";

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
      expect(to({ name }, undefined, "app")).toEqual({ sessionId: "b", name: "API review", cwd: "/work/yap", harness: "codex" });
    }
  });

  it("does not guess between two chats with one title, but counts a repeated id once", () => {
    const twin = to({ name: "Fix login" }, [open, { ...open, id: "c", cwd: "/clients/x" }]);
    expect(twin.sessionId).toBeUndefined();
    expect(twin.maybe).toEqual(["/work/tempo", "/clients/x"]);
    expect(to({ name: "Fix login" }, [open, open]).sessionId).toBe("a");
  });

  it("matches a direct message to Claude chats only", () => {
    const other: KnownSession = { ...open, id: "x", title: "codex · Fix login", harness: "codex" };
    expect(to({ name: "Fix login" }, [other, open]).sessionId).toBe("a");
    expect(to({ name: "Fix login" }, [other]).sessionId).toBeUndefined();
  });

  it("finds the receiver when sending, never the sender, and keeps every project it could be", () => {
    const twin = { ...open, id: "c", cwd: "/clients/x" };
    const a = { sessionId: "a", cwd: "/work/tempo" };
    expect(peerReceiver([open, saved], "Fix login [dda107]")).toEqual(a);
    expect(peerReceiver([open, twin], "Fix login", "c")).toEqual(a);
    expect(peerReceiver([open], "Fix login", "a")).toEqual({});
    const maybe = peerReceiver([open, twin], "Fix login");
    expect(maybe).toEqual({ maybe: ["/work/tempo", "/clients/x"] });
    // The client twin is no longer known: still not taken for the personal one.
    expect(to({ name: "Fix login", ...maybe }, [open])).toEqual({ name: "Fix login", harness: "claude", ...maybe });
  });

  it("keeps a title that ends in brackets apart from the one without", () => {
    const urgent = { ...open, id: "u", title: "claude · Fix login [urgent]" };
    expect(to({ name: "Fix login [urgent]" }, [open, urgent]).sessionId).toBe("u");
    expect(to({ name: "Fix login [urgent]" }, [open]).sessionId).toBeUndefined();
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
