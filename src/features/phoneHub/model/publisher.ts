import type { HostCommand, HostSession, HostSessionSummary } from "../../connections/model/protocol";
import type { Session } from "../../sessions/model/session";
import type { RuntimeCommand, RuntimeReceipt } from "../../sessions/runtime/runtimeTypes";
import {
  buildEntry, needsContent, phoneCommand, projectsFor, shareable,
  type HubChat, type HubEntry,
} from "./phoneHub";

export type HubStatus = { lastSent?: number; count?: number; error?: string };
type Receipt = { accepted: boolean; error?: string };
type Runtime = {
  dispatch(command: RuntimeCommand): RuntimeReceipt;
  snapshot(): { turn?: { seq: number } };
};
type Options = {
  machineId: string;
  nodeId: string;
  request: (machineId: string, method: string, params: unknown) => Promise<unknown>;
  read: () => Promise<{ name: string; chats: HubChat[] }>;
  load: (id: string) => Promise<Session | null>;
  runtime: (id: string, published: HostSessionSummary) => Runtime | undefined | Promise<Runtime | undefined>;
  saving: () => boolean;
  status: (status: HubStatus) => void;
};

const HEARTBEAT = 15_000;
const MAX_BACKOFF = 30_000;
// host/server.ts allows 16 MiB. Leave room for the full list and RPC envelope.
const CONTENT_BUDGET = 14 * 1024 * 1024;
const backoff = (previous: number) => Math.min(MAX_BACKOFF, previous * 2 || 1000);
const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

/** Only shorten a tail if it can't fit in a request all by itself. The
 * blocks array is the publisher's slice, never the workspace's array. */
function fitSnapshot(content: HostSession) {
  let size = bytes(content);
  const { blocks } = content.session;
  while (size > CONTENT_BUDGET && blocks.length > 1) {
    size -= bytes(blocks.shift()) + 1;
  }
  return size;
}

export function startPublisher(options: Options) {
  const { machineId, nodeId, request } = options;
  let stopped = false;
  let sent = new Map<string, string>();
  let published = new Map<string, HostSessionSummary>();
  let need = new Set<string>();
  let lastSuccess: HubStatus = {};
  const errors = new Map<"publish" | "commands", string>();

  function report(channel: "publish" | "commands", failure?: string) {
    errors.delete(channel);
    if (failure) {
      console.warn("[phoneHub]", failure);
      errors.set(channel, failure);
    }
    const messages = [...errors.values()];
    options.status({ ...lastSuccess, error: messages[messages.length - 1] });
  }

  const receipts = new Map<string, Receipt>();
  async function dispatch(command: HostCommand): Promise<Receipt> {
    const mapped = phoneCommand(command);
    if (!mapped || !("sessionId" in command)) {
      return { accepted: false, error: "Open it on the Mac" };
    }
    const summary = published.get(command.sessionId);
    const runtime = summary && await options.runtime(command.sessionId, summary);
    if (!runtime || stopped || !published.has(command.sessionId)) {
      return { accepted: false, error: "Open it on the Mac to answer this chat" };
    }
    // Stop must not interrupt a later turn. The runtime checks request ids
    // itself for approvals and questions, even when the phone has an old run id.
    if (command.type === "cancel" && command.runId !== `turn-${runtime.snapshot().turn?.seq}`) {
      return { accepted: false, error: "That turn has ended" };
    }
    const result = runtime.dispatch(mapped);
    return result.accepted ? { accepted: true } : { accepted: false, error: result.reason };
  }

  async function receiptFor(command: HostCommand): Promise<Receipt> {
    const cached = receipts.get(command.commandId);
    if (cached) return cached;
    let receipt: Receipt;
    try {
      receipt = await dispatch(command);
    } catch (error) {
      console.warn("[phoneHub] Could not dispatch phone command", error);
      receipt = { accepted: false, error: "Could not run this command on the Mac" };
    }
    receipts.set(command.commandId, receipt);
    if (receipts.size > 500) receipts.delete(receipts.keys().next().value!);
    return receipt;
  }

  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  // A completed long poll starts the next one, even in a hidden webview.
  // Keep unacknowledged receipts across transport failures, never redo a send.
  async function poll() {
    polling = true;
    let delay = 0;
    let pending: HostCommand[] = [];
    while (!stopped) {
      let method = "node.commands";
      try {
        if (!pending.length) {
          const result = await request(machineId, method, {
            nodeId, timeoutMs: 25_000,
          }) as { commands: HostCommand[] };
          if (stopped) return;
          if (!Array.isArray(result.commands)) throw new Error("Invalid command list");
          pending = [...result.commands];
        }
        method = "node.ack";
        while (pending.length && !stopped) {
          const command = pending[0];
          const receipt = await receiptFor(command);
          if (stopped) return;
          const ack = await request(machineId, method, {
            nodeId, commandId: command.commandId, receipt,
          }) as { ok: boolean };
          if (!ack.ok) throw new Error("The hub refused the command receipt");
          pending.shift();
          delay = 0;
        }
        if (stopped) return;
        delay = 0;
        if (errors.has("commands")) report("commands");
        // A hidden webview may suspend the throttle or heartbeat timeout.
        schedule();
      } catch (error) {
        if (stopped) return;
        report("commands", `${method} failed: ${String(error)}`);
        delay = backoff(delay);
        await new Promise<void>(resolve => { retryTimer = setTimeout(resolve, delay); });
      }
    }
  }

  let dirty = true;
  let publishing = false;
  let lastAttempt = -Infinity;
  let retryAt = 0;
  let delay = 0;
  let scheduledFor: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function schedule() {
    if (stopped || publishing) return;
    const interval = dirty ? (options.saving() ? 5000 : 1000) : HEARTBEAT;
    const due = Math.max(lastAttempt + interval, retryAt);
    if (scheduledFor === due && (timer === undefined || due > Date.now())) return;
    clearTimeout(timer);
    timer = undefined;
    scheduledFor = due;
    if (due <= Date.now()) {
      // The runtime announces requests immediately before App applies the
      // matching transcript event. Capture both in this turn of the event loop.
      queueMicrotask(() => {
        if (scheduledFor === due) void publish();
      });
    } else {
      timer = setTimeout(publish, due - Date.now());
    }
  }

  async function publish() {
    scheduledFor = undefined;
    if (stopped) return;
    publishing = true;
    dirty = false;
    try {
      const { name, chats } = await options.read();
      const sessions: HubEntry[] = [];
      let remaining = CONTENT_BUDGET;
      let skipped = 0;
      const deferred = new Set<string>();
      for (const chat of chats) {
        if (stopped) return;
        const { id } = chat.row;
        const include = needsContent(chat, sent, need);
        let source = chat;
        if (include && !chat.session && remaining > 0) {
          try {
            const session = await options.load(id);
            if (!session || session.id !== id || !shareable(session)) continue;
            source = { ...chat, session };
          } catch (error) {
            console.warn("[phoneHub] Could not read saved chat", id, error);
            skipped++;
            continue;
          }
        }
        const entry = buildEntry(source, include);
        if (include) {
          const size = entry.content ? fitSnapshot(entry.content) : Infinity;
          if (entry.content && size > CONTENT_BUDGET) {
            console.warn("[phoneHub] Latest block exceeds the hub request limit", id);
            skipped++;
            continue;
          }
          if (size <= remaining) {
            remaining -= size;
          } else {
            delete entry.content;
            deferred.add(id);
            remaining = 0;
          }
        }
        sessions.push(entry);
      }
      if (stopped) return;
      lastAttempt = Date.now();
      const result = await request(machineId, "node.publish", {
        nodeId, name, projects: projectsFor(sessions), sessions,
      }) as { need: string[] };
      if (stopped) return;
      if (!Array.isArray(result.need)) throw new Error("Invalid publish receipt");
      sent = new Map(sessions.map(entry => [entry.summary.id, entry.contentKey]));
      published = new Map(sessions.map(entry => [entry.summary.id, entry.summary]));
      need = new Set([...result.need, ...deferred].filter(id => sent.has(id)));
      if (need.size) dirty = true;
      retryAt = delay = 0;
      lastSuccess = { lastSent: Date.now(), count: sessions.length };
      report("publish", skipped ? `Could not share ${skipped} ${skipped === 1 ? "chat" : "chats"}. Check the Mac log.` : undefined);
      if (!polling) void poll();
    } catch (error) {
      if (stopped) return;
      report("publish", `Could not send chats: ${String(error)}`);
      delay = backoff(delay);
      retryAt = Date.now() + delay;
      dirty = true;
    } finally {
      publishing = false;
      schedule();
    }
  }

  schedule();
  return {
    changed() {
      dirty = true;
      schedule();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(retryTimer);
    },
  };
}
