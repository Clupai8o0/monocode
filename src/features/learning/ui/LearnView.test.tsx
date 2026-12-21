// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  listExternalEditors, openInExternalEditor, openPathWithDefaultApp, pickFolders, readTextFile,
} from "../../../platform/tauri/fs";
import { useRemoteMachines } from "../../connections/model/connections";
import { syncStatus } from "../../sync/model/scheduler";
import { cancelExercise, openExercise, runExercise } from "../model/exercise";
import { syncLearnHubNow, useHubSync } from "../model/hubSync";
import { saveLearnSettings, useLearnSettings } from "../model/learnSettings";
import { resolveNotePath, usePacks } from "../model/packs";
import { packPath, todayPlan } from "../model/plan";
import { recordCard, recordRush, recordStepDone, recordStepUndone, useProgress } from "../model/progress";
import { requestLearnChat } from "../model/tutor";
import { LEARN_SETTINGS_DEFAULT, type LoadedPack, type PackStep, type PacksSnapshot } from "../model/types";
import { parseNotionId } from "../notion/api";
import { notionClearToken, notionSetToken, notionStatus, tauriNotionTransport } from "../notion/client";
import { seedSteps, setupProgressDatabase } from "../notion/setup";
import { thisWeekSteps, useNotionCache } from "../notion/sync";
import { useLearnDue } from "./index";
import { LearnView } from "./LearnView";
import { StepPanel } from "./StepPanel";

vi.mock("../model/learnSettings", () => ({ useLearnSettings: vi.fn(), saveLearnSettings: vi.fn() }));
vi.mock("../model/packs", () => ({ usePacks: vi.fn(), resolveNotePath: vi.fn(() => "/demo/test.md") }));
vi.mock("../model/plan", () => ({ todayPlan: vi.fn(), packPath: vi.fn(), packPercent: () => 50 }));
vi.mock("../model/progress", () => ({
  useProgress: vi.fn(), recordCard: vi.fn(), recordStepDone: vi.fn(), recordStepUndone: vi.fn(), recordRush: vi.fn(),
}));
vi.mock("../model/exercise", () => ({
  exerciseRunnable: (exercise?: PackStep["exercise"]) => !!exercise?.test,
  openExercise: vi.fn(), runExercise: vi.fn(), cancelExercise: vi.fn(),
}));
vi.mock("../model/hubSync", () => ({ useHubSync: vi.fn(), syncLearnHubNow: vi.fn() }));
vi.mock("../notion/sync", () => ({ useNotionCache: vi.fn(), thisWeekSteps: vi.fn() }));
vi.mock("../notion/client", () => ({
  notionStatus: vi.fn(), notionSetToken: vi.fn(), notionClearToken: vi.fn(), tauriNotionTransport: vi.fn(),
}));
vi.mock("../notion/api", () => ({ parseNotionId: vi.fn() }));
vi.mock("../notion/setup", () => ({ setupProgressDatabase: vi.fn(), seedSteps: vi.fn() }));
vi.mock("../../connections/model/connections", async importOriginal => ({
  ...await importOriginal<typeof import("../../connections/model/connections")>(), useRemoteMachines: vi.fn(),
}));
vi.mock("../../sync/model/scheduler", async importOriginal => ({
  ...await importOriginal<typeof import("../../sync/model/scheduler")>(), syncStatus: vi.fn(),
}));
vi.mock("../model/tutor", () => ({ teachPrompt: () => "Demo prompt", requestLearnChat: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(), revealItemInDir: vi.fn() }));
vi.mock("../../../platform/tauri/fs", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../platform/tauri/fs")>(),
  listExternalEditors: vi.fn(), openInExternalEditor: vi.fn(), openPathWithDefaultApp: vi.fn(),
  pickFolders: vi.fn(), readTextFile: vi.fn(),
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
steps[1].exercise = { title: "Try locally", dir: "starter", test: "node --test", xp: 12 };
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
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(useLearnSettings).mockReturnValue(settings);
  vi.mocked(resolveNotePath).mockReturnValue("/demo/test.md");
  vi.mocked(usePacks).mockReturnValue(snapshot);
  vi.mocked(useProgress).mockReturnValue(progress);
  vi.mocked(useNotionCache).mockReturnValue({ databaseId: "", readAt: 0, rows: [] });
  vi.mocked(thisWeekSteps).mockReturnValue([]);
  vi.mocked(notionStatus).mockResolvedValue({ connected: false });
  vi.mocked(useRemoteMachines).mockReturnValue({ machines: [], loaded: true });
  vi.mocked(useHubSync).mockReturnValue({ machineId: "", unsent: 0, lastSynced: 0 });
  vi.mocked(syncStatus).mockReturnValue({ machineId: "", enabled: false });
  vi.mocked(cancelExercise).mockResolvedValue(undefined);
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
  if (label === "Run tests" && button(label)?.disabled) {
    // Web Crypto finishes outside React's event handlers.
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(button(label)?.disabled).toBe(false);
    });
  }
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

it("opens step links in the browser by label or hostname", async () => {
  const links = [{ url: "https://example.org/one", label: "First" }, { url: "http://two.example.org/path" }];
  render(<StepPanel pack={pack} unit={{ ...unit, steps: [{ ...steps[0], links }] }}
    done={new Set()} onSelect={vi.fn()} onClose={vi.fn()} />);
  await click("First");
  await click("two.example.org");
  expect(openUrl).toHaveBeenNthCalledWith(1, links[0].url);
  expect(openUrl).toHaveBeenNthCalledWith(2, links[1].url);
});

it("shows up to three pack links directly and groups longer lists under Links", async () => {
  const links = [1, 2, 3, 4].map(i => ({ url: `https://example.org/${i}`, label: `Page ${i}` }));
  const show = (count: number) => {
    const loaded = { ...pack, pack: { ...pack.pack, links: links.slice(0, count) } };
    vi.mocked(usePacks).mockReturnValue({ ...snapshot, packs: [loaded] });
    render();
  };
  show(3);
  expect(button("Page 3")).toBeTruthy();
  expect(button("Links")).toBeUndefined();
  show(4);
  expect(button("Page 3")).toBeUndefined();
  await click("Links");
  expect(button("Links")?.getAttribute("aria-expanded")).toBe("true");
  await click("Page 4");
  expect(openUrl).toHaveBeenCalledWith(links[3].url);
  await click("Links");
  expect(button("Page 4")).toBeUndefined();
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
  await click("Mark not done");
  expect(recordStepUndone).toHaveBeenCalledWith("demo", "s0");
  await click("Step 1");
  expect(button("Read note")).toBeUndefined();
  expect(button("Watch")).toBeUndefined();
  expect(container.querySelector("article")).toBeNull();
  await click("Open");
  expect(button("Watch")).toBeTruthy();
});

it("opens cached steps immediately, shows local progress and falls back when the week is empty or off", () => {
  const row = { key: "demo/s1", pageId: "page", title: "Step 1", status: "To do" as const, editedAt: 0 };
  const cache = { databaseId: "db", rows: [row], readAt: Date.now() - 120_000 };
  vi.mocked(useLearnSettings).mockReturnValue({ ...settings, notionDatabase: "db" });
  vi.mocked(useNotionCache).mockReturnValue(cache);
  vi.mocked(thisWeekSteps).mockReturnValue([{ pack, unit, step: steps[1], row }]);
  vi.mocked(useProgress).mockReturnValue({
    ...progress, stepsDone: new Set([row.key]), exerciseLast: new Map([[row.key, "passed"]]),
  });
  render();
  expect(thisWeekSteps).toHaveBeenCalledWith(cache.rows, snapshot.packs, expect.any(Number));
  expect(container.textContent).toContain("From Notion · 2 min ago");
  expect(container.textContent).not.toContain("Today:");
  const weekly = container.querySelector<HTMLButtonElement>('[aria-label="This week"] button')!;
  expect(weekly.dataset.status).toBe("done");
  expect(weekly.textContent).toBe("Step 1DemoPassed");
  act(() => weekly.click());
  expect(button("Run tests")).toBeTruthy();
  expect(button("Mark not done")).toBeTruthy();
  vi.mocked(useNotionCache).mockReturnValue({ ...cache, error: "Check your connection" });
  render();
  expect(container.textContent).toContain("Check your connection");
  vi.mocked(useNotionCache).mockReturnValue({ ...cache, rows: [] });
  vi.mocked(thisWeekSteps).mockReturnValue([]);
  render();
  expect(container.textContent).toContain("Today: Step 0");
  vi.mocked(thisWeekSteps).mockClear();
  for (const notionDatabase of ["", "other"]) {
    vi.mocked(useLearnSettings).mockReturnValue({ ...settings, notionDatabase });
    render();
    expect(button("Open")).toBeTruthy();
  }
  expect(thisWeekSteps).not.toHaveBeenCalled();
});

const pass = { passed: true, output: "OK", exitCode: 0, timedOut: false, ms: 5 };

async function openNote(name: string)
{
  const path = "/demo/" + name;
  vi.mocked(resolveNotePath).mockReturnValue(path);
  vi.mocked(readTextFile).mockResolvedValue("Demo text");
  render();
  await click("Open");
  await click("Read note");
  await click("Open in app");
  return path;
}

it.each(["notes.markdown", "readme.TXT"])("opens a text note %s with its default app", async name => {
  const path = await openNote(name);
  expect(openPathWithDefaultApp).toHaveBeenCalledWith(path);
  expect(revealItemInDir).not.toHaveBeenCalled();
});

it.each(["run.command", "notes.md.app", "lesson.sh"])("reveals %s instead of launching it as a note", async name => {
  const path = await openNote(name);
  expect(revealItemInDir).toHaveBeenCalledWith(path);
  expect(openPathWithDefaultApp).not.toHaveBeenCalled();
});

it("opens the scratch folder in the first editor or reveals the editable file", async () => {
  const file = "/scratch/a.command";
  vi.mocked(openExercise).mockResolvedValue({ file, scratch: "/scratch", created: true });
  vi.mocked(listExternalEditors).mockResolvedValueOnce([{ id: "one", name: "One" }, { id: "two", name: "Two" }])
    .mockResolvedValueOnce([]);
  render();
  await click("Open");
  await click("Step 1");
  await click("Open files");
  expect(openExercise).toHaveBeenCalledWith(pack, steps[1]);
  expect(openInExternalEditor).toHaveBeenCalledExactlyOnceWith("one", "/scratch");
  expect(revealItemInDir).not.toHaveBeenCalled();
  await click("Open files");
  expect(revealItemInDir).toHaveBeenCalledWith(file);
  expect(openPathWithDefaultApp).not.toHaveBeenCalled();
});

it("asks before running, remembers the pack and asks again if any command changes", async () => {
  vi.mocked(runExercise).mockResolvedValue(pass);
  function show(slug: string, command: string)
  {
    const extra = { ...steps[0], exercise: { title: "Extra", dir: "extra", test: command } };
    const other = { ...unit, id: "other", steps: [extra] };
    const current = { ...unit, steps: [steps[1]] };
    const loaded = { ...pack, pack: { ...pack.pack, slug, units: [current, other] } };
    render(<StepPanel pack={loaded} unit={current} done={new Set()} onSelect={vi.fn()} onClose={vi.fn()} />);
  }
  show("demo", "check");
  await click("Run tests");
  expect(runExercise).not.toHaveBeenCalled();
  expect(container.textContent).toContain("This pack runs node --test on your Mac. Only run packs you trust.");
  await click("Cancel");
  expect(button("Trust and run")).toBeUndefined();
  expect(localStorage.getItem("monocode.learn.trust")).toBeNull();
  await click("Run tests");
  await click("Trust and run");
  expect(runExercise).toHaveBeenCalledOnce();
  expect(JSON.parse(localStorage.getItem("monocode.learn.trust")!).demo).toMatch(/^[0-9a-f]{64}$/);
  show("other", "check");
  await click("Run tests");
  expect(button("Trust and run")).toBeTruthy();
  await click("Cancel");
  show("demo", "check");
  await click("Run tests");
  expect(runExercise).toHaveBeenCalledTimes(2);
  show("demo", "changed");
  await click("Run tests");
  expect(button("Trust and run")).toBeTruthy();
  show("demo", "changed again");
  expect(button("Trust and run")).toBeUndefined();
  expect(runExercise).toHaveBeenCalledTimes(2);
});

it("shows only first-pass XP and keeps the last 40 output lines", async () => {
  vi.mocked(runExercise).mockResolvedValue(pass);
  render();
  await click("Open");
  await click("Step 1");
  await click("Run tests");
  await click("Trust and run");
  expect(runExercise).toHaveBeenCalledWith(pack, steps[1], expect.any(String));
  vi.mocked(useProgress).mockReturnValue({ ...progress, exercisesPassed: new Set(["demo/s1"]) });
  render();
  expect(container.textContent).toContain("Passed · +12 XP");
  await click("Run tests");
  expect(container.textContent).toContain("Passed");
  expect(container.textContent).not.toContain("+12 XP");
  const lines = Array.from({ length: 45 }, (_, index) => "Line " + index);
  vi.mocked(runExercise).mockResolvedValue({ ...pass, passed: false, exitCode: 1, output: lines.join("\n") + "\n" });
  await click("Run tests");
  expect(container.textContent).toContain("Failed · These cards come back on your phone");
  expect(container.querySelector("details")?.open).toBe(false);
  expect(container.querySelector("details pre")?.textContent).toBe(lines.slice(5).join("\n"));
});

it("cancels by run id and ignores a cancelled result arriving during a retry", async () => {
  let finish!: (result: typeof pass) => void;
  vi.mocked(runExercise).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(pass);
  render();
  await click("Open");
  await click("Step 1");
  await click("Run tests");
  await click("Trust and run");
  const id = vi.mocked(runExercise).mock.calls[0][2];
  await click("Cancel");
  expect(cancelExercise).toHaveBeenCalledWith(id);
  await click("Run tests");
  expect(vi.mocked(runExercise).mock.calls[1][2]).not.toBe(id);
  await act(async () => finish({ ...pass, passed: false }));
  expect(container.textContent).toContain("Passed");
  expect(container.textContent).not.toContain("Failed");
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

it("skips a revealed card graded in the dock while the Learn review was paused", async () => {
  render();
  await click("Start review");
  await click("Reveal");
  render(<LearnView tabbed active={false} onClose={vi.fn()} />);
  vi.mocked(useProgress).mockReturnValue({
    ...progress, cards: new Map([["demo/c0", { stage: 1, due: Date.now() + 60_000, seen: 1 }]]),
  });
  render();
  expect(container.textContent).toContain("2 of 2");
  expect(button("Reveal")).toBeTruthy();
  key("2");
  expect(recordCard).not.toHaveBeenCalled();
});

it("hides Pattern Rush when there are no courses", () => {
  vi.mocked(usePacks).mockReturnValue({ ...snapshot, packs: [] });
  render();
  expect(container.textContent).not.toContain("Pattern Rush");
});

it("shows the Rush empty state with only one pattern answer and lets you choose courses", async () => {
  const single = { ...pack, pack: { ...pack.pack, units: [{ ...unit, steps: [steps[0]] }] } };
  vi.mocked(usePacks).mockReturnValue({ ...snapshot, packs: [single] });
  vi.mocked(pickFolders).mockRejectedValueOnce(new Error("Could not open folder picker"));
  render();
  const row = container.querySelector('[role="group"][aria-label="Pattern Rush"]');
  expect(row?.textContent).toContain(
    "A 60-second quiz: send each problem to the pattern that solves it. Needs a course with 'Which pattern?' cards.",
  );
  expect(button("Play")).toBeUndefined();
  await click("Choose courses folder");
  expect(pickFolders).toHaveBeenCalledExactlyOnceWith("Choose courses folder");
  expect(row?.querySelector('[role="alert"]')?.textContent).toContain("Could not open folder picker");
});

it("shows the Pattern Rush best score, opens a round and returns to Learn", async () => {
  const rushBest = 1234;
  vi.mocked(useProgress).mockReturnValue({ ...progress, rushBest });
  render();
  const row = container.querySelector('[role="group"][aria-label="Pattern Rush"]');
  expect(row?.querySelector("h3")?.textContent).toBe("Pattern Rush");
  expect(row?.textContent).toContain(`60 seconds · Best ${rushBest.toLocaleString()}`);
  await click("Play");
  await click("Start round");
  expect(container.querySelectorAll(".rush-lane")).toHaveLength(2);
  expect(container.textContent).not.toContain("Your path");
  await click("Back to Learn");
  expect(container.textContent).toContain("Your path");
  expect(container.querySelector(".rush-lane")).toBeNull();
});

it("drops an old review or game when Settings changes the folder", async () => {
  const empty = { ...snapshot, folder: "/empty", packs: [] };
  render();
  await click("Start review");
  vi.mocked(usePacks).mockReturnValue(empty);
  render();
  expect(button("Reveal")).toBeUndefined();
  vi.mocked(usePacks).mockReturnValue(snapshot);
  render();
  await click("Play");
  await click("Start round");
  expect(container.querySelector(".rush-lane")).toBeTruthy();
  vi.mocked(usePacks).mockReturnValue(empty);
  render();
  expect(container.querySelector(".rush-lane")).toBeNull();
  expect(button("Back to Learn")).toBeUndefined();
  expect(recordRush).not.toHaveBeenCalled();
});

it("records each miss and the final score once, and pauses when hidden", async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  const show = (active: boolean) => render(<LearnView tabbed active={active} onClose={vi.fn()} />);
  show(true);
  await click("Play");
  await click("Start round");
  key("1");
  expect(recordCard).not.toHaveBeenCalled();
  show(false);
  key("1");
  const lanes = Array.from(container.querySelectorAll<HTMLButtonElement>(".rush-lane"));
  expect(lanes.map(lane => lane.disabled)).toEqual([true, true]);
  act(() => lanes[0].click());
  act(() => vi.advanceTimersByTime(70_000));
  expect(recordCard).not.toHaveBeenCalled();
  expect(recordRush).not.toHaveBeenCalled();
  show(true);
  expect(lanes[0].disabled).toBe(false);
  act(() => container.querySelector<HTMLButtonElement>(".rush-lane")!.click());
  expect(recordCard).toHaveBeenCalledWith("demo", "c1", "missed");
  act(() => vi.advanceTimersByTime(12_000));
  expect(recordCard).toHaveBeenCalledTimes(3);
  expect(recordRush).toHaveBeenCalledExactlyOnceWith(200, 1, 3);
  expect(container.textContent).toContain("Best 200");
  await click("Play again");
  expect(container.querySelectorAll(".rush-lane")).toHaveLength(2);
});

async function renderSettings()
{
  const { SettingsView } = await import("../../settings/ui/SettingsView");
  await act(async () => root.render(
    <SettingsView
      section="learn" cwd="/demo" sessions={[]} headerHost={null}
      onOpenSession={vi.fn()} onArchiveSession={vi.fn()} onDeleteSession={vi.fn()}
      onOpenWhatsNew={vi.fn()} onClose={vi.fn()} onReload={vi.fn()}
    />,
  ));
}

function enter(label: string, value: string)
{
  const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("saves the companion, room, daily limit and folder from the real settings rows", async () => {
  vi.mocked(pickFolders).mockResolvedValue(["/other"]);
  await renderSettings();
  await click("Show companion");
  await click("Pixel");
  await click("Seasonal looks");
  await click("Quiet");
  await click("Room behind Learn");
  await click("Choose");
  for (const value of ["-1", "65"]) {
    enter("New cards a day", value);
  }
  expect(vi.mocked(saveLearnSettings).mock.calls.map(([patch]) => patch)).toEqual([
    { companion: false }, { companionStyle: "pixel" }, { seasonal: false },
    { talk: "quiet" }, { room: false }, { folder: "/other" }, { newPerDay: 0 }, { newPerDay: 50 },
  ]);
}, 30_000);

it("suggests the Settings hub, picks another machine, reports waiting answers and syncs", async () => {
  const machines = ["Desk", "Laptop"].map(name => ({ name, id: name, environmentId: name, endpoint: "" }));
  vi.mocked(useRemoteMachines).mockReturnValue({ machines, loaded: true });
  vi.mocked(syncStatus).mockReturnValue({ machineId: "Desk", enabled: true });
  await renderSettings();
  await click("Use Desk");
  expect(saveLearnSettings).toHaveBeenCalledWith({ hub: "Desk" });
  const select = container.querySelector<HTMLSelectElement>('[aria-label="Phone hub"]')!;
  act(() => {
    select.value = "Laptop";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(saveLearnSettings).toHaveBeenCalledWith({ hub: "Laptop" });
  vi.mocked(useLearnSettings).mockReturnValue({ ...settings, hub: "Laptop" });
  vi.mocked(useHubSync).mockReturnValue({ machineId: "Laptop", unsent: 3, lastSynced: 0 });
  await renderSettings();
  expect(container.textContent).toContain("3 answers waiting");
  await click("Sync now");
  expect(syncLearnHubNow).toHaveBeenCalledOnce();
  vi.mocked(useHubSync).mockReturnValue({ machineId: "Laptop", unsent: 0, lastSynced: Date.now() - 120_000 });
  await renderSettings();
  expect(container.textContent).toContain("Synced 2 min ago");
});

it("connects after a token error, rejects a bad link, saves a parsed database and disconnects", async () => {
  vi.mocked(notionSetToken).mockRejectedValueOnce(new Error("Invalid token")).mockResolvedValue({ connected: true });
  vi.mocked(notionClearToken).mockResolvedValue({ connected: false });
  vi.mocked(parseNotionId).mockImplementation(value => value === "bad" ? null : "db");
  await renderSettings();
  expect(container.querySelector<HTMLInputElement>('[aria-label="Notion token"]')?.type).toBe("password");
  enter("Notion token", " demo ");
  await click("Connect");
  expect(notionSetToken).toHaveBeenCalledWith("demo");
  expect(container.textContent).toContain("Invalid token");
  await click("Connect");
  expect(container.textContent).toContain("Connected");
  expect(container.querySelector('[aria-label="Notion token"]')).toBeNull();
  enter("Progress database", "bad");
  expect(container.textContent).toContain("Not a Notion link");
  expect(button("Save")?.disabled).toBe(true);
  enter("Progress database", "https://example.org/demo");
  await click("Save");
  expect(saveLearnSettings).toHaveBeenCalledWith({ notionDatabase: "db" });
  await click("Disconnect");
  expect(notionClearToken).toHaveBeenCalledOnce();
  expect(button("Connect")).toBeTruthy();
});

it("creates and seeds a database, keeping it when Notion refuses a view", async () => {
  vi.mocked(notionStatus).mockResolvedValue({ connected: true });
  vi.mocked(parseNotionId).mockReturnValue("page");
  const ids = { databaseId: "db", dataSourceId: "source", created: ["database", "view:Board"], viewErrors: ["Table unavailable"] };
  vi.mocked(setupProgressDatabase).mockResolvedValue(ids);
  vi.mocked(seedSteps).mockResolvedValue({ created: 2, scheduled: 0 });
  await renderSettings();
  enter("Notion page link", "https://example.org/page");
  await click("Create");
  expect(setupProgressDatabase).toHaveBeenCalledWith(tauriNotionTransport, { parentPageId: "page" });
  expect(seedSteps).toHaveBeenCalledWith(tauriNotionTransport, ids, [pack.pack]);
  expect(saveLearnSettings).toHaveBeenCalledWith({ notionDatabase: "db" });
  expect(container.textContent).toContain("Created Learn progress, 1 view, 2 steps · Table unavailable");
});

it("waits for current packs and does not overwrite newer settings when seeding finishes", async () => {
  vi.mocked(notionStatus).mockResolvedValue({ connected: true });
  vi.mocked(parseNotionId).mockImplementation(value => value);
  vi.mocked(usePacks).mockReturnValue({ ...snapshot, status: "cached" });
  vi.mocked(setupProgressDatabase).mockResolvedValue({
    databaseId: "old", dataSourceId: "source", created: [], viewErrors: [],
  });
  let finish!: () => void;
  vi.mocked(seedSteps).mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve({ created: 2, scheduled: 0 });
  }));
  await renderSettings();
  enter("Notion page link", "page");
  expect(button("Create")?.disabled).toBe(true);
  vi.mocked(usePacks).mockReturnValue(snapshot);
  await renderSettings();
  await click("Create");
  expect(seedSteps).toHaveBeenCalledOnce();
  vi.mocked(useLearnSettings).mockReturnValue({ ...settings, notionDatabase: "new" });
  vi.mocked(useNotionCache).mockReturnValue({ databaseId: "old", readAt: 1, rows: [], error: "Old error" });
  await renderSettings();
  expect(container.textContent).not.toContain("Old error");
  vi.mocked(useNotionCache).mockReturnValue({ databaseId: "", readAt: 0, rows: [], error: "Share this database" });
  await renderSettings();
  await act(async () => finish());
  expect(container.textContent).toContain("Share this database");
  expect(saveLearnSettings).not.toHaveBeenCalled();
});
