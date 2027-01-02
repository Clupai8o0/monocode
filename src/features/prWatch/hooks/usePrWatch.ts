import { useEffect, useRef, type RefObject } from "react";
import { isQuitSaving } from "../../../app/model/appLifecycle";
import {
  listSessionsByProject,
  peekSession,
} from "../../sessions/data/sessionStore";
import type { Session } from "../../sessions/model/session";
import { heldChatsChanged, viewsChat } from "../../sessions/owner/chatOwnership";
import { runsInAnotherWindow } from "../../sessions/owner/chatOwnershipTauri";
import { powerTimer } from "../../power/model/powerTimers";
import {
  prWatchClear,
  prWatchPoll,
  prWatchPutBack,
  prWatchTake,
} from "../data/prWatchApi";
import { publishPolledPrCards, setPrCardNote } from "../model/prCards";
import { offerPrSettle } from "../model/prSettleQueue";
import { deliverPrEvents, type ChatPlace } from "../model/prWake";
import { beginTick, PR_BOOT_MS, pollIntervalMs, readSmokePollSeconds } from "../model/prWatchRun";
import { readPrCards, usePrCards } from "./usePrCards";

type Args = {
  sessionsRef: RefObject<readonly Session[]>;
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
  submitSessionRef: RefObject<
    (sessionId: string, text: string, attachments?: []) => boolean | Promise<boolean>
  >;
  openingSessionIds: RefObject<Set<string>>;
  windowClosing: RefObject<boolean>;
};

/** The person's Stop ends the chat's watch. Errors are ignored. */
export async function endPrWatch(sessionId: string): Promise<void> {
  try {
    await prWatchClear(sessionId);
    await readPrCards();
  } catch {
    // Nothing to end, or no host: the Stop itself already happened.
  }
}

/** A chat that is not open here: archived and deleted are dropped, a failed read waits. */
async function placeOf(sessionId: string): Promise<ChatPlace> {
  let saved: Session | null;
  try {
    saved = await peekSession(sessionId);
  } catch {
    return "unread";
  }
  if (!saved) {
    return "deleted";
  }
  if (saved.worktreeRemoved) {
    return "removed";
  }
  try {
    const rows = await listSessionsByProject(saved.cwd);
    const row = rows.find((entry) => entry.id === sessionId);
    if (!row) {
      return "deleted";
    }
    return row.archived ? "archived" : "closed";
  } catch {
    return "unread";
  }
}

/**
 * Reads the cards and polls for this window. The first look is two seconds after mount, then
 * every minute (sooner in a smoke run). A poll still running is skipped, and
 * a failed poll leaves the cards on screen.
 */
export function usePrWatch(args: Args) {
  usePrCards();
  const argsRef = useRef(args);
  argsRef.current = args;
  useEffect(() => {
    const intervalMs = pollIntervalMs(readSmokePollSeconds());
    let running = false;
    let stopped = false;
    const tick = () => {
      if (stopped || !beginTick(running)) {
        return;
      }
      running = true;
      const current = argsRef.current;
      void prWatchPoll(intervalMs)
        .then(async (result) => {
          if (stopped) {
            return;
          }
          publishPolledPrCards(
            result.cards,
            new Set(
              result.events
                .filter((event) => event.kind === "wake")
                .map((event) => event.sessionId),
            ),
          );
          await deliverPrEvents(result.events, {
            sessions: () => current.sessionsRef.current ?? [],
            place: placeOf,
            viewed: viewsChat,
            elsewhere: runsInAnotherWindow,
            closing: () => stopped || isQuitSaving() || current.windowClosing.current === true,
            take: prWatchTake,
            putBack: prWatchPutBack,
            ensureOpenSession: (sessionId) => current.ensureOpenSession(sessionId),
            release: (sessionId) => {
              // As after the usage limit's own background open: the chat can
              // be parked again, and other windows are not locked out.
              current.openingSessionIds.current.delete(sessionId);
              heldChatsChanged();
            },
            submitSession: (sessionId, text, attachments) =>
              current.submitSessionRef.current(sessionId, text, attachments),
            note: setPrCardNote,
            onSettled: offerPrSettle,
            now: Date.now,
          });
        }, () => undefined)
        .finally(() => {
          running = false;
        });
    };
    const boot = window.setTimeout(tick, PR_BOOT_MS);
    const stopTimer = powerTimer(tick, intervalMs, "poll");
    return () => {
      stopped = true;
      window.clearTimeout(boot);
      stopTimer();
    };
  }, []);
}
