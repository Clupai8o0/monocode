// @vitest-environment happy-dom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { savePowerMode } from "../../power/model/powerMode";
import { listElsewhere } from "../data/elsewhereApi";
import type { ElsewhereList } from "./types";
import { useElsewhere } from "./useElsewhere";

vi.mock("../data/elsewhereApi", () => ({ listElsewhere: vi.fn() }));
const list = vi.mocked(listElsewhere);
const good: ElsewhereList = {
  sessions: [{
    id: "external", projectId: "/p", cwd: "/p", agent: "agy", state: "idle", hasTranscript: false,
  }],
  tookMs: 7,
};

let view: ReturnType<typeof useElsewhere>;
let root: Root;
function Consumer({ cwd, ids, enabled }: { cwd: string; ids: string[]; enabled: boolean }) {
  view = useElsewhere(cwd, ids, enabled);
  return null;
}

function render(cwd = "/p", ids: string[] = [], enabled = true) {
  return act(async () => {
    root.render(createElement(StrictMode, null, createElement(Consumer, { cwd, ids, enabled })));
  });
}

function advance(ms: number) {
  return act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

function hide(hidden: boolean) {
  return act(async () => {
    Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => {});
  savePowerMode("never");
  root = createRoot(document.createElement("div"));
  list.mockReset().mockResolvedValue(good);
});

afterEach(() => {
  act(() => root.unmount());
  delete (document as { hidden?: boolean }).hidden;
  savePowerMode("never");
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("lists only this project against all known local roots with the current own ids", async () => {
  localStorage.setItem("monocode.projectRailPinned", JSON.stringify(["/p/sub", "~", "remote://a/b"]));
  await render("/p", ["mine"]);
  await render("/p", ["mine"]);
  expect(list).toHaveBeenCalledTimes(1);
  const projects = [{ projectId: "/p", cwd: "/p" }, { projectId: "/p/sub", cwd: "/p/sub" }];
  expect(list).toHaveBeenCalledWith(projects, ["/p"], ["mine"]);
  await render("/p", ["mine", "new"]);
  expect(list).toHaveBeenLastCalledWith(projects, ["/p"], ["mine", "new"]);
});

it("polls every 4 s, switching to 16 s when saving power", async () => {
  await render();
  await advance(3999);
  expect(list).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(list).toHaveBeenCalledTimes(2);
  savePowerMode("always");
  await advance(15999);
  expect(list).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(list).toHaveBeenCalledTimes(3);
});

it("skips hidden mounts and ticks and lists immediately on each return", async () => {
  await hide(true);
  await render();
  await advance(8100);
  expect(list).not.toHaveBeenCalled();
  await hide(false);
  expect(list).toHaveBeenCalledTimes(1);
  await hide(true);
  await advance(9000);
  expect(list).toHaveBeenCalledTimes(1);
  await hide(false);
  expect(list).toHaveBeenCalledTimes(2);
});

it("serializes slow calls and discards a stale answer after switching projects", async () => {
  let finish!: (value: ElsewhereList) => void;
  list.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  list.mockResolvedValue({ sessions: [], tookMs: 9 });
  await render();
  await advance(9000);
  await hide(true);
  await hide(false);
  await render("/next");
  expect(list).toHaveBeenCalledTimes(1);
  await act(async () => finish(good));
  expect(list).toHaveBeenCalledTimes(2);
  expect(list.mock.lastCall?.[1]).toEqual(["/next"]);
  expect(view).toEqual({ rows: [], tookMs: 9 });
});

it("keeps the last good rows and timing on error, then recovers", async () => {
  await render();
  list.mockRejectedValueOnce("busy");
  await advance(4000);
  expect(view).toEqual({ rows: good.sessions, tookMs: 7 });
  list.mockResolvedValueOnce({ sessions: [], tookMs: 5 });
  await advance(4000);
  expect(view).toEqual({ rows: [], tookMs: 5 });
});

it("stops and clears the view when disabled, remote or at home", async () => {
  await render();
  expect(view.rows).toHaveLength(1);
  await render("/p", [], false);
  expect(view.rows).toEqual([]);
  await advance(8000);
  for (const path of ["remote://host/p", "~"]) {
    await render(path);
    await advance(8000);
    await hide(false);
    expect(view.rows).toEqual([]);
  }
  expect(list).toHaveBeenCalledTimes(1);
});
