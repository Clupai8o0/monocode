import { useEffect, useRef, type RefObject } from "react";
import {
  listSessionsByProject,
  peekSession,
} from "../../sessions/data/sessionStore";
import type { Session } from "../../sessions/model/session";
import { powerTimer } from "../../power/model/powerTimers";
import { prWatchPoll, prWatchTake, type PrEvent } from "../data/prWatchApi";
import { clearPrCardNotes, publishPrCards, setPrCardNote } from "../model/prCards";
import { deliverPrEvents, type ChatPlace } from "../model/prWake";
import { beginTick, PR_BOOT_MS, pollIntervalMs, readSmokePollSeconds } from "../model/prWatchRun";

type Args = {
  sessionsRef: RefObject<readonly Session[]>;
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
  submitSession: (
    sessionId: string,
    text: string,
    attachments?: [],
  ) => boolean | Promise<boolean>;
  onSettled: (event: PrEvent) => void;
};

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
 * One poll for this window. The first look is two seconds after mount, then
 * every minute (sooner in a smoke run). A poll still running is skipped, and
 * a failed poll leaves the cards on screen.
 */
export function usePrWatch(args: Args) {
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
          clearPrCardNotes();
          publishPrCards(result.cards);
          await deliverPrEvents(result.events, {
            sessions: current.sessionsRef.current ?? [],
            place: placeOf,
            take: prWatchTake,
            ensureOpenSession: (sessionId) => current.ensureOpenSession(sessionId),
            submitSession: (sessionId, text, attachments) =>
              current.submitSession(sessionId, text, attachments),
            note: setPrCardNote,
            onSettled: (event) => current.onSettled(event),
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
