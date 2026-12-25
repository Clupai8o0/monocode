import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { HostChildBackend } from "./child-backend";
import {
  acquireHarnessBridge,
  configureChildBackend,
} from "../src/integrations/harness/core/child";
import {
  forgetHarnessSession,
  registerHarness,
  resetHarnessIdlePark,
  stopHarnessSession,
} from "../src/integrations/harness/core/registry";
import {
  codexAdapter,
  ensureCodexRegistered,
} from "../src/integrations/harness/providers/codex/codexAdapter";
import { setCodexBinaryResolver } from "../src/integrations/harness/providers/codex/codex";
import type { HarnessEvent } from "../src/integrations/harness/core/types";
import { createRegistryTurnPort } from "../src/features/sessions/runtime/registryTurnPort";
import { createSessionRuntime } from "../src/features/sessions/runtime/sessionRuntime";
import {
  BUSY_PHASES,
  type PersistedRuntime,
  type RuntimeSnapshot,
  type SessionRuntime,
} from "../src/features/sessions/runtime/runtimeTypes";
import type {
  QueuedMessage,
  RuntimeMode,
} from "../src/features/sessions/model/session";

const fakeBinary = fileURLToPath(
  new URL("../tests/fake-agent/fake-codex.mjs", import.meta.url),
);
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
const message = (text: string): QueuedMessage => ({
  id: text,
  text,
  attachments: [],
});
const acceptedMs: number[] = [];
const stoppedMs: number[] = [];
type WireFrame = {
  id?: number;
  error?: unknown;
  method?: string;
  params?: {
    input?: Array<{ text?: string }>;
    turn?: { id?: string };
    threadId?: string;
  };
};
type WireLine = { dir: "in" | "out"; line: string; t: number };

/** Hold only the provider terminal frame, never its interrupt RPC receipt. */
class TerminalGateBackend extends HostChildBackend {
  holdInterrupted = false;
  pending: Array<() => void> = [];

  releaseTerminal() {
    this.holdInterrupted = false;
    this.pending.splice(0).forEach((deliver) => deliver());
  }

  override listen<T>(event: string, handler: (event: { payload: T }) => void) {
    return super.listen<T>(event, (message) => {
      const line = (message.payload as { line?: string }).line;
      if (this.holdInterrupted && event === "harness-stdout" && line) {
        const frame = JSON.parse(line);
        if (
          frame.method === "turn/completed" &&
          frame.params?.turn?.status === "interrupted"
        ) {
          this.pending.push(() => handler(message));
          return;
        }
      }
      handler(message);
    });
  }
}

describe("SessionRuntime with the real Codex adapter and host children", () => {
  let directory: string;
  let binary: string;
  let logFile: string;
  let backend: TerminalGateBackend;
  let release: (() => void) | undefined;
  let nextSession = 0;
  const runtimes: SessionRuntime[] = [];
  const sessions = new Set<string>();

  function wire(): Array<WireLine & { frame: WireFrame }> {
    return readFileSync(logFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const row: WireLine = JSON.parse(line);
        return { ...row, frame: JSON.parse(row.line) as WireFrame };
      });
  }

  function make(
    options: {
      mode?: RuntimeMode;
      restore?: PersistedRuntime;
      sessionId?: string;
    } = {},
  ) {
    const sessionId =
      options.sessionId ?? `runtime-integration-${++nextSession}`;
    sessions.add(sessionId);
    const config = {
      harness: "codex" as const,
      sessionId,
      cwd: directory,
      model: "codex:fake-codex",
      modelSettings: { effort: "low" },
      runtimeMode: options.mode ?? "supervised",
    };
    const port = createRegistryTurnPort(() => config);
    const events: HarnessEvent[] = [];
    const saved: PersistedRuntime[] = [];
    let measuredSeq = -1;
    const runtime = createSessionRuntime({
      sessionId,
      port,
      now: () => performance.timeOrigin + performance.now(),
      restore: options.restore,
      onEvent: (event) => events.push(event),
      persist: (state) => saved.push(state),
    });
    runtime.subscribe((snapshot) => {
      if (
        snapshot.phase === "running" &&
        snapshot.turn &&
        measuredSeq !== snapshot.turn.seq
      ) {
        measuredSeq = snapshot.turn.seq;
        acceptedMs.push(snapshot.turn.acceptedAt! - snapshot.turn.startedAt);
      }
    });
    runtimes.push(runtime);
    const send = (text: string, mode?: "queue" | "steer") => {
      return runtime.dispatch({ type: "send", message: message(text), mode });
    };
    const text = () =>
      events
        .flatMap((event) =>
          event.type === "message.delta" ? [event.text] : [],
        )
        .join("");
    return { runtime, config, port, events, saved, send, text };
  }

  async function wait(
    runtime: SessionRuntime,
    predicate: (s: RuntimeSnapshot) => boolean,
    timeout = 5000,
  ) {
    await vi.waitFor(
      () =>
        expect(
          predicate(runtime.snapshot()),
          JSON.stringify(runtime.snapshot()),
        ).toBe(true),
      { timeout, interval: 5 },
    );
  }
  const idle = (runtime: SessionRuntime) =>
    wait(
      runtime,
      (s) =>
        s.phase === "idle" &&
        s.queue.length === 0 &&
        s.steeringIds.length === 0,
    );

  beforeAll(async () => {
    directory = realpathSync(
      mkdtempSync(join(tmpdir(), "monocode-runtime-test-")),
    );
    logFile = join(directory, "wire.jsonl");
    writeFileSync(logFile, "");
    vi.stubEnv("FAKE_AGENT_HOME", join(directory, "transcripts"));
    vi.stubEnv("FAKE_AGENT_LOG", logFile);
    vi.stubEnv("FAKE_AGENT_SPEED", "1");
    vi.stubEnv("FAKE_AGENT_SCENARIO", "reply");
    binary = fakeBinary;
    backend = new TerminalGateBackend({ codex: fakeBinary });
    configureChildBackend(backend);
    release = await acquireHarnessBridge();
    setCodexBinaryResolver(async () => ({ path: binary }));
    ensureCodexRegistered();
  });

  afterEach(async () => {
    backend.releaseTerminal();
    await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
    await Promise.all(
      [...sessions].map((id) => forgetHarnessSession("codex", id)),
    );
    sessions.clear();
    resetHarnessIdlePark();
    binary = fakeBinary;
  });

  afterAll(async () => {
    await backend?.close();
    release?.();
    resetHarnessIdlePark();
    vi.unstubAllEnvs();
    if (directory) rmSync(directory, { recursive: true, force: true });
    const median = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2
        ? sorted[mid]
        : (sorted[mid - 1] + sorted[mid]) / 2;
    };
    console.info(
      `SessionRuntime timing: send→accepted median ${median(acceptedMs).toFixed(1)} ms (${acceptedMs.length} turns); stop→idle median ${median(stoppedMs).toFixed(1)} ms (${stoppedMs.length} stops)`,
    );
  });

  it.each(["steer", "queue"] as const)(
    "delivers every end-of-turn %s follow-up exactly once",
    async (mode) => {
      for (const offset of [900, 970, 990, 1000, 1010, 1050]) {
        const h = make();
        h.send("[[fake:long secs=1]] boundary");
        await wait(h.runtime, (s) => s.phase === "running");
        const tag = `unique-${mode}-${offset}`;
        await sleep(offset);
        h.send(`[[fake:reply]] ${tag}`, mode);
        await idle(h.runtime);
        const rows = wire();
        const attempts = rows.filter(
          (row) =>
            row.dir === "in" &&
            ["turn/start", "turn/steer"].includes(row.frame.method ?? "") &&
            row.frame.params?.input?.some((input) => input.text?.includes(tag)),
        );
        const deliveries = attempts.filter((attempt) => {
          const response = rows
            .slice(rows.indexOf(attempt) + 1)
            .find(
              (row) =>
                row.dir === "out" &&
                !row.frame.method &&
                row.frame.id === attempt.frame.id,
            );
          expect(response, "agent acknowledges each input").toBeDefined();
          return response!.frame.error === undefined;
        });
        expect(deliveries, tag).toHaveLength(1);
        expect(h.text().split(tag).length - 1, tag).toBe(1);
        await h.runtime.dispose();
        await forgetHarnessSession("codex", h.config.sessionId);
      }
    },
    60_000,
  );

  it("steers into a running turn over the real registry", async () => {
    const h = make();
    h.send("[[fake:long secs=2]] steerable");
    await wait(h.runtime, (s) => s.phase === "running");
    h.send("running-steer-marker", "steer");
    await idle(h.runtime);
    expect(
      wire().filter(
        (row) =>
          row.dir === "in" &&
          row.frame.method === "turn/steer" &&
          row.frame.params?.input?.some((input) =>
            input.text?.includes("running-steer-marker"),
          ),
      ),
    ).toHaveLength(1);
  });

  it("stops 20 hangs within 2000 ms each and sends successfully after every stop", async () => {
    const h = make();
    for (let run = 0; run < 20; run++) {
      h.send(`[[fake:hang]] ${run}`);
      await wait(h.runtime, (s) => s.phase === "running");
      const at = performance.now();
      expect(h.runtime.dispatch({ type: "stop" }).accepted).toBe(true);
      await wait(h.runtime, (s) => !BUSY_PHASES.has(s.phase), 2000);
      const elapsed = performance.now() - at;
      stoppedMs.push(elapsed);
      expect(elapsed).toBeLessThan(2000);
      expect(h.runtime.snapshot().lastEnding?.status).toBe("stopped");
      h.send(`[[fake:reply]] after-stop-${run}`);
      await idle(h.runtime);
    }
  }, 60_000);

  it("waits for the interrupted terminal frame rather than the RPC acknowledgement", async () => {
    const h = make();
    h.send("[[fake:hang]] delayed-terminal");
    await wait(h.runtime, (s) => s.phase === "running");
    backend.holdInterrupted = true;
    h.runtime.dispatch({ type: "stop" });
    await vi.waitFor(() => expect(backend.pending).toHaveLength(1), {
      timeout: 1000,
      interval: 5,
    });
    await sleep(20);
    expect(h.runtime.snapshot().phase).toBe("stopping");
    backend.releaseTerminal();
    await idle(h.runtime);
    h.send("[[fake:reply]] after-delayed-terminal");
    await idle(h.runtime);
    expect(h.runtime.snapshot().lastEnding?.status).toBe("completed");
    expect(h.text()).toContain("after-delayed-terminal");
  });

  it.each([false, true])(
    "does not deliver a same-tick cancelled start; warm=%s",
    async (warm) => {
      const h = make();
      if (warm) {
        h.send("[[fake:reply]] warm-child");
        await idle(h.runtime);
      }
      const tag = "[[fake:reply]] cancelled-before-start";
      h.send(tag);
      h.runtime.dispatch({ type: "stop" });
      await idle(h.runtime);
      expect(
        wire().some(
          (row) =>
            row.dir === "in" &&
            row.frame.method === "turn/start" &&
            row.frame.params?.input?.some((input) => input.text?.includes(tag)),
        ),
      ).toBe(false);
      h.send("[[fake:reply]] after-cancelled-start");
      await idle(h.runtime);
      expect(h.text()).toContain("after-cancelled-start");
    },
  );

  it("restores a quit during a hang and sends the queued message after what comes first", async () => {
    const h = make();
    h.send("[[fake:hang]] interrupted");
    await wait(h.runtime, (s) => s.phase === "running");
    h.send("[[fake:reply]] retained-queue", "queue");
    const saved = structuredClone(h.saved.at(-1)!);
    // Save before teardown settles the old promise, as a quit would.
    await stopHarnessSession("codex", h.config.sessionId);
    await h.runtime.dispose();
    const restored = make({ restore: saved, sessionId: h.config.sessionId });
    expect(restored.runtime.snapshot()).toMatchObject({
      phase: "interrupted",
      queuePaused: true,
      queue: [message("[[fake:reply]] retained-queue")],
      lastEnding: { status: "interrupted", reason: "app-quit" },
    });
    restored.send("[[fake:reply]] after-quit");
    await wait(restored.runtime, (s) => s.phase === "idle" && !s.queue.length);
    const text = restored.text();
    expect(text).toContain("retained-queue");
    expect(text.indexOf("after-quit")).toBeLessThan(text.indexOf("retained-queue"));
  });

  it("full access never exposes approval; changing the getter to supervised asks next turn", async () => {
    const h = make({ mode: "full-access" });
    const requests: RuntimeSnapshot["requests"][] = [];
    h.runtime.subscribe((s) => requests.push(s.requests));
    h.send("[[fake:approval]] full-access");
    await idle(h.runtime);
    expect(requests.every((items) => items.length === 0)).toBe(true);
    expect(h.events.some((e) => e.type === "approval.requested")).toBe(false);
    expect(h.text()).toContain("Shell completed");
    h.config.runtimeMode = "supervised";
    h.send("[[fake:approval]] supervised");
    await wait(h.runtime, (s) => s.requests.some((r) => r.kind === "approval"));
    const requestId = h.runtime.snapshot().requests[0].requestId;
    h.runtime.dispatch({ type: "approve", requestId, decision: "allow" });
    await idle(h.runtime);
    expect(
      h.events.some(
        (e) => e.type === "tool.updated" && e.detail?.includes("fake shell"),
      ),
    ).toBe(true);
  });

  it("supervised denial is reflected in the provider reply", async () => {
    const h = make();
    h.send("[[fake:approval]] deny");
    await wait(h.runtime, (s) => s.requests.length > 0);
    h.runtime.dispatch({
      type: "approve",
      requestId: h.runtime.snapshot().requests[0].requestId,
      decision: "deny",
    });
    await idle(h.runtime);
    expect(h.text()).toContain("Permission denied");
  });

  it("answers Blue once and refuses a duplicate question response", async () => {
    const h = make();
    h.send("[[fake:question]] color");
    await wait(h.runtime, (s) => s.requests.some((r) => r.kind === "question"));
    const requestId = h.runtime.snapshot().requests[0].requestId;
    const command = {
      type: "answer" as const,
      requestId,
      reply: { kind: "answered" as const, answers: { color: ["Blue"] } },
    };
    expect(h.runtime.dispatch(command).accepted).toBe(true);
    expect(h.runtime.dispatch(command)).toMatchObject({
      accepted: false,
      reason: "already-answered",
    });
    await idle(h.runtime);
    expect(h.text()).toContain("Blue");
  });

  it("preserves a provider-originated interrupt without a runtime stop command", async () => {
    const h = make();
    h.send("[[fake:hang]] provider-interrupt");
    await wait(h.runtime, (s) => s.phase === "running");
    const start = wire()
      .filter((r) => r.dir === "in" && r.frame.method === "turn/start")
      .at(-1)!;
    await backend.invoke("harness_write", {
      sessionId: h.config.sessionId,
      line: JSON.stringify({
        id: 999999,
        method: "turn/interrupt",
        params: {
          threadId: start.frame.params!.threadId,
          turnId: h.runtime.snapshot().turn!.providerTurnId,
        },
      }),
    });
    await idle(h.runtime);
    expect(h.runtime.snapshot().lastEnding?.status).toBe("stopped");
  });

  it("uses authoritative terminal success after a recoverable provider diagnostic", async () => {
    registerHarness({
      ...codexAdapter,
      async sendTurn(input) {
        input.onAccepted?.();
        input.onEvent({
          type: "session.error",
          message: "Could not save generated image",
        });
        input.onTurnResult?.({ status: "completed" });
      },
    });
    try {
      const h = make();
      h.send("successful-turn-with-diagnostic");
      await wait(h.runtime, (s) => !BUSY_PHASES.has(s.phase));
      expect(h.runtime.snapshot().lastEnding?.status).toBe("completed");
    } finally {
      ensureCodexRegistered();
    }
  });

  it.each(["crash", "limit", "start"] as const)(
    "classifies %s and retries through the real adapter",
    async (kind) => {
      const h = make();
      if (kind === "start") binary = join(directory, "does-not-exist");
      h.send(
        kind === "start"
          ? "[[fake:reply]] repaired-start"
          : `[[fake:${kind}]] failure`,
      );
      await wait(h.runtime, (s) => s.phase === "failed");
      expect(h.runtime.snapshot().failure?.kind).toBe(kind);
      const previousSeq = h.runtime.snapshot().turn!.seq;
      binary = fakeBinary;
      h.runtime.dispatch({ type: "retry" });
      if (kind === "start") {
        await idle(h.runtime);
        expect(h.text()).toContain("repaired-start");
      } else {
        await wait(
          h.runtime,
          (s) => s.phase === "failed" && s.turn!.seq > previousSeq,
        );
        expect(h.runtime.snapshot().failure?.kind).toBe(kind);
        h.send("[[fake:reply]] recovered");
        await idle(h.runtime);
      }
    },
  );

  it("finishes 10 simultaneously streaming sessions without busy survivors", async () => {
    const all = Array.from({ length: 10 }, () => make());
    all.forEach((h, index) =>
      h.send(`[[fake:long secs=2]] concurrent-${index}`),
    );
    await Promise.all(all.map((h) => idle(h.runtime)));
    expect(all.map((h) => h.runtime.snapshot().phase)).toEqual(
      Array(10).fill("idle"),
    );
  });
});
