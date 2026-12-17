// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MAX_MODELS, saveCatalog } from "../../sessions/model/catalogCache";
import { hydrateCachedCatalogs, resetHarnessModelOverlays, resolveModel, setHarnessModels } from "../../sessions/model/models";
import { createMono, removeMonoProject } from "../../monos/model/mono";
import { setProjectFullAccess, setProjectProviderHidden } from "../../sessions/model/projectProviders";
import { __resetReadyCache, addReadyItem, markReadyStarted, readyItems } from "./readyList";
import { checkedReadyLaunch, readySessionId, setReadyStarter, startReadyItems } from "./readyStart";
import type { ReadyItem } from "./types";

const trees = vi.hoisted(() => vi.fn());
vi.mock("../../source-control/model/worktrees", () => ({ listWorktrees: trees }));
const policy = vi.hoisted(() => ({ projects: {} as Record<string, object> }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args?: { path: string }) =>
    name === "operator_policy_load" ? JSON.stringify(policy)
      : args?.path === "/link" ? "/project" : args?.path,
}));
const available = vi.hoisted(() => vi.fn());
const probe = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("../../../integrations/harness/core/registry", () => ({ refreshHarnessCatalogs: refresh }));
vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: available,
  probeHarnessAvailability: probe,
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
  __resetReadyCache();
  available.mockReset().mockReturnValue(true);
  probe.mockReset().mockResolvedValue(undefined);
  refresh.mockReset().mockResolvedValue(undefined);
  trees.mockReset();
});
afterEach(resetHarnessModelOverlays);

it.each([
  ["claude:opus-5-5", "claude-opus-5-5"],
  ["claude:opus-5-6", "claude-opus-5-6"],
  ["claude:opus-5-6", "opus-5-6"],
  ["claude:sonnet-5", "claude-opus-5-5"],
  ["claude:sonnet", "claude-opus-5-5"],
])("keeps %s when the only live entry is an alias for %s", async (model, aliasTarget) => {
  setHarnessModels("claude", [
    { harness: "claude", id: "claude:opus", name: "Opus", nativeId: "opus", aliasTarget },
  ]);
  const saved = { ...item, launch: { ...item.launch, harness: "claude" as const, model } };
  expect(resolveModel("claude", model).id).toBe(model);
  await expect(checkedReadyLaunch(saved, "/link")).resolves.toMatchObject({ model });
  expect(refresh).not.toHaveBeenCalled();
});

it("does not treat a reconstructed but unlisted version as supported", async () => {
  setHarnessModels("claude", [
    { harness: "claude", id: "claude:opus", name: "Opus", nativeId: "opus", aliasTarget: "claude-opus-5-5" },
  ]);
  const saved = { ...item, launch: { ...item.launch, harness: "claude" as const, model: "claude:opus-99" } };
  await expect(checkedReadyLaunch(saved, "/link")).rejects.toThrow(/model/i);
  expect(refresh).toHaveBeenCalledWith(["claude"]);
});

it("refreshes and rejects a bundled OpenCode model missing from the live catalog", async () => {
  const model = "opencode:glm-5";
  const saved = { ...item, launch: { ...item.launch, harness: "opencode" as const, model } };
  await expect(checkedReadyLaunch(saved, "/link")).resolves.toMatchObject({ model });
  expect(refresh).not.toHaveBeenCalled();
  setHarnessModels("opencode", [
    { harness: "opencode", id: "opencode:example/current", name: "Current" },
  ]);
  await expect(checkedReadyLaunch(saved, "/link")).rejects.toThrow(/model is unavailable/i);
  expect(refresh).toHaveBeenCalledWith(["opencode"]);
});

it("loads the exact restored OpenCode model beyond the cached prefix or refuses to start", async () => {
  const catalog = Array.from({ length: MAX_MODELS + 1 }, (_, i) => ({
    harness: "opencode" as const, id: `opencode:example/model-${i}`, name: `Model ${i}`,
  }));
  const model = catalog[MAX_MODELS].id;
  saveCatalog("opencode", catalog);
  hydrateCachedCatalogs();
  addReadyItem({ ...item, launch: { ...item.launch, harness: "opencode", model } });
  __resetReadyCache();
  const [restored] = readyItems(item.project);
  expect(resolveModel("opencode", model).id).not.toBe(model);
  await expect(checkedReadyLaunch(restored, "/link")).rejects.toThrow(/model/i);
  refresh.mockImplementationOnce(async () => {
    await Promise.resolve();
    setHarnessModels("opencode", catalog);
  });
  const launch = await checkedReadyLaunch(restored, "/link");
  expect(refresh).toHaveBeenCalledWith(["opencode"]);
  expect(resolveModel(launch.harness, launch.model).id).toBe(model);
});

it("waits for provider discovery when starting three restored Claude suggestions", async () => {
  for (const n of [1, 2, 3]) {
    addReadyItem({
      ...item, id: `ready-lead-${n}`, title: `Piece ${n}`,
      launch: { ...item.launch, harness: "claude", model: "claude:sonnet-5" },
    });
  }
  __resetReadyCache();
  available.mockReturnValue(false);
  probe.mockImplementationOnce(async () => {
    // The policy lookup can finish before the first binary check does.
    await new Promise((resolve) => setTimeout(resolve, 0));
    available.mockImplementation((id: string) => id === "claude");
  });
  setReadyStarter(async (row) => {
    await checkedReadyLaunch(row, "/link");
    const id = readySessionId(row);
    markReadyStarted(row.id, id, Date.now());
    return id;
  });
  try {
    const result = await startReadyItems(readyItems("/link"));
    expect(result.failed).toEqual([]);
    __resetReadyCache();
    expect(readyItems("/link").filter((row) => row.startedAt).map((row) => row.sessionId))
      .toEqual(["app-lead-1", "app-lead-2", "app-lead-3"]);
  } finally {
    setReadyStarter(null);
  }
});

it("still rejects a provider missing after discovery", async () => {
  available.mockReturnValue(false);
  await expect(checkedReadyLaunch(item, "/link")).rejects.toThrow(/unavailable/);
  expect(probe).toHaveBeenCalled();
});

it("does not re-probe every CLI when the provider is already known", async () => {
  await checkedReadyLaunch(item, "/link");
  expect(probe).not.toHaveBeenCalled();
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
