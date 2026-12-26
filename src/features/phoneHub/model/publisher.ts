import { projectKey } from "../../../shared/lib/paths";
import { LOCAL_ENGINE_MACHINE_ID } from "../../connections/model/localEngine";
import type { HostCommand, HostSession, HostSessionSummary, PublishReceipt } from "../../connections/model/protocol";
import type { Session } from "../../sessions/model/session";
import { BUSY_PHASES, type RuntimeCommand, type RuntimePhase, type RuntimeReceipt } from "../../sessions/runtime/runtimeTypes";
import { ICON_BUDGET, MAX_LOOKS, MAX_PUBLISH_BODY, MAX_SEEN, pendingApproval } from "./limits";
import { createLooks } from "./looks";
import {
  buildEntry, lookPaths, needsContent, phoneCommand, projectsFor, shareable,
  type HubChat, type HubEntry, type PublishedEntry,
} from "./phoneHub";

export type HubStatus = { lastSent?: number; count?: number; error?: string };
export type PublishedChat = PublishedEntry & { paths: Pick<Session, "cwd" | "worktreeCwd"> };
type Receipt = { accepted: boolean; error?: string };
type Runtime = {
  dispatch(command: RuntimeCommand): RuntimeReceipt;
  snapshot(): { phase: RuntimePhase; turn?: { seq: number } };
};
type Options = {
  machineId: string;
  nodeId: string;
  request: (machineId: string, method: string, params: unknown) => Promise<unknown>;
  /** `clients` in these: a phone of this computer may see its client projects. */
  read: (clients: boolean) => Promise<{
    name: string; chats: HubChat[]; rail?: string[]; seen?: (omitted: string[]) => string[];
  }>;
  onPublished?: (chats: ReadonlyMap<string, PublishedChat>) => void;
  load: (id: string, clients: boolean) => Promise<Session | null>;
  runtime: (id: string, published: HostSessionSummary, clients: boolean) => Runtime | undefined | Promise<Runtime | undefined>;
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

const RECEIPTS_KEY = "monocode.phoneHub.receipts.v1";
const MAX_RECEIPTS = 500;
const RECEIPT_MS = 10 * 60_000;
type StoredReceipt = { key: string; expires: number; receipt: Receipt };

function recentReceipts(): StoredReceipt[] {
  const stored: StoredReceipt[] = JSON.parse(localStorage.getItem(RECEIPTS_KEY) ?? "[]");
  const now = Date.now();
  return stored.filter(item => item.expires > now);
}

function recordReceipt(key: string, receipt: Receipt) {
  const recent = recentReceipts().filter(item => item.key !== key);
  recent.push({ key, expires: Date.now() + RECEIPT_MS, receipt });
  localStorage.setItem(RECEIPTS_KEY, JSON.stringify(recent.slice(-MAX_RECEIPTS)));
}

/** Replace the success reservation made before dispatch. If storage is too
 * full for the rejection, drop the reservation so a redelivery never reads as
 * a success: the runtime rejected it, so running it again is safe. */
function keepRejection(key: string, receipt: Receipt) {
  try {
    recordReceipt(key, receipt);
  } catch (error) {
    console.warn("[phoneHub] Could not store a rejected command; dropping its reservation", error);
    const rest = recentReceipts().filter(item => item.key !== key);
    localStorage.setItem(RECEIPTS_KEY, JSON.stringify(rest));
  }
}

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

/** Last publishes still on their way, by hub. A new publisher waits for its
 * hub's, so an old empty list can't land on top of its chats. */
const retiring = new Map<string, Promise<void>>();

export function startPublisher(options: Options) {
  const { machineId, nodeId, request } = options;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let sent = new Map<string, PublishedChat>();
  let commandTargets: ReadonlyMap<string, PublishedChat> | undefined;
  let need = new Set<string>();
  let needIcons = new Set<string>();
  const buildLooks = createLooks(changed);
  let waiting = new Map<string, number>();
  const retryContentAt = new Map<string, number>();
  let lastSuccess: HubStatus = {};
  let computer = "Mac";
  let sending: Promise<unknown> | undefined;
  const here = machineId === LOCAL_ENGINE_MACHINE_ID || undefined;
  /** What the engine here last said. Another computer never gets client projects, whatever it says. */
  let clients = false;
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

  async function dispatch(command: HostCommand, key: string): Promise<Receipt | undefined> {
    const mapped = phoneCommand(command);
    if (!mapped || !("sessionId" in command)) {
      return { accepted: false, error: "Open it on the Mac" };
    }
    const summary = commandTargets?.get(command.sessionId)?.summary;
    const runtime = summary && await options.runtime(command.sessionId, summary, clients);
    if (signal.aborted) return;
    if (!runtime || !commandTargets?.has(command.sessionId)) {
      return { accepted: false, error: "Open it on the Mac to answer this chat" };
    }
    // Request ids may start at 1 again after a provider restart.
    if (command.type === "cancel" || command.type === "approve" || command.type === "answer") {
      const { phase, turn } = runtime.snapshot();
      if (!turn || !BUSY_PHASES.has(phase) || command.runId !== `turn-${turn.seq}`) {
        return { accepted: false, error: command.type === "cancel" ? "That turn has ended" : "That request has ended" };
      }
    }
    // The window may die after the runtime acts but before node.ack. Reserve
    // the id synchronously first. A failed write must prevent dispatch.
    recordReceipt(key, { accepted: true });
    try {
      const result = runtime.dispatch(mapped);
      return result.accepted ? { accepted: true } : { accepted: false, error: result.reason };
    } catch (error) {
      console.warn("[phoneHub] Runtime failed to handle phone command", error);
      return { accepted: false, error: "Could not run this command on the Mac" };
    }
  }

  async function receiptFor(command: HostCommand): Promise<Receipt | undefined> {
    const key = JSON.stringify([machineId, nodeId, command.commandId]);
    try {
      // A redelivered approval can arrive after its turn or runtime is gone.
      const cached = recentReceipts().find(item => item.key === key);
      if (cached) return cached.receipt;
      const receipt = await dispatch(command, key);
      if (receipt && !receipt.accepted) keepRejection(key, receipt);
      return receipt;
    } catch (error) {
      if (signal.aborted) return;
      console.warn("[phoneHub] Could not dispatch phone command", error);
      return { accepted: false, error: "Could not run this command on the Mac" };
    }
  }

  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  // A completed long poll starts the next one, even in a hidden webview.
  // Keep unacknowledged receipts across transport failures, never redo a send.
  async function poll() {
    polling = true;
    let delay = 0;
    let pending: HostCommand[] = [];
    let pendingReceipt: Receipt | undefined;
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
          // A transport outage can outlast the local receipt retention window.
          pendingReceipt ??= await receiptFor(command);
          if (signal.aborted || !pendingReceipt) return;
          try {
            const ack = await request(machineId, method, {
              nodeId, commandId: command.commandId, receipt: pendingReceipt,
            }) as { ok: boolean };
            if (!ack.ok) throw new Error("The hub refused the command receipt");
          } catch (error) {
            if (!/Unknown node command|expired node command/i.test(String(error))) throw error;
            console.warn("[phoneHub] Dropping expired command receipt", command.commandId, error);
          }
          pending.shift();
          pendingReceipt = undefined;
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
      const leaving = retiring.get(machineId);
      if (leaving) await leaving;
      if (signal.aborted) return;
      const { name, chats, rail = [], seen } = await options.read(clients);
      computer = name;
      const entries = new Map<string, HubEntry>();
      const next = new Map<string, PublishedChat>();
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
            const session = await options.load(id, clients);
            if (!session || session.id !== id || !shareable(session, clients)) continue;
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
        // A history row can lack the transcript's worktree. Keep its paths
        // with the accepted content key, including on summary-only heartbeats.
        const { cwd, worktreeCwd } = (!include && previous ? previous.paths : source.session) ?? chat.row;
        next.set(id, { summary: entry.summary, contentKey: entry.contentKey, paths: { cwd, worktreeCwd } });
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
      const projects = projectsFor(sessions);
      const paths = lookPaths(rail, projects);
      const { looks, icons } = buildLooks(paths.slice(0, MAX_LOOKS));
      const listed = new Set(rail.map(projectKey));
      for (const look of looks) {
        if (!listed.has(projectKey(look.cwd))) look.offRail = true;
      }
      const params = {
        nodeId, name, here, projects, sessions, looks,
        seen: here && seen?.(paths.slice(MAX_LOOKS).filter(path => listed.has(projectKey(path)))).slice(0, MAX_SEEN),
      };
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
      // Icons only get space left after chats. A later heartbeat can carry the rest.
      const batch: Record<string, string> = {};
      let room = Math.min(ICON_BUDGET, remaining) - ',"icons":{}'.length;
      for (const key of needIcons) {
        const data = icons.get(key);
        if (!data) continue;
        const size = key.length + data.length + 6;
        if (size > room) continue;
        batch[key] = data;
        room -= size;
      }
      // A restarted Mac can receive commands for chats already on the hub
      // before its first receipt. After that only accepted publishes change targets.
      commandTargets ??= next;
      if (!polling) void poll();
      lastAttempt = Date.now();
      sending = request(machineId, "node.publish", Object.keys(batch).length ? { ...params, icons: batch } : params);
      const result = await sending as PublishReceipt;
      if (signal.aborted) return;
      if (!Array.isArray(result.need)) throw new Error("Invalid publish receipt");
      sent = next;
      needIcons = new Set(Array.isArray(result.needIcons) ? result.needIcons.filter(key => icons.has(key)) : []);
      if ([...needIcons].some(key => !batch[key])) dirty = true;
      const allowed = !!here && result.clients === true;
      if (allowed !== clients) {
        clients = allowed;
        dirty = true;
      }
      commandTargets = sent;
      options.onPublished?.(sent);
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

  function stop() {
    lifetime.abort();
    clearTimeout(timer);
    clearTimeout(retryTimer);
  }

  /** Stops, and takes this window's chats off the hub. */
  function retire() {
    stop();
    const last: Promise<void> = Promise.allSettled([sending, retiring.get(machineId)])
      .then(() => request(machineId, "node.publish", {
        nodeId, name: computer, here, projects: [], sessions: [],
      }))
      .then(() => undefined, error => {
        console.warn("[phoneHub] Could not take the chats off the old hub", error);
      })
      .finally(() => {
        if (retiring.get(machineId) === last) retiring.delete(machineId);
      });
    retiring.set(machineId, last);
  }

  function changed() {
    dirty = true;
    schedule();
  }

  schedule();
  return { changed, stop, retire };
}
