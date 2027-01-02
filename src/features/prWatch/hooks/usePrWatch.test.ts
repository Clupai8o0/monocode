// @vitest-environment happy-dom
import { act, createElement, useRef, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../../sessions/model/session";
import type { PrCard, PrEvent } from "../data/prWatchApi";
import { getSnapshot, prCardOf, publishPrCards, setPrCardNote } from "../model/prCards";
import { SMOKE_PR_POLL_KEY } from "../model/prWatchRun";
import { usePrWatch } from "./usePrWatch";

const api = vi.hoisted(() => ({
  prWatchPoll: vi.fn(),
  prWatchTake: vi.fn(),
  peekSession: vi.fn(),
  listSessionsByProject: vi.fn(),
}));

vi.mock("../data/prWatchApi", () => ({
  prWatchPoll: api.prWatchPoll,
  prWatchTake: api.prWatchTake,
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
let onSettled: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  publishPrCards([]);
  sessions = [];
  submitSession = vi.fn(async () => true);
  ensureOpenSession = vi.fn(async () => null);
  onSettled = vi.fn();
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
    submitSession,
    onSettled,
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
  expect(onSettled).not.toHaveBeenCalled();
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
