// CONTRACT STUB, piece A fills the bodies. Keep every export and signature.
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
  _pack: LoadedPack,
  _unit: PackUnit,
  _step: PackStep,
): string {
  return "";
}

export function requestLearnChat(_request: LearnChatRequest): void {}
