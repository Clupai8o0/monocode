import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_OPERATOR_POLICY,
  type OperatorPolicy,
} from "../model/operatorPolicy";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const events = vi.hoisted(() => ({
  handlers: new Map<string, () => void>(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: () => void) => {
    events.handlers.set(name, handler);
    return () => events.handlers.delete(name);
  }),
}));

beforeEach(() => {
  vi.resetModules();
  vi.mocked(invoke).mockReset();
  events.handlers.clear();
});

describe("operator policy store", () => {
  it("publishes the saved routing settings for synchronous account picks", async () => {
    vi.mocked(invoke).mockResolvedValue(null);
    const { saveOperatorPolicy, cachedRoutingSettings } = await import("./operatorPolicyStore");
    const routing = { ...cachedRoutingSettings(), pace: false, reserve: {} };
    await saveOperatorPolicy({ ...EMPTY_OPERATOR_POLICY, routing });
    expect(JSON.parse((vi.mocked(invoke).mock.calls[0][1] as { text: string }).text).routing).toEqual(routing);
    expect(cachedRoutingSettings()).toEqual(routing);
  });

  it("checks a handoff at the real project and resolves client folder aliases", async () => {
    const real: Record<string, string> = {
      "/shortcut": "/work/client/app",
      "/customers": "/work/client",
    };
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "operator_policy_load") {
        return JSON.stringify({ clientFolders: ["/customers"] });
      }
      const { path } = args as { path: string };
      return real[path] ?? path;
    });
    const { loadProjectAccess } = await import("./operatorPolicyStore");
    expect((await loadProjectAccess("/shortcut")).client).toBe(true);
    expect((await loadProjectAccess("/work/personal", undefined, "/shortcut")).client).toBe(true);
    expect((await loadProjectAccess("/work/personal", undefined, "/customers/tree")).client).toBe(true);
    expect((await loadProjectAccess("/work/personal")).client).toBe(false);
  });

  it("rechecks both projects on handback even if the launch was allowed", async () => {
    let projects: OperatorPolicy["projects"] = {};
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === "operator_policy_load") return JSON.stringify({ projects });
      const { path } = args as { path: string };
      return path === "/alias" ? "/worker" : path;
    });
    const { loadProjectAccess } = await import("./operatorPolicyStore");
    const check = () => loadProjectAccess("/alias", "/lead");
    expect((await check()).denial).toBeNull();
    projects = { "/worker": { client: true } };
    expect((await check()).denial?.code).toBe("target-client");
    expect((await loadProjectAccess("/alias", "/alias")).denial).toBeNull();
    projects = { "/lead": { operator: false } };
    expect((await check()).denial?.code).toBe("source-off");
  });

  it("runs policy verification and forwards aborts to Rust", async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementation((name) => name === "operator_verify_run"
      ? new Promise((resolve) => { finish = resolve; })
      : Promise.resolve(undefined) as never);
    const { runVerify } = await import("./operatorPolicyStore");
    const abort = new AbortController();
    const pending = runVerify("/project", "/checkout", "run-1", abort.signal);
    expect(invoke).toHaveBeenCalledWith("operator_verify_run", { project: "/project", cwd: "/checkout", runId: "run-1" });
    abort.abort();
    expect(invoke).toHaveBeenCalledWith("operator_verify_cancel", { runId: "run-1" });
    finish({ exitCode: 0, output: "late", timedOut: false, ms: 2 });
    await expect(pending).rejects.toThrow();
  });

  it("redacts the full native output before limiting the saved tail", async () => {
    const output = "TOKEN=fixture-boundary\n" + "x".repeat(7983);
    vi.mocked(invoke).mockResolvedValue({ output, exitCode: 0, timedOut: false, ms: 1 });
    const { runVerify } = await import("./operatorPolicyStore");
    const result = await runVerify("/project", "/tree", "run", new AbortController().signal);
    expect(result.output.includes("fixture-boundary")).toBe(false);
    expect(result.output).toHaveLength(8000);
  });

  it("returns verify results and removes the abort listener when finished", async () => {
    const result = { exitCode: 0, output: "pass", timedOut: false, ms: 2 };
    vi.mocked(invoke).mockResolvedValue(result);
    const { runVerify } = await import("./operatorPolicyStore");
    const abort = new AbortController();
    expect(await runVerify("/project", "/checkout", "run-2", abort.signal)).toEqual(result);
    abort.abort();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("does not start verification if already aborted", async () => {
    const { runVerify } = await import("./operatorPolicyStore");
    const abort = new AbortController();
    abort.abort();
    await expect(runVerify("/project", "/checkout", "run-3", abort.signal)).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("loads a missing file as the empty policy and caches the result", async () => {
    vi.mocked(invoke).mockResolvedValue(null);
    const { loadOperatorPolicy } = await import("./operatorPolicyStore");
    expect(await loadOperatorPolicy()).toEqual(EMPTY_OPERATOR_POLICY);
    await loadOperatorPolicy();
    expect(invoke).toHaveBeenCalledExactlyOnceWith("operator_policy_load");
  });

  it("parses and normalizes the loaded policy", async () => {
    vi.mocked(invoke).mockResolvedValue(
      JSON.stringify({
        version: 1,
        projects: { "/a/": { client: true, verifyCommand: " npm test " } },
      }),
    );
    const { loadOperatorPolicy } = await import("./operatorPolicyStore");
    expect((await loadOperatorPolicy()).projects).toEqual({
      "/a": { client: true, verifyCommand: "npm test" },
    });
  });

  it.each(["{", '{"version":2}', '{"projects":{"/a":{"client":0}}}'])(
    "propagates bad policy and retries rather than caching it: %s",
    async (text) => {
      vi.mocked(invoke).mockResolvedValueOnce(text).mockResolvedValueOnce(null);
      const { loadOperatorPolicy } = await import("./operatorPolicyStore");
      await expect(loadOperatorPolicy()).rejects.toThrow();
      expect(await loadOperatorPolicy()).toEqual(EMPTY_OPERATOR_POLICY);
    },
  );

  it("propagates load failures and retries", async () => {
    vi.mocked(invoke)
      .mockRejectedValueOnce(new Error("disk failure"))
      .mockResolvedValueOnce(null);
    const { loadOperatorPolicy } = await import("./operatorPolicyStore");
    await expect(loadOperatorPolicy()).rejects.toThrow("disk failure");
    await expect(loadOperatorPolicy()).resolves.toEqual(EMPTY_OPERATOR_POLICY);
  });

  it("persists saves, updates the cache and notifies subscribed listeners", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    const { loadOperatorPolicy, saveOperatorPolicy, subscribeOperatorPolicy } =
      await import("./operatorPolicyStore");
    const listener = vi.fn();
    const unsubscribe = subscribeOperatorPolicy(listener);
    const policy: OperatorPolicy = {
      version: 1,
      clientFolders: ["/client"],
      projects: {},
    };
    await saveOperatorPolicy(policy);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("operator_policy_save", {
      text: JSON.stringify(policy),
    });
    expect(await loadOperatorPolicy()).toEqual(policy);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    await saveOperatorPolicy(EMPTY_OPERATOR_POLICY);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("leaves cache and listeners alone when persistence fails", async () => {
    const { loadOperatorPolicy, saveOperatorPolicy, subscribeOperatorPolicy } =
      await import("./operatorPolicyStore");
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await loadOperatorPolicy();
    const listener = vi.fn();
    subscribeOperatorPolicy(listener);
    vi.mocked(invoke).mockRejectedValueOnce(new Error("read only"));
    await expect(
      saveOperatorPolicy({
        version: 1,
        clientFolders: ["/client"],
        projects: {},
      }),
    ).rejects.toThrow("read only");
    expect(await loadOperatorPolicy()).toEqual(EMPTY_OPERATOR_POLICY);
    expect(listener).not.toHaveBeenCalled();
  });

  it("shares pending loads and keeps a newer save in the cache", async () => {
    let finish!: (value: string | null) => void;
    vi.mocked(invoke)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce(undefined);
    const { loadOperatorPolicy, saveOperatorPolicy } =
      await import("./operatorPolicyStore");
    const first = loadOperatorPolicy();
    const second = loadOperatorPolicy();
    const policy: OperatorPolicy = {
      version: 1,
      clientFolders: ["/client"],
      projects: {},
    };
    await saveOperatorPolicy(policy);
    finish(null);
    await Promise.all([first, second]);
    expect(await loadOperatorPolicy()).toEqual(policy);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("reads the file again on a fresh load and caches the newer copy", async () => {
    const client = JSON.stringify({ version: 1, clientFolders: ["/client"] });
    vi.mocked(invoke).mockResolvedValueOnce(null).mockResolvedValueOnce(client);
    const { loadOperatorPolicy } = await import("./operatorPolicyStore");
    expect(await loadOperatorPolicy()).toEqual(EMPTY_OPERATOR_POLICY);
    expect((await loadOperatorPolicy({ fresh: true })).clientFolders).toEqual([
      "/client",
    ]);
    expect((await loadOperatorPolicy()).clientFolders).toEqual(["/client"]);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("keeps a save over a fresh read that started before it", async () => {
    let finish!: (value: string | null) => void;
    vi.mocked(invoke)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce(undefined);
    const { loadOperatorPolicy, saveOperatorPolicy } =
      await import("./operatorPolicyStore");
    const stale = loadOperatorPolicy({ fresh: true });
    const policy: OperatorPolicy = {
      version: 1,
      clientFolders: ["/client"],
      projects: {},
    };
    await saveOperatorPolicy(policy);
    finish(null);
    await stale;
    expect(await loadOperatorPolicy()).toEqual(policy);
  });

  it("drops the cache and tells listeners when another window saves", async () => {
    const client = JSON.stringify({ version: 1, clientFolders: ["/client"] });
    vi.mocked(invoke).mockResolvedValueOnce(null).mockResolvedValueOnce(client);
    const { loadOperatorPolicy, subscribeOperatorPolicy, OPERATOR_POLICY_CHANGED } =
      await import("./operatorPolicyStore");
    await loadOperatorPolicy();
    const listener = vi.fn();
    subscribeOperatorPolicy(listener);
    await vi.waitFor(() =>
      expect(events.handlers.has(OPERATOR_POLICY_CHANGED)).toBe(true),
    );
    events.handlers.get(OPERATOR_POLICY_CHANGED)!();
    expect(listener).toHaveBeenCalledTimes(1);
    expect((await loadOperatorPolicy()).clientFolders).toEqual(["/client"]);
  });
});
