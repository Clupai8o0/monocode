import type { HostCommand, HostSession, HostSessionSummary } from "../../connections/model/protocol";
import type { Session } from "../../sessions/model/session";
import { BUSY_PHASES, type RuntimeCommand, type RuntimePhase, type RuntimeReceipt } from "../../sessions/runtime/runtimeTypes";
import { MAX_PUBLISH_BODY, pendingApproval } from "./limits";
import {
  buildEntry, needsContent, phoneCommand, projectsFor, shareable,
  type HubChat, type HubEntry, type PublishedEntry,
} from "./phoneHub";

export type HubStatus = { lastSent?: number; count?: number; error?: string };
type Receipt = { accepted: boolean; error?: string };
type Runtime = {
  dispatch(command: RuntimeCommand): RuntimeReceipt;
  snapshot(): { phase: RuntimePhase; turn?: { seq: number } };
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
const backoff = (previous: number) => Math.min(MAX_BACKOFF, previous * 2 || 1000);
const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
// The native transport adds version, method and the host environment UUID.
// Reserve extra space for any differences in native JSON number formatting.
const RPC_OVERHEAD = 1024;
const CONTENT_FIELD = ',"content":'.length;

// A switch toggle replaces the publisher, but keeps the same RPC transport.
const receiptCaches = new WeakMap<Options["request"], Map<string, Receipt>>();

/** Only shorten a tail if it can't fit in a request all by itself. The
 * blocks array is the publisher's slice, never the workspace's array. */
function fitSnapshot(content: HostSession, budget: number, size = CONTENT_FIELD + bytes(content)) {
  const { blocks } = content.session;
  const hasAsk = content.session.pendingQuestion || blocks.some(pendingApproval);
  for (let i = 0; size > budget && i < blocks.length;) {
    if (!hasAsk && blocks.length === 1) break;
    if (pendingApproval(blocks[i])) {
      i++;
    } else {
      size -= bytes(blocks.splice(i, 1)[0]) + (blocks.length ? 1 : 0);
    }
  }
  return size;
}

export function startPublisher(options: Options) {
  const { machineId, nodeId, request } = options;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let sent = new Map<string, PublishedEntry>();
  // Commands can arrive before the publish receipt. Only a successful receipt
  // advances the summaries and content keys used by the next heartbeat.
  let commandTargets = sent;
  let need = new Set<string>();
  let waiting = new Map<string, number>();
  const retryContentAt = new Map<string, number>();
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

  const receipts = receiptCaches.get(request) ?? new Map<string, Receipt>();
  receiptCaches.set(request, receipts);
  async function dispatch(command: HostCommand): Promise<Receipt | undefined> {
    const mapped = phoneCommand(command);
    if (!mapped || !("sessionId" in command)) {
      return { accepted: false, error: "Open it on the Mac" };
    }
    const summary = commandTargets.get(command.sessionId)?.summary;
    const runtime = summary && await options.runtime(command.sessionId, summary);
    if (signal.aborted) return;
    if (!runtime || !commandTargets.has(command.sessionId)) {
      return { accepted: false, error: "Open it on the Mac to answer this chat" };
    }
    // Request ids may start at 1 again after a provider restart.
    if (command.type === "cancel" || command.type === "approve" || command.type === "answer") {
      const { phase, turn } = runtime.snapshot();
      if (!turn || !BUSY_PHASES.has(phase) || command.runId !== `turn-${turn.seq}`) {
        return { accepted: false, error: command.type === "cancel" ? "That turn has ended" : "That request has ended" };
      }
    }
    const result = runtime.dispatch(mapped);
    return result.accepted ? { accepted: true } : { accepted: false, error: result.reason };
  }

  async function receiptFor(command: HostCommand): Promise<Receipt | undefined> {
    const key = JSON.stringify([machineId, nodeId, command.commandId]);
    const cached = receipts.get(key);
    if (cached) return cached;
    let receipt: Receipt | undefined;
    try {
      receipt = await dispatch(command);
    } catch (error) {
      if (signal.aborted) return;
      console.warn("[phoneHub] Could not dispatch phone command", error);
      receipt = { accepted: false, error: "Could not run this command on the Mac" };
    }
    if (!receipt) return;
    receipts.set(key, receipt);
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
    while (!signal.aborted) {
      let method = "node.commands";
      try {
        if (!pending.length) {
          const result = await request(machineId, method, {
            nodeId, timeoutMs: 25_000,
          }) as { commands: HostCommand[] };
          if (signal.aborted) return;
          if (!Array.isArray(result.commands)) throw new Error("Invalid command list");
          pending = [...result.commands];
        }
        method = "node.ack";
        while (pending.length && !signal.aborted) {
          const command = pending[0];
          const receipt = await receiptFor(command);
          if (signal.aborted || !receipt) return;
          try {
            const ack = await request(machineId, method, {
              nodeId, commandId: command.commandId, receipt,
            }) as { ok: boolean };
            if (!ack.ok) throw new Error("The hub refused the command receipt");
          } catch (error) {
            if (!/Unknown node command|expired node command/i.test(String(error))) throw error;
            console.warn("[phoneHub] Dropping expired command receipt", command.commandId, error);
          }
          pending.shift();
          delay = 0;
        }
        if (signal.aborted) return;
        delay = 0;
        if (errors.has("commands")) report("commands");
        // A hidden webview may suspend the throttle or heartbeat timeout.
        schedule();
      } catch (error) {
        if (signal.aborted) return;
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
    if (signal.aborted || publishing) return;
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
    if (signal.aborted) return;
    publishing = true;
    dirty = false;
    try {
      const { name, chats } = await options.read();
      const entries = new Map<string, HubEntry>();
      const candidates: { entry: HubEntry; content: HostSession; size: number }[] = [];
      const ready = new Set([...need].filter(id => (retryContentAt.get(id) ?? 0) <= Date.now()));
      const oversized = new Set<string>();
      function tooLarge(id: string) {
        console.warn("[phoneHub] Latest block exceeds the hub request limit", id);
        oversized.add(id);
        skipped++;
      }
      let proposed = 0;
      let skipped = 0;
      const deferred = new Set<string>();
      // Give last time's overflow first choice, even if the newest chat is
      // streaming. Keep the wire list in its original order.
      const rank = (chat: HubChat) => waiting.get(chat.row.id) ?? waiting.size;
      const ordered = [...chats].sort((a, b) => rank(a) - rank(b));
      for (const chat of ordered) {
        if (signal.aborted) return;
        const { id } = chat.row;
        const previous = sent.get(id);
        const include = needsContent(chat, previous, ready);
        let source = chat;
        if (include && !chat.session) {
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
        // Even a deferred summary must pass the saved session's path checks.
        if (include && proposed >= MAX_PUBLISH_BODY) deferred.add(id);
        const entry = buildEntry(source, include && !deferred.has(id), previous);
        entries.set(id, entry);
        if (entry.content) {
          const size = fitSnapshot(entry.content, MAX_PUBLISH_BODY);
          if (size > MAX_PUBLISH_BODY) {
            tooLarge(id);
          } else {
            candidates.push({ entry, content: entry.content, size });
            proposed += size;
          }
          delete entry.content;
        }
      }
      if (signal.aborted) return;
      const sessions = chats.flatMap(chat => entries.get(chat.row.id) ?? []);
      const params = { nodeId, name, projects: projectsFor(sessions), sessions };
      const budget = MAX_PUBLISH_BODY - RPC_OVERHEAD - bytes(params);
      if (budget < 0) throw new Error("Chat summaries exceed the hub request limit");
      let remaining = budget;
      for (const candidate of candidates) {
        const { entry, content } = candidate;
        const size = fitSnapshot(content, budget, candidate.size);
        if (size > budget) {
          tooLarge(entry.summary.id);
        } else if (size > remaining) {
          deferred.add(entry.summary.id);
        } else {
          entry.content = content;
          remaining -= size;
        }
      }
      commandTargets = new Map(sessions.map(({ summary, contentKey }) => [summary.id, { summary, contentKey }]));
      if (!polling) void poll();
      lastAttempt = Date.now();
      const result = await request(machineId, "node.publish", params) as { need: string[] };
      if (signal.aborted) return;
      if (!Array.isArray(result.need)) throw new Error("Invalid publish receipt");
      sent = commandTargets;
      waiting = new Map(ordered.filter(chat => deferred.has(chat.row.id)).map((chat, i) => [chat.row.id, i]));
      const requested = result.need.filter(id => sent.has(id));
      // A full hub may immediately evict a requested snapshot. Let other
      // chats through before trying it again. A changed key bypasses this.
      for (const id of retryContentAt.keys()) {
        if (deferred.has(id) || !requested.includes(id)) retryContentAt.delete(id);
      }
      for (const id of requested) {
        if (oversized.has(id) || (need.has(id) && entries.get(id)?.content)) {
          retryContentAt.set(id, Date.now() + HEARTBEAT);
        } else if (!need.has(id)) {
          dirty = true;
        }
      }
      if (deferred.size) dirty = true;
      need = new Set([...requested, ...deferred]);
      retryAt = delay = 0;
      lastSuccess = { lastSent: Date.now(), count: sessions.length };
      report("publish", skipped ? `Could not share ${skipped} ${skipped === 1 ? "chat" : "chats"}. Check the Mac log.` : undefined);
    } catch (error) {
      if (signal.aborted) return;
      if (!polling) void poll();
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
      lifetime.abort();
      clearTimeout(timer);
      clearTimeout(retryTimer);
    },
  };
}
