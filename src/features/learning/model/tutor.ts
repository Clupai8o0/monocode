import { pathKey } from "../../../shared/lib/paths";
import { resolveNotePath } from "./packs";
import type {
  LearnChatRequest,
  LoadedPack,
  PackStep,
  PackUnit,
} from "./types";

/** Fired on `window` with a LearnChatRequest; App.tsx opens the chat. */
export const LEARN_CHAT_EVENT = "monocode:learn-chat";

/**
 * The "Teach me" prompt. Uses pack.tutor with its placeholders filled when
 * set, else a built-in recall-first prompt: ask me questions before
 * explaining, one step at a time, hints before answers, read the note at
 * {note} first. Never contains course text itself, only names and paths.
 */
export function teachPrompt(
  pack: LoadedPack,
  unit: PackUnit,
  step: PackStep,
): string {
  const names: Record<string, string> = {
    pack: pack.pack.title,
    unit: unit.title,
    step: step.title,
    note: step.note ? resolveNotePath(pack, step.note) : "",
    exercise: step.exercise?.title ?? "",
  };
  if (pack.pack.tutor?.trim()) {
    return pack.pack.tutor.replace(/\{(pack|unit|step|note|exercise)\}/g, (_, key) => names[key]);
  }
  return [
    `Teach me ${names.step} from ${names.unit} in ${names.pack}.`,
    names.note && `Read the note at ${names.note} first.`,
    "Ask me what I remember before explaining. Go one step at a time.",
    "Give me hints before revealing answers.",
    names.exercise && `Then guide me through ${names.exercise}.`,
  ].filter(Boolean).join(" ");
}

export function requestLearnChat(request: LearnChatRequest): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(LEARN_CHAT_EVENT, { detail: request }));
  }
}

/**
 * Where a tutor chat runs: the deepest open project that holds the course
 * folder, so the chat joins a project already on the rail; else the course
 * folder itself.
 */
export function chatProjectFor(dir: string, projects: readonly string[]): string
{
  const target = pathKey(dir);
  let best: string | undefined;
  for (const project of projects) {
    const key = pathKey(project);
    if (target !== key && !target.startsWith(`${key}/`)) {
      continue;
    }
    if (!best || key.length > pathKey(best).length) {
      best = project;
    }
  }
  return best ?? dir;
}
