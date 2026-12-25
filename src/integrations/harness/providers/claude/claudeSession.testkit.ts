import { afterEach, beforeEach, expect, vi } from "vitest";
import type {
  HarnessEvent,
  HarnessSessionInput,
  ProviderSessionWatcher,
} from "../../core/types";

const wire = vi.hoisted(() => ({
  line: (_line: string) => undefined as void,
  stderr: (_line: string) => undefined as void,
  exit: (_code?: number | null) => undefined as void,
  sent: [] as Record<string, any>[],
  spawns: [] as string[][],
  locations: [] as unknown[][],
  effortAutos: [] as (boolean | undefined)[],
  transfers: [] as unknown[][],
  ack: true,
  rejectUser: false,
}));
vi.mock("../../core/child", () => ({
  resolveClaudeBinary: async () => ({ path: "/fake/claude" }),
  pidForSession: () => 5151,
  sessionIdForPid: (pid: number) => (pid === 4242 ? "sender" : undefined),
  watchChild: (
    _id: string,
    line: typeof wire.line,
    exit: typeof wire.exit,
    stderr?: typeof wire.stderr,
  ) => {
    wire.line = line;
    wire.exit = exit;
    wire.stderr = stderr ?? (() => undefined);
  },
  unwatchChild: vi.fn(),
  killChild: vi.fn(async () => undefined),
  spawnChild: async (
    _id: string,
    _path: string,
    args: string[],
    cwd: string,
    account: unknown,
    _provider: unknown,
    _store: unknown,
    _askEdits: unknown,
    effortAuto?: boolean,
  ) => {
    wire.spawns.push(args);
    wire.locations.push([cwd, account]);
    wire.effortAutos.push(effortAuto);
  },
  transferProviderSession: async (...args: unknown[]) => {
    wire.transfers.push(args);
  },
  writeChild: async (_id: string, line: string) => {
    const frame = JSON.parse(line);
    if (frame.type === "user" && wire.rejectUser) {
      throw new Error("write failed");
    }
    wire.sent.push(frame);
    if (wire.ack && frame.type === "control_request") {
      wire.line(
        JSON.stringify({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: frame.request_id,
            response: {},
          },
        }),
      );
    }
  },
}));
vi.mock("../../../../platform/errors/report", () => ({ report: vi.fn() }));
const claude = await import("./claude");
const { TurnNotReadyError } = await import("../../core/types");
const events: HarnessEvent[] = [];
const providerEvents: HarnessEvent[] = [];
const watcher: ProviderSessionWatcher = {
  turnStarted: vi.fn(() => (event: HarnessEvent) => providerEvents.push(event)),
  turnEnded: vi.fn(),
  jobs: vi.fn(),
};
const input = (
  patch: Partial<HarnessSessionInput> = {},
): HarnessSessionInput => ({
  sessionId: "s",
  cwd: "/repo",
  model: "claude:claude-sonnet-5",
  runtimeMode: "supervised",
  onEvent: (event) => events.push(event),
  ...patch,
});
const emit = (frame: Record<string, unknown>) =>
  wire.line(JSON.stringify(frame));
const result = (patch = {}) =>
  emit({ type: "result", subtype: "success", ...patch });
async function flush() {
  for (let i = 0; i < 30; i++) {
    await Promise.resolve();
  }
}
async function start() {
  const turn = claude.sendClaudeTurn({ ...input(), text: "hello" });
  await flush();
  expect(wire.sent.some((frame) => frame.type === "user")).toBe(true);
  return { turn };
}
function job() {
  emit({
    type: "system",
    subtype: "task_started",
    task_id: "j",
    task_type: "local_bash",
    description: "Sleep",
    is_backgrounded: true,
  });
}
beforeEach(() => {
  claude.__claudeTestReset();
  wire.sent.length = 0;
  wire.spawns.length = 0;
  wire.locations.length = 0;
  wire.effortAutos.length = 0;
  wire.transfers.length = 0;
  wire.ack = true;
  wire.rejectUser = false;
  events.length = 0;
  providerEvents.length = 0;
  vi.clearAllMocks();
});
afterEach(async () => {
  await claude.stopClaudeSession("s");
  vi.useRealTimers();
});

export {
  claude,
  wire,
  events,
  providerEvents,
  watcher,
  input,
  emit,
  result,
  flush,
  start,
  job,
  TurnNotReadyError,
};
