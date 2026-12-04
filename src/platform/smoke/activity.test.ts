// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { sampleActivity } from "./activity";

afterEach(() => {
  vi.useRealTimers();
});

describe("sampleActivity", () => {
  it("counts timer fires and frames inside the window, then restores the globals", async () => {
    const rawTimeout = window.setTimeout;
    const rawRaf = window.requestAnimationFrame;
    const sample = sampleActivity(200);
    let ran = 0;
    window.setTimeout(() => {
      ran += 1;
    }, 10);
    const id = window.setInterval(() => {
      ran += 1;
    }, 40);
    window.requestAnimationFrame(() => {
      ran += 1;
    });
    const result = await sample;
    window.clearInterval(id);
    expect(ran).toBeGreaterThanOrEqual(3);
    expect(result.timers).toBeGreaterThanOrEqual(3);
    expect(result.frames).toBe(1);
    expect(result.timersByDelay["10"]).toBe(1);
    expect(window.setTimeout).toBe(rawTimeout);
    expect(window.requestAnimationFrame).toBe(rawRaf);
  });

  it("counts nothing on an idle page", async () => {
    const result = await sampleActivity(50);
    expect(result).toEqual({
      frames: 0,
      timers: 0,
      animations: 0,
      timersByDelay: {},
    });
  });
});
