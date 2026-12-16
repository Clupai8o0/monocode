// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfView } from "./PdfView";

type FakePage = {
  cleanup: ReturnType<typeof vi.fn>;
  getViewport: ReturnType<typeof vi.fn>;
  render: ReturnType<typeof vi.fn>;
  streamTextContent: ReturnType<typeof vi.fn>;
};

type FakeDoc = {
  numPages: number;
  getPage: ReturnType<typeof vi.fn>;
};

type FakeTask = {
  promise: Promise<FakeDoc>;
  destroy: ReturnType<typeof vi.fn>;
};

const mocks = vi.hoisted(() => {
  const watchListeners = new Map<string, Set<() => void>>();
  return {
    watchListeners,
    openPathWithDefaultApp: vi.fn(async () => {}),
    readBinaryFile: vi.fn(async () => new Uint8Array([0x25, 0x50, 0x44, 0x46])),
    openPdf: vi.fn(),
    loadPdfJs: vi.fn(),
    watchFile: vi.fn((path: string, onChange: () => void) => {
      let set = watchListeners.get(path);
      if (!set) {
        set = new Set();
        watchListeners.set(path, set);
      }
      set.add(onChange);
      return () => {
        set?.delete(onChange);
      };
    }),
  };
});

vi.mock("../../../platform/tauri/fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/fs")>()),
  openPathWithDefaultApp: mocks.openPathWithDefaultApp,
  readBinaryFile: mocks.readBinaryFile,
}));

vi.mock("../model/fileWatch", () => ({
  watchFile: mocks.watchFile,
}));

vi.mock("../model/pdfDocument", () => ({
  openPdf: mocks.openPdf,
  loadPdfJs: mocks.loadPdfJs,
}));

function createFakePdf(
  numPages = 50,
  sizeForPage: (pageNumber: number) => {
    width: number;
    height: number;
  } = () => ({
    width: 600,
    height: 800,
  }),
): { task: FakeTask; doc: FakeDoc; pages: Map<number, FakePage> } {
  const pages = new Map<number, FakePage>();
  const doc: FakeDoc = {
    numPages,
    getPage: vi.fn(async (pageNumber: number) => {
      let page = pages.get(pageNumber);
      if (!page) {
        const dims = sizeForPage(pageNumber);
        page = {
          cleanup: vi.fn(),
          getViewport: vi.fn(({ scale }: { scale: number }) => ({
            width: dims.width * scale,
            height: dims.height * scale,
            userUnit: 1,
          })),
          render: vi.fn(() => ({
            promise: Promise.resolve(),
            cancel: vi.fn(),
          })),
          streamTextContent: vi.fn(() => ({})),
        };
        pages.set(pageNumber, page);
      }
      return page;
    }),
  };
  const task: FakeTask = {
    promise: Promise.resolve(doc),
    destroy: vi.fn(async () => {}),
  };
  return { task, doc, pages };
}

class FakeResizeObserver {
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }

  observe(target: Element) {
    this.callback(
      [
        {
          target,
          contentRect: { width: 800, height: 600 } as DOMRectReadOnly,
        } as ResizeObserverEntry,
      ],
      this as unknown as ResizeObserver,
    );
  }

  unobserve() {}
  disconnect() {}
}

type ObserverRecord = {
  callback: IntersectionObserverCallback;
  elements: Set<Element>;
  disconnected: boolean;
};

let intersectionObservers: ObserverRecord[] = [];
let intersectingPages = new Set<number>([1]);

class FakeIntersectionObserver {
  private readonly record: ObserverRecord;

  constructor(callback: IntersectionObserverCallback) {
    this.record = { callback, elements: new Set(), disconnected: false };
    intersectionObservers.push(this.record);
  }

  observe(element: Element) {
    this.record.elements.add(element);
    const pageNumber = Number(element.getAttribute("data-pdf-page"));
    const isIntersecting = intersectingPages.has(pageNumber);
    this.record.callback(
      [
        {
          target: element,
          isIntersecting,
        } as IntersectionObserverEntry,
      ],
      this as unknown as IntersectionObserver,
    );
  }

  unobserve(element: Element) {
    this.record.elements.delete(element);
  }

  disconnect() {
    this.record.disconnected = true;
    this.record.elements.clear();
  }
}

function triggerPageIntersection(pageNumber: number, isIntersecting: boolean) {
  if (isIntersecting) {
    intersectingPages.add(pageNumber);
  } else {
    intersectingPages.delete(pageNumber);
  }
  for (const record of intersectionObservers) {
    if (record.disconnected) {
      continue;
    }
    for (const element of record.elements) {
      if (Number(element.getAttribute("data-pdf-page")) === pageNumber) {
        record.callback(
          [
            {
              target: element,
              isIntersecting,
            } as IntersectionObserverEntry,
          ],
          {} as IntersectionObserver,
        );
      }
    }
  }
}

function emitWatchChange(path: string) {
  for (const listener of mocks.watchListeners.get(path) ?? []) {
    listener();
  }
}

let container: HTMLDivElement;
let root: Root;
let currentPdf: ReturnType<typeof createFakePdf>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  intersectionObservers = [];
  intersectingPages = new Set([1]);
  mocks.watchListeners.clear();
  vi.clearAllMocks();

  currentPdf = createFakePdf(50);
  mocks.openPdf.mockImplementation(async () => currentPdf.task);
  mocks.loadPdfJs.mockResolvedValue({
    TextLayer: class FakeTextLayer {
      render = vi.fn(async () => {});
      cancel = vi.fn();
    },
  });

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderViewer(
  path = "/repo/manual.pdf",
  visible = true,
  advanceMs = 100,
) {
  await act(async () => {
    root.render(createElement(PdfView, { path, cwd: "/repo", visible }));
    await Promise.resolve();
  });
  if (advanceMs > 0) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(advanceMs);
    });
  }
}

describe("PdfView", () => {
  it("loads page 1 first, creates 50 placeholders, and skips distant pages", async () => {
    await renderViewer();

    expect(container.querySelector("[data-pdf-view]")).not.toBeNull();
    const placeholders =
      container.querySelectorAll<HTMLElement>("[data-pdf-page]");
    expect(placeholders).toHaveLength(50);
    expect(placeholders[0]?.getAttribute("data-pdf-page")).toBe("1");
    expect(placeholders[49]?.getAttribute("data-pdf-page")).toBe("50");

    const requestedPages = currentPdf.doc.getPage.mock.calls.map(
      (call) => call[0],
    );
    expect(requestedPages).toContain(1);
    expect(requestedPages).not.toContain(40);

    expect(placeholders[0]?.getAttribute("data-pdf-rendered")).toBe("true");
    expect(placeholders[39]?.getAttribute("data-pdf-rendered")).toBeNull();
    expect(container.textContent).toContain("1 / 50");
    expect(container.textContent).toContain("Open externally");
  });

  it("releases offscreen page data and redraws on return", async () => {
    await renderViewer();
    const page = currentPdf.pages.get(1)!;
    expect(page.cleanup).not.toHaveBeenCalled();

    act(() => triggerPageIntersection(1, false));
    expect(page.cleanup).toHaveBeenCalledOnce();
    expect(container.querySelector("canvas")?.width).toBe(0);

    act(() => triggerPageIntersection(1, true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(page.render).toHaveBeenCalledTimes(2);
    await renderViewer("/repo/manual.pdf", false);
    expect(page.cleanup).toHaveBeenCalledTimes(2);
  });

  it("claims zoom shortcuts only while visible and hovered", async () => {
    await renderViewer();
    const view = container.querySelector("[data-pdf-view]")!;
    const marker = () => document.querySelector("[data-image-zoom]");
    expect(marker()).toBeNull();
    act(() => {
      view.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    expect(marker()).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "+", metaKey: true }));
    });
    expect(container.querySelector('[title="Fit width"]')?.textContent).toBe("125%");
    await renderViewer("/repo/manual.pdf", false);
    expect(marker()).toBeNull();
  });

  it("defers watcher reloads while hidden and reopens once on becoming visible", async () => {
    await renderViewer("/repo/manual.pdf", true);
    expect(mocks.openPdf).toHaveBeenCalledTimes(1);

    await renderViewer("/repo/manual.pdf", false, 0);
    const nextPdf = createFakePdf(50);
    currentPdf = nextPdf;

    await act(async () => {
      emitWatchChange("/repo/manual.pdf");
      emitWatchChange("/repo/manual.pdf");
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(mocks.openPdf).toHaveBeenCalledTimes(1);

    await renderViewer("/repo/manual.pdf", true, 100);
    expect(mocks.openPdf).toHaveBeenCalledTimes(2);
    expect(nextPdf.doc.getPage).toHaveBeenCalledWith(1);
  });

  it("does not draw pages while hidden", async () => {
    await renderViewer("/repo/manual.pdf", false, 100);

    const page1 = container.querySelector<HTMLElement>('[data-pdf-page="1"]');
    expect(page1).not.toBeNull();
    expect(page1?.getAttribute("data-pdf-rendered")).toBeNull();
    expect(currentPdf.pages.get(1)?.render).not.toHaveBeenCalled();

    await renderViewer("/repo/manual.pdf", true, 100);
    expect(page1?.getAttribute("data-pdf-rendered")).toBe("true");
    expect(currentPdf.pages.get(1)?.render).toHaveBeenCalledOnce();
  });

  it("shows the Retry card on open error and recovers when retried", async () => {
    mocks.readBinaryFile.mockRejectedValueOnce(new Error("Corrupt PDF header"));

    await renderViewer("/repo/broken.pdf", true, 0);

    expect(container.querySelector("[data-pdf-view]")).toBeNull();
    expect(container.textContent).toContain("Couldn’t open broken.pdf");
    expect(container.textContent).toContain("Corrupt PDF header");

    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Retry"),
    );
    expect(retry).toBeDefined();

    await act(async () => {
      retry!.click();
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(container.querySelector("[data-pdf-view]")).not.toBeNull();
    expect(container.querySelectorAll("[data-pdf-page]")).toHaveLength(50);
  });

  it("keeps showing the last good version when a reload fails mid-write", async () => {
    await renderViewer("/repo/manual.pdf", true, 100);
    expect(container.querySelector("[data-pdf-view]")).not.toBeNull();

    mocks.readBinaryFile.mockRejectedValueOnce(new Error("Truncated write"));
    await act(async () => {
      emitWatchChange("/repo/manual.pdf");
      await vi.advanceTimersByTimeAsync(150);
    });

    expect(container.querySelector("[data-pdf-view]")).not.toBeNull();
    expect(container.textContent).not.toContain("Couldn’t open");
  });

  it("hides Open externally for remote PDFs and updates size when a page differs", async () => {
    currentPdf = createFakePdf(3, (n) =>
      n === 2 ? { width: 1200, height: 600 } : { width: 600, height: 800 },
    );
    await renderViewer("remote://lab/repo/deck.pdf", true, 100);

    expect(container.textContent).not.toContain("Open externally");
    const page2 = container.querySelector<HTMLElement>('[data-pdf-page="2"]')!;
    const beforeWidth = parseFloat(page2.style.width);
    const beforeHeight = parseFloat(page2.style.height);
    expect(beforeHeight).toBeGreaterThan(beforeWidth);

    await act(async () => {
      triggerPageIntersection(2, true);
      await vi.advanceTimersByTimeAsync(200);
    });
    // Measuring page 2 changes the fit scale, so it draws once more.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    const afterWidth = parseFloat(page2.style.width);
    const afterHeight = parseFloat(page2.style.height);
    expect(afterWidth).toBeGreaterThan(afterHeight);
    expect(page2.getAttribute("data-pdf-rendered")).toBe("true");
  });
});
