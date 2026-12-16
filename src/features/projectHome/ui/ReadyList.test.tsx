// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReadyItem } from "../model/types";
import { ReadyList } from "./ReadyList";

vi.mock("../model/readyStart", () => ({
  startReadyItems: vi.fn(),
}));

vi.mock("../model/readyList", () => ({
  clearReadyItems: vi.fn(),
}));

vi.mock("../../providers/model/providerAccounts", () => ({
  supportsProviderAccounts: (harness: string) => harness === "claude",
  providerAccountLabel: () => "Plus · cx",
}));

import { startReadyItems } from "../model/readyStart";
import { clearReadyItems } from "../model/readyList";

const mockedStart = vi.mocked(startReadyItems);
const mockedClear = vi.mocked(clearReadyItems);

let container: HTMLDivElement;
let root: Root;

const baseLaunch = {
  prompt: "Do work",
  cwd: "/proj",
  harness: "claude" as const,
  model: "opus",
  reveal: false,
};

function item(
  partial: Partial<ReadyItem> & Pick<ReadyItem, "id" | "title">,
): ReadyItem {
  return {
    project: "/proj",
    launch: baseLaunch,
    reason: "suggested",
    addedAt: 1,
    ...partial,
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mockedStart.mockReset();
  mockedClear.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ReadyList", () => {
  it("renders unstarted rows with checkboxes and starts picked items", async () => {
    mockedStart.mockResolvedValue({ started: ["s1"], failed: [] });

    const items = [
      item({ id: "r1", title: "First task" }),
      item({ id: "r2", title: "Second task", reason: "over-limit" }),
    ];

    act(() => {
      root.render(<ReadyList items={items} />);
    });

    const list = container.querySelector("[data-ready-list]")!;
    expect(list).not.toBeNull();
    expect(list.textContent).toContain("First task");
    expect(list.textContent).toContain("Suggested");
    expect(list.textContent).toContain("Over the 4-per-turn limit");
    expect(list.textContent).toContain("claude · opus");

    const checkboxes = [...list.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes.every((box) => box.checked)).toBe(true);

    const startButton = [...list.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Start 2 sessions",
    )!;
    await act(async () => {
      startButton.click();
    });
    expect(mockedStart).toHaveBeenCalledWith(items);
  });

  it("keeps picks after toggle when new items arrive and labels session count", async () => {
    const first = [
      item({ id: "r1", title: "First task" }),
      item({ id: "r2", title: "Second task" }),
    ];
    act(() => {
      root.render(<ReadyList items={first} />);
    });
    const list = () => container.querySelector("[data-ready-list]")!;
    const checkbox = (id: string) =>
      list().querySelector<HTMLInputElement>(
        `[data-ready-item='${id}'] input[type=checkbox]`,
      )!;

    act(() => checkbox("r1").click());

    const next = [
      ...first,
      item({ id: "r3", title: "Fresh suggestion" }),
    ];
    act(() => {
      root.render(<ReadyList items={next} />);
    });

    expect(checkbox("r1").checked).toBe(false);
    expect(checkbox("r2").checked).toBe(true);
    expect(checkbox("r3").checked).toBe(false);
    expect(list().textContent).toContain("New");

    const startOne = [...list().querySelectorAll("button")].find(
      (btn) => btn.textContent === "Start 1 session",
    )!;
    expect(startOne).not.toBeNull();
  });

  it("marks started rows and clears them", () => {
    const opened: string[] = [];
    const started = item({
      id: "r-done",
      title: "Finished",
      startedAt: 99,
      sessionId: "sess-1",
    });

    act(() => {
      root.render(
        <ReadyList
          items={[started]}
          onOpenSession={(id) => {
            opened.push(id);
          }}
        />,
      );
    });
    const row = container.querySelector("[data-ready-item='r-done']")!;
    expect(row?.getAttribute("data-started")).toBe("");
    expect(row?.textContent).toContain("Started");

    const titleButton = row.querySelector("button");
    act(() => titleButton?.click());
    expect(opened).toEqual(["sess-1"]);

    const clear = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Clear started",
    )!;
    act(() => clear.click());
    expect(mockedClear).toHaveBeenCalledWith(["r-done"]);
  });

  it("clears the started items it shows, whichever projects they belong to", () => {
    act(() => {
      root.render(
        <ReadyList
          items={[
            item({ id: "a", title: "A", project: "/one", startedAt: 5 }),
            item({ id: "b", title: "B", project: "/two", startedAt: 6 }),
            item({ id: "c", title: "C", project: "/two" }),
          ]}
        />,
      );
    });
    const clear = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Clear started",
    )!;
    act(() => clear.click());
    expect(mockedClear).toHaveBeenCalledWith(["a", "b"]);
  });

  it("shows destination when project differs from homeProject", () => {
    act(() => {
      root.render(
        <ReadyList
          homeProject="/chat/proj"
          items={[item({ id: "r1", title: "Remote", project: "/other/worktree" })]}
        />,
      );
    });
    const row = container.querySelector("[data-ready-item='r1']")!;
    expect(row.textContent).toContain("→ worktree");
    expect(row.querySelector("[title='/other/worktree']")).not.toBeNull();
  });

  it("hides destination when project matches homeProject or homeProject is unset", () => {
    act(() => {
      root.render(
        <ReadyList
          homeProject="/same/proj"
          items={[
            item({ id: "r1", title: "Local", project: "/same/proj" }),
            item({ id: "r2", title: "Local slash", project: "/same/proj/" }),
          ]}
        />,
      );
    });
    expect(container.textContent).not.toContain("→");

    act(() => {
      root.render(
        <ReadyList
          items={[item({ id: "r3", title: "No home", project: "/else/where" })]}
        />,
      );
    });
    expect(container.textContent).not.toContain("→");
  });

  it("shows effort from modelSettings when present", () => {
    act(() => {
      root.render(
        <ReadyList
          items={[
            item({
              id: "r1",
              title: "With effort",
              launch: { ...baseLaunch, modelSettings: { effort: "high" } },
            }),
            item({
              id: "r2",
              title: "Plain",
              launch: { ...baseLaunch, modelSettings: { fast: "true" } },
            }),
          ]}
        />,
      );
    });
    expect(container.textContent).toContain("high effort");
    const noEffort = container.querySelector("[data-ready-item='r2']")!;
    expect(noEffort.textContent).not.toMatch(/ effort/);
  });

  it("ignores a stored effort that is not text", () => {
    const modelSettings = { effort: null } as unknown as Record<string, string>;
    act(() => {
      root.render(
        <ReadyList
          items={[
            item({
              id: "r1",
              title: "Odd",
              launch: { ...baseLaunch, modelSettings },
            }),
          ]}
        />,
      );
    });
    expect(container.textContent).toContain("Odd");
    expect(container.textContent).not.toMatch(/ effort/);
  });

  it("shows provider account label when harness supports accounts", () => {
    act(() => {
      root.render(
        <ReadyList
          items={[
            item({
              id: "r1",
              title: "Account",
              launch: {
                ...baseLaunch,
                sessionPatch: { providerAccountId: "acct-1" },
              },
            }),
          ]}
        />,
      );
    });
    expect(container.textContent).toContain("Plus · cx");
  });

  it("toggles brief visibility and aria-expanded; hides control for empty prompt", () => {
    act(() => {
      root.render(
        <ReadyList
          items={[
            item({
              id: "r1",
              title: "Brief",
              launch: { ...baseLaunch, prompt: "Line one\nLine two" },
            }),
            item({
              id: "r2",
              title: "Empty",
              launch: { ...baseLaunch, prompt: "   " },
            }),
          ]}
        />,
      );
    });
    const briefRow = container.querySelector("[data-ready-item='r1']")!;
    const emptyRow = container.querySelector("[data-ready-item='r2']")!;
    expect(emptyRow.textContent).not.toContain("Show brief");

    const briefButton = [...briefRow.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Show brief",
    )!;
    expect(briefButton.getAttribute("aria-expanded")).toBe("false");
    act(() => briefButton.click());
    expect(briefButton.getAttribute("aria-expanded")).toBe("true");
    expect(briefButton.textContent).toBe("Hide brief");
    expect(briefRow.textContent).toContain("Line one");
    expect(briefRow.textContent).toContain("Line two");
  });

  it("shows inline failures from startReadyItems", async () => {
    mockedStart.mockResolvedValue({
      started: [],
      failed: [{ id: "r1", error: "Boom" }],
    });
    act(() => {
      root.render(<ReadyList items={[item({ id: "r1", title: "Fail me" })]} />);
    });
    const startButton = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Start 1 session",
    )!;
    await act(async () => startButton.click());
    expect(container.textContent).toContain("Boom");
  });
});