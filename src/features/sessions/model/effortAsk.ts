import { isMonoSession } from "../../monos/model/mono";
import { findModel, modelEffortSetting, resolveModel } from "./models";
import type { AgentModel } from "./models";
import type { Session } from "./session";
import { cappedAutoOption } from "./effortCap";
import {
  effortNeededFrom,
  isEffortLineBlock,
  lastEffortLine,
  parseEffortLine,
  stoppedAtRange,
} from "./effortLine";

export {
  effortNeededOfBlocks,
  parseEffortLine,
  parseEffortNeeded,
  stoppedAtEffortLine,
  workedPastEffortLine,
} from "./effortLine";
export { cappedAutoOption } from "./effortCap";

/**
 * Sessions can start a reply with
 * "Effort: <now> now, <needed> needed (<reason>)". When a turn ends asking for
 * a different effort than the session is set to, this computes the session's
 * new effort, up or down, and whether the stopped turn should be sent on.
 */

/** Providers list their options in either order, so rank by name. */
const EFFORT_RANK = [
  "off",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export type EffortChange = {
  settingId: string;
  value: string;
  direction: "raised" | "lowered";
};

export type EffortAfterTurn = {
  change: EffortChange | null;
  resume: string | null;
};

const NO_QUEUED_BLOCKS: ReadonlySet<string> = new Set();

function queuedBlockIds(
  messages: Session["queuedMessages"] | undefined,
): ReadonlySet<string> {
  if (!messages?.length) {
    return NO_QUEUED_BLOCKS;
  }
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.blockId) {
      ids.add(message.blockId);
    }
  }
  return ids;
}

/** Index of the user block that started the current turn, or -1. */
function turnStartIndex(
  session: Pick<Session, "blocks" | "queuedMessages">,
): number {
  const queued = queuedBlockIds(session.queuedMessages);
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    const block = session.blocks[i];
    if (
      block.role === "user" &&
      !block.draft &&
      // Mid-turn follow-ups and queued messages do not start a turn.
      (block.sentAt == null || block.startedAt != null) &&
      !queued.has(block.id)
    ) {
      return i;
    }
  }
  return -1;
}

/**
 * Index of the message the turn's latest effort line answers: the turn's start
 * or a follow-up sent during it, or -1. The effort gate runs on every message,
 * and the CLI runs a follow-up that missed the turn as a turn of its own, so a
 * bare line after a follow-up is a stop for a raise even with work before it.
 */
function replyStartIndex(
  session: Pick<Session, "blocks" | "queuedMessages">,
): number {
  const start = turnStartIndex(session);
  if (start < 0) {
    return -1;
  }
  let line = -1;
  for (let i = session.blocks.length - 1; i > start; i--) {
    if (isEffortLineBlock(session.blocks[i])) {
      line = i;
      break;
    }
  }
  const queued = queuedBlockIds(session.queuedMessages);
  for (let i = line - 1; i > start; i--) {
    const block = session.blocks[i];
    if (block.role === "user" && !block.draft && !queued.has(block.id)) {
      return i;
    }
  }
  return start;
}

/** What MonoCode sends to carry on a turn the model stopped for a raise. */
export function resumeText(value: string): string {
  return `Continue at ${value} effort.`;
}

const RESUME_TEXT = /^Continue at [\w-]+ effort\.$/;

/**
 * The model's option for a level: that level, else the nearest one above it
 * (never under what was asked), else the model's highest.
 */
/** Rank of a level, reading provider aliases (Cursor's `extra-high`) as theirs. */
function effortRank(value: string): number {
  const name = value.toLowerCase();
  return EFFORT_RANK.indexOf(name === "extra-high" ? "xhigh" : name);
}

/**
 * The session's model, also when the live catalog only lists it under a
 * moving alias (`claude:opus` for `claude:opus-5-5`). An unknown model is
 * not swapped for the harness default.
 */
function sessionModel(session: Session): AgentModel | undefined {
  const exact = findModel(session.model);
  if (exact) {
    return exact;
  }
  const resolved = resolveModel(session.harness, session.model);
  const slug = (id: string) => id.slice(id.indexOf(":") + 1).replace(/^claude-/, "").replace(/\./g, "-");
  const want = slug(session.model);
  const got = slug(resolved.nativeId ?? resolved.id);
  return want.startsWith(got) || got.startsWith(want) ? resolved : undefined;
}

function optionFor(
  options: readonly { value: string }[],
  needed: string,
): string | null {
  const want = effortRank(needed);
  const ranked = options
    .map((option) => ({
      value: option.value,
      rank: effortRank(option.value),
    }))
    .filter((option) => option.rank >= 0)
    .sort((a, b) => a.rank - b.rank);
  if (want < 0 || ranked.length === 0) {
    return null;
  }
  return (
    ranked.find((option) => option.rank >= want) ?? ranked[ranked.length - 1]!
  ).value;
}

function eligible(session: Session): boolean {
  return (
    !isMonoSession(session.id) && !session.ephemeral && !session.pendingSwitch
  );
}

/** What this session's finished turn asks to be switched to, if anything. */
export function effortChangeFor(session: Session): EffortChange | null {
  return effortChangeFrom(session, turnStartIndex(session));
}

function effortChangeFrom(session: Session, start: number): EffortChange | null {
  if (!eligible(session) || start < 0) {
    return null;
  }
  const needed = effortNeededFrom(
    session.blocks,
    start + 1,
    session.blocks.length,
  );
  const model = sessionModel(session);
  const setting = model && modelEffortSetting(model);
  if (!needed || !setting) {
    return null;
  }
  const current = session.modelSettings[setting.id] ?? setting.value;
  const chosen = optionFor(setting.options, needed);
  // Max stays a manual pick: the model's line switches to Extra High at most.
  const value = chosen && cappedAutoOption(setting.options, chosen, current);
  const from = effortRank(current);
  const to = value ? effortRank(value) : -1;
  if (!value || from < 0 || to < 0 || to === from) {
    return null;
  }
  return {
    settingId: setting.id,
    value,
    direction: to > from ? "raised" : "lowered",
  };
}

/**
 * The level to send a turn on at, when the model stopped on a line asking for
 * more than it was told it had. Judged by the line, not by the session: the
 * level the gate told the model can be stale, so the session may already be
 * there or even above. Without a change it never answers its own send, so a
 * stale level costs one turn and never loops.
 */
export function resumeLevelFor(
  session: Session,
  change: EffortChange | null,
): string | null {
  if (!eligible(session) || session.queuedMessages?.length) {
    return null;
  }
  const start = replyStartIndex(session);
  if (start < 0) {
    return null;
  }
  const blocks = session.blocks;
  const lineAt = lastEffortLine(blocks, start + 1, blocks.length);
  const line = lineAt >= 0 ? parseEffortLine(blocks[lineAt].text) : null;
  const model = sessionModel(session);
  const setting = model && modelEffortSetting(model);
  if (!line || !setting || !stoppedAtRange(blocks, start + 1, blocks.length)) {
    return null;
  }
  const now = effortRank(line.now);
  if (now < 0 || effortRank(line.needed) <= now) {
    return null;
  }
  if (!change && RESUME_TEXT.test(session.blocks[start].text.trim())) {
    return null;
  }
  return change?.value ?? session.modelSettings[setting.id] ?? setting.value;
}

/** `stopped`: the user pressed Stop on this turn, so nothing is sent on. */
export function effortAfterTurn(
  session: Session,
  options: { stopped: boolean },
): EffortAfterTurn {
  if (!eligible(session)) {
    return { change: null, resume: null };
  }
  const change = effortChangeFor(session);
  const resume = options.stopped ? null : resumeLevelFor(session, change);
  return { change, resume };
}

const EFFORT_NOTE = /^Effort (raised|lowered) to [\w-]+ \(model asked\)$/;

/**
 * The send-on may land before the banner is decided: the last message is then
 * MonoCode's "Continue at <level> effort." with no reply to it yet.
 */
function justSentOn(session: Pick<Session, "blocks">): boolean {
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    const block = session.blocks[i];
    if (block.role === "user" && !block.draft) {
      return RESUME_TEXT.test(block.text.trim());
    }
    if (block.role !== "system" && block.role !== "reasoning") {
      return false;
    }
  }
  return false;
}

/**
 * True when a turn that just ended is only the model stopping on its effort
 * line for MonoCode to raise the effort and send the turn on. Nothing finished,
 * so it should not announce "Finished". Robust to the change note already being
 * in the transcript. False when nothing will be sent on: a send that was
 * itself a send-on and asked again without a change is a real stop.
 */
export function endedForEffortRaise(session: Session): boolean {
  const model = sessionModel(session);
  if (!eligible(session) || !model || !modelEffortSetting(model)) {
    return false;
  }
  if (justSentOn(session)) {
    return true;
  }
  // Queued messages hold the send-on back, so this is a real stop.
  if (session.queuedMessages?.length) {
    return false;
  }
  const start = replyStartIndex(session);
  if (start < 0) {
    return false;
  }
  const blocks = session.blocks;
  let end = blocks.length;
  while (
    end > start + 1 &&
    blocks[end - 1].role === "system" &&
    EFFORT_NOTE.test(blocks[end - 1].text)
  ) {
    end--;
  }
  const noted = end < blocks.length;
  const lineAt = lastEffortLine(blocks, start + 1, end);
  const line = lineAt >= 0 ? parseEffortLine(blocks[lineAt].text) : null;
  if (!line || !stoppedAtRange(blocks, start + 1, end)) {
    return false;
  }
  const now = effortRank(line.now);
  if (now < 0 || effortRank(line.needed) <= now) {
    return false;
  }
  return (
    noted ||
    effortChangeFrom(session, start) != null ||
    !RESUME_TEXT.test(blocks[start].text.trim())
  );
}

/** Plan and Orchestrator turns carry on in their mode. */
export function resumeIntentFor(
  session: Session,
): "plan" | "orchestrate" | undefined {
  const start = turnStartIndex(session);
  return start < 0 ? undefined : session.blocks[start].intent;
}

/** The session with the change applied and a note left in its transcript. */
export function withEffortChange(
  session: Session,
  change: EffortChange,
): Session {
  return {
    ...session,
    modelSettings: {
      ...session.modelSettings,
      [change.settingId]: change.value,
    },
    blocks: [
      ...session.blocks,
      {
        id: crypto.randomUUID(),
        role: "system",
        text: `Effort ${change.direction} to ${change.value} (model asked)`,
      },
    ],
  };
}

const changeListeners = new Set<
  (sessionId: string, change: EffortChange) => void
>();

/** Tells the meter a change came from the model, not from the picker. */
export function subscribeEffortChanges(
  listener: (sessionId: string, change: EffortChange) => void,
): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

/** Announces a model-requested effort change to subscribed meters. */
export function emitEffortChange(
  sessionId: string,
  change: EffortChange,
): void {
  for (const listener of changeListeners) {
    listener(sessionId, change);
  }
}
