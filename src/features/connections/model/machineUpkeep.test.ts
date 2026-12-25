import { describe, expect, it, vi } from "vitest";
import {
  BUSY_RETRY_MS,
  JOB_LIMIT_MS,
  MachineUpkeep,
  REPAIR_FIRST_MS,
  UNSURE_RETRY_MS,
  UPDATE_RETRY_MS,
  engineAge,
  upkeepLine,
  type Bundle,
  type UpkeepDeps,
  type UpkeepNote,
} from "./machineUpkeep";
import type { HostDescriptor, RemoteMachine } from "./protocol";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./connections", () => ({ refreshRemoteMachines: vi.fn() }));

const NEW = "0.16.0-aaaaaaaaaaaa";
const OLD = "0.16.0-bbbbbbbbbbbb";
const OTHER = "0.16.0-cccccccccccc";
const SILENT = "The host request did not complete. Retry to confirm its result.";
const BUSY =
  "MONOCODE_HOST_BUSY: chats are running on this machine, so it was not updated.";

const machine = (id: string, ssh: RemoteMachine["ssh"] = { target: id, remotePort: 3775, engine: "next" }): RemoteMachine => ({
  id,
  name: id,
  endpoint: "http://127.0.0.1:1",
  environmentId: `env-${id}`,
  ssh,
});

const host = (id: string, build?: HostDescriptor["build"], platform: HostDescriptor["platform"] = "linux"): HostDescriptor => ({
  protocolVersion: 1,
  environmentId: `env-${id}`,
  name: id,
  providers: [],
  capabilities: ["phones"],
  platform,
  build,
});

type Job = { machineId: string; quiet?: boolean; upgrade?: boolean };

function world(bundle: Bundle = { version: "0.16.0", id: NEW }) {
  const state = {
    time: 1_000_000,
    bundle,
    machines: [] as RemoteMachine[],
    /** What each machine says when asked to describe itself; a string is the error. */
    hosts: new Map<string, HostDescriptor | string>(),
    /** The error each job ends with, by machine; none means it worked. */
    outcomes: new Map<string, string>(),
    jobs: [] as Job[],
    described: [] as string[],
    notes: new Map<string, UpkeepNote>(),
    /** Machines whose job never ends, and the jobs stopped for it. */
    hung: new Set<string>(),
    cancelled: [] as string[],
    changed: 0,
    held: false,
    updates: true,
    data: new Map<string, string>(),
    /** Nothing can be written down, as with a full or blocked store. */
    full: false,
    /** Runs while a machine is being asked, which on a real one can take a while. */
    during: undefined as ((machineId: string) => void) | undefined,
  };
  const deps: UpkeepDeps = {
    invoke: async <T,>(command: string, args: Record<string, unknown> = {}) => {
      const id = String(args.machineId ?? args.jobId ?? "");
      switch (command) {
        case "remote_machines":
          return state.machines as T;
        case "remote_host_build":
          return state.bundle as T;
        case "remote_request": {
          state.described.push(id);
          state.during?.(id);
          const answer = state.hosts.get(id) ?? SILENT;
          if (typeof answer === "string") throw answer;
          return answer as T;
        }
        case "remote_ssh_reconnect":
          state.jobs.push(args as Job);
          return id as T;
        case "remote_ssh_poll":
          if (state.hung.has(id)) return { id, message: "", done: false, error: null } as T;
          return { id, message: "", done: true, error: state.outcomes.get(id) ?? null } as T;
        case "remote_ssh_cancel":
          state.cancelled.push(id);
          return undefined as T;
        default:
          throw new Error(`unexpected ${command}`);
      }
    },
    now: () => state.time,
    sleep: async (ms) => {
      state.time += ms;
    },
    storage: {
      getItem: (key) => state.data.get(key) ?? null,
      setItem: (key, value) => {
        if (state.full) throw new Error("QuotaExceededError");
        state.data.set(key, value);
      },
    },
    changed: () => {
      state.changed += 1;
    },
    note: (id, note) => {
      if (note) state.notes.set(id, note);
      else state.notes.delete(id);
    },
  };
  let keeper = new MachineUpkeep(deps);
  return {
    state,
    round: () => keeper.round({ updates: () => state.updates, held: () => state.held }),
    /** The app was closed and opened again, perhaps as a newer one. */
    reopen: (next?: Bundle) => {
      if (next) state.bundle = next;
      keeper = new MachineUpkeep(deps);
    },
    wait: (ms: number) => {
      state.time += ms;
    },
  };
}

describe("engineAge", () => {
  const bundle = { version: "0.16.0", id: NEW };
  it.each([
    ["the same build", { version: "0.16.0", id: NEW }, "current"],
    ["a lower release", { version: "0.15.9", id: "0.15.9-x" }, "older"],
    ["a higher release", { version: "0.17.0", id: "0.17.0-x" }, "newer"],
    ["a build this computer carried before", { version: "0.16.0", id: OLD }, "older"],
    ["a build of this release it has never seen", { version: "0.16.0", id: OTHER }, "unknown"],
    ["this release without a build id", { version: "0.16.0" }, "unknown"],
    ["an engine from before builds were reported", null, "older"],
  ] as const)("%s", (_name, build, age) => {
    expect(engineAge(build, bundle, [OLD, NEW])).toBe(age);
  });

  it("cannot tell when this app has no build id of its own", () => {
    expect(engineAge({ version: "0.1.0" }, { version: "0.16.0", id: null }, [])).toBe("unknown");
  });
});

describe("MachineUpkeep", () => {
  it("gives a machine saved before upkeep began this app's engine, once", async () => {
    const { state, round } = world();
    state.machines = [machine("lab")];
    state.hosts.set("lab", host("lab", { version: "0.16.0", id: OTHER }));
    await round();
    expect(state.jobs).toEqual([{ machineId: "lab", quiet: true, upgrade: true }]);
    expect(state.changed).toBe(1);
    expect(state.notes.size).toBe(0);
    // Another computer put its own build there afterwards: no tug of war.
    state.hosts.set("lab", host("lab", { version: "0.16.0", id: OLD }));
    await round();
    await round();
    expect(state.jobs).toHaveLength(1);
  });

  it("leaves a machine added later alone unless its engine is known to be older", async () => {
    const { state, round, reopen } = world({ version: "0.16.0", id: OLD });
    await round();
    reopen({ version: "0.16.0", id: NEW });
    state.machines = ["same", "strange", "carried", "lower", "higher", "windows"].map((id) => machine(id));
    state.hosts.set("same", host("same", { version: "0.16.0", id: NEW }));
    state.hosts.set("strange", host("strange", { version: "0.16.0", id: OTHER }));
    state.hosts.set("carried", host("carried", { version: "0.16.0", id: OLD }));
    state.hosts.set("lower", host("lower", { version: "0.15.2", id: "0.15.2-x" }));
    state.hosts.set("higher", host("higher", { version: "0.17.0", id: "0.17.0-x" }));
    state.hosts.set("windows", host("windows", { version: "0.15.0" }, "win32"));
    await round();
    expect(state.jobs.map((job) => job.machineId)).toEqual(["carried", "lower"]);
    expect(state.jobs.every((job) => job.quiet && job.upgrade)).toBe(true);
  });

  it("only asks machines it may look after", async () => {
    const { state, round } = world();
    state.machines = [
      machine("url", null),
      machine("old-engine", { target: "old", remotePort: 3774 }),
      machine("lab"),
    ];
    state.hosts.set("lab", host("lab", { version: "0.16.0", id: NEW }));
    await round();
    expect(state.described).toEqual(["lab"]);
    expect(state.jobs).toEqual([]);
  });

  it("does nothing by itself for a build that cannot be compared", async () => {
    const { state, round } = world({ version: "0.16.0", id: null });
    state.machines = [machine("lab")];
    state.hosts.set("lab", host("lab", { version: "0.1.0", id: "0.1.0-x" }));
    await round();
    expect(state.jobs).toEqual([]);
  });

  it("waits for running chats without counting it as a failure", async () => {
    const { state, round, wait } = world();
    state.machines = [machine("lab")];
    state.hosts.set("lab", host("lab", { version: "0.15.0", id: "0.15.0-x" }));
    state.outcomes.set("lab", BUSY);
    await round();
    expect(state.notes.get("lab")).toEqual({ kind: "waiting" });
    expect(upkeepLine(state.notes.get("lab"))).toContain("updates by itself");
    await round();
    expect(state.jobs).toHaveLength(1);
    for (let tries = 2; tries <= 6; tries++) {
      wait(BUSY_RETRY_MS);
      await round();
      expect(state.jobs).toHaveLength(tries);
    }
    state.outcomes.delete("lab");
    wait(BUSY_RETRY_MS);
    await round();
    expect(state.jobs).toHaveLength(7);
    expect(state.notes.size).toBe(0);
    expect(state.changed).toBe(1);
  });

  it("leaves an engine that cannot say whether chats are running, and says so", async () => {
    const { state, round, wait } = world();
    state.machines = [machine("lab")];
    state.hosts.set("lab", host("lab", { version: "0.15.0", id: "0.15.0-x" }));
    state.outcomes.set(
      "lab",
      "MONOCODE_HOST_UNSURE: this machine could not say whether chats are running, so it was not updated.",
    );
    await round();
    expect(state.notes.get("lab")).toEqual({ kind: "unsure" });
    expect(upkeepLine(state.notes.get("lab"))).toContain("press Update");
    wait(BUSY_RETRY_MS);
    await round();
    expect(state.jobs).toHaveLength(1);
    // A loaded engine answers later, so it is asked again now and then, and never given up on.
    for (let tries = 2; tries <= 6; tries++) {
      wait(UNSURE_RETRY_MS);
      await round();
      expect(state.jobs).toHaveLength(tries);
      expect(state.notes.get("lab")).toEqual({ kind: "unsure" });
    }
    // Someone pressed Update: the machine runs this app's engine and the line goes.
    state.hosts.set("lab", host("lab", { version: "0.16.0", id: NEW }));
    await round();
    expect(state.notes.size).toBe(0);
  });

  it.each([
    "Connection cancelled",
    "Another machine is being looked after. Try again shortly.",
    "SSH setup failed: Another host installation is running. Try again shortly.",
  ])("does not count a job that gave way to a person's setup: %s", async (error) => {
    const { state, round } = world();
    state.machines = [machine("behind"), machine("silent")];
    state.hosts.set("behind", host("behind", { version: "0.15.0", id: "0.15.0-x" }));
    state.outcomes.set("behind", error);
    state.outcomes.set("silent", error);
    for (let index = 0; index < 6; index++) await round();
    // Tried again every round, with no line on the row and nothing held against the machine.
    expect(state.jobs.filter((job) => job.machineId === "behind")).toHaveLength(6);
    expect(state.jobs.filter((job) => job.machineId === "silent")).toHaveLength(5);
    expect(state.notes.size).toBe(0);
  });

  it("still gives up after three tries when nothing can be written down", async () => {
    const { state, round, wait } = world();
    state.full = true;
    state.machines = [machine("lab")];
    state.hosts.set("lab", host("lab", { version: "0.15.0", id: "0.15.0-x" }));
    state.outcomes.set("lab", "Node.js could not be downloaded.");
    await round();
    wait(UPDATE_RETRY_MS[0]);
    await round();
    wait(UPDATE_RETRY_MS[1]);
    await round();
    expect(state.jobs).toHaveLength(3);
    expect(state.notes.get("lab")?.kind).toBe("stuck");
    for (let day = 0; day < 3; day++) {
      wait(24 * 60 * 60_000);
      await round();
    }
    expect(state.jobs).toHaveLength(3);
    // Once the store works again it is written down after all.
    state.full = false;
    state.hosts.set("lab", host("lab", { version: "0.16.0", id: NEW }));
    await round();
    expect(state.data.size).toBe(1);
    expect([...state.data.values()][0]).not.toContain("Node.js");
    expect(JSON.parse([...state.data.values()][0]).failed).toEqual({});
  });

  it("gives up on a build after three failed tries, also across restarts", async () => {
    const { state, round, wait, reopen } = world();
    state.machines = [machine("lab")];
    state.hosts.set("lab", host("lab", { version: "0.15.0", id: "0.15.0-x" }));
    state.outcomes.set("lab", "Node.js could not be downloaded.");
    await round();
    await round();
    expect(state.jobs).toHaveLength(1);
    expect(state.notes.size).toBe(0);
    wait(UPDATE_RETRY_MS[0]);
    await round();
    expect(state.jobs).toHaveLength(2);
    wait(UPDATE_RETRY_MS[1]);
    await round();
    expect(state.jobs).toHaveLength(3);
    expect(state.notes.get("lab")).toEqual({
      kind: "stuck",
      error: "Node.js could not be downloaded.",
    });
    wait(24 * 60 * 60_000);
    await round();
    reopen();
    await round();
    expect(state.jobs).toHaveLength(3);
    // A newer app is a new reason to try.
    reopen({ version: "0.16.1", id: "0.16.1-dddddddddddd" });
    await round();
    expect(state.jobs).toHaveLength(4);
  });

  it("starts the engine again after two rounds without an answer, less and less often", async () => {
    const { state, round, wait } = world();
    state.machines = [machine("lab")];
    state.outcomes.set("lab", "SSH connection failed: timed out");
    await round();
    expect(state.jobs).toEqual([]);
    await round();
    expect(state.jobs).toEqual([{ machineId: "lab", quiet: true }]);
    await round();
    expect(state.jobs).toHaveLength(1);
    wait(REPAIR_FIRST_MS);
    await round();
    expect(state.jobs).toHaveLength(2);
    wait(REPAIR_FIRST_MS);
    await round();
    expect(state.jobs).toHaveLength(2);
    wait(REPAIR_FIRST_MS * 2);
    await round();
    expect(state.jobs).toHaveLength(3);
    // It came back: the next silence starts from the beginning.
    state.outcomes.delete("lab");
    wait(60 * 60_000);
    await round();
    expect(state.jobs).toHaveLength(4);
    expect(state.changed).toBe(1);
    expect(state.notes.size).toBe(0);
  });

  it("does not start anything for a machine that answers but refuses", async () => {
    const { state, round } = world();
    state.machines = [machine("lab")];
    state.hosts.set("lab", "Host rejected request: Device credential is invalid or revoked");
    for (let index = 0; index < 4; index++) await round();
    state.hosts.set("lab", "Host identity changed. Add this machine again before continuing.");
    for (let index = 0; index < 4; index++) await round();
    expect(state.jobs).toEqual([]);
  });

  it("stands back while a person runs their own setup", async () => {
    const { state, round } = world();
    state.machines = [machine("lab")];
    state.hosts.set("lab", host("lab", { version: "0.15.0", id: "0.15.0-x" }));
    state.held = true;
    await round();
    expect(state.described).toEqual([]);
    state.held = false;
    await round();
    expect(state.jobs).toHaveLength(1);
  });

  it("starts nothing when a person began their own setup while a machine was being asked", async () => {
    const { state, round } = world();
    state.machines = [machine("behind"), machine("silent")];
    state.hosts.set("behind", host("behind", { version: "0.15.0", id: "0.15.0-x" }));
    // The first round only counts the silent machine's missing answer.
    state.outcomes.set("behind", BUSY);
    await round();
    expect(state.jobs).toHaveLength(1);
    state.jobs.length = 0;
    state.outcomes.delete("behind");
    // The update is due again, so only their setup keeps it from starting.
    state.time += BUSY_RETRY_MS;
    for (const [asked, other] of [
      ["behind", "silent"],
      ["silent", "behind"],
    ]) {
      // The machine being asked goes first: nothing starts for the one after it either.
      state.machines = [machine(asked), machine(other)];
      state.held = false;
      state.described.length = 0;
      state.during = (id) => {
        if (id === asked) state.held = true;
      };
      await round();
      expect(state.described).toContain(asked);
      expect(state.jobs).toEqual([]);
    }
    // Their setup is over: both get what they were owed.
    state.machines = [machine("behind"), machine("silent")];
    state.during = undefined;
    state.held = false;
    state.jobs.length = 0;
    state.time += BUSY_RETRY_MS;
    await round();
    expect(state.jobs.map((job) => job.machineId)).toEqual(["behind", "silent"]);
  });

  it("stops updating from the next machine on once updates are switched off", async () => {
    const { state, round } = world();
    state.machines = [machine("first"), machine("second")];
    for (const id of ["first", "second"])
      state.hosts.set(id, host(id, { version: "0.15.0", id: "0.15.0-x" }));
    state.during = (id) => {
      if (id === "second") state.updates = false;
    };
    await round();
    expect(state.jobs.map((job) => job.machineId)).toEqual(["first"]);
  });

  it("with updates switched off still starts a stopped engine", async () => {
    const { state, round } = world();
    state.updates = false;
    state.machines = [machine("behind"), machine("silent")];
    state.hosts.set("behind", host("behind", { version: "0.15.0", id: "0.15.0-x" }));
    await round();
    await round();
    expect(state.jobs).toEqual([{ machineId: "silent", quiet: true }]);
  });

  it("stops a job that never ends and goes on to the next machine", async () => {
    const { state, round } = world();
    state.machines = [machine("stuck"), machine("lab")];
    for (const id of ["stuck", "lab"])
      state.hosts.set(id, host(id, { version: "0.15.0", id: "0.15.0-x" }));
    state.hung.add("stuck");
    const before = state.time;
    await round();
    expect(state.cancelled).toEqual(["stuck"]);
    expect(state.time - before).toBeGreaterThan(JOB_LIMIT_MS);
    expect(state.time - before).toBeLessThan(JOB_LIMIT_MS + 5_000);
    expect(state.jobs.map((job) => job.machineId)).toEqual(["stuck", "lab"]);
    // It counts as one failed try, so the wait before the next one applies.
    await round();
    expect(state.jobs).toHaveLength(2);
  });

  it("forgets a machine that was removed", async () => {
    const { state, round } = world();
    state.machines = [machine("lab")];
    state.hosts.set("lab", host("lab", { version: "0.15.0", id: "0.15.0-x" }));
    state.outcomes.set("lab", BUSY);
    await round();
    expect(state.notes.has("lab")).toBe(true);
    state.machines = [];
    await round();
    expect(state.notes.size).toBe(0);
  });
});
