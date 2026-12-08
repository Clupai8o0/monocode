// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OperatorPolicy } from "../model/operatorPolicy";
import { saveOperatorPolicy } from "../data/operatorPolicyStore";
import { useOperatorPolicy, type OperatorPolicyState } from "./useOperatorPolicy";

const store = vi.hoisted(() => ({
  policy: null as OperatorPolicy | null,
  listeners: new Set<() => void>(),
}));

vi.mock("../data/operatorPolicyStore", () => ({
  loadOperatorPolicy: vi.fn(async () => store.policy),
  saveOperatorPolicy: vi.fn(async () => undefined),
  subscribeOperatorPolicy: (listener: () => void) => {
    store.listeners.add(listener);
    return () => {
      store.listeners.delete(listener);
    };
  },
}));

const FIRST: OperatorPolicy = { version: 1, clientFolders: [], projects: {} };
const SECOND: OperatorPolicy = {
  version: 1,
  clientFolders: ["/Users/me/clients"],
  projects: {},
};

let container: HTMLDivElement;
let root: Root;
let state: OperatorPolicyState;

function Probe() {
  state = useOperatorPolicy();
  return null;
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  store.policy = FIRST;
  store.listeners.clear();
  container = document.createElement("div");
  root = createRoot(container);
  await act(async () => root.render(createElement(Probe)));
  await flush();
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("loads the policy and re-reads it when the store announces a change", async () => {
  expect(state.policy).toBe(FIRST);
  store.policy = SECOND;
  await act(async () => {
    for (const listener of store.listeners) {
      listener();
    }
  });
  await flush();
  expect(state.policy).toBe(SECOND);
});

it("keeps the last good policy and exposes the error when a save fails", async () => {
  vi.mocked(saveOperatorPolicy).mockRejectedValueOnce(new Error("disk full"));
  let rejected: unknown;
  await act(async () => {
    await state.save(SECOND).catch((error: unknown) => {
      rejected = error;
    });
  });
  expect(rejected).toBeInstanceOf(Error);
  expect(state.policy).toBe(FIRST);
  expect(state.error).toBe("disk full");
});

it("takes the saved policy and clears the error", async () => {
  await act(async () => state.save(SECOND));
  expect(state.policy).toBe(SECOND);
  expect(state.error).toBeNull();
});
