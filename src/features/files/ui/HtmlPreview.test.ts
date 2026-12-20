// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import { copyText } from "../../../platform/tauri/clipboard";
import { statFiles } from "../../../platform/tauri/fs";
import { invalidateWatchedFiles } from "../model/fileWatch";
import { withPreviewBridge } from "../model/previewBridge";
import { HTML_PREVIEW_DELAY, HtmlPreview } from "./HtmlPreview";

type PreviewPage = {
  id: string;
  urlPath: string;
  localAssets: boolean;
};

const invoke = vi.hoisted(() => vi.fn());
const onOpenFile = vi.fn();
const onReload = vi.fn();

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => {}),
}));
vi.mock("../../../platform/tauri/clipboard", () => ({
  copyText: vi.fn(async () => {}),
}));
vi.mock("../../../platform/tauri/fs", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/fs")>()),
  statFiles: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  convertFileSrc: (path: string, scheme: string) =>
    `about:blank#${scheme}/${encodeURIComponent(path)}`,
}));

function preview(id: string, localAssets = true): PreviewPage {
  return {
    id,
    urlPath: `file-preview/${id}/index.html`,
    localAssets,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function openCalls() {
  return invoke.mock.calls.filter(([cmd]) => cmd === "file_preview_open");
}

function closedIds() {
  return invoke.mock.calls
    .filter(([cmd]) => cmd === "file_preview_close")
    .map(([, args]) => (args as { id: string }).id);
}

describe("HtmlPreview", () => {
  let container: HTMLDivElement;
  let root: Root;
  let serial: number;

  beforeEach(() => {
    // Frames load only when a test fires their load event.
    (
      window as unknown as {
        happyDOM: { settings: { disableIframePageLoading: boolean } };
      }
    ).happyDOM.settings.disableIframePageLoading = true;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.mocked(statFiles).mockImplementation(async (paths) =>
      paths.map((path) => ({ path, mtimeMs: null })),
    );
    serial = 0;
    invoke
      .mockReset()
      .mockImplementation(async (command: string) =>
        command === "file_preview_open"
          ? preview(`page-${++serial}`)
          : undefined,
      );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function renderPreview(
    source: string,
    active = true,
    path = "/repo/design.html",
    cwd = "/repo",
  ) {
    await act(async () => {
      root.render(
        createElement(HtmlPreview, {
          source,
          path,
          cwd,
          active,
          onOpenFile,
          onReload,
        }),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
  }

  it("opens immediately on first render and renders a sandboxed iframe", async () => {
    const first = deferred<PreviewPage>();
    invoke.mockImplementationOnce(() => first.promise);

    const source = "<!doctype html><h1>Hello</h1><script>1+1</script>";
    await renderPreview(source);

    expect(openCalls()).toHaveLength(1);
    expect(invoke).toHaveBeenCalledWith("file_preview_open", {
      source: withPreviewBridge(source),
      path: "/repo/design.html",
      cwd: "/repo",
    });
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Rendering HTML…",
    );

    await act(async () => {
      first.resolve(preview("page-1"));
      await Promise.resolve();
    });

    const frame = container.querySelector<HTMLIFrameElement>(
      "iframe[data-html-preview-frame]",
    )!;
    expect(frame).not.toBeNull();
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame.getAttribute("srcdoc")).toBeNull();
    expect(frame.getAttribute("title")).toBe("HTML preview: design.html");
    expect(frame.getAttribute("src")).toBe(
      "about:blank#monoartifact/file-preview/page-1/index.html",
    );
    expect(container.textContent).toContain(
      "HTML preview · external requests blocked",
    );
  });

  it("debounces source changes by 200 ms and closes the old page only after the new iframe loads", async () => {
    await renderPreview("<h1>First</h1>");
    expect(openCalls()).toHaveLength(1);

    await renderPreview("<h1>Second</h1>");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY - 1);
    });
    expect(openCalls()).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(openCalls()).toHaveLength(2);
    expect(openCalls()[1]![1]).toEqual({
      source: withPreviewBridge("<h1>Second</h1>"),
      path: "/repo/design.html",
      cwd: "/repo",
    });

    // Old iframe stays up and page-1 is not closed until page-2 fires load.
    expect(closedIds()).toEqual([]);
    const frames = [...container.querySelectorAll("iframe")];
    expect(frames).toHaveLength(2);
    expect(
      container
        .querySelector("iframe[data-html-preview-frame]")
        ?.getAttribute("src"),
    ).toContain("page-1");

    const nextFrame = frames.find((el) =>
      el.getAttribute("src")?.includes("page-2"),
    )!;
    expect(nextFrame).toBeDefined();

    await act(async () => {
      nextFrame.dispatchEvent(new Event("load"));
    });

    expect(closedIds()).toEqual(["page-1"]);
    const remaining = container.querySelectorAll("iframe");
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.hasAttribute("data-html-preview-frame")).toBe(true);
    expect(remaining[0]!.getAttribute("src")).toContain("page-2");
  });

  it("coalesces rapid source edits within the 200 ms debounce window", async () => {
    await renderPreview("<h1>v1</h1>");
    await renderPreview("<h1>v2</h1>");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await renderPreview("<h1>v3</h1>");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(openCalls()).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(openCalls()).toHaveLength(2);
    expect(openCalls()[1]![1]).toMatchObject({
      source: withPreviewBridge("<h1>v3</h1>"),
    });
  });

  it("removes the iframe and closes pages when inactive, then re-opens immediately", async () => {
    await renderPreview("<h1>Active</h1>", true);
    expect(container.querySelector("iframe")).not.toBeNull();

    await renderPreview("<h1>Active</h1>", false);
    expect(container.querySelector("iframe")).toBeNull();
    expect(closedIds()).toEqual(["page-1"]);

    // Edits while inactive do not allocate pages.
    await renderPreview("<h1>Edited while hidden</h1>", false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY * 2);
    });
    expect(openCalls()).toHaveLength(1);

    // Becoming active again opens immediately without waiting 200 ms.
    await renderPreview("<h1>Edited while hidden</h1>", true);
    expect(openCalls()).toHaveLength(2);
    expect(openCalls()[1]![1]).toMatchObject({
      source: withPreviewBridge("<h1>Edited while hidden</h1>"),
    });
    expect(
      container
        .querySelector("iframe[data-html-preview-frame]")
        ?.getAttribute("src"),
    ).toContain("page-2");
  });

  it("treats document.hidden as inactive via visibilitychange", async () => {
    await renderPreview("<h1>Visible</h1>");
    expect(container.querySelector("iframe")).not.toBeNull();

    const hiddenSpy = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector("iframe")).toBeNull();
    expect(closedIds()).toEqual(["page-1"]);

    hiddenSpy.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(openCalls()).toHaveLength(2);
    expect(container.querySelector("iframe")?.getAttribute("src")).toContain(
      "page-2",
    );
  });

  it("closes all held and in-flight pages on unmount", async () => {
    await renderPreview("<h1>One</h1>");
    const pending = deferred<PreviewPage>();
    invoke.mockImplementationOnce(() => pending.promise);

    await renderPreview("<h1>Two</h1>");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY);
    });
    expect(openCalls()).toHaveLength(2);

    await act(async () => {
      root.unmount();
    });
    expect(closedIds()).toEqual(["page-1"]);

    await act(async () => {
      pending.resolve(preview("late-after-unmount"));
      await Promise.resolve();
    });
    expect(closedIds()).toEqual(["page-1", "late-after-unmount"]);
  });

  it("shows an alert on open error and re-opens on Try again", async () => {
    invoke.mockImplementationOnce(async () => {
      throw "HTML source exceeds size limit";
    });

    await renderPreview("<h1>Huge</h1>");
    expect(container.querySelector("iframe")).toBeNull();
    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Couldn't render HTML");
    expect(alert?.textContent).toContain("HTML source exceeds size limit");

    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    )!;
    expect(retry).toBeDefined();

    await act(async () => {
      retry.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(openCalls()).toHaveLength(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(
      container
        .querySelector("iframe[data-html-preview-frame]")
        ?.getAttribute("src"),
    ).toContain("page-1");
  });

  it("closes and ignores a stale open that resolves after a newer one", async () => {
    const stale = deferred<PreviewPage>();
    invoke.mockImplementationOnce(() => stale.promise);

    await renderPreview("<h1>Old</h1>");
    await renderPreview("<h1>New</h1>");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY);
    });

    expect(
      container
        .querySelector("iframe[data-html-preview-frame]")
        ?.getAttribute("src"),
    ).toContain("page-1");

    await act(async () => {
      stale.resolve(preview("stale-old"));
      await Promise.resolve();
    });

    expect(closedIds()).toEqual(["stale-old"]);
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
    expect(
      container
        .querySelector("iframe[data-html-preview-frame]")
        ?.getAttribute("src"),
    ).toContain("page-1");
  });

  it("shows the self-contained notice when localAssets is false and reloads on button click", async () => {
    invoke.mockImplementationOnce(async () => preview("remote-1", false));

    await renderPreview("<h1>Standalone</h1>");
    expect(container.textContent).toContain(
      "Self-contained preview · local files unavailable",
    );

    const reloadButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Reload HTML preview"]',
    )!;
    expect(reloadButton).not.toBeNull();

    await act(async () => {
      reloadButton.click();
    });
    expect(onReload).toHaveBeenCalledOnce();
    await act(async () => {
      await Promise.resolve();
    });

    expect(openCalls()).toHaveLength(2);
    const nextFrame = [...container.querySelectorAll("iframe")].find((el) =>
      el.getAttribute("src")?.includes("page-1"),
    )!;
    await act(async () => {
      nextFrame.dispatchEvent(new Event("load"));
    });

    expect(closedIds()).toEqual(["remote-1"]);
    expect(container.textContent).toContain(
      "HTML preview · external requests blocked",
    );
  });

  const frames = () => [...container.querySelectorAll("iframe")];
  const toggle = () =>
    container.querySelector<HTMLButtonElement>("button[aria-expanded]");
  const base = "monoartifact://localhost/file-preview/";
  const report = (url: string, kind = "resource", detail = "") => ({
    type: "monocode:preview-problem",
    url,
    kind,
    detail,
  });

  async function send(frame: HTMLIFrameElement, data: unknown) {
    // Page loading is disabled, so happy-dom can leave contentWindow empty.
    if (!frame.contentWindow) {
      Object.defineProperty(frame, "contentWindow", { value: {} });
    }
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", { source: frame.contentWindow, data }),
      );
    });
  }

  async function tick(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it("only shows this frame's problems, dedupes them and copies the list", async () => {
    await renderPreview("page");
    const [frame] = frames();
    const url = "https://assets.test/lib.js";
    await send(document.createElement("iframe"), report(url));
    expect(toggle()).toBeNull();
    await send(frame, report(url));
    await send(frame, report(url, "csp", "script-src"));
    expect(toggle()?.textContent).toBe("1 problem on this page");
    await send(frame, report("eval", "csp", "script-src"));
    expect(toggle()?.textContent).toBe("2 problems on this page");
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain("assets.test");
    await act(async () => toggle()!.click());
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("assets.test/lib.js");
    expect(container.textContent).toContain("internet");
    const copy = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Copy for the agent",
    )!;
    await act(async () => copy.click());
    expect(copyText).toHaveBeenCalledWith(
      expect.stringMatching(/design\.html\n.*lib\.js.*\n.*eval.*\n.*offline/),
    );
    expect(copy.textContent).toBe("Copied");
    await tick(2000);
    expect(copy.textContent).toBe("Copy for the agent");
    await act(async () => toggle()!.click());
    expect(container.textContent).not.toContain("assets.test");
  });

  it("holds pending diagnostics until load, opens for blank and drops old reports", async () => {
    await renderPreview("first");
    const [old] = frames();
    await send(old, report("https://assets.test/old.css"));
    await renderPreview("next");
    await tick(HTML_PREVIEW_DELAY);
    const next = frames()[1];
    await send(next, report("", "blank"));
    await send(next, report("https://assets.test/new.css"));
    expect(toggle()?.textContent).toBe("1 problem on this page");
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      next.dispatchEvent(new Event("load"));
    });
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Blank page");
    expect(container.textContent).toContain("new.css");
    await send(old, report("https://assets.test/old.css"));
    expect(container.textContent).not.toContain("old.css");
    await renderPreview("fixed");
    await tick(HTML_PREVIEW_DELAY);
    await act(async () => {
      frames()[1].dispatchEvent(new Event("load"));
    });
    expect(toggle()).toBeNull();
  });

  it("keeps an open list open when the same page reloads", async () => {
    await renderPreview("first");
    await send(frames()[0], report("https://assets.test/a.css"));
    await act(async () => toggle()!.click());
    await renderPreview("next");
    await tick(HTML_PREVIEW_DELAY);
    const next = frames()[1];
    await act(async () => {
      next.dispatchEvent(new Event("load"));
    });
    expect(container.textContent).not.toContain("Copy for the agent");
    await send(next, report("https://assets.test/b.css"));
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("b.css");
  });

  it("opens clicked web links and only HTML paths under this preview", async () => {
    await renderPreview("links");
    const [frame] = frames();
    const activation = { isActive: true };
    vi.stubGlobal("navigator", { userActivation: activation });
    const external = {
      type: "monocode:open-link",
      url: "https://example.org/docs",
    };
    const page = {
      type: "monocode:preview-open-page",
      url: base + "page-1/docs/a%20b.HTM#part",
    };
    await send(frame, external);
    await send(frame, page);
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
    frame.focus();
    activation.isActive = false;
    await send(frame, external);
    expect(openUrl).not.toHaveBeenCalled();
    activation.isActive = true;
    await send(frame, external);
    await send(frame, external);
    await send(frame, page);
    expect(onOpenFile).not.toHaveBeenCalled();
    await tick(1000);
    await send(frame, { ...external, url: "file:///tmp/no" });
    await send(frame, page);
    for (const url of [
      base + "page-2/index.html",
      base + "page-1/a.js",
      base + "page-1/../other.html",
      base + "page-1/a/%2e%2e/b.html",
      base + "page-1/..%5cother.html",
      base + "page-1/foo%2f..%2fa.htm",
      "https://test/file-preview/page-1/x.html",
    ]) {
      await tick(1000);
      await send(frame, { ...page, url });
    }
    expect(openUrl).toHaveBeenCalledExactlyOnceWith(external.url);
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("/repo/docs/a b.HTM");
  });

  it("only watches the first eight distinct missing paths once the frame is shown", async () => {
    await renderPreview("first");
    await renderPreview("second");
    await tick(HTML_PREVIEW_DELAY);
    const next = frames()[1];
    for (let i = 0; i < 10; i++) {
      await send(next, report(base + "page-2/" + i + ".png"));
    }
    expect(statFiles).not.toHaveBeenCalled();
    await act(async () => {
      next.dispatchEvent(new Event("load"));
    });
    await tick(200);
    const watched = new Set(
      vi.mocked(statFiles).mock.calls.flatMap(([paths]) => paths),
    );
    expect([...watched]).toEqual(
      Array.from({ length: 8 }, (_, i) => "/repo/" + i + ".png"),
    );
    vi.mocked(statFiles).mockClear();
    await act(async () => toggle()!.click());
    await send(next, report("https://cdn.test/font.woff2"));
    await tick(200);
    expect(statFiles).not.toHaveBeenCalled();
  });

  it("reloads on reappearance, never on a missing stat or a repeated refused mtime", async () => {
    await renderPreview("images");
    const missing = (id: string) => report(base + id + "/icons/a%20b.png");
    const path = "/repo/icons/a b.png";
    await send(frames()[0], missing("page-1"));
    await tick(1000);
    expect(statFiles).toHaveBeenCalledWith([path]);
    expect(openCalls()).toHaveLength(1);
    let mtimeMs = 1;
    vi.mocked(statFiles).mockImplementation(async () => [{ path, mtimeMs }]);
    await act(async () => {
      invalidateWatchedFiles([path]);
      invalidateWatchedFiles([path]);
    });
    await tick(100);
    expect(openCalls()).toHaveLength(1);
    await tick(100);
    expect(openCalls()).toHaveLength(2);
    expect(onReload).not.toHaveBeenCalled();
    const next = frames()[1];
    await send(next, missing("page-2"));
    await act(async () => {
      next.dispatchEvent(new Event("load"));
    });
    await tick(1000);
    invalidateWatchedFiles([path]);
    await tick(1000);
    expect(openCalls()).toHaveLength(2);
    mtimeMs++;
    invalidateWatchedFiles([path]);
    await tick(200);
    expect(openCalls()).toHaveLength(3);
    await renderPreview("images", false);
    vi.mocked(statFiles).mockClear();
    invalidateWatchedFiles([path]);
    await tick(1000);
    expect(statFiles).not.toHaveBeenCalled();
  });
});
