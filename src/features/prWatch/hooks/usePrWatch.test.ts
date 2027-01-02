// @vitest-environment happy-dom
import { act, createElement, useRef, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../../sessions/model/session";
import type { PrCard, PrEvent } from "../data/prWatchApi";
import { getSnapshot, prCardOf, publishPrCards, setPrCardNote } from "../model/prCards";
import { SMOKE_PR_POLL_KEY } from "../model/prWatchRun";
import { endPrWatch, usePrWatch } from "./usePrWatch";

const api = vi.hoisted(() => ({
  prWatchPoll: vi.fn(),
  prWatchTake: vi.fn(),
  prWatchPutBack: vi.fn(),
  prWatchClear: vi.fn(),
  readPrCards: vi.fn(),
  usePrCards: vi.fn(),
  offerPrSettle: vi.fn(),
  peekSession: vi.fn(),
  listSessionsByProject: vi.fn(),
}));

vi.mock("../data/prWatchApi", () => ({
  prWatchPoll: api.prWatchPoll,
  prWatchTake: api.prWatchTake,
  prWatchPutBack: api.prWatchPutBack,
  prWatchClear: api.prWatchClear,
}));

vi.mock("./usePrCards", () => ({
  usePrCards: api.usePrCards,
  readPrCards: api.readPrCards,
}));

vi.mock("../model/prSettleQueue", () => ({
  offerPrSettle: api.offerPrSettle,
}));

vi.mock("../../sessions/data/sessionStore", () => ({
  peekSession: api.peekSession,
  listSessionsByProject: api.listSessionsByProject,
}));

const card: PrCard = {
  sessionId: "s1",
  repo: "acme/widgets",
  number: 7,
  title: "Add the widget",
  url: "https://github.com/acme/widgets/pull/7",
  state: "open",
  passed: 0,
  failed: 1,
  pending: 0,
  watching: true,
  wakes: 0,
  polledAt: 1,
};

let root: Root;
let sessions: Session[];
let submitSession: ReturnType<typeof vi.fn>;
let ensureOpenSession: ReturnType<typeof vi.fn>;
let openingSessionIds: Set<string>;
let windowClosing: { current: boolean };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  publishPrCards([]);
  sessions = [];
  submitSession = vi.fn(async () => true);
  ensureOpenSession = vi.fn(async () => null);
  openingSessionIds = new Set();
  windowClosing = { current: false };
  api.offerPrSettle.mockReset();
  api.prWatchPoll.mockReset();
  api.prWatchTake.mockReset();
  api.peekSession.mockReset();
  api.listSessionsByProject.mockReset();
  api.prWatchPoll.mockResolvedValue({ cards: [card], events: [] });
  document.body.replaceChildren();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  vi.useRealTimers();
  publishPrCards([]);
  localStorage.clear();
});

function Probe({ sessionsRef }: { sessionsRef: RefObject<Session[]> }) {
  usePrWatch({
    sessionsRef,
    ensureOpenSession,
    submitSessionRef: { current: submitSession },
    openingSessionIds: { current: openingSessionIds },
    windowClosing,
  });
  return null;
}

async function mount() {
  const ref = { current: sessions };
  await act(async () => {
    root.render(createElement(Probe, { sessionsRef: ref }));
  });
  return ref;
}

it("polls once after two seconds, then every minute, and keeps the old cards when a poll fails", async () => {
  await mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_999);
  });
  expect(api.prWatchPoll).not.toHaveBeenCalled();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(api.prWatchPoll).toHaveBeenCalledExactlyOnceWith(60_000);
  expect(getSnapshot()).toEqual([card]);

  api.prWatchPoll.mockRejectedValueOnce("offline");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(api.prWatchPoll).toHaveBeenCalledTimes(2);
  expect(getSnapshot()).toEqual([card]);
});

it("skips a tick that is still running", async () => {
  let release: (value: { cards: PrCard[]; events: PrEvent[] }) => void = () => {};
  api.prWatchPoll.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(api.prWatchPoll).toHaveBeenCalledOnce();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(api.prWatchPoll).toHaveBeenCalledOnce();
  await act(async () => {
    release({ cards: [card], events: [] });
    await Promise.resolve();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(api.prWatchPoll).toHaveBeenCalledTimes(2);
});

it("reads a smoke poll interval once at mount", async () => {
  localStorage.setItem(SMOKE_PR_POLL_KEY, "5");
  await mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(api.prWatchPoll).toHaveBeenCalledExactlyOnceWith(5_000);
  localStorage.setItem(SMOKE_PR_POLL_KEY, "1");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3_000);
  });
  expect(api.prWatchPoll).toHaveBeenCalledTimes(2);
  expect(api.prWatchPoll).toHaveBeenLastCalledWith(5_000);
});

it("wakes an idle chat from a poll", async () => {
  const event: PrEvent = {
    sessionId: "s1",
    kind: "wake",
    repo: card.repo,
    number: card.number,
    title: card.title,
    url: card.url,
    head: "abc",
    text: "PR #7 changed while you were waiting.",
  };
  api.prWatchPoll.mockResolvedValue({ cards: [card], events: [event] });
  api.prWatchTake.mockResolvedValue(event);
  const idle = { id: "s1", busy: false, blocks: [], cwd: "/tmp/project", queuedMessages: undefined } as Session;
  sessions = [idle];
  ensureOpenSession.mockResolvedValue(idle);
  await mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(api.prWatchTake).toHaveBeenCalledExactlyOnceWith("s1", "wake");
  expect(submitSession).toHaveBeenCalledExactlyOnceWith("s1", event.text, []);
  expect(api.offerPrSettle).not.toHaveBeenCalled();
});

it("drops a card note on the next successful poll", async () => {
  publishPrCards([card]);
  setPrCardNote("s1", "Could not wake this chat: earlier");
  await mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(prCardOf("s1")?.note).toBeUndefined();
});

const wakeEvent: PrEvent = {
  sessionId: "s1",
  kind: "wake",
  repo: card.repo,
  number: card.number,
  title: card.title,
  url: card.url,
  head: "abc",
  text: "changed",
};

it("lets go of a chat it opened in the background and offers a merged one to settle", async () => {
  const merged: PrEvent = { ...wakeEvent, kind: "merged", sessionId: "s2" };
  const opened = { id: "s1", busy: false, blocks: [], cwd: "/tmp/project" } as unknown as Session;
  api.prWatchPoll.mockResolvedValue({ cards: [card], events: [merged, wakeEvent] });
  api.prWatchTake.mockResolvedValue(wakeEvent);
  api.peekSession.mockResolvedValue(opened);
  api.listSessionsByProject.mockResolvedValue([{ id: "s1" }]);
  ensureOpenSession.mockImplementation(async () => {
    openingSessionIds.add("s1");
    return opened;
  });
  await mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(submitSession).toHaveBeenCalledOnce();
  expect(openingSessionIds.size).toBe(0);
  expect(api.offerPrSettle).toHaveBeenCalledExactlyOnceWith(merged);
});

it("takes nothing while the window is closing", async () => {
  api.prWatchPoll.mockResolvedValue({ cards: [card], events: [wakeEvent] });
  sessions = [{ id: "s1", busy: false, blocks: [], cwd: "/tmp/project" } as unknown as Session];
  windowClosing.current = true;
  await mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(api.prWatchTake).not.toHaveBeenCalled();
});

it("ends a watch and reads the cards again, ignoring errors", async () => {
  api.prWatchClear.mockRejectedValueOnce("no watch");
  await expect(endPrWatch("s1")).resolves.toBeUndefined();
  api.prWatchClear.mockResolvedValue(undefined);
  api.readPrCards.mockClear();
  await endPrWatch("s1");
  expect(api.prWatchClear).toHaveBeenLastCalledWith("s1");
  expect(api.readPrCards).toHaveBeenCalledOnce();
});

it("keeps a refused wake's note while that wake still waits", async () => {
  sessions = [{ id: "s1", busy: true, blocks: [], cwd: "/tmp/project" } as unknown as Session];
  publishPrCards([card]);
  setPrCardNote("s1", "Could not wake this chat: earlier", "wake");
  api.prWatchPoll.mockResolvedValueOnce({ cards: [card], events: [wakeEvent] });
  await mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(prCardOf("s1")?.note).toBe("Could not wake this chat: earlier");

  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(prCardOf("s1")?.note).toBeUndefined();
});
