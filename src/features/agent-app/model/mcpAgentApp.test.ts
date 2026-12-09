// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../sessions/model/session";
import { handleAgentApp, type AgentAppHost } from "./agentApp";

const session = (over: Partial<Session>) =>
  ({
    id: "s",
    cwd: "/repo",
    harness: "claude",
    model: "opus",
    runtimeMode: "supervised",
    blocks: [],
    ...over,
  }) as Session;

function setup(sourceId: string, target: Session, extra: Session[] = []) {
  const stop = vi.fn(async () => undefined);
  const send = vi.fn(async () => ({}));
  const all = [target, ...extra];
  const host = {
    sessions: async (cwd: string) =>
      all
        .filter((entry) => entry.cwd === cwd)
        .map((entry) => ({
          id: entry.id,
          title: entry.id,
          harness: entry.harness,
          model: entry.model,
          busy: false,
          hasDraft: false,
          archived: false,
          ...(entry.inboxAsk ? { inboxAsk: true } : {}),
        })),
    session: async (id: string) => all.find((entry) => entry.id === id),
    isMono: () => false,
    stop,
    send,
  } as unknown as AgentAppHost;
  return { host, stop, send, source: session({ id: sourceId }) };
}

describe("outside agents through handleAgentApp", () => {
  it("refuses a supervised client stopping or messaging a full-access session", async () => {
    const { host, stop, send, source } = setup(
      "mcp-client1",
      session({ id: "target", runtimeMode: "full-access" }),
    );
    await expect(
      handleAgentApp(source, "r1", "sessions.stop", { sessionId: "target" }, host),
    ).rejects.toThrow("full-access");
    await expect(
      handleAgentApp(
        source,
        "r2",
        "sessions.send",
        { sessionId: "target", prompt: "hi" },
        host,
      ),
    ).rejects.toThrow("full-access");
    expect(stop).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("stops and messages a session at its level", async () => {
    const { host, stop, send, source } = setup(
      "mcp-client1",
      session({ id: "target" }),
    );
    await expect(
      handleAgentApp(source, "r1", "sessions.stop", { sessionId: "target" }, host),
    ).resolves.toMatchObject({ stopped: true });
    await expect(
      handleAgentApp(
        source,
        "r2",
        "sessions.send",
        { sessionId: "target", prompt: "hi" },
        host,
      ),
    ).resolves.toMatchObject({ submitted: true });
    expect(stop).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });

  it("leaves a normal session's own rule alone", async () => {
    const { host, stop } = setup(
      "regular",
      session({ id: "target", runtimeMode: "full-access" }),
    );
    await expect(
      handleAgentApp(
        session({ id: "regular" }),
        "r1",
        "sessions.stop",
        { sessionId: "target" },
        host,
      ),
    ).resolves.toMatchObject({ stopped: true });
    expect(stop).toHaveBeenCalledOnce();
  });

  it("can't name another project or reach an id in one", async () => {
    const { host, source } = setup(
      "mcp-client1",
      session({ id: "far", cwd: "/elsewhere" }),
    );
    await expect(
      handleAgentApp(source, "r1", "sessions.list", { project: "/elsewhere" }, host),
    ).rejects.toThrow();
    await expect(
      handleAgentApp(source, "r2", "sessions.read", { sessionId: "far" }, host),
    ).rejects.toThrow("not found");
  });

  it("does not list or read inbox asks", async () => {
    const { host, source } = setup(
      "mcp-client1",
      session({ id: "plain" }),
      [session({ id: "ask", inboxAsk: { id: "x" } } as Partial<Session>)],
    );
    const listed = (await handleAgentApp(
      source,
      "r1",
      "sessions.list",
      {},
      host,
    )) as { sessions: { id: string }[] };
    expect(listed.sessions.map((entry) => entry.id)).toEqual(["plain"]);
    await expect(
      handleAgentApp(source, "r2", "sessions.read", { sessionId: "ask" }, host),
    ).rejects.toThrow("not found");
  });
});
