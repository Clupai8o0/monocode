// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentJob } from "../model/session";
import { JOB_STOP_RETRY_MS, JobsStrip } from "./JobsStrip";

const START = new Date("2026-12-05T10:00:00Z").getTime();

let container: HTMLDivElement;
let root: Root;

function render(jobs: AgentJob[] | undefined, onStopJob?: (id: string) => void) {
  act(() => root.render(createElement(JobsStrip, { jobs, onStopJob })));
}

function rows(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>("[data-job-row]")];
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(START);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const shell: AgentJob = {
  id: "task-1",
  description: "sleep 240",
  kind: "shell",
  startedAt: START - 12_000,
};
const agent: AgentJob = {
  id: "task-2",
  description: "Review the diff",
  kind: "agent",
  startedAt: START - 185_000,
};

describe("JobsStrip", () => {
  it("renders nothing without jobs", () => {
    render(undefined);
    expect(container.innerHTML).toBe("");
    render([]);
    expect(container.innerHTML).toBe("");
  });

  it("lists each job with its kind, description and elapsed time", () => {
    render([shell, agent], vi.fn());
    const section = container.querySelector("section")!;
    expect(section.getAttribute("aria-label")).toBe("Running in background");
    expect(section.textContent).toContain("Running in background");
    expect(section.textContent).toContain("2");

    const [first, second] = rows();
    expect(first.textContent).toContain("sleep 240");
    expect(first.querySelector("[data-job-elapsed]")!.textContent).toBe("12s");
    expect(first.querySelector('[aria-label="Shell"]')).not.toBeNull();
    expect(second.textContent).toContain("Review the diff");
    expect(second.querySelector("[data-job-elapsed]")!.textContent).toBe(
      "3m 05s",
    );
    expect(second.querySelector('[aria-label="Agent"]')).not.toBeNull();
  });

  it("ticks the elapsed time while mounted", () => {
    render([shell], vi.fn());
    const elapsed = () =>
      container.querySelector("[data-job-elapsed]")!.textContent;
    expect(elapsed()).toBe("12s");
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(elapsed()).toBe("13s");
    act(() => {
      vi.advanceTimersByTime(48_000);
    });
    expect(elapsed()).toBe("1m 01s");
  });

  it("stops one job, shows Stopping… until it leaves the list", () => {
    const onStopJob = vi.fn();
    render([shell, agent], onStopJob);
    const stop = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Stop sleep 240"]',
    )!;
    expect(stop.textContent).toBe("Stop");
    act(() => stop.click());
    expect(onStopJob).toHaveBeenCalledTimes(1);
    expect(onStopJob).toHaveBeenCalledWith("task-1");
    expect(stop.disabled).toBe(true);
    expect(stop.textContent).toBe("Stopping…");

    // Other rows are untouched.
    const other = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Stop Review the diff"]',
    )!;
    expect(other.disabled).toBe(false);

    // A second click on a disabled button does nothing.
    act(() => stop.click());
    expect(onStopJob).toHaveBeenCalledTimes(1);

    // Same list again (a new array from the provider): still stopping.
    render([{ ...shell }, agent], onStopJob);
    expect(
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Stop sleep 240"]',
      )!.textContent,
    ).toBe("Stopping…");

    // The job leaves the list.
    render([agent], onStopJob);
    expect(rows().map((row) => row.dataset.jobRow)).toEqual(["task-2"]);
    expect(container.textContent).not.toContain("Stopping…");

    // A job with that id later is a fresh one.
    render([shell, agent], onStopJob);
    expect(
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Stop sleep 240"]',
      )!.textContent,
    ).toBe("Stop");
  });

  it("offers Stop again when the job outlives a stop by 10 s", () => {
    const onStopJob = vi.fn();
    render([shell], onStopJob);
    const stop = () =>
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Stop sleep 240"]',
      )!;
    act(() => stop().click());
    act(() => {
      vi.advanceTimersByTime(JOB_STOP_RETRY_MS - 1_000);
    });
    expect(stop().textContent).toBe("Stopping…");
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(stop().disabled).toBe(false);
    expect(stop().textContent).toBe("Stop");
    act(() => stop().click());
    expect(onStopJob).toHaveBeenCalledTimes(2);
  });

  it("hides Stop when it cannot stop jobs", () => {
    render([shell]);
    expect(rows()).toHaveLength(1);
    expect(container.querySelector("button")).toBeNull();
  });

  it("disappears when the last job ends", () => {
    render([shell], vi.fn());
    expect(rows()).toHaveLength(1);
    render([], vi.fn());
    expect(container.innerHTML).toBe("");
  });
});
