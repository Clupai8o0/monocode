// Slot 3 contract: per-turn snapshots, turn diffs and code rewind.
// Backed by `src-tauri/src/checkpoint/history.rs` and `checkpoint/rewind.rs`.
import { invoke } from "@tauri-apps/api/core";
import {
  flushSessionCheckpoint,
  notifyReviewChanged,
  type CheckpointFileDiff,
  type CheckpointStatus,
} from "./checkpoint";
import type { Block } from "./session";

export type TurnSummary = {
  turnId: string;
  /** Unix ms. Missing on turns recorded before slot 3. */
  startedAt: number | null;
  finishedAt: number | null;
  /** Repository root the turn ran in. */
  cwd: string;
  /** HEAD commit when the turn started. */
  head: string | null;
  files: number;
  additions: number;
  deletions: number;
  error: string | null;
  /** The turn is still running (no after snapshot yet). */
  active: boolean;
  /** A before snapshot exists, so the code can be rewound to it. */
  rewindable: boolean;
};

export type RewindResult = {
  /** Pass to `undoRewind` to put everything back as it was before this rewind. */
  undoId: string;
  /** Relative paths written or removed. */
  files: string[];
  headMoved: boolean;
};

/** Every recorded turn of a chat, oldest first. */
export function listSessionTurns(sessionId: string): Promise<TurnSummary[]> {
  return invoke<TurnSummary[]>("session_checkpoint_turns", { sessionId });
}

/** Every file one turn changed (before → after), shell edits included. */
export function turnDiff(
  sessionId: string,
  turnId: string,
): Promise<CheckpointStatus> {
  return invoke<CheckpointStatus>("session_checkpoint_turn_diff", {
    sessionId,
    turnId,
  });
}

export function turnFileDiff(
  sessionId: string,
  turnId: string,
  relative: string,
): Promise<CheckpointFileDiff> {
  return invoke<CheckpointFileDiff>("session_checkpoint_turn_file_diff", {
    sessionId,
    turnId,
    relative,
  });
}

/**
 * Put the files back to how they were just before `turnId` ran.
 * `moveHead` also resets the branch to that turn's HEAD; pass it only for the
 * chat's own `mc/` worktree (Rust ignores it elsewhere).
 */
export async function rewindSessionCode(
  sessionId: string,
  cwd: string,
  turnId: string,
  moveHead: boolean,
): Promise<RewindResult> {
  await flushSessionCheckpoint(sessionId);
  const result = await invoke<RewindResult>("session_checkpoint_rewind", {
    sessionId,
    cwd,
    turnId,
    moveHead,
  });
  notifyReviewChanged(sessionId);
  return result;
}

export async function undoRewind(
  sessionId: string,
  cwd: string,
  undoId: string,
): Promise<RewindResult> {
  await flushSessionCheckpoint(sessionId);
  const result = await invoke<RewindResult>("session_checkpoint_rewind_undo", {
    sessionId,
    cwd,
    undoId,
  });
  notifyReviewChanged(sessionId);
  return result;
}

/** The note the next send carries after a rewind. */
export function rewindNote(messageNumber: number): string {
  return (
    `[Note from MonoCode: the user rewound the project files to how they were ` +
    `just before their message ${messageNumber}. Changes made after that point ` +
    `are gone from disk. Re-read any file before editing it.]`
  );
}

/**
 * Tag the user message that started this turn: the latest visible user message
 * without a turn id. Messages that joined a running turn (`sentAt`) are skipped.
 */
export function withCheckpointTurnId<
  S extends { blocks: readonly Block[] },
>(session: S, turnId: string): S {
  for (let index = session.blocks.length - 1; index >= 0; index -= 1) {
    const block = session.blocks[index];
    if (block.role !== "user" || block.internal || block.sentAt) continue;
    if (block.checkpointTurnId) return session;
    const blocks = session.blocks.slice();
    blocks[index] = { ...block, checkpointTurnId: turnId };
    return { ...session, blocks };
  }
  return session;
}

/** 1-based number of a user message among the chat's visible user messages. */
export function userMessageNumber(
  blocks: readonly Block[],
  blockId: string,
): number | undefined {
  let number = 0;
  for (const block of blocks) {
    if (block.role !== "user" || block.internal) continue;
    number += 1;
    if (block.id === blockId) return number;
  }
  return undefined;
}
