// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { saveMonosEnabled } from "../../settings/model/settings";
import { removeMono, updateMono } from "../model/mono";
import { AUDITOR_MONO } from "../starters/auditorMono";
import { GRAFT_MONO } from "../starters/graftMono";
import { seedStarterMonos, starterMonoId } from "../starters/starterMono";
import {
  pickMonoSuggestion,
  readMonoSnoozes,
  snoozeMonoSuggestion,
  type ProjectSigns,
} from "./monoSuggestions";

const GB = 1024 ** 3;
const signs: ProjectSigns = {
  conflictedFiles: 0,
  operation: null,
  emptyFolder: false,
  diskFreeBytes: null,
  diskTotalBytes: null,
};
const input = {
  project: "/repo",
  signs,
  place: "chat" as const,
  draft: "",
  hasMessages: false,
  now: 100,
  snoozed: {},
};
function pick(
  overrides: Partial<typeof signs>,
  options: Partial<Parameters<typeof pickMonoSuggestion>[0]> = {},
) {
  return pickMonoSuggestion({ ...input, signs: { ...signs, ...overrides }, ...options });
}

beforeEach(async () => {
  localStorage.clear();
  await seedStarterMonos();
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it("prioritizes the conflict, points at this checkout and snoozes by main project", () => {
  const flags = { conflictedFiles: 3, emptyFolder: true, diskFreeBytes: 0 };
  const chat = { checkout: "/branch", draft: "audit" };
  expect(pick(flags, chat)).toMatchObject({
    monoId: starterMonoId(GRAFT_MONO),
    text: "Merge conflict in 3 files.",
    action: "Ask Git Fixer",
    prompt: "Fix this conflict in /branch.",
  });
  expect(pick({ conflictedFiles: 1, operation: "rebase" })?.text).toBe(
    "Rebase stopped on a conflict in 1 file.",
  );
  expect(pick({ conflictedFiles: 1, operation: "cherry-pick" })?.text).toBe(
    "Merge conflict in 1 file.",
  );
  const snoozed = { "conflict|/repo": 101 };
  expect(pick(flags, { ...chat, snoozed })?.kind).toBe("audit");
  expect(pick(flags, { ...chat, snoozed, now: 101 })?.kind).toBe("conflict");
  expect(pick(flags, { snoozed })?.kind).toBe("empty-folder");
  expect(pick(flags, { snoozed, hasMessages: true })?.kind).toBe("disk-low");
});

it("uses the current look and skips deleted and disabled Monos", () => {
  const auditor = starterMonoId(AUDITOR_MONO)!;
  updateMono(auditor, (mono) => ({
    ...mono,
    name: "Inspector",
    mascot: "cat",
    color: "#fedcba",
  }));
  const chat = { draft: "Please audit", signs: null };
  expect(pick({}, chat)).toEqual({
    monoId: auditor,
    kind: "audit",
    name: "Inspector",
    color: "#fedcba",
    mascot: "cat",
    text: "Inspector can do this across the whole project.",
    action: "Ask Inspector",
    prompt: "Please audit\n\nProject: /repo",
  });
  removeMono(auditor);
  expect(pick({}, chat)).toBeNull();
  expect(pick({ emptyFolder: true }, { draft: "audit" })?.kind).toBe("empty-folder");
  saveMonosEnabled(false);
  expect(pick({ conflictedFiles: 1, emptyFolder: true })).toBeNull();
});

it.each([
  "AUDIT, please",
  "check this codebase",
  "review our code base",
  "Review my whole project",
  "check the entire project",
  "review the whole repo",
  "check all the code",
  "Review the code",
  "codebase needs a review",
  "audit".padEnd(399),
])("offers Code Audit for %s", (draft) => {
  expect(pick({}, { draft })?.text).toBe("Code Audit can do this across the whole project.");
  expect(pick({}, { draft, place: "home" })).toBeNull();
});

it.each([
  "review this PR",
  "review this file",
  "check the plan",
  "auditory",
  "review",
  "review this PR and send a note about the codebase",
  "audit".padEnd(400),
])("skips unrelated or long requests like %s", (draft) => {
  expect(pick({}, { draft })).toBeNull();
});

it("only offers a new project in empty chats or at home", () => {
  expect(pick({ emptyFolder: true })).toMatchObject({
    text: "This folder is empty.",
    action: "Ask New Project",
    prompt: expect.stringContaining("/repo"),
  });
  expect(pick({ emptyFolder: true }, { hasMessages: true })).toBeNull();
  expect(pick({ emptyFolder: true }, { place: "home", hasMessages: true })?.kind).toBe(
    "empty-folder",
  );
  expect(pick({}, { signs: null })).toBeNull();
});

it("applies both disk thresholds strictly and falls through to old worktrees only at home", () => {
  const home = { place: "home" as const };
  const disk = (free: number, total: number) =>
    pick({ diskFreeBytes: free * GB, diskTotalBytes: total * GB, strayWorktrees: 8 }, home);
  expect(pick({ diskFreeBytes: 12 * GB })).toMatchObject({
    text: "12 GB free on this Mac.",
    action: "Ask Mac Cleanup",
  });
  expect(disk(15, 300)?.kind).toBe("stray-worktrees");
  expect(disk(39, 1000)?.kind).toBe("disk-low");
  expect(disk(40, 1000)).toMatchObject({
    text: "8 old worktrees look safe to clean up.",
    action: "Ask Git Fixer",
  });
  expect(pick({ strayWorktrees: 8 })).toBeNull();
  expect(pick({ strayWorktrees: 4 }, home)).toBeNull();
  expect(pick({ strayWorktrees: 5 }, home)?.kind).toBe("stray-worktrees");
});

it("recovers from corrupt snoozes, prunes on write and shares only disk snoozes", () => {
  vi.spyOn(Date, "now").mockReturnValue(100);
  const key = "monocode.monoSuggestions.v1";
  for (const invalid of ["bad", "[]", "null", '{"audit|/repo":"999"}']) {
    localStorage.setItem(key, invalid);
    expect(readMonoSnoozes()).toEqual({});
  }
  localStorage.setItem(key, '{"audit|/repo":99}');
  snoozeMonoSuggestion("disk-low", "/repo", 30);
  snoozeMonoSuggestion("conflict", "/repo/", 60);
  const snoozed = readMonoSnoozes();
  expect(snoozed).toEqual({ "conflict|/repo": 160, "disk-low|*": 130 });
  expect(pick({ diskFreeBytes: 0 }, { project: "/other", snoozed })).toBeNull();
  expect(pick({ conflictedFiles: 1 }, { project: "/other", snoozed })?.kind).toBe("conflict");
});
