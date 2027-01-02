// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prWatchCards, prWatchClear, prWatchSet } from "../data/prWatchApi";
import type { PrCard as PrCardData } from "../data/prWatchApi";
import { getSnapshot, publishPrCards, setPrCardNote } from "../model/prCards";
import { PrCard } from "./PrCard";

vi.mock("../data/prWatchApi", () => ({
  prWatchSet: vi.fn(),
  prWatchClear: vi.fn(),
  prWatchCards: vi.fn(),
}));

const linked = {
  kind: "pr" as const,
  repo: "acme/widgets",
  number: 12,
  url: "https://github.com/acme/widgets/pull/12",
};

function card(patch: Partial<PrCardData> = {}): PrCardData {
  return {
    sessionId: "s1",
    repo: "acme/widgets",
    number: 12,
    title: "Fix the card",
    url: linked.url,
    state: "open",
    passed: 2,
    failed: 1,
    pending: 3,
    watching: false,
    wakes: 0,
    polledAt: null,
    ...patch,
  };
}

let root: Root;
const onOpen = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  publishPrCards([]);
  onOpen.mockReset();
  vi.mocked(prWatchSet).mockReset();
  vi.mocked(prWatchClear).mockReset();
  vi.mocked(prWatchCards).mockReset();
  vi.mocked(prWatchCards).mockImplementation(async () => [...getSnapshot()]);
  document.body.replaceChildren();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  publishPrCards([]);
  vi.useRealTimers();
});

async function render(patch?: Partial<PrCardData> | null, canWatch?: boolean) {
  if (patch !== null) {
    publishPrCards([card(patch ?? {})]);
  }
  await act(async () => {
    root.render(createElement(PrCard, { sessionId: "s1", linked, onOpen, canWatch }));
  });
}

function text(): string {
  return document.body.textContent ?? "";
}

it("shows the link before a card arrives", async () => {
  await render(null);
  expect(document.querySelector("[data-pr-card]")).not.toBeNull();
  expect(text()).toContain("#12");
  expect(text()).toContain("acme/widgets");
  expect(text()).not.toContain("passed");
  expect(text()).not.toContain("failed");
  expect(text()).not.toContain("pending");
  expect(document.querySelector("[data-pr-card-state]")).toBeNull();
  expect(document.querySelector("[data-pr-watch]")?.getAttribute("data-pr-watch")).toBe("off");
});

it("shows a wake notice until the next cards replace it", async () => {
  await render();
  await act(async () => {
    setPrCardNote("s1", "Could not wake this chat: the turn was refused");
  });
  expect(document.querySelector("[data-pr-note]")?.textContent).toBe(
    "Could not wake this chat: the turn was refused",
  );
});

it("shows the title, state and only the counts above zero", async () => {
  await render({ passed: 2, failed: 0, pending: 1, wakes: 4 });
  expect(text()).toContain("Fix the card");
  expect(text()).toContain("Open");
  expect(text()).toContain("2 passed");
  expect(text()).toContain("1 pending");
  expect(text()).not.toContain("failed");
  expect(text()).not.toContain("Woke this chat");
  expect(document.querySelector("[data-pr-card-state]")?.getAttribute("data-pr-card-state")).toBe("open");
  expect(document.querySelector("[data-pr-card-failed]")?.getAttribute("data-pr-card-failed")).toBe("0");

  await act(async () => {
    publishPrCards([card({ passed: 0, failed: 0, pending: 0 })]);
  });
  expect(text()).not.toContain("passed");
  expect(text()).not.toContain("failed");
  expect(text()).not.toContain("pending");
});

it("stays up for a merged or closed pull request", async () => {
  await render({ state: "merged", title: "Merged work" });
  expect(text()).toContain("Merged");
  expect(document.querySelector("[data-pr-card-state]")?.getAttribute("data-pr-card-state")).toBe("merged");
  await act(async () => {
    publishPrCards([card({ state: "closed", title: "Closed work" })]);
  });
  expect(text()).toContain("Closed");
  expect(document.querySelector("[data-pr-card-state]")?.getAttribute("data-pr-card-state")).toBe("closed");
});

it("paints the switch at once, calls the api, and rolls back with the rejection text", async () => {
  let rejectSet: (reason: unknown) => void = () => {};
  vi.mocked(prWatchSet).mockReturnValue(
    new Promise((_resolve, reject) => {
      rejectSet = reject;
    }),
  );
  await render({ watching: false, failed: 2 });
  await act(async () => {
    document.querySelector<HTMLButtonElement>("[data-pr-watch]")!.click();
  });
  expect(document.querySelector("[data-pr-watch]")?.getAttribute("data-pr-watch")).toBe("on");
  expect(prWatchSet).toHaveBeenCalledWith("s1");
  await act(async () => {
    rejectSet("Could not watch this pull request.");
    await Promise.resolve();
  });
  expect(document.querySelector("[data-pr-watch]")?.getAttribute("data-pr-watch")).toBe("off");
  expect(text()).toContain("Could not watch this pull request.");
});

it("drops the rejection text after six seconds", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(prWatchSet).mockRejectedValue("Not now");
  await render({ watching: false });
  await act(async () => {
    document.querySelector<HTMLButtonElement>("[data-pr-watch]")!.click();
    await Promise.resolve();
  });
  expect(text()).toContain("Not now");
  await act(async () => {
    vi.advanceTimersByTime(5999);
  });
  expect(text()).toContain("Not now");
  await act(async () => {
    vi.advanceTimersByTime(1);
  });
  expect(text()).not.toContain("Not now");
});

it("opens from the card body and not from the switch", async () => {
  let resolveSet: (card: PrCardData) => void = () => {};
  vi.mocked(prWatchSet).mockReturnValue(
    new Promise((resolve) => {
      resolveSet = resolve;
    }),
  );
  await render({ watching: true, wakes: 5, failed: 1 });
  expect(text()).toContain("Woke this chat 5 times");
  expect(document.querySelector("[data-pr-watch]")?.getAttribute("title")).toBe(
    "Watching: this chat is woken when a check fails or a review arrives",
  );
  await act(async () => {
    document.querySelector<HTMLButtonElement>("[data-pr-card] button:not([data-pr-watch])")!.click();
  });
  expect(onOpen).toHaveBeenCalledTimes(1);
  await act(async () => {
    document.querySelector<HTMLButtonElement>("[data-pr-watch]")!.click();
  });
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(prWatchClear).toHaveBeenCalledWith("s1");
  expect(document.querySelector("[data-pr-watch]")?.getAttribute("data-pr-watch")).toBe("off");
  await act(async () => {
    resolveSet(card({ watching: false }));
    await Promise.resolve();
  });
});

it("shows only the link while the stored card is still another pull request's", async () => {
  await render({ number: 7, title: "The old pull request", failed: 3 });
  expect(text()).toContain("#12");
  expect(text()).toContain("acme/widgets");
  expect(text()).not.toContain("The old pull request");
  expect(text()).not.toContain("failed");
  expect(document.querySelector("[data-pr-card-state]")).toBeNull();
  await act(async () => {
    publishPrCards([card({ repo: "Acme/Widgets", title: "The right one" })]);
  });
  expect(text()).toContain("The right one");
});

it("takes no second click while the first is being saved", async () => {
  let resolveSet: (card: PrCardData) => void = () => {};
  vi.mocked(prWatchSet).mockReturnValue(
    new Promise((resolve) => {
      resolveSet = resolve;
    }),
  );
  await render({ watching: false });
  const button = () => document.querySelector<HTMLButtonElement>("[data-pr-watch]")!;
  await act(async () => {
    button().click();
  });
  await act(async () => {
    button().click();
  });
  expect(prWatchSet).toHaveBeenCalledTimes(1);
  expect(prWatchClear).not.toHaveBeenCalled();
  expect(button().getAttribute("data-pr-watch")).toBe("on");
  expect(button().getAttribute("aria-busy")).toBe("true");
  await act(async () => {
    resolveSet(card({ watching: true }));
    await Promise.resolve();
  });
  expect(button().getAttribute("data-pr-watch")).toBe("on");
  expect(button().getAttribute("aria-busy")).toBeNull();
});

it("has no switch where this computer cannot watch, and says an error aloud", async () => {
  await render({ watching: true, wakes: 5 }, false);
  expect(document.querySelector("[data-pr-watch]")).toBeNull();
  expect(text()).not.toContain("Woke this chat");
  expect(text()).toContain("Fix the card");

  vi.mocked(prWatchSet).mockRejectedValue("Not now");
  await render({ watching: false });
  await act(async () => {
    document.querySelector<HTMLButtonElement>("[data-pr-watch]")!.click();
    await Promise.resolve();
  });
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Not now");
});

it("reads every card again after a Watch save, so nothing dropped stays old", async () => {
  vi.mocked(prWatchSet).mockResolvedValue(card({ watching: true }));
  vi.mocked(prWatchCards).mockResolvedValue([
    card({ watching: true }),
    card({ sessionId: "s2", number: 30, title: "Another chat's" }),
  ]);
  await render({ watching: false });
  await act(async () => {
    document.querySelector<HTMLButtonElement>("[data-pr-watch]")!.click();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(prWatchCards).toHaveBeenCalledTimes(1);
  expect(getSnapshot().map((row) => row.sessionId)).toEqual(["s1", "s2"]);
  expect(document.querySelector("[data-pr-watch]")?.getAttribute("data-pr-watch")).toBe("on");
});
