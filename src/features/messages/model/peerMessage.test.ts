import { describe, expect, it } from "vitest";
import { parsePeerBlock, parsePeerRecord, peerBlockText, peerSendFromTool } from "./peerMessage";

const from = "uds:/tmp/cc-socks/42.sock";
const origin = { kind: "peer", from, name: "West", verifiedPeerPid: 7, body: " Hi! ", msg_id: "m" };
const tag = `<cross-session-message from="${from}" from-name="East"> Hey </cross-session-message>`;
const message = { content: `Another session:\n${tag}\nMore text` };

describe("parsePeerRecord", () => {
  it("prefers the peer origin and verified pid, falling back to socket and generic names", () => {
    expect(parsePeerRecord({ type: "user", origin, message })).toEqual({ name: "West", pid: 7, body: "Hi!", msgId: "m" });
    expect(parsePeerRecord({ type: "user", origin: { ...origin, verifiedPeerPid: 0, name: " " } }))
      .toEqual({ name: "pid 42", pid: 42, body: "Hi!", msgId: "m" });
    expect(parsePeerRecord({ type: "user", origin: { kind: "peer", body: "ok" } }))
      .toEqual({ name: "Session", body: "ok" });
  });

  it("handles a tag in a string or across text parts, ignoring tool content", () => {
    expect(parsePeerRecord({ type: "user", message: { content: tag.replace("East", "A > B") } }))
      .toEqual({ name: "A > B", pid: 42, body: "Hey" });
    expect(parsePeerRecord({ type: "user", parent_tool_use_id: null, message }))
      .toEqual({ name: "East", pid: 42, body: "Hey" });
    const content = [
      { type: "text", text: `<cross-session-message from='${from}'>one` },
      { type: "tool_result", text: "ignore" },
      { type: "text", text: "two</cross-session-message>" },
    ];
    expect(parsePeerRecord({ type: "user", message: { content } }))
      .toEqual({ name: "pid 42", pid: 42, body: "one\ntwo" });
  });

  it.each([
    { type: "assistant", origin },
    { type: "user", origin, parent_tool_use_id: "tool" },
    { type: "user", message, origin: { kind: "task-notification" } },
    { type: "user", message, origin: { ...origin, body: "  " } },
    { type: "user", message: { content: tag.replace("Hey", " ") } },
    { type: "user", message: { content: [null, { type: "tool_result", text: tag }] } },
  ])("ignores non-peer or empty records %#", (rec) => {
    expect(parsePeerRecord(rec)).toBeNull();
  });
});

it("round trips the entire card without interpreting quoted markup", () => {
  for (const card of [
    { name: 'West & "<>"', fromSessionId: 'a"b&', at: 123, body: ' \n</cross-session-message> &amp; &lt; "👋"\n ' },
    { name: "Unknown", at: 0, body: "" },
  ]) {
    const block = peerBlockText(card);
    expect(block.startsWith("<cross-session-message ")).toBe(true);
    expect(parsePeerBlock(block)).toStrictEqual(card);
  }
  for (const malformed of ["", tag, "<cross-session-message ", '<cross-session-message from-name="a" at="oops">b</cross-session-message>']) {
    expect(parsePeerBlock(malformed)).toBeNull();
  }
});

describe("peerSendFromTool", () => {
  const input = { to: "East", message: " Hi " };
  it.each(["SendMessage", "claude:SendMessage", "mcp__tools__SendMessage"])("reads %s", (name) => {
    expect(peerSendFromTool(name, { recipient: "East", content: " Hi " }, '{"success":true}', false))
      .toEqual({ to: "East", body: "Hi", ok: true });
  });
  it("ignores other tools, missing fields, empty bodies and agent sends", () => {
    expect(peerSendFromTool("ReSendMessage", input, "", false)).toBeNull();
    for (const patch of [{ recipient_kind: "agent" }, { to: "a012abc" }, { to: "agent-1" }, { to: 1 }, { to: "" }, { message: " " }, { message: null }]) {
      expect(peerSendFromTool("SendMessage", { ...input, ...patch }, "", false)).toBeNull();
    }
    for (const result of ["Resuming agent 1", "Message queued for delivery to worker"]) {
      expect(peerSendFromTool("SendMessage", input, result, false)).toBeNull();
    }
  });
  it("detects errors from both signals and bounds the detail", () => {
    expect(peerSendFromTool("SendMessage", input, '{"success":false,"message":"missing"}', false))
      .toEqual({ to: "East", body: "Hi", ok: false, error: "missing" });
    expect(peerSendFromTool("SendMessage", input, '{"error":"offline"}', true)?.error).toBe("offline");
    expect(peerSendFromTool("SendMessage", input, "<tool_use_error> offline </tool_use_error>", true)?.error).toBe("offline");
    expect(peerSendFromTool("SendMessage", input, "x".repeat(220), true)?.error).toHaveLength(200);
  });
});
