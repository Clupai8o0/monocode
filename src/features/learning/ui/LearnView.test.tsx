// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import { openPathWithDefaultApp, pickFolders, readTextFile } from "../../../platform/tauri/fs";
import { saveLearnSettings, useLearnSettings } from "../model/learnSettings";
import { usePacks } from "../model/packs";
import { packPath, todayPlan } from "../model/plan";
import { recordCard, recordRush, recordStepDone, useProgress } from "../model/progress";
import { requestLearnChat } from "../model/tutor";
import { LEARN_SETTINGS_DEFAULT, type LoadedPack, type PackStep, type PacksSnapshot } from "../model/types";
import { useLearnDue } from "./index";
import { LearnView } from "./LearnView";
import { PlayView } from "./PlayView";

vi.mock("../model/learnSettings", () => ({ useLearnSettings: vi.fn(), saveLearnSettings: vi.fn() }));
vi.mock("../model/packs", () => ({ usePacks: vi.fn(), resolveNotePath: () => "/demo/test.md" }));
vi.mock("../model/plan", () => ({ todayPlan: vi.fn(), packPath: vi.fn(), packPercent: () => 50 }));
vi.mock("../model/progress", () => ({
  useProgress: vi.fn(), recordCard: vi.fn(), recordStepDone: vi.fn(), recordRush: vi.fn(),
}));
vi.mock("../model/tutor", () => ({ teachPrompt: () => "Demo prompt", requestLearnChat: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../../platform/tauri/fs", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../platform/tauri/fs")>(),
  openPathWithDefaultApp: vi.fn(), pickFolders: vi.fn(), readTextFile: vi.fn(),
}));
vi.mock("../../../app/shell/TitleBar", () => ({ OverlayNav: () => null }));
vi.mock("../../../app/shell/WindowControls", () => ({ WindowControls: () => null }));
vi.mock("../../sessions/ui/AgentMarkdown", () => ({
  AgentMarkdown: ({ text }: { text: string }) => <article>{text}</article>,
}));
vi.mock("./LearnRoom", () => ({ LearnRoom: () => <div data-room /> }));
vi.mock("./buddy/Buddy", () => ({ Buddy: () => null, CompanionPeek: () => null }));
vi.mock("./PixelSprite", () => ({ PixelSprite: () => null }));

const steps: PackStep[] = ["Red", "Blue"].map((answer, i) => ({
  id: "s" + i, title: "Step " + i, minutes: 5, xp: 4,
  cards: [{ id: "c" + i, kind: "pattern", prompt: "Card " + i, answer, example: "sample", why: "demo reason" }],
}));
steps[0].note = "test.md";
steps[0].video = { url: "https://example.com/demo" };
steps[0].exercise = { title: "Try", url: "https://example.com/try" };
const unit = { id: "u", title: "Unit", steps };
const pack: LoadedPack = {
  dir: "/demo", pack: { slug: "demo", title: "Demo", schema: 1, units: [unit] },
};
const snapshot: PacksSnapshot = { folder: "/packs", packs: [pack], problems: [], readAt: 0, status: "ready" };
const review = steps.map((step) => ({ unit, step, card: step.cards[0], pack: "demo", isNew: true }));
const settings = { ...LEARN_SETTINGS_DEFAULT, folder: snapshot.folder };
const progress = { stepsDone: new Set<string>(), cards: new Map(), xp: 42, streak: 2, rushBest: 0 };
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(useLearnSettings).mockReturnValue(settings);
  vi.mocked(usePacks).mockReturnValue(snapshot);
  vi.mocked(useProgress).mockReturnValue(progress);
  vi.mocked(todayPlan).mockReturnValue({ review, next: { pack, unit, step: steps[0] } });
  vi.mocked(packPath).mockReturnValue([{ unit, done: 1, total: 2, status: "now" }]);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function render(view: ReactNode = <LearnView tabbed onClose={vi.fn()} />)
{
  act(() => root.render(view));
}

function button(label: string)
{
  return Array.from(container.querySelectorAll("button")).find((el) =>
    el.textContent === label || el.getAttribute("aria-label") === label,
  );
}

async function click(label: string)
{
  await act(async () => button(label)!.click());
}

function key(key: string)
{
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
  });
}

it("saves only the first folder and explains unreadable courses", async () => {
  vi.mocked(useLearnSettings).mockReturnValue(LEARN_SETTINGS_DEFAULT);
  vi.mocked(usePacks).mockReturnValue({ ...snapshot, folder: "", status: "empty", packs: [], problems: [] });
  vi.mocked(pickFolders).mockResolvedValue(["/packs", "/other"]);
  render();
  await click("Choose folder");
  expect(saveLearnSettings).toHaveBeenCalledWith({ folder: "/packs" });
  vi.mocked(useLearnSettings).mockReturnValue(settings);
  vi.mocked(usePacks).mockReturnValue({ ...snapshot, packs: [], problems: [{ file: "demo", message: "Invalid" }] });
  render();
  expect(container.textContent).toContain("No courses in /packs");
  expect(container.textContent).toContain("Invalid");
});

it("shows the cached path, chooses packs, hides the room and handles an empty queue", async () => {
  const other = { dir: "/demo2", pack: { ...pack.pack, slug: "demo2", title: "Demo 2" } };
  vi.mocked(usePacks).mockReturnValue({ ...snapshot, status: "cached", packs: [pack, other] });
  vi.mocked(todayPlan).mockReturnValue({ review: [] });
  render();
  expect(container.textContent).toContain("Refreshing");
  expect(container.textContent).toContain("Demo · 50% done");
  expect(container.textContent).toContain("1 of 2");
  expect(container.textContent).toContain("No cards due");
  expect(button("Start review")).toBeUndefined();
  expect(container.querySelector("[data-room]")).toBeTruthy();
  await click("Demo 2");
  expect(saveLearnSettings).toHaveBeenCalledWith({ currentPack: "demo2" });
  vi.mocked(useLearnSettings).mockReturnValue({ ...settings, room: false, currentPack: "demo2" });
  render();
  expect(container.querySelector("[data-room]")).toBeNull();
  expect(packPath).toHaveBeenLastCalledWith(other, expect.anything());
  await click("Unit1 of 2");
  expect(container.querySelector("aside")).toBeTruthy();
});

it("opens a step, reads the note and starts a tutor draft without sending it", async () => {
  vi.mocked(readTextFile).mockResolvedValue("Demo text");
  render();
  await click("Open");
  await click("Watch");
  await click("Exercise");
  expect(openUrl).toHaveBeenCalledWith(steps[0].video?.url);
  expect(openUrl).toHaveBeenCalledWith(steps[0].exercise?.url);
  await click("Read note");
  expect(readTextFile).toHaveBeenCalledWith("/demo/test.md");
  expect(container.querySelector("article")?.textContent).toBe("Demo text");
  await click("Open in app");
  expect(openPathWithDefaultApp).toHaveBeenCalledWith("/demo/test.md");
  await click("Teach me");
  expect(requestLearnChat).toHaveBeenCalledWith({ cwd: pack.dir, title: "Learn · Step 0", prompt: "Demo prompt" });
  await click("Mark done · +4 XP");
  expect(recordStepDone).toHaveBeenCalledWith("demo", "s0");
  vi.mocked(useProgress).mockReturnValue({ ...progress, stepsDone: new Set(["demo/s0"]) });
  render();
  expect(button("Done")?.disabled).toBe(true);
  await click("Step 1");
  expect(button("Read note")).toBeUndefined();
  expect(button("Watch")).toBeUndefined();
  expect(container.querySelector("article")).toBeNull();
  await click("Open");
  expect(button("Watch")).toBeTruthy();
});

it("uses the same count for the sidebar and a stable review queue after grading", async () => {
  function Count()
  {
    return <output>{useLearnDue()}</output>;
  }
  render(<Count />);
  expect(container.textContent).toBe("2");
  render();
  await click("Start review");
  key("1");
  expect(recordCard).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("Red");
  key(" ");
  expect(container.textContent).toContain("Red");
  expect(container.textContent).toContain("demo reason");
  vi.mocked(todayPlan).mockReturnValue({ review: [] });
  key("1");
  expect(recordCard).toHaveBeenCalledWith("demo", "c0", "missed");
  expect(container.textContent).toContain("2 of 2");
  await click("Reveal");
  key("2");
  expect(recordCard).toHaveBeenLastCalledWith("demo", "c1", "had");
  expect(container.textContent).toContain("+1 XP");
  await click("Back to Learn");
  expect(container.querySelector("aside")).toBeNull();
  expect(container.textContent).toContain("Your path");
});

it("ignores shortcuts in a hidden review and closes an active one with Escape", async () => {
  render();
  await click("Start review");
  render(<LearnView tabbed active={false} onClose={vi.fn()} />);
  key(" ");
  key("Escape");
  expect(button("Reveal")).toBeTruthy();
  render();
  key("Escape");
  expect(button("Start review")).toBeTruthy();
});

it("shows the Play empty state with no pattern cards", () => {
  vi.mocked(usePacks).mockReturnValue({ ...snapshot, packs: [] });
  render(<PlayView tabbed onClose={vi.fn()} />);
  expect(container.textContent).toContain("Add a course with 'Which pattern?' cards to play.");
});

it("drops an old review or game when Settings changes the folder", async () => {
  const empty = { ...snapshot, folder: "/empty", packs: [] };
  render();
  await click("Start review");
  vi.mocked(usePacks).mockReturnValue(empty);
  render();
  expect(button("Reveal")).toBeUndefined();
  vi.mocked(usePacks).mockReturnValue(snapshot);
  render(<PlayView tabbed onClose={vi.fn()} />);
  await click("Start round");
  vi.mocked(usePacks).mockReturnValue(empty);
  render(<PlayView tabbed onClose={vi.fn()} />);
  expect(container.querySelector(".rush-lane")).toBeNull();
  expect(recordRush).not.toHaveBeenCalled();
});

it("records each miss and the final score once, and pauses when hidden", async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  const play = (active: boolean) => render(<PlayView tabbed active={active} onClose={vi.fn()} />);
  play(true);
  await click("Start round");
  key("1");
  expect(recordCard).not.toHaveBeenCalled();
  play(false);
  key("1");
  act(() => vi.advanceTimersByTime(70_000));
  expect(recordCard).not.toHaveBeenCalled();
  play(true);
  act(() => container.querySelector<HTMLButtonElement>(".rush-lane")!.click());
  expect(recordCard).toHaveBeenCalledWith("demo", "c1", "missed");
  act(() => vi.advanceTimersByTime(12_000));
  expect(recordCard).toHaveBeenCalledTimes(3);
  expect(recordRush).toHaveBeenCalledExactlyOnceWith(200, 1, 3);
  expect(container.textContent).toContain("Best 200");
  await click("Play again");
  expect(container.querySelectorAll(".rush-lane")).toHaveLength(2);
});

it("saves the companion, room, daily limit and folder from the real settings rows", async () => {
  const { SettingsView } = await import("../../settings/ui/SettingsView");
  vi.mocked(pickFolders).mockResolvedValue(["/other"]);
  render(
    <SettingsView
      section="learn" cwd="/demo" sessions={[]} headerHost={null}
      onOpenSession={vi.fn()} onArchiveSession={vi.fn()} onDeleteSession={vi.fn()}
      onOpenWhatsNew={vi.fn()} onClose={vi.fn()} onReload={vi.fn()}
    />,
  );
  await click("Show companion");
  await click("Pixel");
  await click("Seasonal looks");
  await click("Quiet");
  await click("Room behind Learn");
  await click("Choose");
  const input = container.querySelector<HTMLInputElement>('[aria-label="New cards a day"]')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  for (const value of ["-1", "65"]) {
    act(() => {
      setValue.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  expect(vi.mocked(saveLearnSettings).mock.calls.map(([patch]) => patch)).toEqual([
    { companion: false }, { companionStyle: "pixel" }, { seasonal: false },
    { talk: "quiet" }, { room: false }, { folder: "/other" }, { newPerDay: 0 }, { newPerDay: 50 },
  ]);
}, 30_000);
