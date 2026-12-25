// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
import {
  claude,
  emit,
  events,
  providerEvents,
  result,
  start,
  watcher,
} from "./claudeSession.testkit";
import {
  messageLog,
  resetMessageLogForTest,
} from "../../../../features/messages/model/messageLog";
import {
  parsePeerBlock,
  PEER_MESSAGE_TYPE,
} from "../../../../features/messages/model/peerMessage";

beforeEach(() => {
  localStorage.clear();
  resetMessageLogForTest();
});

function peerRecord(body: string)
{
  return {
    type: "user",
    isMeta: true,
    origin: {
      kind: "peer",
      from: "uds:/tmp/cc-socks/4242.sock",
      verifiedPeerPid: 4242,
      msg_id: "m1",
      name: "lovely-sunbeam",
      body,
    },
    message: {
      role: "user",
      content: `Another Claude session sent a message:\n<cross-session-message from="uds:/tmp/cc-socks/4242.sock" from-name="lovely-sunbeam">${body}</cross-session-message>`,
    },
  };
}

it("shows a message that arrives while idle as a card in a turn Claude starts", async () => {
  claude.watchClaudeSession("s", watcher);
  const { turn } = await start();
  result();
  await turn;
  emit(peerRecord("Can you rebase?"));
  expect(watcher.turnStarted).toHaveBeenCalledOnce();
  const card = providerEvents.find(
    (event) => event.type === "interjection" && event.customType === PEER_MESSAGE_TYPE,
  );
  expect(card).toBeDefined();
  const parsed = parsePeerBlock((card as { text: string }).text);
  expect(parsed).toMatchObject({
    name: "lovely-sunbeam",
    fromSessionId: "sender",
    body: "Can you rebase?",
  });
  emit({
    type: "assistant",
    message: { content: [{ type: "text", text: "Rebasing now." }] },
  });
  result({ num_turns: 1 });
  expect(providerEvents).toContainEqual({ type: "message.delta", text: "Rebasing now." });
  expect(watcher.turnEnded).toHaveBeenCalledOnce();
  expect(messageLog()[0]).toMatchObject({
    kind: "peer",
    from: { sessionId: "sender", name: "lovely-sunbeam", pid: 4242 },
    to: { sessionId: "s", cwd: "/repo" },
    text: "Can you rebase?",
  });
});

it("records a SendMessage this session makes, once, with its result", async () => {
  claude.watchClaudeSession("s", watcher);
  const { turn } = await start();
  emit({
    type: "assistant",
    message: {
      content: [{
        type: "tool_use",
        id: "t1",
        name: "SendMessage",
        input: { to: "lovely-sunbeam", message: "Done with the port." },
      }],
    },
  });
  emit({
    type: "user",
    message: {
      role: "user",
      content: [{
        type: "tool_result",
        tool_use_id: "t1",
        content: "{\"success\":true,\"message\":\"Message sent\"}",
      }],
    },
  });
  result();
  await turn;
  const sends = messageLog().filter((row) => row.kind === "peer");
  expect(sends).toHaveLength(1);
  expect(sends[0]).toMatchObject({
    from: { sessionId: "s", pid: 5151 },
    to: { name: "lovely-sunbeam" },
    text: "Done with the port.",
    status: "sent",
  });
  expect(events.some((event) => event.type === "interjection")).toBe(false);
});

it("notes which chat a message sent to a socket address went to", async () => {
  claude.watchClaudeSession("s", watcher);
  const { turn } = await start();
  const send = { type: "tool_use", id: "t1", name: "SendMessage", input: { to: "uds:/tmp/cc-socks/4242.sock", message: "Yes." } };
  emit({ type: "assistant", message: { content: [send] } });
  emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "{\"success\":true}" }] } });
  result();
  await turn;
  expect(messageLog()[0].to.sessionId).toBe("sender");
});

it("treats a prompt that only quotes the tag as an ordinary record", async () => {
  claude.watchClaudeSession("s", watcher);
  const { turn } = await start();
  result();
  await turn;
  const quoted = peerRecord("Not really a message");
  emit({ type: "user", message: quoted.message });
  expect(watcher.turnStarted).not.toHaveBeenCalled();
  expect(messageLog()).toHaveLength(0);
});
