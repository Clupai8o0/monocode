/**
 * Slot 5: the one "needs you" model. Every surface (session row, project
 * count, tab mark, window title, Dock badge, banners, the needs-you list)
 * reads `needsItems`, so each case lights up once and clears once.
 *
 * Pure: no React, no Tauri, no storage. Callers pass the clock and state in.
 */
import type {
  HoldReason,
  RuntimeFailure,
  RuntimePhase,
  TurnEnding,
} from "../../sessions/runtime/runtimeTypes";
import type { Session } from "../../sessions/model/session";

/** Most urgent first; the row shows the first kind a session has. */
export const NEEDS_KINDS = [
  "approval",
  "question",
  "failed",
  "limit",
  "held",
] as const;
export type NeedsKind = (typeof NEEDS_KINDS)[number];

export function moreUrgent(a: NeedsKind, b: NeedsKind): boolean {
  return NEEDS_KINDS.indexOf(a) < NEEDS_KINDS.indexOf(b);
}

/** Kinds that alert again once after `NEEDS_AGAIN_MS` unanswered. */
export const REALERT_KINDS: ReadonlySet<NeedsKind> = new Set([
  "approval",
  "question",
]);

/** Kinds that send an OS banner when they light up (held never does). */
export const BANNER_KINDS: ReadonlySet<NeedsKind> = new Set([
  "approval",
  "question",
  "failed",
  "limit",
]);

export const NEEDS_AGAIN_MS = 300_000;

/** The parts of a Session the model reads. */
export type NeedsSession = Pick<
  Session,
  | "id"
  | "cwd"
  | "blocks"
  | "pendingQuestion"
  | "usageLimit"
  | "handedOffTo"
  | "inboxAsk"
  | "ephemeral"
  | "worktreeRemoved"
  | "orchestrationLeadId"
  | "queueStatus"
  | "queuedMessages"
>;

/** The parts of a runtime snapshot the model reads (Claude and Codex only). */
export type RuntimeView = {
  phase: RuntimePhase;
  failure?: Pick<RuntimeFailure, "kind" | "resetsAt">;
  lastEnding?: TurnEnding;
  queuePaused: boolean;
  holdReason?: HoldReason;
  heldCount: number;
};

export type NeedsInput = {
  sessions: readonly NeedsSession[];
  /** By session id. Sessions without a runtime are judged on Session alone. */
  runtimes: ReadonlyMap<string, RuntimeView>;
  /** `failureKey`s the user has already opened. */
  seenFailures: ReadonlySet<string>;
  now: number;
};

export type NeedsItem = {
  /**
   * Stable for as long as the same case stands; a new request, failure or
   * limit gets a new key. Formats:
   * - approval: `<sessionId>|approval|<requestId>`
   * - question: `<sessionId>|question|<requestId>`
   * - failed:   `failureKey(...)`
   * - limit:    `<sessionId>|limit` (one key for the whole limit: the session's
   *             usageLimit, the failed ending and the reset time arrive at
   *             different moments and must not re-light it)
   * - held:     `<sessionId>|held|<holdReason or "paused">`
   */
  key: string;
  sessionId: string;
  /** The session's `cwd` (project identity; never the worktree). */
  projectPath: string;
  kind: NeedsKind;
  /** Approval and question: the provider's request id. */
  requestId?: number;
};

/**
 * Every case that needs the user now, most urgent kind first, then by the
 * order of `sessions`. Rules:
 * - Skip sessions with `inboxAsk`, `ephemeral` or `worktreeRemoved`.
 * - approval: each block whose `approval` is not `decided` (one item each).
 * - question: `pendingQuestion` (one item).
 * - limit: `usageLimit` set, or runtime phase `failed` with failure kind
 *   `limit`; but not when `usageLimit.resumeAtReset` is true, not once
 *   `now` >= the known reset time (`usageLimit.resetsAt` or
 *   `failure.resetsAt`), and not once the work was handed off (`handedOffTo`).
 * - failed: runtime phase `failed` with failure kind `start` or `crash`, and
 *   `failureKey` not in `seenFailures`.
 * - held: runtime `queuePaused` with `heldCount > 0`; or, with no runtime,
 *   `queueStatus === "paused"` and at least one queued message.
 */
export function needsItems(input: NeedsInput): NeedsItem[] {
  const { sessions, runtimes, seenFailures, now } = input;
  const out: NeedsItem[] = [];
  for (const s of sessions) {
    if (s.inboxAsk || s.ephemeral || s.worktreeRemoved) {
      continue;
    }
    const id = s.id;
    const rt = runtimes.get(id);
    const add = (kind: NeedsKind, key: string, requestId?: number) => {
      const item: NeedsItem = { key, sessionId: id, projectPath: s.cwd, kind };
      if (requestId !== undefined) {
        item.requestId = requestId;
      }
      out.push(item);
    };
    for (const b of s.blocks) {
      if (b.approval && !b.approval.decided) {
        const r = b.approval.requestId;
        add("approval", `${id}|approval|${r}`, r);
      }
    }
    if (s.pendingQuestion) {
      const r = s.pendingQuestion.requestId;
      add("question", `${id}|question|${r}`, r);
    }
    const failed = rt?.phase === "failed" ? rt.failure : undefined;
    const ul = s.usageLimit;
    const runtimeLimit = rt && failed?.kind === "limit" && !seenFailures.has(failureKey(id, rt));
    if ((ul || runtimeLimit) && !s.handedOffTo) {
      const expired =
        (ul?.resetsAt !== undefined && now >= ul.resetsAt) ||
        (failed?.resetsAt !== undefined && now >= failed.resetsAt);
      if (!ul?.resumeAtReset && !expired) {
        // One key per limit: usageLimit, the failed ending and the reset time
        // arrive separately, and none of them may clear and re-light it.
        add("limit", `${id}|limit`);
      }
    }
    if (rt && failed && (failed.kind === "start" || failed.kind === "crash")) {
      const key = failureKey(id, rt);
      if (!seenFailures.has(key)) {
        add("failed", key);
      }
    }
    // A queue the app holds while the session moves needs nobody.
    const held = rt
      ? rt.queuePaused && rt.heldCount > 0 && rt.holdReason !== "moving"
      : s.queueStatus === "paused" && (s.queuedMessages?.length ?? 0) > 0;
    if (held) {
      add("held", `${id}|held|${rt?.holdReason ?? "paused"}`);
    }
  }
  const rank = (k: NeedsKind) => NEEDS_KINDS.indexOf(k);
  return out
    .map((item, i) => ({ item, i }))
    .sort((a, b) => rank(a.item.kind) - rank(b.item.kind) || a.i - b.i)
    .map((x) => x.item);
}

/**
 * The key of a failed turn: `<sessionId>|failed|<lastEnding.at>` when the
 * last ending is a failure, else `<sessionId>|failed|0`.
 */
export function failureKey(
  sessionId: string,
  runtime: Pick<RuntimeView, "lastEnding">,
): string {
  const e = runtime.lastEnding;
  return `${sessionId}|failed|${e?.status === "failed" ? e.at : 0}`;
}

/** Most urgent kind per session id. */
export function needsBySession(
  items: readonly NeedsItem[],
): Map<string, NeedsKind> {
  const m = new Map<string, NeedsKind>();
  for (const it of items) {
    const cur = m.get(it.sessionId);
    if (!cur || NEEDS_KINDS.indexOf(it.kind) < NEEDS_KINDS.indexOf(cur)) {
      m.set(it.sessionId, it.kind);
    }
  }
  return m;
}

/** Distinct sessions that need the user (a session counts once). */
export function needsCount(items: readonly NeedsItem[]): number {
  return new Set(items.map((i) => i.sessionId)).size;
}

/**
 * Distinct sessions that need the user, per project path as given in
 * `items[].projectPath`, compared with `samePath`. The key of the result is
 * the first path seen for that project.
 */
export function needsCountByProject(
  items: readonly NeedsItem[],
  samePath: (a: string, b: string) => boolean,
): Map<string, number> {
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  for (const it of items) {
    if (seen.has(it.sessionId)) {
      continue;
    }
    seen.add(it.sessionId);
    const path = [...counts.keys()].find((p) => samePath(p, it.projectPath));
    const k = path ?? it.projectPath;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

/** "2 need you · <title>"; "1 needs you · <title>"; the plain title at 0. */
export function titleWithNeeds(title: string, count: number): string {
  if (count <= 0) {
    return title;
  }
  return `${count} ${count === 1 ? "needs" : "need"} you · ${title}`;
}

/**
 * Diff of one update against the last: which keys lit up and which cleared.
 * Also counts, per key, how often it lit and cleared over the ledger's life
 * (the smoke run reads `stats` to prove "once").
 */
export class NeedsLedger {
  private live = new Map<string, NeedsItem>();
  private counts = new Map<
    string,
    { kind: NeedsKind; lit: number; cleared: number }
  >();

  update(items: readonly NeedsItem[]): {
    lit: NeedsItem[];
    cleared: NeedsItem[];
  } {
    const next = new Map<string, NeedsItem>();
    for (const it of items) {
      next.set(it.key, it);
    }
    const lit: NeedsItem[] = [];
    const cleared: NeedsItem[] = [];
    for (const [k, it] of next) {
      if (!this.live.has(k)) {
        lit.push(it);
        const c = this.counts.get(k) ?? { kind: it.kind, lit: 0, cleared: 0 };
        c.lit += 1;
        this.counts.set(k, c);
      }
    }
    for (const [k, it] of this.live) {
      if (!next.has(k)) {
        cleared.push(it);
        const c = this.counts.get(k);
        if (c) {
          c.cleared += 1;
        }
      }
    }
    this.live = next;
    return { lit, cleared };
  }

  /** Keys currently lit. */
  current(): ReadonlyMap<string, NeedsItem> {
    return this.live;
  }

  /** Per key: times lit and times cleared. */
  stats(): ReadonlyMap<
    string,
    { kind: NeedsKind; lit: number; cleared: number }
  > {
    return this.counts;
  }
}

/**
 * Re-alert timing. Tracks when each live key was first seen and returns the
 * keys waiting `delay` or longer that have not alerted again yet, marking
 * them alerted. Keys no longer live are forgotten (so a new request with a
 * new key starts fresh). Only keys whose kind is in `REALERT_KINDS` are
 * considered; `skip` holds keys to hold back this tick (the chat is on
 * screen) without marking them.
 */
export function dueAgain(
  live: readonly NeedsItem[],
  firstSeen: Map<string, number>,
  alerted: Set<string>,
  now: number,
  delay: number = NEEDS_AGAIN_MS,
  skip: ReadonlySet<string> = new Set(),
): NeedsItem[] {
  const keys = new Set(live.map((i) => i.key));
  for (const k of [...firstSeen.keys()]) {
    if (!keys.has(k)) {
      firstSeen.delete(k);
    }
  }
  for (const k of [...alerted]) {
    if (!keys.has(k)) {
      alerted.delete(k);
    }
  }
  const due: NeedsItem[] = [];
  for (const it of live) {
    if (!REALERT_KINDS.has(it.kind)) {
      continue;
    }
    if (!firstSeen.has(it.key)) {
      firstSeen.set(it.key, now);
    }
    if (alerted.has(it.key) || skip.has(it.key)) {
      continue;
    }
    if (now - (firstSeen.get(it.key) as number) >= delay) {
      alerted.add(it.key);
      due.push(it);
    }
  }
  return due;
}

/**
 * Which cases get a banner now. One banner per case, and one at a time per
 * session: a second case waits until the session's bannered case clears,
 * then gets its own. `decided` is kept by the caller across updates (true =
 * bannered, false = skipped because `worthBanner` said no); this updates it.
 * `worthBanner` may answer `undefined` (not known yet, e.g. the turn is still
 * ending): the case stays undecided and is asked again next time.
 * Items come most urgent first, so a waiting case is picked in that order.
 */
export function bannersDue(
  items: readonly NeedsItem[],
  cleared: readonly NeedsItem[],
  decided: Map<string, boolean>,
  worthBanner: (item: NeedsItem) => boolean | undefined,
): NeedsItem[] {
  for (const item of cleared) {
    decided.delete(item.key);
  }
  const covered = new Set<string>();
  for (const item of items) {
    if (decided.get(item.key)) {
      covered.add(item.sessionId);
    }
  }
  const due: NeedsItem[] = [];
  for (const item of items) {
    if (!BANNER_KINDS.has(item.kind) || decided.has(item.key)) {
      continue;
    }
    if (covered.has(item.sessionId)) {
      continue;
    }
    const worth = worthBanner(item);
    if (worth === undefined) {
      continue;
    }
    decided.set(item.key, worth);
    if (worth) {
      covered.add(item.sessionId);
      due.push(item);
    }
  }
  return due;
}
