// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { createMono, removeMonoProject } from "../../monos/model/mono";
import { setProjectFullAccess, setProjectProviderHidden } from "../../sessions/model/projectProviders";
import { checkedReadyLaunch } from "./readyStart";
import type { ReadyItem } from "./types";

const trees = vi.hoisted(() => vi.fn());
vi.mock("../../source-control/model/worktrees", () => ({ listWorktrees: trees }));
const policy = vi.hoisted(() => ({ projects: {} as Record<string, object> }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args?: { path: string }) =>
    name === "operator_policy_load" ? JSON.stringify(policy)
      : args?.path === "/link" ? "/project" : args?.path,
}));
vi.mock("../../../integrations/harness/core/availabilityState", () => ({
  isHarnessAvailable: () => true,
}));

const item: ReadyItem = {
  id: "ready-lead-1", project: "/link", title: "Work", reason: "suggested",
  from: "lead", addedAt: 1,
  launch: {
    cwd: "/link", harness: "cursor", runtimeMode: "full-access",
    prompt: "Work", reveal: true, sessionPatch: { startedBy: "lead" },
  },
};

beforeEach(() => {
  policy.projects = {};
  localStorage.clear();
  trees.mockReset();
});

it("checks both the client status and current repository of a parked checkout", async () => {
  const linked = { ...item, launch: { ...item.launch, worktreeCwd: "/tree" } };
  const main = { path: "/project", isMain: true };
  const checkout = { path: "/tree", isMain: false };
  trees.mockResolvedValue({ worktrees: [main, checkout] });
  policy.projects = { "/tree": { client: true } };
  await expect(checkedReadyLaunch(linked, "/link")).rejects.toThrow(/Client projects/);
  policy.projects = {};
  await expect(checkedReadyLaunch(linked, "/link")).resolves.toMatchObject({ worktreeCwd: "/tree" });
  for (const worktrees of [[main], [main, { ...checkout, missing: true }], [main, { ...checkout, prunable: true }]]) {
    trees.mockResolvedValue({ worktrees });
    await expect(checkedReadyLaunch(linked, "/link")).rejects.toThrow(/worktree/i);
  }
  // The original repository may still have a stale registration at a reused path.
  trees.mockImplementation(async (cwd: string) => ({
    worktrees: cwd === "/link" ? [main, checkout] : [{ path: "/tree", isMain: true }],
  }));
  await expect(checkedReadyLaunch(linked, "/link")).rejects.toThrow(/worktree/i);
});

it("rejects a parked Cursor launch after the real project becomes client-only", async () => {
  await expect(checkedReadyLaunch(item, "/link")).resolves.toMatchObject({ harness: "cursor" });
  policy.projects = { "/project": { client: true } };
  await expect(checkedReadyLaunch(item, "/link")).rejects.toThrow(/Client projects/);
  const codex = { ...item, launch: { ...item.launch, harness: "codex" as const } };
  await expect(checkedReadyLaunch(codex, "/link")).resolves.toMatchObject({ harness: "codex" });
  await expect(checkedReadyLaunch(codex, "/other")).rejects.toThrow(/client project/);
});

it("rechecks the source, Operator, hidden providers and approval settings", async () => {
  await expect(checkedReadyLaunch(item)).rejects.toThrow(/original/);
  policy.projects = { "/project": { operator: false } };
  await expect(checkedReadyLaunch(item, "/link")).rejects.toThrow(/Operator/);
  policy.projects = {};
  setProjectFullAccess("/link", false);
  await expect(checkedReadyLaunch(item, "/link")).resolves.toMatchObject({
    runtimeMode: "supervised", reveal: false,
  });
  setProjectProviderHidden("/link", "cursor", true);
  await expect(checkedReadyLaunch(item, "/link")).rejects.toThrow(/unavailable/);
});

it("uses the Mono's current projects after the suggesting habit has ended", async () => {
  const mono = createMono([item.project]);
  const parked = {
    ...item,
    from: "finished-habit",
    fromMonoId: mono.id,
    launch: { ...item.launch, sessionPatch: undefined },
  };
  await expect(checkedReadyLaunch(parked)).resolves.toMatchObject({ cwd: item.project });
  removeMonoProject(mono.id, item.project);
  await expect(checkedReadyLaunch(parked)).rejects.toThrow(/no longer has access/);
});
