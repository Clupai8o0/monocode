// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLearnSettings } from "../../model/learnSettings";
import { LEARN_SETTINGS_DEFAULT, type Hat } from "../../model/types";
import { LearnRoom } from "../LearnRoom";
import { PixelSprite, type SpriteName } from "../PixelSprite";
import { Buddy, CompanionPeek } from "./Buddy";

vi.mock("../../model/learnSettings", () => ({ useLearnSettings: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
let media: EventTarget & { matches: boolean };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => media);
  vi.mocked(useLearnSettings).mockReturnValue(LEARN_SETTINGS_DEFAULT);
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

function bubble()
{
  return container.querySelector('[role="status"]');
}

function advance(ms: number)
{
  act(() => { vi.advanceTimersByTime(ms); });
}

describe("Buddy", () => {
  it("waits, types a line by code point, and finishes the live announcement", () => {
    act(() => root.render(<Buddy say="Hi🌱" sayDelayMs={400} />));
    advance(399);
    expect(bubble()?.textContent).toBe("");
    advance(1);
    expect(bubble()?.textContent).toBe("H");
    expect(bubble()?.getAttribute("aria-busy")).toBe("true");
    advance(70);
    expect(bubble()?.textContent).toBe("Hi🌱");
    expect(bubble()?.getAttribute("aria-busy")).toBe("false");
    act(() => root.render(<Buddy say="Bye" sayDelayMs={10} />));
    expect(bubble()?.textContent).toBe("");
    advance(10);
    expect(bubble()?.textContent).toBe("B");
  });

  it("shows the full line immediately with reduced motion and ignores pet clicks", () => {
    media.matches = true;
    act(() => root.render(<Buddy say="Hello" sayDelayMs={900} peek side="left" className="friend" />));
    expect(container.querySelector(".friend")?.getAttribute("data-side")).toBe("left");
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(bubble()?.textContent).toBe("Hello");
    act(() => { container.querySelector("svg")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(container.querySelector(".learn-heart")).toBeNull();
  });

  it("stops typing and following the pointer if motion is turned off", () => {
    act(() => root.render(<Buddy say="Hello" sayDelayMs={500} />));
    const eye = () => container.querySelector(".learn-eye")?.parentElement?.parentElement?.getAttribute("transform");
    const start = eye();
    act(() => { window.dispatchEvent(new PointerEvent("pointermove", { clientX: 500 })); });
    advance(40);
    expect(eye()).not.toBe(start);
    media.matches = true;
    act(() => { media.dispatchEvent(new Event("change")); });
    expect(eye()).toBe(start);
    expect(bubble()?.textContent).toBe("Hello");
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["smooth", "pixel"] as const)("pats the %s buddy, then restores its mood", (look) => {
    act(() => root.render(<Buddy look={look} mood="think" />));
    const svg = container.querySelector("svg")!;
    act(() => { svg.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(svg.querySelectorAll(".learn-heart")).toHaveLength(2);
    expect(svg.querySelector('[fill="#f2c39b"]')).toBeTruthy();
    advance(120);
    expect(svg.querySelector('[fill="#ff79b8"]')).toBeTruthy();
    advance(780);
    expect(svg.querySelector(".learn-heart")).toBeNull();
    expect(svg.querySelector('[fill="#f2c39b"]')).toBeNull();
    expect(svg.querySelectorAll(".learn-eye, .learn-pixel-eye")).toHaveLength(2);
  });

  it("snaps the eyes, smile, glints, blush and rim to the reference grid", () => {
    media.matches = true;
    act(() => root.render(<Buddy look="pixel" size={60} mood="happy" />));
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("viewBox")).toBe("0 0 36 38");
    expect(svg.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(svg.parentElement?.style.width).toBe("60px");
    expect(svg.querySelector('[fill="#4da3ff"]')?.getAttribute("d")).toContain("M18 26");
    expect(svg.querySelector('[fill="#4da3ff"]')?.getAttribute("d")).toContain("M18 38");
    expect(svg.querySelector('[fill="#2f7cd9"]')?.getAttribute("d")).toContain("M32 37");
    expect(svg.querySelector('[fill="#9ccdff"]')?.getAttribute("d")).toContain("M10 31");
    const eyes = [...svg.querySelectorAll(".learn-pixel-eye")];
    expect(eyes.map((eye) => eye.parentElement?.getAttribute("transform"))).toEqual([
      "translate(13 31)", "translate(22 31)",
    ]);
    expect(svg.querySelectorAll('rect[width="2"][height="3"]')).toHaveLength(2);
    expect(svg.querySelectorAll('rect[fill="#ffffff"][width="1"]')).toHaveLength(2);
    expect(svg.querySelectorAll('rect[fill="#c99be8"][width="3"]')).toHaveLength(2);
    expect(svg.querySelector('path[transform="translate(18 31)"]')?.getAttribute("d")).toContain("M-1 3h3");
    act(() => root.render(<Buddy look="pixel" mood="idle" />));
    expect(svg.querySelector('[fill="#c99be8"]')).toBeNull();
    expect(svg.querySelector('path[transform="translate(18 31)"]')?.getAttribute("d")).toBe("M-1 2h3v1h-3Z");
  });

  it("preserves the blink animation across changes of gaze", () => {
    act(() => root.render(<Buddy look="pixel" />));
    const eye = container.querySelector(".learn-pixel-eye")!;
    const before = eye.parentElement?.getAttribute("transform");
    advance(1600);
    expect(container.querySelector(".learn-pixel-eye")).toBe(eye);
    expect(eye.parentElement?.getAttribute("transform")).not.toBe(before);
  });

  it("suspends glances and pointer tracking in a hidden app tab", () => {
    let setVisible: (visible: boolean) => void;
    const disconnect = vi.fn();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void)
      {
        setVisible = (isIntersecting) => callback([{ isIntersecting }]);
      }
      observe() {}
      disconnect = disconnect;
    });
    act(() => root.render(<Buddy look="pixel" />));
    act(() => setVisible(false));
    act(() => { window.dispatchEvent(new PointerEvent("pointermove", { clientX: 500 })); });
    expect(vi.getTimerCount()).toBe(0);
    act(() => setVisible(true));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    act(() => root.render(null));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["santa", "#e5484d"], ["shades", "#141414"], ["beanie", "#e8c547"],
    ["flower", "#ff9ecf"], ["pumpkin", "#4f8a3c"], ["leaf", "#f08a3c"],
  ] satisfies [Hat, string][])("draws %s in both styles", (hat, color) => {
    act(() => root.render(<><Buddy hat={hat} /><Buddy look="pixel" hat={hat} /></>));
    for (const svg of container.querySelectorAll("svg")) {
      expect(svg.querySelector(`[fill="${color}"], [stroke="${color}"]`)).toBeTruthy();
    }
  });
});

describe("CompanionPeek", () => {
  it("renders nothing when off", () => {
    vi.mocked(useLearnSettings).mockReturnValue({ ...LEARN_SETTINGS_DEFAULT, companion: false });
    act(() => root.render(<CompanionPeek lines={["Hello"]} />));
    expect(container.childNodes).toHaveLength(0);
  });

  it("keeps quiet and follows the look and seasonal settings", () => {
    vi.setSystemTime(new Date(2026, 11, 20));
    const quiet = { ...LEARN_SETTINGS_DEFAULT, talk: "quiet", companionStyle: "pixel" } as const;
    vi.mocked(useLearnSettings).mockReturnValue(quiet);
    act(() => root.render(<CompanionPeek lines={["Hello"]} />));
    expect(container.querySelector('[data-side="right"] svg.learn-pixel')).toBeTruthy();
    expect(container.querySelector('[fill="#e5484d"]')).toBeTruthy();
    expect(bubble()).toBeNull();
    vi.mocked(useLearnSettings).mockReturnValue({ ...quiet, seasonal: false });
    act(() => root.render(<CompanionPeek lines={["Hello"]} />));
    expect(container.querySelector('[fill="#e5484d"]')).toBeNull();
  });

  it("keeps one line per mount in often mode and handles empty candidates", () => {
    media.matches = true;
    vi.mocked(useLearnSettings).mockReturnValue({ ...LEARN_SETTINGS_DEFAULT, talk: "often" });
    act(() => root.render(<CompanionPeek lines={["A", "B"]} />));
    const chosen = bubble()?.textContent;
    expect(["A", "B"]).toContain(chosen);
    advance(8000);
    act(() => root.render(<CompanionPeek lines={["A", "B"]} />));
    expect(bubble()?.textContent).toBe(chosen);
    act(() => root.render(<CompanionPeek lines={[]} />));
    expect(bubble()).toBeNull();
  });

  it("speaks every other mount in sometimes mode, once per Strict Mode mount for six seconds", () => {
    media.matches = true;
    const mount = (key: number) => act(() => {
      root.render(<StrictMode><CompanionPeek key={key} lines={["Hello"]} /></StrictMode>);
    });
    mount(1);
    expect(bubble()?.textContent).toBe("Hello");
    advance(6000);
    expect(bubble()).toBeNull();
    mount(2);
    expect(bubble()).toBeNull();
    media.matches = false;
    act(() => root.render(<CompanionPeek key={3} lines={["Hello"]} sayDelayMs={7500} />));
    advance(7500);
    expect(bubble()?.textContent).toBe("H");
    advance(5999);
    expect(bubble()?.textContent).toBe("Hello");
    advance(1);
    expect(bubble()).toBeNull();
  });
});

describe("study art", () => {
  it("renders the room as a decorative, edge-aligned SVG", () => {
    act(() => root.render(<LearnRoom className="scene" />));
    const scene = container.querySelector(".scene")!;
    expect(scene.getAttribute("aria-hidden")).toBe("true");
    expect(scene.querySelector("svg")?.getAttribute("preserveAspectRatio")).toBe("xMaxYMax slice");
    expect(scene.querySelector(".learn-coach")).toBeTruthy();
    expect(scene.querySelectorAll(".learn-snow")).toHaveLength(7);
    expect(scene.querySelector(".learn-page")).toBeTruthy();
    expect(scene.querySelector(".learn-turn")).toBeTruthy();
  });

  it.each(["a", "b", "c", "d", "e", "tower", "bolt", "snake", "grid"] satisfies SpriteName[])(
    "renders %s at the requested scale and color", (name) => {
      act(() => root.render(<PixelSprite name={name} px={4} color="currentColor" className="game" />));
      const sprite = container.querySelector("svg.game")!;
      expect(sprite.getAttribute("width")).toBe("32");
      expect(sprite.getAttribute("height")).toBe("32");
      expect(sprite.getAttribute("viewBox")).toBe("0 0 8 8");
      expect(sprite.getAttribute("shape-rendering")).toBe("crispEdges");
      expect(sprite.querySelector('[fill="currentColor"]')).toBeTruthy();
      expect(sprite.querySelectorAll('[fill="#f43f5e"]')).toHaveLength(name === "snake" ? 1 : 0);
    },
  );
});
