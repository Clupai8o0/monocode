import type { ModelRun, Session } from "./session";

export type ModelRunOp =
  | {
      action: "start";
      id: string;
      route: string;
      task?: ModelRun["task"];
      ttlSec?: number;
    }
  | { action: "end"; id: string }
  | { action: "prune" };

const MAX_RUNS = 20;

export function liveModelRuns(
  runs: readonly ModelRun[] | undefined,
  now: number,
): ModelRun[] {
  return runs?.filter((run) => run.expiresAt > now) ?? [];
}

/** Display state only. Turn controls still use session.busy. */
export function sessionWorking(
  session: Pick<Session, "busy" | "jobs" | "modelRuns">,
  now: number,
): boolean {
  return (
    !!session.busy ||
    !!session.jobs?.length ||
    (!!session.modelRuns && liveModelRuns(session.modelRuns, now).length > 0)
  );
}

export function applyModelRunOp(
  runs: readonly ModelRun[] | undefined,
  op: ModelRunOp,
  now: number,
): ModelRun[] {
  const live = liveModelRuns(runs, now);
  if (op.action === "prune") return live;
  if (op.action === "end") return live.filter((run) => run.id !== op.id);

  // Keep insertion order on a refresh so the oldest run stays first.
  const index = live.findIndex((run) => run.id === op.id);
  const run: ModelRun = {
    id: op.id,
    route: op.route,
    task: op.task ?? "ask",
    startedAt: live[index]?.startedAt ?? now,
    expiresAt: now + (op.ttlSec ?? 1800) * 1000,
  };
  if (index >= 0) {
    live[index] = run;
  } else {
    live.push(run);
    if (live.length > MAX_RUNS) live.shift();
  }
  return live;
}

const HARNESS_NAMES = new Map([
  ["codex", "Codex"],
  ["grok", "Grok"],
  ["agy", "Antigravity"],
  ["cursor", "Cursor"],
  ["dsh", "DeepSeek"],
  ["opencode", "OpenCode"],
  ["kimi", "Kimi"],
  ["vertex", "Gemini"],
  ["claude", "Claude"],
]);

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export function modelRunLabel(route: string): string {
  const fallback = "Another model";
  if (typeof route !== "string") return fallback;
  const [harness, model, extra] = route.trim().split(":");
  if (
    !/^[\w.-]+$/.test(harness) ||
    !/[a-z0-9]/i.test(harness) ||
    extra !== undefined
  )
    return fallback;
  if (!model || model === "auto")
    return HARNESS_NAMES.get(harness) ?? capitalize(harness);

  const name = model
    .slice(model.lastIndexOf("/") + 1)
    .replace(/-(low|medium|high|xhigh|max|off)$/i, "");
  if (!/[a-z0-9]/i.test(name)) return fallback;
  const tokens = name.split("-").filter(Boolean);
  const words: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    let token = tokens[i];
    if (/^\d+$/.test(token) && /^\d+$/.test(tokens[i + 1])) {
      token += "." + tokens[++i];
    }
    if (words[words.length - 1] === "GPT" && /^\d/.test(token)) {
      words[words.length - 1] += "-" + token;
    } else if (token === "gpt" || token === "glm") {
      words.push(token.toUpperCase());
    } else {
      words.push(token === "deepseek" ? "DeepSeek" : capitalize(token));
    }
  }
  return words.join(" ") || fallback;
}
