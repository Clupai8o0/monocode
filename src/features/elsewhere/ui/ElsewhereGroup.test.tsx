// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listElsewhere, readElsewhere } from "../data/elsewhereApi";
import type { ElsewhereSession, TranscriptPage } from "../model/types";
import { ElsewhereGroup } from "./ElsewhereGroup";

vi.mock("../data/elsewhereApi", () => ({ listElsewhere: vi.fn(), readElsewhere: vi.fn() }));
const list = vi.mocked(listElsewhere);
const read = vi.mocked(readElsewhere);
const running: ElsewhereSession = {
  id: "agent-one", name: "Fix search", projectId: "/app", cwd: "/app-wt",
  agent: "claude", account: "cx", branch: "feat/search", state: "running", hasTranscript: true,
};
const idle: ElsewhereSession = {
  ...running, id: "agent-two", name: undefined, agent: "codex", account: "plus",
  state: "idle", hasTranscript: false,
};
const handoff: ElsewhereSession = {
  ...running, id: "finished", name: "Done", state: "handed-over",
  handoffPath: ".claude/handoff.md", updatedAt: Date.now() - 180_000,
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  list.mockReset().mockResolvedValue({ sessions: [running, idle, handoff], tookMs: 11 });
  read.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function render(cwd = "/app", ownSessionIds = ["ours"]) {
  return act(async () => {
    root.render(
      <StrictMode>
        <ElsewhereGroup cwd={cwd} ownSessionIds={ownSessionIds} inset />
      </StrictMode>,
    );
  });
}

const row = (id: string) =>
  container.querySelector<HTMLButtonElement>(`[data-elsewhere-row="${id}"]`)!;
const transcript = () => document.querySelector<HTMLElement>("[data-elsewhere-transcript]")!;
const turns = () => [...transcript().querySelectorAll("[data-elsewhere-turn]")];

describe("ElsewhereGroup", () => {
  it("leaves no heading or space for an empty list", async () => {
    list.mockResolvedValueOnce({ sessions: [], tookMs: 4 });
    await render();
    expect(container.childElementCount).toBe(0);
  });

  it("shows live metadata, accessible states and a dated hand-over path", async () => {
    await render();
    const group = container.querySelector("[data-elsewhere-group]")!;
    expect(group.getAttribute("data-elsewhere-took-ms")).toBe("11");
    expect(group.querySelector("button")?.textContent).toBe("Elsewhere");
    expect(row(running.id).textContent).toContain("Fix search");
    expect(row(running.id).textContent).toContain("Claude · cx · feat/search");
    expect(row(running.id).dataset.elsewhereState).toBe("running");
    expect(row(running.id).querySelector('[aria-label="Running"]')).toBeTruthy();
    expect(row(idle.id).textContent).toContain("Untitled");
    expect(row(idle.id).textContent).toContain("Codex · plus");
    expect(row(idle.id).dataset.elsewhereState).toBe("idle");
    expect(row(idle.id).querySelector('[aria-label="Idle"]')).toBeTruthy();
    expect(row(handoff.id).textContent).toContain("Handed over · 3m ago · .claude/handoff.md");
    expect(row(handoff.id).dataset.elsewhereState).toBe("handed-over");
    expect(row(handoff.id).querySelector('[role="img"]')).toBeNull();
  });

  it("remembers folding across mounts and lets the user reopen the group", async () => {
    await render();
    const toggle = () => container.querySelector<HTMLButtonElement>("[aria-expanded]")!;
    act(() => toggle().click());
    expect(localStorage.getItem("monocode.elsewhereFolded")).toBe("1");
    expect(row(running.id)).toBeNull();
    act(() => root.render(null));
    await render();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(row(running.id)).toBeNull();
    act(() => toggle().click());
    expect(row(running.id)).toBeTruthy();
  });
});

describe("ElsewhereTranscript", () => {
  it("opens a read-only dialog with the handoff before the first page and closes on Escape", async () => {
    read.mockResolvedValueOnce({
      handoff: { path: handoff.handoffPath!, text: "Next steps\n  test search" },
      turns: [
        { role: "user", text: "What changed?" },
        { role: "tool", text: "Read: search.ts\nextra" },
        { role: "assistant", text: "Ranking" },
      ],
      tookMs: 27,
    });
    await render();
    await act(async () => row(handoff.id).click());
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(
      [{ cwd: "/app", projectId: "/app" }], "/app", "finished", undefined, 60, ["ours"],
    );
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("h2")?.textContent).toBe("Done");
    expect(dialog.textContent).toContain("Claude · cx · /app-wt");
    expect(dialog.querySelector("input,textarea,[contenteditable]")).toBeNull();
    expect(transcript().dataset.elsewherePageMs).toBe("27");
    expect(transcript().firstElementChild?.textContent).toBe("Next steps\n  test search");
    expect(turns().map((el) => el.textContent)).toEqual(["What changed?", "Read: search.ts", "Ranking"]);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(transcript()).toBeNull();
  });

  it("coalesces top scrolls, prepends an overlapping page once and preserves the viewport", async () => {
    const shared = { role: "user", text: "middle", at: 42 } as const;
    read.mockResolvedValueOnce({
      turns: [shared, { role: "assistant", text: "latest" }], before: 321, tookMs: 16,
    });
    let finish!: (page: TranscriptPage) => void;
    read.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await render();
    await act(async () => row(running.id).click());
    const el = transcript();
    // Simulate 100px per turn plus a newly added truncation notice below them.
    const first = turns()[0];
    Object.defineProperty(first, "offsetTop", { get: () => turns().indexOf(first) * 100 });
    Object.defineProperty(el, "scrollHeight", {
      get: () => turns().length * 100 + (el.textContent?.includes("shortened") ? 30 : 0),
    });
    const scroll = (position: number) => act(async () => {
      el.scrollTop = position;
      el.dispatchEvent(new Event("scroll"));
    });
    await scroll(50);
    expect(read).toHaveBeenCalledTimes(1);
    await scroll(0);
    await scroll(0);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(
      [{ cwd: "/app", projectId: "/app" }], "/app", running.id, 321, 60, ["ours"],
    );
    await act(async () => finish({
      turns: [{ role: "assistant", text: "oldest" }, { ...shared }], truncated: true, tookMs: 28,
    }));
    expect(turns().map((turn) => turn.textContent)).toEqual(["oldest", "middle", "latest"]);
    expect(el.scrollTop).toBe(100);
    expect(el.dataset.elsewherePageMs).toBe("28");
    await scroll(0);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("skips an unavailable transcript and dismisses it on a project switch", async () => {
    await render();
    await act(async () => row(idle.id).click());
    expect(transcript().textContent).toContain("No transcript for this agent yet.");
    expect(read).not.toHaveBeenCalled();
    await render("~");
    expect(transcript()).toBeNull();
    await render();
    expect(transcript()).toBeNull();
  });

  it("drops a newly owned session and closes its dialog even if the next poll fails", async () => {
    await render();
    await act(async () => row(idle.id).click());
    expect(transcript()).toBeTruthy();
    list.mockRejectedValueOnce("busy");
    await render("/app", [idle.id]);
    expect(row(idle.id)).toBeNull();
    expect(transcript()).toBeNull();
    expect(row(running.id)).toBeTruthy();
  });

  it("leaves the handoff in view when older turns are inserted below it", async () => {
    read.mockResolvedValueOnce({
      handoff: { path: handoff.handoffPath!, text: "Keep reading here" },
      turns: [{ role: "user", text: "recent" }], before: 100, tookMs: 9,
    }).mockResolvedValueOnce({
      turns: [{ role: "assistant", text: "older" }], tookMs: 7,
    });
    await render();
    await act(async () => row(handoff.id).click());
    const el = transcript();
    const first = turns()[0];
    Object.defineProperty(first, "offsetTop", { get: () => turns().indexOf(first) * 100 });
    await act(async () => { el.dispatchEvent(new Event("scroll")); });
    expect(el.firstElementChild?.textContent).toBe("Keep reading here");
    expect(turns()).toHaveLength(2);
    expect(el.scrollTop).toBe(0);
  });

  it("explains an empty transcript when the file contains only skipped records", async () => {
    read.mockResolvedValueOnce({ turns: [], tookMs: 8 });
    await render();
    await act(async () => row(running.id).click());
    expect(transcript().textContent).toContain("No transcript for this agent yet.");
  });

  it("still reads a standalone handoff without a transcript", async () => {
    list.mockResolvedValueOnce({ sessions: [{ ...handoff, hasTranscript: false }], tookMs: 6 });
    read.mockResolvedValueOnce({
      turns: [], handoff: { path: handoff.handoffPath!, text: "Ready to resume" }, tookMs: 8,
    });
    await render();
    await act(async () => row(handoff.id).click());
    expect(transcript().textContent).toContain("Ready to resume");
    expect(transcript().textContent).toContain("No transcript for this agent yet.");
  });
});
