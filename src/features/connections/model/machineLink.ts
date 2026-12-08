import { remoteRequest } from "./connections";
import {
  REMOTE_PROVIDERS,
  SESSION_WATCH_MAX_MS,
  type CommandReceipt,
  type HostBoot,
  type HostCommand,
  type HostDescriptor,
  type HostStopReason,
  type SessionWatchResult,
} from "./protocol";

export type LinkDeps = {
  request: <T>(method: string, params: Record<string, unknown>) => Promise<T>;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  /** The outbox. */
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** Every state change, with a reason. */
  log?: (step: string, detail?: Record<string, unknown>) => void;
};

export type LinkState = {
  online: boolean;
  /** Last failure, verbatim (e.g. "Machine is unreachable…"); cleared when online. */
  error?: string;
  boot?: HostBoot;
  /** Set when a new bootId is seen after an earlier one; cleared by ackRestart(). */
  restart?: { reason: HostStopReason; at: number | null; noticedAt: number };
  /** True when the host lacks the "sessions.watch" capability (older host). */
  legacy: boolean;
};

/**
 * Session callback argument: a revision (the host's; -1 = deleted), or
 * `Number.NaN` meaning "the host restarted, reload in full". On a legacy host
 * the callback gets the known revision, meaning "check".
 */
export type RevisionCallback = (revision: number) => void;
export type SettledCallback = (
  commandId: string,
  outcome: CommandReceipt | Error,
) => void;

const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 10_000];
const TICK_MS = 5_000;
const SLEEP_GAP_MS = 15_000;
const LEGACY_RUNNING_MS = 750;
const LEGACY_BUSY_MS = 3_000;
/** A legacy tick re-describes only this often; other ticks only read. */
const LEGACY_DESCRIBE_MS = 15_000;
const LEGACY_IDLE_MS = 10_000;
const REJECTED = "Host rejected request:";
const OUTBOX_KEY = "monocode.remote-outbox.v1:";
const STORAGE_ERROR =
  "Cannot save your request locally. Free up app storage before sending.";

type Tracked = { cbs: Set<RevisionCallback> };
type OutboxEntry = {
  command: HostCommand;
  attempted: boolean;
  resolve?: (receipt: CommandReceipt) => void;
  reject?: (error: Error) => void;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class MachineLink {
  private current: LinkState = { online: false, legacy: false };
  private started = false;
  private gen = 0;
  private attempts = 0;
  private known: Record<string, number> = {};
  private listRevision: number | undefined;
  private tracked = new Map<string, Tracked>();
  private running = new Set<string>();
  private describedAt = 0;
  private stateCbs = new Set<(s: LinkState) => void>();
  private listCbs = new Set<() => void>();
  private settledCbs = new Set<SettledCallback>();
  private backoffTimer: unknown;
  private legacyTimer: unknown;
  private tickTimer: unknown;
  private expectedTick = 0;
  private outbox: OutboxEntry[] = [];
  private flushing = false;

  constructor(
    private readonly machineId: string,
    private readonly deps: LinkDeps,
  ) {}

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.loadOutbox();
    this.log("start");
    this.scheduleTick();
    this.begin("start");
  }

  stop(): void {
    if (!this.started) {
      return;
    }
    this.started = false;
    this.gen += 1;
    this.clearTimers();
    // Nobody holds the link now; the next start judges the machine afresh,
    // and keeps the boot it last saw so a restart meanwhile is still noticed.
    this.current = { online: false, legacy: false, boot: this.current.boot };
    this.log("stop");
  }

  state(): LinkState {
    return this.current;
  }

  onState(cb: (s: LinkState) => void): () => void {
    this.stateCbs.add(cb);
    return () => {
      this.stateCbs.delete(cb);
    };
  }

  track(
    sessionId: string,
    revision: number,
    cb: RevisionCallback,
  ): () => void {
    const entry = this.tracked.get(sessionId) ?? { cbs: new Set() };
    const isNew = !this.tracked.has(sessionId);
    entry.cbs.add(cb);
    this.tracked.set(sessionId, entry);
    this.known[sessionId] = revision;
    // A watch in flight does not know this session; without a fresh one its
    // changes would wait for that watch to time out (up to 25 s).
    if (isNew) this.rewatch(`track ${sessionId}`);
    return () => {
      entry.cbs.delete(cb);
      if (entry.cbs.size === 0 && this.tracked.get(sessionId) === entry) {
        this.tracked.delete(sessionId);
        delete this.known[sessionId];
      }
    };
  }

  /**
   * Marks a tracked session as running a turn. Watch hosts push changes
   * anyway; a legacy host is polled faster while any turn runs.
   */
  setRunning(sessionId: string, running: boolean): void {
    if (running === this.running.has(sessionId)) {
      return;
    }
    if (running) {
      this.running.add(sessionId);
      this.rewatch(`running ${sessionId}`);
    } else {
      this.running.delete(sessionId);
    }
  }

  setKnown(sessionId: string, revision: number): void {
    if (this.tracked.has(sessionId)) {
      this.known[sessionId] = revision;
    }
  }

  onListChange(cb: () => void): () => void {
    this.listCbs.add(cb);
    return () => {
      this.listCbs.delete(cb);
    };
  }

  /** Re-check now: window focus, visibility or a detected wake. */
  wake(reason: string): void {
    if (!this.started) {
      return;
    }
    this.begin(`wake: ${reason}`);
  }

  ackRestart(): void {
    if (this.current.restart) {
      this.patch({ restart: undefined }, "ackRestart");
    }
  }

  onSettled(cb: SettledCallback): () => void {
    this.settledCbs.add(cb);
    return () => {
      this.settledCbs.delete(cb);
    };
  }

  enqueue(command: HostCommand): Promise<CommandReceipt> {
    return new Promise<CommandReceipt>((resolve, reject) => {
      const entry: OutboxEntry = { command, attempted: false, resolve, reject };
      this.outbox.push(entry);
      try {
        this.saveOutbox();
      } catch (error) {
        this.outbox.pop();
        this.log("enqueue-failed", {
          commandId: command.commandId,
          reason: messageOf(error),
        });
        reject(new Error(STORAGE_ERROR));
        return;
      }
      this.log("enqueue", { commandId: command.commandId });
      void this.flush();
    });
  }

  pending(): HostCommand[] {
    return this.outbox.map((entry) => entry.command);
  }

  cancel(commandId: string): boolean {
    const index = this.outbox.findIndex(
      (entry) => entry.command.commandId === commandId,
    );
    const entry = this.outbox[index];
    if (!entry || entry.attempted) {
      return false;
    }
    this.outbox.splice(index, 1);
    try {
      this.saveOutbox();
    } catch (error) {
      this.log("cancel-save-failed", { commandId, reason: messageOf(error) });
    }
    entry.reject?.(new Error("Cancelled"));
    this.log("cancel", { commandId });
    return true;
  }

  // ---- connection loop ----

  /** Starts a fresh describe + watch at once; anything in flight is ignored. */
  private begin(reason: string): void {
    this.gen += 1;
    this.describedAt = 0;
    this.clearLoopTimers();
    this.log("begin", { reason, gen: this.gen });
    void this.run(this.gen);
  }

  /** Replaces the watch in flight with one that has the current `known`. */
  private rewatch(reason: string): void {
    if (!this.started || !this.current.online) {
      return;
    }
    if (this.current.legacy) {
      // A legacy host waiting out its idle pause polls at the busy pace now.
      if (this.legacyTimer !== undefined) {
        this.deps.clearTimeout(this.legacyTimer);
        this.legacyTimer = undefined;
        this.scheduleLegacy(this.gen);
      }
      return;
    }
    if (this.backoffTimer !== undefined) {
      return;
    }
    this.gen += 1;
    this.log("rewatch", { reason, gen: this.gen });
    void this.run(this.gen, false);
  }

  private async run(gen: number, describe = true): Promise<void> {
    try {
      if (describe && this.current.legacy && this.current.online &&
          this.deps.now() - this.describedAt < LEGACY_DESCRIBE_MS) {
        this.scheduleLegacy(gen);
        return;
      }
      if (describe) {
        const described = await this.deps.request<HostDescriptor>(
          "environment.describe",
          { supportedProviders: [...REMOTE_PROVIDERS] },
        );
        if (gen !== this.gen) {
          return;
        }
        this.describedAt = this.deps.now();
        this.onDescribed(described);
        if (this.current.legacy) {
          this.scheduleLegacy(gen);
          return;
        }
      }
      while (gen === this.gen) {
        const result = await this.deps.request<SessionWatchResult>(
          "sessions.watch",
          {
            known: { ...this.known },
            listRevision: this.listRevision,
            bootId: this.current.boot?.bootId,
            timeoutMs: SESSION_WATCH_MAX_MS,
          },
        );
        if (gen !== this.gen) {
          return;
        }
        if (this.onWatched(result)) {
          // Host restarted: describe again for the stop reason.
          this.begin("new bootId in watch");
          return;
        }
      }
    } catch (error) {
      if (gen === this.gen) {
        this.fail(messageOf(error));
      } else {
        this.log("stale-failure-ignored", { reason: messageOf(error), gen });
      }
    }
  }

  private onDescribed(described: HostDescriptor): void {
    const boot = described.boot;
    const before = this.current.boot;
    const patch: Partial<LinkState> = {
      legacy: !described.capabilities.includes("sessions.watch"),
    };
    let restarted = false;
    if (boot) {
      patch.boot = boot;
      if (before && before.bootId !== boot.bootId) {
        restarted = true;
        patch.restart = {
          reason: boot.lastStop?.reason ?? "crashed",
          at: boot.lastStop?.at ?? null,
          noticedAt: this.deps.now(),
        };
      }
    }
    if (!this.current.online) {
      patch.online = true;
      patch.error = undefined;
      this.attempts = 0;
    }
    this.patch(patch, restarted ? "restart detected" : "describe ok");
    if (restarted) {
      this.fireAll(Number.NaN);
      // A new host counts list revisions afresh; the numbers may collide.
      this.listRevision = undefined;
      for (const cb of [...this.listCbs]) {
        this.safe(() => cb(), "list callback");
      }
    }
    void this.flush();
  }

  /** Returns true when the result carries a bootId we have not described. */
  private onWatched(result: SessionWatchResult): boolean {
    const held = this.current.boot?.bootId;
    if (held !== undefined && result.bootId !== held) {
      return true;
    }
    const first = this.listRevision === undefined;
    const listChanged = !first && this.listRevision !== result.listRevision;
    this.listRevision = result.listRevision;
    for (const { id, revision } of result.changed) {
      const entry = this.tracked.get(id);
      if (!entry) {
        continue;
      }
      this.known[id] = revision;
      this.log("session-changed", { id, revision });
      this.fire(entry, revision);
    }
    if (listChanged) {
      this.log("list-changed", { listRevision: result.listRevision });
      for (const cb of [...this.listCbs]) {
        this.safe(() => cb(), "list callback");
      }
    }
    return false;
  }

  private scheduleLegacy(gen: number): void {
    const running = [...this.running].some((id) => this.tracked.has(id));
    const wait = running
      ? LEGACY_RUNNING_MS
      : this.tracked.size > 0 ? LEGACY_BUSY_MS : LEGACY_IDLE_MS;
    this.legacyTimer = this.deps.setTimeout(() => {
      this.legacyTimer = undefined;
      if (gen !== this.gen) {
        return;
      }
      this.fireAllKnown();
      // An older host has no list revision: treat every tick as a change.
      for (const cb of [...this.listCbs]) {
        this.safe(() => cb(), "list callback");
      }
      void this.run(gen);
    }, wait);
  }

  private fail(message: string): void {
    this.gen += 1;
    const delay = BACKOFF_MS[Math.min(this.attempts, BACKOFF_MS.length - 1)];
    this.attempts += 1;
    this.patch({ online: false, error: message }, `failure, retry in ${delay} ms`);
    this.clearLoopTimers();
    this.backoffTimer = this.deps.setTimeout(() => {
      this.backoffTimer = undefined;
      this.begin("backoff elapsed");
    }, delay);
  }

  // ---- ticker (detects sleep) ----

  private scheduleTick(): void {
    this.expectedTick = this.deps.now() + TICK_MS;
    this.tickTimer = this.deps.setTimeout(() => {
      this.tickTimer = undefined;
      if (!this.started) {
        return;
      }
      const gap = this.deps.now() - this.expectedTick;
      this.scheduleTick();
      if (gap > SLEEP_GAP_MS) {
        this.wake("clock jump");
      }
    }, TICK_MS);
  }

  // ---- outbox ----

  private key(): string {
    return `${OUTBOX_KEY}${this.machineId}`;
  }

  private saveOutbox(): void {
    const commands = this.outbox.map((entry) => entry.command);
    if (commands.length === 0) {
      this.deps.storage.removeItem(this.key());
    } else {
      this.deps.storage.setItem(this.key(), JSON.stringify(commands));
    }
  }

  private loadOutbox(): void {
    let stored: HostCommand[] = [];
    try {
      const raw = this.deps.storage.getItem(this.key());
      stored = raw ? (JSON.parse(raw) as HostCommand[]) : [];
    } catch (error) {
      this.log("outbox-load-failed", { reason: messageOf(error) });
    }
    const have = new Set(this.outbox.map((entry) => entry.command.commandId));
    const loaded = stored
      .filter((command) => !have.has(command.commandId))
      // A stored command may already have reached the host: not cancellable.
      .map((command) => ({ command, attempted: true }));
    this.outbox = [...loaded, ...this.outbox];
    if (loaded.length > 0) {
      this.log("outbox-loaded", { count: loaded.length });
    }
  }

  private async flush(): Promise<void> {
    if (this.flushing || !this.started || !this.current.online) {
      return;
    }
    this.flushing = true;
    try {
      while (this.started && this.current.online && this.outbox.length > 0) {
        const entry = this.outbox[0];
        const { commandId } = entry.command;
        entry.attempted = true;
        try {
          const receipt = await this.deps.request<CommandReceipt>(
            "commands.dispatch",
            entry.command as unknown as Record<string, unknown>,
          );
          this.drop(entry);
          this.log("dispatched", { commandId });
          entry.resolve?.(receipt);
          this.settle(commandId, receipt);
        } catch (error) {
          const message = messageOf(error);
          if (message.startsWith(REJECTED)) {
            this.drop(entry);
            this.log("rejected", { commandId, reason: message });
            entry.reject?.(new Error(message));
            this.settle(commandId, new Error(message));
            continue;
          }
          // Nobody holds the link any more: don't start retrying for them.
          if (this.started) this.fail(message);
          break;
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  private drop(entry: OutboxEntry): void {
    const index = this.outbox.indexOf(entry);
    if (index >= 0) {
      this.outbox.splice(index, 1);
    }
    try {
      this.saveOutbox();
    } catch (error) {
      this.log("outbox-save-failed", { reason: messageOf(error) });
    }
  }

  private settle(commandId: string, outcome: CommandReceipt | Error): void {
    for (const cb of [...this.settledCbs]) {
      this.safe(() => cb(commandId, outcome), "settled callback");
    }
  }

  // ---- helpers ----

  private fire(entry: Tracked, revision: number): void {
    for (const cb of [...entry.cbs]) {
      this.safe(() => cb(revision), "session callback");
    }
  }

  private fireAll(revision: number): void {
    for (const entry of [...this.tracked.values()]) {
      this.fire(entry, revision);
    }
  }

  private fireAllKnown(): void {
    for (const [id, entry] of [...this.tracked]) {
      this.fire(entry, this.known[id]);
    }
  }

  private safe(fn: () => void, what: string): void {
    try {
      fn();
    } catch (error) {
      this.log("callback-threw", { what, reason: messageOf(error) });
    }
  }

  private patch(patch: Partial<LinkState>, reason: string): void {
    this.current = { ...this.current, ...patch };
    this.log("state", { reason, ...this.current });
    for (const cb of [...this.stateCbs]) {
      this.safe(() => cb(this.current), "state callback");
    }
  }

  private clearLoopTimers(): void {
    if (this.backoffTimer !== undefined) {
      this.deps.clearTimeout(this.backoffTimer);
      this.backoffTimer = undefined;
    }
    if (this.legacyTimer !== undefined) {
      this.deps.clearTimeout(this.legacyTimer);
      this.legacyTimer = undefined;
    }
  }

  private clearTimers(): void {
    this.clearLoopTimers();
    if (this.tickTimer !== undefined) {
      this.deps.clearTimeout(this.tickTimer);
      this.tickTimer = undefined;
    }
  }

  private log(step: string, detail?: Record<string, unknown>): void {
    this.deps.log?.(step, { machineId: this.machineId, ...detail });
  }
}

const links = new Map<string, MachineLink>();

/** One link per machine id, wired to the real app. */
export function machineLink(machineId: string): MachineLink {
  let link = links.get(machineId);
  if (!link) {
    link = new MachineLink(machineId, {
      request: (method, params) => remoteRequest(machineId, method, params),
      now: () => Date.now(),
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: (handle) =>
        globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
      storage: localStorage,
      log: (step, detail) => console.debug("[machine-link]", step, detail),
    });
    links.set(machineId, link);
  }
  return link;
}

const holders = new Map<string, number>();
const stopping = new Map<string, ReturnType<typeof setTimeout>>();
/** A tab re-binding releases and holds again at once; don't restart for it. */
const RELEASE_GRACE_MS = 2_000;

/**
 * Starts the machine's link and keeps it running while anyone holds it.
 * Call the returned function to let go; the last one out stops the link.
 */
export function holdMachineLink(machineId: string): {
  link: MachineLink;
  release: () => void;
} {
  const link = machineLink(machineId);
  holders.set(machineId, (holders.get(machineId) ?? 0) + 1);
  const pendingStop = stopping.get(machineId);
  if (pendingStop !== undefined) {
    clearTimeout(pendingStop);
    stopping.delete(machineId);
  }
  link.start();
  let released = false;
  return {
    link,
    release: () => {
      if (released) return;
      released = true;
      const left = (holders.get(machineId) ?? 1) - 1;
      if (left > 0) {
        holders.set(machineId, left);
        return;
      }
      holders.delete(machineId);
      stopping.set(machineId, setTimeout(() => {
        stopping.delete(machineId);
        if (!holders.has(machineId)) link.stop();
      }, RELEASE_GRACE_MS));
    },
  };
}

/** Stops and forgets every link; tests use it to start each case clean. */
export function dropMachineLinks(): void {
  for (const timer of stopping.values()) clearTimeout(timer);
  stopping.clear();
  holders.clear();
  for (const link of links.values()) link.stop();
  links.clear();
}
