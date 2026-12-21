/**
 * Slot 8b: Models and roles.
 *
 * One ordered list of harness + model rows per role. The Orchestrator,
 * reviewers and `sessions.start` pick from it; a row that is out of quota,
 * not installed, or not allowed in this project is skipped with a reason.
 *
 * Pure: imports no React, Tauri or DOM, so the window and the engine share it.
 */
import { HARNESS_TITLE, HARNESSES, type HarnessId } from "../../sessions/model/session";
import { firstText, rankForRole, type ModelRouting } from "./routingPolicy";

export const MODEL_ROLES = [
  "lead",
  "frontend",
  "backend",
  "tests",
  "reviewer",
  "secondReviewer",
] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

/** Roles a worker task (Orchestrator task, `sessions.start`) can name. */
export const WORKER_ROLES = ["frontend", "backend", "tests"] as const;
export type WorkerRole = (typeof WORKER_ROLES)[number];

export const MODEL_ROLE_LABEL: Record<ModelRole, string> = {
  lead: "Lead",
  frontend: "Frontend builder",
  backend: "Backend builder",
  tests: "Tests",
  reviewer: "Reviewer",
  secondReviewer: "Second reviewer",
};

/** Client projects may only run these harnesses. */
export const CLIENT_HARNESSES: readonly HarnessId[] = ["claude", "codex"];

export const DEFAULT_WEIGHT = 50;

export type ModelRoleEntry = {
  harness: HarnessId;
  model: string;
  /** 0-100. Higher goes first; ties keep list order. */
  weight: number;
};

/** A role missing from the table means "no list set" (use the fallback). */
export type ModelRoleTable = Partial<Record<ModelRole, ModelRoleEntry[]>>;

/** What can run right now, from caches only (never the network). */
export type ModelAvailability = {
  /** Installed harnesses and their known models. */
  installed: readonly { harness: HarnessId; models: readonly { id: string }[] }[];
  /** The project is a client project (only CLIENT_HARNESSES allowed). */
  client: boolean;
  /**
   * When every account of the harness is out of quota: the time (unix ms) it
   * comes back, or null when unknown. undefined when it has headroom or no data.
   */
  quotaUntil?: (harness: HarnessId, model?: string) => number | null | undefined;
  routing?: ModelRouting;
};

export type BlockedReason = "client" | "not-installed" | "quota" | "reserve";

export type SkippedModel = {
  harness: HarnessId;
  model: string;
  reason: BlockedReason;
  /** For "quota": when it comes back, if known. */
  until?: number;
  used?: number;
  keep?: number;
};

export type RolePick = {
  pick?: ModelRoleEntry;
  why?: string;
  /** Rows passed over before the pick, in order, with why. */
  skipped: SkippedModel[];
};

/**
 * Lenient: keeps only known roles and rows with a known harness, a non-empty
 * model string (trimmed, max 256 chars) and a finite weight (clamped to 0-100
 * and rounded; a missing weight is DEFAULT_WEIGHT). Drops duplicate
 * harness+model rows within one role (first wins). Never throws; anything not
 * an object gives {}. An empty array for a role is kept (it means "nothing").
 */
export function parseModelRoleTable(raw: unknown): ModelRoleTable {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const input = raw as Record<string, unknown>;
  const table: ModelRoleTable = {};
  for (const role of MODEL_ROLES) {
    const rows = input[role];
    if (!Array.isArray(rows)) continue;
    const seen = new Set<string>();
    const kept: ModelRoleEntry[] = [];
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      const item = row as Record<string, unknown>;
      if (typeof item.harness !== "string" || !HARNESSES.includes(item.harness as HarnessId)) continue;
      if (typeof item.model !== "string") continue;
      const model = item.model.trim();
      if (!model || model.length > 256) continue;
      let weight = DEFAULT_WEIGHT;
      if (item.weight !== undefined) {
        if (typeof item.weight !== "number" || !Number.isFinite(item.weight)) continue;
        weight = Math.min(100, Math.max(0, Math.round(item.weight)));
      }
      const key = `${item.harness}\u0000${model}`;
      if (seen.has(key)) continue;
      seen.add(key);
      kept.push({ harness: item.harness as HarnessId, model, weight });
    }
    table[role] = kept;
  }
  return table;
}

/** Highest weight first; equal weights keep their list order. Returns a new array. */
export function rankEntries(entries: readonly ModelRoleEntry[]): ModelRoleEntry[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => b.entry.weight - a.entry.weight || a.index - b.index)
    .map(({ entry }) => entry);
}

/**
 * Starting lists when nothing is set: for every role, the first model of each
 * installed harness, Claude first, then Codex, then the rest in the order
 * given, weights 60 / 55 / 50 / 50 ... Empty when nothing is installed.
 */
export function defaultModelRoleTable(
  installed: ModelAvailability["installed"],
): Record<ModelRole, ModelRoleEntry[]> {
  const order = (harness: HarnessId) =>
    harness === "claude" ? 0 : harness === "codex" ? 1 : 2;
  const firsts = installed
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.models.length > 0)
    .sort((a, b) => order(a.item.harness) - order(b.item.harness) || a.index - b.index)
    .map(({ item }, position) => ({
      harness: item.harness,
      model: item.models[0].id,
      weight: position === 0 ? 60 : position === 1 ? 55 : 50,
    }));
  return Object.fromEntries(
    MODEL_ROLES.map((role) => [role, firsts.map((entry) => ({ ...entry }))]),
  ) as Record<ModelRole, ModelRoleEntry[]>;
}

/**
 * The list a role uses in one project: the project's own list for that role
 * when set (even empty), else the global list when set, else the default.
 */
export function effectiveRoleList(
  role: ModelRole,
  global: ModelRoleTable | undefined,
  project: ModelRoleTable | undefined,
  defaults: Partial<Record<ModelRole, ModelRoleEntry[]>>,
): ModelRoleEntry[] {
  return project?.[role] ?? global?.[role] ?? defaults[role] ?? [];
}

/**
 * Why a row cannot run here, or null when it can. Checked in this order:
 * client project (harness not in CLIENT_HARNESSES), not installed (harness
 * missing, or its model not in the installed list), out of quota.
 */
export function blockedReason(
  entry: Pick<ModelRoleEntry, "harness" | "model">,
  availability: ModelAvailability,
): SkippedModel | null {
  const { harness, model } = entry;
  if (availability.client && !CLIENT_HARNESSES.includes(harness))
    return { harness, model, reason: "client" };
  const choice = availability.installed.find((item) => item.harness === harness);
  if (!choice || !choice.models.some((item) => item.id === model))
    return { harness, model, reason: "not-installed" };
  const until = availability.quotaUntil?.(harness, model);
  if (until !== undefined)
    return { harness, model, reason: "quota", ...(until !== null ? { until } : {}) };
  const state = availability.routing?.stateOf(harness, model);
  if (state?.reserve) {
    const keep = availability.routing?.settings.reserve[harness]?.keep;
    return { harness, model, reason: "reserve", used: 100 - (state.left ?? 0), keep };
  }
  return null;
}

/**
 * The first row (by rank) that can run. `excludeFamily` skips rows of that
 * model family silently (not listed in `skipped`): a reviewer never reviews
 * its own vendor's work.
 */
export function pickForRole(
  entries: readonly ModelRoleEntry[],
  availability: ModelAvailability,
  options: { excludeFamily?: string } = {},
): RolePick {
  const skipped: SkippedModel[] = [];
  const { routing } = availability;
  const candidates = options.excludeFamily === undefined ? entries : entries.filter(
    (entry) => modelFamily(entry.harness, entry.model) !== options.excludeFamily,
  );
  const plain = rankEntries(candidates);
  // Reserves are out of the running, but still explain why they were skipped.
  if (routing) {
    for (const entry of plain) {
      if (!routing.stateOf(entry.harness, entry.model).reserve) continue;
      const reason = blockedReason(entry, availability);
      if (reason) skipped.push(reason);
    }
  }
  for (const entry of routing ? rankForRole(candidates, routing.stateOf) : plain) {
    const blocked = blockedReason(entry, availability);
    if (blocked) {
      skipped.push(blocked);
      continue;
    }
    if (routing && entry.weight > 0) {
      const original = plain.find((row) => row === entry || !blockedReason(row, availability));
      const state = routing.stateOf(entry.harness, entry.model);
      if (original !== entry && original) {
        const previous = routing.stateOf(original.harness, original.model);
        if (state.burn || state.pace !== previous.pace) {
          return { pick: entry, skipped, why: firstText(entry.harness, state, routing.now ?? Date.now()) };
        }
      }
    }
    return { pick: entry, skipped };
  }
  return { skipped };
}

/** Model vendors count once even when another harness can launch them. */
export function modelFamily(harness: HarnessId, model: string): string {
  const parts = model.replace(/^[a-z0-9_-]+:/i, "").split("/");
  const native = (parts[parts.length - 1] ?? "").toLowerCase();
  if (native.startsWith("claude")) return "claude";
  if (native.startsWith("gpt-") || /^o\d/.test(native)) return "codex";
  if (native.startsWith("grok")) return "grok";
  if (native.startsWith("gemini")) return "gemini";
  return harness;
}

/** "14:05" in local time, for "out of quota until". */
function clock(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Short reason text: "client project", "not installed", "out of quota until 14:00". */
export function blockedText(skip: Pick<SkippedModel, "reason" | "until" | "used" | "keep">): string {
  if (skip.reason === "client") return "client project";
  if (skip.reason === "not-installed") return "not installed";
  if (skip.reason === "reserve")
    return `kept in reserve (${Math.round(skip.used ?? 0)}% used, keeps ${skip.keep}%)`;
  return skip.until !== undefined ? `out of quota until ${clock(skip.until)}` : "out of quota";
}

/** One line for a card: "Antigravity skipped: out of quota until 14:00". */
export function skippedText(skip: SkippedModel): string {
  return `${HARNESS_TITLE[skip.harness]} skipped: ${blockedText(skip)}`;
}

export function rolePickNote({ skipped, why }: RolePick): string | undefined {
  return [...skipped.map(skippedText), why].filter(Boolean).join("; ") || undefined;
}
