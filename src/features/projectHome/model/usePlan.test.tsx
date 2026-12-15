// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ fn: vi.fn() }));
const watchers = vi.hoisted(() => ({
  map: new Map<string, () => void>(),
}));

vi.mock("../../../platform/tauri/fs", () => ({
  readTextFileVersioned: (path: string) => reads.fn(path),
  isMissingFileError: (error: unknown) =>
    (error as { missing?: boolean })?.missing === true,
}));
vi.mock("../../../platform/errors/report", () => ({ report: vi.fn() }));
vi.mock("../../files/model/fileWatch", () => ({
  watchFile: (path: string, cb: () => void) => {
    watchers.map.set(path, cb);
    return () => watchers.map.delete(path);
  },
}));

import { usePlan, type PlanState } from "./usePlan";

const table = (name: string) =>
  `# ${name}\n\n| Phase | What | Status |\n|---|---|---|\n| 1 | ${name} | Todo |\n`;

let container: HTMLDivElement;
let root: Root;
let latest: PlanState;

function Probe({ project }: { project: string }) {
  latest = usePlan(project);
  return null;
}

const missing = () => Promise.reject({ missing: true });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
  reads.fn.mockReset();
  watchers.map.clear();
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe("usePlan", () => {
  it("applies only the latest refresh when reads resolve out of order", async () => {
    const pending: Array<(v: { content: string }) => void> = [];
    reads.fn.mockImplementation(
      () => new Promise((resolve) => pending.push(resolve)),
    );
    await act(async () => root.render(<Probe project="/p" />));
    expect(pending).toHaveLength(1);
    await act(async () => {
      pending[0]({ content: table("old") });
    });
    expect(latest.status).toBe("ready");
    const watcher = watchers.map.get("/p/docs/plan.md");
    expect(watcher).toBeDefined();
    await act(async () => watcher!());
    await act(async () => watcher!());
    expect(pending).toHaveLength(3);
    await act(async () => {
      pending[2]({ content: table("new") });
    });
    await act(async () => {
      pending[1]({ content: table("stale") });
    });
    expect(latest.status === "ready" && latest.plan?.title).toBe("new");
  });

  it("watches the candidate files when no plan exists, and picks one up", async () => {
    let exists = false;
    reads.fn.mockImplementation((path: string) =>
      exists && path === "/p/docs/plan.md"
        ? Promise.resolve({ content: table("made") })
        : missing(),
    );
    await act(async () => root.render(<Probe project="/p" />));
    expect(latest.status).toBe("none");
    expect(watchers.map.has("/p/docs/plan.md")).toBe(true);
    exists = true;
    await act(async () => watchers.map.get("/p/docs/plan.md")!());
    expect(latest.status).toBe("ready");
  });
});
