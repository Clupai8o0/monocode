import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_OPERATOR_POLICY,
  type OperatorPolicy,
} from "../model/operatorPolicy";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  vi.mocked(invoke).mockReset();
});

describe("operator policy store", () => {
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
});
