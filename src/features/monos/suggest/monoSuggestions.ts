import { projectKey } from "../../../shared/lib/paths";
import { loadMonosEnabled } from "../../settings/model/settings";
import { findMono, monoLook } from "../model/mono";
import { AUDITOR_MONO } from "../starters/auditorMono";
import { GRAFT_MONO } from "../starters/graftMono";
import { KICKOFF_MONO } from "../starters/kickoffMono";
import { starterMonoId } from "../starters/starterMono";
import { SWEEP_MONO } from "../starters/sweepMono";

const starters = {
  conflict: GRAFT_MONO,
  audit: AUDITOR_MONO,
  "empty-folder": KICKOFF_MONO,
  "disk-low": SWEEP_MONO,
  "stray-worktrees": GRAFT_MONO,
};

export type MonoSuggestionKind = keyof typeof starters;

export type ProjectSigns = {
  conflictedFiles: number;
  operation: "merge" | "rebase" | "cherry-pick" | null;
  emptyFolder: boolean;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  strayWorktrees?: number;
};

export type MonoSuggestion = {
  kind: MonoSuggestionKind;
  monoId: string;
  name: string;
  mascot: string;
  color: string;
  text: string;
  action: string;
  prompt: string;
};

const SNOOZES = "monocode.monoSuggestions.v1";
const GB = 1024 ** 3;

function keyFor(kind: MonoSuggestionKind, project: string) {
  return `${kind}|${kind === "disk-low" ? "*" : projectKey(project)}`;
}

export function readMonoSnoozes(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(SNOOZES) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(
      Object.entries(raw).filter((pair): pair is [string, number] =>
        Number.isFinite(pair[1]),
      ),
    );
  } catch {
    return {};
  }
}

export function snoozeMonoSuggestion(kind: MonoSuggestionKind, project: string, ms: number) {
  const now = Date.now();
  const next = Object.fromEntries(
    Object.entries(readMonoSnoozes()).filter(([, until]) => until > now),
  );
  next[keyFor(kind, project)] = now + ms;
  try {
    localStorage.setItem(SNOOZES, JSON.stringify(next));
  } catch {
    // A full store must not prevent opening the Mono.
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SNOOZES));
}

export function subscribeMonoSnoozes(refresh: () => void) {
  const changed = (event: StorageEvent) => {
    if (event.key === SNOOZES || event.key === null) refresh();
  };
  window.addEventListener(SNOOZES, refresh);
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener(SNOOZES, refresh);
    window.removeEventListener("storage", changed);
  };
}

const review = String.raw`\b(?:review|check)\b`;
const scope = String.raw`\b(?:code\s*base|(?:whole|entire)\s+project|whole\s+repo|(?:all\s+)?the\s+code)\b`;
const gap = String.raw`(?:[\s,:-]+\w+){0,4}[\s,:-]+`;
const wholeReview = new RegExp(`${review}${gap}${scope}|${scope}${gap}${review}`, "i");

function asksForAudit(draft: string) {
  return draft.length < 400 && (/\baudit\b/i.test(draft) || wholeReview.test(draft));
}

export function pickMonoSuggestion({
  project,
  checkout = project,
  signs,
  draft,
  hasMessages,
  snoozed,
  now,
  place,
}: {
  project: string;
  checkout?: string;
  signs: ProjectSigns | null;
  draft: string;
  hasMessages: boolean;
  snoozed: Record<string, number>;
  now: number;
  place: "chat" | "home";
}): MonoSuggestion | null {
  if (!loadMonosEnabled()) return null;

  function offer(kind: MonoSuggestionKind, text: string, prompt: string) {
    if (snoozed[keyFor(kind, project)] > now) return null;
    const monoId = starterMonoId(starters[kind]);
    if (!monoId) return null;
    const mono = findMono(monoId);
    if (!mono) return null;
    const { name, mascot, color } = monoLook(mono);
    return {
      kind,
      monoId,
      name,
      mascot,
      color,
      prompt,
      text: kind === "audit" ? `${name} ${text}` : text,
      action: `Ask ${name}`,
    };
  }

  const count = signs?.conflictedFiles ?? 0;
  if (count > 0) {
    const issue =
      signs?.operation === "rebase" ? "Rebase stopped on a conflict" : "Merge conflict";
    const suggestion = offer(
      "conflict",
      `${issue} in ${count} ${count === 1 ? "file" : "files"}.`,
      `Fix this conflict in ${checkout}.`,
    );
    if (suggestion) return suggestion;
  }
  if (place === "chat" && asksForAudit(draft)) {
    const suggestion = offer(
      "audit",
      "can do this across the whole project.",
      `${draft}\n\nProject: ${checkout}`,
    );
    if (suggestion) return suggestion;
  }
  if (!signs) return null;
  if (signs.emptyFolder && (!hasMessages || place === "home")) {
    const suggestion = offer(
      "empty-folder",
      "This folder is empty.",
      `Help me start a new project here in ${checkout}.`,
    );
    if (suggestion) return suggestion;
  }
  const { diskFreeBytes: free, diskTotalBytes: total, strayWorktrees } = signs;
  if (
    free !== null &&
    (free < 15 * GB || (total !== null && free < total * 0.05 && free < 40 * GB))
  ) {
    const suggestion = offer(
      "disk-low",
      `${Math.round(free / GB)} GB free on this Mac.`,
      "Show me how to free up space on this Mac. Survey only.",
    );
    if (suggestion) return suggestion;
  }
  if (place === "home" && strayWorktrees !== undefined && strayWorktrees >= 5) {
    return offer(
      "stray-worktrees",
      `${strayWorktrees} old worktrees look safe to clean up.`,
      `Check which old worktrees for ${project} are safe to clean up. Ask before removing any.`,
    );
  }
  return null;
}
