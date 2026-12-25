import { invoke } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";
import { refreshRemoteMachines } from "./connections";
import {
  REMOTE_PROVIDERS,
  onOldEngine,
  type HostDescriptor,
  type RemoteMachine,
  type SshSetup,
} from "./protocol";

/**
 * Looks after the saved SSH machines without anyone asking. It gives each one
 * this app's engine once its chats are idle, and starts the engine again when
 * the machine no longer answers. A person's own Update and Reconnect buttons
 * stay as they are and always win: starting their setup stops a job of this one.
 */

export type Bundle = { version: string; id: string | null };

// Compares dotted release numbers; a pre-release tag counts as the same release.
export function compareVersions(a: string, b: string) {
  const parts = (value: string) =>
    value.split(/[-+]/)[0].split(".").map((part) => Number(part) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff) return Math.sign(diff);
  }
  return 0;
}

export type EngineAge = "current" | "older" | "newer" | "unknown";

/**
 * How a machine's engine compares with the one this app carries. Builds of one
 * release differ only by a content hash, which has no order. So a build counts
 * as older only when this computer has carried it before.
 */
export function engineAge(
  build: HostDescriptor["build"] | null,
  bundle: Bundle,
  carried: readonly string[],
): EngineAge {
  if (!bundle.id) return "unknown";
  // Engines from before builds were reported.
  if (!build) return "older";
  const order = compareVersions(build.version, bundle.version);
  if (order) return order > 0 ? "newer" : "older";
  if (build.id === bundle.id) return "current";
  return build.id && carried.includes(build.id) ? "older" : "unknown";
}

/** What a machine's row says while it is being looked after. */
export type UpkeepNote =
  | { kind: "updating" }
  /** Chats or other work run on it, so the update waits for them. */
  | { kind: "waiting" }
  /** Its engine cannot say whether work is running, so it is left alone. */
  | { kind: "unsure" }
  | { kind: "starting" }
  /** Gave up on this build; the person's own Update button is the way on. */
  | { kind: "stuck"; error: string };

/** What this computer remembers about its machines between runs. */
export type UpkeepMemory = {
  /** Engine builds this app has carried here, oldest first. */
  carried: string[];
  /**
   * Machines saved before upkeep began. Their engine came from an earlier
   * build of this app that was never written down, so it is taken as older, once.
   */
  inherited: string[];
  /** The build each machine was last given without anyone asking. */
  given: Record<string, string>;
  /** Updates that failed, with the build they were tried with. */
  failed: Record<string, { build: string; tries: number }>;
};

export type UpkeepDeps = {
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  storage: Pick<Storage, "getItem" | "setItem">;
  /** The saved machines changed, e.g. an engine came back on another port. */
  changed: () => void;
  note: (machineId: string, note?: UpkeepNote) => void;
};

export const ROUND_MS = 2 * 60_000;
export const BUSY_RETRY_MS = 10 * 60_000;
/** An engine too old to say stays so until someone updates it; a loaded one answers later. */
export const UNSURE_RETRY_MS = 60 * 60_000;
export const UPDATE_RETRY_MS = [10 * 60_000, 60 * 60_000];
export const MAX_UPDATE_TRIES = 3;
/** Rounds in a row without an answer before the engine is started again. */
export const SILENT_ROUNDS = 2;
export const REPAIR_FIRST_MS = 2 * 60_000;
export const REPAIR_MAX_MS = 60 * 60_000;
/** A job still going after this long is stopped, so one stuck machine cannot hold up the rest. */
export const JOB_LIMIT_MS = 20 * 60_000;
const MAX_CARRIED = 40;
const MEMORY_KEY = "monocode.machine-upkeep.v1";
const UPDATES_KEY = "monocode.machine-upkeep.updates";
const DEV_KEY = "monocode.machine-upkeep.dev";
/** Printed by the machine when it kept its engine because turns were running. */
const HOST_BUSY = "MONOCODE_HOST_BUSY";
/** Printed when its engine could not say whether turns were running, and was kept too. */
const HOST_UNSURE = "MONOCODE_HOST_UNSURE";
/**
 * Someone's own setup had the machine, came first, or stopped this job. None of
 * that is a failure of the machine, so nothing is counted against it.
 */
const GAVE_WAY = [
  "is being looked after",
  "Connection cancelled",
  "Another host installation is running",
];
const gaveWay = (error: string) => GAVE_WAY.some((text) => error.includes(text));

export type RoundOptions = {
  /** Asked before each update, so switching them off holds from the next machine on. */
  updates: () => boolean;
  /** Asked before each job: a person is running their own setup. */
  held: () => boolean;
};

const messageOf = (reason: unknown) =>
  reason instanceof Error ? reason.message : String(reason);

/** Something on the machine replied, so starting the engine again would not help. */
const answered = (message: string) =>
  /^(Host |Invalid host response)/.test(message);

type Track = {
  silent: number;
  repairAt: number;
  repairDelay: number;
  updateAt: number;
};

function readMemory(storage: UpkeepDeps["storage"]): UpkeepMemory | undefined {
  try {
    const saved: unknown = JSON.parse(storage.getItem(MEMORY_KEY) ?? "null");
    if (!saved || typeof saved !== "object") return undefined;
    const memory = saved as Partial<UpkeepMemory>;
    const strings = (value: unknown) =>
      Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === "string")
        : [];
    const given: UpkeepMemory["given"] = {};
    for (const [id, build] of Object.entries(memory.given ?? {}))
      if (typeof build === "string") given[id] = build;
    const failed: UpkeepMemory["failed"] = {};
    for (const [id, entry] of Object.entries(memory.failed ?? {}))
      if (typeof entry?.build === "string" && Number.isFinite(entry.tries))
        failed[id] = { build: entry.build, tries: entry.tries };
    return {
      carried: strings(memory.carried),
      inherited: strings(memory.inherited),
      given,
      failed,
    };
  } catch {
    return undefined;
  }
}

export class MachineUpkeep {
  private readonly tracks = new Map<string, Track>();
  private bundle: Bundle | undefined;
  /** The memory that could not be written down, kept for as long as the app runs. */
  private unsaved: UpkeepMemory | undefined;

  constructor(private readonly deps: UpkeepDeps) {}

  /**
   * One pass over the saved machines, one machine at a time. With updates off
   * it still starts stopped engines again.
   */
  async round(options: RoundOptions): Promise<void> {
    if (options.held()) return;
    let machines: RemoteMachine[];
    try {
      const listed = await this.deps.invoke<RemoteMachine[]>("remote_machines");
      if (!Array.isArray(listed)) return;
      machines = listed.filter((machine) => machine.ssh && !onOldEngine(machine));
    } catch {
      return;
    }
    if (!this.bundle) {
      this.bundle = await this.deps
        .invoke<Bundle>("remote_host_build")
        .catch(() => undefined);
    }
    const memory = this.remember(machines);
    const ids = new Set(machines.map((machine) => machine.id));
    for (const id of [...this.tracks.keys()]) {
      if (!ids.has(id)) {
        this.tracks.delete(id);
        this.deps.note(id);
      }
    }
    for (const machine of machines) {
      if (options.held()) return;
      await this.tend(machine, memory, options).catch(() => {});
    }
  }

  /** Reads the memory, starting it on the first run, and adds this app's build. */
  private remember(machines: RemoteMachine[]): UpkeepMemory {
    const saved = this.unsaved ?? readMemory(this.deps.storage);
    const memory = saved ?? {
      carried: [],
      inherited: machines.map((machine) => machine.id),
      given: {},
      failed: {},
    };
    const build = this.bundle?.id;
    if (build && memory.carried[memory.carried.length - 1] !== build) {
      memory.carried = [
        ...memory.carried.filter((entry) => entry !== build),
        build,
      ].slice(-MAX_CARRIED);
      this.save(memory);
    } else if (!saved) {
      this.save(memory);
    }
    return memory;
  }

  private save(memory: UpkeepMemory) {
    try {
      this.deps.storage.setItem(MEMORY_KEY, JSON.stringify(memory));
      this.unsaved = undefined;
    } catch {
      // Without storage it is remembered here, so a failing update still stops after its tries.
      this.unsaved = memory;
    }
  }

  private track(machineId: string): Track {
    let track = this.tracks.get(machineId);
    if (!track) {
      track = { silent: 0, repairAt: 0, repairDelay: REPAIR_FIRST_MS, updateAt: 0 };
      this.tracks.set(machineId, track);
    }
    return track;
  }

  private async tend(
    machine: RemoteMachine,
    memory: UpkeepMemory,
    options: RoundOptions,
  ): Promise<void> {
    const track = this.track(machine.id);
    let host: HostDescriptor;
    try {
      host = await this.deps.invoke<HostDescriptor>("remote_request", {
        machineId: machine.id,
        method: "environment.describe",
        params: { supportedProviders: REMOTE_PROVIDERS },
      });
    } catch (reason) {
      if (answered(messageOf(reason))) {
        // Refused or another machine: a person has to pair it again.
        track.silent = 0;
        return;
      }
      track.silent += 1;
      // Asking can take a while, and a person may have started their own setup since.
      if (
        track.silent >= SILENT_ROUNDS &&
        this.deps.now() >= track.repairAt &&
        !options.held()
      )
        await this.repair(machine, track);
      return;
    }
    track.silent = 0;
    track.repairAt = 0;
    track.repairDelay = REPAIR_FIRST_MS;
    const bundle = this.bundle;
    // Windows machines install a release download, not this app's engine.
    if (!options.updates() || !bundle?.id || host.platform === "win32") {
      this.deps.note(machine.id);
      return;
    }
    const age = engineAge(host.build ?? null, bundle, memory.carried);
    if (age === "current") {
      this.settle(machine.id, memory);
      this.deps.note(machine.id);
      return;
    }
    const ours =
      age === "older" ||
      (age === "unknown" && memory.inherited.includes(machine.id));
    // Given this build once already: someone else changed the machine since.
    if (!ours || memory.given[machine.id] === bundle.id) {
      this.deps.note(machine.id);
      return;
    }
    const failed = memory.failed[machine.id];
    if (failed?.build === bundle.id && failed.tries >= MAX_UPDATE_TRIES) return;
    if (this.deps.now() < track.updateAt || options.held()) return;
    await this.update(machine, track, memory, bundle.id);
  }

  /** The machine runs this app's build: nothing about it is owed any more. */
  private settle(machineId: string, memory: UpkeepMemory) {
    if (!memory.inherited.includes(machineId) && !memory.failed[machineId]) return;
    memory.inherited = memory.inherited.filter((id) => id !== machineId);
    delete memory.failed[machineId];
    this.save(memory);
  }

  private async update(
    machine: RemoteMachine,
    track: Track,
    memory: UpkeepMemory,
    build: string,
  ): Promise<void> {
    this.deps.note(machine.id, { kind: "updating" });
    const error = await this.job(machine.id, true);
    if (error === undefined) {
      memory.given[machine.id] = build;
      this.settle(machine.id, memory);
      this.save(memory);
      this.deps.note(machine.id);
      this.deps.changed();
      return;
    }
    if (error.includes(HOST_BUSY)) {
      track.updateAt = this.deps.now() + BUSY_RETRY_MS;
      this.deps.note(machine.id, { kind: "waiting" });
      return;
    }
    if (error.includes(HOST_UNSURE)) {
      track.updateAt = this.deps.now() + UNSURE_RETRY_MS;
      this.deps.note(machine.id, { kind: "unsure" });
      return;
    }
    if (gaveWay(error)) {
      this.deps.note(machine.id);
      return;
    }
    const before = memory.failed[machine.id];
    const tries = (before?.build === build ? before.tries : 0) + 1;
    memory.failed[machine.id] = { build, tries };
    this.save(memory);
    track.updateAt =
      this.deps.now() + UPDATE_RETRY_MS[Math.min(tries, UPDATE_RETRY_MS.length) - 1];
    this.deps.note(
      machine.id,
      tries >= MAX_UPDATE_TRIES ? { kind: "stuck", error } : undefined,
    );
  }

  private async repair(machine: RemoteMachine, track: Track): Promise<void> {
    this.deps.note(machine.id, { kind: "starting" });
    const error = await this.job(machine.id, false);
    this.deps.note(machine.id);
    if (error === undefined) {
      track.silent = 0;
      track.repairDelay = REPAIR_FIRST_MS;
      this.deps.changed();
      return;
    }
    if (gaveWay(error)) return;
    track.repairAt = this.deps.now() + track.repairDelay;
    track.repairDelay = Math.min(track.repairDelay * 3, REPAIR_MAX_MS);
  }

  /** Runs one setup job that never asks anything. Returns its error, if any. */
  private async job(machineId: string, upgrade: boolean): Promise<string | undefined> {
    try {
      const id = await this.deps.invoke<string>("remote_ssh_reconnect", {
        machineId,
        quiet: true,
        ...(upgrade ? { upgrade: true } : {}),
      });
      const started = this.deps.now();
      for (;;) {
        const job = await this.deps.invoke<SshSetup>("remote_ssh_poll", { jobId: id });
        if (job.done) return job.error ? String(job.error) : undefined;
        if (this.deps.now() - started > JOB_LIMIT_MS) {
          await this.deps.invoke("remote_ssh_cancel", { jobId: id }).catch(() => {});
          return "It took too long and was stopped.";
        }
        await this.deps.sleep(1_000);
      }
    } catch (reason) {
      return messageOf(reason);
    }
  }
}

const notes = new Map<string, UpkeepNote>();
let shown: Readonly<Record<string, UpkeepNote>> = {};
const watchers = new Set<() => void>();

/** Puts a line on a machine's row in Settings, or takes it away. */
export function setUpkeepNote(machineId: string, note?: UpkeepNote) {
  const before = notes.get(machineId);
  if (!note && !before) return;
  if (note && before && JSON.stringify(note) === JSON.stringify(before)) return;
  if (note) notes.set(machineId, note);
  else notes.delete(machineId);
  shown = Object.fromEntries(notes);
  for (const watcher of [...watchers]) watcher();
}

function watchNotes(watcher: () => void) {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}

/** What each machine's row should say about the upkeep in progress, by machine. */
export function useUpkeepNotes(): Readonly<Record<string, UpkeepNote>> {
  return useSyncExternalStore(watchNotes, () => shown);
}

export function upkeepLine(note: UpkeepNote | undefined): string | undefined {
  switch (note?.kind) {
    case "updating":
      return "Updating by itself…";
    case "waiting":
      return "Work is running on it · it updates by itself when that is done";
    case "unsure":
      return "Can't tell if work is running on it · press Update when it is free";
    case "starting":
      return "Not answering · starting MonoCode on it again…";
    case "stuck":
      return `Could not update by itself: ${note.error}`;
    default:
      return undefined;
  }
}

let holds = 0;

/** Keeps upkeep from starting anything while a person runs their own setup. */
export function holdMachineUpkeep(): () => void {
  holds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
  };
}

const UPDATES_CHANGE = "monocode:machine-upkeep-updates";

export function machineUpdatesOn(): boolean {
  try {
    return localStorage.getItem(UPDATES_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setMachineUpdates(on: boolean) {
  try {
    if (on) localStorage.removeItem(UPDATES_KEY);
    else localStorage.setItem(UPDATES_KEY, "off");
  } catch {
    // The choice then lasts for this window only, which is where it was made.
  }
  window.dispatchEvent(new Event(UPDATES_CHANGE));
}

export function useMachineUpdatesOn(): boolean {
  return useSyncExternalStore((watcher) => {
    window.addEventListener(UPDATES_CHANGE, watcher);
    return () => window.removeEventListener(UPDATES_CHANGE, watcher);
  }, machineUpdatesOn);
}

/** A build from a working tree must not put its engine on real machines. */
function upkeepAllowed(): boolean {
  if (!import.meta.env.DEV) return true;
  try {
    return localStorage.getItem(DEV_KEY) === "1";
  } catch {
    return false;
  }
}

/** Runs upkeep for as long as the window that owns it is open. */
export function useMachineUpkeep(enabled: boolean) {
  useEffect(() => {
    if (!enabled || !upkeepAllowed()) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const keeper = new MachineUpkeep({
      invoke,
      now: Date.now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      storage: localStorage,
      changed: refreshRemoteMachines,
      note: setUpkeepNote,
    });
    const tick = async () => {
      await keeper
        .round({ updates: machineUpdatesOn, held: () => disposed || holds > 0 })
        .catch(() => {});
      if (!disposed) timer = setTimeout(() => void tick(), ROUND_MS);
    };
    // Let the app finish opening first.
    timer = setTimeout(() => void tick(), 20_000);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [enabled]);
}
