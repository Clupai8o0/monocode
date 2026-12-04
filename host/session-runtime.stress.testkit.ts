import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { afterAll, afterEach, beforeAll, expect, vi } from "vitest";
import { HostChildBackend } from "./child-backend";
import {
  acquireHarnessBridge,
  configureChildBackend,
} from "../src/integrations/harness/core/child";
import {
  forgetHarnessSession,
  resetHarnessIdlePark,
} from "../src/integrations/harness/core/registry";
import { ensureCodexRegistered } from "../src/integrations/harness/providers/codex/codexAdapter";
import { setCodexBinaryResolver } from "../src/integrations/harness/providers/codex/codex";
import type { HarnessEvent } from "../src/integrations/harness/core/types";
import { createRegistryTurnPort } from "../src/features/sessions/runtime/registryTurnPort";
import { createSessionRuntime } from "../src/features/sessions/runtime/sessionRuntime";
import {
  BUSY_PHASES,
  type RuntimeSnapshot,
  type SessionRuntime,
} from "../src/features/sessions/runtime/runtimeTypes";

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
export type WireFrame = {
  id?: number;
  error?: unknown;
  method?: string;
  result?: { turn?: { id: string } };
  params?: {
    input?: Array<{ text?: string }>;
    turnId?: string;
    expectedTurnId?: string;
    turn?: { id?: string };
    delta?: string;
  };
};
export type WireRow = {
  /** The fake child that logged the row: JSON-RPC ids repeat across children. */
  pid?: number;
  dir: "in" | "out";
  line: string;
  at: number;
  frame?: WireFrame;
};

export async function wait(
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

export const idle = (runtime: SessionRuntime, timeout = 5000) =>
  wait(
    runtime,
    (s) =>
      s.phase === "idle" &&
      s.queue.length === 0 &&
      s.steeringIds.length === 0 &&
      s.pendingSteers.length === 0,
    timeout,
  );

/** Each suite owns its actual children and wire log; no shared dev server. */
export function stressHarness() {
  let directory: string;
  let logFile: string;
  let backend: HostChildBackend;
  let release: (() => void) | undefined;
  let serial = 0;
  const runtimes: SessionRuntime[] = [];
  const sessions = new Set<string>();
  const binary = fileURLToPath(
    new URL("../tests/fake-agent/fake-codex.mjs", import.meta.url),
  );

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "monocode-stress-host-"));
    logFile = join(directory, "wire.jsonl");
    writeFileSync(logFile, "");
    vi.stubEnv("FAKE_AGENT_HOME", join(directory, "transcripts"));
    vi.stubEnv("FAKE_AGENT_LOG", logFile);
    vi.stubEnv("FAKE_AGENT_SPEED", "0.05");
    vi.stubEnv("FAKE_AGENT_SCENARIO", "reply");
    backend = new HostChildBackend({ codex: binary });
    configureChildBackend(backend);
    release = await acquireHarnessBridge();
    setCodexBinaryResolver(async () => ({ path: binary }));
    ensureCodexRegistered();
  });

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map((r) => r.dispose()));
    await Promise.all(
      [...sessions].map((id) => forgetHarnessSession("codex", id)),
    );
    sessions.clear();
    resetHarnessIdlePark();
    writeFileSync(logFile, "");
    vi.stubEnv("FAKE_AGENT_SPEED", "0.05");
    vi.stubEnv("FAKE_AGENT_SCENARIO", "reply");
  });

  afterAll(async () => {
    await backend?.close();
    release?.();
    resetHarnessIdlePark();
    vi.unstubAllEnvs();
    if (directory) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  function wire(): WireRow[] {
    return readFileSync(logFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const row = JSON.parse(line) as WireRow;
        try {
          return { ...row, frame: JSON.parse(row.line) as WireFrame };
        } catch (error) {
          expect(error).toBeInstanceOf(SyntaxError);
          return row;
        }
      });
  }

  function make() {
    const sessionId = `stress-${++serial}`;
    sessions.add(sessionId);
    const config = {
      harness: "codex" as const,
      sessionId,
      cwd: directory,
      model: "codex:fake-codex",
      runtimeMode: "supervised" as const,
    };
    const events: Array<{ seq: number; event: HarnessEvent }> = [];
    const started: string[] = [];
    const stoppedBeforeAccepted = new Set<string>();
    let current: { id: string; accepted: boolean } | undefined;
    const port = createRegistryTurnPort(() => config);
    const runtime: SessionRuntime = createSessionRuntime({
      sessionId,
      port: {
        ...port,
        start(request, sink) {
          started.push(request.id);
          const turn = { id: request.id, accepted: false };
          current = turn;
          return port
            .start(request, {
              accepted() {
                turn.accepted = true;
                sink.accepted();
              },
              event(event) {
                if (
                  event.type === "turn.started" ||
                  event.type === "turn.ready"
                ) {
                  turn.accepted = true;
                }
                sink.event(event);
              },
            })
            .finally(() => {
              if (current === turn) {
                current = undefined;
              }
            });
        },
      },
      onEvent: (event) =>
        events.push({ seq: runtime.snapshot().turn?.seq ?? 0, event }),
    });
    runtime.subscribe((snapshot) => {
      if (snapshot.phase === "stopping" && current && !current.accepted) {
        stoppedBeforeAccepted.add(current.id);
      }
    });
    runtimes.push(runtime);
    let id = 0;
    const send = (text: string, mode?: "queue" | "steer") => {
      const messageId = `${sessionId}-${++id}`;
      expect(
        runtime.dispatch({
          type: "send",
          message: { id: messageId, text, attachments: [] },
          mode,
        }).accepted,
      ).toBe(true);
      return messageId;
    };
    const text = (seq?: number) =>
      events
        .flatMap((entry) =>
          entry.event.type === "message.delta" &&
          (seq === undefined || seq === entry.seq)
            ? [entry.event.text]
            : [],
        )
        .join("");
    const stop = async () => {
      const at = performance.now();
      runtime.dispatch({ type: "stop" });
      await wait(runtime, (s) => !BUSY_PHASES.has(s.phase), 2000);
      expect(performance.now() - at).toBeLessThan(2000);
    };
    return {
      runtime,
      events,
      started,
      stoppedBeforeAccepted,
      send,
      text,
      stop,
    };
  }

  const inputs = (tag?: string) =>
    wire().filter(
      (row) =>
        row.dir === "in" &&
        ["turn/start", "turn/steer"].includes(row.frame?.method ?? "") &&
        (tag === undefined ||
          row.frame?.params?.input?.some((input) => input.text?.includes(tag))),
    );
  /** Inputs carrying `tag` that Codex accepted (answered without an error). */
  const accepted = (tag: string) => {
    const rows = wire();
    return inputs(tag).filter((attempt) => {
      const reply = rows.find(
        (row) =>
          row.at >= attempt.at &&
          row.pid === attempt.pid &&
          row.dir === "out" &&
          !row.frame?.method &&
          row.frame?.id === attempt.frame?.id,
      );
      return reply !== undefined && !reply.frame?.error;
    });
  };
  return { make, wire, inputs, accepted };
}
