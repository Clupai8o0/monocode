import { act, StrictMode, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";

export function testTable(Game: ComponentType<{ active: boolean }>) {
  const panel = document.createElement("div");
  panel.setAttribute("role", "tabpanel");
  panel.tabIndex = 0;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("__MONOCODE_TABLE_SEED__", 123);
    vi.useFakeTimers();
    document.body.append(panel);
    root = createRoot(panel);
  });

  afterEach(() => {
    act(() => root.unmount());
    panel.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  function show(active = true) {
    act(() => root.render(<StrictMode><Game active={active} /></StrictMode>));
  }

  function reload(active = true) {
    act(() => root.render(null));
    show(active);
  }

  function key(key: string) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    act(() => { panel.dispatchEvent(event); });
    return event.defaultPrevented;
  }

  function difficulty(mode: string) {
    const select = panel.querySelector("select")!;
    select.value = mode;
    act(() => { select.dispatchEvent(new Event("change", { bubbles: true })); });
  }

  function tick(ms = 2000) {
    act(() => { vi.advanceTimersByTime(ms); });
  }

  function measure(width: number, height: number) {
    vi.stubGlobal("ResizeObserver", class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) {
        Object.defineProperties(element, {
          clientWidth: { value: width, configurable: true },
          clientHeight: { value: height, configurable: true },
        });
        this.callback([{ contentRect: new DOMRect(0, 0, width, height) } as ResizeObserverEntry], this);
      }
      unobserve() {}
      disconnect() {}
    });
  }

  return { panel, show, reload, key, difficulty, tick, measure };
}
