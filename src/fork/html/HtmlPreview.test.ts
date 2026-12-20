// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import { copyText } from "../../platform/tauri/clipboard";
import { statFiles } from "../../platform/tauri/fs";
import { invalidateWatchedFiles } from "../../features/files/model/fileWatch";
import { withPreviewBridge } from "./previewBridge";
import { withSelectionBridge } from "../askChat/htmlSelectionBridge";
import { HtmlPreview, HTML_PREVIEW_DELAY } from "./HtmlPreview";
import { HtmlViewShell } from "./HtmlViewShell";
import { htmlPreviewUrl, isHtmlPath } from "./htmlModel";

const invoke = vi.hoisted(() => vi.fn());
const onOpenFile = vi.fn();
const onReload = vi.fn();

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => {}),
}));
vi.mock("../../platform/tauri/clipboard", () => ({
  copyText: vi.fn(async () => {}),
}));
vi.mock("../../platform/tauri/fs", async (original) => ({
  ...(await original<typeof import("../../platform/tauri/fs")>()),
  statFiles: vi.fn(),
}));

vi.mock("../askChat/useAskChatSelection", async (original) => ({
  ...(await original<typeof import("../askChat/useAskChatSelection")>()),
  ASK_CHAT_ENABLED: true,
}));

const bridged = (source: string) =>
  withPreviewBridge(withSelectionBridge(source));
const preview = (id: string) => ({
  id,
  urlPath: `file-preview/${id}/index.html`,
  localAssets: true,
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  convertFileSrc: (path: string, scheme: string) =>
    `about:blank#${scheme}/${encodeURIComponent(path)}`,
}));

describe("HTML file preview", () => {
  let root: Root;
  let container: HTMLDivElement;
  let serial: number;

  beforeEach(() => {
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
        command === "fork_html_preview_create"
          ? preview(`preview-${++serial}`)
          : undefined,
      );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function render(
    source: string,
    active = true,
    path = "/repo/design.html",
  ) {
    await act(async () =>
      root.render(
        createElement(HtmlPreview, {
          source,
          active,
          title: "design.html",
          path,
          cwd: "/repo",
          onOpenFile,
          onReload,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY));
  }

  it("recognizes HTML files without treating source templates as pages", () => {
    expect(isHtmlPath("/repo/design.HTML")).toBe(true);
    expect(isHtmlPath("/repo/index.htm")).toBe(true);
    expect(isHtmlPath("/repo/template.html.ts")).toBe(false);
  });

  it("preserves native route hierarchy and encoded filename segments", () => {
    expect(htmlPreviewUrl("file-preview/token/my%20folder/index.html")).toBe(
      "about:blank#monoartifact/file-preview/token/my%20folder/index.html",
    );
  });

  it("renders scripts only in a native-served opaque sandbox", async () => {
    const source = "<!doctype html><script>window.secret = 1</script>";
    await render(source);
    const frame = container.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("srcdoc")).toBeNull();
    expect(frame.getAttribute("src")).toBe(
      "about:blank#monoartifact/file-preview/preview-1/index.html",
    );
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(invoke).toHaveBeenCalledWith("fork_html_preview_create", {
      source: bridged(source),
      path: "/repo/design.html",
      cwd: "/repo",
    });
  });

  it("updates edited source and releases obsolete native snapshots", async () => {
    await render("<h1>First</h1>");
    await render("<h1>Updated</h1>");
    await act(async () =>
      container.querySelector("iframe")!.dispatchEvent(new Event("load")),
    );
    expect(invoke).toHaveBeenCalledWith("fork_html_preview_remove", {
      id: "preview-1",
    });
    expect(invoke).toHaveBeenCalledWith("fork_html_preview_create", {
      source: bridged("<h1>Updated</h1>"),
      path: "/repo/design.html",
      cwd: "/repo",
    });
    expect(container.querySelector("iframe")!.getAttribute("src")).toContain(
      "preview-2",
    );
  });

  it("releases a late result after a newer draft took over", async () => {
    let resolveOld!: (page: ReturnType<typeof preview>) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise<ReturnType<typeof preview>>((resolve) => {
          resolveOld = resolve;
        }),
    );
    await render("Old");
    await render("New");
    await act(async () => resolveOld(preview("late-old")));
    expect(invoke).toHaveBeenCalledWith("fork_html_preview_remove", {
      id: "late-old",
    });
    expect(container.querySelector("iframe")!.getAttribute("src")).toContain(
      "preview-1",
    );
  });

  it("stops hidden scripts and does not allocate hidden previews", async () => {
    await render("Content");
    await render("Content", false);
    expect(container.querySelector("iframe")).toBeNull();
    expect(invoke).toHaveBeenCalledWith("fork_html_preview_remove", {
      id: "preview-1",
    });
    expect(
      invoke.mock.calls.filter(
        ([command]) => command === "fork_html_preview_create",
      ),
    ).toHaveLength(1);
  });

  it("pauses preview scripts when the entire window becomes hidden", async () => {
    await render("Content");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    expect(container.querySelector("iframe")).toBeNull();
    expect(invoke).toHaveBeenCalledWith("fork_html_preview_remove", {
      id: "preview-1",
    });
    hidden.mockRestore();
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await act(async () => vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY));
    expect(container.querySelector("iframe")).not.toBeNull();
  });

  it("shows native errors and retries instead of remaining on a spinner", async () => {
    invoke.mockRejectedValueOnce(
      new Error("HTML preview supports files up to 8 MB."),
    );
    await render("Too big");
    expect(container.querySelector('[role="alert"]')!.textContent).toContain(
      "8 MB",
    );
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    )!;
    await act(async () => retry.click());
    expect(onReload).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(HTML_PREVIEW_DELAY));
    expect(container.querySelector("iframe")).not.toBeNull();
  });

  const creates = () =>
    invoke.mock.calls.filter(
      ([command]) => command === "fork_html_preview_create",
    );
  const currentFrame = () => container.querySelector("iframe")!;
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
    // Detached frames can have no contentWindow in happy-dom.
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

  it("keeps Ask Chat selections separate from problem reports", async () => {
    await render("first");
    await send(currentFrame(), {
      type: "monocode:html-selection",
      text: "first",
      rect: [0, 0, 20, 10],
    });
    expect(document.body.textContent).toContain("Add to chat");
    expect(toggle()).toBeNull();
    await send(currentFrame(), report("https://assets.test/a.css"));
    expect(document.body.textContent).toContain("Add to chat");
    await render("next");
    expect(document.body.textContent).not.toContain("Add to chat");
  });

  it("ignores a blank report beyond the limit even in one batch", async () => {
    await render("page");
    const source = currentFrame().contentWindow;
    await act(async () => {
      for (let i = 0; i < 50; i++) {
        const data = report(`https://assets.test/${i}.css`);
        window.dispatchEvent(new MessageEvent("message", { source, data }));
      }
      window.dispatchEvent(
        new MessageEvent("message", { source, data: report("", "blank") }),
      );
    });
    expect(toggle()?.textContent).toBe("50 problems on this page");
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
  });

  it("only shows this frame's problems, dedupes them and copies the list", async () => {
    await render("page");
    const frame = currentFrame();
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

  it("opens for blank pages and never shows reports from a replaced frame", async () => {
    await render("first");
    await send(currentFrame(), report("https://assets.test/old.css"));
    const oldWindow = currentFrame().contentWindow;
    await render("next");
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
    expect(toggle()).toBeNull();
    await send(currentFrame(), report("", "blank"));
    await send(currentFrame(), report("https://assets.test/new.css"));
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Blank page");
    expect(container.textContent).toContain("new.css");
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: oldWindow,
          data: report("https://assets.test/late.css"),
        }),
      );
    });
    expect(toggle()?.textContent).toBe("2 problems on this page");
    expect(container.textContent).not.toContain("old.css");
    expect(container.textContent).not.toContain("late.css");
    await render("fixed");
    expect(toggle()).toBeNull();
  });

  it("keeps the list open across a reload of the same page only", async () => {
    await render("first");
    await send(currentFrame(), report("https://assets.test/a.css"));
    await act(async () => toggle()!.click());
    const reload = container.querySelector<HTMLButtonElement>(
      '[aria-label="Reload HTML preview"]',
    )!;
    await act(async () => reload.click());
    expect(onReload).toHaveBeenCalledOnce();
    await tick(HTML_PREVIEW_DELAY);
    expect(container.textContent).not.toContain("Copy for the agent");
    await send(currentFrame(), report("https://assets.test/b.css"));
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("b.css");
    await render("first", true, "/repo/another.html");
    await send(currentFrame(), report("https://assets.test/c.css"));
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens clicked web links and only HTML paths under this preview", async () => {
    await render("links");
    const frame = currentFrame();
    const activation = { isActive: true };
    vi.stubGlobal("navigator", { userActivation: activation });
    const external = {
      type: "monocode:open-link",
      url: "https://example.org/docs",
    };
    const page = {
      type: "monocode:preview-open-page",
      url: base + "preview-1/docs/a%20b.HTM#part",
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
      base + "preview-2/index.html",
      base + "preview-1/a.js",
      base + "preview-1/../other.html",
      base + "preview-1/a/%2e%2e/b.html",
      base + "preview-1/..%5cother.html",
      base + "preview-1/foo%2f..%2fa.htm",
      "https://test/file-preview/preview-1/x.html",
    ]) {
      await tick(1000);
      await send(frame, { ...page, url });
    }
    expect(openUrl).toHaveBeenCalledExactlyOnceWith(external.url);
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("/repo/docs/a b.HTM");
  });

  it("only watches the first eight distinct missing paths once the frame is shown", async () => {
    await render("images");
    const next = currentFrame();
    for (let i = 0; i < 10; i++) {
      await send(next, report(base + "preview-1/" + i + ".png"));
    }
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
    await render("images");
    const missing = (id: string) => report(base + id + "/icons/a%20b.png");
    const path = "/repo/icons/a b.png";
    await send(currentFrame(), missing("preview-1"));
    await tick(1000);
    expect(statFiles).toHaveBeenCalledWith([path]);
    expect(creates()).toHaveLength(1);
    let mtimeMs = 1;
    vi.mocked(statFiles).mockImplementation(async () => [{ path, mtimeMs }]);
    await act(async () => {
      invalidateWatchedFiles([path]);
      invalidateWatchedFiles([path]);
    });
    await tick(100);
    expect(creates()).toHaveLength(1);
    await tick(100);
    await tick(HTML_PREVIEW_DELAY);
    expect(creates()).toHaveLength(2);
    expect(onReload).not.toHaveBeenCalled();
    await send(currentFrame(), missing("preview-2"));
    await tick(1000);
    invalidateWatchedFiles([path]);
    await tick(1000);
    expect(creates()).toHaveLength(2);
    mtimeMs++;
    invalidateWatchedFiles([path]);
    await tick(200);
    await tick(HTML_PREVIEW_DELAY);
    expect(creates()).toHaveLength(3);
    await render("images", false);
    vi.mocked(statFiles).mockClear();
    invalidateWatchedFiles([path]);
    await tick(1000);
    expect(statFiles).not.toHaveBeenCalled();
  });

  describe("when the native draft budget is full", () => {
    const MEMORY_FULL =
      "HTML preview memory is full. Close another HTML preview and retry.";
    const TOO_LARGE =
      "This HTML file is too large for the preview memory budget (32 MB). Open Code to edit it.";
    type Page = ReturnType<typeof preview>;
    type CreateResult = Page | string | Promise<Page>;

    /** Scripted create results; once exhausted, creates succeed as usual. */
    function scriptCreates(
      results: Array<() => CreateResult>,
      remove: () => Promise<void> = async () => undefined,
    ) {
      invoke.mockImplementation(async (command: string) => {
        if (command !== "fork_html_preview_create") {
          return remove();
        }
        const next = results.shift();
        const result = next ? next() : preview(`preview-${++serial}`);
        if (typeof result === "string") {
          throw result;
        }
        return result;
      });
    }
    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }
    const removed = () =>
      invoke.mock.calls
        .filter(([command]) => command === "fork_html_preview_remove")
        .map(([, args]) => (args as { id: string }).id);
    const frameSrc = () =>
      container.querySelector("iframe")?.getAttribute("src");
    const alert = () => container.querySelector('[role="alert"]')?.textContent;

    it("frees the old draft, waits for the free, then retries once", async () => {
      await render("Old");
      const free = deferred<void>();
      scriptCreates([() => MEMORY_FULL], () => free.promise);
      await render("New");
      expect(removed()).toEqual(["preview-1"]);
      expect(creates()).toHaveLength(2);
      expect(frameSrc()).toBeUndefined();

      await act(async () => free.resolve());
      expect(creates()).toHaveLength(3);
      expect(creates()[2]![1]).toMatchObject({ source: bridged("New") });
      expect(frameSrc()).toContain("preview-2");
      expect(alert()).toBeUndefined();

      await act(async () =>
        container.querySelector("iframe")!.dispatchEvent(new Event("load")),
      );
      expect(removed()).toEqual(["preview-1"]);
    });

    it("shows the error when the retry is also out of memory", async () => {
      await render("Old");
      scriptCreates([() => MEMORY_FULL, () => MEMORY_FULL]);
      await render("New");
      expect(creates()).toHaveLength(3);
      expect(alert()).toContain("memory is full");
      expect(frameSrc()).toBeUndefined();
    });

    it("does not retry when this preview has nothing to free", async () => {
      scriptCreates([() => MEMORY_FULL]);
      await render("Only");
      expect(creates()).toHaveLength(1);
      expect(alert()).toContain("memory is full");
    });

    it("does not retry a single source over the whole budget", async () => {
      await render("Old");
      scriptCreates([() => TOO_LARGE]);
      await render("Huge");
      expect(creates()).toHaveLength(2);
      expect(alert()).toContain("Open Code");
    });

    it("drops the retry when a newer edit arrives during the free", async () => {
      await render("Old");
      const free = deferred<void>();
      scriptCreates([() => MEMORY_FULL], () => free.promise);
      await render("Stale");
      await render("Newest");
      expect(frameSrc()).toContain("preview-2");
      await act(async () => free.resolve());

      const sources = creates().map(
        ([, args]) => (args as { source: string }).source,
      );
      expect(sources).toEqual(["Old", "Stale", "Newest"].map(bridged));
      expect(frameSrc()).toContain("preview-2");
      expect(removed()).toEqual(["preview-1"]);
    });

    it("releases a late retry without touching the newer frame", async () => {
      await render("Old");
      const retry = deferred<Page>();
      scriptCreates([() => MEMORY_FULL, () => retry.promise]);
      await render("Stale");
      expect(creates()).toHaveLength(3);
      await render("Newest");
      expect(frameSrc()).toContain("preview-2");

      await act(async () => retry.resolve(preview("late-retry")));
      expect(removed()).toEqual(["preview-1", "late-retry"]);
      expect(frameSrc()).toContain("preview-2");
    });

    it("waits for a superseded create to be released before retrying", async () => {
      await render("Old");
      const superseded = deferred<Page>();
      scriptCreates([() => superseded.promise, () => MEMORY_FULL]);
      await render("Typing");
      await render("Typed");
      expect(creates()).toHaveLength(3);

      await act(async () => superseded.resolve(preview("superseded")));
      expect(removed()).toEqual(["preview-1", "superseded"]);
      expect(creates()).toHaveLength(4);
      expect(creates()[3]![1]).toMatchObject({ source: bridged("Typed") });
      expect(frameSrc()).toContain("preview-2");
    });
  });

  it("supports split and clears it when a line navigation arrives", async () => {
    const onModeChange = vi.fn();
    const shell = (navigationToken?: number) =>
      createElement(HtmlViewShell, {
        mode: "source",
        onModeChange,
        preview: createElement("div", { "data-preview": "" }),
        source: createElement("div", { "data-source": "" }),
        navigationToken,
      });
    await act(async () => root.render(shell()));
    const split = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Split",
    )!;
    await act(async () => split.click());
    expect(container.querySelector('[aria-selected="true"]')!.textContent).toBe(
      "Split",
    );
    expect(container.querySelector("[data-preview]")).not.toBeNull();
    await act(async () => root.render(shell(1)));
    expect(container.querySelector('[aria-selected="true"]')!.textContent).toBe(
      "Code",
    );
    expect(container.querySelector("[data-preview]")).toBeNull();
    expect(container.querySelector("[data-source]")).not.toBeNull();
  });
});
