// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { createMono, removeMonoProject } from "../../monos/model/mono";
import { setProjectFullAccess, setProjectProviderHidden } from "../../sessions/model/projectProviders";
import { checkedReadyLaunch } from "./readyStart";
import type { ReadyItem } from "./types";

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
