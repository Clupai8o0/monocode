// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HTML_PREVIEW_DELAY, HtmlPreview } from "./HtmlPreview";

type PreviewPage = {
  id: string;
  urlPath: string;
  localAssets: boolean;
};

const invoke = vi.hoisted(() => vi.fn());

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
      root.render(createElement(HtmlPreview, { source, path, cwd, active }));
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
      source,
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
      source: "<h1>Second</h1>",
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
    expect(openCalls()[1]![1]).toMatchObject({ source: "<h1>v3</h1>" });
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
      source: "<h1>Edited while hidden</h1>",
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
});
